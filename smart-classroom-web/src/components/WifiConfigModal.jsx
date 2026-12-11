import { useState, useEffect } from 'react';
import { X, Wifi, ShieldCheck, AlertTriangle, Eye, EyeOff } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';

export default function WifiConfigModal({
  isOpen,
  onClose,
  gateway,
  onSubmit,
  isSubmitting = false,
}) {
  const { lang, t } = useLanguage();

  const [wifiType, setWifiType] = useState(gateway?.wifi_type === '1' ? '1' : '0');
  const [wifiSsid, setWifiSsid] = useState(gateway?.wifi_ssid || '');
  const [eapIdentity, setEapIdentity] = useState('');
  const [wifiPass, setWifiPass] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isSubmitting) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen || !gateway) return null;

  const isEnterprise = wifiType === '1';
  const showLabel = lang === 'th' ? 'แสดงรหัสผ่าน' : 'Show password';
  const hideLabel = lang === 'th' ? 'ซ่อนรหัสผ่าน' : 'Hide password';

  const fwVer = (gateway.firmware_version || '').replace(/^v/i, '');
  const isLegacyFw = !fwVer || fwVer.startsWith('1.0') || fwVer.startsWith('1.1') || fwVer.startsWith('1.2') || fwVer.startsWith('1.3') || fwVer === '1.4.0-S3';

  const handleSelectType = (nextType) => {
    setWifiType(nextType);
    setErrorMsg('');
    if (nextType === '1' && !wifiSsid.trim()) {
      setWifiSsid('PSU WiFi (802.1x)');
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    setErrorMsg('');

    const cleanSsid = wifiSsid.trim();
    const cleanId = eapIdentity.trim();

    if (!cleanSsid) {
      setErrorMsg(t('modals.wifi.errEmptySsid'));
      return;
    }
    if (isEnterprise && !cleanId) {
      setErrorMsg(t('modals.wifi.errEmptyIdentity'));
      return;
    }
    if (isEnterprise && !wifiPass) {
      setErrorMsg(t('modals.wifi.errEmptyPassword'));
      return;
    }

    onSubmit({
      gateway_id: gateway.gateway_id,
      wifi_type: wifiType,
      wifi_ssid: cleanSsid,
      wifi_pass: wifiPass,
      eap_identity: isEnterprise ? cleanId : '',
    });
  };

  return (
    <div
      className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-40 p-3 sm:p-4"
      onClick={() => { if (!isSubmitting) onClose(); }}
    >
      <div
        className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[92dvh] flex flex-col overflow-hidden border border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3 shrink-0 bg-slate-50/70">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-cyan-100 text-cyan-700 shrink-0">
              <Wifi size={18} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base sm:text-lg font-bold text-slate-800 truncate">
                {t('modals.wifi.title')}
              </h3>
              <p className="text-xs text-slate-500 font-mono truncate">
                {gateway.gateway_id}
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
        <form id="wifi-config-form" onSubmit={handleSubmit} className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-5 space-y-4">
          {/* Current Wi-Fi Summary */}
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                {t('modals.wifi.currentNetwork')}
              </p>
              <p className="font-semibold text-slate-800 truncate mt-0.5">
                {gateway.wifi_ssid || '-'}
              </p>
            </div>
            <span className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-medium text-slate-600 shrink-0">
              {gateway.wifi_type === '1'
                ? t('gateways.wifiTypeEnterprise')
                : gateway.wifi_type === '0'
                  ? t('gateways.wifiTypePersonal')
                  : '-'}
            </span>
          </div>

          {isLegacyFw && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5 text-amber-600" />
              <span>{t('modals.wifi.legacyFwWarning')}</span>
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Network Type Switcher */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              {t('modals.wifi.typeLabel')}
            </label>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 border border-slate-200">
              <button
                type="button"
                onClick={() => handleSelectType('0')}
                className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition-all ${
                  !isEnterprise
                    ? 'bg-white text-cyan-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-800'
                }`}
              >
                {t('modals.wifi.typePersonal')}
              </button>
              <button
                type="button"
                onClick={() => handleSelectType('1')}
                className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition-all ${
                  isEnterprise
                    ? 'bg-white text-cyan-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-800'
                }`}
              >
                {t('modals.wifi.typeEnterprise')}
              </button>
            </div>
          </div>

          {/* SSID */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              {t('modals.wifi.ssidLabel')} <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              maxLength={64}
              value={wifiSsid}
              onChange={(e) => { setWifiSsid(e.target.value); setErrorMsg(''); }}
              placeholder={isEnterprise ? 'PSU WiFi (802.1x)' : t('modals.wifi.ssidPlaceholder')}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-cyan-100 focus:border-cyan-500 outline-none"
            />
          </div>

          {/* EAP Identity (Enterprise Only) */}
          {isEnterprise && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                {t('modals.wifi.identityLabel')} <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                required
                maxLength={128}
                autoComplete="off"
                value={eapIdentity}
                onChange={(e) => { setEapIdentity(e.target.value); setErrorMsg(''); }}
                placeholder={t('modals.wifi.identityPlaceholder')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-cyan-100 focus:border-cyan-500 outline-none"
              />
            </div>
          )}

          {/* Wi-Fi Password */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              {t('modals.wifi.passwordLabel')}{' '}
              {isEnterprise && <span className="text-red-500">*</span>}
            </label>
            <div className="relative">
              <input
                type={showPass ? 'text' : 'password'}
                required={isEnterprise}
                maxLength={128}
                autoComplete="new-password"
                value={wifiPass}
                onChange={(e) => { setWifiPass(e.target.value); setErrorMsg(''); }}
                placeholder={isEnterprise ? '••••••••' : t('modals.wifi.passwordPlaceholder')}
                className="no-ms-reveal w-full px-3 py-2 pr-10 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-cyan-100 focus:border-cyan-500 outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPass((prev) => !prev)}
                aria-label={showPass ? hideLabel : showLabel}
                title={showPass ? hideLabel : showLabel}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600 transition-colors"
              >
                {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {/* Fail-safe Rollback Notice */}
          <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 text-xs text-emerald-900 flex items-start gap-2.5">
            <ShieldCheck size={17} className="shrink-0 mt-0.5 text-emerald-600" />
            <div className="space-y-0.5 leading-relaxed">
              <p className="font-bold text-emerald-800">{t('modals.wifi.failsafeTitle')}</p>
              <p className="text-[11px] text-emerald-700">{t('modals.wifi.failsafeDesc')}</p>
            </div>
          </div>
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
            form="wifi-config-form"
            disabled={isSubmitting}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-cyan-600 hover:bg-cyan-700 rounded-lg shadow-sm transition-colors disabled:opacity-50"
          >
            <Wifi size={15} />
            {isSubmitting ? t('modals.wifi.sending') : t('modals.wifi.submit')}
          </button>
        </div>
      </div>
    </div>
  );
}
