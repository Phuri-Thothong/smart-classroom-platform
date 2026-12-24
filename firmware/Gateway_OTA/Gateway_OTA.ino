#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Update.h>
#include <MD5Builder.h>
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
#define GW_FIRMWARE_VERSION "1.4.6-S3"

// ==========================================
// PULSE CONTACTOR CONTROL (K1=ON, K2=OFF) & AC FEEDBACK
// ==========================================
#define USE_PULSE_CONTACTOR     1      // 1 = โหมดพัลส์ K1/K2 ร่วมกับปุ่มกด 220V | 0 = โหมดรีเลย์ค้างเดิม
#define RELAY_ACTIVE_LOW        1      // 1 = Active Low (รีเลย์ 4 ช่องทั่วไป) | 0 = Active High (เปลี่ยนตามผลเช็ก)
#define PULSE_ON_PIN            4      // K1 (COM-NO) สั่งเปิด Contactor
#define PULSE_OFF_PIN           5      // K2 (COM-NC) สั่งตัดคอยล์ Contactor
#define PULSE_DURATION_MS       400UL  // ความกว้างพัลส์ 400ms
#define USE_AC_FEEDBACK         0      // 0 = ยังไม่มีบอร์ด Optocoupler | 1 = ต่อเข้า AC_FEEDBACK_PIN แล้ว
#define AC_FEEDBACK_PIN         6      // ขารับสัญญาณจาก Optocoupler 220V (GPIO ปลอดภัยของ S3)
#define AC_FEEDBACK_ACTIVE_LOW  1      // 1 = มีไฟ 220V แล้วอ่านได้ LOW (PC817 ทั่วไป) | 0 = อ่านได้ HIGH

// ==========================================
// AUTO-RECOVERY, WATCHDOG & OTA CONFIGURATION
// ==========================================
const uint32_t WDT_TIMEOUT_SEC             = 30;               // บังคับรีบูตหาก loop ค้างเกิน 30 วินาที
const unsigned long WIFI_BOOT_TIMEOUT_MS   = 60000UL;          // ต่อ Wi-Fi ตอนบูตไม่ได้เกิน 60 วินาที -> รีบูต
const unsigned long WIFI_RETRY_INTERVAL    = 15000UL;          // ลองต่อ Wi-Fi ใหม่ทุก 15 วินาที
const unsigned long WIFI_OFFLINE_REBOOT    = 180000UL;         // Wi-Fi หลุดต่อเนื่องเกิน 3 นาที -> รีบูต
const unsigned long MQTT_RETRY_INTERVAL    = 5000UL;           // ลองต่อ MQTT ใหม่ทุก 5 วินาที
const unsigned long MQTT_OFFLINE_REBOOT    = 300000UL;         // MQTT หลุดต่อเนื่องเกิน 5 นาที -> รีบูต
const unsigned long OTA_STREAM_TIMEOUT_MS  = 20000UL;          // ดาวน์โหลด OTA ค้างไม่มีข้อมูลเกิน 20 วินาที -> ยกเลิก
const size_t        NODE_OTA_MAX_BYTES     = 1966080UL;        // เพดานไฟล์ Node .bin (1.9 MB ตาม Minimal SPIFFS)
const uint16_t      NODE_OTA_HTTP_PORT     = 8080;             // พอร์ต SoftAP HTTP Server สำหรับ Mode B
const unsigned long NODE_OTA_HTTP_WAIT_MS  = 45000UL;          // เวลารอ Node ดึงไฟล์จาก SoftAP สูงสุด 45 วินาที
const unsigned long GW_INFO_INTERVAL_MS    = 60000UL;          // ส่งข้อมูลสุขภาพ Gateway (/info) ทุก 60 วินาที
const unsigned long WIFI_TEST_TIMEOUT_MS   = 25000UL;          // เวลารอเชื่อม Wi-Fi ใหม่สูงสุด 25 วินาที ก่อน Rollback
const unsigned long WIFI_MQTT_VERIFY_MS    = 25000UL;          // เวลารอยืนยัน MQTT หลังต่อ Wi-Fi ใหม่ ก่อน Rollback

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

// บัฟเฟอร์ Static 4KB สำหรับงานสตรีม OTA (ลดภาระ Stack)
static uint8_t otaIoBuf[4096];

// ตัวแปรติดตามสถานะ Auto-Recovery
unsigned long wifiDisconnectedAt = 0;
unsigned long lastWifiRetryTime  = 0;
unsigned long mqttDisconnectedAt = 0;
unsigned long lastMqttRetryTime  = 0;
bool firstMqttAttempt = true;
bool otaBootConfirmed = false;

// ตัวแปรสถานะ Gateway Self-OTA (เฟส 2)
bool pendingGatewayOta   = false;
bool otaInProgress       = false;
String pendingOtaUrl     = "";
String pendingOtaVersion = "";
String pendingOtaMd5     = "";
bool pendingOtaForce     = false;

// ตัวแปรสถานะ Node OTA (เฟส 3: Hybrid Mode A + Mode B)
bool pendingNodeOta          = false;
String pendingNodeOtaId      = "";
String pendingNodeOtaUrl     = "";
String pendingNodeOtaVersion = "";
String pendingNodeOtaMd5     = "";
String pendingNodeOtaMode    = "auto"; // "auto" | "espnow" | "http"

// ตัวแปรสถานะ Gateway Management (เฟส 5)
unsigned long lastGwInfoTime = 0;
bool pendingGatewayReboot    = false;

// ตัวแปรสถานะ Remote Wi-Fi Config & Fail-safe Rollback (เฟส 5.2)
bool pendingWifiUpdate          = false;
String pendingWifiType          = "0";
String pendingWifiSsid          = "";
String pendingWifiPass          = "";
String pendingWifiIdentity      = "";
bool wifiPendingVerify          = false;
unsigned long wifiVerifyStartMs = 0;
bool wifiRollbackNotice         = false;
String wifiRollbackReason       = "";

// Forward Declarations
void processEspNowData(const uint8_t * mac, const uint8_t *incomingData, int len);
void systemLog(String level, String message);
void sendBuiltInTelemetry(String dev_id, int status);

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
  Serial.println("  Smart Classroom Gateway - OTA Phase 3 (S3)");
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
      Serial.println("PSRAM 1MB Test   : PASS (Ready for Hybrid Node OTA)");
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
#if USE_PULSE_CONTACTOR
        // ตั้งสถานะ OFF ก่อนเปิด OUTPUT เพื่อกันรีเลย์ Active Low กระตุกตอนบูต
        digitalWrite(vNodes[vNodeCount].current_pin, RELAY_ACTIVE_LOW ? HIGH : LOW);
        pinMode(vNodes[vNodeCount].current_pin, OUTPUT);
        digitalWrite(vNodes[vNodeCount].current_pin, RELAY_ACTIVE_LOW ? HIGH : LOW);
#else
        pinMode(vNodes[vNodeCount].current_pin, OUTPUT);
        digitalWrite(vNodes[vNodeCount].current_pin, LOW);
#endif
        vNodeCount++;
        idx++;
      }
    }
    start = comma + 1;
  }
}

int activePulsePin = -1;
unsigned long pulseStartMs = 0;

unsigned long lastFeedbackPollMs = 0;
int feedbackCandidateState = -1;
int feedbackStableCount = 0;

void relayWrite(int pin, bool active) {
#if RELAY_ACTIVE_LOW
  digitalWrite(pin, active ? LOW : HIGH);
#else
  digitalWrite(pin, active ? HIGH : LOW);
#endif
}

void triggerRelayPulse(int pin) {
  // ปิดพัลส์เก่าก่อนเสมอ กัน K1 และ K2 ทำงานชนกัน
  if (activePulsePin != -1 && activePulsePin != pin) {
    relayWrite(activePulsePin, false);
  }
  relayWrite(pin, true);
  activePulsePin = pin;
  pulseStartMs = millis();
}

void handleRelayPulse(unsigned long now) {
  if (activePulsePin != -1 && (now - pulseStartMs >= PULSE_DURATION_MS)) {
    relayWrite(activePulsePin, false);
    activePulsePin = -1;
  }
}

void clearActiveRelayPulse() {
  if (activePulsePin != -1) {
    relayWrite(activePulsePin, false);
    activePulsePin = -1;
  }
}

void handleAcFeedback(unsigned long now) {
#if USE_AC_FEEDBACK
  if (vNodeCount <= 0 || (now - lastFeedbackPollMs < 100UL)) return;
  lastFeedbackPollMs = now;

  int raw = digitalRead(AC_FEEDBACK_PIN);
  int isOn = AC_FEEDBACK_ACTIVE_LOW ? (raw == LOW ? 1 : 0) : (raw == HIGH ? 1 : 0);

  if (isOn == feedbackCandidateState) {
    if (feedbackStableCount < 3) feedbackStableCount++;
  } else {
    feedbackCandidateState = isOn;
    feedbackStableCount = 1;
  }

  if (feedbackStableCount >= 3 && vNodes[0].status != feedbackCandidateState) {
    vNodes[0].status = feedbackCandidateState;
    String devId = gateway_id + vNodes[0].suffix;
    systemLog("INFO", "[AC-FB] Physical state changed -> " + String(isOn == 1 ? "ON" : "OFF") + " for " + devId);
    sendBuiltInTelemetry(devId, vNodes[0].status);
  }
#else
  (void)now;
#endif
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
      <input type="text" name="gateway_id" required placeholder="Enter gateway ID">
    </div>

    <div class="form-group">
      <label>Assigned Room</label>
      <input type="text" name="room_id" required placeholder="Enter room ID">
    </div>

    <div class="form-group">
      <label>Lighting GPIO Pins (Optional)</label>
      <span class="subtext">ESP32-S3 safe pins: 4-18, 38-42 (Avoid 26-37, 19-20)</span>
      <input type="text" name="light_pins" placeholder="Comma-separated GPIO pins">
    </div>

    <div class="form-group">
      <label>Air Control GPIO Pins (Optional)</label>
      <span class="subtext">Leave empty if no built-in relays are connected</span>
      <input type="text" name="air_pins" placeholder="Comma-separated GPIO pins">
    </div>

    <div class="form-group">
      <label>Wi-Fi Network Type</label>
      <select id="wifi_type" name="wifi_type" onchange="toggleWifi()">
        <option value="0">Personal Wi-Fi / Hotspot</option>
        <option value="1">Enterprise (802.1x)</option>
      </select>
    </div>

    <div id="personal_div">
      <div class="form-group">
        <label>Wi-Fi Name (SSID)</label>
        <input type="text" name="ssid_personal" placeholder="Enter Wi-Fi network name (SSID)">
      </div>
      <div class="form-group">
        <label>Wi-Fi Password</label>
        <input type="password" name="pass_personal" placeholder="Enter password (leave blank if open)">
      </div>
    </div>

    <div id="enterprise_div" style="display:none">
      <div class="form-group">
        <label>Wi-Fi Name (SSID)</label>
        <input type="text" name="ssid_ent" placeholder="Enter Wi-Fi network name (SSID)">
      </div>
      <div class="form-group">
        <label>Username / Identity</label>
        <input type="text" name="identity_ent" placeholder="Enter 802.1x username or identity">
      </div>
      <div class="form-group">
        <label>Password</label>
        <input type="password" name="pass_ent" placeholder="Enter password">
      </div>
    </div>

    <button type="submit">Save &amp; Reboot</button>
  </form>
</div>
</body></html>
)rawliteral";

void handleSave() {
  String gwId   = server.arg("gateway_id"); gwId.trim();
  String rmId   = server.arg("room_id");    rmId.trim();
  String lPins  = server.arg("light_pins"); lPins.trim();
  String aPins  = server.arg("air_pins");   aPins.trim();
  String w_type = server.arg("wifi_type");  w_type.trim();

  preferences.begin("gw_config", false);
  preferences.putString("gateway_id", gwId);
  preferences.putString("room_id", rmId);
  preferences.putString("light_pins", lPins);
  preferences.putString("air_pins", aPins);

  preferences.putString("wifi_type", w_type);
  if (w_type == "0") {
    String ssidP = server.arg("ssid_personal"); ssidP.trim();
    preferences.putString("wifi_ssid", ssidP);
    preferences.putString("wifi_pass", server.arg("pass_personal"));
  } else {
    String ssidE = server.arg("ssid_ent");     ssidE.trim();
    String idEnt = server.arg("identity_ent"); idEnt.trim();
    preferences.putString("wifi_ssid", ssidE);
    preferences.putString("eap_identity", idEnt);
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

void saveNodeTableToNvs() {
  preferences.begin("gw_nodes", false);
  preferences.putInt("count", nodeCount);
  for (int i = 0; i < nodeCount; i++) {
    String idKey = "id" + String(i);
    String macKey = "m" + String(i);
    preferences.putString(idKey.c_str(), nodes[i].device_id);
    preferences.putBytes(macKey.c_str(), nodes[i].mac, 6);
  }
  preferences.end();
}

void loadNodeTableFromNvs() {
  preferences.begin("gw_nodes", true);
  int savedCount = preferences.getInt("count", 0);
  if (savedCount < 0) savedCount = 0;
  if (savedCount > 15) savedCount = 15;

  nodeCount = 0;
  for (int i = 0; i < savedCount; i++) {
    String idKey = "id" + String(i);
    String macKey = "m" + String(i);
    String devId = preferences.getString(idKey.c_str(), "");
    uint8_t macBuf[6] = {0};
    size_t readBytes = preferences.getBytes(macKey.c_str(), macBuf, 6);
    if (devId.length() > 0 && readBytes == 6) {
      nodes[nodeCount].device_id = devId;
      memcpy(nodes[nodeCount].mac, macBuf, 6);
      nodeCount++;
    }
  }
  preferences.end();
  Serial.printf("[NVS] Restored %d cached node MAC(s) from flash\n", nodeCount);
}

void saveNodeMAC(String device_id, const uint8_t * mac_addr) {
  for (int i = 0; i < nodeCount; i++) {
    if (nodes[i].device_id == device_id) {
      if (memcmp(nodes[i].mac, mac_addr, 6) != 0) {
        memcpy(nodes[i].mac, mac_addr, 6);
        saveNodeTableToNvs();
      }
      return;
    }
  }
  if (nodeCount < 15) {
    nodes[nodeCount].device_id = device_id;
    memcpy(nodes[nodeCount].mac, mac_addr, 6);
    nodeCount++;
    saveNodeTableToNvs();
  }
}

bool findNodeMAC(const String& device_id, uint8_t outMac[6]) {
  for (int i = 0; i < nodeCount; i++) {
    if (nodes[i].device_id == device_id) {
      memcpy(outMac, nodes[i].mac, 6);
      return true;
    }
  }
  return false;
}

void ensureEspNowPeer(const uint8_t* mac) {
  if (!esp_now_is_peer_exist(mac)) {
    esp_now_peer_info_t peerInfo = {};
    memcpy(peerInfo.peer_addr, mac, 6);
    peerInfo.channel = 0;
    peerInfo.encrypt = false;
    esp_now_add_peer(&peerInfo);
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
    String safeMsg = message;
    safeMsg.replace("\"", "'");
    String logTopic = PREFIX + "/gateways/" + gateway_id + "/log";
    String payload = "{\"level\":\"" + level + "\",\"msg\":\"" + safeMsg + "\"}";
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

void publishOtaProgress(const String& targetType, const String& targetId,
                        const String& stage, int progress,
                        const String& mode = "", const String& version = "",
                        const String& message = "", const String& status = "in_progress") {
  if (!mqtt.connected()) return;

  int safePct = progress;
  if (safePct < 0) safePct = 0;
  if (safePct > 100) safePct = 100;

  StaticJsonDocument<384> doc;
  doc["target_type"] = targetType;
  doc["target_id"] = targetId;
  doc["gateway_id"] = gateway_id;
  doc["stage"] = stage;
  doc["progress"] = safePct;
  doc["status"] = status;
  if (mode.length() > 0) doc["mode"] = mode;
  if (version.length() > 0) doc["version"] = version;
  if (message.length() > 0) doc["message"] = message;

  String out;
  serializeJson(doc, out);
  String topic = (targetType == "gateway")
                   ? (PREFIX + "/gateways/" + targetId + "/ota/progress")
                   : (PREFIX + "/nodes/" + targetId + "/ota/progress");
  mqtt.publish(topic.c_str(), out.c_str());
  mqtt.loop();
}

void publishGatewayInfo() {
  if (!mqtt.connected()) return;

  StaticJsonDocument<768> doc;
  doc["gateway_id"]        = gateway_id;
  doc["room_id"]           = room_id;
  doc["firmware_version"]  = GW_FIRMWARE_VERSION;
  doc["partition_slot"]    = getRunningPartitionLabel();
  doc["wifi_ssid"]         = wifi_ssid;
  doc["wifi_type"]         = wifi_type;
  doc["wifi_channel"]      = WiFi.channel();
  doc["wifi_rssi"]         = WiFi.RSSI();
  doc["ip_address"]        = WiFi.localIP().toString();
  doc["mac_address"]       = WiFi.macAddress();
  doc["free_heap"]         = ESP.getFreeHeap();
  doc["free_psram"]        = psramFound() ? ESP.getFreePsram() : 0;
  doc["uptime_sec"]        = millis() / 1000UL;
  doc["reset_reason"]      = bootResetReason;
  doc["cached_node_count"] = nodeCount;

  String out;
  serializeJson(doc, out);
  String infoTopic = PREFIX + "/gateways/" + gateway_id + "/info";
  mqtt.publish(infoTopic.c_str(), out.c_str(), false);
}

void rollbackWifiConfigAndReboot(const String& reason) {
  Serial.println("\n[WIFI-ROLLBACK] " + reason);
  preferences.begin("gw_config", false);
  String bakSsid = preferences.getString("bak_wifi_ssid", "");
  if (bakSsid.length() > 0) {
    preferences.putString("wifi_type", preferences.getString("bak_wifi_type", "0"));
    preferences.putString("wifi_ssid", bakSsid);
    preferences.putString("wifi_pass", preferences.getString("bak_wifi_pass", ""));
    preferences.putString("eap_identity", preferences.getString("bak_eap_id", ""));
    Serial.println("[WIFI-ROLLBACK] Restored previous Wi-Fi: " + bakSsid);
  } else {
    Serial.println("[WIFI-ROLLBACK] No backup Wi-Fi found in NVS!");
  }
  preferences.putBool("wifi_pending", false);
  preferences.putBool("wifi_tried", false);
  preferences.putBool("wifi_rb_flag", true);
  preferences.putString("wifi_rb_reason", reason);
  preferences.end();

  delay(500);
  ESP.restart();
}

void applyPendingWifiConfig() {
  String newType = pendingWifiType;
  String newSsid = pendingWifiSsid;
  String newPass = pendingWifiPass;
  String newId   = pendingWifiIdentity;

  pendingWifiUpdate   = false;
  pendingWifiType     = "0";
  pendingWifiSsid     = "";
  pendingWifiPass     = "";
  pendingWifiIdentity = "";

  if (newSsid.length() == 0) {
    systemLog("ERROR", "[WIFI-CFG] Rejected empty SSID");
    return;
  }

  systemLog("INFO", "[WIFI-CFG] Backing up '" + wifi_ssid + "' and switching to '" + newSsid +
                    "' (" + (newType == "1" ? "802.1x" : "Personal") + "). Rebooting to test...");
  mqtt.loop();

  preferences.begin("gw_config", false);
  // 1. สำรองค่า Wi-Fi ปัจจุบันที่ใช้งานได้จริงไว้ก่อน
  preferences.putString("bak_wifi_type", wifi_type);
  preferences.putString("bak_wifi_ssid", wifi_ssid);
  preferences.putString("bak_wifi_pass", wifi_pass);
  preferences.putString("bak_eap_id", eap_identity);

  // 2. เขียนค่า Wi-Fi ใหม่พร้อมติดธงรอตรวจสอบหลังรีบูต
  preferences.putString("wifi_type", newType);
  preferences.putString("wifi_ssid", newSsid);
  preferences.putString("wifi_pass", newPass);
  preferences.putString("eap_identity", newId);
  preferences.putBool("wifi_pending", true);
  preferences.putBool("wifi_tried", false);
  preferences.putBool("wifi_rb_flag", false);
  preferences.putString("wifi_rb_reason", "");
  preferences.end();

  delay(500);
  ESP.restart();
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
    systemLog("ERROR", "[OTA-GW] Invalid firmware URL: " + url);
    publishOtaProgress("gateway", gateway_id, "failed", 0, "http", targetVer, "Invalid firmware URL", "error");
    otaInProgress = false;
    return;
  }

  if (!forceUpdate && targetVer.length() > 0 && targetVer == String(GW_FIRMWARE_VERSION)) {
    systemLog("INFO", "[OTA-GW] Gateway already running version " + targetVer + " (skipped)");
    publishOtaProgress("gateway", gateway_id, "completed", 100, "http", targetVer, "Already on target version", "success");
    otaInProgress = false;
    return;
  }

  const esp_partition_t* nextOta = esp_ota_get_next_update_partition(NULL);
  if (!nextOta) {
    systemLog("ERROR", "[OTA-GW] No OTA partition available! Check Partition Scheme.");
    publishOtaProgress("gateway", gateway_id, "failed", 0, "http", targetVer, "No OTA partition available", "error");
    otaInProgress = false;
    return;
  }

  String safeLogUrl = url;
  int qIdx = safeLogUrl.indexOf('?');
  if (qIdx != -1) safeLogUrl = safeLogUrl.substring(0, qIdx) + "?token=***";

  systemLog("INFO", "[OTA-GW] Starting Self-OTA -> Target: " +
                    (targetVer.length() > 0 ? targetVer : String("unspecified")) +
                    " | Slot: " + String(nextOta->label) + " | URL: " + safeLogUrl);
  publishOtaProgress("gateway", gateway_id, "downloading", 5, "http", targetVer, "Connecting to server");
  delay(100);

  bool isHttps = url.startsWith("https://");
  WiFiClient plainClient;
  WiFiClientSecure secureClient;
  HTTPClient http;

  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.setTimeout(15000);
  http.setUserAgent("SmartClassroom-Gateway-OTA/" GW_FIRMWARE_VERSION);

  bool began = false;
  if (isHttps) {
    secureClient.setInsecure();
    began = http.begin(secureClient, url);
  } else {
    began = http.begin(plainClient, url);
  }

  if (!began) {
    systemLog("ERROR", "[OTA-GW] HTTP client failed to initialize URL");
    publishOtaProgress("gateway", gateway_id, "failed", 5, "http", targetVer, "HTTP client init failed", "error");
    otaInProgress = false;
    return;
  }

  esp_task_wdt_reset();
  int httpCode = http.GET();
  esp_task_wdt_reset();

  if (httpCode != HTTP_CODE_OK) {
    String errStr = "HTTP " + String(httpCode);
    systemLog("ERROR", "[OTA-GW] Download failed, HTTP code: " + String(httpCode) +
                       " (" + http.errorToString(httpCode) + ")");
    publishOtaProgress("gateway", gateway_id, "failed", 5, "http", targetVer, errStr, "error");
    http.end();
    otaInProgress = false;
    return;
  }

  int contentLength = http.getSize();
  if (contentLength <= 0 || (size_t)contentLength > nextOta->size) {
    systemLog("ERROR", "[OTA-GW] Invalid Content-Length (" + String(contentLength) +
                       "B / slot " + String(nextOta->size) + "B)");
    publishOtaProgress("gateway", gateway_id, "failed", 5, "http", targetVer, "Invalid firmware size", "error");
    http.end();
    otaInProgress = false;
    return;
  }

  if (!Update.begin((size_t)contentLength, U_FLASH)) {
    systemLog("ERROR", "[OTA-GW] Update.begin() failed: " + String(Update.errorString()));
    publishOtaProgress("gateway", gateway_id, "failed", 5, "http", targetVer, "Flash begin failed", "error");
    http.end();
    otaInProgress = false;
    return;
  }

  if (expectedMd5.length() == 32) {
    expectedMd5.toLowerCase();
    Update.setMD5(expectedMd5.c_str());
    Serial.println("[OTA-GW] MD5 verification enabled: " + expectedMd5);
  }

  WiFiClient* stream = http.getStreamPtr();
  size_t writtenTotal = 0;
  int lastLoggedPct = -1;
  int lastReportedOverall = 5;
  unsigned long lastDataTime = millis();
  String otaError = "";

  while (writtenTotal < (size_t)contentLength) {
    esp_task_wdt_reset();
    size_t avail = stream->available();
    if (avail > 0) {
      size_t toRead = (avail > sizeof(otaIoBuf)) ? sizeof(otaIoBuf) : avail;
      int readLen = stream->readBytes(otaIoBuf, toRead);
      if (readLen > 0) {
        size_t written = Update.write(otaIoBuf, (size_t)readLen);
        if (written != (size_t)readLen) {
          otaError = "Flash write error: " + String(Update.errorString());
          break;
        }
        writtenTotal += written;
        lastDataTime = millis();

        int pct = (int)((writtenTotal * 100ULL) / (size_t)contentLength);
        int overallPct = 5 + ((pct * 85) / 100);
        if (overallPct >= lastReportedOverall + 10 || pct == 100) {
          lastReportedOverall = overallPct;
          publishOtaProgress("gateway", gateway_id, "downloading", overallPct, "http", targetVer);
        }
        if (pct >= lastLoggedPct + 25 || pct == 100) {
          lastLoggedPct = (pct / 25) * 25;
          Serial.printf("[OTA-GW] Progress: %d%% (%u / %d bytes)\n", pct, (unsigned int)writtenTotal, contentLength);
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
    systemLog("ERROR", "[OTA-GW] Aborted: " + otaError);
    publishOtaProgress("gateway", gateway_id, "failed", lastReportedOverall, "http", targetVer, otaError, "error");
    otaInProgress = false;
    return;
  }

  if (Update.end(true) && Update.isFinished()) {
    systemLog("INFO", "[OTA-GW] Update SUCCESS (" + String(writtenTotal) + "B flashed to " +
                      String(nextOta->label) + ")! Rebooting Gateway...");
    publishOtaProgress("gateway", gateway_id, "rebooting", 95, "http", targetVer, "Rebooting Gateway");
    delay(600);
    ESP.restart();
  } else {
    String endErr = "MD5 or finalize failed: " + String(Update.errorString());
    systemLog("ERROR", "[OTA-GW] " + endErr);
    publishOtaProgress("gateway", gateway_id, "failed", 92, "http", targetVer, endErr, "error");
  }

  otaInProgress = false;
}

// ==========================================
// PHASE 3: HYBRID NODE OTA (PSRAM STAGING + MODE A + MODE B)
// ==========================================
String otaStatusToStr(uint8_t st) {
  switch (st) {
    case OTA_STATUS_OK:          return "OK";
    case OTA_STATUS_READY:       return "READY";
    case OTA_STATUS_DONE:        return "DONE";
    case OTA_STATUS_RETRY:       return "RETRY";
    case OTA_STATUS_ERR_SIZE:    return "ERR_SIZE";
    case OTA_STATUS_ERR_BEGIN:   return "ERR_BEGIN";
    case OTA_STATUS_ERR_CRC:     return "ERR_CRC";
    case OTA_STATUS_ERR_WRITE:   return "ERR_WRITE";
    case OTA_STATUS_ERR_MD5:     return "ERR_MD5";
    case OTA_STATUS_ERR_SESSION: return "ERR_SESSION";
    case OTA_STATUS_ERR_HTTP:    return "ERR_HTTP";
    default:                     return "STATUS_" + String(st);
  }
}

// 1. ดาวน์โหลดไฟล์ .bin ของ Node มาเก็บใน PSRAM 8MB พร้อมคำนวณ/ตรวจ MD5
uint8_t* downloadFirmwareToPsram(const String& nodeId, const String& targetVer,
                                 const String& url, const String& expectedMd5,
                                 size_t& outSize, String& outComputedMd5, String& outErr) {
  outSize = 0;
  outComputedMd5 = "";
  outErr = "";

  if (!psramFound()) {
    outErr = "PSRAM not available on Gateway";
    return nullptr;
  }

  bool isHttps = url.startsWith("https://");
  WiFiClient plainClient;
  WiFiClientSecure secureClient;
  HTTPClient http;

  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.setTimeout(15000);
  http.setUserAgent("SmartClassroom-Gateway-NodeOTA/" GW_FIRMWARE_VERSION);

  bool began = isHttps ? (secureClient.setInsecure(), http.begin(secureClient, url))
                       : http.begin(plainClient, url);
  if (!began) {
    outErr = "HTTP client init failed";
    return nullptr;
  }

  esp_task_wdt_reset();
  int httpCode = http.GET();
  esp_task_wdt_reset();

  if (httpCode != HTTP_CODE_OK) {
    outErr = "HTTP GET failed (code=" + String(httpCode) + ")";
    http.end();
    return nullptr;
  }

  int contentLength = http.getSize();
  if (contentLength <= 0 || (size_t)contentLength > NODE_OTA_MAX_BYTES) {
    outErr = "Invalid firmware size (" + String(contentLength) + "B, max " + String(NODE_OTA_MAX_BYTES) + "B)";
    http.end();
    return nullptr;
  }

  uint8_t* buf = (uint8_t*)ps_malloc((size_t)contentLength);
  if (!buf) {
    outErr = "ps_malloc failed for " + String(contentLength) + " bytes";
    http.end();
    return nullptr;
  }

  MD5Builder md5;
  md5.begin();

  WiFiClient* stream = http.getStreamPtr();
  size_t readTotal = 0;
  int lastPct = -1;
  unsigned long lastDataTime = millis();

  while (readTotal < (size_t)contentLength) {
    esp_task_wdt_reset();
    size_t avail = stream->available();
    if (avail > 0) {
      size_t remain = (size_t)contentLength - readTotal;
      size_t toRead = avail;
      if (toRead > sizeof(otaIoBuf)) toRead = sizeof(otaIoBuf);
      if (toRead > remain) toRead = remain;

      int r = stream->readBytes(otaIoBuf, toRead);
      if (r > 0) {
        memcpy(buf + readTotal, otaIoBuf, (size_t)r);
        md5.add(otaIoBuf, (size_t)r);
        readTotal += (size_t)r;
        lastDataTime = millis();

        int pct = (int)((readTotal * 100ULL) / (size_t)contentLength);
        if (pct >= lastPct + 25 || pct == 100) {
          lastPct = (pct / 25) * 25;
          int overallPct = 5 + ((lastPct * 20) / 100);
          publishOtaProgress("node", nodeId, "staging", overallPct, "", targetVer);
          Serial.printf("[OTA-PSRAM] Staging: %d%% (%u / %d bytes)\n", pct, (unsigned int)readTotal, contentLength);
        }
      }
    } else {
      if (!http.connected() && stream->available() == 0) {
        outErr = "Download closed early (" + String(readTotal) + "/" + String(contentLength) + "B)";
        break;
      }
      if (millis() - lastDataTime >= OTA_STREAM_TIMEOUT_MS) {
        outErr = "Download stalled (20s timeout)";
        break;
      }
      delay(10);
    }
  }

  http.end();
  esp_task_wdt_reset();

  if (outErr.length() > 0 || readTotal != (size_t)contentLength) {
    free(buf);
    if (outErr.length() == 0) outErr = "Size mismatch after download";
    return nullptr;
  }

  md5.calculate();
  outComputedMd5 = md5.toString();
  outComputedMd5.toLowerCase();

  if (expectedMd5.length() == 32) {
    String expLower = expectedMd5;
    expLower.toLowerCase();
    if (outComputedMd5 != expLower) {
      outErr = "MD5 mismatch (expected=" + expLower + ", actual=" + outComputedMd5 + ")";
      free(buf);
      return nullptr;
    }
  }

  outSize = readTotal;
  return buf;
}

// รอ OtaAckPacket จาก Node เป้าหมาย (พร้อมดูแลแพ็กเก็ตของโหนดอื่นไม่ให้ตกหล่น)
bool waitForNodeOtaAck(const uint8_t targetMac[6], uint16_t sessionId,
                       uint16_t expectedChunk, unsigned long timeoutMs, OtaAckPacket& outAck) {
  unsigned long startMs = millis();
  EspNowMessage qMsg;

  while (millis() - startMs < timeoutMs) {
    esp_task_wdt_reset();
    if (xQueueReceive(espNowQueue, &qMsg, pdMS_TO_TICKS(5)) == pdTRUE) {
      if (qMsg.data[0] == MSG_TYPE_OTA_ACK && qMsg.len == sizeof(OtaAckPacket)) {
        if (memcmp(qMsg.mac, targetMac, 6) == 0) {
          OtaAckPacket ack;
          memcpy(&ack, qMsg.data, sizeof(OtaAckPacket));
          if (ack.session_id == sessionId) {
            if (ack.chunk_index == expectedChunk || ack.status != OTA_STATUS_OK) {
              outAck = ack;
              return true;
            }
          }
        }
      } else {
        // แพ็กเก็ตของโหนดอื่นในห้อง -> ประมวลผลตามปกติไม่ปล่อยทิ้ง
        processEspNowData(qMsg.mac, qMsg.data, qMsg.len);
      }
    }
  }
  return false;
}

void sendNodeOtaAbort(const uint8_t targetMac[6], uint16_t sessionId, uint8_t reason) {
  OtaAbortPacket pkt = {};
  pkt.msg_type = MSG_TYPE_OTA_ABORT;
  pkt.session_id = sessionId;
  pkt.reason = reason;
  esp_now_send(targetMac, (uint8_t*)&pkt, sizeof(pkt));
}

// 2. โหมดหลัก (Mode A): ส่งไฟล์จาก PSRAM ผ่าน ESP-NOW Chunked ทีละ 200B + CRC-16 + ACK
bool runNodeOtaModeA(const String& nodeId, const uint8_t targetMac[6],
                     const uint8_t* fwBuf, size_t fwSize,
                     const String& targetVer, const String& md5Hex, uint16_t sessionId) {
  ensureEspNowPeer(targetMac);

  uint16_t totalChunks = (uint16_t)((fwSize + OTA_CHUNK_MAX_BYTES - 1) / OTA_CHUNK_MAX_BYTES);
  unsigned long startTime = millis();

  systemLog("INFO", "[OTA-A] Starting ESP-NOW Chunked OTA for " + nodeId +
                    " (" + String(fwSize) + "B, " + String(totalChunks) + " chunks, Session:" + String(sessionId) + ")");

  // Step 1: ส่ง OTA_START และรอ OTA_STATUS_READY
  OtaStartPacket startPkt = {};
  startPkt.msg_type = MSG_TYPE_OTA_START;
  startPkt.session_id = sessionId;
  startPkt.total_size = (uint32_t)fwSize;
  startPkt.chunk_size = OTA_CHUNK_MAX_BYTES;
  startPkt.total_chunks = totalChunks;
  strncpy(startPkt.version, targetVer.c_str(), sizeof(startPkt.version) - 1);
  strncpy(startPkt.md5, md5Hex.c_str(), sizeof(startPkt.md5) - 1);

  bool startReady = false;
  OtaAckPacket ack = {};
  for (int attempt = 1; attempt <= 5; attempt++) {
    esp_now_send(targetMac, (uint8_t*)&startPkt, sizeof(startPkt));
    if (waitForNodeOtaAck(targetMac, sessionId, OTA_CHUNK_CTRL_INDEX, 1500UL, ack)) {
      if (ack.status == OTA_STATUS_READY) {
        startReady = true;
        break;
      }
      systemLog("ERROR", "[OTA-A] Node rejected OTA_START: " + otaStatusToStr(ack.status));
      return false;
    }
    Serial.printf("[OTA-A] Waiting START ACK retry %d/5...\n", attempt);
  }

  if (!startReady) {
    systemLog("WARN", "[OTA-A] No READY ACK from " + nodeId + " on OTA_START");
    return false;
  }

  // Step 2: ส่ง OTA_DATA ทีละก้อนพร้อมตรวจ ACK และ Retry
  uint16_t chunkIdx = 0;
  uint32_t totalRetries = 0;
  int lastSerialPct = -1;
  int lastMqttPct = -1;

  while (chunkIdx < totalChunks) {
    esp_task_wdt_reset();
    if ((chunkIdx % 50 == 0) && mqtt.connected()) mqtt.loop();

    size_t offset = (size_t)chunkIdx * OTA_CHUNK_MAX_BYTES;
    uint16_t chunkLen = (uint16_t)((fwSize - offset > OTA_CHUNK_MAX_BYTES) ? OTA_CHUNK_MAX_BYTES : (fwSize - offset));

    OtaDataPacket dataPkt = {};
    dataPkt.msg_type = MSG_TYPE_OTA_DATA;
    dataPkt.session_id = sessionId;
    dataPkt.chunk_index = chunkIdx;
    dataPkt.data_len = chunkLen;
    memcpy(dataPkt.data, fwBuf + offset, chunkLen);
    dataPkt.crc16 = smartClassCrc16(dataPkt.data, chunkLen);

    bool chunkOk = false;
    bool resyncRequested = false;

    for (int attempt = 1; attempt <= 8; attempt++) {
      esp_now_send(targetMac, (uint8_t*)&dataPkt, sizeof(dataPkt));
      if (waitForNodeOtaAck(targetMac, sessionId, chunkIdx, 500UL, ack)) {
        if (ack.status == OTA_STATUS_OK && ack.chunk_index == chunkIdx) {
          chunkOk = true;
          break;
        }
        if (ack.status == OTA_STATUS_RETRY && ack.chunk_index < totalChunks) {
          chunkIdx = ack.chunk_index;
          totalRetries++;
          resyncRequested = true;
          break;
        }
        if (ack.status == OTA_STATUS_ERR_CRC) {
          totalRetries++;
          continue;
        }
        systemLog("ERROR", "[OTA-A] Fatal error at chunk " + String(chunkIdx) + ": " + otaStatusToStr(ack.status));
        sendNodeOtaAbort(targetMac, sessionId, ack.status);
        return false;
      }
      totalRetries++;
    }

    if (resyncRequested) continue;

    if (!chunkOk) {
      systemLog("WARN", "[OTA-A] Chunk " + String(chunkIdx) + "/" + String(totalChunks) + " failed after 8 retries");
      sendNodeOtaAbort(targetMac, sessionId, OTA_STATUS_RETRY);
      return false;
    }

    chunkIdx++;
    int pct = (int)(((uint32_t)chunkIdx * 100UL) / totalChunks);
    if (pct >= lastSerialPct + 10 || pct == 100) {
      lastSerialPct = (pct / 10) * 10;
      int overallPct = 25 + ((lastSerialPct * 70) / 100);
      publishOtaProgress("node", nodeId, "transferring", overallPct, "espnow", targetVer);
      Serial.printf("[OTA-A] %s Progress: %d%% (chunk %u/%u, retries=%u)\n",
                    nodeId.c_str(), pct, chunkIdx, totalChunks, (unsigned int)totalRetries);
    }
    if (pct >= lastMqttPct + 25 && pct < 100) {
      lastMqttPct = (pct / 25) * 25;
      systemLog("INFO", "[OTA-A] " + nodeId + " Progress: " + String(pct) + "% (retries=" + String(totalRetries) + ")");
    }
  }

  // Step 3: ส่ง OTA_END และรอ OTA_STATUS_DONE
  OtaEndPacket endPkt = {};
  endPkt.msg_type = MSG_TYPE_OTA_END;
  endPkt.session_id = sessionId;
  endPkt.total_size = (uint32_t)fwSize;

  for (int attempt = 1; attempt <= 5; attempt++) {
    esp_now_send(targetMac, (uint8_t*)&endPkt, sizeof(endPkt));
    if (waitForNodeOtaAck(targetMac, sessionId, OTA_CHUNK_CTRL_INDEX, 3000UL, ack)) {
      if (ack.status == OTA_STATUS_DONE) {
        unsigned long elapsedSec = (millis() - startTime) / 1000UL;
        systemLog("INFO", "[OTA-A] SUCCESS for " + nodeId + " (" + String(fwSize) + "B in " +
                          String(elapsedSec) + "s, retries=" + String(totalRetries) + ")! Node rebooting...");
        publishOtaProgress("node", nodeId, "completed", 100, "espnow", targetVer, "Completed", "success");
        return true;
      }
      systemLog("ERROR", "[OTA-A] Finalize failed on " + nodeId + ": " + otaStatusToStr(ack.status));
      return false;
    }
  }

  systemLog("WARN", "[OTA-A] No DONE ACK from " + nodeId + " after OTA_END");
  return false;
}

// 3. โหมดสำรอง/เร่งด่วน (Mode B): เปิด SoftAP ชั่วคราวบนช่องเดิม + HTTP Server สตรีมจาก PSRAM
bool runNodeOtaModeB(const String& nodeId, const uint8_t targetMac[6],
                     const uint8_t* fwBuf, size_t fwSize,
                     const String& targetVer, const String& md5Hex, uint16_t sessionId) {
  ensureEspNowPeer(targetMac);

  uint32_t chipTail = (uint32_t)(ESP.getEfuseMac() & 0xFFFFFF);
  String apSsid = "SC-OTA-" + String(chipTail, HEX);
  apSsid.toUpperCase();
  String apPass = "scota" + String(1000 + (sessionId % 9000)); // ยาว 9 ตัวอักษร (WPA2)
  String otaPath = "/ota/node.bin";
  int staChannel = WiFi.channel();
  if (staChannel < 1 || staChannel > 13) staChannel = 1;

  systemLog("INFO", "[OTA-B] Starting SoftAP HTTP OTA for " + nodeId +
                    " (SSID:" + apSsid + ", Ch:" + String(staChannel) + ", Port:" + String(NODE_OTA_HTTP_PORT) + ")");

  // เปิด SoftAP บนช่องเดียวกับ STA เพื่อไม่ให้ Wi-Fi และ MQTT หลุด
  WiFi.persistent(false);
  WiFi.mode(WIFI_AP_STA);
  if (!WiFi.softAP(apSsid.c_str(), apPass.c_str(), staChannel, 0, 2)) {
    systemLog("ERROR", "[OTA-B] Failed to start SoftAP");
    WiFi.mode(WIFI_STA);
    return false;
  }
  delay(300);

  WebServer otaHttpServer(NODE_OTA_HTTP_PORT);
  bool httpClientStarted = false;
  bool httpServedOk = false;

  otaHttpServer.on(otaPath.c_str(), HTTP_GET, [&]() {
    httpClientStarted = true;
    Serial.printf("[OTA-B] Node connected & downloading %s (%u bytes)...\n",
                  otaPath.c_str(), (unsigned int)fwSize);

    otaHttpServer.sendHeader("Connection", "close");
    otaHttpServer.setContentLength(fwSize);
    otaHttpServer.send(200, "application/octet-stream", "");

    WiFiClient client = otaHttpServer.client();
    size_t sent = 0;
    const size_t blockSize = 4096;
    int lastPct = -1;
    unsigned long lastWriteMs = millis();

    while (sent < fwSize && client.connected()) {
      esp_task_wdt_reset();
      size_t toWrite = (fwSize - sent > blockSize) ? blockSize : (fwSize - sent);
      size_t w = client.write(fwBuf + sent, toWrite);
      if (w > 0) {
        sent += w;
        lastWriteMs = millis();
        int pct = (int)((sent * 100ULL) / fwSize);
        if (pct >= lastPct + 25 || pct == 100) {
          lastPct = (pct / 25) * 25;
          int overallPct = 30 + ((lastPct * 65) / 100);
          publishOtaProgress("node", nodeId, "transferring", overallPct, "http", targetVer);
          Serial.printf("[OTA-B] Serving: %d%% (%u / %u bytes)\n", pct, (unsigned int)sent, (unsigned int)fwSize);
        }
      } else {
        if (millis() - lastWriteMs >= 10000UL) break;
        delay(5);
      }
    }
    client.flush();
    delay(250);

    if (sent == fwSize) {
      httpServedOk = true;
      Serial.printf("[OTA-B] Served %u / %u bytes completely!\n", (unsigned int)sent, (unsigned int)fwSize);
    } else {
      Serial.printf("[OTA-B] Transfer incomplete (%u / %u bytes)\n", (unsigned int)sent, (unsigned int)fwSize);
    }
  });

  otaHttpServer.begin();

  // ส่ง OtaHttpTriggerPacket ผ่าน ESP-NOW ให้ Node เกาะ SoftAP
  OtaHttpTriggerPacket trig = {};
  trig.msg_type = MSG_TYPE_OTA_HTTP_TRIGGER;
  trig.session_id = sessionId;
  trig.total_size = (uint32_t)fwSize;
  trig.port = NODE_OTA_HTTP_PORT;
  strncpy(trig.ssid, apSsid.c_str(), sizeof(trig.ssid) - 1);
  strncpy(trig.password, apPass.c_str(), sizeof(trig.password) - 1);
  strncpy(trig.path, otaPath.c_str(), sizeof(trig.path) - 1);
  strncpy(trig.version, targetVer.c_str(), sizeof(trig.version) - 1);
  strncpy(trig.md5, md5Hex.c_str(), sizeof(trig.md5) - 1);

  bool trigAcked = false;
  OtaAckPacket ack = {};
  for (int attempt = 1; attempt <= 5; attempt++) {
    esp_now_send(targetMac, (uint8_t*)&trig, sizeof(trig));
    if (waitForNodeOtaAck(targetMac, sessionId, OTA_CHUNK_CTRL_INDEX, 1200UL, ack)) {
      if (ack.status == OTA_STATUS_READY) {
        trigAcked = true;
        break;
      }
      systemLog("ERROR", "[OTA-B] Node rejected HTTP_TRIGGER: " + otaStatusToStr(ack.status));
      otaHttpServer.stop();
      WiFi.softAPdisconnect(true);
      return false;
    }
    Serial.printf("[OTA-B] Waiting HTTP_TRIGGER ACK retry %d/5...\n", attempt);
  }

  if (!trigAcked) {
    systemLog("ERROR", "[OTA-B] No READY ACK from " + nodeId + " for HTTP_TRIGGER");
    otaHttpServer.stop();
    WiFi.softAPdisconnect(true);
    return false;
  }

  publishOtaProgress("node", nodeId, "connecting_ap", 30, "http", targetVer);

  // รอ Node เชื่อม SoftAP และดึงไฟล์ .bin จนครบ (สูงสุด 45 วินาที)
  unsigned long waitStart = millis();
  bool nodeFailed = false;

  while (millis() - waitStart < NODE_OTA_HTTP_WAIT_MS) {
    esp_task_wdt_reset();
    otaHttpServer.handleClient();
    if (mqtt.connected()) mqtt.loop();

    if (httpServedOk) break;

    EspNowMessage qMsg;
    if (xQueueReceive(espNowQueue, &qMsg, 0) == pdTRUE) {
      if (qMsg.data[0] == MSG_TYPE_OTA_ACK && qMsg.len == sizeof(OtaAckPacket) &&
          memcmp(qMsg.mac, targetMac, 6) == 0) {
        OtaAckPacket errAck;
        memcpy(&errAck, qMsg.data, sizeof(OtaAckPacket));
        if (errAck.session_id == sessionId && errAck.status == OTA_STATUS_ERR_HTTP) {
          nodeFailed = true;
          break;
        }
      } else {
        processEspNowData(qMsg.mac, qMsg.data, qMsg.len);
      }
    }
    delay(5);
  }

  otaHttpServer.stop();
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);

  if (httpServedOk) {
    unsigned long elapsedSec = (millis() - waitStart) / 1000UL;
    systemLog("INFO", "[OTA-B] SUCCESS for " + nodeId + " (" + String(fwSize) + "B served in " +
                      String(elapsedSec) + "s)! Node rebooting...");
    publishOtaProgress("node", nodeId, "completed", 100, "http", targetVer, "Completed", "success");
    return true;
  }

  if (nodeFailed) {
    systemLog("ERROR", "[OTA-B] Node reported HTTP download error and restored ESP-NOW");
  } else if (httpClientStarted) {
    systemLog("ERROR", "[OTA-B] HTTP transfer did not complete within timeout");
  } else {
    systemLog("ERROR", "[OTA-B] Node did not connect to SoftAP within 45s");
  }
  return false;
}

// ตัวประสานหลักของ Node OTA เฟส 3
void performNodeOta() {
  otaInProgress = true;

  String nodeId      = pendingNodeOtaId;
  String url         = pendingNodeOtaUrl;
  String targetVer   = pendingNodeOtaVersion;
  String expectedMd5 = pendingNodeOtaMd5;
  String mode        = pendingNodeOtaMode;
  mode.toLowerCase();

  pendingNodeOta        = false;
  pendingNodeOtaId      = "";
  pendingNodeOtaUrl     = "";
  pendingNodeOtaVersion = "";
  pendingNodeOtaMd5     = "";
  pendingNodeOtaMode    = "auto";

  if (url.length() == 0 || (!url.startsWith("http://") && !url.startsWith("https://"))) {
    systemLog("ERROR", "[OTA-Node] Invalid URL for " + nodeId);
    publishOtaProgress("node", nodeId, "failed", 0, mode, targetVer, "Invalid firmware URL", "error");
    otaInProgress = false;
    return;
  }

  uint8_t targetMac[6];
  if (!findNodeMAC(nodeId, targetMac)) {
    systemLog("WARN", "[OTA-Node] Skipped " + nodeId + " (MAC not registered on " + gateway_id + ")");
    publishOtaProgress("node", nodeId, "failed", 0, mode, targetVer, "Node MAC not found on Gateway", "error");
    otaInProgress = false;
    return;
  }

  systemLog("INFO", "[OTA-Node] Staging firmware in PSRAM for " + nodeId +
                    " (Mode:" + mode + ", Target:" + (targetVer.length() > 0 ? targetVer : String("latest")) + ")");
  publishOtaProgress("node", nodeId, "staging", 5, mode, targetVer);

  size_t fwSize = 0;
  String computedMd5 = "";
  String dlErr = "";
  uint8_t* fwBuf = downloadFirmwareToPsram(nodeId, targetVer, url, expectedMd5, fwSize, computedMd5, dlErr);

  if (!fwBuf) {
    systemLog("ERROR", "[OTA-Node] PSRAM staging failed for " + nodeId + ": " + dlErr);
    publishOtaProgress("node", nodeId, "failed", 5, mode, targetVer, dlErr, "error");
    otaInProgress = false;
    return;
  }

  systemLog("INFO", "[OTA-Node] PSRAM ready (" + String(fwSize) + "B, MD5:" + computedMd5 + ")");

  uint16_t sessionId = (uint16_t)((millis() & 0xFFFE) | 1);
  bool success = false;

  if (mode == "http") {
    success = runNodeOtaModeB(nodeId, targetMac, fwBuf, fwSize, targetVer, computedMd5, sessionId);
  } else if (mode == "espnow") {
    success = runNodeOtaModeA(nodeId, targetMac, fwBuf, fwSize, targetVer, computedMd5, sessionId);
  } else {
    // mode == "auto": ทำ Mode A (ESP-NOW) เป็นหลัก และ Auto-Fallback ไป Mode B (SoftAP HTTP) เมื่อพลาด
    success = runNodeOtaModeA(nodeId, targetMac, fwBuf, fwSize, targetVer, computedMd5, sessionId);
    if (!success) {
      systemLog("WARN", "[OTA-Node] Mode A failed for " + nodeId + " -> Auto-Fallback to Mode B (SoftAP HTTP)!");
      publishOtaProgress("node", nodeId, "fallback", 25, "http", targetVer, "Switching to SoftAP HTTP");
      delay(800);
      uint16_t fallbackSession = (uint16_t)(((sessionId + 2) & 0xFFFE) | 1);
      success = runNodeOtaModeB(nodeId, targetMac, fwBuf, fwSize, targetVer, computedMd5, fallbackSession);
    }
  }

  free(fwBuf);
  Serial.printf("[OTA-Node] Freed PSRAM staging buffer (Free PSRAM: %.2f MB)\n",
                ESP.getFreePsram() / (1024.0f * 1024.0f));

  if (!success) {
    systemLog("ERROR", "[OTA-Node] Update FAILED for " + nodeId);
    publishOtaProgress("node", nodeId, "failed", 0, mode, targetVer, "Node OTA transfer failed", "error");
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

  // --- 1. คำสั่ง Gateway Self-OTA (เฟส 2) ---
  String gwOtaTopic = PREFIX + "/gateways/" + gateway_id + "/ota";
  if (topicStr == gwOtaTopic) {
    if (otaInProgress || pendingGatewayOta || pendingNodeOta) {
      systemLog("WARN", "[OTA-GW] Another OTA task is already running -> ignored");
      return;
    }

    StaticJsonDocument<768> doc;
    DeserializationError err = deserializeJson(doc, payloadStr);
    if (err) {
      systemLog("ERROR", "[OTA-GW] Invalid OTA JSON payload: " + String(err.c_str()));
      return;
    }

    JsonObject obj = doc.containsKey("payload") ? doc["payload"].as<JsonObject>() : doc.as<JsonObject>();
    pendingOtaUrl     = obj["url"] | "";
    pendingOtaVersion = obj["version"] | "";
    pendingOtaMd5     = obj["md5"] | "";
    pendingOtaForce   = obj["force"] | false;
    pendingGatewayOta = true;

    systemLog("INFO", "[MQTT -> Gateway] Rx: Gateway Self-OTA queued (Target: " +
                      (pendingOtaVersion.length() > 0 ? pendingOtaVersion : String("latest")) + ")");
    return;
  }

  // --- 1.5 คำสั่งจัดการ Gateway (เฟส 5: Reboot / Refresh Info / Remote Wi-Fi) ---
  String gwCmdTopic = PREFIX + "/gateways/" + gateway_id + "/command";
  if (topicStr == gwCmdTopic) {
    StaticJsonDocument<768> doc;
    DeserializationError err = deserializeJson(doc, payloadStr);
    if (err) {
      systemLog("ERROR", "[GW-CMD] Invalid command JSON: " + String(err.c_str()));
      return;
    }

    String cmdType = doc["type"] | "";
    cmdType.toLowerCase();
    String action = doc["payload"]["action"] | "";
    action.toLowerCase();

    if (cmdType == "reboot" || action == "reboot") {
      if (otaInProgress || pendingGatewayOta || pendingNodeOta || pendingWifiUpdate) {
        systemLog("WARN", "[GW-CMD] Remote reboot rejected while another task is in progress");
        return;
      }
      pendingGatewayReboot = true;
      systemLog("INFO", "[GW-CMD] Remote reboot command received -> Rebooting Gateway...");
      return;
    }

    if (cmdType == "wifi_config" || action == "wifi_config") {
      if (otaInProgress || pendingGatewayOta || pendingNodeOta || pendingGatewayReboot || pendingWifiUpdate) {
        systemLog("WARN", "[WIFI-CFG] Remote Wi-Fi change rejected while another task is in progress");
        return;
      }

      JsonObject p = doc.containsKey("payload") ? doc["payload"].as<JsonObject>() : doc.as<JsonObject>();
      String newType = p["wifi_type"] | "0";
      String newSsid = p["wifi_ssid"] | "";
      String newPass = p["wifi_pass"] | "";
      String newId   = p["eap_identity"] | "";
      newSsid.trim();
      newId.trim();

      if (newType != "0" && newType != "1") {
        systemLog("ERROR", "[WIFI-CFG] Invalid wifi_type: " + newType);
        return;
      }
      if (newSsid.length() == 0) {
        systemLog("ERROR", "[WIFI-CFG] Missing wifi_ssid in payload");
        return;
      }
      if (newType == "1" && (newId.length() == 0 || newPass.length() == 0)) {
        systemLog("ERROR", "[WIFI-CFG] Enterprise 802.1x requires eap_identity and wifi_pass");
        return;
      }

      pendingWifiType     = newType;
      pendingWifiSsid     = newSsid;
      pendingWifiPass     = newPass;
      pendingWifiIdentity = (newType == "1") ? newId : "";
      pendingWifiUpdate   = true;

      systemLog("INFO", "[WIFI-CFG] Remote Wi-Fi update queued -> SSID: '" + newSsid +
                        "' (" + (newType == "1" ? "802.1x" : "Personal") + ")");
      return;
    }

    if (cmdType == "refresh_info" || action == "refresh_info") {
      publishGatewayInfo();
      lastGwInfoTime = millis();
      return;
    }

    systemLog("WARN", "[GW-CMD] Unknown gateway command: " + cmdType);
    return;
  }

  // --- 2. คำสั่ง Config / Command / OTA สำหรับ Nodes ---
  int lastSlash = topicStr.lastIndexOf('/');
  int secondLastSlash = topicStr.lastIndexOf('/', lastSlash - 1);

  if (secondLastSlash >= 0 && lastSlash > secondLastSlash) {
    String device_id = topicStr.substring(secondLastSlash + 1, lastSlash);
    String endpoint = topicStr.substring(lastSlash + 1);

    // --- 2.1 คำสั่ง Node OTA (เฟส 3) ---
    if (endpoint == "ota") {
      StaticJsonDocument<768> doc;
      DeserializationError err = deserializeJson(doc, payloadStr);
      if (err) {
        systemLog("ERROR", "[OTA-Node] Invalid OTA JSON for " + device_id + ": " + String(err.c_str()));
        return;
      }

      JsonObject obj = doc.containsKey("payload") ? doc["payload"].as<JsonObject>() : doc.as<JsonObject>();
      String targetGw = obj["gateway_id"] | "";
      if (targetGw.length() > 0 && targetGw != gateway_id) {
        return; // คำสั่งระบุถึง Gateway ตัวอื่น
      }

      String reqMode = obj["mode"] | "auto";
      String reqVer  = obj["version"] | "";

      uint8_t checkMac[6];
      if (!findNodeMAC(device_id, checkMac)) {
        if (targetGw == gateway_id) {
          systemLog("WARN", "[OTA-Node] MAC not found for " + device_id + " on " + gateway_id);
          publishOtaProgress("node", device_id, "failed", 0, reqMode, reqVer,
                             "Node MAC not found on Gateway (wait for node check-in)", "error");
        }
        return;
      }

      if (otaInProgress || pendingGatewayOta || pendingNodeOta) {
        systemLog("WARN", "[OTA-Node] Gateway busy with another OTA -> ignored request for " + device_id);
        publishOtaProgress("node", device_id, "failed", 0, reqMode, reqVer,
                           "Gateway is busy with another OTA task", "error");
        return;
      }

      pendingNodeOtaId      = device_id;
      pendingNodeOtaUrl     = obj["url"] | "";
      pendingNodeOtaVersion = reqVer;
      pendingNodeOtaMd5     = obj["md5"] | "";
      pendingNodeOtaMode    = reqMode;
      pendingNodeOta        = true;

      systemLog("INFO", "[MQTT -> Gateway] Rx: Node OTA queued for " + device_id +
                        " (Mode:" + pendingNodeOtaMode + ")");
      return;
    }

    // --- 2.2 Built-in Virtual Nodes ---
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
#if USE_PULSE_CONTACTOR
        if (vNodeIndex == 0) {
          int pulsePin = (new_status == 1) ? PULSE_ON_PIN : PULSE_OFF_PIN;
          triggerRelayPulse(pulsePin);
          vNodes[vNodeIndex].status = new_status;
          systemLog("INFO", "[Gateway] Executed PULSE " + action + " (" + String(PULSE_DURATION_MS) + "ms) on GPIO " + String(pulsePin));
          sendBuiltInTelemetry(device_id, new_status);
        } else {
          relayWrite(vNodes[vNodeIndex].current_pin, new_status == 1);
          vNodes[vNodeIndex].status = new_status;
          systemLog("INFO", "[Gateway] Executed COMMAND (" + action + ") on GPIO " + String(vNodes[vNodeIndex].current_pin));
          sendBuiltInTelemetry(device_id, new_status);
        }
#else
        digitalWrite(vNodes[vNodeIndex].current_pin, new_status == 1 ? HIGH : LOW);
        vNodes[vNodeIndex].status = new_status;
        systemLog("INFO", "[Gateway] Executed COMMAND (" + action + ") on GPIO " + String(vNodes[vNodeIndex].current_pin));
        sendBuiltInTelemetry(device_id, new_status);
#endif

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

    // --- 2.3 ส่งต่อ Config / Command ไปยัง External Node ด้วย ESP-NOW ---
    systemLog("INFO", "[MQTT -> Gateway] Rx: " + endpoint + " from Platform for " + device_id);

    uint8_t targetMac[6];
    if (findNodeMAC(device_id, targetMac)) {
      ensureEspNowPeer(targetMac);

      StaticJsonDocument<1536> doc;
      DeserializationError parseErr = deserializeJson(doc, payloadStr);
      if (parseErr) {
        systemLog("ERROR", "[Gateway] Config/Command JSON parse failed for " + device_id + ": " + String(parseErr.c_str()));
        return;
      }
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

        // ส่งต่อ Sensor Tuning (Calibration & Thresholds) หากแนบมา
        if (payloadObj.containsKey("sensor_tuning") && payloadObj["sensor_tuning"].is<JsonObject>()) {
          JsonObject st = payloadObj["sensor_tuning"].as<JsonObject>();
          SensorTuningPacket tunePkt = {};
          tunePkt.msg_type            = MSG_TYPE_SENSOR_TUNING;
          tunePkt.lux_delta_threshold = (uint16_t)(st["lux_delta_threshold"] | 20);
          tunePkt.lux_cooldown_sec    = (uint16_t)(st["lux_cooldown_sec"] | 5);
          float tempOff               = st["temp_offset"] | 0.0f;
          float humOff                = st["hum_offset"] | 0.0f;
          tunePkt.temp_offset_x10     = (int16_t)roundf(tempOff * 10.0f);
          tunePkt.hum_offset_x10      = (int16_t)roundf(humOff * 10.0f);
          tunePkt.vacancy_hold_sec    = (uint16_t)(st["vacancy_hold_sec"] | 0);
          delay(35);
          esp_now_send(targetMac, (uint8_t *)&tunePkt, sizeof(tunePkt));
          systemLog("INFO", "[Gateway -> ESP-NOW] Tx: Forwarded SENSOR_TUNING to Node: " + device_id);
        }

        // ส่งต่อ HLK-LD2410B Radar Tuning เฉพาะตอน Admin สั่งเขียนลงชิป
        if (payloadObj.containsKey("radar_tuning") && payloadObj["radar_tuning"].is<JsonObject>()) {
          JsonObject rt = payloadObj["radar_tuning"].as<JsonObject>();
          RadarConfigPacket radarPkt = {};
          radarPkt.msg_type          = MSG_TYPE_RADAR_CONFIG;
          radarPkt.max_move_gate     = (uint8_t)constrain((int)(rt["max_move_gate"] | 5), 2, 8);
          radarPkt.max_still_gate    = (uint8_t)constrain((int)(rt["max_still_gate"] | 5), 2, 8);
          radarPkt.absence_delay_sec = (uint16_t)constrain((int)(rt["absence_delay_sec"] | 30), 0, 600);

          JsonArray moveArr  = rt["move_threshold"].as<JsonArray>();
          JsonArray stillArr = rt["still_threshold"].as<JsonArray>();
          for (int g = 0; g < 9; g++) {
            int mv = (moveArr && g < (int)moveArr.size()) ? (int)moveArr[g] : (g < 2 ? 100 : 40);
            int sv = (stillArr && g < (int)stillArr.size()) ? (int)stillArr[g] : (g < 2 ? 100 : 40);
            radarPkt.move_threshold[g]  = (uint8_t)constrain(mv, 0, 100);
            radarPkt.still_threshold[g] = (uint8_t)constrain(sv, 0, 100);
          }
          delay(35);
          esp_now_send(targetMac, (uint8_t *)&radarPkt, sizeof(radarPkt));
          systemLog("INFO", "[Gateway -> ESP-NOW] Tx: Forwarded RADAR_CONFIG to Node: " + device_id);
        }
      }
      else if (endpoint == "command") {
        String action = payloadObj["action"] | "";
        action.toUpperCase();

        CommandPacket cmdPkt = {};
        cmdPkt.msg_type = MSG_TYPE_COMMAND;
        bool validCmd = true;

        if (action == "ON") cmdPkt.command_code = 1;
        else if (action == "OFF") cmdPkt.command_code = 0;
        else if (action == "REBOOT") cmdPkt.command_code = CMD_REBOOT;
        else if (action == "RESET") cmdPkt.command_code = CMD_FACTORY_RESET;
        else validCmd = false;

        if (validCmd) {
          esp_now_send(targetMac, (uint8_t *)&cmdPkt, sizeof(cmdPkt));
          systemLog("INFO", "[Gateway -> ESP-NOW] Tx: Forwarded COMMAND (" + action + ") to Node: " + device_id);
        } else {
          systemLog("WARN", "[Gateway] Unknown command action '" + action + "' for " + device_id);
        }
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

  // ตอบ LOCAL_ACK แบบ 2 bytes (แนบช่องจริงของ Gateway แก้ปัญหา Node ล็อกช่อง n-1)
  if (msgType == MSG_TYPE_METADATA && len == sizeof(MetadataPacket)) {
    ensureEspNowPeer(mac);
    uint8_t ack_msg[2] = { MSG_TYPE_LOCAL_ACK, (uint8_t)WiFi.channel() };
    esp_now_send(mac, ack_msg, sizeof(ack_msg));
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
    systemLog("INFO", "[ESP-NOW -> Gateway] Rx: METADATA from " + device_id_str +
                      " (FW:" + String(pkt->firmware_version) + ", LOCAL_ACK Ch:" + String(WiFi.channel()) + ")");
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
  // หากกำลังทดสอบ Wi-Fi ใหม่ แต่ไม่สามารถเชื่อม MQTT ได้ภายใน 25 วินาที -> Rollback ทันที
  if (wifiPendingVerify && !mqtt.connected() && (now - wifiVerifyStartMs >= WIFI_MQTT_VERIFY_MS)) {
    rollbackWifiConfigAndReboot("Connected to '" + wifi_ssid + "' but MQTT broker unreachable (25s)");
    return;
  }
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
      Serial.print("[MQTT] Attempting connection...");
      String statusTopic = PREFIX + "/gateways/" + gateway_id + "/status";
      String offlinePayload = "{\"status\": \"offline\"}";
      String onlinePayload = "{\"status\": \"online\"}";

      // ใช้ Client ID เฉพาะตัวต่อบอร์ด (ต่อท้าย MAC 6 หลัก) กัน Client ID ชนบน HiveMQ สาธารณะ
      uint32_t macTail = (uint32_t)(ESP.getEfuseMac() & 0xFFFFFF);
      String mqttClientId = gateway_id + "-" + String(macTail, HEX);

      esp_task_wdt_reset();
      bool connected = mqtt.connect(
        mqttClientId.c_str(),
        statusTopic.c_str(),
        1,
        true,
        offlinePayload.c_str()
      );
      esp_task_wdt_reset();
      lastMqttRetryTime = millis(); // เริ่มนับคูลดาวน์ 5s หลังจบความพยายามจริง เพื่อไม่ยิง CONNECT รัวติดกัน

      if (connected) {
        Serial.println(" CONNECTED!");
        mqttDisconnectedAt = 0;
        confirmOtaImageIfPending();
        publishOtaProgress("gateway", gateway_id, "completed", 100, "http", GW_FIRMWARE_VERSION, "Online", "success");

        mqtt.publish(statusTopic.c_str(), onlinePayload.c_str(), true);
        publishGatewayInfo();
        lastGwInfoTime = now;
        if (wifiPendingVerify) {
          wifiPendingVerify = false;
          preferences.begin("gw_config", false);
          preferences.putBool("wifi_pending", false);
          preferences.putBool("wifi_tried", false);
          preferences.remove("bak_wifi_pass");
          preferences.end();
          systemLog("INFO", "[WIFI-CFG] Switched Wi-Fi successfully to '" + wifi_ssid +
                            "' (IP:" + WiFi.localIP().toString() +
                            ", Ch:" + String(WiFi.channel()) +
                            ", RSSI:" + String(WiFi.RSSI()) + "dBm)");
        } else if (wifiRollbackNotice) {
          wifiRollbackNotice = false;
          String reasonCopy = wifiRollbackReason;
          wifiRollbackReason = "";
          preferences.begin("gw_config", false);
          preferences.putBool("wifi_rb_flag", false);
          preferences.putString("wifi_rb_reason", "");
          preferences.end();
          systemLog("WARN", "[WIFI-ROLLBACK] Reverted to previous Wi-Fi '" + wifi_ssid +
                            "' (" + reasonCopy + ")");
        }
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
        mqtt.subscribe((PREFIX + "/nodes/+/ota").c_str());
        mqtt.subscribe((PREFIX + "/gateways/" + gateway_id + "/ota").c_str());
        mqtt.subscribe((PREFIX + "/gateways/" + gateway_id + "/command").c_str());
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
    preferences.begin("gw_nodes", false);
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
  bool wifiPending   = preferences.getBool("wifi_pending", false);
  bool wifiTried     = preferences.getBool("wifi_tried", false);
  wifiRollbackNotice = preferences.getBool("wifi_rb_flag", false);
  wifiRollbackReason = preferences.getString("wifi_rb_reason", "");
  preferences.end();

  gateway_id.trim();
  room_id.trim();
  wifi_ssid.trim();
  eap_identity.trim();

  if (!is_configured) {
    Serial.println("\n[SYSTEM] Gateway not configured. Starting Setup Portal...");
    WiFi.persistent(false);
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
#if USE_PULSE_CONTACTOR
  // ตั้งสถานะ OFF ก่อน pinMode(OUTPUT) เพื่อกันรีเลย์ Active Low ลั่นตอนบูต
  relayWrite(PULSE_ON_PIN, false);
  pinMode(PULSE_ON_PIN, OUTPUT);
  relayWrite(PULSE_ON_PIN, false);

  relayWrite(PULSE_OFF_PIN, false);
  pinMode(PULSE_OFF_PIN, OUTPUT);
  relayWrite(PULSE_OFF_PIN, false);
#endif

#if USE_AC_FEEDBACK
  pinMode(AC_FEEDBACK_PIN, INPUT_PULLUP);
#endif

  preferences.begin("gw_config", true);
  for (int i = 0; i < vNodeCount; i++) {
    String key = "tel" + vNodes[i].suffix;
    vNodes[i].telemetry_interval = preferences.getUShort(key.c_str(), 120);
  }
  preferences.end();
  loadNodeTableFromNvs();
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
  if (wifiPending) {
    if (wifiTried) {
      // รอบทดสอบก่อนหน้า Crash หรือติด Watchdog -> ถอยกลับ Wi-Fi เดิมทันที
      rollbackWifiConfigAndReboot("Crash/WDT while testing SSID '" + wifi_ssid + "'");
    } else {
      // บันทึกว่าเริ่มลองแล้วก่อนเรียก WiFi.begin เพื่อกัน Crash Loop
      preferences.begin("gw_config", false);
      preferences.putBool("wifi_tried", true);
      preferences.end();
      wifiPendingVerify = true;
      Serial.println("[WIFI-CFG] Testing new Wi-Fi '" + wifi_ssid + "' (Fail-safe rollback armed: 25s)");
    }
  }
  WiFi.persistent(false);
  WiFi.setAutoReconnect(true);
  WiFi.softAPdisconnect(true);
  WiFi.disconnect(true);
  WiFi.mode(WIFI_STA);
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
  unsigned long bootTimeoutMs = wifiPendingVerify ? WIFI_TEST_TIMEOUT_MS : WIFI_BOOT_TIMEOUT_MS;
  while (WiFi.status() != WL_CONNECTED) {
    esp_task_wdt_reset();
    if (millis() - wifiBootStart >= bootTimeoutMs) {
      if (wifiPendingVerify) {
        rollbackWifiConfigAndReboot("Cannot connect to SSID '" + wifi_ssid + "' within 25s");
      }
      Serial.println("\n[Wi-Fi] Boot connect timeout (60s) -> Rebooting Gateway...");
      delay(500);
      ESP.restart();
    }
    delay(500);
    Serial.print(".");
  }
  if (wifiPendingVerify) {
    wifiVerifyStartMs = millis();
  }
  Serial.printf("\n[Wi-Fi] Connected! IP: %s | Channel: %d | MAC: %s\n",
                WiFi.localIP().toString().c_str(), WiFi.channel(), WiFi.macAddress().c_str());

  if (esp_now_init() != ESP_OK) {
    Serial.println("[ERROR] ESP-NOW init failed! Rebooting...");
    delay(2000);
    ESP.restart();
  }
  esp_now_register_recv_cb(OnDataRecv);

  mqtt.setBufferSize(2048);
  mqtt.setSocketTimeout(10);
  mqtt.setKeepAlive(60);
  mqtt.setServer(MQTT_BROKER, MQTT_PORT);
  mqtt.setCallback(mqttCallback);
#endif
}

void loop() {
  esp_task_wdt_reset();

#if !EXPERIMENT_MODE
  unsigned long now = millis();
  handleRelayPulse(now);
  handleAcFeedback(now);

  // 1. ดูแลการเชื่อมต่อ Wi-Fi และ MQTT แบบไม่บล็อก
  handleNetworkRecovery(now);

  // 1.5 ทำงานคำสั่ง Remote Reboot (เฟส 5)
  if (pendingGatewayReboot && !otaInProgress) {
    pendingGatewayReboot = false;
    systemLog("INFO", "[GW-CMD] Executing remote reboot now...");
    mqtt.loop();
    delay(400);
    ESP.restart();
    return;
  }

  // 1.6 ทำงานคำสั่งเปลี่ยน Wi-Fi ระยะไกลพร้อมสำรองค่าเดิม (เฟส 5.2)
  if (pendingWifiUpdate && !otaInProgress) {
    applyPendingWifiConfig();
    return;
  }

  // 2. ทำงาน Gateway Self-OTA (เฟส 2)
  if (pendingGatewayOta && WiFi.status() == WL_CONNECTED) {
    clearActiveRelayPulse();
    performGatewaySelfOta();
    return;
  }

  // 3. ทำงาน Hybrid Node OTA (เฟส 3)
  if (pendingNodeOta && WiFi.status() == WL_CONNECTED) {
    clearActiveRelayPulse();
    performNodeOta();
    return;
  }

  // 4. เคลียร์คิว ESP-NOW ทั้งหมดทันที
  EspNowMessage qMsg;
  while (xQueueReceive(espNowQueue, &qMsg, 0) == pdTRUE) {
    processEspNowData(qMsg.mac, qMsg.data, qMsg.len);
    esp_task_wdt_reset();
  }

  // 5. ส่ง Heartbeat ของ Virtual Nodes เมื่อ MQTT ออนไลน์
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
    // 6. ส่งข้อมูลสุขภาพ Gateway (/info) เป็นระยะทุก 60 วินาที (เฟส 5)
    if (!otaInProgress && (now - lastGwInfoTime >= GW_INFO_INTERVAL_MS)) {
      publishGatewayInfo();
      lastGwInfoTime = now;
    }
  }
#endif
}
