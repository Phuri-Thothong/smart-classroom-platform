import { useState, useEffect, useMemo, useRef } from 'react';
import {
  Package, Upload, Trash2, HelpCircle, CheckCircle2, AlertTriangle,
  Server, Cpu, Copy, Search, X, FileCode2, RefreshCw
} from 'lucide-react';
import ConfirmModal from './ConfirmModal';
import { useToast } from '../contexts/ToastContext';
import { useLanguage } from '../contexts/LanguageContext';
import { authFetch } from '../utils/api';

const BKK_TZ = 'Asia/Bangkok';
const MAX_GATEWAY_BYTES = 3 * 1024 * 1024;
const MAX_NODE_BYTES = 1966080;
const FORBIDDEN_TOKENS = ['.merged.', '_flashed', 'bootloader', 'partitions', 'boot_app0'];
const NODE_DEVICE_TYPES = ['multi_sensor', 'lighting', 'air_control', 'occupancy', 'energy_node'];

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatBkkDate(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString('en-GB', {
    timeZone: BKK_TZ,
    hour12: false,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function FirmwareTab() {
  const { showToast } = useToast();
  const { t } = useLanguage();

  const [releases, setReleases] = useState([]);
  const [storageInfo, setStorageInfo] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [filterTarget, setFilterTarget] = useState('all'); // 'all' | 'gateway' | 'node'
  const [filterDeviceType, setFilterDeviceType] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showGuide, setShowGuide] = useState(false);

  // Upload Modal State
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [targetType, setTargetType] = useState('node');
  const [deviceType, setDeviceType] = useState('multi_sensor');
  const [version, setVersion] = useState('');
  const [releaseNotes, setReleaseNotes] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploadError, setUploadError] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef(null);

  // Confirm Delete State
  const [confirmDelete, setConfirmDelete] = useState({
    isOpen: false,
    release: null,
  });

  const loadData = async () => {
    try {
      const [statusRes, listRes] = await Promise.all([
        authFetch('/firmware/status'),
        authFetch('/firmware'),
      ]);
      if (statusRes.ok) {
        setStorageInfo(await statusRes.json());
      }
      if (listRes.ok) {
        const data = await listRes.json();
        if (Array.isArray(data)) setReleases(data);
      }
    } catch (err) {
      console.error('Firmware fetch error:', err.message);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [statusRes, listRes] = await Promise.all([
          authFetch('/firmware/status'),
          authFetch('/firmware'),
        ]);
        if (cancelled) return;
        if (statusRes.ok) setStorageInfo(await statusRes.json());
        if (listRes.ok) {
          const data = await listRes.json();
          if (!cancelled && Array.isArray(data)) setReleases(data);
        }
      } catch (err) {
        console.error('Firmware init fetch error:', err.message);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!isUploadOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !isUploading) setIsUploadOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isUploadOpen, isUploading]);

  const filteredReleases = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return releases.filter((rel) => {
      if (filterTarget !== 'all' && rel.target_type !== filterTarget) return false;
      if (filterDeviceType !== 'all' && (rel.device_type || '').toLowerCase() !== filterDeviceType) return false;
      if (!q) return true;
      return (
        (rel.version || '').toLowerCase().includes(q) ||
        (rel.filename || '').toLowerCase().includes(q) ||
        (rel.device_type || '').toLowerCase().includes(q) ||
        (rel.release_notes || '').toLowerCase().includes(q)
      );
    });
  }, [releases, filterTarget, filterDeviceType, searchQuery]);

  const getDeviceTypeLabel = (dt) => {
    if (!dt) return '-';
    const key = `firmware.deviceTypes.${dt}`;
    const translated = t(key);
    return translated === key ? dt : translated;
  };

  const resetUploadForm = () => {
    setTargetType('node');
    setDeviceType('multi_sensor');
    setVersion('');
    setReleaseNotes('');
    setSelectedFile(null);
    setUploadError('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const openUploadModal = () => {
    resetUploadForm();
    setIsUploadOpen(true);
  };

  const handleFileChange = (e) => {
    setUploadError('');
    const f = e.target.files?.[0] || null;
    setSelectedFile(f);
  };

  const handleUploadSubmit = async (e) => {
    e.preventDefault();
    setUploadError('');

    const cleanVer = version.trim();
    if (!cleanVer) {
      setUploadError(t('firmware.errNoVersion'));
      return;
    }
    if (!selectedFile) {
      setUploadError(t('firmware.errNoFile'));
      return;
    }

    const lowerName = selectedFile.name.toLowerCase();
    if (!lowerName.endsWith('.bin')) {
      setUploadError(t('firmware.errNotBin'));
      return;
    }
    if (FORBIDDEN_TOKENS.some((tok) => lowerName.includes(tok))) {
      setUploadError(t('firmware.errForbiddenBin'));
      return;
    }

    const maxBytes = targetType === 'gateway' ? MAX_GATEWAY_BYTES : MAX_NODE_BYTES;
    if (selectedFile.size > maxBytes) {
      setUploadError(
        t('firmware.errTooLarge', { maxMb: (maxBytes / (1024 * 1024)).toFixed(1) })
      );
      return;
    }

    const formData = new FormData();
    formData.append('file', selectedFile);
    formData.append('target_type', targetType);
    formData.append('device_type', targetType === 'gateway' ? 'gateway_s3' : deviceType);
    formData.append('version', cleanVer);
    formData.append('release_notes', releaseNotes.trim());

    setIsUploading(true);
    try {
      const res = await authFetch('/firmware/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `HTTP ${res.status}`);
      }
      setIsUploadOpen(false);
      resetUploadForm();
      await loadData();
      showToast(t('toast.firmwareUploaded', { version: data.version || cleanVer }), 'success');
    } catch (err) {
      setUploadError(err.message);
      showToast(t('toast.firmwareUploadError', { error: err.message }), 'error');
    } finally {
      setIsUploading(false);
    }
  };

  const handleConfirmDelete = async () => {
    const rel = confirmDelete.release;
    setConfirmDelete({ isOpen: false, release: null });
    if (!rel) return;

    try {
      const res = await authFetch(`/firmware/${rel.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      await loadData();
      showToast(t('toast.firmwareDeleted', { version: rel.version }), 'success');
    } catch (err) {
      showToast(t('toast.firmwareDeleteError', { error: err.message }), 'error');
    }
  };

  const handleCopyMd5 = async (md5) => {
    try {
      await navigator.clipboard.writeText(md5);
      showToast(t('toast.md5Copied'), 'success');
    } catch {
      // ignore clipboard errors on restricted contexts
    }
  };

  const isStorageReady = storageInfo?.storage_configured !== false;

  return (
    <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6">
      {/* Header Card */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <div className="p-2 rounded-xl bg-indigo-50 text-indigo-600 shrink-0">
                <Package size={20} />
              </div>
              <h3 className="text-lg sm:text-xl font-bold text-slate-800">{t('firmware.title')}</h3>
              {storageInfo && (
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${
                    storageInfo.storage_configured
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-amber-50 text-amber-700 border-amber-200'
                  }`}
                >
                  {storageInfo.storage_configured ? (
                    <CheckCircle2 size={13} className="shrink-0" />
                  ) : (
                    <AlertTriangle size={13} className="shrink-0" />
                  )}
                  {storageInfo.storage_configured
                    ? t('firmware.storageReady', { bucket: storageInfo.bucket })
                    : t('firmware.storageNotConfigured')}
                </span>
              )}
            </div>
            <p className="text-sm text-slate-500 mt-1.5">{t('firmware.subtitle')}</p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap sm:flex-nowrap">
            <button
              type="button"
              onClick={() => setShowGuide((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${
                showGuide
                  ? 'bg-blue-50 text-blue-700 border-blue-200'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <HelpCircle size={16} />
              <span>{t('firmware.helpToggle')}</span>
            </button>
            <button
              type="button"
              onClick={openUploadModal}
              disabled={!isStorageReady}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Upload size={16} />
              <span>{t('firmware.uploadBtn')}</span>
            </button>
          </div>
        </div>

        {/* Collapsible Developer Upload Guide */}
        {showGuide && (
          <div className="mt-4 p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs sm:text-sm text-slate-600 space-y-2">
            <p className="font-bold text-slate-800 flex items-center gap-1.5">
              <HelpCircle size={15} className="text-blue-600 shrink-0" />
              {t('firmware.guideTitle')}
            </p>
            <ol className="list-decimal list-inside space-y-1.5 leading-relaxed">
              <li>{t('firmware.guideStep1')}</li>
              <li>{t('firmware.guideStep2')}</li>
              <li>{t('firmware.guideStep3')}</li>
              <li>{t('firmware.guideStep4')}</li>
            </ol>
          </div>
        )}
      </div>

      {/* Filters + Release List Card */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
          {/* Target Filter Pills */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {[
              { id: 'all', label: t('firmware.filterAll') },
              { id: 'gateway', label: t('firmware.filterGateway') },
              { id: 'node', label: t('firmware.filterNode') },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setFilterTarget(tab.id);
                  if (tab.id === 'gateway') setFilterDeviceType('all');
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  filterTarget === tab.id
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Device Type Filter + Search */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            {filterTarget !== 'gateway' && (
              <select
                value={filterDeviceType}
                onChange={(e) => setFilterDeviceType(e.target.value)}
                className="text-sm border border-slate-200 rounded-lg bg-slate-50 px-3 py-1.5 outline-none focus:ring-2 focus:ring-indigo-200"
              >
                <option value="all">{t('firmware.allDeviceTypes')}</option>
                {NODE_DEVICE_TYPES.map((dt) => (
                  <option key={dt} value={dt}>{getDeviceTypeLabel(dt)}</option>
                ))}
              </select>
            )}

            <div className="relative flex-1 sm:w-56">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('firmware.searchPlaceholder')}
                className="w-full pl-8 pr-3 py-1.5 text-sm border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-200 outline-none"
              />
            </div>

            <button
              type="button"
              onClick={loadData}
              title={t('firmware.refresh')}
              className="p-2 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg border border-slate-200 transition-colors self-end sm:self-auto"
            >
              <RefreshCw size={16} />
            </button>
          </div>
        </div>

        {/* Content */}
        {isLoading ? (
          <div className="py-12 text-center text-sm text-slate-400">{t('firmware.loading')}</div>
        ) : filteredReleases.length === 0 ? (
          <div className="py-12 px-4 text-center">
            <FileCode2 size={36} className="mx-auto text-slate-300 mb-3" />
            <p className="text-sm font-semibold text-slate-600">{t('firmware.emptyTitle')}</p>
            <p className="text-xs text-slate-400 mt-1">{t('firmware.emptyDesc')}</p>
          </div>
        ) : (
          <>
            {/* Mobile Card View (< md) */}
            <div className="md:hidden divide-y divide-slate-100">
              {filteredReleases.map((rel) => {
                const isGw = rel.target_type === 'gateway';
                return (
                  <div key={`m-fw-${rel.id}`} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className={`p-2 rounded-lg shrink-0 ${isGw ? 'bg-indigo-50 text-indigo-600' : 'bg-blue-50 text-blue-600'}`}>
                          {isGw ? <Server size={18} /> : <Cpu size={18} />}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono font-bold text-sm text-slate-800">v{rel.version}</span>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${isGw ? 'bg-indigo-50 text-indigo-700' : 'bg-blue-50 text-blue-700'}`}>
                              {isGw ? t('firmware.targetGateway') : getDeviceTypeLabel(rel.device_type)}
                            </span>
                          </div>
                          <p className="text-xs font-mono text-slate-500 break-all mt-0.5">{rel.filename}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete({ isOpen: true, release: rel })}
                        className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors shrink-0"
                        title={t('firmware.deleteRelease')}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>

                    {rel.release_notes && (
                      <p className="text-xs text-slate-600 bg-slate-50 rounded-lg px-3 py-2 border border-slate-100">
                        {rel.release_notes}
                      </p>
                    )}

                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-medium text-slate-600">{formatFileSize(rel.file_size)}</span>
                        <button
                          type="button"
                          onClick={() => handleCopyMd5(rel.md5)}
                          className="inline-flex items-center gap-1 font-mono text-slate-500 hover:text-indigo-600 bg-slate-100 px-1.5 py-0.5 rounded"
                          title={t('firmware.copyMd5')}
                        >
                          MD5:{rel.md5?.slice(0, 8)}
                          <Copy size={10} />
                        </button>
                      </div>
                      <span>@{rel.uploaded_by} • {formatBkkDate(rel.created_at)}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table View (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr className="text-xs uppercase tracking-wider text-slate-500">
                    <th className="p-4 font-semibold">{t('firmware.colVersion')}</th>
                    <th className="p-4 font-semibold">{t('firmware.colTarget')}</th>
                    <th className="p-4 font-semibold">{t('firmware.colSizeMd5')}</th>
                    <th className="p-4 font-semibold">{t('firmware.colNotes')}</th>
                    <th className="p-4 font-semibold">{t('firmware.colUploaded')}</th>
                    <th className="p-4 font-semibold text-right">{t('firmware.colActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredReleases.map((rel) => {
                    const isGw = rel.target_type === 'gateway';
                    return (
                      <tr key={rel.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="p-4">
                          <div className="flex items-center gap-3">
                            <div className={`p-2 rounded-lg shrink-0 ${isGw ? 'bg-indigo-50 text-indigo-600' : 'bg-blue-50 text-blue-600'}`}>
                              {isGw ? <Server size={17} /> : <Cpu size={17} />}
                            </div>
                            <div className="min-w-0">
                              <p className="font-mono font-bold text-slate-800">v{rel.version}</p>
                              <p className="text-xs font-mono text-slate-400 truncate max-w-[220px]" title={rel.filename}>
                                {rel.filename}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="p-4 whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${isGw ? 'bg-indigo-50 text-indigo-700' : 'bg-blue-50 text-blue-700'}`}>
                              {isGw ? t('firmware.targetGateway') : t('firmware.targetNode')}
                            </span>
                            <span className="text-xs text-slate-500">{getDeviceTypeLabel(rel.device_type)}</span>
                          </div>
                        </td>
                        <td className="p-4 whitespace-nowrap">
                          <p className="text-xs font-mono font-semibold text-slate-700">{formatFileSize(rel.file_size)}</p>
                          <button
                            type="button"
                            onClick={() => handleCopyMd5(rel.md5)}
                            title={`${t('firmware.copyMd5')}: ${rel.md5}`}
                            className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-indigo-600 transition-colors"
                          >
                            <span>{rel.md5?.slice(0, 12)}...</span>
                            <Copy size={11} />
                          </button>
                        </td>
                        <td className="p-4 max-w-xs">
                          <p className="text-xs text-slate-600 line-clamp-2">
                            {rel.release_notes || <span className="italic text-slate-400">{t('firmware.noNotes')}</span>}
                          </p>
                        </td>
                        <td className="p-4 whitespace-nowrap">
                          <p className="text-xs font-medium text-slate-700">@{rel.uploaded_by}</p>
                          <p className="text-[11px] text-slate-400 mt-0.5">{formatBkkDate(rel.created_at)}</p>
                        </td>
                        <td className="p-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setConfirmDelete({ isOpen: true, release: rel })}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                            title={t('firmware.deleteRelease')}
                          >
                            <Trash2 size={16} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Upload Firmware Modal */}
      {isUploadOpen && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-40 p-3 sm:p-4"
          onClick={() => { if (!isUploading) setIsUploadOpen(false); }}
        >
          <div
            className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[92dvh] flex flex-col overflow-hidden border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3 shrink-0 bg-slate-50/70">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="p-2 rounded-xl bg-indigo-100 text-indigo-600 shrink-0">
                  <Upload size={19} />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base sm:text-lg font-bold text-slate-800 truncate">
                    {t('firmware.uploadModalTitle')}
                  </h3>
                  <p className="text-xs text-slate-500 truncate">{t('firmware.uploadModalSubtitle')}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsUploadOpen(false)}
                disabled={isUploading}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <form
              id="firmware-upload-form"
              onSubmit={handleUploadSubmit}
              className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-5 space-y-4"
            >
              {/* Target Type */}
              <div className="grid grid-cols-2 gap-2.5">
                {[
                  { id: 'node', icon: Cpu, label: t('firmware.targetNode') },
                  { id: 'gateway', icon: Server, label: t('firmware.targetGateway') },
                ].map((opt) => {
                  const Icon = opt.icon;
                  const active = targetType === opt.id;
                  return (
                    <button
                      type="button"
                      key={opt.id}
                      onClick={() => { setTargetType(opt.id); setUploadError(''); }}
                      className={`p-3 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2 transition-all ${
                        active
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <Icon size={16} />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Device Type & Version */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    {t('firmware.deviceTypeLabel')}
                  </label>
                  {targetType === 'gateway' ? (
                    <input
                      type="text"
                      value={getDeviceTypeLabel('gateway_s3')}
                      disabled
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-slate-100 text-slate-500"
                    />
                  ) : (
                    <select
                      value={deviceType}
                      onChange={(e) => setDeviceType(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:ring-2 focus:ring-indigo-200 focus:border-indigo-500 outline-none"
                    >
                      {NODE_DEVICE_TYPES.map((dt) => (
                        <option key={dt} value={dt}>{getDeviceTypeLabel(dt)}</option>
                      ))}
                    </select>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    {t('firmware.versionLabel')} <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={32}
                    value={version}
                    onChange={(e) => { setVersion(e.target.value); setUploadError(''); }}
                    placeholder={
                      targetType === 'gateway'
                        ? t('firmware.versionPlaceholderGw')
                        : t('firmware.versionPlaceholderNode')
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-200 focus:border-indigo-500 outline-none font-mono"
                  />
                </div>
              </div>

              {/* File Input */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  {t('firmware.fileLabel')} <span className="text-red-500">*</span>
                </label>
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="border-2 border-dashed border-slate-300 hover:border-indigo-400 rounded-xl p-4 text-center cursor-pointer bg-slate-50/70 hover:bg-indigo-50/30 transition-colors"
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".bin"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  {selectedFile ? (
                    <div className="space-y-1">
                      <FileCode2 size={24} className="mx-auto text-indigo-600" />
                      <p className="text-sm font-mono font-semibold text-slate-800 break-all">{selectedFile.name}</p>
                      <p className="text-xs text-slate-500">
                        {formatFileSize(selectedFile.size)} • {t('firmware.fileChangeHint')}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <Upload size={24} className="mx-auto text-slate-400" />
                      <p className="text-sm font-medium text-slate-600">{t('firmware.fileDropHint')}</p>
                      <p className="text-[11px] text-slate-400">
                        {targetType === 'gateway' ? 'Max 3.0 MB (.ino.bin)' : 'Max 1.9 MB (.ino.bin)'}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Release Notes */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  {t('firmware.notesLabel')}
                </label>
                <textarea
                  rows={3}
                  value={releaseNotes}
                  onChange={(e) => setReleaseNotes(e.target.value)}
                  placeholder={t('firmware.notesPlaceholder')}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-200 focus:border-indigo-500 outline-none resize-none"
                />
              </div>

              {uploadError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
                  <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                  <span>{uploadError}</span>
                </div>
              )}
            </form>

            <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsUploadOpen(false)}
                disabled={isUploading}
                className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors disabled:opacity-50"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                form="firmware-upload-form"
                disabled={isUploading || !selectedFile}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Upload size={16} />
                {isUploading ? t('firmware.uploading') : t('firmware.uploadSubmit')}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={confirmDelete.isOpen}
        title={t('modals.confirm.deleteFirmwareTitle')}
        message={t('modals.confirm.deleteFirmwareMsg', {
          version: confirmDelete.release?.version || '',
          target: confirmDelete.release?.target_type === 'gateway'
            ? t('firmware.targetGateway')
            : getDeviceTypeLabel(confirmDelete.release?.device_type),
        })}
        type="danger"
        confirmText={t('common.yesDelete')}
        onConfirm={handleConfirmDelete}
        onCancel={() => setConfirmDelete({ isOpen: false, release: null })}
      />
    </div>
  );
}
