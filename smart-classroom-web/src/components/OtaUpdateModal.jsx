import { useState, useEffect, useMemo } from 'react';
import { X, Upload, Server, Cpu, AlertTriangle, Radio, Wifi, RefreshCw } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';

const MD5_REGEX = /^[0-9a-fA-F]{32}$/;

export default function OtaUpdateModal({
  isOpen,
  onClose,
  target,
  gatewayStatus = {},
  onSubmit,
  isSubmitting = false,
}) {
  const { t } = useLanguage();
  const isGatewayMode = target?.type === 'gateway';
  const device = target?.device || null;

  const gatewayOptions = useMemo(() => {
    const map = { ...gatewayStatus };
    if (!isGatewayMode && device?.gateway_id && !(device.gateway_id in map)) {
      map[device.gateway_id] = 'offline';
    }
    return Object.entries(map).sort(([idA, stA], [idB, stB]) => {
      if (stA !== stB) return stA === 'online' ? -1 : 1;
      return idA.localeCompare(idB);
    });
  }, [gatewayStatus, isGatewayMode, device]);

  const initialGateway = useMemo(() => {
    if (isGatewayMode) {
      if (target?.gatewayId) return target.gatewayId;
      const firstOnline = gatewayOptions.find(([, st]) => st === 'online');
      return firstOnline ? firstOnline[0] : (gatewayOptions[0]?.[0] || '');
    }
    if (device?.gateway_id) return device.gateway_id;
    const firstOnline = gatewayOptions.find(([, st]) => st === 'online');
    return firstOnline ? firstOnline[0] : (gatewayOptions[0]?.[0] || '');
  }, [isGatewayMode, target, device, gatewayOptions]);

  const [selectedGateway, setSelectedGateway] = useState(initialGateway);
  const [url, setUrl] = useState('');
  const [version, setVersion] = useState('');
  const [md5, setMd5] = useState('');
  const [mode, setMode] = useState('auto');
  const [force, setForce] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isSubmitting) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen || !target) return null;

  const activeGatewayStatus = selectedGateway ? (gatewayStatus[selectedGateway] || 'offline') : 'offline';
  const isGatewayOnline = activeGatewayStatus === 'online';

  const handleSubmit = (e) => {
    e.preventDefault();
    setErrorMsg('');

    const trimmedUrl = url.trim();
    const trimmedVersion = version.trim();
    const trimmedMd5 = md5.trim().toLowerCase();

    if (!selectedGateway) {
      setErrorMsg(t('modals.ota.errNoGateway'));
      return;
    }
    if (!isGatewayOnline) {
      setErrorMsg(t('modals.ota.errGatewayOffline', { gatewayId: selectedGateway }));
      return;
    }
    if (!trimmedUrl.startsWith('http://') && !trimmedUrl.startsWith('https://')) {
      setErrorMsg(t('modals.ota.errInvalidUrl'));
      return;
    }
    if (trimmedMd5 && !MD5_REGEX.test(trimmedMd5)) {
      setErrorMsg(t('modals.ota.errInvalidMd5'));
      return;
    }

    onSubmit({
      targetType: isGatewayMode ? 'gateway' : 'node',
      gatewayId: selectedGateway,
      deviceId: device?.node_id || null,
      deviceName: device?.device_name || device?.node_id || null,
      url: trimmedUrl,
      version: trimmedVersion,
      md5: trimmedMd5,
      mode: isGatewayMode ? undefined : mode,
      force: isGatewayMode ? force : undefined,
    });
  };

  const deliveryModes = [
    {
      id: 'auto',
      icon: RefreshCw,
      title: t('modals.ota.modeAutoTitle'),
      desc: t('modals.ota.modeAutoDesc'),
    },
    {
      id: 'espnow',
      icon: Radio,
      title: t('modals.ota.modeEspnowTitle'),
      desc: t('modals.ota.modeEspnowDesc'),
    },
    {
      id: 'http',
      icon: Wifi,
      title: t('modals.ota.modeHttpTitle'),
      desc: t('modals.ota.modeHttpDesc'),
    },
  ];

  return (
    <div
      className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-40 p-3 sm:p-4"
      onClick={() => { if (!isSubmitting) onClose(); }}
    >
      <div
        className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[92dvh] flex flex-col overflow-hidden border border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3 shrink-0 bg-slate-50/70">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className={`p-2 rounded-xl shrink-0 ${isGatewayMode ? 'bg-indigo-100 text-indigo-600' : 'bg-blue-100 text-blue-600'}`}>
              {isGatewayMode ? <Server size={20} /> : <Cpu size={20} />}
            </div>
            <div className="min-w-0">
              <h3 className="text-base sm:text-lg font-bold text-slate-800 truncate">
                {isGatewayMode ? t('modals.ota.titleGateway') : t('modals.ota.titleNode')}
              </h3>
              <p className="text-xs text-slate-500 truncate">
                {isGatewayMode ? t('modals.ota.subtitleGateway') : t('modals.ota.subtitleNode')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label={t('common.close')}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 transition-colors disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <form id="ota-update-form" onSubmit={handleSubmit} className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-5 space-y-4">
          {/* Target Node Banner */}
          {!isGatewayMode && device && (
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  {t('modals.ota.targetNode')}
                </p>
                <p className="text-sm font-bold text-slate-800 truncate mt-0.5">
                  {device.device_name || device.node_id}
                </p>
                <p className="text-xs font-mono text-slate-500 truncate">{device.node_id}</p>
              </div>
              {device.firmware_version && (
                <div className="text-right shrink-0">
                  <p className="text-[10px] font-medium uppercase text-slate-400">{t('modals.ota.currentFw')}</p>
                  <span className="inline-block mt-0.5 px-2 py-0.5 text-xs font-mono font-semibold rounded-md bg-blue-50 text-blue-700 border border-blue-200">
                    v{device.firmware_version}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Gateway Selector */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              {isGatewayMode ? t('modals.ota.targetGateway') : t('modals.ota.gatewayVia')}
            </label>
            {gatewayOptions.length === 0 ? (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center gap-2">
                <AlertTriangle size={16} className="shrink-0" />
                <span>{t('modals.ota.noGateways')}</span>
              </div>
            ) : (
              <select
                value={selectedGateway}
                onChange={(e) => { setSelectedGateway(e.target.value); setErrorMsg(''); }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:ring-2 focus:ring-indigo-200 focus:border-indigo-500 outline-none font-mono"
              >
                {gatewayOptions.map(([gwId, status]) => (
                  <option key={gwId} value={gwId}>
                    {gwId} ({status === 'online' ? t('common.online') : t('common.offline')})
                  </option>
                ))}
              </select>
            )}
            {selectedGateway && !isGatewayOnline && (
              <p className="mt-1.5 text-xs text-amber-600 flex items-center gap-1.5">
                <AlertTriangle size={14} className="shrink-0" />
                <span>{t('modals.ota.offlineWarning', { gatewayId: selectedGateway })}</span>
              </p>
            )}
          </div>

          {/* Firmware Binary URL */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              {t('modals.ota.firmwareUrl')} <span className="text-red-500">*</span>
            </label>
            <input
              type="url"
              required
              value={url}
              onChange={(e) => { setUrl(e.target.value); setErrorMsg(''); }}
              placeholder={isGatewayMode ? t('modals.ota.gatewayUrlPlaceholder') : t('modals.ota.nodeUrlPlaceholder')}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-200 focus:border-indigo-500 outline-none font-mono"
            />
            <p className="mt-1 text-[11px] text-slate-400 leading-relaxed">
              {t('modals.ota.firmwareUrlHint')}
            </p>
          </div>

          {/* Version & Optional MD5 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                {t('modals.ota.targetVersion')}
              </label>
              <input
                type="text"
                maxLength={32}
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder={isGatewayMode ? 'e.g. 1.3.1-S3' : 'e.g. 2.1.4'}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-200 focus:border-indigo-500 outline-none font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                {t('modals.ota.md5Label')}
              </label>
              <input
                type="text"
                maxLength={32}
                value={md5}
                onChange={(e) => { setMd5(e.target.value); setErrorMsg(''); }}
                placeholder={t('modals.ota.md5Placeholder')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-200 focus:border-indigo-500 outline-none font-mono"
              />
            </div>
          </div>

          {/* Mode Selector (Node OTA Only) */}
          {!isGatewayMode && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">
                {t('modals.ota.deliveryMode')}
              </label>
              <div className="grid grid-cols-1 gap-2">
                {deliveryModes.map((item) => {
                  const Icon = item.icon;
                  const active = mode === item.id;
                  return (
                    <button
                      type="button"
                      key={item.id}
                      onClick={() => setMode(item.id)}
                      className={`w-full text-left p-3 rounded-xl border transition-all flex items-start gap-3 ${
                        active
                          ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-200'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className={`p-1.5 rounded-lg shrink-0 mt-0.5 ${active ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-500'}`}>
                        <Icon size={15} />
                      </div>
                      <div className="min-w-0">
                        <p className={`text-xs font-bold ${active ? 'text-blue-800' : 'text-slate-700'}`}>
                          {item.title}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                          {item.desc}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Force Flag (Gateway OTA Only) */}
          {isGatewayMode && (
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={force}
                onChange={(e) => setForce(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-700">{t('modals.ota.forceUpdate')}</p>
                <p className="text-[11px] text-slate-500 mt-0.5">{t('modals.ota.forceUpdateHint')}</p>
              </div>
            </label>
          )}

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}
        </form>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors disabled:opacity-50"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            form="ota-update-form"
            disabled={isSubmitting || !isGatewayOnline || gatewayOptions.length === 0}
            className={`w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold text-white rounded-lg shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
              isGatewayMode ? 'bg-indigo-600 hover:bg-indigo-700' : 'bg-blue-600 hover:bg-blue-700'
            }`}
          >
            <Upload size={16} />
            {isSubmitting ? t('modals.ota.sending') : t('modals.ota.startOta')}
          </button>
        </div>
      </div>
    </div>
  );
}
