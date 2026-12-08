#ifndef SMART_CLASS_NODE_CORE_H
#define SMART_CLASS_NODE_CORE_H

#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <esp_task_wdt.h>
#include <esp_system.h>
#include <Preferences.h>
#if __has_include(<esp_idf_version.h>)
  #include <esp_idf_version.h>
#endif
#if __has_include(<esp_mac.h>)
  #include <esp_mac.h>
#endif
#include "SmartClassProtocol.h"

typedef void (*TelemetryFillCallback)(TelemetryPacket& pkt);
typedef void (*CommandCallback)(uint8_t commandCode);

class SmartClassNodeCore {
public:
  void begin(
    const char* idPrefix,
    const char* deviceType,
    const char* firmwareVersion,
    uint8_t defaultPin1 = 32,
    uint8_t defaultPin2 = 255,
    uint8_t defaultPin3 = 255,
    uint8_t defaultPin4 = 255
  ) {
    instance() = this;
    _deviceType = deviceType;
    _firmwareVersion = firmwareVersion;
    _bootResetReason = _readResetReasonStr();

    Serial.println("\n[Core] Booting Node... Reset Reason: " + _bootResetReason);

    // 1. ตรวจสอบปุ่ม BOOT (GPIO 0) ตอนเปิดเครื่องเพื่อล้างค่า NVS
    pinMode(0, INPUT_PULLUP);
    delay(100);
    if (digitalRead(0) == LOW) {
      Serial.println("\n[Core] BOOT button held -> Clearing NVS (smartclass)...");
      _prefs.begin("smartclass", false);
      _prefs.clear();
      _prefs.end();
      delay(1000);
    }

    // 2. โหลดค่าที่บันทึกไว้ใน NVS
    _prefs.begin("smartclass", true);
    _isConfigured      = _prefs.getBool("is_configured", false);
    _samplingInterval  = _prefs.getInt("spl_interval", 5);
    _telemetryInterval = _prefs.getInt("tel_interval", 300);
    int savedChannel   = _prefs.getInt("channel", 0);

    _pin1 = _prefs.getInt("pin_1", defaultPin1);
    _pin2 = _prefs.getInt("pin_2", defaultPin2);
    _pin3 = _prefs.getInt("pin_3", defaultPin3);
    _pin4 = _prefs.getInt("pin_4", defaultPin4);
    _prefs.end();

    if (_telemetryInterval < 5) _telemetryInterval = 300;
    if (_samplingInterval < 1) _samplingInterval = 5;

    // 3. เปิด Wi-Fi STA ก่อนอ่าน MAC Address จาก eFuse เพื่อสร้าง Unique ID
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.disconnect();

    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    char macStr[7];
    sprintf(macStr, "%02X%02X%02X", mac[3], mac[4], mac[5]);
    _deviceId = String(idPrefix) + macStr;

    // 4. ตั้งช่องสัญญาณเริ่มต้น (บังคับยืนยัน LOCAL_ACK เสมอตอนบูต)
    if (savedChannel > 0 && savedChannel <= 13) {
      _savedChannel = savedChannel;
      _currentChannel = savedChannel;
      Serial.println("[Core] BOOT: Verifying saved Channel " + String(_currentChannel) + "...");
    } else {
      _savedChannel = 0;
      _currentChannel = 1;
    }
    _isChannelLocked = false;
    _setWifiChannel(_currentChannel);

    // 5. เริ่มต้น ESP-NOW (หากล้มเหลวให้รีบูตแทนการค้างเงียบ)
    if (esp_now_init() != ESP_OK) {
      Serial.println("[Core] Error initializing ESP-NOW! Rebooting in 2s...");
      delay(2000);
      ESP.restart();
    }
    esp_now_register_recv_cb(_onDataRecv);
    esp_now_register_send_cb(_onDataSent);

    esp_now_peer_info_t peerInfo = {};
    memcpy(peerInfo.peer_addr, _broadcastAddress, 6);
    peerInfo.channel = 0;
    peerInfo.encrypt = false;
    esp_now_add_peer(&peerInfo);

    _nextJitterMs = random(100, 1500);
    _scanStartTime = millis();
    _scanRoundCount = 0;
    _isInScanBackoff = false;
    _channelsScannedInRound = 1;

    sendMetadata();
    _lastScanHopTime = millis();
  }

  // เปิดใช้งาน Hardware Watchdog (เรียกใน setup() ของแต่ละ Node ได้เลย)
  void enableWatchdog(uint32_t timeoutSec = 30) {
  #if defined(ESP_IDF_VERSION_VAL) && (ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 0, 0))
    esp_task_wdt_config_t wdt_config = {
      .timeout_ms = timeoutSec * 1000,
      .idle_core_mask = 0,
      .trigger_panic = true
    };
    esp_err_t err = esp_task_wdt_reconfigure(&wdt_config);
    if (err == ESP_ERR_INVALID_STATE) {
      esp_task_wdt_init(&wdt_config);
    }
    esp_task_wdt_add(NULL);
  #else
    esp_task_wdt_init(timeoutSec, true);
    esp_task_wdt_add(NULL);
  #endif
    _wdtEnabled = true;
    Serial.println("[WDT] Hardware Watchdog enabled (" + String(timeoutSec) + "s)");
  }

  void feedWatchdog() {
    if (_wdtEnabled) {
      esp_task_wdt_reset();
    }
  }

  void loop() {
    feedWatchdog();
    unsigned long now = millis();

    // 0.1 จัดการ Factory Reset นอก Callback
    if (_pendingFactoryReset) {
      _pendingFactoryReset = false;
      Serial.println("[Core] Executing Factory Reset...");
      _prefs.begin("smartclass", false);
      _prefs.clear();
      _prefs.end();
      delay(500);
      ESP.restart();
    }

    // 0.2 จัดการ Config Packet นอก Callback (Idempotent: ไม่รีบูตหากค่าเหมือนเดิมทั้งหมด)
    if (_pendingConfigApply) {
      ConfigPacket cfgCopy;
      portENTER_CRITICAL(&mux());
      memcpy(&cfgCopy, &_pendingConfig, sizeof(ConfigPacket));
      _pendingConfigApply = false;
      portEXIT_CRITICAL(&mux());

      if (_applyConfigIfChanged(cfgCopy)) {
        Serial.println("[Core] Configuration updated & saved! Rebooting...");
        delay(500);
        ESP.restart();
      } else {
        Serial.println("[Core] Received identical config -> Already applied, skipping reboot.");
      }
    }

    // 0.3 จัดการ Command Callback นอก Wi-Fi Task
    if (_pendingCommandFlag) {
      uint8_t cmdCode = 0;
      portENTER_CRITICAL(&mux());
      cmdCode = _pendingCommandCode;
      _pendingCommandFlag = false;
      portEXIT_CRITICAL(&mux());

      if (_commandCb) {
        _commandCb(cmdCode);
      }
    }

    // 0.4 จัดการ LOCAL_ACK จาก Gateway นอก Wi-Fi Task (บันทึก NVS อย่างปลอดภัย)
    if (_pendingAckReceived) {
      uint8_t gwMac[6];
      portENTER_CRITICAL(&mux());
      memcpy(gwMac, _pendingGatewayMac, 6);
      _pendingAckReceived = false;
      portEXIT_CRITICAL(&mux());

      _handleAckInLoop(gwMac, now);
    }

    // 0.5 จัดการผลการส่งแพ็กเก็ต Unicast (เกณฑ์พลาดติดกัน 3 ครั้ง + Fast Retry)
    int8_t sendRes = 0;
    portENTER_CRITICAL(&mux());
    sendRes = _sendResultFlag;
    _sendResultFlag = 0;
    portEXIT_CRITICAL(&mux());

    if (sendRes == 1) {
      if (_consecutiveSendFails > 0) {
        Serial.println("[Core] Telemetry delivery recovered!");
      }
      _consecutiveSendFails = 0;
      _pendingRetry = false;
    } else if (sendRes == -1 && _isChannelLocked && _isConfigured) {
      _registerSendFailure(now);
    }

    // 1. โหมดกวาดหาช่องสัญญาณ Gateway (พร้อม Backoff และ Failsafe Reboot)
    if (!_isChannelLocked) {
      if (_scanStartTime == 0) _scanStartTime = now;

      // หากหา Gateway ไม่เจอต่อเนื่องเกิน 10 นาที -> รีบูตเพื่อรีเซ็ตภาควิทยุใหม่ทั้งหมด
      if (now - _scanStartTime >= SCAN_REBOOT_TIMEOUT_MS) {
        Serial.println("\n[Core] Scan timeout (10 min) -> Rebooting Node...");
        delay(500);
        ESP.restart();
      }

      // อยู่ในช่วงพักระหว่างรอบสแกน (Scan Backoff)
      if (_isInScanBackoff) {
        unsigned long backoffMs = SCAN_BACKOFF_BASE_MS * (unsigned long)_scanRoundCount;
        if (backoffMs > SCAN_BACKOFF_MAX_MS) backoffMs = SCAN_BACKOFF_MAX_MS;

        if (now - _backoffStartTime >= backoffMs) {
          _isInScanBackoff = false;
          _channelsScannedInRound = 0;
          _lastScanHopTime = now - SCAN_HOP_INTERVAL; // พร้อมเริ่มสแกนทันที
        }
        return;
      }

      if (now - _lastScanHopTime >= SCAN_HOP_INTERVAL) {
        // กวาดครบ 13 ช่องแล้วยังไม่เจอ Gateway -> พัก Backoff 1 ช่วง
        if (_channelsScannedInRound >= 13) {
          _scanRoundCount++;
          _isInScanBackoff = true;
          _backoffStartTime = now;
          unsigned long nextBackoffSec = min((unsigned long)(SCAN_BACKOFF_BASE_MS / 1000UL) * _scanRoundCount,
                                             (unsigned long)(SCAN_BACKOFF_MAX_MS / 1000UL));
          Serial.println("[Scan] Sweep round " + String(_scanRoundCount) +
                         " done (no Gateway). Pausing " + String(nextBackoffSec) + "s...");
          return;
        }

        _currentChannel++;
        if (_currentChannel > 13) _currentChannel = 1;
        _setWifiChannel(_currentChannel);
        _channelsScannedInRound++;

        sendMetadata();
        _lastScanHopTime = now;
        Serial.println("[Scan] Searching on Channel " + String(_currentChannel) + "...");
      }
      return;
    }

    // 2. ล็อกช่องแล้ว แต่รอ Admin Approve / Config
    if (!_isConfigured) {
      if (now - _lastMetadataTime >= _metadataInterval) {
        _lastMetadataTime = now;
        sendMetadata();
        _unackedMetadataCount++;

        if (_unackedMetadataCount > 3) {
          Serial.println("\n[Core] No ACK from Gateway! Restarting channel scan...");
          _startChannelScan(now);
        } else {
          _metadataInterval *= 2;
          if (_metadataInterval > MAX_METADATA_INTERVAL) {
            _metadataInterval = MAX_METADATA_INTERVAL;
          }
        }
      }
      return;
    }

    // 3. โหมดปกติ: ลองส่งซ้ำเร็วหากรอบล่าสุดพลาด (Fast Retry)
    if (_pendingRetry && (now - _lastRetryScheduleTime >= SEND_RETRY_DELAY_MS)) {
      _pendingRetry = false;
      Serial.println("[Core] Retrying Telemetry (" + String(_consecutiveSendFails + 1) +
                     "/" + String(MAX_CONSECUTIVE_SEND_FAILS) + ")...");
      sendTelemetryNow();
      return;
    }

    // 4. ส่ง Telemetry แรกหลังล็อกช่องสำเร็จ 3 วินาที (เพื่อให้ Dashboard ขึ้น Online ทันทีหลังบูต/กู้คืน)
    if (!_initialTelemetrySent && (now - _channelLockedAt >= INITIAL_TELEMETRY_DELAY_MS)) {
      _initialTelemetrySent = true;
      sendTelemetryNow();
      return;
    }

    // 5. ส่ง Telemetry ตามรอบเวลาปกติ + Random Jitter
    unsigned long targetInterval = ((unsigned long)_telemetryInterval * 1000UL) + _nextJitterMs;
    if (now - _lastTelemetryTime >= targetInterval) {
      sendTelemetryNow();
    }
  }

  void sendTelemetryNow() {
    if (!_isChannelLocked || !_isConfigured) return;

    TelemetryPacket pkt = {};
    pkt.msg_type = MSG_TYPE_TELEMETRY;
    strncpy(pkt.device_id, _deviceId.c_str(), sizeof(pkt.device_id) - 1);

    if (_telemetryFillCb) {
      _telemetryFillCb(pkt);
    }

    esp_err_t err = esp_now_send(_gatewayAddress, (uint8_t*)&pkt, sizeof(pkt));
    _lastTelemetryTime = millis();
    _nextJitterMs = random(100, 1500);

    if (err != ESP_OK) {
      Serial.println("[Core] esp_now_send() error: " + String((int)err));
      _registerSendFailure(_lastTelemetryTime);
    }
  }

  void sendMetadata() {
    MetadataPacket pkt = {};
    pkt.msg_type = MSG_TYPE_METADATA;
    strncpy(pkt.device_id, _deviceId.c_str(), sizeof(pkt.device_id) - 1);
    strncpy(pkt.device_type, _deviceType.c_str(), sizeof(pkt.device_type) - 1);
    strncpy(pkt.firmware_version, _firmwareVersion.c_str(), sizeof(pkt.firmware_version) - 1);

    esp_now_send(_broadcastAddress, (uint8_t*)&pkt, sizeof(pkt));
    Serial.println("[Core] Broadcast Metadata (" + _deviceId + ")...");
  }

  // Callback Registration
  void onTelemetryFill(TelemetryFillCallback cb) { _telemetryFillCb = cb; }
  void onCommand(CommandCallback cb)             { _commandCb = cb; }

  // Getters
  bool isConfigured() const          { return _isConfigured; }
  bool isChannelLocked() const       { return _isChannelLocked; }
  bool isReady() const               { return _isChannelLocked && _isConfigured; }
  int getSamplingInterval() const    { return _samplingInterval; }
  int getTelemetryInterval() const   { return _telemetryInterval; }
  uint8_t getPin1() const            { return _pin1; }
  uint8_t getPin2() const            { return _pin2; }
  uint8_t getPin3() const            { return _pin3; }
  uint8_t getPin4() const            { return _pin4; }
  String getDeviceId() const         { return _deviceId; }
  String getResetReason() const      { return _bootResetReason; }

private:
  // ใช้ static local variable เพื่อรองรับทั้ง C++11 (ESP32 Core 2.x) และ C++17+ (Core 3.x)
  static SmartClassNodeCore*& instance() {
    static SmartClassNodeCore* inst = nullptr;
    return inst;
  }

  static portMUX_TYPE& mux() {
    static portMUX_TYPE m = portMUX_INITIALIZER_UNLOCKED;
    return m;
  }

  static String _readResetReasonStr() {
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

  void _setWifiChannel(int ch) {
    esp_wifi_set_promiscuous(true);
    esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
    esp_wifi_set_promiscuous(false);
  }

  void _startChannelScan(unsigned long now) {
    portENTER_CRITICAL(&mux());
    _isChannelLocked = false;
    _sendResultFlag = 0;
    portEXIT_CRITICAL(&mux());

    _consecutiveSendFails = 0;
    _pendingRetry = false;
    _unackedMetadataCount = 0;
    _initialTelemetrySent = false;
    _metadataInterval = 5000;

    _scanStartTime = now;
    _scanRoundCount = 0;
    _isInScanBackoff = false;
    _channelsScannedInRound = 1;

    // ลองส่ง Metadata บนช่องเดิมก่อน เผื่อ Gateway แค่รีบูตบนช่องเดิม
    sendMetadata();
    _lastScanHopTime = now;
  }

  void _registerSendFailure(unsigned long now) {
    _consecutiveSendFails++;
    Serial.println("[Core] Telemetry send failed (" + String(_consecutiveSendFails) +
                   "/" + String(MAX_CONSECUTIVE_SEND_FAILS) + ")");

    if (_consecutiveSendFails >= MAX_CONSECUTIVE_SEND_FAILS) {
      Serial.println("\n[Core] Connection Lost (3 consecutive fails)! Restarting Channel Scan...");
      _startChannelScan(now);
    } else {
      _pendingRetry = true;
      _lastRetryScheduleTime = now;
    }
  }

  void _handleAckInLoop(const uint8_t* gwMac, unsigned long now) {
    _unackedMetadataCount = 0;
    _consecutiveSendFails = 0;
    _pendingRetry = false;
    memcpy(_gatewayAddress, gwMac, 6);

    if (!esp_now_is_peer_exist(_gatewayAddress)) {
      esp_now_peer_info_t peerInfo = {};
      memcpy(peerInfo.peer_addr, _gatewayAddress, 6);
      peerInfo.channel = 0;
      peerInfo.encrypt = false;
      esp_now_add_peer(&peerInfo);
    }

    if (!_isChannelLocked) {
      unsigned long scanDuration = (_scanStartTime > 0) ? (now - _scanStartTime) : 0;

      portENTER_CRITICAL(&mux());
      _isChannelLocked = true;
      portEXIT_CRITICAL(&mux());

      _channelLockedAt = now;
      _lastMetadataTime = now;
      _metadataInterval = 5000;
      _isInScanBackoff = false;
      _scanRoundCount = 0;
      _scanStartTime = 0;
      _initialTelemetrySent = false;

      // บันทึก NVS เฉพาะเมื่อช่องสัญญาณเปลี่ยนจากค่าเดิมเพื่อถนอม Flash
      if (_savedChannel != _currentChannel) {
        _prefs.begin("smartclass", false);
        _prefs.putInt("channel", _currentChannel);
        _prefs.end();
        _savedChannel = _currentChannel;
      }

      Serial.println("========================================");
      Serial.println("[Core] Gateway Found & Locked!");
      Serial.println("-> Device ID      : " + _deviceId);
      Serial.println("-> Target Channel : " + String(_currentChannel));
      Serial.println("-> Time Taken     : " + String(scanDuration) + " ms");
      Serial.println("-> Configured     : " + String(_isConfigured ? "YES" : "NO (Waiting Approval)"));
      Serial.println("========================================");
    }
  }

  bool _applyConfigIfChanged(const ConfigPacket& cfg) {
    int newTel = (cfg.telemetry_interval >= 5) ? (int)cfg.telemetry_interval : 300;
    int newSpl = (cfg.sampling_interval >= 1) ? (int)cfg.sampling_interval : 5;
    uint8_t newPin1 = (cfg.pin_1 != PIN_UNASSIGNED) ? cfg.pin_1 : _pin1;
    uint8_t newPin2 = (cfg.pin_2 != PIN_UNASSIGNED) ? cfg.pin_2 : _pin2;
    uint8_t newPin3 = (cfg.pin_3 != PIN_UNASSIGNED) ? cfg.pin_3 : _pin3;
    uint8_t newPin4 = (cfg.pin_4 != PIN_UNASSIGNED) ? cfg.pin_4 : _pin4;

    bool identical = _isConfigured &&
                     (_telemetryInterval == newTel) &&
                     (_samplingInterval == newSpl) &&
                     (_pin1 == newPin1) &&
                     (_pin2 == newPin2) &&
                     (_pin3 == newPin3) &&
                     (_pin4 == newPin4);

    if (identical) {
      return false;
    }

    _telemetryInterval = newTel;
    _samplingInterval  = newSpl;
    _isConfigured      = true;
    _pin1 = newPin1;
    _pin2 = newPin2;
    _pin3 = newPin3;
    _pin4 = newPin4;

    _prefs.begin("smartclass", false);
    _prefs.putBool("is_configured", true);
    _prefs.putInt("tel_interval", _telemetryInterval);
    _prefs.putInt("spl_interval", _samplingInterval);
    _prefs.putInt("pin_1", _pin1);
    _prefs.putInt("pin_2", _pin2);
    _prefs.putInt("pin_3", _pin3);
    _prefs.putInt("pin_4", _pin4);
    _prefs.end();

    return true;
  }

  #if defined(ESP_IDF_VERSION_VAL) && (ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 5, 0))
  static void _onDataSent(const wifi_tx_info_t* tx_info, esp_now_send_status_t status) {
    (void)tx_info;
    if (instance()) instance()->handleDataSent(status);
  }
  #else
  static void _onDataSent(const uint8_t* mac_addr, esp_now_send_status_t status) {
    (void)mac_addr;
    if (instance()) instance()->handleDataSent(status);
  }
  #endif

  #if defined(ESP_IDF_VERSION_VAL) && (ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 0, 0))
  static void _onDataRecv(const esp_now_recv_info_t* info, const uint8_t* incomingData, int len) {
    if (instance() && info) instance()->handleDataRecv(info->src_addr, incomingData, len);
  }
  #else
  static void _onDataRecv(const uint8_t* mac, const uint8_t* incomingData, int len) {
    if (instance()) instance()->handleDataRecv(mac, incomingData, len);
  }
  #endif

  // ทำงานใน Wi-Fi Task: ห้ามเขียน NVS หรือทำงานบล็อกนาน ให้ส่ง Flag ไปจัดการใน loop()
  void handleDataSent(esp_now_send_status_t status) {
    portENTER_CRITICAL(&mux());
    if (_isChannelLocked && _isConfigured) {
      _sendResultFlag = (status == ESP_NOW_SEND_SUCCESS) ? 1 : -1;
    }
    portEXIT_CRITICAL(&mux());
  }

  void handleDataRecv(const uint8_t* mac, const uint8_t* incomingData, int len) {
    if (!mac || !incomingData || len < 1) return;
    uint8_t msgType = incomingData[0];

    // 1. LOCAL ACK (99)
    if (msgType == MSG_TYPE_LOCAL_ACK) {
      portENTER_CRITICAL(&mux());
      memcpy(_pendingGatewayMac, mac, 6);
      _pendingAckReceived = true;
      portEXIT_CRITICAL(&mux());
      return;
    }

    // 2. CONFIG PACKET (3)
    if (msgType == MSG_TYPE_CONFIG && len == sizeof(ConfigPacket)) {
      portENTER_CRITICAL(&mux());
      memcpy(&_pendingConfig, incomingData, sizeof(ConfigPacket));
      _pendingConfigApply = true;
      portEXIT_CRITICAL(&mux());
      return;
    }

    // 3. COMMAND PACKET (4)
    if (msgType == MSG_TYPE_COMMAND && len == sizeof(CommandPacket)) {
      const CommandPacket* pkt = (const CommandPacket*)incomingData;
      if (pkt->command_code == CMD_FACTORY_RESET) {
        _pendingFactoryReset = true;
        return;
      }
      portENTER_CRITICAL(&mux());
      _pendingCommandCode = pkt->command_code;
      _pendingCommandFlag = true;
      portEXIT_CRITICAL(&mux());
    }
  }

  Preferences _prefs;
  String _deviceId;
  String _deviceType;
  String _firmwareVersion;
  String _bootResetReason = "UNKNOWN";

  bool _wdtEnabled = false;
  volatile bool _isConfigured = false;
  volatile bool _isChannelLocked = false;
  int _samplingInterval = 5;
  int _telemetryInterval = 300;

  uint8_t _pin1 = 32;
  uint8_t _pin2 = 255;
  uint8_t _pin3 = 255;
  uint8_t _pin4 = 255;

  int _savedChannel = 0;
  int _currentChannel = 1;
  int _unackedMetadataCount = 0;
  int _consecutiveSendFails = 0;
  int _scanRoundCount = 0;
  int _channelsScannedInRound = 0;
  bool _isInScanBackoff = false;
  bool _pendingRetry = false;
  bool _initialTelemetrySent = false;

  unsigned long _scanStartTime = 0;
  unsigned long _backoffStartTime = 0;
  unsigned long _lastScanHopTime = 0;
  unsigned long _channelLockedAt = 0;
  unsigned long _lastMetadataTime = 0;
  unsigned long _lastTelemetryTime = 0;
  unsigned long _lastRetryScheduleTime = 0;
  unsigned long _metadataInterval = 5000;
  unsigned long _nextJitterMs = 500;

  // ค่าปรับจูน Auto-Recovery และ Channel Scan
  static const unsigned long SCAN_HOP_INTERVAL          = 600UL;    // รอ ACK ช่องละ 600ms
  static const unsigned long SCAN_BACKOFF_BASE_MS       = 5000UL;   // พักหลังกวาดครบ 13 ช่อง (เพิ่มทีละ 5s)
  static const unsigned long SCAN_BACKOFF_MAX_MS        = 30000UL;  // พักสูงสุด 30 วินาที
  static const unsigned long SCAN_REBOOT_TIMEOUT_MS     = 600000UL; // หาไม่เจอเกิน 10 นาที -> รีบูต
  static const unsigned long SEND_RETRY_DELAY_MS        = 2000UL;   // ลองส่งซ้ำเร็วทุก 2 วินาที
  static const unsigned long INITIAL_TELEMETRY_DELAY_MS = 3000UL;   // ส่งข้อมูลแรกหลังล็อกช่อง 3 วินาที
  static const unsigned long MAX_METADATA_INTERVAL      = 300000UL;
  static const int MAX_CONSECUTIVE_SEND_FAILS           = 3;        // พลาดติดกัน 3 ครั้งจึงปลดล็อกช่อง

  uint8_t _broadcastAddress[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
  uint8_t _gatewayAddress[6]   = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

  // ตัวแปรสื่อสารข้าม Task (Wi-Fi Task -> loop())
  volatile bool _pendingFactoryReset = false;
  volatile bool _pendingConfigApply  = false;
  volatile bool _pendingAckReceived  = false;
  volatile bool _pendingCommandFlag  = false;
  volatile uint8_t _pendingCommandCode = 0;
  volatile int8_t _sendResultFlag    = 0;
  uint8_t _pendingGatewayMac[6]      = {0};
  ConfigPacket _pendingConfig        = {};

  TelemetryFillCallback _telemetryFillCb = nullptr;
  CommandCallback _commandCb = nullptr;
};

#endif
