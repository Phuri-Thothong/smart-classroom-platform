#ifndef SMART_CLASS_PROTOCOL_H
#define SMART_CLASS_PROTOCOL_H

#include <Arduino.h>
#include <stddef.h>
#include <stdint.h>

// ==========================================
// MESSAGE TYPES (ต้องตรงกันทั้ง Node และ Gateway 100%)
// ==========================================
#define MSG_TYPE_TELEMETRY        1
#define MSG_TYPE_METADATA         2
#define MSG_TYPE_CONFIG           3
#define MSG_TYPE_COMMAND          4
#define MSG_TYPE_LOCAL_ACK        99

// OTA Message Types (Phase 3: Hybrid Mode A + Mode B)
#define MSG_TYPE_OTA_START        10  // Gateway -> Node (Mode A: เริ่มส่งผ่าน ESP-NOW)
#define MSG_TYPE_OTA_DATA         11  // Gateway -> Node (Mode A: ส่งไฟล์ทีละก้อน <= 200B)
#define MSG_TYPE_OTA_END          12  // Gateway -> Node (Mode A: จบไฟล์ สั่งตรวจ MD5 & รีบูต)
#define MSG_TYPE_OTA_ACK          13  // Node -> Gateway (ตอบรับสถานะ START/DATA/END/HTTP)
#define MSG_TYPE_OTA_ABORT        14  // Gateway -> Node (สั่งยกเลิก OTA กลางคัน)
#define MSG_TYPE_OTA_HTTP_TRIGGER 15  // Gateway -> Node (Mode B Fallback: เกาะ SoftAP โหลด HTTP)
// Remote Sensor Calibration & HLK-LD2410B UART Tuning
#define MSG_TYPE_SENSOR_TUNING    16  // Gateway -> Node (ปรับเกณฑ์แสง, Offset อุณหภูมิ/ความชื้น, Vacancy Hold)
#define MSG_TYPE_RADAR_CONFIG     17  // Gateway -> Node (เขียนค่า Max Gate, Delay, Sensitivity ลงชิป LD2410B ผ่าน UART)

// Command Codes
#define CMD_OFF            0
#define CMD_ON             1
#define CMD_REBOOT        98
#define CMD_FACTORY_RESET  99

// ค่า Default เมื่อ Platform ไม่ได้ระบุขามา
#define PIN_UNASSIGNED     255

// OTA Constants & Status Codes
#define OTA_CHUNK_MAX_BYTES     200
#define OTA_CHUNK_CTRL_INDEX    0xFFFF  // ใช้ใน OtaAckPacket สำหรับ ACK ของ START / END / HTTP

#define OTA_STATUS_OK           0       // รับก้อนข้อมูลสำเร็จ
#define OTA_STATUS_READY        1       // พร้อมรับก้อนข้อมูล (ตอบรับ START / HTTP_TRIGGER)
#define OTA_STATUS_DONE         2       // แฟลชครบและตรวจ MD5 ผ่าน กำลังจะรีบูต
#define OTA_STATUS_RETRY        3       // ขอก้อนซ้ำ (ลำดับไม่ตรงหรือ CRC พลาด)
#define OTA_STATUS_ERR_SIZE     10      // ไฟล์ใหญ่เกินขนาด Partition ของ Node
#define OTA_STATUS_ERR_BEGIN    11      // Update.begin() ล้มเหลว
#define OTA_STATUS_ERR_CRC      12      // CRC-16 ก้อนข้อมูลไม่ตรง
#define OTA_STATUS_ERR_WRITE    13      // เขียน Flash ล้มเหลว
#define OTA_STATUS_ERR_MD5      14      // ตรวจ MD5 รวมท้ายไฟล์ไม่ผ่าน
#define OTA_STATUS_ERR_SESSION  15      // session_id ไม่ตรงกับรอบที่เปิดไว้
#define OTA_STATUS_ERR_HTTP     16      // Mode B: เชื่อม SoftAP หรือโหลด HTTP ล้มเหลว

// ==========================================
// LEGACY BINARY STRUCTS (คงโครงสร้างเดิม 100% เพื่อ Backward Compatibility)
// ==========================================
typedef struct {
  uint8_t msg_type;
  char device_id[20];
  uint8_t status;
  float power_usage_watts;
  float temperature;
  float humidity;
  float lux;
} TelemetryPacket;

typedef struct {
  uint8_t msg_type;
  char device_id[20];
  char device_type[16];
  char firmware_version[8];
} MetadataPacket;

typedef struct {
  uint8_t msg_type;
  uint16_t sampling_interval;
  uint16_t telemetry_interval;
  uint8_t pin_1; // Control หรือ Sensor หรือ RX
  uint8_t pin_2; // TX หรือ DHT
  uint8_t pin_3; // SDA
  uint8_t pin_4; // SCL
} ConfigPacket;

typedef struct {
  uint8_t msg_type;
  uint8_t command_code;
} CommandPacket;

// ==========================================
// OTA BINARY STRUCTS (Packed & <= 250 bytes ตามเพดาน ESP-NOW)
// ==========================================
typedef struct __attribute__((packed)) {
  uint8_t  msg_type;       // MSG_TYPE_OTA_START
  uint16_t session_id;
  uint32_t total_size;
  uint16_t chunk_size;
  uint16_t total_chunks;
  char     version[16];
  char     md5[33];        // MD5 hex 32 ตัวอักษร + '\0' (เว้นว่างได้หากไม่ตรวจ)
} OtaStartPacket;          // 60 bytes

typedef struct __attribute__((packed)) {
  uint8_t  msg_type;                    // MSG_TYPE_OTA_DATA
  uint16_t session_id;
  uint16_t chunk_index;                 // 0 .. total_chunks - 1
  uint16_t data_len;                    // 1 .. OTA_CHUNK_MAX_BYTES
  uint16_t crc16;                       // CRC-16/CCITT ของ data[0..data_len-1]
  uint8_t  data[OTA_CHUNK_MAX_BYTES];
} OtaDataPacket;                        // 209 bytes

typedef struct __attribute__((packed)) {
  uint8_t  msg_type;       // MSG_TYPE_OTA_END
  uint16_t session_id;
  uint32_t total_size;
} OtaEndPacket;            // 7 bytes

typedef struct __attribute__((packed)) {
  uint8_t  msg_type;       // MSG_TYPE_OTA_ACK
  uint16_t session_id;
  uint16_t chunk_index;    // ก้อนที่ ACK หรือ OTA_CHUNK_CTRL_INDEX (0xFFFF)
  uint8_t  status;         // OTA_STATUS_*
  char     device_id[20];
} OtaAckPacket;            // 26 bytes

typedef struct __attribute__((packed)) {
  uint8_t  msg_type;       // MSG_TYPE_OTA_ABORT
  uint16_t session_id;
  uint8_t  reason;
} OtaAbortPacket;          // 4 bytes

typedef struct __attribute__((packed)) {
  uint8_t  msg_type;       // MSG_TYPE_OTA_HTTP_TRIGGER (Mode B Fallback)
  uint16_t session_id;
  uint32_t total_size;
  uint16_t port;           // พอร์ต HTTP Server บน SoftAP ของ Gateway (เช่น 8080)
  char     ssid[33];       // SSID ของ SoftAP ชั่วคราว
  char     password[33];   // รหัสผ่าน SoftAP ชั่วคราว
  char     path[48];       // เช่น "/ota/node.bin"
  char     version[16];
  char     md5[33];
} OtaHttpTriggerPacket;    // 172 bytes

// ==========================================
// ADVANCED SENSOR TUNING & RADAR CONFIG STRUCTS (Packed & <= 250B)
// ==========================================
typedef struct __attribute__((packed)) {
  uint8_t  msg_type;             // MSG_TYPE_SENSOR_TUNING
  uint16_t lux_delta_threshold;  // เกณฑ์ส่งแสงด่วน (lx) ค่าเริ่มต้น 20
  uint16_t lux_cooldown_sec;     // ช่วงหน่วงส่ง Event แสง (วินาที) ค่าเริ่มต้น 5
  int16_t  temp_offset_x10;      // ค่าชดเชยอุณหภูมิ x10 (เช่น -15 = -1.5°C)
  int16_t  hum_offset_x10;       // ค่าชดเชยความชื้น x10 (เช่น +20 = +2.0%)
  uint16_t vacancy_hold_sec;     // เวลาหน่วงเสริมก่อนรายงานห้องว่าง (วินาที) ค่าเริ่มต้น 0
} SensorTuningPacket;            // 11 bytes

typedef struct __attribute__((packed)) {
  uint8_t  msg_type;             // MSG_TYPE_RADAR_CONFIG
  uint8_t  max_move_gate;        // 2..8
  uint8_t  max_still_gate;       // 2..8
  uint16_t absence_delay_sec;    // 0..600 วินาที
  uint8_t  move_threshold[9];    // Gate 0..8 (0..100, 100 = ปิด Gate)
  uint8_t  still_threshold[9];   // Gate 0..8 (0..100, 100 = ปิด Gate)
} RadarConfigPacket;             // 23 bytes

// ตรวจสอบเพดาน 250 bytes ของ ESP-NOW ตั้งแต่ตอน Compile
static_assert(sizeof(OtaStartPacket)       <= 250, "OtaStartPacket exceeds 250 bytes");
static_assert(sizeof(OtaDataPacket)        <= 250, "OtaDataPacket exceeds 250 bytes");
static_assert(sizeof(OtaEndPacket)         <= 250, "OtaEndPacket exceeds 250 bytes");
static_assert(sizeof(OtaAckPacket)         <= 250, "OtaAckPacket exceeds 250 bytes");
static_assert(sizeof(OtaAbortPacket)       <= 250, "OtaAbortPacket exceeds 250 bytes");
static_assert(sizeof(OtaHttpTriggerPacket) <= 250, "OtaHttpTriggerPacket exceeds 250 bytes");
static_assert(sizeof(SensorTuningPacket) <= 250, "SensorTuningPacket exceeds 250 bytes");
static_assert(sizeof(RadarConfigPacket)  <= 250, "RadarConfigPacket exceeds 250 bytes");

// ==========================================
// HELPER: CRC-16/CCITT-FALSE สำหรับตรวจความถูกต้องรายก้อน
// ==========================================
static inline uint16_t smartClassCrc16(const uint8_t* data, size_t len) {
  uint16_t crc = 0xFFFF;
  for (size_t i = 0; i < len; i++) {
    crc ^= (uint16_t)data[i] << 8;
    for (uint8_t bit = 0; bit < 8; bit++) {
      if (crc & 0x8000) {
        crc = (crc << 1) ^ 0x1021;
      } else {
        crc <<= 1;
      }
    }
  }
  return crc;
}

#endif
