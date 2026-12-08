#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Update.h>
#include <PubSubClient.h>
#include <esp_now.h>
#include <ArduinoJson.h>
#include <esp_idf_version.h>
#if ESP_IDF_VERSION_MAJOR >= 5
  #include "esp_eap_client.h"
#else
  #include "esp_wpa2.h"
#endif
#include <esp_wifi.h>
#include <esp_ota_ops.h>
#include <esp_task_wdt.h>
#include <esp_system.h>
#include <Preferences.h>
#include <WebServer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <SmartClassProtocol.h>

#define EXPERIMENT_MODE 0
#define EXPERIMENT_CHANNEL 1
#define GW_FIRMWARE_VERSION "1.2.1-S3"

// ==========================================
// AUTO-RECOVERY, WATCHDOG & OTA CONFIGURATION
// ==========================================
const uint32_t WDT_TIMEOUT_SEC            = 30;       // บังคับรีบูตหาก loop ค้างเกิน 30 วินาที
const unsigned long WIFI_BOOT_TIMEOUT_MS  = 60000UL;  // ต่อ Wi-Fi ตอนบูตไม่ได้เกิน 60 วินาที -> รีบูต
const unsigned long WIFI_RETRY_INTERVAL   = 15000UL;  // ลองต่อ Wi-Fi ใหม่ทุก 15 วินาที
const unsigned long WIFI_OFFLINE_REBOOT   = 180000UL; // Wi-Fi หลุดต่อเนื่องเกิน 3 นาที -> รีบูต
const unsigned long MQTT_RETRY_INTERVAL   = 5000UL;   // ลองต่อ MQTT ใหม่ทุก 5 วินาที
const unsigned long MQTT_OFFLINE_REBOOT   = 300000UL; // MQTT หลุดต่อเนื่องเกิน 5 นาที -> รีบูต
const unsigned long OTA_STREAM_TIMEOUT_MS = 20000UL;  // ดาวน์โหลด OTA ค้างไม่มีข้อมูลเกิน 20 วินาที -> ยกเลิก

const char* MQTT_BROKER   = "broker.hivemq.com";
const int   MQTT_PORT     = 1883;
const String PREFIX       = "smart-classroom/psu_6610110598";

bool is_configured = false;
String gateway_id = "";
String room_id = "";
String wifi_type = "0";
String wifi_ssid = "";
String wifi_pass = "";
String eap_identity = "";
String bootResetReason = "UNKNOWN";

WiFiClient espClient;
PubSubClient mqtt(espClient);
Preferences preferences;
WebServer server(80);

// ตัวแปรติดตามสถานะ Auto-Recovery
unsigned long wifiDisconnectedAt = 0;
unsigned long lastWifiRetryTime  = 0;
unsigned long mqttDisconnectedAt = 0;
unsigned long lastMqttRetryTime  = 0;
bool firstMqttAttempt = true;
bool otaBootConfirmed = false;

// ตัวแปรสถานะ Gateway Self-OTA (รับจาก MQTT Callback แล้วค่อยรันใน loop())
bool pendingGatewayOta = false;
bool otaInProgress     = false;
String pendingOtaUrl     = "";
String pendingOtaVersion = "";
String pendingOtaMd5     = "";
bool pendingOtaForce     = false;

// ==========================================
// WATCHDOG, RESET REASON & OTA ROLLBACK HELPERS
// ==========================================
String getResetReasonStr() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON:   return "POWERON";
    case ESP_RST_SW:        return "SW_RESET";
    case ESP_RST_PANIC:     return "PANIC";
    case ESP_RST_INT_WDT:   return "INT_WDT";
    case ESP_RST_TASK_WDT:  return "TASK_WDT";
    case ESP_RST_WDT:       return "OTHER_WDT";
    case ESP_RST_BROWNOUT:  return "BROWNOUT";
    case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
    default:                return "UNKNOWN";
  }
}

void initWatchdog(uint32_t timeoutSec) {
#if defined(ESP_IDF_VERSION_VAL) && (ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 0, 0))
  esp_task_wdt_config_t wdt_config = {
    .timeout_ms = timeoutSec * 1000,
    .idle_core_mask = 0,
    .trigger_panic = true
  };
  esp_err_t st = esp_task_wdt_status(NULL);
  if (st == ESP_ERR_INVALID_STATE) {
    esp_task_wdt_init(&wdt_config);
    esp_task_wdt_add(NULL);
  } else {
    if (st == ESP_ERR_NOT_FOUND) {
      esp_task_wdt_add(NULL);
    }
    esp_task_wdt_reconfigure(&wdt_config);
  }
#else
  esp_task_wdt_init(timeoutSec, true);
  esp_task_wdt_add(NULL);
#endif
  Serial.println("[WDT] Hardware Watchdog enabled (" + String(timeoutSec) + "s)");
}

void confirmOtaImageIfPending() {
  if (otaBootConfirmed) return;
  const esp_partition_t* running = esp_ota_get_running_partition();
  if (!running) {
    otaBootConfirmed = true;
    return;
  }
  esp_ota_img_states_t ota_state;
  if (esp_ota_get_state_partition(running, &ota_state) == ESP_OK) {
    if (ota_state == ESP_OTA_IMG_PENDING_VERIFY) {
      if (esp_ota_mark_app_valid_cancel_rollback() == ESP_OK) {
        Serial.println("[OTA] Running image verified & marked valid (Rollback cancelled)");
      }
    }
  }
  otaBootConfirmed = true;
}

// ==========================================
// ESP32-S3 N16R8 PIN SAFETY & DIAGNOSTICS
// ==========================================
bool isSafeGatewayPin(int pin) {
#ifdef CONFIG_IDF_TARGET_ESP32S3
  if (pin < 1 || pin > 48) return false;
  // ห้ามใช้ขา SPI Flash (26-32) และ OPI PSRAM (33-37) บน N16R8
  if (pin >= 26 && pin <= 37) return false;
  // สงวน Native USB (19-20), UART0 (43-44), Strapping/Input-only (45-46)
  if (pin == 19 || pin == 20 || pin == 43 || pin == 44 || pin == 45 || pin == 46) return false;
  return true;
#else
  if (pin < 1 || pin > 33) return false;
  if (pin >= 6 && pin <= 11) return false;
  return true;
#endif
}

String getRunningPartitionLabel() {
  const esp_partition_t* running = esp_ota_get_running_partition();
  return running ? String(running->label) : String("unknown");
}

void printHardwareDiagnostics() {
  Serial.println("\n==========================================");
  Serial.println("  Smart Classroom Gateway - OTA Phase 2 (S3)");
  Serial.println("==========================================");
  Serial.printf("Chip Model       : %s (Rev %d, %d Cores @ %u MHz)\n",
                ESP.getChipModel(), ESP.getChipRevision(), ESP.getChipCores(), ESP.getCpuFreqMHz());
  Serial.printf("Firmware Version : %s\n", GW_FIRMWARE_VERSION);
  Serial.printf("Reset Reason     : %s\n", bootResetReason.c_str());
  Serial.printf("Flash Size       : %.2f MB\n", ESP.getFlashChipSize() / (1024.0f * 1024.0f));
  Serial.printf("Internal Heap    : %u bytes free\n", ESP.getFreeHeap());

  if (psramFound()) {
    Serial.printf("PSRAM Status     : FOUND (Total: %.2f MB, Free: %.2f MB)\n",
                  ESP.getPsramSize() / (1024.0f * 1024.0f),
                  ESP.getFreePsram() / (1024.0f * 1024.0f));
    void* testBuf = ps_malloc(1024 * 1024);
    if (testBuf != nullptr) {
      Serial.println("PSRAM 1MB Test   : PASS (Ready for OTA Staging Buffer)");
      free(testBuf);
    } else {
      Serial.println("PSRAM 1MB Test   : FAIL (Cannot allocate 1MB in PSRAM)");
    }
  } else {
    Serial.println("PSRAM Status     : NOT FOUND -> Check Arduino IDE Tools > PSRAM: OPI PSRAM");
  }

  const esp_partition_t* running = esp_ota_get_running_partition();
  const esp_partition_t* nextOta = esp_ota_get_next_update_partition(NULL);
  if (running) {
    Serial.printf("Running Partition: %s (%.2f MB)\n",
                  running->label, running->size / (1024.0f * 1024.0f));
  }
  if (nextOta) {
    Serial.printf("Next OTA Slot    : %s (%.2f MB) -> READY\n",
                  nextOta->label, nextOta->size / (1024.0f * 1024.0f));
  } else {
    Serial.println("Next OTA Slot    : NOT SUPPORTED -> Check Partition Scheme!");
  }
  Serial.println("==========================================\n");
}

// ==========================================
// VIRTUAL NODES (Dynamic Array)
// ==========================================
struct VirtualNode {
  String suffix;
  String type;
  int current_pin;
  int status;
  uint16_t telemetry_interval;
  unsigned long last_tel_time;
  bool initial_sent;
};
VirtualNode vNodes[10];
int vNodeCount = 0;

void parsePins(String pinStr, String type, String prefix) {
  pinStr.trim();
  if (pinStr.length() == 0) return;
  int start = 0;
  int idx = 1;
  while (start < pinStr.length() && vNodeCount < 10) {
    int comma = pinStr.indexOf(',', start);
    if (comma == -1) comma = pinStr.length();
    String p = pinStr.substring(start, comma);
    p.trim();
    if (p.length() > 0) {
      int pinNum = p.toInt();
      if (!isSafeGatewayPin(pinNum)) {
        Serial.printf("[WARN] Skipped unsafe GPIO %d for %s (Reserved on ESP32-S3 N16R8)\n", pinNum, type.c_str());
      } else {
        vNodes[vNodeCount].suffix = "-" + prefix + String(idx);
        vNodes[vNodeCount].type = type;
        vNodes[vNodeCount].current_pin = pinNum;
        vNodes[vNodeCount].status = 0;
        vNodes[vNodeCount].telemetry_interval = 120;
        vNodes[vNodeCount].last_tel_time = 0;
        vNodes[vNodeCount].initial_sent = false;
        pinMode(vNodes[vNodeCount].current_pin, OUTPUT);
        digitalWrite(vNodes[vNodeCount].current_pin, LOW);
        vNodeCount++;
        idx++;
      }
    }
    start = comma + 1;
  }
}

// ==========================================
// WEB SERVER HTML (Captive Portal รองรับ S3)
// ==========================================
const char index_html[] PROGMEM = R"rawliteral(
<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gateway Setup (ESP32-S3)</title>
<style>
  body { font-family: 'Segoe UI', sans-serif; background: #f8fafc; padding: 20px; color: #334155; }
  .card { background: #fff; padding: 25px; border-radius: 12px; box-shadow: 0 4px 6px -1px rgba(0,0,0,.1); max-width: 400px; margin: 0 auto; }
  h2 { margin-top: 0; color: #1e293b; font-size: 20px; border-bottom: 1px solid #e2e8f0; padding-bottom: 10px; }
  .form-group { margin-bottom: 16px; }
  label { font-size: 13px; font-weight: 600; display: block; margin-bottom: 2px; }
  .subtext { font-size: 11px; color: #64748b; display: block; margin-bottom: 6px; line-height: 1.3; }
  input, select { width: 100%; padding: 10px; border: 1px solid #cbd5e1; border-radius: 6px; box-sizing: border-box; font-size: 14px; }
  button { width: 100%; background: #3b82f6; color: white; padding: 12px; border: none; border-radius: 6px; font-weight: bold; cursor: pointer; margin-top: 15px; }
  button:hover { background: #2563eb; }
</style>
<script>
  function toggleWifi() {
    var type = document.getElementById("wifi_type").value;
    document.getElementById("personal_div").style.display = type === "0" ? "block" : "none";
    document.getElementById("enterprise_div").style.display = type === "1" ? "block" : "none";
  }
</script>
</head><body onload="toggleWifi()">
<div class="card">
  <h2>⚡ Smart Gateway Setup (S3)</h2>
  <form action="/save" method="POST">
    <div class="form-group">
      <label>Gateway ID</label>
      <input type="text" name="gateway_id" required placeholder="e.g. gateway-r201-001">
    </div>

    <div class="form-group">
      <label>Assigned Room</label>
      <input type="text" name="room_id" required placeholder="e.g. R201">
    </div>

    <div class="form-group">
      <label>Lighting GPIO Pins (Optional)</label>
      <span class="subtext">ESP32-S3 safe pins: 4-18, 38-42 (Avoid 26-37, 19-20)</span>
      <input type="text" name="light_pins" placeholder="e.g. 4, 5">
    </div>

    <div class="form-group">
      <label>Air Control GPIO Pins (Optional)</label>
      <span class="subtext">Comma-separated (leave empty if none)</span>
      <input type="text" name="air_pins" placeholder="e.g. 15, 16">
    </div>

    <div class="form-group">
      <label>Wi-Fi Network Type</label>
      <select id="wifi_type" name="wifi_type" onchange="toggleWifi()">
        <option value="0">Personal Wi-Fi / Hotspot</option>
        <option value="1">Enterprise (PSU 802.1x)</option>
      </select>
    </div>

    <div id="personal_div">
      <div class="form-group">
        <label>Wi-Fi Name (SSID)</label>
        <input type="text" name="ssid_personal">
      </div>
      <div class="form-group">
        <label>Wi-Fi Password</label>
        <input type="password" name="pass_personal">
      </div>
    </div>

    <div id="enterprise_div" style="display:none">
      <div class="form-group">
        <label>Wi-Fi Name (SSID)</label>
        <input type="text" name="ssid_ent" value="PSU WiFi (802.1x)">
      </div>
      <div class="form-group">
        <label>PSU Passport</label>
        <input type="text" name="identity_ent">
      </div>
      <div class="form-group">
        <label>Password</label>
        <input type="password" name="pass_ent">
      </div>
    </div>

    <button type="submit">Save & Reboot</button>
  </form>
</div>
</body></html>
)rawliteral";

void handleSave() {
  preferences.begin("gw_config", false);
  preferences.putString("gateway_id", server.arg("gateway_id"));
  preferences.putString("room_id", server.arg("room_id"));
  preferences.putString("light_pins", server.arg("light_pins"));
  preferences.putString("air_pins", server.arg("air_pins"));

  String w_type = server.arg("wifi_type");
  preferences.putString("wifi_type", w_type);
  if (w_type == "0") {
    preferences.putString("wifi_ssid", server.arg("ssid_personal"));
    preferences.putString("wifi_pass", server.arg("pass_personal"));
  } else {
    preferences.putString("wifi_ssid", server.arg("ssid_ent"));
    preferences.putString("eap_identity", server.arg("identity_ent"));
    preferences.putString("wifi_pass", server.arg("pass_ent"));
  }
  preferences.putBool("is_configured", true);
  preferences.end();

  server.send(200, "text/html", "<h2 style='font-family:sans-serif; text-align:center; margin-top:50px;'>Config Saved! Gateway is rebooting...</h2>");
  delay(2000);
  ESP.restart();
}

// ==========================================
// NODE DIRECTORY & ESP-NOW QUEUE
// ==========================================
struct NodeRecord { String device_id; uint8_t mac[6]; };
NodeRecord nodes[15];
int nodeCount = 0;

void saveNodeMAC(String device_id, const uint8_t * mac_addr) {
  for (int i = 0; i < nodeCount; i++) {
    if (nodes[i].device_id == device_id) {
      memcpy(nodes[i].mac, mac_addr, 6);
      return;
    }
  }
  if (nodeCount < 15) {
    nodes[nodeCount].device_id = device_id;
    memcpy(nodes[nodeCount].mac, mac_addr, 6);
    nodeCount++;
  }
}

typedef struct { uint8_t mac[6]; uint8_t data[250]; int len; } EspNowMessage;
QueueHandle_t espNowQueue;
unsigned long mqttConnectedAt = 0;

// ==========================================
// CENTRALIZED LOG & VIRTUAL NODE FUNCTIONS
// ==========================================
void systemLog(String level, String message) {
  Serial.println("[" + level + "] | " + message);
  if (mqtt.connected()) {
    String logTopic = PREFIX + "/gateways/" + gateway_id + "/log";
    String payload = "{\"level\":\"" + level + "\",\"msg\":\"" + message + "\"}";
    mqtt.publish(logTopic.c_str(), payload.c_str());
  }
}

void sendBuiltInMetadata(String dev_id, String dev_type, int current_pin, uint16_t tel_interval) {
  if (!mqtt.connected()) return;
  StaticJsonDocument<512> doc;
  JsonObject payload = doc.createNestedObject("payload");
  payload["gateway_id"] = gateway_id;
  payload["room_id"] = room_id;
  payload["device_id"] = dev_id;
  payload["device_type"] = dev_type;
  payload["firmware_version"] = GW_FIRMWARE_VERSION;
  JsonObject caps = payload.createNestedObject("capabilities");
  caps["sampling_interval"] = 5;
  caps["telemetry_interval"] = tel_interval;
  JsonObject gpio = caps.createNestedObject("gpio_config");
  gpio["control_pin"] = current_pin;
  doc["type"] = "metadata";
  String mqttPayload;
  serializeJson(doc["payload"], mqttPayload);
  mqtt.publish((PREFIX + "/nodes/" + dev_id + "/metadata").c_str(), mqttPayload.c_str());
  systemLog("INFO", "[Gateway -> MQTT] Tx: Sent METADATA for Built-in Node: " + dev_id +
                    " (Pin: " + String(current_pin) + ", Heartbeat: " + String(tel_interval) + "s)");
}

void sendBuiltInTelemetry(String dev_id, int status) {
  if (!mqtt.connected()) return;
  StaticJsonDocument<256> doc;
  JsonObject payload = doc.createNestedObject("payload");
  payload["gateway_id"] = gateway_id;
  payload["room_id"] = room_id;
  payload["device_id"] = dev_id;
  payload["timestamp"] = "auto";
  payload.createNestedObject("data")["status"] = (status == 1) ? "ON" : "OFF";
  doc["type"] = "telemetry";
  String mqttPayload;
  serializeJson(doc["payload"], mqttPayload);
  mqtt.publish((PREFIX + "/nodes/" + dev_id + "/telemetry").c_str(), mqttPayload.c_str());
}

// ==========================================
// PHASE 2: GATEWAY SELF-OTA ENGINE (HTTP / HTTPS)
// ==========================================
void performGatewaySelfOta() {
  otaInProgress = true;
  String url = pendingOtaUrl;
  String targetVer = pendingOtaVersion;
  String expectedMd5 = pendingOtaMd5;
  bool forceUpdate = pendingOtaForce;

  pendingGatewayOta = false;
  pendingOtaUrl = "";
  pendingOtaVersion = "";
  pendingOtaMd5 = "";
  pendingOtaForce = false;

  if (url.length() == 0 || (!url.startsWith("http://") && !url.startsWith("https://"))) {
    systemLog("ERROR", "[OTA] Invalid firmware URL: " + url);
    otaInProgress = false;
    return;
  }

  if (!forceUpdate && targetVer.length() > 0 && targetVer == String(GW_FIRMWARE_VERSION)) {
    systemLog("INFO", "[OTA] Gateway already running version " + targetVer + " (skipped)");
    otaInProgress = false;
    return;
  }

  const esp_partition_t* nextOta = esp_ota_get_next_update_partition(NULL);
  if (!nextOta) {
    systemLog("ERROR", "[OTA] No OTA partition available! Check Partition Scheme.");
    otaInProgress = false;
    return;
  }

  systemLog("INFO", "[OTA] Starting Self-OTA -> Target: " +
                    (targetVer.length() > 0 ? targetVer : String("unspecified")) +
                    " | Slot: " + String(nextOta->label) + " | URL: " + url);
  mqtt.loop();
  delay(150);

  bool isHttps = url.startsWith("https://");
  WiFiClient plainClient;
  WiFiClientSecure secureClient;
  HTTPClient http;

  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.setTimeout(15000);
  http.setUserAgent("SmartClassroom-Gateway-OTA/" GW_FIRMWARE_VERSION);

  bool began = false;
  if (isHttps) {
    secureClient.setInsecure(); // รองรับ HTTPS (GitHub Releases / Cloud Storage)
    began = http.begin(secureClient, url);
  } else {
    began = http.begin(plainClient, url);
  }

  if (!began) {
    systemLog("ERROR", "[OTA] HTTP client failed to initialize URL");
    otaInProgress = false;
    return;
  }

  esp_task_wdt_reset();
  int httpCode = http.GET();
  esp_task_wdt_reset();

  if (httpCode != HTTP_CODE_OK) {
    systemLog("ERROR", "[OTA] Download failed, HTTP code: " + String(httpCode) +
                       " (" + http.errorToString(httpCode) + ")");
    http.end();
    otaInProgress = false;
    return;
  }

  int contentLength = http.getSize();
  if (contentLength <= 0) {
    systemLog("ERROR", "[OTA] Invalid Content-Length (" + String(contentLength) + "). Server must send file size.");
    http.end();
    otaInProgress = false;
    return;
  }

  if ((size_t)contentLength > nextOta->size) {
    systemLog("ERROR", "[OTA] Firmware too large (" + String(contentLength) +
                       "B > slot " + String(nextOta->size) + "B)");
    http.end();
    otaInProgress = false;
    return;
  }

  if (!Update.begin((size_t)contentLength, U_FLASH)) {
    systemLog("ERROR", "[OTA] Update.begin() failed: " + String(Update.errorString()));
    http.end();
    otaInProgress = false;
    return;
  }

  if (expectedMd5.length() == 32) {
    expectedMd5.toLowerCase();
    Update.setMD5(expectedMd5.c_str());
    Serial.println("[OTA] MD5 verification enabled: " + expectedMd5);
  }

  Serial.printf("[OTA] Downloading & flashing %d bytes to %s...\n", contentLength, nextOta->label);

  WiFiClient* stream = http.getStreamPtr();
  uint8_t buff[4096];
  size_t writtenTotal = 0;
  int lastLoggedPct = -1;
  unsigned long lastDataTime = millis();
  String otaError = "";

  while (writtenTotal < (size_t)contentLength) {
    esp_task_wdt_reset();
    size_t avail = stream->available();
    if (avail > 0) {
      size_t toRead = (avail > sizeof(buff)) ? sizeof(buff) : avail;
      int readLen = stream->readBytes(buff, toRead);
      if (readLen > 0) {
        size_t written = Update.write(buff, (size_t)readLen);
        if (written != (size_t)readLen) {
          otaError = "Flash write error: " + String(Update.errorString());
          break;
        }
        writtenTotal += written;
        lastDataTime = millis();

        int pct = (int)((writtenTotal * 100ULL) / (size_t)contentLength);
        if (pct >= lastLoggedPct + 25 || pct == 100) {
          lastLoggedPct = (pct / 25) * 25;
          Serial.printf("[OTA] Progress: %d%% (%u / %d bytes)\n", pct, (unsigned int)writtenTotal, contentLength);
          if (mqtt.connected()) mqtt.loop();
        }
      }
    } else {
      if (!http.connected() && stream->available() == 0) {
        otaError = "Connection closed early at " + String(writtenTotal) + "/" + String(contentLength) + " bytes";
        break;
      }
      if (millis() - lastDataTime >= OTA_STREAM_TIMEOUT_MS) {
        otaError = "Download stalled (timeout 20s)";
        break;
      }
      delay(10);
    }
  }

  http.end();
  esp_task_wdt_reset();

  if (otaError.length() > 0) {
    Update.abort();
    systemLog("ERROR", "[OTA] Aborted: " + otaError);
    otaInProgress = false;
    return;
  }

  if (Update.end(true)) {
    if (Update.isFinished()) {
      systemLog("INFO", "[OTA] Update SUCCESS (" + String(writtenTotal) + "B flashed to " +
                        String(nextOta->label) + ")! Rebooting Gateway...");
      mqtt.loop();
      delay(600);
      ESP.restart();
    } else {
      systemLog("ERROR", "[OTA] Update not finished: " + String(Update.errorString()));
    }
  } else {
    systemLog("ERROR", "[OTA] Update.end() failed: " + String(Update.errorString()));
  }

  otaInProgress = false;
}

// ==========================================
// ขาลง: รับ JSON จาก Cloud
// ==========================================
void mqttCallback(char* topic, byte* payload, unsigned int length) {
  String topicStr = String(topic);
  String payloadStr = "";
  payloadStr.reserve(length + 1);
  for (unsigned int i = 0; i < length; i++) payloadStr += (char)payload[i];

  // --- 1. คำสั่ง Gateway Self-OTA ---
  String gwOtaTopic = PREFIX + "/gateways/" + gateway_id + "/ota";
  if (topicStr == gwOtaTopic) {
    if (otaInProgress || pendingGatewayOta) {
      systemLog("WARN", "[OTA] Update already in progress -> ignoring duplicate request");
      return;
    }

    StaticJsonDocument<768> doc;
    DeserializationError err = deserializeJson(doc, payloadStr);
    if (err) {
      systemLog("ERROR", "[OTA] Invalid OTA JSON payload: " + String(err.c_str()));
      return;
    }

    JsonObject obj = doc.containsKey("payload") ? doc["payload"].as<JsonObject>() : doc.as<JsonObject>();
    pendingOtaUrl     = obj["url"] | "";
    pendingOtaVersion = obj["version"] | "";
    pendingOtaMd5     = obj["md5"] | "";
    pendingOtaForce   = obj["force"] | false;
    pendingGatewayOta = true;

    systemLog("INFO", "[MQTT -> Gateway] Rx: OTA command queued (Target: " +
                      (pendingOtaVersion.length() > 0 ? pendingOtaVersion : String("latest")) + ")");
    return;
  }

  // --- 2. คำสั่ง Config / Command สำหรับ Built-in และ External Nodes ---
  int lastSlash = topicStr.lastIndexOf('/');
  int secondLastSlash = topicStr.lastIndexOf('/', lastSlash - 1);

  if (secondLastSlash >= 0 && lastSlash > secondLastSlash) {
    String device_id = topicStr.substring(secondLastSlash + 1, lastSlash);
    String endpoint = topicStr.substring(lastSlash + 1);

    int vNodeIndex = -1;
    for (int i = 0; i < vNodeCount; i++) {
      if (device_id == (gateway_id + vNodes[i].suffix)) {
        vNodeIndex = i;
        break;
      }
    }

    if (vNodeIndex != -1) {
      systemLog("INFO", "[MQTT -> Gateway] Rx: " + endpoint + " for Built-in Node " + device_id);

      if (endpoint == "command") {
        StaticJsonDocument<512> doc;
        deserializeJson(doc, payloadStr);
        String action = doc["payload"]["action"].as<String>();

        if (action == "RESET") {
          systemLog("WARN", "[Gateway] Built-in Node " + device_id + " was deleted. Re-registering...");
          sendBuiltInMetadata(device_id, vNodes[vNodeIndex].type, vNodes[vNodeIndex].current_pin, vNodes[vNodeIndex].telemetry_interval);
          return;
        }

        int new_status = (action == "ON") ? 1 : 0;
        digitalWrite(vNodes[vNodeIndex].current_pin, new_status == 1 ? HIGH : LOW);
        vNodes[vNodeIndex].status = new_status;
        systemLog("INFO", "[Gateway] Executed COMMAND (" + action + ") on GPIO " + String(vNodes[vNodeIndex].current_pin));
        sendBuiltInTelemetry(device_id, new_status);
      }
      else if (endpoint == "config") {
        StaticJsonDocument<512> doc;
        deserializeJson(doc, payloadStr);
        JsonObject payloadObj = doc["payload"];

        if (payloadObj.containsKey("telemetry_interval")) {
          uint16_t new_tel = payloadObj["telemetry_interval"] | 120;
          if (new_tel < 5) new_tel = 5;
          vNodes[vNodeIndex].telemetry_interval = new_tel;
          vNodes[vNodeIndex].last_tel_time = millis();

          String key = "tel" + vNodes[vNodeIndex].suffix;
          preferences.begin("gw_config", false);
          preferences.putUShort(key.c_str(), new_tel);
          preferences.end();
          systemLog("INFO", "[Gateway] Updated " + device_id + " Heartbeat to " + String(new_tel) + "s");
        }

        if (payloadObj.containsKey("gpio_config")) {
          JsonObject gpio = payloadObj["gpio_config"];
          int new_pin = -1;
          if (gpio.containsKey("control_pin")) new_pin = gpio["control_pin"];
          else if (gpio.containsKey("out_pin")) new_pin = gpio["out_pin"];

          if (new_pin != -1 && new_pin != vNodes[vNodeIndex].current_pin) {
            if (!isSafeGatewayPin(new_pin)) {
              systemLog("WARN", "[Gateway] Rejected unsafe GPIO " + String(new_pin) + " for " + device_id + " (Reserved on ESP32-S3)");
              return;
            }
            vNodes[vNodeIndex].current_pin = new_pin;

            String new_l_pins = "";
            String new_a_pins = "";
            for (int i = 0; i < vNodeCount; i++) {
              if (vNodes[i].type == "lighting") {
                if (new_l_pins.length() > 0) new_l_pins += ",";
                new_l_pins += String(vNodes[i].current_pin);
              } else {
                if (new_a_pins.length() > 0) new_a_pins += ",";
                new_a_pins += String(vNodes[i].current_pin);
              }
            }
            preferences.begin("gw_config", false);
            preferences.putString("light_pins", new_l_pins);
            preferences.putString("air_pins", new_a_pins);
            preferences.end();
            systemLog("INFO", "[Gateway] Configured " + device_id + " to GPIO " + String(new_pin) + " (Rebooting...)");
            delay(1000);
            ESP.restart();
          }
        }
      }
      return;
    }

    // --- ส่วนการส่งต่อไปยัง External Node ด้วย ESP-NOW ---
    systemLog("INFO", "[MQTT -> Gateway] Rx: " + endpoint + " from Platform for " + device_id);

    uint8_t* targetMac = nullptr;
    for (int i = 0; i < nodeCount; i++) {
      if (nodes[i].device_id == device_id) {
        targetMac = nodes[i].mac;
        break;
      }
    }

    if (targetMac != nullptr) {
      esp_now_peer_info_t peerInfo = {};
      memcpy(peerInfo.peer_addr, targetMac, 6);
      peerInfo.channel = 0;
      peerInfo.encrypt = false;
      if (!esp_now_is_peer_exist(targetMac)) esp_now_add_peer(&peerInfo);

      StaticJsonDocument<512> doc;
      deserializeJson(doc, payloadStr);
      JsonObject payloadObj = doc["payload"];

      if (endpoint == "config") {
        ConfigPacket cmd = {};
        cmd.msg_type = MSG_TYPE_CONFIG;
        cmd.sampling_interval = payloadObj["sampling_interval"] | 5;
        cmd.telemetry_interval = payloadObj["telemetry_interval"] | 300;
        cmd.pin_1 = PIN_UNASSIGNED;
        cmd.pin_2 = PIN_UNASSIGNED;
        cmd.pin_3 = PIN_UNASSIGNED;
        cmd.pin_4 = PIN_UNASSIGNED;

        if (payloadObj.containsKey("gpio_config")) {
          JsonObject gpio = payloadObj["gpio_config"];

          if (gpio.containsKey("control_pin")) cmd.pin_1 = gpio["control_pin"];
          else if (gpio.containsKey("out_pin")) cmd.pin_1 = gpio["out_pin"];
          else if (gpio.containsKey("rx_pin")) {
            cmd.pin_1 = gpio["rx_pin"];
            if (gpio.containsKey("tx_pin")) cmd.pin_2 = gpio["tx_pin"];
          }
          else if (gpio.containsKey("sensor_pin")) {
            cmd.pin_1 = gpio["sensor_pin"];
            if (gpio.containsKey("dht_pin")) cmd.pin_2 = gpio["dht_pin"];
            if (gpio.containsKey("sda_pin")) cmd.pin_3 = gpio["sda_pin"];
            if (gpio.containsKey("scl_pin")) cmd.pin_4 = gpio["scl_pin"];
          }
        }
        esp_now_send(targetMac, (uint8_t *)&cmd, sizeof(cmd));
        systemLog("INFO", "[Gateway -> ESP-NOW] Tx: Forwarded CONFIG to Node: " + device_id);
      }
      else if (endpoint == "command") {
        CommandPacket cmd = {};
        cmd.msg_type = MSG_TYPE_COMMAND;
        String action = payloadObj["action"].as<String>();
        if (action == "ON") cmd.command_code = CMD_ON;
        else if (action == "OFF") cmd.command_code = CMD_OFF;
        else if (action == "RESET") cmd.command_code = CMD_FACTORY_RESET;
        esp_now_send(targetMac, (uint8_t *)&cmd, sizeof(cmd));
        systemLog("INFO", "[Gateway -> ESP-NOW] Tx: Forwarded COMMAND (" + action + ") to Node: " + device_id);
      }
    } else {
      systemLog("WARN", "[Gateway] Error: Cannot forward to " + device_id + " (MAC Address not found)");
    }
  }
}

#if ESP_IDF_VERSION_MAJOR >= 5
void OnDataRecv(const esp_now_recv_info_t * recv_info, const uint8_t *incomingData, int len) {
  if (!recv_info || !incomingData || len <= 0 || len > 250) return;
  const uint8_t * mac = recv_info->src_addr;
  EspNowMessage msg;
  memcpy(msg.mac, mac, 6);
  memcpy(msg.data, incomingData, len);
  msg.len = len;
  xQueueSendFromISR(espNowQueue, &msg, NULL);
}
#else
void OnDataRecv(const uint8_t * mac, const uint8_t *incomingData, int len) {
  if (!mac || !incomingData || len <= 0 || len > 250) return;
  EspNowMessage msg;
  memcpy(msg.mac, mac, 6);
  memcpy(msg.data, incomingData, len);
  msg.len = len;
  xQueueSendFromISR(espNowQueue, &msg, NULL);
}
#endif

void processEspNowData(const uint8_t * mac, const uint8_t *incomingData, int len) {
  uint8_t msgType = incomingData[0];

  // ตอบ LOCAL_ACK ทันทีเป็นอันดับแรกก่อนทำงานกับ MQTT
  if (msgType == MSG_TYPE_METADATA && len == sizeof(MetadataPacket)) {
    if (!esp_now_is_peer_exist(mac)) {
      esp_now_peer_info_t peerInfo = {};
      memcpy(peerInfo.peer_addr, mac, 6);
      peerInfo.channel = 0;
      peerInfo.encrypt = false;
      esp_now_add_peer(&peerInfo);
    }
    uint8_t ack_msg = MSG_TYPE_LOCAL_ACK;
    esp_now_send(mac, &ack_msg, 1);
  }

  StaticJsonDocument<512> doc;
  JsonObject payload = doc.createNestedObject("payload");
  payload["gateway_id"] = gateway_id;
  payload["room_id"] = room_id;
  String device_id_str = "";
  String topicType = "";

  if (msgType == MSG_TYPE_TELEMETRY && len == sizeof(TelemetryPacket)) {
    TelemetryPacket* pkt = (TelemetryPacket*) incomingData;
    device_id_str = String(pkt->device_id);
    payload["device_id"] = device_id_str;
    payload["timestamp"] = "auto";
    JsonObject data = payload.createNestedObject("data");

    data["status"] = (pkt->status == 1) ? "ON" : "OFF";
    data["occupancy"] = (pkt->status == 1) ? true : false;

    if (pkt->power_usage_watts > 0) data["power_usage_watts"] = pkt->power_usage_watts;

    if (pkt->temperature > 0 || pkt->humidity > 0 || pkt->lux > 0) {
      data["temperature"] = pkt->temperature;
      data["humidity"] = pkt->humidity;
      data["light_lux"] = pkt->lux;
    }

    doc["type"] = "telemetry";
    topicType = "telemetry";
    systemLog("INFO", "[ESP-NOW -> Gateway] Rx: TELEMETRY from " + device_id_str);
  }
  else if (msgType == MSG_TYPE_METADATA && len == sizeof(MetadataPacket)) {
    MetadataPacket* pkt = (MetadataPacket*) incomingData;
    device_id_str = String(pkt->device_id);
    payload["device_id"] = device_id_str;
    payload["device_type"] = String(pkt->device_type);
    payload["firmware_version"] = String(pkt->firmware_version);
    doc["type"] = "metadata";
    topicType = "metadata";
    systemLog("INFO", "[ESP-NOW -> Gateway] Rx: METADATA from " + device_id_str + " (LOCAL_ACK sent)");
  } else {
    return;
  }

  saveNodeMAC(device_id_str, mac);

  if (mqtt.connected()) {
    String mqttPayload;
    serializeJson(doc["payload"], mqttPayload);
    mqtt.publish((PREFIX + "/nodes/" + device_id_str + "/" + topicType).c_str(), mqttPayload.c_str());
    systemLog("INFO", "[Gateway -> MQTT] Tx: Forwarded " + topicType + " to Cloud for " + device_id_str);
  } else {
    Serial.println("[WARN] | MQTT offline: skipped Cloud forward for " + device_id_str);
  }
}

// ==========================================
// NON-BLOCKING WI-FI & MQTT RECOVERY
// ==========================================
void handleNetworkRecovery(unsigned long now) {
  if (WiFi.status() != WL_CONNECTED) {
    if (wifiDisconnectedAt == 0) {
      wifiDisconnectedAt = now;
      lastWifiRetryTime = now;
      Serial.println("[Wi-Fi] Disconnected! Starting non-blocking recovery...");
    } else if (now - wifiDisconnectedAt >= WIFI_OFFLINE_REBOOT) {
      Serial.println("[Wi-Fi] Offline > 3 min -> Rebooting Gateway...");
      delay(500);
      ESP.restart();
    } else if (now - lastWifiRetryTime >= WIFI_RETRY_INTERVAL) {
      lastWifiRetryTime = now;
      Serial.println("[Wi-Fi] Attempting reconnect...");
      WiFi.reconnect();
    }
    return;
  } else if (wifiDisconnectedAt != 0) {
    wifiDisconnectedAt = 0;
    Serial.println("[Wi-Fi] Reconnected! IP: " + WiFi.localIP().toString() + " | Ch: " + String(WiFi.channel()));
  }

  if (!mqtt.connected()) {
    if (mqttDisconnectedAt == 0) {
      mqttDisconnectedAt = now;
    } else if (now - mqttDisconnectedAt >= MQTT_OFFLINE_REBOOT) {
      Serial.println("[MQTT] Offline > 5 min -> Rebooting Gateway...");
      delay(500);
      ESP.restart();
    }

    if (firstMqttAttempt || (now - lastMqttRetryTime >= MQTT_RETRY_INTERVAL)) {
      firstMqttAttempt = false;
      lastMqttRetryTime = now;
      Serial.print("[MQTT] Attempting connection...");
      String statusTopic = PREFIX + "/gateways/" + gateway_id + "/status";
      String offlinePayload = "{\"status\": \"offline\"}";
      String onlinePayload = "{\"status\": \"online\"}";

      if (mqtt.connect(gateway_id.c_str(), statusTopic.c_str(), 1, true, offlinePayload.c_str())) {
        Serial.println(" CONNECTED!");
        mqttDisconnectedAt = 0;
        confirmOtaImageIfPending();

        mqtt.publish(statusTopic.c_str(), onlinePayload.c_str(), true);
        String bootSummary = "[MQTT] S3 Gateway online (FW:" + String(GW_FIRMWARE_VERSION) +
                             ", Part:" + getRunningPartitionLabel() +
                             ", Ch:" + String(WiFi.channel()) +
                             ", Uptime:" + String(now / 1000UL) + "s" +
                             ", Reset:" + bootResetReason +
                             ", Heap:" + String(ESP.getFreeHeap() / 1024) + "KB" +
                             ", PSRAM:" + String(ESP.getFreePsram() / 1024) + "KB)";
        systemLog("INFO", bootSummary);

        mqttConnectedAt = now;
        for (int i = 0; i < vNodeCount; i++) {
          sendBuiltInMetadata(gateway_id + vNodes[i].suffix, vNodes[i].type, vNodes[i].current_pin, vNodes[i].telemetry_interval);
          vNodes[i].initial_sent = false;
        }

        mqtt.subscribe((PREFIX + "/nodes/+/config").c_str());
        mqtt.subscribe((PREFIX + "/nodes/+/command").c_str());
        mqtt.subscribe((PREFIX + "/gateways/" + gateway_id + "/ota").c_str());
      } else {
        Serial.print(" FAILED, rc=");
        Serial.print(mqtt.state());
        Serial.println(" -> Retry in 5s");
      }
    }
  } else {
    mqttDisconnectedAt = 0;
    mqtt.loop();
  }
}

// ==========================================
// SETUP & BOOT LOGIC
// ==========================================
void setup() {
  Serial.begin(115200);
  unsigned long serialWait = millis();
  while (!Serial && (millis() - serialWait < 1500)) { delay(10); }

  bootResetReason = getResetReasonStr();
  printHardwareDiagnostics();

  pinMode(0, INPUT_PULLUP);
  delay(100);
  if (digitalRead(0) == LOW) {
    Serial.println("\n[SYSTEM] BOOT Button pressed. Erasing Configuration...");
    preferences.begin("gw_config", false);
    preferences.clear();
    preferences.end();
    delay(1000);
  }

  preferences.begin("gw_config", true);
  is_configured = preferences.getBool("is_configured", false);
  gateway_id = preferences.getString("gateway_id", "");
  room_id = preferences.getString("room_id", "");
  String l_pins_str = preferences.getString("light_pins", "");
  String a_pins_str = preferences.getString("air_pins", "");
  wifi_type = preferences.getString("wifi_type", "0");
  wifi_ssid = preferences.getString("wifi_ssid", "");
  wifi_pass = preferences.getString("wifi_pass", "");
  eap_identity = preferences.getString("eap_identity", "");
  preferences.end();

  if (!is_configured) {
    Serial.println("\n[SYSTEM] Gateway not configured. Starting Setup Portal...");
    WiFi.mode(WIFI_AP);
    WiFi.softAP("SmartClass-Gateway-Setup");
    Serial.println("Connect to Wi-Fi: SmartClass-Gateway-Setup");
    Serial.println("Go to IP: 192.168.4.1");
    server.on("/", []() { server.send(200, "text/html", index_html); });
    server.on("/save", HTTP_POST, handleSave);
    server.begin();
    while (true) { server.handleClient(); delay(10); }
  }

  vNodeCount = 0;
  parsePins(l_pins_str, "lighting", "L");
  parsePins(a_pins_str, "air_control", "A");
  preferences.begin("gw_config", true);
  for (int i = 0; i < vNodeCount; i++) {
    String key = "tel" + vNodes[i].suffix;
    vNodes[i].telemetry_interval = preferences.getUShort(key.c_str(), 120);
  }
  preferences.end();

  initWatchdog(WDT_TIMEOUT_SEC);

  espNowQueue = xQueueCreate(20, sizeof(EspNowMessage));

#if EXPERIMENT_MODE
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  esp_wifi_set_promiscuous(true);
  esp_wifi_set_channel(EXPERIMENT_CHANNEL, WIFI_SECOND_CHAN_NONE);
  esp_wifi_set_promiscuous(false);
  if (esp_now_init() != ESP_OK) {
    Serial.println("[ERROR] ESP-NOW init failed! Rebooting...");
    delay(2000);
    ESP.restart();
  }
  esp_now_register_recv_cb(OnDataRecv);
#else
  WiFi.persistent(false);
  WiFi.setAutoReconnect(true);
  WiFi.disconnect(true);
  WiFi.mode(WIFI_AP_STA);
  WiFi.setSleep(false);

  if (wifi_type == "1") {
#if ESP_IDF_VERSION_MAJOR >= 5
    esp_eap_client_set_identity((uint8_t *)eap_identity.c_str(), eap_identity.length());
    esp_eap_client_set_username((uint8_t *)eap_identity.c_str(), eap_identity.length());
    esp_eap_client_set_password((uint8_t *)wifi_pass.c_str(), wifi_pass.length());
    esp_wifi_sta_enterprise_enable();
#else
    esp_wifi_sta_wpa2_ent_set_identity((uint8_t *)eap_identity.c_str(), eap_identity.length());
    esp_wifi_sta_wpa2_ent_set_username((uint8_t *)eap_identity.c_str(), eap_identity.length());
    esp_wifi_sta_wpa2_ent_set_password((uint8_t *)wifi_pass.c_str(), wifi_pass.length());
    esp_wifi_sta_wpa2_ent_enable();
#endif
    WiFi.begin(wifi_ssid.c_str());
  } else {
    WiFi.begin(wifi_ssid.c_str(), wifi_pass.c_str());
  }

  Serial.print("[Wi-Fi] Connecting to " + wifi_ssid);
  unsigned long wifiBootStart = millis();
  while (WiFi.status() != WL_CONNECTED) {
    esp_task_wdt_reset();
    if (millis() - wifiBootStart >= WIFI_BOOT_TIMEOUT_MS) {
      Serial.println("\n[Wi-Fi] Boot connect timeout (60s) -> Rebooting Gateway...");
      delay(500);
      ESP.restart();
    }
    delay(500);
    Serial.print(".");
  }
  Serial.printf("\n[Wi-Fi] Connected! IP: %s | Channel: %d | MAC: %s\n",
                WiFi.localIP().toString().c_str(), WiFi.channel(), WiFi.macAddress().c_str());

  if (esp_now_init() != ESP_OK) {
    Serial.println("[ERROR] ESP-NOW init failed! Rebooting...");
    delay(2000);
    ESP.restart();
  }
  esp_now_register_recv_cb(OnDataRecv);

  mqtt.setBufferSize(1024);
  mqtt.setSocketTimeout(5);
  mqtt.setKeepAlive(60);
  mqtt.setServer(MQTT_BROKER, MQTT_PORT);
  mqtt.setCallback(mqttCallback);
#endif
}

void loop() {
  esp_task_wdt_reset();

#if !EXPERIMENT_MODE
  unsigned long now = millis();

  // 1. ดูแลการเชื่อมต่อ Wi-Fi และ MQTT แบบไม่บล็อก
  handleNetworkRecovery(now);

  // 2. ทำงาน Gateway Self-OTA เมื่อได้รับคำสั่งจาก MQTT
  if (pendingGatewayOta && WiFi.status() == WL_CONNECTED) {
    performGatewaySelfOta();
    return;
  }

  // 3. เคลียร์คิว ESP-NOW ทั้งหมดทันที
  EspNowMessage qMsg;
  while (xQueueReceive(espNowQueue, &qMsg, 0) == pdTRUE) {
    processEspNowData(qMsg.mac, qMsg.data, qMsg.len);
    esp_task_wdt_reset();
  }

  // 4. ส่ง Heartbeat ของ Virtual Nodes เมื่อ MQTT ออนไลน์
  if (mqtt.connected()) {
    for (int i = 0; i < vNodeCount; i++) {
      unsigned long intervalMs = (unsigned long)vNodes[i].telemetry_interval * 1000UL;

      if (!vNodes[i].initial_sent && (now - mqttConnectedAt >= 3000UL)) {
        sendBuiltInTelemetry(gateway_id + vNodes[i].suffix, vNodes[i].status);
        vNodes[i].last_tel_time = now;
        vNodes[i].initial_sent = true;
      } else if (vNodes[i].initial_sent && (now - vNodes[i].last_tel_time >= intervalMs)) {
        sendBuiltInTelemetry(gateway_id + vNodes[i].suffix, vNodes[i].status);
        vNodes[i].last_tel_time = now;
      }
    }
  }
#endif
}
