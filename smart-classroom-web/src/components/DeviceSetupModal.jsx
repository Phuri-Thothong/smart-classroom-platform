import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, AlertTriangle, Cpu, CheckSquare, SlidersHorizontal, ChevronDown, Radio, RotateCcw, Info } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';

// --- กำหนดกลุ่มพินให้เหมาะสมกับ ESP32 38-Pin ---
const SAFE_OUTPUT_PINS = [2, 4, 13, 14, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33];
const INPUT_ONLY_PINS = [34, 35, 36, 39];
const STRAPPING_PINS = [0, 5, 12, 15];

const GPIO_FLAG_KEYS = ['active_sensors', 'has_dht', 'has_light'];

const DEFAULT_SENSOR_TUNING = {
  lux_delta_threshold: 20,
  lux_cooldown_sec: 5,
  temp_offset: 0,
  hum_offset: 0,
  vacancy_hold_sec: 0,
};

const DEFAULT_RADAR_TUNING = {
  max_move_gate: 5,
  max_still_gate: 5,
  absence_delay_sec: 30,
  move_threshold: [100, 100, 40, 40, 40, 40, 30, 30, 30],
  still_threshold: [100, 100, 40, 40, 40, 40, 30, 30, 30],
};

const GATE_OPTIONS = [2, 3, 4, 5, 6, 7, 8];

const getDefaultTelemetryInterval = (type) => {
  if (type === 'lighting' || type === 'air_control') return 120;
  return 300;
};

const parseCapabilities = (rawCaps) => {
  if (!rawCaps) return {};
  try {
    let parsed = typeof rawCaps === 'string' ? JSON.parse(rawCaps) : rawCaps;
    if (typeof parsed === 'string') parsed = JSON.parse(parsed);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const normalizeGateArray = (arr, fallback) => {
  if (!Array.isArray(arr) || arr.length !== 9) return [...fallback];
  return arr.map((v, i) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback[i];
  });
};

function FieldInfoTooltip({ text, label }) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0, width: 260, placement: 'top' });
  const btnRef = useRef(null);
  const touchStartAtRef = useRef(0);
  const ignoreNextClickRef = useRef(false);

  const openAtButton = () => {
    const el = btnRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.min(272, window.innerWidth - 24);
    const placement = rect.top >= 120 ? 'top' : 'bottom';
    const top = placement === 'top' ? rect.top - 8 : rect.bottom + 8;
    const idealLeft = rect.left + rect.width / 2 - width / 2;
    const left = Math.max(12, Math.min(idealLeft, window.innerWidth - width - 12));
    setCoords({ top, left, width, placement });
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e) => {
      if (btnRef.current && btnRef.current.contains(e.target)) return;
      setOpen(false);
    };
    const handleClose = () => setOpen(false);
    document.addEventListener('pointerdown', handleOutside);
    window.addEventListener('scroll', handleClose, true);
    window.addEventListener('resize', handleClose);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      window.removeEventListener('scroll', handleClose, true);
      window.removeEventListener('resize', handleClose);
    };
  }, [open]);

  const handlePointerDown = (e) => {
    if (e.pointerType === 'mouse') {
      ignoreNextClickRef.current = false;
      return;
    }
    touchStartAtRef.current = Date.now();
    ignoreNextClickRef.current = true;
    if (open) {
      setOpen(false);
    } else {
      openAtButton();
    }
  };

  const handlePointerUp = (e) => {
    if (e.pointerType === 'mouse') return;
    // บนมือถือ: กดค้าง (>= 350ms) แสดงขณะกดและปิดเมื่อปล่อยนิ้ว; แตะสั้นเปิดค้างไว้ให้อ่านสะดวก
    if (Date.now() - touchStartAtRef.current >= 350) {
      setOpen(false);
    }
  };

  const handleClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (ignoreNextClickRef.current) {
      ignoreNextClickRef.current = false;
      return;
    }
    if (open) {
      setOpen(false);
    } else {
      openAtButton();
    }
  };

  return (
    <span className="inline-flex items-center shrink-0">
      <button
        ref={btnRef}
        type="button"
        aria-label={label}
        onMouseEnter={openAtButton}
        onMouseLeave={() => setOpen(false)}
        onFocus={openAtButton}
        onBlur={() => setOpen(false)}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => setOpen(false)}
        onContextMenu={(e) => e.preventDefault()}
        onClick={handleClick}
        className="p-0.5 rounded-full text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 focus:outline-none focus:ring-2 focus:ring-indigo-200 transition-colors select-none touch-manipulation"
      >
        <Info size={13} />
      </button>
      {open && typeof document !== 'undefined' && createPortal(
        <div
          role="tooltip"
          style={{
            position: 'fixed',
            top: coords.top,
            left: coords.left,
            width: coords.width,
            transform: coords.placement === 'top' ? 'translateY(-100%)' : 'none',
          }}
          className="z-70 pointer-events-none rounded-lg bg-slate-900/95 text-slate-100 text-[11px] leading-relaxed px-3 py-2 shadow-xl border border-slate-700/80 whitespace-normal font-normal text-left"
        >
          {text}
        </div>,
        document.body
      )}
    </span>
  );
}

export default function DeviceSetupModal({ isOpen, onClose, onSave, device, roomsList = [] }) {
  const { t } = useLanguage();

  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  const [applyRadarTuning, setApplyRadarTuning] = useState(false);

  const [activeSensors, setActiveSensors] = useState(() => {
    const caps = parseCapabilities(device?.capabilities);
    const gpio = caps.gpio_config || {};
    return {
      dht: gpio.has_dht !== undefined ? gpio.has_dht === 1 : true,
      light: gpio.has_light !== undefined ? gpio.has_light === 1 : true
    };
  });

  const [sensorTuning, setSensorTuning] = useState(() => {
    const caps = parseCapabilities(device?.capabilities);
    const saved = caps.sensor_tuning || {};
    return {
      lux_delta_threshold: saved.lux_delta_threshold ?? DEFAULT_SENSOR_TUNING.lux_delta_threshold,
      lux_cooldown_sec: saved.lux_cooldown_sec ?? DEFAULT_SENSOR_TUNING.lux_cooldown_sec,
      temp_offset: saved.temp_offset ?? DEFAULT_SENSOR_TUNING.temp_offset,
      hum_offset: saved.hum_offset ?? DEFAULT_SENSOR_TUNING.hum_offset,
      vacancy_hold_sec: saved.vacancy_hold_sec ?? DEFAULT_SENSOR_TUNING.vacancy_hold_sec,
    };
  });

  const [radarTuning, setRadarTuning] = useState(() => {
    const caps = parseCapabilities(device?.capabilities);
    const saved = caps.radar_tuning || {};
    return {
      max_move_gate: saved.max_move_gate ?? DEFAULT_RADAR_TUNING.max_move_gate,
      max_still_gate: saved.max_still_gate ?? DEFAULT_RADAR_TUNING.max_still_gate,
      absence_delay_sec: saved.absence_delay_sec ?? DEFAULT_RADAR_TUNING.absence_delay_sec,
      move_threshold: normalizeGateArray(saved.move_threshold, DEFAULT_RADAR_TUNING.move_threshold),
      still_threshold: normalizeGateArray(saved.still_threshold, DEFAULT_RADAR_TUNING.still_threshold),
    };
  });

  const [formData, setFormData] = useState(() => {
    if (!device) {
      return { room_id: '', device_name: '', sampling_interval: 5, telemetry_interval: 300, gpio_config: {} };
    }

    const caps = parseCapabilities(device.capabilities);
    let defaultGpio = caps.gpio_config ? { ...caps.gpio_config } : {};
    const hasRealPins = Object.keys(defaultGpio).some(k => !GPIO_FLAG_KEYS.includes(k));

    if (!hasRealPins) {
      const type = device.device_type;
      if (type === 'lighting' || type === 'air_control') {
        defaultGpio = { control_pin: 26 };
      } else if (type === 'occupancy') {
        defaultGpio = { out_pin: 34 };
      } else if (type === 'energy_node') {
        defaultGpio = { rx_pin: 16, tx_pin: 17 };
      } else if (type === 'multi_sensor') {
        defaultGpio = { sensor_pin: 34, dht_pin: 13, sda_pin: 21, scl_pin: 22 };
      }
    }

    const defaultTel = getDefaultTelemetryInterval(device.device_type);

    return {
      room_id: device.room_id || (roomsList.length > 0 ? roomsList[0].room_id : ''),
      device_name: device.device_name || '',
      sampling_interval: caps.sampling_interval || device.sampling_interval || 5,
      telemetry_interval: caps.telemetry_interval || device.telemetry_interval || defaultTel,
      gpio_config: defaultGpio
    };
  });

  if (!isOpen || !device) return null;

  const isPending = device.status === 'pending';
  const isControlNode = device.device_type === 'lighting' || device.device_type === 'air_control';
  const isMultiSensor = device.device_type === 'multi_sensor';
  const isVirtualNode = device.firmware_version?.includes('GW') || device.node_id?.includes('-L') || device.node_id?.includes('-A');

  const handleSave = (e) => {
    e.preventDefault();
    let final_gpio_config = { ...formData.gpio_config };
    if (isMultiSensor) {
      final_gpio_config.has_dht = activeSensors.dht ? 1 : 0;
      final_gpio_config.has_light = activeSensors.light ? 1 : 0;
    }

    const configData = {
      device_id: device.node_id,
      room_id: formData.room_id,
      device_name: formData.device_name,
      sampling_interval: parseInt(formData.sampling_interval, 10),
      telemetry_interval: parseInt(formData.telemetry_interval, 10),
      gpio_config: final_gpio_config,
    };

    if (isMultiSensor) {
      configData.sensor_tuning = {
        lux_delta_threshold: Math.max(1, Math.min(2000, parseInt(sensorTuning.lux_delta_threshold, 10) || 20)),
        lux_cooldown_sec: Math.max(1, Math.min(300, parseInt(sensorTuning.lux_cooldown_sec, 10) || 5)),
        temp_offset: Math.max(-10, Math.min(10, parseFloat(sensorTuning.temp_offset) || 0)),
        hum_offset: Math.max(-20, Math.min(20, parseFloat(sensorTuning.hum_offset) || 0)),
        vacancy_hold_sec: Math.max(0, Math.min(600, parseInt(sensorTuning.vacancy_hold_sec, 10) || 0)),
      };
      configData.radar_tuning = {
        max_move_gate: Math.max(2, Math.min(8, parseInt(radarTuning.max_move_gate, 10) || 5)),
        max_still_gate: Math.max(2, Math.min(8, parseInt(radarTuning.max_still_gate, 10) || 5)),
        absence_delay_sec: Math.max(0, Math.min(600, parseInt(radarTuning.absence_delay_sec, 10) || 30)),
        move_threshold: normalizeGateArray(radarTuning.move_threshold, DEFAULT_RADAR_TUNING.move_threshold),
        still_threshold: normalizeGateArray(radarTuning.still_threshold, DEFAULT_RADAR_TUNING.still_threshold),
      };
      configData.apply_radar_tuning = applyRadarTuning;
    }

    onSave(configData, isPending);
  };

  const handleGpioChange = (key, value) => {
    setFormData(prev => ({
      ...prev,
      gpio_config: { ...prev.gpio_config, [key]: parseInt(value, 10) }
    }));
  };

  const handleGateThresholdChange = (field, gateIdx, rawVal) => {
    const val = rawVal === '' ? '' : Math.max(0, Math.min(100, parseInt(rawVal, 10) || 0));
    setRadarTuning(prev => ({
      ...prev,
      [field]: prev[field].map((item, idx) => (idx === gateIdx ? val : item)),
    }));
  };

  const handleResetRadarDefaults = () => {
    setRadarTuning({
      ...DEFAULT_RADAR_TUNING,
      move_threshold: [...DEFAULT_RADAR_TUNING.move_threshold],
      still_threshold: [...DEFAULT_RADAR_TUNING.still_threshold],
    });
  };

  const hasWarning = Object.entries(formData.gpio_config).some(([key, pin]) => {
    if (GPIO_FLAG_KEYS.includes(key)) return false;
    if (key === 'dht_pin' && !activeSensors.dht) return false;
    if ((key === 'sda_pin' || key === 'scl_pin') && !activeSensors.light) return false;
    return STRAPPING_PINS.includes(Number(pin));
  });

  return (
    <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-3 sm:p-4 backdrop-blur-sm">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl flex flex-col max-h-[92dvh] sm:max-h-[90dvh] overflow-hidden animate-in fade-in zoom-in duration-200">

        <div className="flex justify-between items-center px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-100 shrink-0 bg-white gap-2">
          <h3 className="text-base sm:text-lg font-semibold text-slate-800 truncate">
            {isPending ? t('modals.deviceSetup.approveTitle') : t('modals.deviceSetup.configTitle')}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="p-1 -mr-1 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors shrink-0"
          >
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSave} className="flex flex-col flex-1 min-h-0 overflow-hidden">
          <div className="p-4 sm:p-6 space-y-4 sm:space-y-5 overflow-y-auto flex-1 min-h-0 custom-scrollbar">
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1.5">{t('modals.deviceSetup.deviceId')}</label>
              <input
                type="text"
                disabled
                value={device.node_id}
                className="w-full border border-slate-200 rounded-md text-sm p-2.5 bg-slate-50 text-slate-500 font-mono"
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1.5">{t('modals.deviceSetup.deviceName')}</label>
              <input
                type="text"
                placeholder={t('modals.deviceSetup.deviceNamePlaceholder')}
                required
                value={formData.device_name}
                onChange={e => setFormData({ ...formData, device_name: e.target.value })}
                className="w-full border border-slate-300 rounded-md text-sm p-2.5 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1.5">{t('modals.deviceSetup.assignRoom')}</label>
              {isPending || isVirtualNode ? (
                <select
                  required
                  value={formData.room_id}
                  onChange={e => setFormData({ ...formData, room_id: e.target.value })}
                  disabled={isVirtualNode}
                  className={`w-full border border-slate-300 rounded-md text-sm p-2.5 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 bg-white ${isVirtualNode ? 'bg-slate-100 text-slate-500 cursor-not-allowed' : ''}`}
                >
                  <option value="">{t('modals.deviceSetup.selectRoom')}</option>
                  {roomsList.map(r => <option key={r.room_id} value={r.room_id}>{r.room_name || `${t('common.room')} ${r.room_id}`}</option>)}
                </select>
              ) : (
                <div className="flex items-center justify-between gap-2 w-full border border-slate-200 rounded-md text-sm p-2.5 bg-slate-50 text-slate-600 font-medium">
                  <span className="truncate">{t('common.room')} {formData.room_id}</span>
                  <span className="text-[10px] bg-slate-200 text-slate-600 px-2 py-0.5 rounded font-bold shrink-0">{t('modals.deviceSetup.locked')}</span>
                </div>
              )}

              {isVirtualNode && (
                <p className="text-[11px] text-slate-400 mt-1">{t('modals.deviceSetup.virtualRoomHint')}</p>
              )}
            </div>

            <div>
              <div className="grid grid-cols-2 gap-3 sm:gap-4">
                <div>
                  <label className="block text-xs sm:text-sm font-semibold text-slate-700 mb-1.5">{t('modals.deviceSetup.samplingSec')}</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={formData.sampling_interval}
                    onChange={e => setFormData({ ...formData, sampling_interval: e.target.value })}
                    className="w-full border border-slate-300 rounded-md text-sm p-2.5 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs sm:text-sm font-semibold text-slate-700 mb-1.5">
                    {isControlNode ? t('modals.deviceSetup.heartbeatSec') : t('modals.deviceSetup.telemetrySec')}
                  </label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={formData.telemetry_interval}
                    onChange={e => setFormData({ ...formData, telemetry_interval: e.target.value })}
                    className="w-full border border-slate-300 rounded-md text-sm p-2.5 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-400 mt-1.5 leading-relaxed">
                {isControlNode
                  ? t('modals.deviceSetup.controlIntervalHint')
                  : t('modals.deviceSetup.sensorIntervalHint')}
              </p>
            </div>

            <div className="border-t border-slate-100" />

            {isMultiSensor && (
              <div className="bg-blue-50/50 p-3.5 sm:p-4 rounded-lg border border-blue-100 space-y-2.5 sm:space-y-3">
                <div className="flex items-center gap-2 text-blue-800">
                  <CheckSquare size={18} className="shrink-0" />
                  <h4 className="text-sm font-semibold">{t('modals.deviceSetup.installedSensors')}</h4>
                </div>
                <div className="flex flex-col gap-2">
                  <label className="flex items-start gap-2.5 text-sm text-slate-600 opacity-70">
                    <input type="checkbox" checked={true} disabled className="mt-1 rounded text-blue-600 cursor-not-allowed shrink-0" />
                    <span>{t('modals.deviceSetup.radarRequired')}</span>
                  </label>
                  <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeSensors.dht}
                      onChange={e => setActiveSensors({ ...activeSensors, dht: e.target.checked })}
                      className="mt-1 rounded text-blue-600 cursor-pointer shrink-0"
                    />
                    <span>{t('modals.deviceSetup.dhtLabel')}</span>
                  </label>
                  <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeSensors.light}
                      onChange={e => setActiveSensors({ ...activeSensors, light: e.target.checked })}
                      className="mt-1 rounded text-blue-600 cursor-pointer shrink-0"
                    />
                    <span>{t('modals.deviceSetup.bh1750Label')}</span>
                  </label>
                </div>
              </div>
            )}

            <div className="space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2 text-slate-800">
                  <Cpu size={18} className="text-blue-600 shrink-0" />
                  <h4 className="text-sm font-semibold">{t('modals.deviceSetup.hardwareConfig')}</h4>
                </div>
                <span className="text-[10px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded uppercase font-bold tracking-wider">
                  {device.device_type}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 mt-2">
                {Object.keys(formData.gpio_config).map((pinKey) => {
                  if (GPIO_FLAG_KEYS.includes(pinKey)) return null;
                  if (pinKey === 'dht_pin' && !activeSensors.dht) return null;
                  if ((pinKey === 'sda_pin' || pinKey === 'scl_pin') && !activeSensors.light) return null;

                  return (
                    <div key={pinKey}>
                      <label className="block text-xs font-semibold text-slate-600 capitalize mb-1">
                        {pinKey.replace('_', ' ')}
                      </label>
                      <select
                        value={formData.gpio_config[pinKey]}
                        onChange={e => handleGpioChange(pinKey, e.target.value)}
                        className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:border-blue-500 font-mono bg-slate-50"
                      >
                        <optgroup label={t('modals.deviceSetup.safeOutputPins')}>{SAFE_OUTPUT_PINS.map(pin => <option key={`safe-${pin}`} value={pin}>GPIO {pin}</option>)}</optgroup>
                        <optgroup label={t('modals.deviceSetup.inputOnlyPins')}>{INPUT_ONLY_PINS.map(pin => <option key={`in-${pin}`} value={pin}>GPIO {pin}</option>)}</optgroup>
                        <optgroup label={t('modals.deviceSetup.strappingPins')}>{STRAPPING_PINS.map(pin => <option key={`strap-${pin}`} value={pin}>GPIO {pin}</option>)}</optgroup>
                      </select>
                    </div>
                  );
                })}
              </div>

              {hasWarning && (
                <div className="mt-3 bg-orange-50 text-orange-700 p-2.5 rounded-md text-xs flex items-start gap-2 border border-orange-200">
                  <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                  <span><strong>{t('modals.deviceSetup.cautionTitle')}</strong> {t('modals.deviceSetup.strappingWarning')}</span>
                </div>
              )}
            </div>

            {/* ADVANCED SETTINGS ACCORDION (Multi-Sensor Only) */}
            {isMultiSensor && (
              <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50/40">
                <button
                  type="button"
                  onClick={() => setIsAdvancedOpen(prev => !prev)}
                  className="w-full px-3.5 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-100/70 transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="p-1.5 rounded-md bg-indigo-50 text-indigo-600 shrink-0">
                      <SlidersHorizontal size={16} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-800 truncate">{t('modals.deviceSetup.advancedSettings')}</p>
                      <p className="text-[11px] text-slate-500 truncate">{t('modals.deviceSetup.advancedSubtitle')}</p>
                    </div>
                  </div>
                  <ChevronDown size={18} className={`text-slate-400 shrink-0 transition-transform duration-200 ${isAdvancedOpen ? 'rotate-180' : ''}`} />
                </button>

                {isAdvancedOpen && (
                  <div className="px-3.5 pb-4 pt-2 border-t border-slate-200/80 space-y-4 bg-white">
                    {/* A. Sensor Calibration & Thresholds */}
                    <div className="space-y-3">
                      <h5 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                        {t('modals.deviceSetup.calibrationTitle')}
                      </h5>

                      <div className="grid grid-cols-2 gap-3 items-end">
                        {activeSensors.light && (
                          <>
                            <div>
                              <div className="flex items-center gap-1 mb-1">
                                <label className="text-xs font-medium text-slate-600 leading-tight">
                                  {t('modals.deviceSetup.luxDeltaLabel')}
                                </label>
                                <FieldInfoTooltip
                                  label={t('modals.deviceSetup.luxDeltaLabel')}
                                  text={t('modals.deviceSetup.luxDeltaInfo')}
                                />
                              </div>
                              <input
                                type="number"
                                min="1"
                                max="2000"
                                value={sensorTuning.lux_delta_threshold}
                                onChange={e => setSensorTuning({ ...sensorTuning, lux_delta_threshold: e.target.value })}
                                className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:border-blue-500 font-mono"
                              />
                            </div>
                            <div>
                              <div className="flex items-center gap-1 mb-1">
                                <label className="text-xs font-medium text-slate-600 leading-tight">
                                  {t('modals.deviceSetup.luxCooldownLabel')}
                                </label>
                                <FieldInfoTooltip
                                  label={t('modals.deviceSetup.luxCooldownLabel')}
                                  text={t('modals.deviceSetup.luxCooldownInfo')}
                                />
                              </div>
                              <input
                                type="number"
                                min="1"
                                max="300"
                                value={sensorTuning.lux_cooldown_sec}
                                onChange={e => setSensorTuning({ ...sensorTuning, lux_cooldown_sec: e.target.value })}
                                className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:border-blue-500 font-mono"
                              />
                            </div>
                          </>
                        )}

                        {activeSensors.dht && (
                          <>
                            <div>
                              <div className="flex items-center gap-1 mb-1">
                                <label className="text-xs font-medium text-slate-600 leading-tight">
                                  {t('modals.deviceSetup.tempOffsetLabel')}
                                </label>
                                <FieldInfoTooltip
                                  label={t('modals.deviceSetup.tempOffsetLabel')}
                                  text={t('modals.deviceSetup.tempOffsetInfo')}
                                />
                              </div>
                              <input
                                type="number"
                                step="0.1"
                                min="-10"
                                max="10"
                                value={sensorTuning.temp_offset}
                                onChange={e => setSensorTuning({ ...sensorTuning, temp_offset: e.target.value })}
                                className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:border-blue-500 font-mono"
                              />
                            </div>
                            <div>
                              <div className="flex items-center gap-1 mb-1">
                                <label className="text-xs font-medium text-slate-600 leading-tight">
                                  {t('modals.deviceSetup.humOffsetLabel')}
                                </label>
                                <FieldInfoTooltip
                                  label={t('modals.deviceSetup.humOffsetLabel')}
                                  text={t('modals.deviceSetup.humOffsetInfo')}
                                />
                              </div>
                              <input
                                type="number"
                                step="0.1"
                                min="-20"
                                max="20"
                                value={sensorTuning.hum_offset}
                                onChange={e => setSensorTuning({ ...sensorTuning, hum_offset: e.target.value })}
                                className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:border-blue-500 font-mono"
                              />
                            </div>
                          </>
                        )}

                        <div className="col-span-2">
                          <div className="flex items-center gap-1 mb-1">
                            <label className="text-xs font-medium text-slate-600 leading-tight">
                              {t('modals.deviceSetup.vacancyHoldLabel')}
                            </label>
                            <FieldInfoTooltip
                              label={t('modals.deviceSetup.vacancyHoldLabel')}
                              text={t('modals.deviceSetup.vacancyHoldInfo')}
                            />
                          </div>
                          <input
                            type="number"
                            min="0"
                            max="600"
                            value={sensorTuning.vacancy_hold_sec}
                            onChange={e => setSensorTuning({ ...sensorTuning, vacancy_hold_sec: e.target.value })}
                            className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:border-blue-500 font-mono"
                          />
                        </div>
                      </div>

                      <p className="text-[11px] text-slate-400 leading-relaxed">
                        {t('modals.deviceSetup.calibrationHint')}
                      </p>
                    </div>

                    <div className="border-t border-slate-100" />

                    {/* B. HLK-LD2410B UART Radar Tuning */}
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-slate-700">
                          <Radio size={15} className="text-indigo-600 shrink-0" />
                          <h5 className="text-xs font-bold uppercase tracking-wider">
                            {t('modals.deviceSetup.radarTuningTitle')}
                          </h5>
                        </div>
                        <button
                          type="button"
                          onClick={handleResetRadarDefaults}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-indigo-600 px-2 py-0.5 rounded hover:bg-indigo-50 transition-colors"
                        >
                          <RotateCcw size={12} />
                          {t('modals.deviceSetup.resetDefaults')}
                        </button>
                      </div>

                      <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-indigo-200 bg-indigo-50/50 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={applyRadarTuning}
                          onChange={e => setApplyRadarTuning(e.target.checked)}
                          className="mt-0.5 rounded text-indigo-600 cursor-pointer shrink-0"
                        />
                        <div className="text-xs">
                          <p className="font-semibold text-indigo-900">{t('modals.deviceSetup.radarWriteToggle')}</p>
                          <p className="text-[11px] text-indigo-700/80 mt-0.5 leading-relaxed">
                            {t('modals.deviceSetup.radarWiringHint')}
                          </p>
                        </div>
                      </label>

                      <div className="space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                          <div>
                            <div className="flex items-center gap-1 mb-1">
                              <label className={`text-xs font-medium leading-tight ${applyRadarTuning ? 'text-slate-600' : 'text-slate-400'}`}>
                                {t('modals.deviceSetup.maxMoveGate')}
                              </label>
                              <FieldInfoTooltip
                                label={t('modals.deviceSetup.maxMoveGate')}
                                text={t('modals.deviceSetup.maxMoveGateInfo')}
                              />
                            </div>
                            <select
                              disabled={!applyRadarTuning}
                              value={radarTuning.max_move_gate}
                              onChange={e => setRadarTuning({ ...radarTuning, max_move_gate: parseInt(e.target.value, 10) })}
                              className="w-full h-9 border border-slate-300 rounded-md text-xs px-2.5 bg-white font-mono disabled:bg-slate-100 disabled:text-slate-400"
                            >
                              {GATE_OPTIONS.map(g => (
                                <option key={`mv-${g}`} value={g}>RG {g} ({(g * 0.75).toFixed(2)} m)</option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <div className="flex items-center gap-1 mb-1">
                              <label className={`text-xs font-medium leading-tight ${applyRadarTuning ? 'text-slate-600' : 'text-slate-400'}`}>
                                {t('modals.deviceSetup.maxStillGate')}
                              </label>
                              <FieldInfoTooltip
                                label={t('modals.deviceSetup.maxStillGate')}
                                text={t('modals.deviceSetup.maxStillGateInfo')}
                              />
                            </div>
                            <select
                              disabled={!applyRadarTuning}
                              value={radarTuning.max_still_gate}
                              onChange={e => setRadarTuning({ ...radarTuning, max_still_gate: parseInt(e.target.value, 10) })}
                              className="w-full h-9 border border-slate-300 rounded-md text-xs px-2.5 bg-white font-mono disabled:bg-slate-100 disabled:text-slate-400"
                            >
                              {GATE_OPTIONS.map(g => (
                                <option key={`st-${g}`} value={g}>RG {g} ({(g * 0.75).toFixed(2)} m)</option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <div className="flex items-center gap-1 mb-1">
                              <label className={`text-xs font-medium leading-tight ${applyRadarTuning ? 'text-slate-600' : 'text-slate-400'}`}>
                                {t('modals.deviceSetup.absenceDelaySec')}
                              </label>
                              <FieldInfoTooltip
                                label={t('modals.deviceSetup.absenceDelaySec')}
                                text={t('modals.deviceSetup.absenceDelayInfo')}
                              />
                            </div>
                            <input
                              type="number"
                              min="0"
                              max="600"
                              disabled={!applyRadarTuning}
                              value={radarTuning.absence_delay_sec}
                              onChange={e => setRadarTuning({ ...radarTuning, absence_delay_sec: e.target.value })}
                              className="w-full h-9 border border-slate-300 rounded-md text-xs px-2.5 font-mono disabled:bg-slate-100 disabled:text-slate-400"
                            />
                          </div>
                        </div>


                        <div>
                          <div className="flex items-center gap-1 mb-1.5">
                            <p className={`text-[11px] font-medium ${applyRadarTuning ? 'text-slate-600' : 'text-slate-400'}`}>
                              {t('modals.deviceSetup.gateTableHeader')}
                            </p>
                            <FieldInfoTooltip
                              label={t('modals.deviceSetup.gateTableHeader')}
                              text={t('modals.deviceSetup.gateTableInfo')}
                            />
                          </div>
                          <div className={`border border-slate-200 rounded-md overflow-hidden transition-opacity ${applyRadarTuning ? 'opacity-100' : 'opacity-60'}`}>
                            <table className="w-full table-fixed text-xs">
                              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                                <tr>
                                  <th className="py-1.5 px-2.5 text-left font-semibold w-[36%]">{t('modals.deviceSetup.gateCol')}</th>
                                  <th className="py-1.5 px-2 text-center font-semibold w-[32%]">{t('modals.deviceSetup.moveCol')}</th>
                                  <th className="py-1.5 px-2 text-center font-semibold w-[32%]">{t('modals.deviceSetup.stillCol')}</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {Array.from({ length: 9 }, (_, g) => (
                                  <tr key={`rg-${g}`} className="hover:bg-slate-50/70">
                                    <td className="py-1 px-2.5 font-mono text-slate-600">
                                      RG {g} <span className="text-[10px] text-slate-400">({(g * 0.75).toFixed(2)}m)</span>
                                    </td>
                                    <td className="py-1 px-2">
                                      <input
                                        type="number"
                                        min="0"
                                        max="100"
                                        disabled={!applyRadarTuning}
                                        value={radarTuning.move_threshold[g]}
                                        onChange={e => handleGateThresholdChange('move_threshold', g, e.target.value)}
                                        className="w-full border border-slate-200 rounded px-2 py-1 text-center font-mono text-xs disabled:bg-slate-100"
                                      />
                                    </td>
                                    <td className="py-1 px-2">
                                      <input
                                        type="number"
                                        min="0"
                                        max="100"
                                        disabled={!applyRadarTuning}
                                        value={radarTuning.still_threshold[g]}
                                        onChange={e => handleGateThresholdChange('still_threshold', g, e.target.value)}
                                        className="w-full border border-slate-200 rounded px-2 py-1 text-center font-mono text-xs disabled:bg-slate-100"
                                      />
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="px-4 sm:px-6 py-3 sm:py-4 border-t border-slate-100 bg-slate-50 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="w-full sm:w-auto px-5 py-2.5 text-sm font-medium text-slate-600 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="w-full sm:w-auto px-5 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-sm transition-colors"
            >
              {isPending ? t('modals.deviceSetup.approveAndSave') : t('modals.deviceSetup.saveConfig')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
