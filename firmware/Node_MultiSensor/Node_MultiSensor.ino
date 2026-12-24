#include <SmartClassNodeCore.h>
#include <Wire.h>
#include <BH1750.h>
#include <DHT.h>

// ==========================================
// FIRMWARE VERSION (เปลี่ยนเลขเวอร์ชันตรงนี้ก่อน Export .bin ทุกครั้ง)
// ==========================================
#define NODE_FIRMWARE_VERSION "2.1.7"

// ==========================================
// DEFAULT PIN CONFIGURATION (Multi-Sensor Zone Node)
// ปรับเปลี่ยนได้แบบไดนามิกผ่าน Web Dashboard (ConfigPacket)
// ==========================================
#define DEFAULT_RADAR_PIN  34   // pin_1: HLK-LD2410 OUT
#define DEFAULT_DHT_PIN    13   // pin_2: DHT22 DATA
#define DEFAULT_SDA_PIN    21   // pin_3: BH1750 SDA
#define DEFAULT_SCL_PIN    22   // pin_4: BH1750 SCL
#define DHTTYPE            DHT22

// UART2 สำหรับสั่งปรับจูนชิป HLK-LD2410B ระยะไกล (เปิดใช้เฉพาะตอนเขียนค่า)
#define RADAR_UART_RX_PIN  16   // ต่อกับขา TX ของ HLK-LD2410B
#define RADAR_UART_TX_PIN  17   // ต่อกับขา RX ของ HLK-LD2410B
#define RADAR_UART_BAUD    256000

// ==========================================
// AUTO-RECOVERY & SENSOR FAULT THRESHOLDS
// ==========================================
const uint32_t WDT_TIMEOUT_SEC             = 30;      // รีบูตอัตโนมัติหากค้างเกิน 30 วินาที
const uint16_t I2C_TIMEOUT_MS              = 50;      // Timeout บัส I2C กัน BH1750 ดึงสายค้าง
const int      I2C_FAIL_RECOVERY_THRESHOLD = 3;       // อ่านแสงพลาดติดกัน 3 ครั้ง -> คลายบัส I2C
const unsigned long I2C_RECOVERY_COOLDOWN  = 30000UL; // หน่วงอย่างน้อย 30 วินาทีต่อการกู้บัส 1 ครั้ง
const int      DHT_FAIL_REINIT_THRESHOLD   = 5;       // อ่าน DHT พลาดติดกัน 5 ครั้ง -> รีเซ็ตขา DHT

SmartClassNodeCore node;
DHT* dht = nullptr;
BH1750 lightMeter;
bool has_bh1750 = false;
uint8_t active_sda_pin = DEFAULT_SDA_PIN;
uint8_t active_scl_pin = DEFAULT_SCL_PIN;
int bh1750_fail_count = 0;
int dht_fail_count = 0;
unsigned long lastI2CRecoveryTime = 0;

// --- Non-blocking Sensor Cache ---
float cached_temp = 0.0;
float cached_hum  = 0.0;
float cached_lux  = 0.0;
float last_sent_lux = -1.0;
unsigned long lastSamplingTime     = 0;
unsigned long lastLuxEventSendTime = 0;

// --- Event-Driven Occupancy State (+ Software Vacancy Hold) ---
int last_occupancy_state = -1;
int candidate_occupancy_state = -1;
int occupancy_stable_count = 0;
unsigned long lastRadarPollTime = 0;
unsigned long lastEventSendTime = 0;
unsigned long vacancyPendingSince = 0;

const unsigned long RADAR_POLL_INTERVAL = 200;   // อ่านเรดาร์ทุก 200ms
const int OCCUPANCY_DEBOUNCE_COUNT      = 3;     // ต้องนิ่ง 3 ครั้งติดกัน (600ms)
const unsigned long EVENT_SEND_COOLDOWN = 1500;  // กันส่งซ้ำถี่เกิน 1.5 วินาที

// ==========================================
// HLK-LD2410B NATIVE UART CONFIGURATION HELPER
// ==========================================
bool sendLd2410Cmd(HardwareSerial& uart, uint16_t cmdWord, const uint8_t* payload, size_t payloadLen, unsigned long timeoutMs = 450UL) {
  while (uart.available()) uart.read();

  uint16_t intraLen = (uint16_t)(2 + payloadLen);
  uint8_t header[6]   = { 0xFD, 0xFC, 0xFB, 0xFA, (uint8_t)(intraLen & 0xFF), (uint8_t)(intraLen >> 8) };
  uint8_t cmdBytes[2] = { (uint8_t)(cmdWord & 0xFF), (uint8_t)(cmdWord >> 8) };
  uint8_t trailer[4]  = { 0x04, 0x03, 0x02, 0x01 };

  uart.write(header, sizeof(header));
  uart.write(cmdBytes, sizeof(cmdBytes));
  if (payload && payloadLen > 0) {
    uart.write(payload, payloadLen);
  }
  uart.write(trailer, sizeof(trailer));
  uart.flush();

  const uint8_t expectedHdr[4] = { 0xFD, 0xFC, 0xFB, 0xFA };
  uint8_t hdrMatch = 0;
  unsigned long startMs = millis();

  while (millis() - startMs < timeoutMs) {
    node.feedWatchdog();
    if (!uart.available()) {
      delay(2);
      continue;
    }
    uint8_t b = (uint8_t)uart.read();
    if (b == expectedHdr[hdrMatch]) {
      hdrMatch++;
      if (hdrMatch == 4) {
        hdrMatch = 0;
        uint8_t lenBuf[2];
        size_t r = 0;
        while (r < 2 && (millis() - startMs < timeoutMs)) {
          if (uart.available()) lenBuf[r++] = (uint8_t)uart.read();
          else delay(1);
        }
        if (r < 2) return false;

        uint16_t frameLen = (uint16_t)lenBuf[0] | ((uint16_t)lenBuf[1] << 8);
        if (frameLen < 4 || frameLen > 64) continue;

        uint8_t body[68];
        size_t totalNeed = (size_t)frameLen + 4;
        size_t got = 0;
        while (got < totalNeed && (millis() - startMs < timeoutMs)) {
          if (uart.available()) body[got++] = (uint8_t)uart.read();
          else delay(1);
        }
        if (got < totalNeed) return false;

        if (body[frameLen] == 0x04 && body[frameLen + 1] == 0x03 &&
            body[frameLen + 2] == 0x02 && body[frameLen + 3] == 0x01) {
          uint16_t ackCmd    = (uint16_t)body[0] | ((uint16_t)body[1] << 8);
          uint16_t ackStatus = (uint16_t)body[2] | ((uint16_t)body[3] << 8);
          if (ackCmd == (uint16_t)(cmdWord | 0x0100)) {
            return ackStatus == 0x0000;
          }
        }
      }
    } else {
      hdrMatch = (b == expectedHdr[0]) ? 1 : 0;
    }
  }
  return false;
}

void onRadarConfigReceived(const RadarConfigPacket& cfg) {
  Serial.printf("\n[LD2410] Applying UART radar tuning (MaxMove:%u, MaxStill:%u, Delay:%us)...\n",
                cfg.max_move_gate, cfg.max_still_gate, cfg.absence_delay_sec);

  Serial2.begin(RADAR_UART_BAUD, SERIAL_8N1, RADAR_UART_RX_PIN, RADAR_UART_TX_PIN);
  delay(80);

  uint8_t enablePayload[2] = { 0x01, 0x00 };
  bool enteredCfg = sendLd2410Cmd(Serial2, 0x00FF, enablePayload, sizeof(enablePayload), 450UL);
  if (!enteredCfg) {
    delay(60);
    enteredCfg = sendLd2410Cmd(Serial2, 0x00FF, enablePayload, sizeof(enablePayload), 450UL);
  }

  if (!enteredCfg) {
    Serial.println("[LD2410] No UART ACK! Check wiring: LD2410 TX->GPIO16, RX->GPIO17 (256000 baud)");
    Serial2.end();
    return;
  }

  bool allOk = true;

  // 1. ตั้ง Max Moving Gate, Max Still Gate และ Absence Delay (0x0060)
  uint8_t maxGatePayload[18] = {
    0x00, 0x00, (uint8_t)constrain(cfg.max_move_gate, 2, 8), 0x00, 0x00, 0x00,
    0x01, 0x00, (uint8_t)constrain(cfg.max_still_gate, 2, 8), 0x00, 0x00, 0x00,
    0x02, 0x00, (uint8_t)(cfg.absence_delay_sec & 0xFF), (uint8_t)(cfg.absence_delay_sec >> 8), 0x00, 0x00
  };
  if (!sendLd2410Cmd(Serial2, 0x0060, maxGatePayload, sizeof(maxGatePayload), 450UL)) {
    Serial.println("[LD2410] Failed to set Max Gate / Delay (0x0060)");
    allOk = false;
  }

  // 2. ตั้งความไวราย Gate (RG 0..8) ด้วยคำสั่ง 0x0064
  for (uint8_t g = 0; g < 9; g++) {
    uint8_t sensPayload[18] = {
      0x00, 0x00, g, 0x00, 0x00, 0x00,
      0x01, 0x00, (uint8_t)constrain(cfg.move_threshold[g], 0, 100), 0x00, 0x00, 0x00,
      0x02, 0x00, (uint8_t)constrain(cfg.still_threshold[g], 0, 100), 0x00, 0x00, 0x00
    };
    if (!sendLd2410Cmd(Serial2, 0x0064, sensPayload, sizeof(sensPayload), 450UL)) {
      Serial.printf("[LD2410] Failed to set sensitivity for RG %u\n", g);
      allOk = false;
    }
    node.feedWatchdog();
  }

  // 3. ออกจากโหมดตั้งค่า (0x00FE)
  sendLd2410Cmd(Serial2, 0x00FE, nullptr, 0, 450UL);
  Serial2.end();

  Serial.printf("[LD2410] Radar UART tuning %s!\n", allOk ? "SUCCESS" : "PARTIAL/FAILED");
}

// ==========================================
// I2C BUS RECOVERY (แก้ I2C Lockup กรณี SDA ค้าง LOW)
// ==========================================
bool initI2CAndBH1750(bool forceBusClear) {
  if (forceBusClear) {
    Wire.end();
    pinMode(active_sda_pin, INPUT_PULLUP);
    pinMode(active_scl_pin, OUTPUT);

    for (int i = 0; i < 9; i++) {
      digitalWrite(active_scl_pin, LOW);
      delayMicroseconds(10);
      digitalWrite(active_scl_pin, HIGH);
      delayMicroseconds(10);
    }

    pinMode(active_sda_pin, OUTPUT);
    digitalWrite(active_sda_pin, LOW);
    delayMicroseconds(10);
    digitalWrite(active_scl_pin, HIGH);
    delayMicroseconds(10);
    digitalWrite(active_sda_pin, HIGH);
    delayMicroseconds(10);
  }

  Wire.begin(active_sda_pin, active_scl_pin);
  Wire.setTimeOut(I2C_TIMEOUT_MS);
  bool ok = lightMeter.begin(BH1750::CONTINUOUS_HIGH_RES_MODE);
  if (ok) {
    bh1750_fail_count = 0;
  }
  return ok;
}

// ==========================================
// SENSOR SAMPLING (DHT22 & BH1750 + Calibration Offset)
// ==========================================
void sampleSensors() {
  unsigned long now = millis();

  if (dht != nullptr) {
    float t = dht->readTemperature();
    float h = dht->readHumidity();
    if (!isnan(t) && !isnan(h)) {
      cached_temp = t + (node.getTempOffsetX10() / 10.0f);
      cached_hum  = constrain(h + (node.getHumOffsetX10() / 10.0f), 0.0f, 100.0f);
      dht_fail_count = 0;
    } else {
      dht_fail_count++;
      Serial.printf("[MultiSensor] DHT22 read failed (%d/%d)\n", dht_fail_count, DHT_FAIL_REINIT_THRESHOLD);
      if (dht_fail_count >= DHT_FAIL_REINIT_THRESHOLD) {
        Serial.println("[MultiSensor] Re-initializing DHT22...");
        dht->begin();
        dht_fail_count = 0;
      }
    }
  }

  if (has_bh1750) {
    float lux = lightMeter.readLightLevel();
    if (lux >= 0.0) {
      cached_lux = lux;
      bh1750_fail_count = 0;
    } else {
      bh1750_fail_count++;
      Serial.printf("[MultiSensor] BH1750 read error (%d/%d)\n", bh1750_fail_count, I2C_FAIL_RECOVERY_THRESHOLD);
      if (bh1750_fail_count >= I2C_FAIL_RECOVERY_THRESHOLD &&
          (now - lastI2CRecoveryTime >= I2C_RECOVERY_COOLDOWN)) {
        lastI2CRecoveryTime = now;
        Serial.println("[MultiSensor] Attempting I2C Bus Recovery for BH1750...");
        has_bh1750 = initI2CAndBH1750(true);
        Serial.printf("[MultiSensor] I2C Recovery result: %s\n", has_bh1750 ? "OK" : "FAILED");
      }
    }
  } else if (now - lastI2CRecoveryTime >= I2C_RECOVERY_COOLDOWN) {
    lastI2CRecoveryTime = now;
    if (initI2CAndBH1750(true)) {
      has_bh1750 = true;
      Serial.println("[MultiSensor] BH1750 re-detected and recovered!");
    } else {
      cached_lux = 0.0;
    }
  }

  node.feedWatchdog();
}

void onSensorTuningReceived(const SensorTuningPacket& cfg) {
  (void)cfg;
  // บังคับอ่านค่าเซนเซอร์รอบใหม่ทันทีใน loop ถัดไปเพื่อให้ Offset ใหม่มีผลทันที
  lastSamplingTime = 0;
  vacancyPendingSince = 0;
}

// ==========================================
// EVENT-DRIVEN RADAR CHECK (+ Software Vacancy Hold)
// ==========================================
void checkOccupancyEvent(unsigned long now) {
  if (now - lastRadarPollTime < RADAR_POLL_INTERVAL) return;
  lastRadarPollTime = now;

  int current_val = (digitalRead(node.getPin1()) == HIGH) ? 1 : 0;

  if (last_occupancy_state == -1) {
    last_occupancy_state = current_val;
    candidate_occupancy_state = current_val;
    return;
  }

  if (current_val == candidate_occupancy_state) {
    if (occupancy_stable_count < OCCUPANCY_DEBOUNCE_COUNT) {
      occupancy_stable_count++;
    }
  } else {
    candidate_occupancy_state = current_val;
    occupancy_stable_count = 1;
  }

  if (occupancy_stable_count < OCCUPANCY_DEBOUNCE_COUNT) {
    return;
  }

  // กรณีเรดาร์ตรวจพบคน (1) -> ยกเลิกการนับถอยหลังห้องว่าง และแจ้งทันทีหากเดิมเป็น 0
  if (candidate_occupancy_state == 1) {
    vacancyPendingSince = 0;
    if (last_occupancy_state != 1 && (now - lastEventSendTime >= EVENT_SEND_COOLDOWN)) {
      last_occupancy_state = 1;
      lastEventSendTime = now;
      Serial.println("\n[Event] Occupancy Changed -> DETECTED (1)! Sending Immediate Telemetry...");
      node.sendTelemetryNow();
    }
    return;
  }

  // กรณีเรดาร์เป็น 0 ขณะที่สถานะยังเป็น 1 -> หน่วงเพิ่มตาม vacancy_hold_sec (ค่าเริ่มต้น 0s = ส่งทันที)
  if (last_occupancy_state == 1) {
    unsigned long holdMs = (unsigned long)node.getVacancyHoldSec() * 1000UL;
    if (holdMs > 0) {
      if (vacancyPendingSince == 0) {
        vacancyPendingSince = now;
        Serial.printf("[Event] Radar clear -> Holding vacancy for %us...\n", node.getVacancyHoldSec());
        return;
      }
      if (now - vacancyPendingSince < holdMs) {
        return;
      }
    }

    if (now - lastEventSendTime >= EVENT_SEND_COOLDOWN) {
      last_occupancy_state = 0;
      vacancyPendingSince = 0;
      lastEventSendTime = now;
      Serial.println("\n[Event] Occupancy Changed -> CLEAR (0)! Sending Immediate Telemetry...");
      node.sendTelemetryNow();
    }
  }
}

// ==========================================
// CALLBACK: เติมข้อมูลลง TelemetryPacket ก่อนส่ง
// ==========================================
void onFillTelemetry(TelemetryPacket& pkt) {
  int effective_status = (last_occupancy_state != -1)
                           ? last_occupancy_state
                           : ((digitalRead(node.getPin1()) == HIGH) ? 1 : 0);
  pkt.status      = (uint8_t)effective_status;
  pkt.temperature = cached_temp;
  pkt.humidity    = cached_hum;
  pkt.lux         = cached_lux;
  last_sent_lux   = cached_lux;

  Serial.printf("[MultiSensor] %s | Radar: %d | Temp: %.1fC | Hum: %.1f%% | Lux: %.1f\n",
                node.getDeviceId().c_str(), pkt.status, pkt.temperature, pkt.humidity, pkt.lux);
}

// ==========================================
// SETUP & LOOP
// ==========================================
void setup() {
  Serial.begin(115200);
  delay(200);

  node.onTelemetryFill(onFillTelemetry);
  node.onSensorTuning(onSensorTuningReceived);
  node.onRadarConfig(onRadarConfigReceived);
  node.begin(
    "hw-mul-",
    "multi_sensor",
    NODE_FIRMWARE_VERSION,
    DEFAULT_RADAR_PIN,
    DEFAULT_DHT_PIN,
    DEFAULT_SDA_PIN,
    DEFAULT_SCL_PIN
  );

  uint8_t radarPin = node.getPin1();
  uint8_t dhtPin   = node.getPin2();
  active_sda_pin   = node.getPin3();
  active_scl_pin   = node.getPin4();

  pinMode(radarPin, INPUT);

  dht = new DHT(dhtPin, DHTTYPE);
  dht->begin();

  has_bh1750 = initI2CAndBH1750(false);
  if (!has_bh1750) {
    has_bh1750 = initI2CAndBH1750(true);
  }
  lastI2CRecoveryTime = millis();

  Serial.printf("[Init] FW:%s | Pins -> Radar:%d | DHT:%d | I2C(SDA:%d, SCL:%d) | BH1750:%s | Reset:%s\n",
                NODE_FIRMWARE_VERSION, radarPin, dhtPin, active_sda_pin, active_scl_pin,
                has_bh1750 ? "OK" : "NOT FOUND", node.getResetReason().c_str());
  Serial.printf("[Init] Tuning -> LuxDelta:%u lx | LuxCD:%us | TempOff:%.1fC | HumOff:%.1f%% | VacHold:%us\n",
                node.getLuxDeltaThreshold(), node.getLuxCooldownSec(),
                node.getTempOffsetX10() / 10.0f, node.getHumOffsetX10() / 10.0f,
                node.getVacancyHoldSec());

  delay(200);
  sampleSensors();
  node.enableWatchdog(WDT_TIMEOUT_SEC);
}

void loop() {
  node.loop();

  if (node.isReady()) {
    unsigned long now = millis();

    unsigned long effectiveSamplingMs = (unsigned long)max(node.getSamplingInterval(), 2) * 1000UL;
    if (lastSamplingTime == 0 || (now - lastSamplingTime >= effectiveSamplingMs)) {
      lastSamplingTime = now;
      sampleSensors();

      float luxThreshold = (float)node.getLuxDeltaThreshold();
      unsigned long luxCooldownMs = (unsigned long)node.getLuxCooldownSec() * 1000UL;

      if (has_bh1750 && last_sent_lux >= 0.0 &&
          fabs(cached_lux - last_sent_lux) >= luxThreshold &&
          (now - lastLuxEventSendTime >= luxCooldownMs)) {
        lastLuxEventSendTime = now;
        Serial.printf("\n[Event] Lux Changed (%.1f -> %.1f, Thres:%.0f)! Sending Immediate Telemetry...\n",
                      last_sent_lux, cached_lux, luxThreshold);
        node.sendTelemetryNow();
      }
    }

    checkOccupancyEvent(now);
  }
}
