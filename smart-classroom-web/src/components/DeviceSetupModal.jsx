import { useState } from 'react';
import { X, AlertTriangle, Cpu, CheckSquare } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';

// --- กำหนดกลุ่มพินให้เหมาะสมกับ ESP32 38-Pin ---
const SAFE_OUTPUT_PINS = [2, 4, 13, 14, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33];
const INPUT_ONLY_PINS = [34, 35, 36, 39];
const STRAPPING_PINS = [0, 5, 12, 15];

const GPIO_FLAG_KEYS = ['active_sensors', 'has_dht', 'has_light'];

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

export default function DeviceSetupModal({ isOpen, onClose, onSave, device, roomsList = [] }) {
  const { t } = useLanguage();

  const [activeSensors, setActiveSensors] = useState(() => {
    const caps = parseCapabilities(device?.capabilities);
    const gpio = caps.gpio_config || {};
    return {
      dht: gpio.has_dht !== undefined ? gpio.has_dht === 1 : true,
      light: gpio.has_light !== undefined ? gpio.has_light === 1 : true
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
        defaultGpio = { sensor_pin: 34, dht_pin: 4, sda_pin: 21, scl_pin: 22 };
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
  const isVirtualNode = device.firmware_version?.includes('GW') || device.node_id?.includes('-L') || device.node_id?.includes('-A');

  const handleSave = (e) => {
    e.preventDefault();
    let final_gpio_config = { ...formData.gpio_config };
    if (device.device_type === 'multi_sensor') {
      final_gpio_config.has_dht = activeSensors.dht ? 1 : 0;
      final_gpio_config.has_light = activeSensors.light ? 1 : 0;
    }
    const configData = {
      device_id: device.node_id,
      room_id: formData.room_id,
      device_name: formData.device_name,
      sampling_interval: parseInt(formData.sampling_interval, 10),
      telemetry_interval: parseInt(formData.telemetry_interval, 10),
      gpio_config: final_gpio_config
    };
    onSave(configData, isPending);
  };

  const handleGpioChange = (key, value) => {
    setFormData(prev => ({
      ...prev,
      gpio_config: { ...prev.gpio_config, [key]: parseInt(value, 10) }
    }));
  };

  const hasWarning = Object.entries(formData.gpio_config).some(([key, pin]) => {
    if (GPIO_FLAG_KEYS.includes(key)) return false;
    if (key === 'dht_pin' && !activeSensors.dht) return false;
    if ((key === 'sda_pin' || key === 'scl_pin') && !activeSensors.light) return false;
    return STRAPPING_PINS.includes(Number(pin));
  });

  return (
    <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-3 sm:p-4 backdrop-blur-sm">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-md flex flex-col max-h-[92dvh] sm:max-h-[90dvh] overflow-hidden animate-in fade-in zoom-in duration-200">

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

            {device.device_type === 'multi_sensor' && (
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
