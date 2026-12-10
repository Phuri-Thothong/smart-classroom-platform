import { useState, useEffect, useMemo } from 'react';
import {
  X, Upload, Server, Cpu, AlertTriangle, Radio, Wifi, RefreshCw,
  HelpCircle, Package, Link2, ExternalLink
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import { authFetch } from '../utils/api';

const MD5_REGEX = /^[0-9a-fA-F]{32}$/;

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

function normalizeVersion(ver) {
  return (ver || '').trim().replace(/^v/i, '').toLowerCase();
}

export default function OtaUpdateModal({
  isOpen,
  onClose,
  target,
  gatewayStatus = {},
  onSubmit,
  onOpenFirmwareTab,
  isSubmitting = false,
}) {
  const { isDeveloper } = useAuth();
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
  const [sourceMode, setSourceMode] = useState('registry'); // 'registry' | 'url' (url เฉพาะ developer)
  const [releases, setReleases] = useState([]);
  const [isLoadingReleases, setIsLoadingReleases] = useState(true);
  const [selectedReleaseId, setSelectedReleaseId] = useState('');
  const [url, setUrl] = useState('');
  const [version, setVersion] = useState('');
  const [md5, setMd5] = useState('');
  const [mode, setMode] = useState('auto');
  const [force, setForce] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const effectiveSourceMode = isDeveloper ? sourceMode : 'registry';

  useEffect(() => {
    if (!isOpen || !target) return;
    let cancelled = false;

    const params = new URLSearchParams();
    params.set('target_type', isGatewayMode ? 'gateway' : 'node');
    if (!isGatewayMode && device?.device_type) {
      params.set('device_type', device.device_type);
    }

    (async () => {
      try {
        const res = await authFetch(`/firmware?${params.toString()}`);
        if (!cancelled && res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) {
            setReleases(data);
            if (data.length > 0) {
              setSelectedReleaseId(String(data[0].id));
            }
          }
        }
      } catch (err) {
        console.error('Load firmware releases error:', err.message);
      } finally {
        if (!cancelled) setIsLoadingReleases(false);
      }
    })();

    return () => { cancelled = true; };
  }, [isOpen, target, isGatewayMode, device?.device_type]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isSubmitting) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  const selectedRelease = useMemo(
    () => releases.find((r) => String(r.id) === String(selectedReleaseId)) || null,
    [releases, selectedReleaseId]
  );

  if (!isOpen || !target) return null;

  const activeGatewayStatus = selectedGateway ? (gatewayStatus[selectedGateway] || 'offline') : 'offline';
  const isGatewayOnline = activeGatewayStatus === 'online';

  const currentNodeVerNorm = !isGatewayMode ? normalizeVersion(device?.firmware_version) : '';
  const targetNodeVerNorm = !isGatewayMode
    ? normalizeVersion(effectiveSourceMode === 'registry' ? selectedRelease?.version : version)
    : '';
  const isSameNodeVersion = Boolean(
    !isGatewayMode && currentNodeVerNorm && targetNodeVerNorm && currentNodeVerNorm === targetNodeVerNorm
  );

  const handleSubmit = (e) => {
    e.preventDefault();
    setErrorMsg('');

    if (!selectedGateway) {
      setErrorMsg(t('modals.ota.errNoGateway'));
      return;
    }
    if (!isGatewayOnline) {
      setErrorMsg(t('modals.ota.errGatewayOffline', { gatewayId: selectedGateway }));
      return;
    }
    if (isSameNodeVersion && !force) {
      setErrorMsg(t('modals.ota.sameVersionWarning', { version: device.firmware_version }));
      return;
    }

    if (effectiveSourceMode === 'registry') {
      if (!selectedRelease) {
        setErrorMsg(t('modals.ota.errNoRelease'));
        return;
      }
      onSubmit({
        source: 'registry',
        firmwareId: selectedRelease.id,
        targetType: isGatewayMode ? 'gateway' : 'node',
        gatewayId: selectedGateway,
        deviceId: device?.node_id || null,
        deviceName: device?.device_name || device?.node_id || null,
        version: selectedRelease.version,
        filename: selectedRelease.filename,
        md5: selectedRelease.md5,
        mode: isGatewayMode ? undefined : mode,
        force: Boolean(force),
      });
      return;
    }

    const trimmedUrl = url.trim();
    const trimmedVersion = version.trim();
    const trimmedMd5 = md5.trim().toLowerCase();

    if (!trimmedUrl.startsWith('http://') && !trimmedUrl.startsWith('https://')) {
      setErrorMsg(t('modals.ota.errInvalidUrl'));
      return;
    }
    if (trimmedMd5 && !MD5_REGEX.test(trimmedMd5)) {
      setErrorMsg(t('modals.ota.errInvalidMd5'));
      return;
    }

    onSubmit({
      source: 'url',
      firmwareId: null,
      targetType: isGatewayMode ? 'gateway' : 'node',
      gatewayId: selectedGateway,
      deviceId: device?.node_id || null,
      deviceName: device?.device_name || device?.node_id || null,
      url: trimmedUrl,
      version: trimmedVersion,
      md5: trimmedMd5,
      mode: isGatewayMode ? undefined : mode,
      force: Boolean(force),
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

  const isSubmitDisabled =
    isSubmitting ||
    !isGatewayOnline ||
    gatewayOptions.length === 0 ||
    (effectiveSourceMode === 'registry' && !selectedRelease) ||
    (isSameNodeVersion && !force);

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

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setShowHelp((prev) => !prev)}
              title={t('modals.ota.helpBtn')}
              aria-label={t('modals.ota.helpBtn')}
              className={`p-1.5 rounded-lg transition-colors ${
                showHelp
                  ? 'bg-blue-100 text-blue-700'
                  : 'text-slate-400 hover:bg-slate-200/70 hover:text-slate-600'
              }`}
            >
              <HelpCircle size={18} />
            </button>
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
        </div>

        {/* Body */}
        <form id="ota-update-form" onSubmit={handleSubmit} className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-5 space-y-4">
          {/* Quick Guide Panel */}
          {showHelp && (
            <div className="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200 text-xs text-slate-700 space-y-1.5">
              <p className="font-bold text-blue-800 flex items-center gap-1.5">
                <HelpCircle size={14} className="shrink-0" />
                {t('modals.ota.guideTitle')}
              </p>
              <ul className="list-disc list-inside space-y-1 text-slate-600 leading-relaxed">
                <li>{t('modals.ota.guidePoint1')}</li>
                {isDeveloper && <li>{t('modals.ota.guidePoint2')}</li>}
                <li>{t('modals.ota.guidePoint3')}</li>
                <li>{t('modals.ota.guidePoint4')}</li>
              </ul>
            </div>
          )}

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

          {/* Firmware Source Switcher (Custom URL เฉพาะ Developer) */}
          {isDeveloper && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                {t('modals.ota.sourceLabel')}
              </label>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 border border-slate-200">
                <button
                  type="button"
                  onClick={() => { setSourceMode('registry'); setForce(false); setErrorMsg(''); }}
                  className={`py-1.5 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                    effectiveSourceMode === 'registry'
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-800'
                  }`}
                >
                  <Package size={14} />
                  <span>{t('modals.ota.sourceRegistry')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setSourceMode('url'); setForce(false); setErrorMsg(''); }}
                  className={`py-1.5 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                    effectiveSourceMode === 'url'
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-800'
                  }`}
                >
                  <Link2 size={14} />
                  <span>{t('modals.ota.sourceCustomUrl')}</span>
                </button>
              </div>
            </div>
          )}

          {/* Source 1: Firmware Registry */}
          {effectiveSourceMode === 'registry' ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-semibold text-slate-700">
                  {t('modals.ota.selectRelease')} <span className="text-red-500">*</span>
                </label>
                {isDeveloper && onOpenFirmwareTab && (
                  <button
                    type="button"
                    onClick={onOpenFirmwareTab}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-700"
                  >
                    <span>{t('modals.ota.goToRegistry')}</span>
                    <ExternalLink size={11} />
                  </button>
                )}
              </div>

              {isLoadingReleases ? (
                <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 text-center text-xs text-slate-400">
                  {t('modals.ota.loadingReleases')}
                </div>
              ) : releases.length === 0 ? (
                <div className="p-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 text-center space-y-2">
                  <p className="text-xs font-semibold text-slate-600">{t('modals.ota.noReleasesTitle')}</p>
                  <p className="text-[11px] text-slate-400">
                    {isDeveloper ? t('modals.ota.noReleasesDesc') : t('modals.ota.noReleasesAdminDesc')}
                  </p>
                  {isDeveloper && onOpenFirmwareTab && (
                    <button
                      type="button"
                      onClick={onOpenFirmwareTab}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white transition-colors"
                    >
                      <Package size={13} />
                      <span>{t('modals.ota.goToRegistry')}</span>
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <select
                    value={selectedReleaseId}
                    onChange={(e) => { setSelectedReleaseId(e.target.value); setForce(false); setErrorMsg(''); }}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:ring-2 focus:ring-indigo-200 focus:border-indigo-500 outline-none font-mono"
                  >
                    {releases.map((rel) => {
                      const isCurrent =
                        !isGatewayMode &&
                        currentNodeVerNorm &&
                        normalizeVersion(rel.version) === currentNodeVerNorm;
                      return (
                        <option key={rel.id} value={String(rel.id)}>
                          v{rel.version} — {rel.filename} ({formatSize(rel.file_size)})
                          {isCurrent ? ` (${t('modals.ota.currentVersionTag')})` : ''}
                        </option>
                      );
                    })}
                  </select>

                  {selectedRelease && (
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2 text-slate-500">
                        <span className="font-mono truncate">{selectedRelease.filename}</span>
                        <span className="font-mono font-semibold text-slate-700 shrink-0">
                          {formatSize(selectedRelease.file_size)}
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-slate-400 truncate">
                        MD5: {selectedRelease.md5}
                      </p>
                      {selectedRelease.release_notes && (
                        <p className="text-slate-600 pt-1 border-t border-slate-200/70">
                          {selectedRelease.release_notes}
                        </p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            /* Source 2: Custom URL (Developer Only) */
            <>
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    {t('modals.ota.targetVersion')}
                  </label>
                  <input
                    type="text"
                    maxLength={32}
                    value={version}
                    onChange={(e) => { setVersion(e.target.value); setForce(false); setErrorMsg(''); }}
                    placeholder={isGatewayMode ? 'e.g. 1.3.2-S3' : 'e.g. 2.1.4'}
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
            </>
          )}

          {/* Same-Version Protection & Force Update (Node OTA) */}
          {isSameNodeVersion && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2.5">
              <div className="flex items-start gap-2 text-xs text-amber-800">
                <AlertTriangle size={15} className="shrink-0 mt-0.5 text-amber-600" />
                <span>{t('modals.ota.sameVersionWarning', { version: device.firmware_version })}</span>
              </div>
              <label className="flex items-start gap-2.5 pt-2 border-t border-amber-200/70 cursor-pointer">
                <input
                  type="checkbox"
                  checked={force}
                  onChange={(e) => { setForce(e.target.checked); setErrorMsg(''); }}
                  className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-amber-900">{t('modals.ota.forceNodeUpdate')}</p>
                  <p className="text-[11px] text-amber-700 mt-0.5">{t('modals.ota.forceNodeUpdateHint')}</p>
                </div>
              </label>
            </div>
          )}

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
            disabled={isSubmitDisabled}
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
