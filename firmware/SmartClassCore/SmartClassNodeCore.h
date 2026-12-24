#ifndef SMART_CLASS_NODE_CORE_H
#define SMART_CLASS_NODE_CORE_H

#include <Arduino.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <Update.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <esp_ota_ops.h>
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
typedef void (*SensorTuningCallback)(const SensorTuningPacket& cfg);
typedef void (*RadarConfigCallback)(const RadarConfigPacket& cfg);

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

    const esp_partition_t* running = esp_ota_get_running_partition();
    const esp_partition_t* nextOta = esp_ota_get_next_update_partition(NULL);
    Serial.println("\n[Core] Booting Node... Reset Reason: " + _bootResetReason +
                   " | FW: " + _firmwareVersion +
                   " | Part: " + (running ? String(running->label) : String("unknown")) +
                   " | NextOTA: " + (nextOta ? String(nextOta->label) : String("NONE")));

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
    _luxDeltaThreshold = (uint16_t)_prefs.getUShort("lux_delta", 20);
    _luxCooldownSec    = (uint16_t)_prefs.getUShort("lux_cd", 5);
    _tempOffsetX10     = (int16_t)_prefs.getShort("t_off_x10", 0);
    _humOffsetX10      = (int16_t)_prefs.getShort("h_off_x10", 0);
    _vacancyHoldSec    = (uint16_t)_prefs.getUShort("vac_hold", 0);
    _prefs.end();

    if (_telemetryInterval < 5) _telemetryInterval = 300;
    if (_samplingInterval < 1) _samplingInterval = 5;
    if (_luxDeltaThreshold < 1) _luxDeltaThreshold = 20;
    if (_luxCooldownSec < 1) _luxCooldownSec = 5;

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

  // เปิดใช้งาน Hardware Watchdog (รองรับทั้ง Core 2.x และ 3.x โดยไม่ขึ้น Warning)
  void enableWatchdog(uint32_t timeoutSec = 30) {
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
      if (_otaActive) _abortActiveOta("Factory Reset requested");
      Serial.println("[Core] Executing Factory Reset...");
      _prefs.begin("smartclass", false);
      _prefs.clear();
      _prefs.end();
      delay(500);
      ESP.restart();
    }

    // 0.15 จัดการ Remote Reboot นอก Callback (ไม่ล้างค่า NVS)
    if (_pendingReboot) {
      _pendingReboot = false;
      if (_otaActive) _abortActiveOta("Remote Reboot requested");
      Serial.println("[Core] Executing Remote Reboot (NVS preserved)...");
      delay(300);
      ESP.restart();
    }

    // 0.2 จัดการคำสั่ง OTA (Mode A: ESP-NOW Chunked และ Mode B: SoftAP HTTP)
    if (_pendingOtaAbortFlag) {
      OtaAbortPacket abortCopy;
      portENTER_CRITICAL(&mux());
      memcpy(&abortCopy, &_pendingOtaAbort, sizeof(OtaAbortPacket));
      _pendingOtaAbortFlag = false;
      portEXIT_CRITICAL(&mux());

      if (_otaActive && (abortCopy.session_id == 0 || abortCopy.session_id == _otaSessionId)) {
        _abortActiveOta("Aborted by Gateway (reason=" + String(abortCopy.reason) + ")");
      }
    }

    if (_pendingOtaStartFlag) {
      OtaStartPacket startCopy;
      uint8_t senderMac[6];
      portENTER_CRITICAL(&mux());
      memcpy(&startCopy, &_pendingOtaStart, sizeof(OtaStartPacket));
      memcpy(senderMac, _pendingOtaSenderMac, 6);
      _pendingOtaStartFlag = false;
      portEXIT_CRITICAL(&mux());

      _handleOtaStartInLoop(senderMac, startCopy, now);
    }

    if (_pendingOtaDataFlag) {
      OtaDataPacket dataCopy;
      portENTER_CRITICAL(&mux());
      memcpy(&dataCopy, &_pendingOtaData, sizeof(OtaDataPacket));
      _pendingOtaDataFlag = false;
      portEXIT_CRITICAL(&mux());

      _handleOtaDataInLoop(dataCopy, now);
    }

    if (_pendingOtaEndFlag) {
      OtaEndPacket endCopy;
      portENTER_CRITICAL(&mux());
      memcpy(&endCopy, &_pendingOtaEnd, sizeof(OtaEndPacket));
      _pendingOtaEndFlag = false;
      portEXIT_CRITICAL(&mux());

      _handleOtaEndInLoop(endCopy);
    }

    if (_pendingOtaHttpFlag) {
      OtaHttpTriggerPacket httpCopy;
      uint8_t senderMac[6];
      portENTER_CRITICAL(&mux());
      memcpy(&httpCopy, &_pendingOtaHttp, sizeof(OtaHttpTriggerPacket));
      memcpy(senderMac, _pendingOtaSenderMac, 6);
      _pendingOtaHttpFlag = false;
      portEXIT_CRITICAL(&mux());

      _handleOtaHttpTriggerInLoop(senderMac, httpCopy, now);
      return;
    }

    // ระหว่างรับไฟล์ OTA Mode A ให้หยุดงานปกติชั่วคราว และเช็ก Timeout 30 วินาที
    if (_otaActive) {
      if (now - _otaLastActivityMs >= OTA_INACTIVITY_TIMEOUT_MS) {
        _abortActiveOta("Inactivity timeout (30s)");
      }
      return;
    }

    // 0.3 จัดการ Config Packet นอก Callback (Idempotent: ไม่รีบูตหากค่าเหมือนเดิมทั้งหมด)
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

    // 0.35 จัดการ Sensor Tuning Packet นอก Callback (บันทึก NVS และใช้ทันทีโดยไม่รีบูต)
    if (_pendingTuningFlag) {
      SensorTuningPacket tuneCopy;
      portENTER_CRITICAL(&mux());
      memcpy(&tuneCopy, &_pendingTuning, sizeof(SensorTuningPacket));
      _pendingTuningFlag = false;
      portEXIT_CRITICAL(&mux());

      _applySensorTuningIfChanged(tuneCopy);
    }

    // 0.36 จัดการ HLK-LD2410B Radar Config Packet นอก Callback (ส่งต่อให้ Node เขียนผ่าน UART)
    if (_pendingRadarCfgFlag) {
      RadarConfigPacket radarCopy;
      portENTER_CRITICAL(&mux());
      memcpy(&radarCopy, &_pendingRadarCfg, sizeof(RadarConfigPacket));
      _pendingRadarCfgFlag = false;
      portEXIT_CRITICAL(&mux());

      if (_radarConfigCb) {
        _radarConfigCb(radarCopy);
      }
    }

    // 0.4 จัดการ Command Callback นอก Wi-Fi Task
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

    // 0.5 จัดการ LOCAL_ACK จาก Gateway นอก Wi-Fi Task (บันทึก NVS อย่างปลอดภัย)
    if (_pendingAckReceived) {
      uint8_t gwMac[6];
      uint8_t ackCh = 0;
      portENTER_CRITICAL(&mux());
      memcpy(gwMac, _pendingGatewayMac, 6);
      ackCh = _pendingAckChannel;
      _pendingAckReceived = false;
      portEXIT_CRITICAL(&mux());

      _handleAckInLoop(gwMac, ackCh, now);
    }

    // 0.6 จัดการผลการส่งแพ็กเก็ต Unicast (เกณฑ์พลาดติดกัน 3 ครั้ง + Fast Retry)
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

      if (now - _scanStartTime >= SCAN_REBOOT_TIMEOUT_MS) {
        Serial.println("\n[Core] Scan timeout (10 min) -> Rebooting Node...");
        delay(500);
        ESP.restart();
      }

      if (_isInScanBackoff) {
        unsigned long backoffMs = SCAN_BACKOFF_BASE_MS * (unsigned long)_scanRoundCount;
        if (backoffMs > SCAN_BACKOFF_MAX_MS) backoffMs = SCAN_BACKOFF_MAX_MS;

        if (now - _backoffStartTime >= backoffMs) {
          _isInScanBackoff = false;
          _channelsScannedInRound = 0;
          _lastScanHopTime = now - SCAN_HOP_INTERVAL;
        }
        return;
      }

      if (now - _lastScanHopTime >= SCAN_HOP_INTERVAL) {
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

    // 4. ส่ง Telemetry แรกหลังล็อกช่องสำเร็จ 3 วินาที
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
    if (!_isChannelLocked || !_isConfigured || _otaActive) return;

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
    if (_otaActive) return;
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
  void onSensorTuning(SensorTuningCallback cb) { _sensorTuningCb = cb; }
  void onRadarConfig(RadarConfigCallback cb)   { _radarConfigCb = cb; }


  // Getters
  bool isConfigured() const          { return _isConfigured; }
  bool isChannelLocked() const       { return _isChannelLocked; }
  bool isOtaInProgress() const       { return _otaActive; }
  bool isReady() const               { return _isChannelLocked && _isConfigured && !_otaActive; }
  int getSamplingInterval() const    { return _samplingInterval; }
  int getTelemetryInterval() const   { return _telemetryInterval; }
  uint8_t getPin1() const            { return _pin1; }
  uint8_t getPin2() const            { return _pin2; }
  uint8_t getPin3() const            { return _pin3; }
  uint8_t getPin4() const            { return _pin4; }
  String getDeviceId() const         { return _deviceId; }
  String getResetReason() const      { return _bootResetReason; }
  uint16_t getLuxDeltaThreshold() const { return _luxDeltaThreshold; }
  uint16_t getLuxCooldownSec() const    { return _luxCooldownSec; }
  int16_t  getTempOffsetX10() const     { return _tempOffsetX10; }
  int16_t  getHumOffsetX10() const      { return _humOffsetX10; }
  uint16_t getVacancyHoldSec() const    { return _vacancyHoldSec; }


private:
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

  void _confirmOtaImageIfPending() {
    if (_otaBootConfirmed) return;
    const esp_partition_t* running = esp_ota_get_running_partition();
    if (!running) {
      _otaBootConfirmed = true;
      return;
    }
    esp_ota_img_states_t ota_state;
    if (esp_ota_get_state_partition(running, &ota_state) == ESP_OK) {
      if (ota_state == ESP_OTA_IMG_PENDING_VERIFY) {
        if (esp_ota_mark_app_valid_cancel_rollback() == ESP_OK) {
          Serial.println("[OTA] Running node image verified & marked valid (Rollback cancelled)");
        }
      }
    }
    _otaBootConfirmed = true;
  }

  void _setWifiChannel(int ch) {
    esp_wifi_set_promiscuous(true);
    esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
    esp_wifi_set_promiscuous(false);
  }

  void _ensureGatewayPeer(const uint8_t* mac) {
    memcpy(_gatewayAddress, mac, 6);
    if (!esp_now_is_peer_exist(_gatewayAddress)) {
      esp_now_peer_info_t peerInfo = {};
      memcpy(peerInfo.peer_addr, _gatewayAddress, 6);
      peerInfo.channel = 0;
      peerInfo.encrypt = false;
      esp_now_add_peer(&peerInfo);
    }
  }

  // ==========================================
  // OTA HELPERS (MODE A: ESP-NOW CHUNKED & MODE B: SOFTAP HTTP)
  // ==========================================
  void _sendOtaAck(uint16_t sessionId, uint16_t chunkIndex, uint8_t status) {
    OtaAckPacket ack = {};
    ack.msg_type = MSG_TYPE_OTA_ACK;
    ack.session_id = sessionId;
    ack.chunk_index = chunkIndex;
    ack.status = status;
    strncpy(ack.device_id, _deviceId.c_str(), sizeof(ack.device_id) - 1);
    esp_now_send(_gatewayAddress, (uint8_t*)&ack, sizeof(ack));
  }

  void _abortActiveOta(const String& reason) {
    Serial.println("[OTA] Aborted: " + reason);
    if (Update.isRunning()) {
      Update.abort();
    }
    portENTER_CRITICAL(&mux());
    _otaActive = false;
    portEXIT_CRITICAL(&mux());
    _otaSessionId = 0;
    _otaTotalSize = 0;
    _otaTotalChunks = 0;
    _otaExpectedChunk = 0;
    _otaWrittenBytes = 0;
    _otaLastLoggedPct = -1;
  }

  void _handleOtaStartInLoop(const uint8_t* senderMac, const OtaStartPacket& pkt, unsigned long now) {
    _ensureGatewayPeer(senderMac);

    if (_otaActive) {
      _abortActiveOta("Restarted by new OTA_START");
    }

    char verBuf[sizeof(pkt.version) + 1] = {0};
    memcpy(verBuf, pkt.version, sizeof(pkt.version));
    char md5Buf[sizeof(pkt.md5) + 1] = {0};
    memcpy(md5Buf, pkt.md5, sizeof(pkt.md5));

    Serial.printf("\n[OTA-A] START | Session:%u | Size:%uB | Chunks:%u | Ver:%s\n",
                  pkt.session_id, (unsigned int)pkt.total_size, pkt.total_chunks, verBuf);

    const esp_partition_t* nextOta = esp_ota_get_next_update_partition(NULL);
    if (!nextOta || pkt.total_size == 0 || pkt.total_size > nextOta->size) {
      Serial.printf("[OTA-A] Size error! Firmware=%uB, Slot=%uB\n",
                    (unsigned int)pkt.total_size, nextOta ? (unsigned int)nextOta->size : 0U);
      _sendOtaAck(pkt.session_id, OTA_CHUNK_CTRL_INDEX, OTA_STATUS_ERR_SIZE);
      return;
    }

    if (!Update.begin(pkt.total_size, U_FLASH)) {
      Serial.println("[OTA-A] Update.begin() failed: " + String(Update.errorString()));
      _sendOtaAck(pkt.session_id, OTA_CHUNK_CTRL_INDEX, OTA_STATUS_ERR_BEGIN);
      return;
    }

    if (strlen(md5Buf) == 32) {
      String md5Str = String(md5Buf);
      md5Str.toLowerCase();
      Update.setMD5(md5Str.c_str());
      Serial.println("[OTA-A] MD5 check enabled: " + md5Str);
    }

    portENTER_CRITICAL(&mux());
    _otaActive = true;
    portEXIT_CRITICAL(&mux());

    _otaSessionId = pkt.session_id;
    _otaTotalSize = pkt.total_size;
    _otaTotalChunks = pkt.total_chunks;
    _otaExpectedChunk = 0;
    _otaWrittenBytes = 0;
    _otaLastLoggedPct = -1;
    _otaLastActivityMs = now;

    _sendOtaAck(_otaSessionId, OTA_CHUNK_CTRL_INDEX, OTA_STATUS_READY);
  }

  void _handleOtaDataInLoop(OtaDataPacket& pkt, unsigned long now) {
    if (!_otaActive || pkt.session_id != _otaSessionId) {
      _sendOtaAck(pkt.session_id, pkt.chunk_index, OTA_STATUS_ERR_SESSION);
      return;
    }

    _otaLastActivityMs = now;

    // กรณี Gateway ไม่ได้รับ ACK ก่อนหน้าแล้วส่งก้อนเดิมซ้ำ -> ตอบ OK ซ้ำโดยไม่เขียนทับ
    if (_otaExpectedChunk > 0 && pkt.chunk_index == _otaExpectedChunk - 1) {
      _sendOtaAck(_otaSessionId, pkt.chunk_index, OTA_STATUS_OK);
      return;
    }

    // ลำดับก้อนไม่ตรง -> ขอก้อนที่คาดหวังใหม่
    if (pkt.chunk_index != _otaExpectedChunk) {
      _sendOtaAck(_otaSessionId, _otaExpectedChunk, OTA_STATUS_RETRY);
      return;
    }

    if (pkt.data_len == 0 || pkt.data_len > OTA_CHUNK_MAX_BYTES) {
      _sendOtaAck(_otaSessionId, pkt.chunk_index, OTA_STATUS_ERR_CRC);
      return;
    }

    uint16_t calcCrc = smartClassCrc16(pkt.data, pkt.data_len);
    if (calcCrc != pkt.crc16) {
      Serial.printf("[OTA-A] CRC mismatch at chunk %u (calc=0x%04X, pkt=0x%04X)\n",
                    pkt.chunk_index, calcCrc, pkt.crc16);
      _sendOtaAck(_otaSessionId, pkt.chunk_index, OTA_STATUS_ERR_CRC);
      return;
    }

    size_t written = Update.write(pkt.data, pkt.data_len);
    if (written != pkt.data_len) {
      Serial.println("[OTA-A] Flash write error: " + String(Update.errorString()));
      _sendOtaAck(_otaSessionId, pkt.chunk_index, OTA_STATUS_ERR_WRITE);
      _abortActiveOta("Flash write failed");
      return;
    }

    _otaWrittenBytes += written;
    _otaExpectedChunk++;
    _sendOtaAck(_otaSessionId, pkt.chunk_index, OTA_STATUS_OK);

    int pct = (int)((_otaWrittenBytes * 100ULL) / _otaTotalSize);
    if (pct >= _otaLastLoggedPct + 20 || pct == 100) {
      _otaLastLoggedPct = (pct / 20) * 20;
      Serial.printf("[OTA-A] Progress: %d%% (%u / %u bytes, chunk %u/%u)\n",
                    pct, (unsigned int)_otaWrittenBytes, (unsigned int)_otaTotalSize,
                    _otaExpectedChunk, _otaTotalChunks);
    }
  }

  void _handleOtaEndInLoop(const OtaEndPacket& pkt) {
    if (!_otaActive || pkt.session_id != _otaSessionId) {
      _sendOtaAck(pkt.session_id, OTA_CHUNK_CTRL_INDEX, OTA_STATUS_ERR_SESSION);
      return;
    }

    if (_otaWrittenBytes != _otaTotalSize || _otaWrittenBytes != pkt.total_size) {
      Serial.printf("[OTA-A] Size mismatch on END (%u != %u)\n",
                    (unsigned int)_otaWrittenBytes, (unsigned int)_otaTotalSize);
      _sendOtaAck(_otaSessionId, OTA_CHUNK_CTRL_INDEX, OTA_STATUS_ERR_WRITE);
      _abortActiveOta("Total size mismatch");
      return;
    }

    if (Update.end(true) && Update.isFinished()) {
      Serial.println("[OTA-A] Flash & MD5 verified! Sending DONE ACK and rebooting...");
      _sendOtaAck(_otaSessionId, OTA_CHUNK_CTRL_INDEX, OTA_STATUS_DONE);
      delay(400);
      ESP.restart();
    } else {
      Serial.println("[OTA-A] Update.end() failed: " + String(Update.errorString()));
      _sendOtaAck(_otaSessionId, OTA_CHUNK_CTRL_INDEX, OTA_STATUS_ERR_MD5);
      _abortActiveOta("MD5 or finalize failed");
    }
  }

  void _restoreEspNowAfterHttpOta() {
    WiFi.disconnect(true);
    delay(100);
    WiFi.mode(WIFI_STA);
    WiFi.disconnect();
    _setWifiChannel(_currentChannel);

    if (esp_now_init() != ESP_OK) {
      Serial.println("[OTA-B] Failed to restore ESP-NOW -> Rebooting...");
      delay(500);
      ESP.restart();
    }
    esp_now_register_recv_cb(_onDataRecv);
    esp_now_register_send_cb(_onDataSent);

    esp_now_peer_info_t bPeer = {};
    memcpy(bPeer.peer_addr, _broadcastAddress, 6);
    bPeer.channel = 0;
    bPeer.encrypt = false;
    esp_now_add_peer(&bPeer);

    esp_now_peer_info_t gPeer = {};
    memcpy(gPeer.peer_addr, _gatewayAddress, 6);
    gPeer.channel = 0;
    gPeer.encrypt = false;
    esp_now_add_peer(&gPeer);

    Serial.println("[OTA-B] Restored ESP-NOW on Channel " + String(_currentChannel));
  }

  void _handleOtaHttpTriggerInLoop(const uint8_t* senderMac, const OtaHttpTriggerPacket& pkt, unsigned long now) {
    (void)now;
    _ensureGatewayPeer(senderMac);

    if (_otaActive) {
      _abortActiveOta("Switching to Mode B (SoftAP HTTP)");
    }

    char ssidBuf[sizeof(pkt.ssid) + 1] = {0};
    char passBuf[sizeof(pkt.password) + 1] = {0};
    char pathBuf[sizeof(pkt.path) + 1] = {0};
    char verBuf[sizeof(pkt.version) + 1] = {0};
    char md5Buf[sizeof(pkt.md5) + 1] = {0};
    memcpy(ssidBuf, pkt.ssid, sizeof(pkt.ssid));
    memcpy(passBuf, pkt.password, sizeof(pkt.password));
    memcpy(pathBuf, pkt.path, sizeof(pkt.path));
    memcpy(verBuf, pkt.version, sizeof(pkt.version));
    memcpy(md5Buf, pkt.md5, sizeof(pkt.md5));

    const esp_partition_t* nextOta = esp_ota_get_next_update_partition(NULL);
    if (!nextOta || (pkt.total_size > 0 && pkt.total_size > nextOta->size)) {
      Serial.println("[OTA-B] Insufficient OTA partition size!");
      _sendOtaAck(pkt.session_id, OTA_CHUNK_CTRL_INDEX, OTA_STATUS_ERR_SIZE);
      return;
    }

    portENTER_CRITICAL(&mux());
    _otaActive = true;
    portEXIT_CRITICAL(&mux());

    Serial.printf("\n[OTA-B] HTTP Fallback Triggered | Session:%u | SSID:%s | Port:%u | Path:%s | Ver:%s\n",
                  pkt.session_id, ssidBuf, pkt.port, pathBuf, verBuf);

    // ตอบ READY ผ่าน ESP-NOW ก่อนสลับไปต่อ SoftAP ของ Gateway
    _sendOtaAck(pkt.session_id, OTA_CHUNK_CTRL_INDEX, OTA_STATUS_READY);
    delay(200);

    esp_now_deinit();
    WiFi.disconnect(true);
    delay(100);
    WiFi.mode(WIFI_STA);
    WiFi.begin(ssidBuf, passBuf);

    Serial.print("[OTA-B] Connecting to Gateway SoftAP");
    unsigned long wifiStart = millis();
    while (WiFi.status() != WL_CONNECTED && (millis() - wifiStart < OTA_HTTP_WIFI_TIMEOUT_MS)) {
      feedWatchdog();
      delay(250);
      Serial.print(".");
    }

    bool otaSuccess = false;
    if (WiFi.status() == WL_CONNECTED) {
      String gwIp = WiFi.gatewayIP().toString();
      if (gwIp == "0.0.0.0") gwIp = "192.168.4.1";
      String url = "http://" + gwIp + ":" + String(pkt.port) + String(pathBuf);
      Serial.println("\n[OTA-B] Connected! Downloading: " + url);

      WiFiClient client;
      HTTPClient http;
      http.setTimeout(15000);
      if (http.begin(client, url)) {
        feedWatchdog();
        int httpCode = http.GET();
        feedWatchdog();

        if (httpCode == HTTP_CODE_OK) {
          int contentLen = http.getSize();
          size_t expectedSize = (contentLen > 0) ? (size_t)contentLen : (size_t)pkt.total_size;

          if (expectedSize > 0 && expectedSize <= nextOta->size && Update.begin(expectedSize, U_FLASH)) {
            if (strlen(md5Buf) == 32) {
              String md5Str = String(md5Buf);
              md5Str.toLowerCase();
              Update.setMD5(md5Str.c_str());
            }

            WiFiClient* stream = http.getStreamPtr();
            uint8_t buff[4096];
            size_t writtenTotal = 0;
            int lastPct = -1;
            unsigned long lastDataMs = millis();
            bool streamOk = true;

            while (writtenTotal < expectedSize) {
              feedWatchdog();
              size_t avail = stream->available();
              if (avail > 0) {
                size_t toRead = (avail > sizeof(buff)) ? sizeof(buff) : avail;
                int readLen = stream->readBytes(buff, toRead);
                if (readLen > 0) {
                  if (Update.write(buff, (size_t)readLen) != (size_t)readLen) {
                    Serial.println("[OTA-B] Flash write error: " + String(Update.errorString()));
                    streamOk = false;
                    break;
                  }
                  writtenTotal += (size_t)readLen;
                  lastDataMs = millis();

                  int pct = (int)((writtenTotal * 100ULL) / expectedSize);
                  if (pct >= lastPct + 25 || pct == 100) {
                    lastPct = (pct / 25) * 25;
                    Serial.printf("[OTA-B] Progress: %d%% (%u / %u bytes)\n",
                                  pct, (unsigned int)writtenTotal, (unsigned int)expectedSize);
                  }
                }
              } else {
                if (!http.connected() && stream->available() == 0) {
                  Serial.println("[OTA-B] Connection closed early!");
                  streamOk = false;
                  break;
                }
                if (millis() - lastDataMs >= OTA_HTTP_STREAM_TIMEOUT_MS) {
                  Serial.println("[OTA-B] Download stalled (20s timeout)");
                  streamOk = false;
                  break;
                }
                delay(10);
              }
            }

            if (streamOk && Update.end(true) && Update.isFinished()) {
              otaSuccess = true;
            } else {
              Serial.println("[OTA-B] Finalize/MD5 failed: " + String(Update.errorString()));
              Update.abort();
            }
          } else {
            Serial.println("[OTA-B] Invalid size or Update.begin() failed");
          }
        } else {
          Serial.printf("[OTA-B] HTTP GET failed, code=%d\n", httpCode);
        }
        http.end();
      }
    } else {
      Serial.println("\n[OTA-B] Failed to connect to Gateway SoftAP (15s timeout)");
    }

    if (otaSuccess) {
      Serial.println("[OTA-B] HTTP OTA SUCCESS! Rebooting Node...");
      WiFi.disconnect(true);
      delay(300);
      ESP.restart();
    }

    // หาก Mode B พลาด -> คืนค่า ESP-NOW กลับช่องเดิมและแจ้ง Gateway
    _restoreEspNowAfterHttpOta();
    portENTER_CRITICAL(&mux());
    _otaActive = false;
    portEXIT_CRITICAL(&mux());
    _sendOtaAck(pkt.session_id, OTA_CHUNK_CTRL_INDEX, OTA_STATUS_ERR_HTTP);
  }

  // ==========================================
  // CHANNEL SCAN, RETRY & CONFIG HELPERS
  // ==========================================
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

  void _handleAckInLoop(const uint8_t* gwMac, uint8_t ackCh, unsigned long now) {
    _unackedMetadataCount = 0;
    _consecutiveSendFails = 0;
    _pendingRetry = false;
    if (ackCh >= 1 && ackCh <= 13 && ackCh != _currentChannel) {
      Serial.printf("[Core] Adjusting channel from %d -> %d (exact Gateway channel)\n",
                    _currentChannel, ackCh);
      _currentChannel = ackCh;
      _setWifiChannel(_currentChannel);
    }

    _ensureGatewayPeer(gwMac);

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

      // ยืนยัน OTA Partition เมื่อบูตใหม่แล้วจับคู่ Gateway สำเร็จ (ยกเลิก Rollback)
      _confirmOtaImageIfPending();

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

  void _applySensorTuningIfChanged(const SensorTuningPacket& cfg) {
    uint16_t newLuxDelta = (cfg.lux_delta_threshold >= 1 && cfg.lux_delta_threshold <= 2000) ? cfg.lux_delta_threshold : 20;
    uint16_t newLuxCd    = (cfg.lux_cooldown_sec >= 1 && cfg.lux_cooldown_sec <= 300) ? cfg.lux_cooldown_sec : 5;
    int16_t  newTempOff  = constrain(cfg.temp_offset_x10, (int16_t)-100, (int16_t)100);
    int16_t  newHumOff   = constrain(cfg.hum_offset_x10, (int16_t)-200, (int16_t)200);
    uint16_t newVacHold  = (cfg.vacancy_hold_sec <= 600) ? cfg.vacancy_hold_sec : 600;

    bool identical = (_luxDeltaThreshold == newLuxDelta) &&
                     (_luxCooldownSec == newLuxCd) &&
                     (_tempOffsetX10 == newTempOff) &&
                     (_humOffsetX10 == newHumOff) &&
                     (_vacancyHoldSec == newVacHold);

    if (identical) {
      Serial.println("[Core] Received identical sensor tuning -> skipped NVS write.");
      return;
    }

    _luxDeltaThreshold = newLuxDelta;
    _luxCooldownSec    = newLuxCd;
    _tempOffsetX10     = newTempOff;
    _humOffsetX10      = newHumOff;
    _vacancyHoldSec    = newVacHold;

    _prefs.begin("smartclass", false);
    _prefs.putUShort("lux_delta", _luxDeltaThreshold);
    _prefs.putUShort("lux_cd", _luxCooldownSec);
    _prefs.putShort("t_off_x10", _tempOffsetX10);
    _prefs.putShort("h_off_x10", _humOffsetX10);
    _prefs.putUShort("vac_hold", _vacancyHoldSec);
    _prefs.end();

    Serial.printf("[Core] Sensor tuning applied live -> LuxDelta:%u lx | LuxCD:%us | TempOff:%.1fC | HumOff:%.1f%% | VacHold:%us\n",
                  _luxDeltaThreshold, _luxCooldownSec, _tempOffsetX10 / 10.0f, _humOffsetX10 / 10.0f, _vacancyHoldSec);

    if (_sensorTuningCb) {
      _sensorTuningCb(cfg);
    }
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

  // ทำงานใน Wi-Fi Task: ห้ามเขียน NVS/Flash ให้ส่ง Flag ไปจัดการใน loop()
  void handleDataSent(esp_now_send_status_t status) {
    portENTER_CRITICAL(&mux());
    if (_isChannelLocked && _isConfigured && !_otaActive) {
      _sendResultFlag = (status == ESP_NOW_SEND_SUCCESS) ? 1 : -1;
    }
    portEXIT_CRITICAL(&mux());
  }

  void handleDataRecv(const uint8_t* mac, const uint8_t* incomingData, int len) {
    if (!mac || !incomingData || len < 1) return;
    uint8_t msgType = incomingData[0];

    // 1. LOCAL ACK (99) — รองรับ 2-byte LOCAL_ACK ที่แนบช่องสัญญาณจริงของ Gateway
    if (msgType == MSG_TYPE_LOCAL_ACK) {
      portENTER_CRITICAL(&mux());
      memcpy(_pendingGatewayMac, mac, 6);
      _pendingAckChannel = (len >= 2) ? incomingData[1] : 0;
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
      if (pkt->command_code == CMD_REBOOT) {
        _pendingReboot = true;
        return;
      }
      portENTER_CRITICAL(&mux());
      _pendingCommandCode = pkt->command_code;
      _pendingCommandFlag = true;
      portEXIT_CRITICAL(&mux());
      return;
    }

    // 4. OTA PACKETS (10-15)
    if (msgType == MSG_TYPE_OTA_START && len == sizeof(OtaStartPacket)) {
      portENTER_CRITICAL(&mux());
      memcpy(_pendingOtaSenderMac, mac, 6);
      memcpy(&_pendingOtaStart, incomingData, sizeof(OtaStartPacket));
      _pendingOtaStartFlag = true;
      portEXIT_CRITICAL(&mux());
      return;
    }

    if (msgType == MSG_TYPE_OTA_DATA && len == sizeof(OtaDataPacket)) {
      portENTER_CRITICAL(&mux());
      memcpy(&_pendingOtaData, incomingData, sizeof(OtaDataPacket));
      _pendingOtaDataFlag = true;
      portEXIT_CRITICAL(&mux());
      return;
    }

    if (msgType == MSG_TYPE_OTA_END && len == sizeof(OtaEndPacket)) {
      portENTER_CRITICAL(&mux());
      memcpy(&_pendingOtaEnd, incomingData, sizeof(OtaEndPacket));
      _pendingOtaEndFlag = true;
      portEXIT_CRITICAL(&mux());
      return;
    }

    if (msgType == MSG_TYPE_OTA_ABORT && len == sizeof(OtaAbortPacket)) {
      portENTER_CRITICAL(&mux());
      memcpy(&_pendingOtaAbort, incomingData, sizeof(OtaAbortPacket));
      _pendingOtaAbortFlag = true;
      portEXIT_CRITICAL(&mux());
      return;
    }

    if (msgType == MSG_TYPE_OTA_HTTP_TRIGGER && len == sizeof(OtaHttpTriggerPacket)) {
      portENTER_CRITICAL(&mux());
      memcpy(_pendingOtaSenderMac, mac, 6);
      memcpy(&_pendingOtaHttp, incomingData, sizeof(OtaHttpTriggerPacket));
      _pendingOtaHttpFlag = true;
      portEXIT_CRITICAL(&mux());
      return;
    }

    // 5. ADVANCED SENSOR TUNING (16) & RADAR CONFIG (17)
    if (msgType == MSG_TYPE_SENSOR_TUNING && len == sizeof(SensorTuningPacket)) {
      portENTER_CRITICAL(&mux());
      memcpy(&_pendingTuning, incomingData, sizeof(SensorTuningPacket));
      _pendingTuningFlag = true;
      portEXIT_CRITICAL(&mux());
      return;
    }

    if (msgType == MSG_TYPE_RADAR_CONFIG && len == sizeof(RadarConfigPacket)) {
      portENTER_CRITICAL(&mux());
      memcpy(&_pendingRadarCfg, incomingData, sizeof(RadarConfigPacket));
      _pendingRadarCfgFlag = true;
      portEXIT_CRITICAL(&mux());
      return;
    }
  }

  Preferences _prefs;
  String _deviceId;
  String _deviceType;
  String _firmwareVersion;
  String _bootResetReason = "UNKNOWN";

  bool _wdtEnabled = false;
  bool _otaBootConfirmed = false;
  volatile bool _isConfigured = false;
  volatile bool _isChannelLocked = false;
  volatile bool _otaActive = false;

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

  // สถานะรอบ OTA Mode A
  uint16_t _otaSessionId = 0;
  uint32_t _otaTotalSize = 0;
  uint16_t _otaTotalChunks = 0;
  uint16_t _otaExpectedChunk = 0;
  uint32_t _otaWrittenBytes = 0;
  int      _otaLastLoggedPct = -1;
  unsigned long _otaLastActivityMs = 0;

  // ค่าปรับจูน Auto-Recovery, Channel Scan และ OTA
  static const unsigned long SCAN_HOP_INTERVAL          = 600UL;
  static const unsigned long SCAN_BACKOFF_BASE_MS       = 5000UL;
  static const unsigned long SCAN_BACKOFF_MAX_MS        = 30000UL;
  static const unsigned long SCAN_REBOOT_TIMEOUT_MS     = 600000UL;
  static const unsigned long SEND_RETRY_DELAY_MS        = 2000UL;
  static const unsigned long INITIAL_TELEMETRY_DELAY_MS = 3000UL;
  static const unsigned long MAX_METADATA_INTERVAL      = 300000UL;
  static const unsigned long OTA_INACTIVITY_TIMEOUT_MS  = 30000UL;
  static const unsigned long OTA_HTTP_WIFI_TIMEOUT_MS   = 15000UL;
  static const unsigned long OTA_HTTP_STREAM_TIMEOUT_MS = 20000UL;
  static const int MAX_CONSECUTIVE_SEND_FAILS           = 3;

  uint8_t _broadcastAddress[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
  uint8_t _gatewayAddress[6]   = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

  // ตัวแปรสื่อสารข้าม Task (Wi-Fi Task -> loop())
  volatile bool _pendingFactoryReset = false;
  volatile bool _pendingReboot       = false;
  volatile bool _pendingConfigApply  = false;
  volatile bool _pendingAckReceived  = false;
  volatile bool _pendingCommandFlag  = false;
  volatile uint8_t _pendingAckChannel = 0;
  volatile uint8_t _pendingCommandCode = 0;
  volatile int8_t _sendResultFlag    = 0;
  uint8_t _pendingGatewayMac[6]      = {0};
  ConfigPacket _pendingConfig        = {};

  // บัฟเฟอร์คำสั่ง OTA ข้าม Task
  volatile bool _pendingOtaStartFlag = false;
  volatile bool _pendingOtaDataFlag  = false;
  volatile bool _pendingOtaEndFlag   = false;
  volatile bool _pendingOtaAbortFlag = false;
  volatile bool _pendingOtaHttpFlag  = false;
  uint8_t _pendingOtaSenderMac[6]    = {0};
  OtaStartPacket       _pendingOtaStart = {};
  OtaDataPacket        _pendingOtaData  = {};
  OtaEndPacket         _pendingOtaEnd   = {};
  OtaAbortPacket       _pendingOtaAbort = {};
  OtaHttpTriggerPacket _pendingOtaHttp  = {};

  TelemetryFillCallback _telemetryFillCb = nullptr;
  CommandCallback _commandCb = nullptr;

  uint16_t _luxDeltaThreshold = 20;
  uint16_t _luxCooldownSec    = 5;
  int16_t  _tempOffsetX10     = 0;
  int16_t  _humOffsetX10      = 0;
  uint16_t _vacancyHoldSec    = 0;

  volatile bool _pendingTuningFlag   = false;
  volatile bool _pendingRadarCfgFlag = false;
  SensorTuningPacket _pendingTuning  = {};
  RadarConfigPacket  _pendingRadarCfg = {};

  SensorTuningCallback _sensorTuningCb = nullptr;
  RadarConfigCallback  _radarConfigCb  = nullptr;
};

#endif
