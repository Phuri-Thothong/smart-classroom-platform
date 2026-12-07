import { useState, useEffect } from 'react';
import { X, ShieldAlert, RefreshCcw } from 'lucide-react';
import { useToast } from '../contexts/ToastContext';
import { useLanguage } from '../contexts/LanguageContext';
import { authFetch } from '../utils/api';

export default function BlocklistModal({ isOpen, onClose }) {
  const [rejectedDevices, setRejectedDevices] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const { showToast } = useToast();
  const { t } = useLanguage();

  useEffect(() => {
    if (!isOpen) return;

    let isMounted = true;

    const fetchData = async () => {
      await Promise.resolve();
      if (!isMounted) return;

      setIsLoading(true);
      try {
        const res = await authFetch('/devices/rejected');
        if (!res.ok) throw new Error("Network response was not ok");

        const data = await res.json();
        if (isMounted) {
          setRejectedDevices(Array.isArray(data) ? data : []);
        }
      } catch (error) {
        console.error("Failed to fetch rejected devices:", error);
        if (isMounted) setRejectedDevices([]);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    };

    fetchData();

    return () => {
      isMounted = false;
    };
  }, [isOpen]);

  const handleRestore = async (deviceId) => {
    try {
      const res = await authFetch(`/devices/${deviceId}/restore`, { method: 'POST' });
      if (res.ok) {
        showToast(t('toast.deviceRestored', { id: deviceId }), 'success');

        const refreshRes = await authFetch('/devices/rejected');
        const data = await refreshRes.json();
        setRejectedDevices(Array.isArray(data) ? data : []);
      } else {
        showToast(t('toast.deviceRestoreError'), 'error');
      }
    } catch {
      showToast(t('toast.networkRestoreError'), 'error');
    }
  };

  if (!isOpen) return null;

  const safeDevices = Array.isArray(rejectedDevices) ? rejectedDevices : [];

  return (
    <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-3 sm:p-4 backdrop-blur-sm">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl overflow-hidden animate-in fade-in zoom-in duration-200 flex flex-col max-h-[85dvh] sm:max-h-[80dvh]">

        <div className="flex justify-between items-center gap-2 px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-100 shrink-0">
          <div className="flex items-center gap-2 text-slate-800 min-w-0 flex-wrap">
            <ShieldAlert size={20} className="text-red-500 shrink-0" />
            <h3 className="text-base sm:text-lg font-bold truncate">{t('modals.blocklist.title')}</h3>
            <span className="bg-slate-100 text-slate-600 text-xs px-2 py-0.5 rounded-full font-medium shrink-0">
              {isLoading ? '...' : t('modals.blocklist.devicesCount', { count: safeDevices.length })}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="p-1 -mr-1 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors shrink-0"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-0 overflow-y-auto flex-1 min-h-0 custom-scrollbar bg-slate-50">
          {isLoading ? (
            <div className="p-8 text-center text-slate-400 text-sm animate-pulse">{t('modals.blocklist.loading')}</div>
          ) : safeDevices.length === 0 ? (
            <div className="p-10 sm:p-12 flex flex-col items-center justify-center text-slate-400 text-center">
              <ShieldAlert size={40} className="text-slate-300 mb-3 opacity-50" />
              <p className="text-sm font-medium text-slate-500">{t('modals.blocklist.empty')}</p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-200">
              {safeDevices.map(device => (
                <li key={device.node_id} className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-white transition-colors">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-800 text-sm truncate">{device.device_name || t('modals.blocklist.unknownDevice')}</p>
                    <div className="flex items-center flex-wrap gap-1.5 sm:gap-2 mt-1 text-xs text-slate-500 font-mono">
                      <span className="break-all">{device.node_id}</span>
                      <span className="text-slate-300">•</span>
                      <span className="uppercase text-[10px] bg-slate-200 px-1.5 py-0.5 rounded font-bold text-slate-600">
                        {device.device_type}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRestore(device.node_id)}
                    className="w-full sm:w-auto flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 bg-white border border-slate-200 text-slate-600 hover:text-blue-600 hover:border-blue-300 hover:bg-blue-50 text-xs font-medium rounded-md shadow-sm transition-all shrink-0"
                  >
                    <RefreshCcw size={14} />
                    {t('modals.blocklist.restore')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

      </div>
    </div>
  );
}
