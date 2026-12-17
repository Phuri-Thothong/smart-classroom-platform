#include <SmartClassNodeCore.h>
#include <Wire.h>
#include <BH1750.h>
#include <DHT.h>

// ==========================================
// FIRMWARE VERSION (เปลี่ยนเลขเวอร์ชันตรงนี้ก่อน Export .bin ทุกครั้ง)
// ==========================================
#define NODE_FIRMWARE_VERSION "2.1.5"

// ==========================================
// DEFAULT PIN CONFIGURATION (Multi-Sensor Zone Node)
// ปรับเปลี่ยนได้แบบไดนามิกผ่าน Web Dashboard (ConfigPacket)
// ==========================================
#define DEFAULT_RADAR_PIN  34   // pin_1: HLK-LD2410 OUT
#define DEFAULT_DHT_PIN    13   // pin_2: DHT22 DATA
#define DEFAULT_SDA_PIN    21   // pin_3: BH1750 SDA
#define DEFAULT_SCL_PIN    22   // pin_4: BH1750 SCL
#define DHTTYPE            DHT22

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
const float LUX_DELTA_THRESHOLD           = 20.0;   // ส่งทันทีเมื่อแสงเปลี่ยนเกิน ±20 Lux (จูนสำหรับห้อง R201)
const unsigned long LUX_EVENT_COOLDOWN_MS = 5000UL; // กันส่ง Event แสงถี่เกิน 5 วินาที (แยกจากเรดาร์)
unsigned long lastSamplingTime     = 0;
unsigned long lastLuxEventSendTime = 0;

// --- Event-Driven Occupancy State ---
int last_occupancy_state = -1;
int candidate_occupancy_state = -1;
int occupancy_stable_count = 0;
unsigned long lastRadarPollTime = 0;
unsigned long lastEventSendTime = 0;

const unsigned long RADAR_POLL_INTERVAL = 200;   // อ่านเรดาร์ทุก 200ms
const int OCCUPANCY_DEBOUNCE_COUNT      = 3;     // ต้องนิ่ง 3 ครั้งติดกัน (600ms)
const unsigned long EVENT_SEND_COOLDOWN = 1500;  // กันส่งซ้ำถี่เกิน 1.5 วินาที

// ==========================================
// I2C BUS RECOVERY (แก้ I2C Lockup กรณี SDA ค้าง LOW)
// ==========================================
bool initI2CAndBH1750(bool forceBusClear) {
  if (forceBusClear) {
    Wire.end();
    pinMode(active_sda_pin, INPUT_PULLUP);
    pinMode(active_scl_pin, OUTPUT);

    // ส่ง Clock 9 พัลส์เพื่อคลาย Slave ที่ดึงสาย SDA ค้างไว้
    for (int i = 0; i < 9; i++) {
      digitalWrite(active_scl_pin, LOW);
      delayMicroseconds(10);
      digitalWrite(active_scl_pin, HIGH);
      delayMicroseconds(10);
    }

    // สร้าง STOP condition บนบัส I2C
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
// SENSOR SAMPLING (DHT22 & BH1750)
// ==========================================
void sampleSensors() {
  unsigned long now = millis();

  // 1. อ่าน DHT22 พร้อมกู้คืนหากอ่านพลาดติดกันหลายรอบ
  if (dht != nullptr) {
    float t = dht->readTemperature();
    float h = dht->readHumidity();
    if (!isnan(t) && !isnan(h)) {
      cached_temp = t;
      cached_hum  = h;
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

  // 2. อ่าน BH1750 พร้อมป้องกันและคลาย I2C Bus Lockup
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
    // ลองค้นหา BH1750 ใหม่เป็นระยะ เผื่อสายหลวมหรือบัสค้างตั้งแต่ตอนบูต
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

// ==========================================
// EVENT-DRIVEN RADAR CHECK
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

  if (occupancy_stable_count >= OCCUPANCY_DEBOUNCE_COUNT &&
      candidate_occupancy_state != last_occupancy_state &&
      (now - lastEventSendTime >= EVENT_SEND_COOLDOWN)) {

    last_occupancy_state = candidate_occupancy_state;
    lastEventSendTime = now;

    Serial.printf("\n[Event] Occupancy Changed -> %s! Sending Immediate Telemetry...\n",
                  last_occupancy_state == 1 ? "DETECTED (1)" : "CLEAR (0)");
    node.sendTelemetryNow();
  }
}

// ==========================================
// CALLBACK: เติมข้อมูลลง TelemetryPacket ก่อนส่ง
// ==========================================
void onFillTelemetry(TelemetryPacket& pkt) {
  int radar_val = digitalRead(node.getPin1());
  pkt.status      = (radar_val == HIGH) ? 1 : 0;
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

  // 1. เริ่มต้น Core (โหลดขาพินจาก NVS, สร้าง MAC ID, เริ่ม ESP-NOW)
  node.onTelemetryFill(onFillTelemetry);
  node.begin(
    "hw-mul-",
    "multi_sensor",
    NODE_FIRMWARE_VERSION,
    DEFAULT_RADAR_PIN,
    DEFAULT_DHT_PIN,
    DEFAULT_SDA_PIN,
    DEFAULT_SCL_PIN
  );

  // 2. ตั้งค่าฮาร์ดแวร์ตามขาพินที่โหลดมาจาก NVS (หรือค่า Default)
  uint8_t radarPin = node.getPin1();
  uint8_t dhtPin   = node.getPin2();
  active_sda_pin   = node.getPin3();
  active_scl_pin   = node.getPin4();

  pinMode(radarPin, INPUT);

  dht = new DHT(dhtPin, DHTTYPE);
  dht->begin();

  // เริ่มต้น I2C และลองคลายบัสอัตโนมัติหากตรวจไม่เจอ BH1750 รอบแรก
  has_bh1750 = initI2CAndBH1750(false);
  if (!has_bh1750) {
    has_bh1750 = initI2CAndBH1750(true);
  }
  lastI2CRecoveryTime = millis();

  Serial.printf("[Init] FW:%s | Pins -> Radar:%d | DHT:%d | I2C(SDA:%d, SCL:%d) | BH1750:%s | Reset:%s\n",
                NODE_FIRMWARE_VERSION, radarPin, dhtPin, active_sda_pin, active_scl_pin,
                has_bh1750 ? "OK" : "NOT FOUND", node.getResetReason().c_str());

  // 3. อ่านค่าเริ่มต้นเก็บลง Cache 1 รอบ แล้วเปิด Hardware Watchdog
  delay(200);
  sampleSensors();
  node.enableWatchdog(WDT_TIMEOUT_SEC);
}

void loop() {
  // 1. รันงานสื่อสารของ Core (พร้อม feedWatchdog, Scan Backoff, Retry, Periodic Telemetry)
  node.loop();

  // 2. รันงานอ่านเซนเซอร์เมื่อเชื่อมต่อ Gateway และตั้งค่าเรียบร้อยแล้ว
  if (node.isReady()) {
    unsigned long now = millis();

    // อ่าน DHT22 / BH1750 เก็บลง Cache ตาม sampling_interval (ขั้นต่ำ 2 วินาที)
    unsigned long effectiveSamplingMs = (unsigned long)max(node.getSamplingInterval(), 2) * 1000UL;
    if (now - lastSamplingTime >= effectiveSamplingMs) {
      lastSamplingTime = now;
      sampleSensors();

      // ถ้าค่าแสงเปลี่ยนเกิน ±20 Lux และพ้นช่วง Cooldown 5s ให้ส่ง Telemetry ทันทีไม่ต้องรอครบ 5 นาที
      if (has_bh1750 && last_sent_lux >= 0.0 &&
          fabs(cached_lux - last_sent_lux) >= LUX_DELTA_THRESHOLD &&
          (now - lastLuxEventSendTime >= LUX_EVENT_COOLDOWN_MS)) {
        lastLuxEventSendTime = now;
        Serial.printf("\n[Event] Lux Changed (%.1f -> %.1f)! Sending Immediate Telemetry...\n",
                      last_sent_lux, cached_lux);
        node.sendTelemetryNow();
      }
    }

    // ตรวจจับการเข้า-ออกโซนแบบ Real-time
    checkOccupancyEvent(now);
  }
}
