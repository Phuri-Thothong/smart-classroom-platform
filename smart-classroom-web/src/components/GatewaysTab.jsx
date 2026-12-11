import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Server, Wifi, WifiOff, Cpu, MemoryStick, Clock, RotateCw, Upload,
  Edit3, Trash2, RefreshCw, ChevronDown, ChevronUp, AlertTriangle,
  CheckCircle2, Search, X, Radio, HardDrive, Activity
} from 'lucide-react';
import { authFetch } from '../utils/api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useLanguage } from '../contexts/LanguageContext';
import ConfirmModal from './ConfirmModal';
import WifiConfigModal from './WifiConfigModal';

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return '-';
  const num = Number(bytes);
  if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  if (num >= 1024) return `${Math.round(num / 1024)} KB`;
  return `${num} B`;
}

function formatUptime(sec) {
  if (sec === null || sec === undefined || Number.isNaN(Number(sec))) return '-';
  const total = Math.max(0, Math.floor(Number(sec)));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function formatLastSeen(ts, neverLabel) {
  if (!ts) return neverLabel;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString('en-GB', {
    timeZone: 'Asia/Bangkok',
    hour12: false,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getSignalMeta(rssi, t) {
  if (rssi === null || rssi === undefined) return null;
  const val = Number(rssi);
  if (val >= -55) {
    return { label: t('gateways.signalExcellent'), cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
  }
  if (val >= -70) {
    return { label: t('gateways.signalGood'), cls: 'bg-blue-50 text-blue-700 border-blue-200' };
  }
  if (val >= -80) {
    return { label: t('gateways.signalFair'), cls: 'bg-amber-50 text-amber-700 border-amber-200' };
  }
  return { label: t('gateways.signalWeak'), cls: 'bg-red-50 text-red-700 border-red-200' };
}

export default function GatewaysTab({
  roomsList = [],
  otaJobs = [],
  onOpenOta,
  onGatewaysChanged,
}) {
  const { isAdmin, canOperateOta } = useAuth();
  const { showToast } = useToast();
  const { t } = useLanguage();

  const [gateways, setGateways] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [roomFilter, setRoomFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [expandedIds, setExpandedIds] = useState({});

  const [editingGw, setEditingGw] = useState(null);
  const [editForm, setEditForm] = useState({ gateway_name: '', room_id: '' });
  const [editError, setEditError] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const [rebootingId, setRebootingId] = useState(null);
  const [wifiTarget, setWifiTarget] = useState(null);
  const [isSendingWifi, setIsSendingWifi] = useState(false);
  const [confirmState, setConfirmState] = useState({
    isOpen: false,
    type: 'warning',
    title: '',
    message: '',
    confirmText: '',
    onConfirm: null,
  });

  const roomNameMap = useMemo(() => {
    const map = {};
    roomsList.forEach((r) => {
      map[r.room_id] = r.room_name;
    });
    return map;
  }, [roomsList]);

  const loadGateways = useCallback(async (showSpinner = false) => {
    if (showSpinner) setIsRefreshing(true);
    try {
      const res = await authFetch('/gateways');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (Array.isArray(data)) {
        setGateways(data);
      }
    } catch (err) {
      if (showSpinner) showToast(err.message, 'error');
    } finally {
      setIsLoading(false);
      if (showSpinner) setIsRefreshing(false);
    }
  }, [showToast]);

  useEffect(() => {
    let isMounted = true;

    const fetchInitial = async () => {
      try {
        const res = await authFetch('/gateways');
        if (!res.ok) return;
        const data = await res.json();
        if (isMounted && Array.isArray(data)) {
          setGateways(data);
        }
      } catch {
        // ignore polling error
      } finally {
        if (isMounted) setIsLoading(false);
      }
    };

    fetchInitial();
    const interval = setInterval(fetchInitial, 5000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    if (!editingGw) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isSavingEdit) setEditingGw(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [editingGw, isSavingEdit]);

  const stats = useMemo(() => {
    const total = gateways.length;
    const online = gateways.filter((g) => g.status === 'online').length;
    const totalNodes = gateways.reduce((acc, g) => acc + (g.total_nodes || 0), 0);
    const onlineNodes = gateways.reduce((acc, g) => acc + (g.online_nodes || 0), 0);
    const alerts = gateways.filter(
      (g) => g.status !== 'online' || (g.wifi_rssi !== null && g.wifi_rssi !== undefined && g.wifi_rssi < -80)
    ).length;
    return { total, online, totalNodes, onlineNodes, alerts };
  }, [gateways]);

  const roomOptions = useMemo(() => {
    const ids = new Set(roomsList.map((r) => r.room_id));
    gateways.forEach((g) => {
      if (g.room_id) ids.add(g.room_id);
    });
    return Array.from(ids).sort();
  }, [roomsList, gateways]);

  const filteredGateways = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return gateways.filter((gw) => {
      if (roomFilter !== 'ALL') {
        if (roomFilter === 'UNASSIGNED' && gw.room_id) return false;
        if (roomFilter !== 'UNASSIGNED' && gw.room_id !== roomFilter) return false;
      }
      if (statusFilter !== 'ALL' && gw.status !== statusFilter) return false;
      if (q) {
        const hay = [
          gw.gateway_id,
          gw.gateway_name,
          gw.room_id,
          gw.wifi_ssid,
          gw.ip_address,
          gw.firmware_version,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [gateways, searchQuery, roomFilter, statusFilter]);

  const toggleExpand = (gwId) => {
    setExpandedIds((prev) => ({ ...prev, [gwId]: !prev[gwId] }));
  };

  const openEditModal = (gw) => {
    setEditingGw(gw);
    setEditForm({
      gateway_name: gw.gateway_name || '',
      room_id: gw.room_id || '',
    });
    setEditError('');
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editingGw) return;
    setEditError('');
    setIsSavingEdit(true);

    try {
      const payload = {};
      if (editForm.gateway_name.trim()) payload.gateway_name = editForm.gateway_name.trim();
      if (editForm.room_id) payload.room_id = editForm.room_id;

      const res = await authFetch(`/gateways/${encodeURIComponent(editingGw.gateway_id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);

      showToast(t('toast.gatewayUpdated', { gatewayId: editingGw.gateway_id }), 'success');
      setEditingGw(null);
      await loadGateways(false);
      onGatewaysChanged?.();
    } catch (err) {
      setEditError(err.message);
      showToast(t('toast.gatewayUpdateError', { error: err.message }), 'error');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleRequestReboot = (gw) => {
    setConfirmState({
      isOpen: true,
      type: 'warning',
      title: t('modals.confirm.rebootGatewayTitle'),
      message: t('modals.confirm.rebootGatewayMsg', { gatewayId: gw.gateway_id }),
      confirmText: t('modals.confirm.yesReboot'),
      onConfirm: async () => {
        setConfirmState((prev) => ({ ...prev, isOpen: false }));
        setRebootingId(gw.gateway_id);
        try {
          const res = await authFetch(`/gateways/${encodeURIComponent(gw.gateway_id)}/reboot`, {
            method: 'POST',
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
          showToast(t('toast.gatewayRebootSent', { gatewayId: gw.gateway_id }), 'success');
          setTimeout(() => loadGateways(false), 1500);
        } catch (err) {
          showToast(t('toast.gatewayRebootError', { error: err.message }), 'error');
        } finally {
          setRebootingId(null);
        }
      },
    });
  };

  const handleRequestWifiChange = (wifiPayload) => {
    const modeLabel =
      wifiPayload.wifi_type === '1'
        ? t('gateways.wifiTypeEnterprise')
        : t('gateways.wifiTypePersonal');

    setConfirmState({
      isOpen: true,
      type: 'warning',
      title: t('modals.confirm.changeWifiTitle'),
      message: t('modals.confirm.changeWifiMsg', {
        gatewayId: wifiPayload.gateway_id,
        ssid: wifiPayload.wifi_ssid,
        mode: modeLabel,
      }),
      confirmText: t('modals.confirm.yesChangeWifi'),
      onConfirm: async () => {
        setConfirmState((prev) => ({ ...prev, isOpen: false }));
        setIsSendingWifi(true);
        try {
          const res = await authFetch(
            `/gateways/${encodeURIComponent(wifiPayload.gateway_id)}/wifi`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                wifi_type: wifiPayload.wifi_type,
                wifi_ssid: wifiPayload.wifi_ssid,
                wifi_pass: wifiPayload.wifi_pass,
                eap_identity: wifiPayload.eap_identity,
              }),
            }
          );
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            const detail = Array.isArray(data.detail)
              ? data.detail.map((d) => d.msg).join(', ')
              : data.detail;
            throw new Error(detail || `HTTP ${res.status}`);
          }

          showToast(
            t('toast.gatewayWifiSent', {
              gatewayId: wifiPayload.gateway_id,
              ssid: wifiPayload.wifi_ssid,
            }),
            'success'
          );
          setWifiTarget(null);
          setTimeout(() => loadGateways(false), 2000);
        } catch (err) {
          showToast(t('toast.gatewayWifiError', { error: err.message }), 'error');
        } finally {
          setIsSendingWifi(false);
        }
      },
    });
  };

  const handleRequestDelete = (gw) => {
    const virtualCount = gw.virtual_nodes || 0;
    const externalCount = Math.max(0, (gw.total_nodes || 0) - virtualCount);
    setConfirmState({
      isOpen: true,
      type: 'danger',
      title: t('modals.confirm.deleteGatewayTitle'),
      message: t('modals.confirm.deleteGatewayMsg', {
        gatewayId: gw.gateway_id,
        virtualCount,
        externalCount,
      }),
      confirmText: t('common.yesDelete'),
      onConfirm: async () => {
        setConfirmState((prev) => ({ ...prev, isOpen: false }));
        try {
          const res = await authFetch(`/gateways/${encodeURIComponent(gw.gateway_id)}`, {
            method: 'DELETE',
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
          showToast(
            t('toast.gatewayDeleted', {
              gatewayId: gw.gateway_id,
              virtualCount: data.deleted_virtual_nodes ?? virtualCount,
              externalCount: data.unlinked_nodes ?? externalCount,
            }),
            'success'
          );
          await loadGateways(false);
          onGatewaysChanged?.();
        } catch (err) {
          showToast(t('toast.gatewayDeleteError', { error: err.message }), 'error');
        }
      },
    });
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              {t('gateways.kpiOnline')}
            </p>
            <p className="text-2xl font-bold text-slate-800 mt-1">
              {stats.online} <span className="text-sm font-medium text-slate-400">/ {stats.total}</span>
            </p>
            <p className="text-xs text-slate-500 mt-0.5">{t('gateways.kpiOnlineSub')}</p>
          </div>
          <div className="p-3 rounded-xl bg-emerald-50 text-emerald-600 shrink-0">
            <Server size={22} />
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              {t('gateways.kpiConnectedNodes')}
            </p>
            <p className="text-2xl font-bold text-slate-800 mt-1">
              {stats.onlineNodes} <span className="text-sm font-medium text-slate-400">/ {stats.totalNodes}</span>
            </p>
            <p className="text-xs text-slate-500 mt-0.5">{t('gateways.kpiNodesSub')}</p>
          </div>
          <div className="p-3 rounded-xl bg-blue-50 text-blue-600 shrink-0">
            <Cpu size={22} />
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              {t('gateways.kpiAlerts')}
            </p>
            <p className={`text-2xl font-bold mt-1 ${stats.alerts > 0 ? 'text-amber-600' : 'text-emerald-600'}`}>
              {stats.alerts}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              {stats.alerts > 0 ? t('gateways.kpiAlertsSub') : t('gateways.kpiAllHealthy')}
            </p>
          </div>
          <div className={`p-3 rounded-xl shrink-0 ${stats.alerts > 0 ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-600'}`}>
            {stats.alerts > 0 ? <AlertTriangle size={22} /> : <CheckCircle2 size={22} />}
          </div>
        </div>
      </div>

      {/* Header & Filters */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-lg bg-indigo-100 text-indigo-600 shrink-0">
              <Server size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base sm:text-lg font-bold text-slate-800 truncate">{t('gateways.title')}</h3>
              <p className="text-xs text-slate-500">{t('gateways.subtitle')}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => loadGateways(true)}
            disabled={isRefreshing}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors disabled:opacity-50 shrink-0"
          >
            <RefreshCw size={15} className={isRefreshing ? 'animate-spin' : ''} />
            <span>{t('gateways.refresh')}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="relative">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('gateways.searchPlaceholder')}
              className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-lg bg-slate-50/70 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-400 outline-none"
            />
          </div>

          <select
            value={roomFilter}
            onChange={(e) => setRoomFilter(e.target.value)}
            className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-lg bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-400 outline-none"
          >
            <option value="ALL">{t('gateways.allRooms')}</option>
            {roomOptions.map((rId) => (
              <option key={rId} value={rId}>
                {rId}{roomNameMap[rId] ? ` — ${roomNameMap[rId]}` : ''}
              </option>
            ))}
            <option value="UNASSIGNED">{t('gateways.unassignedRoom')}</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-lg bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-400 outline-none"
          >
            <option value="ALL">{t('gateways.allStatuses')}</option>
            <option value="online">{t('common.online')}</option>
            <option value="offline">{t('common.offline')}</option>
          </select>
        </div>
      </div>

      {/* Gateway Cards Grid */}
      {isLoading ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center text-sm text-slate-400">
          {t('gateways.loading')}
        </div>
      ) : gateways.length === 0 ? (
        <div className="bg-white rounded-xl border border-dashed border-slate-300 p-12 text-center space-y-1.5">
          <Server size={32} className="mx-auto text-slate-300" />
          <p className="text-sm font-semibold text-slate-600">{t('gateways.emptyTitle')}</p>
          <p className="text-xs text-slate-400">{t('gateways.emptyDesc')}</p>
        </div>
      ) : filteredGateways.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-sm text-slate-400">
          {t('gateways.noMatch')}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {filteredGateways.map((gw) => {
            const isOnline = gw.status === 'online';
            const hasDiagnostics = Boolean(gw.firmware_version || gw.wifi_ssid || gw.ip_address);
            const signalMeta = getSignalMeta(gw.wifi_rssi, t);
            const isExpanded = Boolean(expandedIds[gw.gateway_id]);

            const activeOtaJob = otaJobs.find(
              (j) =>
                j.status === 'in_progress' &&
                (j.gateway_id === gw.gateway_id || (j.target_type === 'gateway' && j.target_id === gw.gateway_id))
            );
            const isOtaRunning = Boolean(activeOtaJob);
            const isRebooting = rebootingId === gw.gateway_id;

            const wifiTypeLabel =
              gw.wifi_type === '1'
                ? t('gateways.wifiTypeEnterprise')
                : gw.wifi_type === '0'
                  ? t('gateways.wifiTypePersonal')
                  : '-';

            return (
              <div
                key={gw.gateway_id}
                className={`bg-white rounded-xl shadow-sm border transition-all overflow-hidden flex flex-col ${
                  isOnline ? 'border-slate-200' : 'border-slate-200/80 bg-slate-50/30'
                }`}
              >
                {/* Card Header */}
                <div className="p-4 sm:p-5 border-b border-slate-100 flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className={`p-2.5 rounded-xl shrink-0 ${isOnline ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-400'}`}>
                      {isOnline ? <Wifi size={20} /> : <WifiOff size={20} />}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="font-bold text-slate-800 text-sm sm:text-base truncate">
                          {gw.gateway_name || gw.gateway_id}
                        </h4>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                            isOnline
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-red-50 text-red-600 border-red-200'
                          }`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full mr-1.5 ${isOnline ? 'bg-emerald-500 animate-pulse' : 'bg-red-500'}`}></span>
                          {isOnline ? t('common.online') : t('common.offline')}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap mt-1 text-xs text-slate-500">
                        <span className="font-mono text-slate-500">{gw.gateway_id}</span>
                        <span className="text-slate-300">•</span>
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-medium text-[11px]">
                          {gw.room_id ? `${gw.room_id}${roomNameMap[gw.room_id] ? ` (${roomNameMap[gw.room_id]})` : ''}` : t('gateways.unassignedRoom')}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Action Buttons (RBAC) */}
                  {canOperateOta && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onOpenOta?.({ type: 'gateway', gatewayId: gw.gateway_id })}
                        disabled={!isOnline || isOtaRunning}
                        title={
                          isOtaRunning
                            ? t('dashboard.otaInProgress')
                            : !isOnline
                              ? t('common.offline')
                              : t('gateways.btnOta')
                        }
                        className={`p-1.5 rounded-lg transition-colors ${
                          !isOnline || isOtaRunning
                            ? 'text-slate-300 bg-slate-50 cursor-not-allowed'
                            : 'text-indigo-600 bg-indigo-50/70 hover:bg-indigo-100'
                        }`}
                      >
                        {isOtaRunning ? <RefreshCw size={16} className="animate-spin" /> : <Upload size={16} />}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleRequestReboot(gw)}
                        disabled={!isOnline || isOtaRunning || isRebooting}
                        title={
                          isOtaRunning
                            ? t('gateways.otaRunningBlock')
                            : isRebooting
                              ? t('gateways.rebootingWait')
                              : t('gateways.btnReboot')
                        }
                        className={`p-1.5 rounded-lg transition-colors ${
                          !isOnline || isOtaRunning || isRebooting
                            ? 'text-slate-300 bg-slate-50 cursor-not-allowed'
                            : 'text-amber-600 bg-amber-50/70 hover:bg-amber-100'
                        }`}
                      >
                        <RotateCw size={16} className={isRebooting ? 'animate-spin' : ''} />
                      </button>

                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            onClick={() => setWifiTarget(gw)}
                            disabled={!isOnline || isOtaRunning || isRebooting}
                            title={
                              isOtaRunning
                                ? t('dashboard.otaInProgress')
                                : !isOnline
                                  ? t('common.offline')
                                  : t('gateways.btnWifi')
                            }
                            className={`p-1.5 rounded-lg transition-colors ${
                              !isOnline || isOtaRunning || isRebooting
                                ? 'text-slate-300 bg-slate-50 cursor-not-allowed'
                                : 'text-cyan-600 bg-cyan-50/70 hover:bg-cyan-100'
                            }`}
                          >
                            <Wifi size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(gw)}
                            title={t('gateways.btnEdit')}
                            className="p-1.5 rounded-lg text-slate-500 bg-slate-50 hover:text-blue-600 hover:bg-blue-50 transition-colors"
                          >
                            <Edit3 size={16} />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleRequestDelete(gw)}
                            disabled={isOnline}
                            title={isOnline ? t('gateways.cannotDeleteOnline') : t('gateways.btnDelete')}
                            className={`p-1.5 rounded-lg transition-colors ${
                              isOnline
                                ? 'text-slate-300 bg-slate-50 cursor-not-allowed'
                                : 'text-slate-500 bg-slate-50 hover:text-red-600 hover:bg-red-50'
                            }`}
                          >
                            <Trash2 size={16} />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Inline OTA Progress Banner (if running on this Gateway) */}
                {activeOtaJob && (
                  <div className="px-4 sm:px-5 py-2.5 bg-indigo-50/80 border-b border-indigo-100 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-indigo-700 flex items-center gap-1.5 truncate">
                        <RefreshCw size={13} className="animate-spin shrink-0" />
                        <span className="truncate">
                          {activeOtaJob.target_type === 'gateway'
                            ? t('gateways.otaJobLabelGateway', { version: activeOtaJob.version || 'latest' })
                            : t('gateways.otaJobLabelNode', {
                                target: activeOtaJob.target_name || activeOtaJob.target_id,
                              })}
                        </span>
                      </span>
                      <span className="font-mono font-bold text-indigo-700 shrink-0 ml-2">
                        {activeOtaJob.progress ?? 0}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-indigo-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-indigo-600 rounded-full transition-all duration-300"
                        style={{ width: `${Math.min(100, Math.max(4, activeOtaJob.progress ?? 0))}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Hardware & Network Diagnostics */}
                <div className="p-4 sm:p-5 flex-1 space-y-3.5">
                  {!hasDiagnostics ? (
                    <div className="p-3.5 rounded-xl bg-slate-50 border border-dashed border-slate-200 text-xs text-slate-500 flex items-start gap-2">
                      <AlertTriangle size={15} className="text-slate-400 shrink-0 mt-0.5" />
                      <span>{t('gateways.legacyInfoHint')}</span>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2.5 text-xs">
                      {/* Firmware & Partition */}
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 space-y-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                          <HardDrive size={11} />
                          {t('gateways.firmware')}
                        </p>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono font-bold text-slate-800">
                            {gw.firmware_version ? `v${gw.firmware_version}` : '-'}
                          </span>
                          {gw.partition_slot && (
                            <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded bg-indigo-50 text-indigo-700 border border-indigo-100">
                              {gw.partition_slot}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Wi-Fi SSID & Type */}
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 space-y-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                          <Wifi size={11} />
                          {t('gateways.network')}
                        </p>
                        <p className="font-semibold text-slate-800 truncate" title={gw.wifi_ssid || ''}>
                          {gw.wifi_ssid || '-'}
                        </p>
                        <p className="text-[10px] text-slate-400 truncate">{wifiTypeLabel}</p>
                      </div>

                      {/* Signal & Channel */}
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 space-y-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                          <Radio size={11} />
                          {t('gateways.signal')} / {t('gateways.channel')}
                        </p>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono font-semibold text-slate-800">
                            {gw.wifi_rssi !== null && gw.wifi_rssi !== undefined ? `${gw.wifi_rssi} dBm` : '-'}
                          </span>
                          {signalMeta && (
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${signalMeta.cls}`}>
                              {signalMeta.label}
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-slate-400 font-mono">
                          Ch {gw.wifi_channel ?? '-'} • {t('gateways.cachedMacs')}: {gw.cached_node_count ?? 0}
                        </p>
                      </div>

                      {/* Memory (Heap / PSRAM) */}
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 space-y-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                          <MemoryStick size={11} />
                          {t('gateways.memory')}
                        </p>
                        <p className="font-mono text-slate-700">
                          {t('gateways.psram')}: <span className="font-semibold text-slate-800">{formatBytes(gw.free_psram)}</span>
                        </p>
                        <p className="font-mono text-[10px] text-slate-500">
                          {t('gateways.heap')}: {formatBytes(gw.free_heap)}
                        </p>
                      </div>

                      {/* IP & MAC */}
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 space-y-0.5">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          {t('gateways.ipAddress')} / {t('gateways.macAddress')}
                        </p>
                        <p className="font-mono text-slate-800 font-medium truncate">{gw.ip_address || '-'}</p>
                        <p className="font-mono text-[10px] text-slate-400 truncate">{gw.mac_address || '-'}</p>
                      </div>

                      {/* Uptime & Reset Reason */}
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 space-y-0.5">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                          <Activity size={11} />
                          {t('gateways.uptime')} / {t('gateways.resetReason')}
                        </p>
                        <p className="font-mono font-semibold text-slate-800">{formatUptime(gw.uptime_sec)}</p>
                        <p className="font-mono text-[10px] text-slate-500 truncate">{gw.reset_reason || '-'}</p>
                      </div>
                    </div>
                  )}

                  {/* Footer Meta: Last Seen */}
                  <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                    <span className="inline-flex items-center gap-1">
                      <Clock size={12} />
                      {t('gateways.lastSeen')}: {formatLastSeen(gw.last_seen, t('gateways.never'))}
                    </span>
                    {gw.virtual_nodes > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-medium">
                        {t('gateways.virtualCount', { count: gw.virtual_nodes })}
                      </span>
                    )}
                  </div>
                </div>

                {/* Connected Nodes Accordion */}
                <div className="border-t border-slate-100 bg-slate-50/50">
                  <button
                    type="button"
                    onClick={() => toggleExpand(gw.gateway_id)}
                    className="w-full px-4 sm:px-5 py-3 flex items-center justify-between text-xs font-semibold text-slate-600 hover:bg-slate-100/70 transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <Cpu size={14} className="text-slate-400" />
                      <span>
                        {t('gateways.connectedNodes')} ({gw.online_nodes}/{gw.total_nodes})
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-indigo-600">
                      <span>{isExpanded ? t('gateways.hideNodes') : t('gateways.showNodes')}</span>
                      {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </span>
                  </button>

                  {isExpanded && (
                    <div className="px-4 sm:px-5 pb-4 pt-1 space-y-2">
                      {!gw.nodes || gw.nodes.length === 0 ? (
                        <p className="text-xs text-slate-400 text-center py-3 bg-white rounded-lg border border-slate-100">
                          {t('gateways.noNodesAttached')}
                        </p>
                      ) : (
                        gw.nodes.map((node) => (
                          <div
                            key={node.node_id}
                            className="p-2.5 rounded-lg bg-white border border-slate-200/80 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    node.is_online ? 'bg-emerald-500' : 'bg-slate-300'
                                  }`}
                                />
                                <span className="font-semibold text-slate-800 truncate">
                                  {node.device_name || node.node_id}
                                </span>
                                {node.is_virtual && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-indigo-50 text-indigo-600 border border-indigo-100">
                                    {t('gateways.virtualBadge')}
                                  </span>
                                )}
                                {node.status === 'pending' && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-50 text-amber-700 border border-amber-200">
                                    {t('gateways.pendingBadge')}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] font-mono text-slate-400 truncate mt-0.5">
                                {node.node_id} {node.device_type ? `• ${node.device_type}` : ''}
                              </p>
                            </div>

                            <div className="text-right shrink-0">
                              {node.firmware_version && (
                                <span className="inline-block px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded bg-slate-100 text-slate-600">
                                  v{node.firmware_version}
                                </span>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Edit Gateway Modal (Admin Only) */}
      {editingGw && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-3 sm:p-4"
          onClick={() => { if (!isSavingEdit) setEditingGw(null); }}
        >
          <div
            className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[92dvh] flex flex-col overflow-hidden border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3 shrink-0 bg-slate-50/70">
              <div className="min-w-0">
                <h3 className="text-base sm:text-lg font-bold text-slate-800 truncate">
                  {t('gateways.editModalTitle', { gatewayId: editingGw.gateway_id })}
                </h3>
                <p className="text-xs text-slate-500 truncate">{t('gateways.editModalSubtitle')}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingGw(null)}
                disabled={isSavingEdit}
                aria-label={t('common.close')}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <form id="edit-gateway-form" onSubmit={handleSaveEdit} className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-5 space-y-4">
              {editError && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 text-red-600 text-xs sm:text-sm border border-red-100">
                  <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                  <span>{editError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  {t('gateways.gatewayNameLabel')}
                </label>
                <input
                  type="text"
                  maxLength={100}
                  value={editForm.gateway_name}
                  onChange={(e) => setEditForm({ ...editForm, gateway_name: e.target.value })}
                  placeholder={t('gateways.gatewayNamePlaceholder')}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  {t('gateways.roomLabel')}
                </label>
                <select
                  value={editForm.room_id}
                  onChange={(e) => setEditForm({ ...editForm, room_id: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none"
                >
                  <option value="">{t('gateways.selectRoom')}</option>
                  {roomsList.map((r) => (
                    <option key={r.room_id} value={r.room_id}>
                      {r.room_id} — {r.room_name}
                    </option>
                  ))}
                </select>
              </div>
            </form>

            <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setEditingGw(null)}
                disabled={isSavingEdit}
                className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors disabled:opacity-50"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                form="edit-gateway-form"
                disabled={isSavingEdit}
                className="w-full sm:w-auto px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm transition-colors disabled:opacity-50"
              >
                {isSavingEdit ? t('common.saving') : t('gateways.saveChanges')}
              </button>
            </div>
          </div>
        </div>
      )}

      {isAdmin && (
        <WifiConfigModal
          key={wifiTarget ? `wifi-${wifiTarget.gateway_id}` : 'wifi-closed'}
          isOpen={Boolean(wifiTarget)}
          onClose={() => setWifiTarget(null)}
          gateway={wifiTarget}
          onSubmit={handleRequestWifiChange}
          isSubmitting={isSendingWifi}
        />
      )}
      
      <ConfirmModal
        isOpen={confirmState.isOpen}
        type={confirmState.type}
        title={confirmState.title}
        message={confirmState.message}
        confirmText={confirmState.confirmText}
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((prev) => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
}
