import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ServerCrash, Server, Lightbulb, Wind, CheckCircle, Activity, Filter, Plus, UserCheck, Trash2, AlertTriangle, Settings, Edit3, Thermometer, Power, Terminal, ChevronDown, X, RotateCcw, ShieldAlert, Download, Clock, Cpu, Users, Sun, Upload, RefreshCw } from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import ConfirmModal from './ConfirmModal';
import BlocklistModal from './BlocklistModal';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import { authFetch } from '../utils/api';

const BKK_TZ = 'Asia/Bangkok';

const METRIC_COLORS = {
  power: '#3b82f6',
  presence: '#10b981',
  temperature: '#ef4444',
  humidity: '#0ea5e9',
  light_lux: '#eab308',
};

const DEVICE_TYPE_TABS = ['All', 'Lighting', 'Air Control', 'Sensors', 'Energy'];

function parseBangkokDate(ts) {
  if (!ts) return null;
  if (ts instanceof Date) return ts;
  const str = String(ts).trim();
  const hasTz = /(Z|[+-]\d{2}:?\d{2})$/i.test(str);
  const normalized = hasTz ? str : `${str.replace(' ', 'T')}+07:00`;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatBkkDateTime(date, options = {}) {
  if (!date) return '-';
  return date.toLocaleString('en-GB', { timeZone: BKK_TZ, hour12: false, ...options });
}

function formatRelativeTime(ts, t) {
  const date = parseBangkokDate(ts);
  if (!date) return t('dashboard.noData');
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 10) return t('dashboard.justNow');
  if (diffSec < 60) return t('dashboard.sAgo', { n: diffSec });
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t('dashboard.mAgo', { n: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t('dashboard.hAgo', { n: diffHr });
  const diffDay = Math.floor(diffHr / 24);
  return t('dashboard.dAgo', { n: diffDay });
}

function parsePresenceValue(sensorData) {
  if (!sensorData || typeof sensorData !== 'object') return null;
  const raw = sensorData.presence ?? sensorData.occupancy ?? sensorData.motion ?? sensorData.status;
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  if (typeof raw === 'number') return raw > 0 ? 1 : 0;
  const normalized = String(raw).trim().toUpperCase();
  return ['1', 'ON', 'TRUE', 'OCCUPIED', 'DETECTED', 'MOTION', 'PRESENT', 'ACTIVE'].includes(normalized) ? 1 : 0;
}

function parseCapabilities(rawCaps) {
  try {
    let caps = typeof rawCaps === 'string' ? JSON.parse(rawCaps) : (rawCaps || {});
    if (typeof caps === 'string') caps = JSON.parse(caps);
    return caps && typeof caps === 'object' ? caps : {};
  } catch {
    return {};
  }
}

export default function DashboardTab({
  devices, roomsList, gatewayStatus, otaJobs = [], onDismissOtaJob,
  onToggleDevice, onDeleteDevice, onOpenAddRoom, onOpenManageRooms, onOpenDeviceSetup, onOpenOta
}) {
  const [telemetryData, setTelemetryData] = useState([]);
  const [systemLogs, setSystemLogs] = useState([]);
  const [optimisticStates, setOptimisticStates] = useState({});
  const optimisticTimersRef = useRef({});
  const [manualSync, setManualSync] = useState({ baseDevices: null, data: null });
  const [logFilter, setLogFilter] = useState('ALL');
  const [selectedGraphNode, setSelectedGraphNode] = useState('');
  const [selectedRoom, setSelectedRoom] = useState('All');
  const [selectedType, setSelectedType] = useState('All');
  const [timeRange, setTimeRange] = useState('20');
  const [selectedMetric, setSelectedMetric] = useState('power');
  const [isBlocklistOpen, setIsBlocklistOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  const [modalState, setModalState] = useState({
    isOpen: false,
    title: '',
    message: '',
    type: 'danger',
    confirmText: '',
    onConfirm: () => {}
  });

  const { showToast } = useToast();
  const { isAdmin, canOperateOta } = useAuth();
  const { t } = useLanguage();

  const liveDevices = useMemo(() => {
    const source = manualSync.baseDevices === devices && manualSync.data ? manualSync.data : devices;
    return source.map(d =>
      optimisticStates[d.node_id] !== undefined
        ? { ...d, device_state: optimisticStates[d.node_id].state }
        : d
    );
  }, [devices, manualSync, optimisticStates]);

  useEffect(() => {
    const timers = optimisticTimersRef.current;
    return () => {
      Object.values(timers).forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    const matchedIds = Object.keys(optimisticStates).filter(nodeId => {
      const entry = optimisticStates[nodeId];
      if (!entry || entry.baseDevices === devices) return false;
      const dev = devices.find(d => d.node_id === nodeId);
      return Boolean(dev && dev.device_state === entry.state);
    });
    if (matchedIds.length === 0) return;

    const timer = setTimeout(() => {
      matchedIds.forEach(id => {
        if (optimisticTimersRef.current[id]) {
          clearTimeout(optimisticTimersRef.current[id]);
          delete optimisticTimersRef.current[id];
        }
      });
      setOptimisticStates(prev => {
        let changed = false;
        const next = { ...prev };
        matchedIds.forEach(id => {
          const entry = next[id];
          const dev = devices.find(d => d.node_id === id);
          if (entry && entry.baseDevices !== devices && dev && dev.device_state === entry.state) {
            delete next[id];
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    }, 0);

    return () => clearTimeout(timer);
  }, [devices, optimisticStates]);

  const refreshDevicesNow = useCallback(() => {
    const snapshotBase = devices;
    authFetch('/devices')
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data)) {
          setManualSync({ baseDevices: snapshotBase, data });
        }
      })
      .catch(() => {});
  }, [devices]);

  const uniqueRooms = useMemo(() => ['All', ...new Set(roomsList.map(r => r.room_id))], [roomsList]);

  const filteredDevices = useMemo(() => {
    const result = liveDevices.filter(d => {
      const matchRoom = selectedRoom === 'All' || d.room_id === selectedRoom;
      let matchType = true;
      if (selectedType !== 'All') {
        const deviceType = (d.device_type || '').toLowerCase();
        if (selectedType === 'Sensors') {
          matchType = deviceType.includes('sensor') || deviceType.includes('occupancy');
        } else if (selectedType === 'Energy') {
          matchType = deviceType.includes('energy');
        } else {
          const targetType = selectedType.toLowerCase().replace(' ', '_');
          matchType = deviceType.includes(targetType);
        }
      }
      return matchRoom && matchType;
    });
    return result.sort((a, b) => {
      const roomA = a.room_id || 'Z_Unassigned';
      const roomB = b.room_id || 'Z_Unassigned';
      if (roomA === roomB) {
        return (a.node_id || '').localeCompare(b.node_id || '');
      }
      return roomA.localeCompare(roomB);
    });
  }, [liveDevices, selectedRoom, selectedType]);

  const activeControllers = useMemo(() => {
    return filteredDevices.filter(d => d.status !== 'pending' && (d.device_type === 'lighting' || d.device_type === 'air_control'));
  }, [filteredDevices]);

  const controllersByRoom = useMemo(() => {
    const grouped = {};
    activeControllers.forEach(device => {
      const room = device.room_id || 'Unassigned';
      if (!grouped[room]) grouped[room] = [];
      grouped[room].push(device);
    });
    return grouped;
  }, [activeControllers]);

  const [expandedRooms, setExpandedRooms] = useState(() => {
    const firstRoom = Object.keys(controllersByRoom || {})[0];
    return firstRoom ? [firstRoom] : [];
  });

  const toggleRoomCollapse = (room) => {
    setExpandedRooms(prev =>
      prev.includes(room) ? prev.filter(r => r !== room) : [...prev, room]
    );
  };

  const availableMetrics = useMemo(() => {
    const metrics = new Set();
    filteredDevices.forEach(d => {
      if (d.status === 'pending' || d.status === 'rejected') return;
      if (d.device_type === 'energy_node') {
        metrics.add('power');
      } else if (d.device_type === 'occupancy') {
        metrics.add('presence');
      } else if (d.device_type === 'multi_sensor') {
        const caps = parseCapabilities(d.capabilities);
        const gpio = caps.gpio_config || {};
        const hasDht = gpio.has_dht !== undefined ? gpio.has_dht === 1 : true;
        const hasLight = gpio.has_light !== undefined ? gpio.has_light === 1 : true;
        metrics.add('presence');
        if (hasDht) {
          metrics.add('temperature');
          metrics.add('humidity');
        }
        if (hasLight) {
          metrics.add('light_lux');
        }
      }
    });
    return Array.from(metrics);
  }, [filteredDevices]);

  const activeMetric = useMemo(() => {
    if (availableMetrics.length === 0) return '';
    return availableMetrics.includes(selectedMetric) ? selectedMetric : availableMetrics[0];
  }, [availableMetrics, selectedMetric]);

  const graphNodes = useMemo(() => {
    return filteredDevices.filter(d => {
      if (d.status === 'pending') return false;
      if (activeMetric === 'power') return d.device_type === 'energy_node';
      if (activeMetric === 'presence') {
        return d.device_type === 'occupancy' || d.device_type === 'multi_sensor';
      }
      if (['temperature', 'humidity', 'light_lux'].includes(activeMetric)) {
        if (d.device_type !== 'multi_sensor') return false;
        const caps = parseCapabilities(d.capabilities);
        const gpio = caps.gpio_config || {};
        const hasDht = gpio.has_dht !== undefined ? gpio.has_dht === 1 : true;
        const hasLight = gpio.has_light !== undefined ? gpio.has_light === 1 : true;
        if ((activeMetric === 'temperature' || activeMetric === 'humidity') && hasDht) return true;
        if (activeMetric === 'light_lux' && hasLight) return true;
      }
      return false;
    });
  }, [filteredDevices, activeMetric]);

  const activeGraphNode = useMemo(() => {
    if (graphNodes.length === 0) return '';
    const isValid = graphNodes.some(n => n.node_id === selectedGraphNode);
    return isValid ? selectedGraphNode : graphNodes[0].node_id;
  }, [graphNodes, selectedGraphNode]);

  const offlineNodes = useMemo(() => filteredDevices.filter(d => d.status === 'offline').map(d => d.node_id), [filteredDevices]);
  const offlineCount = offlineNodes.length;

  const offlineGateways = useMemo(() => Object.entries(gatewayStatus).filter(([, status]) => status === 'offline').map(([id]) => id), [gatewayStatus]);
  const offlineGatewaysCount = offlineGateways.length;

  const kpiStats = useMemo(() => {
    const scoped = liveDevices.filter(d => selectedRoom === 'All' || d.room_id === selectedRoom);
    const approved = scoped.filter(d => d.status !== 'pending');
    const pendingCount = scoped.length - approved.length;
    const onlineCount = approved.filter(d => d.status === 'active').length;

    const totalRoomsCount = selectedRoom === 'All'
      ? Math.max(roomsList.length, new Set(scoped.map(d => d.room_id).filter(Boolean)).size)
      : 1;

    const occupiedRoomSet = new Set();
    let onlineRadarCount = 0;
    const temps = [];
    const humidities = [];
    const luxValues = [];

    const toFiniteNum = (v) => {
      if (v === undefined || v === null || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    approved.forEach(d => {
      if (d.status !== 'active') return;
      const tel = d.latest_telemetry;
      if (!tel || typeof tel !== 'object') return;

      if (d.device_type === 'occupancy' || d.device_type === 'multi_sensor') {
        onlineRadarCount += 1;
        if (parsePresenceValue(tel) === 1 && d.room_id) {
          occupiedRoomSet.add(d.room_id);
        }
      }

      if (d.device_type === 'multi_sensor') {
        const caps = parseCapabilities(d.capabilities);
        const gpio = caps.gpio_config || {};
        const hasDht = gpio.has_dht !== undefined ? gpio.has_dht === 1 : true;
        const hasLight = gpio.has_light !== undefined ? gpio.has_light === 1 : true;

        if (hasDht) {
          const tVal = toFiniteNum(tel.temperature);
          const hVal = toFiniteNum(tel.humidity);
          if (tVal !== null) temps.push(tVal);
          if (hVal !== null) humidities.push(hVal);
        }
        if (hasLight) {
          const lx = toFiniteNum(tel.light_lux ?? tel.lux);
          if (lx !== null) luxValues.push(lx);
        }
      }
    });

    const avg = (arr) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

    return {
      onlineCount,
      approvedCount: approved.length,
      pendingCount,
      occupiedRooms: Array.from(occupiedRoomSet),
      totalRoomsCount,
      onlineRadarCount,
      avgTemp: avg(temps),
      avgHumidity: avg(humidities),
      tempSensorCount: temps.length,
      avgLux: avg(luxValues),
      lightSensorCount: luxValues.length,
    };
  }, [liveDevices, selectedRoom, roomsList]);

  const fetchTelemetryAndLogs = useCallback(() => {
    if (activeGraphNode) {
      const isRangeMode = ['1h', '24h', '7d'].includes(timeRange);
      const queryParam = isRangeMode ? `range=${timeRange}` : `limit=${timeRange}`;

      authFetch(`/devices/${activeGraphNode}/telemetry?${queryParam}`)
        .then(res => res.json())
        .then(data => {
          if (!Array.isArray(data)) return;
          const formattedData = data.map(item => {
            const sensorData = typeof item.data === 'string' ? JSON.parse(item.data) : (item.data || {});
            const date = parseBangkokDate(item.timestamp);
            let value = null;

            if (activeMetric === 'power' && sensorData.power_usage_watts !== undefined) {
              value = sensorData.power_usage_watts;
            } else if (activeMetric === 'presence') {
              value = parsePresenceValue(sensorData);
            } else if (activeMetric === 'temperature' && sensorData.temperature !== undefined) {
              value = sensorData.temperature;
            } else if (activeMetric === 'humidity' && sensorData.humidity !== undefined) {
              value = sensorData.humidity;
            } else if (activeMetric === 'light_lux') {
              const luxVal = sensorData.light_lux ?? sensorData.lux;
              if (luxVal !== undefined) value = luxVal;
            }

            let axisTime = '-';
            if (date) {
              if (timeRange === '7d') {
                axisTime = formatBkkDateTime(date, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
              } else if (timeRange === '24h') {
                axisTime = formatBkkDateTime(date, { hour: '2-digit', minute: '2-digit' });
              } else {
                axisTime = formatBkkDateTime(date, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
              }
            }

            return {
              time: axisTime,
              fullTime: date
                ? formatBkkDateTime(date, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
                : item.timestamp,
              value,
            };
          }).reverse();
          setTelemetryData(formattedData);
        })
        .catch(() => {});
    }

    authFetch('/logs?limit=100')
      .then(res => res.json())
      .then(data => {
        if (!Array.isArray(data)) return;
        const todayBkk = formatBkkDateTime(new Date(), { day: '2-digit', month: 'short', year: 'numeric' });
        const formattedLogs = data.map(log => {
          const logDate = parseBangkokDate(log.timestamp);
          if (!logDate) {
            return { id: log.id, time: log.timestamp || '-', source: log.source, type: log.log_type, msg: log.message };
          }
          const logDayBkk = formatBkkDateTime(logDate, { day: '2-digit', month: 'short', year: 'numeric' });
          const dateStr = logDayBkk === todayBkk
            ? 'Today'
            : formatBkkDateTime(logDate, { day: '2-digit', month: 'short' });
          const timeStr = formatBkkDateTime(logDate, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
          return {
            id: log.id,
            time: `${dateStr}, ${timeStr}`,
            source: log.source,
            type: log.log_type,
            msg: log.message,
          };
        });
        setSystemLogs(formattedLogs);
      })
      .catch(() => {});
  }, [activeGraphNode, timeRange, activeMetric]);

  const displayedTelemetryData = activeGraphNode ? telemetryData : [];

  const handleExportCsv = async () => {
    if (!activeGraphNode || isExporting) return;
    setIsExporting(true);
    try {
      const isRangeMode = ['1h', '24h', '7d'].includes(timeRange);
      const queryParam = isRangeMode ? `range=${timeRange}` : `limit=${timeRange}`;
      const res = await authFetch(`/devices/${activeGraphNode}/telemetry/export?${queryParam}`);
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `telemetry_${activeGraphNode}_${isRangeMode ? timeRange : `latest_${timeRange}`}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      showToast(t('toast.csvExported', { node: activeGraphNode }), 'success');
    } catch {
      showToast(t('toast.csvExportError'), 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const filteredLogs = useMemo(() => {
    if (logFilter === 'ALL') return systemLogs;
    return systemLogs.filter(log => log.source === logFilter);
  }, [systemLogs, logFilter]);

  useEffect(() => {
    fetchTelemetryAndLogs();
    const interval = setInterval(fetchTelemetryAndLogs, 5000);
    return () => clearInterval(interval);
  }, [fetchTelemetryAndLogs]);

  const getDeviceIcon = (type) => {
    if (!type) return <Activity size={18} />;
    if (type.includes('light')) return <Lightbulb size={18} />;
    if (type.includes('air')) return <Wind size={18} />;
    if (type.includes('occupancy')) return <UserCheck size={18} />;
    if (type.includes('multi') || type.includes('sensor')) return <Thermometer size={18} />;
    return <Activity size={18} />;
  };

  const getLogColor = (type, source) => {
    if (type === 'WARN' || type === 'ERROR') return 'text-amber-400';
    if (source === 'SCHEDULE') return 'text-purple-400';
    if (source === 'RULE') return 'text-emerald-400';
    if (source === 'MANUAL') return 'text-blue-400';
    if (source === 'SYSTEM') return 'text-slate-300 font-bold';
    return 'text-slate-400';
  };

  const handleToggle = (nodeId, currentIsOn) => {
    const nextState = currentIsOn ? 'OFF' : 'ON';
    setOptimisticStates(prev => ({
      ...prev,
      [nodeId]: { state: nextState, baseDevices: devices },
    }));

    if (optimisticTimersRef.current[nodeId]) {
      clearTimeout(optimisticTimersRef.current[nodeId]);
    }

    onToggleDevice(nodeId, currentIsOn);

    // คงสถานะชั่วคราวสูงสุด 10 วินาที (ครอบคลุมรอบ Poll 5s + MQTT/Supabase)
    // หากรอบ Poll ยืนยันสถานะใหม่ก่อนครบเวลา useEffect จะล้างให้อัตโนมัติทันที
    optimisticTimersRef.current[nodeId] = setTimeout(() => {
      delete optimisticTimersRef.current[nodeId];
      setOptimisticStates(prev => {
        if (!(nodeId in prev)) return prev;
        const next = { ...prev };
        delete next[nodeId];
        return next;
      });
    }, 10000);
  };

  const handleReject = (deviceId) => {
    setModalState({
      isOpen: true,
      title: t('modals.confirm.rejectDeviceTitle'),
      message: t('modals.confirm.rejectDeviceMsg', { deviceId }),
      type: 'danger',
      confirmText: t('modals.confirm.yesReject'),
      onConfirm: () => {
        authFetch(`/devices/${deviceId}/reject`, { method: 'POST' })
          .then(res => {
            if (!res.ok) throw new Error('Reject failed');
            refreshDevicesNow();
            fetchTelemetryAndLogs();
            showToast(t('toast.deviceRejected', { id: deviceId }), 'success');
          })
          .catch(() => showToast(t('toast.deviceRejectError'), 'error'));
        setModalState(prev => ({ ...prev, isOpen: false }));
      }
    });
  };

  const handleFactoryReset = (deviceId) => {
    setModalState({
      isOpen: true,
      title: t('modals.confirm.factoryResetTitle'),
      message: t('modals.confirm.factoryResetMsg', { deviceId }),
      type: 'warning',
      confirmText: t('modals.confirm.yesReset'),
      onConfirm: () => {
        authFetch(`/devices/${deviceId}/factory-reset`, { method: 'POST' })
          .then(res => {
            if (!res.ok) throw new Error('Reset failed');
            refreshDevicesNow();
            fetchTelemetryAndLogs();
            showToast(t('toast.factoryResetSent', { id: deviceId }), 'success');
          })
          .catch(() => showToast(t('toast.factoryResetError'), 'error'));
        setModalState(prev => ({ ...prev, isOpen: false }));
      }
    });
  };

  const activeNodeOtaMap = useMemo(() => {
    const map = {};
    otaJobs.forEach(job => {
      if (job.target_type === 'node' && job.status === 'in_progress') {
        map[job.target_id] = job;
      }
    });
    return map;
  }, [otaJobs]);

  const getOtaStageLabel = (job) => {
    if (job.status === 'error' && job.message) return job.message;
    const key = `dashboard.otaStages.${job.stage}`;
    const translated = t(key);
    return translated === key ? (job.message || job.stage) : translated;
  };

  const metricKey = activeMetric || 'power';
  const activeMetricColor = METRIC_COLORS[metricKey] || METRIC_COLORS.power;
  const activeMetricLabel = t(`dashboard.metricLabels.${metricKey}`);
  const isPresenceChart = activeMetric === 'presence';

  return (
    <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6">

      {/* ---------------- ACTIVE OTA PROGRESS BANNER ---------------- */}
      {otaJobs.length > 0 && (
        <div className="space-y-2.5">
          {otaJobs.map((job) => {
            const isGw = job.target_type === 'gateway';
            const isRunning = job.status === 'in_progress';
            const isSuccess = job.status === 'success';
            const isError = job.status === 'error';

            const borderClass = isSuccess
              ? 'border-emerald-300 bg-emerald-50/60'
              : isError
                ? 'border-red-300 bg-red-50/60'
                : 'border-indigo-200 bg-white';

            const barColor = isSuccess
              ? 'bg-emerald-500'
              : isError
                ? 'bg-red-500'
                : isGw
                  ? 'bg-indigo-600'
                  : 'bg-blue-600';

            return (
              <div
                key={job.job_key}
                className={`rounded-xl shadow-sm border p-3.5 sm:p-4 transition-all ${borderClass}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`p-2 rounded-lg shrink-0 mt-0.5 ${
                        isSuccess
                          ? 'bg-emerald-100 text-emerald-700'
                          : isError
                            ? 'bg-red-100 text-red-700'
                            : isGw
                              ? 'bg-indigo-100 text-indigo-600'
                              : 'bg-blue-100 text-blue-600'
                      }`}
                    >
                      {isRunning ? (
                        <RefreshCw size={17} className="animate-spin" />
                      ) : isGw ? (
                        <Server size={17} />
                      ) : (
                        <Cpu size={17} />
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs sm:text-sm font-bold text-slate-800 truncate">
                          {isGw ? t('dashboard.otaBannerGateway') : t('dashboard.otaBannerNode')}: {job.target_name || job.target_id}
                        </span>
                        {job.version && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[11px] font-semibold">
                            v{job.version}
                          </span>
                        )}
                        {!isGw && job.mode && (
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-mono text-[10px] font-bold uppercase">
                            {job.mode}
                          </span>
                        )}
                      </div>
                      <p className={`text-xs mt-0.5 ${isError ? 'text-red-700 font-medium' : 'text-slate-500'}`}>
                        {getOtaStageLabel(job)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`text-sm sm:text-base font-mono font-bold ${
                        isSuccess ? 'text-emerald-700' : isError ? 'text-red-700' : 'text-slate-800'
                      }`}
                    >
                      {job.progress}%
                    </span>
                    {(!isRunning || canOperateOta) && onDismissOtaJob && (
                      <button
                        type="button"
                        onClick={() => onDismissOtaJob(job)}
                        aria-label={t('common.close')}
                        className="p-1 rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 transition-colors"
                      >
                        <X size={15} />
                      </button>
                    )}
                  </div>
                </div>

                {/* Progress Bar Track */}
                <div className="mt-2.5 w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ease-out ${barColor}`}
                    style={{ width: `${Math.max(2, Math.min(100, job.progress || 0))}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ---------------- 0. KPI SUMMARY CARDS ---------------- */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
        {/* Card 1: Online Devices */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 uppercase tracking-wider truncate">{t('kpi.onlineDevices')}</p>
            <div className="flex items-baseline gap-1.5 mt-1">
              <span className="text-2xl font-bold text-slate-800">{kpiStats.onlineCount}</span>
              <span className="text-sm font-medium text-slate-400">/ {kpiStats.approvedCount}</span>
            </div>
            <p className="text-xs text-slate-400 mt-1 truncate">
              {kpiStats.pendingCount > 0
                ? t('kpi.pendingSetup', { count: kpiStats.pendingCount })
                : selectedRoom === 'All'
                  ? t('kpi.acrossAllRooms')
                  : t('kpi.inRoom', { room: selectedRoom })}
            </p>
          </div>
          <div className="p-2.5 sm:p-3 rounded-xl bg-blue-50 text-blue-600 shrink-0">
            <Cpu size={22} />
          </div>
        </div>

        {/* Card 2: Occupied Rooms */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 uppercase tracking-wider truncate">{t('kpi.occupiedRooms')}</p>
            <div className="flex items-baseline gap-1.5 mt-1">
              <span className="text-2xl font-bold text-slate-800">{kpiStats.occupiedRooms.length}</span>
              <span className="text-sm font-medium text-slate-400">/ {kpiStats.totalRoomsCount}</span>
            </div>
            <p className="text-xs text-slate-400 mt-1 truncate">
              {kpiStats.occupiedRooms.length > 0
                ? t('kpi.activeRooms', { rooms: kpiStats.occupiedRooms.join(', ') })
                : kpiStats.onlineRadarCount > 0 ? t('kpi.allVacant') : t('kpi.noOnlineRadar')}
            </p>
          </div>
          <div className={`p-2.5 sm:p-3 rounded-xl shrink-0 ${kpiStats.occupiedRooms.length > 0 ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'}`}>
            <Users size={22} />
          </div>
        </div>

        {/* Card 3: Average Temperature */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 uppercase tracking-wider truncate">{t('kpi.avgTemp')}</p>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-bold text-slate-800">
                {kpiStats.avgTemp !== null ? kpiStats.avgTemp.toFixed(1) : '--'}
              </span>
              <span className="text-sm font-medium text-slate-400">°C</span>
            </div>
            <p className="text-xs text-slate-400 mt-1 truncate">
              {kpiStats.avgHumidity !== null
                ? t('kpi.humiditySummary', {
                    hum: kpiStats.avgHumidity.toFixed(0),
                    count: kpiStats.tempSensorCount,
                    s: kpiStats.tempSensorCount > 1 ? 's' : ''
                  })
                : t('kpi.noOnlineDht')}
            </p>
          </div>
          <div className="p-2.5 sm:p-3 rounded-xl bg-rose-50 text-rose-500 shrink-0">
            <Thermometer size={22} />
          </div>
        </div>

        {/* Card 4: Average Illuminance */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 uppercase tracking-wider truncate">{t('kpi.avgLux')}</p>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-bold text-slate-800">
                {kpiStats.avgLux !== null ? Math.round(kpiStats.avgLux) : '--'}
              </span>
              <span className="text-sm font-medium text-slate-400">lx</span>
            </div>
            <p className="text-xs text-slate-400 mt-1 truncate">
              {kpiStats.lightSensorCount > 0
                ? t('kpi.fromSensors', {
                    count: kpiStats.lightSensorCount,
                    s: kpiStats.lightSensorCount > 1 ? 's' : ''
                  })
                : t('kpi.noOnlineLight')}
            </p>
          </div>
          <div className="p-2.5 sm:p-3 rounded-xl bg-amber-50 text-amber-500 shrink-0">
            <Sun size={22} />
          </div>
        </div>
      </div>

      {/* ---------------- 1. QUICK CONTROLS ---------------- */}
      {Object.keys(controllersByRoom).length > 0 && (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-6">
          <div className="flex items-center gap-2 mb-4 sm:mb-5">
            <div className="bg-blue-100 p-1.5 rounded-lg text-blue-600">
              <Power size={18} />
            </div>
            <h3 className="text-base sm:text-lg font-semibold text-slate-800">{t('dashboard.quickControls')}</h3>
          </div>

          <div className="space-y-3 sm:space-y-4">
            {Object.entries(controllersByRoom).map(([room, devicesInRoom]) => {
              const isExpanded = expandedRooms.includes(room);
              return (
                <div key={room} className="bg-slate-50/50 rounded-xl border border-slate-100 overflow-hidden">
                  <div
                    onClick={() => toggleRoomCollapse(room)}
                    className="p-3.5 sm:p-4 flex items-center justify-between cursor-pointer hover:bg-slate-100/50 transition-colors"
                  >
                    <h4 className="text-sm font-bold text-slate-700 flex items-center gap-2 min-w-0">
                      <div className={`w-2 h-2 rounded-full shrink-0 ${isExpanded ? 'bg-blue-500' : 'bg-slate-400'}`}></div>
                      <span className="truncate">{t('common.room')}: {room === 'Unassigned' ? t('dashboard.unassigned') : room}</span>
                      <span className="text-xs font-normal text-slate-500 shrink-0">({t('dashboard.devicesCount', { count: devicesInRoom.length })})</span>
                    </h4>
                    <ChevronDown size={18} className={`text-slate-400 shrink-0 transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`} />
                  </div>

                  <div className={`transition-all duration-300 ease-in-out ${isExpanded ? 'max-h-[2000px] opacity-100 p-3 sm:p-4 pt-0' : 'max-h-0 opacity-0 overflow-hidden'}`}>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
                      {devicesInRoom.map(device => {
                        const isOn = device.device_state === 'ON';
                        const isOffline = device.status === 'offline';

                        return (
                          <div key={`ctrl-${device.node_id}`} className={`border rounded-xl p-3.5 sm:p-4 flex flex-col justify-between transition-colors bg-white ${isOn && !isOffline ? 'border-blue-300 shadow-sm ring-1 ring-blue-100' : 'border-slate-200'} ${isOffline ? 'opacity-60 grayscale' : ''}`}>
                            <div className="flex justify-between items-start mb-3">
                              <div className={`p-2 rounded-lg ${isOn && !isOffline ? 'bg-blue-600 text-white shadow-sm' : 'bg-slate-100 text-slate-500'}`}>
                                {getDeviceIcon(device.device_type)}
                              </div>
                              <button
                                type="button"
                                onClick={() => handleToggle(device.node_id, isOn)}
                                disabled={isOffline || !isAdmin}
                                title={!isAdmin ? t('dashboard.adminRequiredControl') : undefined}
                                className={`w-11 h-6 rounded-full relative flex items-center transition-colors duration-300 focus:outline-none ${isOn && !isOffline ? 'bg-blue-600' : 'bg-slate-300'} ${isOffline || !isAdmin ? 'cursor-not-allowed opacity-70' : ''}`}
                              >
                                <div className={`w-4 h-4 bg-white rounded-full shadow-md transform transition-transform duration-300 ${isOn && !isOffline ? 'translate-x-6' : 'translate-x-1'}`}></div>
                              </button>
                            </div>
                            <div>
                              <p className="font-semibold text-slate-800 text-sm truncate">{device.device_name || device.node_id}</p>
                              <div className="flex justify-between items-center mt-1 gap-2">
                                <span className="text-xs text-slate-400 font-mono truncate">{device.node_id.substring(0, 8)}</span>
                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${isOn && !isOffline ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-600'}`}>
                                  {isOffline ? t('common.offline').toUpperCase() : isOn ? t('dashboard.on') : t('dashboard.off')}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ---------------- 2. MIDDLE LAYOUT ---------------- */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6 lg:h-120">

        {/* LEFT: Device Management */}
        <div className="lg:col-span-2 bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden flex flex-col max-h-135 lg:max-h-none lg:h-120">
          <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="text-base sm:text-lg font-semibold text-slate-800">{t('dashboard.deviceMgmt')}</h3>
              <span className="px-2.5 py-0.5 bg-slate-100 text-slate-600 text-xs font-medium rounded-full">{t('dashboard.totalCount', { count: filteredDevices.length })}</span>
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <Filter size={16} className="text-slate-400 shrink-0" />
              <select
                value={selectedRoom} onChange={(e) => setSelectedRoom(e.target.value)}
                className="flex-1 sm:flex-none min-w-0 text-sm border border-slate-200 rounded-md shadow-sm bg-slate-50 focus:ring focus:ring-blue-200 px-2.5 sm:px-3 py-1.5 outline-none sm:max-w-xs"
              >
                {uniqueRooms.map(room => (
                  <option key={room} value={room}>{room === 'All' ? t('common.allRooms') : `${t('common.room')} ${room}`}</option>
                ))}
              </select>
              {isAdmin && (
                <div className="flex items-center gap-1 border-l pl-2 border-slate-200 shrink-0">
                  <button type="button" onClick={() => setIsBlocklistOpen(true)} className="p-1.5 text-red-500 hover:bg-red-50 rounded-md transition-colors" title={t('dashboard.viewBlocklist')}>
                    <ShieldAlert size={18} />
                  </button>
                  <button type="button" onClick={onOpenAddRoom} className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-md transition-colors" title={t('dashboard.addRoom')}><Plus size={18} /></button>
                  <button type="button" onClick={onOpenManageRooms} className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-md transition-colors" title={t('dashboard.manageRooms')}><Edit3 size={18} /></button>
                </div>
              )}
            </div>
          </div>

          <div className="px-4 sm:px-5 pt-3 pb-0 border-b border-slate-100 flex flex-wrap gap-x-4 sm:gap-x-5 gap-y-1 overflow-x-hidden shrink-0">
            {DEVICE_TYPE_TABS.map(type => (
              <button
                type="button"
                key={type} onClick={() => setSelectedType(type)}
                className={`pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${selectedType === type ? 'border-blue-500 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
              >
                {t(`dashboard.tabs.${type}`)}
              </button>
            ))}
          </div>

          <div className="overflow-y-auto overflow-x-hidden flex-1 custom-scrollbar">
            {/* Mobile Card List (< md) */}
            <div className="md:hidden divide-y divide-slate-100">
              {filteredDevices.length === 0 ? (
                <div className="text-center py-8 text-sm text-slate-400">{t('dashboard.noDevicesMatch')}</div>
              ) : (
                filteredDevices.map(device => {
                  const isPending = device.status === 'pending';
                  const isOffline = device.status === 'offline';
                  const isVirtualNode = Boolean(device.gateway_id && device.node_id?.startsWith(`${device.gateway_id}-`));
                  const isGwOnline = gatewayStatus[device.gateway_id] === 'online';
                  const nodeOtaJob = activeNodeOtaMap[device.node_id];
                  const isNodeOtaRunning = Boolean(nodeOtaJob);

                  const iconBgColor = isPending ? 'bg-amber-100 text-amber-600' : isOffline ? 'bg-slate-100 text-slate-400' : 'bg-blue-100 text-blue-600';
                  const badgeColor = isOffline ? 'bg-slate-50 text-slate-500 border-slate-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200';
                  const dotColor = isOffline ? 'bg-slate-400' : 'bg-emerald-500';
                  const lastSeenDate = parseBangkokDate(device.last_seen);
                  const lastSeenTooltip = lastSeenDate
                    ? t('dashboard.lastSeen', { time: formatBkkDateTime(lastSeenDate, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) })
                    : t('dashboard.noTelemetry');

                  return (
                    <div key={`m-${device.node_id}`} className={`p-3.5 space-y-2.5 ${isOffline ? 'opacity-75' : ''}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <div className={`p-2 rounded-lg shrink-0 mt-0.5 ${iconBgColor}`}>{getDeviceIcon(device.device_type)}</div>
                          <div className="min-w-0 flex-1">
                            <p className={`text-sm font-semibold truncate ${isOffline ? 'text-slate-500' : 'text-slate-800'}`}>
                              {device.device_name || device.node_id}
                            </p>
                            <div className="flex items-center gap-1.5 text-xs text-slate-400 mt-0.5 flex-wrap">
                              <span className="font-mono break-all">{device.node_id}</span>
                              <span>•</span>
                              {device.room_id ? (
                                <span className="font-medium text-slate-500">{device.room_id}</span>
                              ) : (
                                <span className="italic text-amber-600">{t('dashboard.unassigned')}</span>
                              )}
                              {device.firmware_version && (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600 font-mono text-[10px] font-medium leading-none">
                                  v{device.firmware_version}
                                </span>
                              )}
                            </div>

                            {nodeOtaJob && (
                              <div className="mt-2 space-y-1 max-w-xs">
                                <div className="flex items-center justify-between text-[10px] font-medium text-blue-700">
                                  <span className="truncate">{getOtaStageLabel(nodeOtaJob)}</span>
                                  <span className="font-mono font-bold ml-2 shrink-0">{nodeOtaJob.progress}%</span>
                                </div>
                                <div className="w-full h-1.5 bg-blue-100 rounded-full overflow-hidden">
                                  <div
                                    className="h-full bg-blue-600 rounded-full transition-all duration-500 ease-out"
                                    style={{ width: `${Math.max(4, nodeOtaJob.progress)}%` }}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="shrink-0 flex flex-col items-end gap-1">
                          {isPending ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-50 text-amber-700 border border-amber-200 animate-pulse">
                              <span className="w-1.5 h-1.5 rounded-full mr-1 bg-amber-500"></span>{t('dashboard.pendingShort')}
                            </span>
                          ) : (
                            <>
                              <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium border ${badgeColor}`}>
                                <span className={`w-1.5 h-1.5 rounded-full mr-1 ${dotColor}`}></span>{isOffline ? t('common.offline') : t('common.online')}
                              </span>
                              <span className="inline-flex items-center gap-1 text-[10px] text-slate-400" title={lastSeenTooltip}>
                                <Clock size={10} />
                                {formatRelativeTime(device.last_seen, t)}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="px-2 py-0.5 bg-slate-100 text-slate-600 text-[10px] font-bold rounded uppercase tracking-wider">
                          {device.device_type}
                        </span>

                        {canOperateOta && (
                          isPending ? (
                            <div className="flex items-center gap-1.5">
                              {!isVirtualNode && (
                                <button
                                  type="button"
                                  onClick={() => onOpenOta?.({ type: 'node', device })}
                                  disabled={!isGwOnline || isNodeOtaRunning}
                                  className={`p-1.5 rounded-md transition-colors ${!isGwOnline || isNodeOtaRunning ? 'text-slate-300 bg-slate-50 cursor-not-allowed' : 'text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border border-indigo-100'}`}
                                  title={isNodeOtaRunning ? t('dashboard.otaInProgress') : isGwOnline ? t('dashboard.nodeOta') : t('dashboard.otaGatewayOffline')}
                                >
                                  {isNodeOtaRunning ? <RefreshCw size={14} className="animate-spin" /> : <Upload size={14} />}
                                </button>
                              )}
                              {isAdmin && (
                                <>
                                  <button type="button" onClick={() => handleReject(device.node_id)} className="flex items-center px-2.5 py-1.5 bg-red-50 hover:bg-red-100 text-red-600 text-xs font-medium rounded shadow-sm transition-colors border border-red-100">
                                    <X size={14} className="mr-1" /> {t('dashboard.reject')}
                                  </button>
                                  <button type="button" onClick={() => onOpenDeviceSetup(device)} className="flex items-center px-2.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded shadow-sm transition-colors">
                                    <CheckCircle size={14} className="mr-1" /> {t('dashboard.approve')}
                                  </button>
                                </>
                              )}
                            </div>
                          ) : (
                            <div className="flex items-center gap-1">
                              {!isVirtualNode && (
                                <button
                                  type="button"
                                  onClick={() => onOpenOta?.({ type: 'node', device })}
                                  disabled={!isGwOnline || isOffline || isNodeOtaRunning}
                                  className={`p-1.5 rounded-md transition-colors ${!isGwOnline || isOffline || isNodeOtaRunning ? 'text-slate-300 bg-slate-50 cursor-not-allowed' : 'text-indigo-600 bg-indigo-50/70 hover:bg-indigo-100'}`}
                                  title={isNodeOtaRunning ? t('dashboard.otaInProgress') : !isGwOnline ? t('dashboard.otaGatewayOffline') : isOffline ? t('dashboard.otaDeviceOffline') : t('dashboard.nodeOta')}
                                >
                                  {isNodeOtaRunning ? <RefreshCw size={16} className="animate-spin" /> : <Upload size={16} />}
                                </button>
                              )}
                              {isAdmin && (
                                <>
                                  <button type="button" onClick={() => onOpenDeviceSetup(device)} className="p-1.5 text-slate-500 bg-slate-50 hover:bg-blue-50 hover:text-blue-600 rounded-md transition-colors" title={t('dashboard.settings')}><Settings size={16} /></button>
                                  <button type="button" onClick={() => handleFactoryReset(device.node_id)} disabled={isOffline} className={`p-1.5 rounded-md transition-colors ${isOffline ? 'text-slate-300 bg-slate-50 cursor-not-allowed' : 'text-slate-500 bg-slate-50 hover:bg-orange-50 hover:text-orange-600'}`} title={t('dashboard.factoryReset')}>
                                    <RotateCcw size={16} />
                                  </button>
                                  <button type="button" onClick={() => onDeleteDevice(device.node_id)} className="p-1.5 text-slate-500 bg-slate-50 hover:bg-red-50 hover:text-red-600 rounded-md transition-colors" title={t('dashboard.softDelete')}><Trash2 size={16} /></button>
                                </>
                              )}
                            </div>
                          )
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Desktop Table (>= md) */}
            <div className="hidden md:block overflow-x-hidden">
              <table className="w-full table-fixed text-left border-collapse relative">
                <colgroup>
                  {canOperateOta ? (
                    <>
                      <col className="w-[37%]" />
                      <col className="w-[16%]" />
                      <col className="w-[19%]" />
                      <col className="w-[28%]" />
                    </>
                  ) : (
                    <>
                      <col className="w-[55%]" />
                      <col className="w-[22%]" />
                      <col className="w-[23%]" />
                    </>
                  )}
                </colgroup>
                <thead className="sticky top-0 bg-slate-50/95 backdrop-blur z-10 shadow-sm">
                  <tr className="text-slate-500 text-xs uppercase tracking-wider">
                    <th className="px-3.5 py-3 font-medium truncate">{t('dashboard.deviceInfo')}</th>
                    <th className="px-2 py-3 font-medium truncate">{t('dashboard.type')}</th>
                    <th className="px-2 py-3 font-medium truncate">{t('common.status')}</th>
                    {canOperateOta && <th className="px-3.5 py-3 font-medium text-right truncate">{t('common.manage')}</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredDevices.length === 0 ? (
                    <tr><td colSpan={canOperateOta ? 4 : 3} className="text-center py-8 text-slate-400">{t('dashboard.noDevicesMatch')}</td></tr>
                  ) : (
                    filteredDevices.map(device => {
                      const isPending = device.status === 'pending';
                      const isOffline = device.status === 'offline';
                      const isVirtualNode = Boolean(device.gateway_id && device.node_id?.startsWith(`${device.gateway_id}-`));
                      const isGwOnline = gatewayStatus[device.gateway_id] === 'online';
                      const nodeOtaJob = activeNodeOtaMap[device.node_id];
                      const isNodeOtaRunning = Boolean(nodeOtaJob);

                      const iconBgColor = isPending ? 'bg-amber-100 text-amber-600' : isOffline ? 'bg-slate-100 text-slate-400' : 'bg-blue-100 text-blue-600';
                      const badgeColor = isOffline ? 'bg-slate-50 text-slate-500 border-slate-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200';
                      const dotColor = isOffline ? 'bg-slate-400' : 'bg-emerald-500';
                      const lastSeenDate = parseBangkokDate(device.last_seen);
                      const lastSeenTooltip = lastSeenDate
                        ? t('dashboard.lastSeen', { time: formatBkkDateTime(lastSeenDate, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) })
                        : t('dashboard.noTelemetry');

                      return (
                        <tr key={device.node_id} className={`hover:bg-slate-50 transition-colors ${isOffline ? 'opacity-70' : ''}`}>
                          <td className="px-3.5 py-3 overflow-hidden">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className={`p-1.5 rounded-lg shrink-0 ${iconBgColor}`}>{getDeviceIcon(device.device_type)}</div>
                              <div className="min-w-0 flex-1">
                                <p className={`font-medium truncate ${isOffline ? 'text-slate-500' : 'text-slate-800'}`} title={device.device_name || device.node_id}>
                                  {device.device_name || device.node_id}
                                </p>
                                <div className="flex items-center gap-1 text-xs text-slate-400 mt-0.5 min-w-0">
                                  <span className="truncate">{device.node_id}</span>
                                  {device.room_id ? (
                                    <><span className="shrink-0">•</span><span className="font-medium text-slate-500 shrink-0">{device.room_id}</span></>
                                  ) : (
                                    <><span className="shrink-0">•</span><span className="italic text-amber-600 truncate">{t('dashboard.unassigned')}</span></>
                                  )}
                                  {device.firmware_version && (
                                    <><span className="shrink-0">•</span><span className="font-mono text-indigo-500 shrink-0">v{device.firmware_version}</span></>
                                  )}
                                </div>

                                {nodeOtaJob && (
                                  <div className="mt-1.5 space-y-1">
                                    <div className="flex items-center justify-between text-[10px] font-medium text-blue-700">
                                      <span className="truncate">{getOtaStageLabel(nodeOtaJob)}</span>
                                      <span className="font-mono font-bold ml-2 shrink-0">{nodeOtaJob.progress}%</span>
                                    </div>
                                    <div className="w-full h-1.5 bg-blue-100 rounded-full overflow-hidden">
                                      <div
                                        className="h-full bg-blue-600 rounded-full transition-all duration-500 ease-out"
                                        style={{ width: `${Math.max(4, nodeOtaJob.progress)}%` }}
                                      />
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-2 py-3 overflow-hidden">
                            <span
                              className="inline-block max-w-full truncate px-1.5 py-0.5 bg-slate-100 text-slate-600 text-[10px] font-bold rounded uppercase tracking-wide align-middle"
                              title={device.device_type}
                            >
                              {device.device_type}
                            </span>
                          </td>
                          <td className="px-2 py-3 overflow-hidden">
                            {isPending ? (
                              <span
                                className="inline-flex items-center max-w-full px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-50 text-amber-700 border border-amber-200 animate-pulse"
                                title={t('dashboard.pendingSetup')}
                              >
                                <span className="w-1.5 h-1.5 rounded-full mr-1.5 bg-amber-500 shrink-0"></span>
                                <span className="truncate">{t('dashboard.pendingSetup')}</span>
                              </span>
                            ) : (
                              <div className="flex flex-col items-start gap-0.5 min-w-0">
                                <span className={`inline-flex items-center max-w-full px-2 py-0.5 rounded-md text-[11px] font-medium border ${badgeColor}`}>
                                  <span className={`w-1.5 h-1.5 rounded-full mr-1.5 shrink-0 ${dotColor}`}></span>
                                  <span className="truncate">{isOffline ? t('common.offline') : t('common.online')}</span>
                                </span>
                                <span
                                  className="inline-flex items-center gap-1 text-[10px] text-slate-400 pl-0.5 max-w-full truncate"
                                  title={lastSeenTooltip}
                                >
                                  <Clock size={10} className="shrink-0" />
                                  <span className="truncate">{formatRelativeTime(device.last_seen, t)}</span>
                                </span>
                              </div>
                            )}
                          </td>
                          {canOperateOta && (
                            <td className="px-3.5 py-3 text-right overflow-hidden">
                              {isPending ? (
                                <div className="flex justify-end items-center gap-1">
                                  {!isVirtualNode && (
                                    <button
                                      type="button"
                                      onClick={() => onOpenOta?.({ type: 'node', device })}
                                      disabled={!isGwOnline || isNodeOtaRunning}
                                      className={`p-1.5 rounded shadow-sm transition-colors border shrink-0 ${!isGwOnline || isNodeOtaRunning ? 'text-slate-300 bg-slate-50 border-slate-200 cursor-not-allowed' : 'text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border-indigo-100'}`}
                                      title={isNodeOtaRunning ? t('dashboard.otaInProgress') : isGwOnline ? t('dashboard.nodeOta') : t('dashboard.otaGatewayOffline')}
                                    >
                                      {isNodeOtaRunning ? <RefreshCw size={13} className="animate-spin" /> : <Upload size={13} />}
                                    </button>
                                  )}
                                  {isAdmin ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleReject(device.node_id)}
                                        className="inline-flex items-center px-2 py-1 bg-red-50 hover:bg-red-100 text-red-600 text-[11px] font-medium rounded shadow-sm transition-colors border border-red-100 whitespace-nowrap shrink-0"
                                        title={t('dashboard.reject')}
                                      >
                                        <X size={13} className="mr-0.5 shrink-0" /> {t('dashboard.reject')}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => onOpenDeviceSetup(device)}
                                        className="inline-flex items-center px-2 py-1 bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-medium rounded shadow-sm transition-colors whitespace-nowrap shrink-0"
                                        title={t('dashboard.approve')}
                                      >
                                        <CheckCircle size={13} className="mr-1 shrink-0" /> {t('dashboard.approve')}
                                      </button>
                                    </>
                                  ) : isVirtualNode ? (
                                    <span className="text-xs text-slate-300">-</span>
                                  ) : null}
                                </div>
                              ) : (
                                <div className="flex justify-end items-center gap-0.5">
                                  {!isVirtualNode && (
                                    <button
                                      type="button"
                                      onClick={() => onOpenOta?.({ type: 'node', device })}
                                      disabled={!isGwOnline || isOffline || isNodeOtaRunning}
                                      className={`p-1.5 rounded-md transition-colors shrink-0 ${!isGwOnline || isOffline || isNodeOtaRunning ? 'text-slate-300 cursor-not-allowed' : 'text-slate-400 hover:bg-indigo-50 hover:text-indigo-600'}`}
                                      title={isNodeOtaRunning ? t('dashboard.otaInProgress') : !isGwOnline ? t('dashboard.otaGatewayOffline') : isOffline ? t('dashboard.otaDeviceOffline') : t('dashboard.nodeOta')}
                                    >
                                      {isNodeOtaRunning ? <RefreshCw size={15} className="animate-spin" /> : <Upload size={15} />}
                                    </button>
                                  )}
                                  {isAdmin ? (
                                    <>
                                      <button type="button" onClick={() => onOpenDeviceSetup(device)} className="p-1.5 text-slate-400 hover:bg-blue-50 hover:text-blue-600 rounded-md transition-colors shrink-0" title={t('dashboard.settings')}><Settings size={15} /></button>
                                      <button type="button" onClick={() => handleFactoryReset(device.node_id)} disabled={isOffline} className={`p-1.5 rounded-md transition-colors shrink-0 ${isOffline ? 'text-slate-300 cursor-not-allowed' : 'text-slate-400 hover:bg-orange-50 hover:text-orange-600'}`} title={t('dashboard.factoryReset')}>
                                        <RotateCcw size={15} />
                                      </button>
                                      <button type="button" onClick={() => onDeleteDevice(device.node_id)} className="p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 rounded-md transition-colors shrink-0" title={t('dashboard.softDelete')}><Trash2 size={15} /></button>
                                    </>
                                  ) : isVirtualNode ? (
                                    <span className="text-xs text-slate-300">-</span>
                                  ) : null}
                                </div>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* RIGHT: Alerts & Logs */}
        <div className="lg:col-span-1 flex flex-col gap-4 lg:h-120">

          {/* SYSTEM ALERTS */}
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-5 flex flex-col shrink-0 min-h-36">
            <h3 className="text-base font-semibold text-slate-800 mb-2">{t('dashboard.systemAlerts')}</h3>
            <div className={`flex-1 flex flex-col items-center justify-center border-2 border-dashed rounded-lg p-4
              ${offlineGatewaysCount > 0 ? 'border-red-500 bg-red-50' : offlineCount > 0 ? 'border-orange-300 bg-orange-50/50' : 'border-emerald-200 bg-emerald-50/50'}`}
            >
              {offlineGatewaysCount > 0 ? (
                <div className="text-center w-full">
                  <ServerCrash className="mx-auto text-red-600 mb-1 animate-pulse" size={24} />
                  <p className="text-xs font-bold text-red-700">{t('dashboard.criticalError')}</p>
                  <p className="text-[11px] font-semibold text-red-600 mb-1">{t('dashboard.gatewaysOffline', { count: offlineGatewaysCount })}</p>
                  <div className="text-[10px] text-red-500 font-mono bg-white/60 rounded px-2 py-1 mt-1 inline-block max-w-full break-all">
                    {offlineGateways.join(', ')}
                  </div>
                </div>
              ) : offlineCount > 0 ? (
                <div className="text-center w-full">
                  <ServerCrash className="mx-auto text-orange-500 mb-1" size={24} />
                  <p className="text-xs font-bold text-orange-700">{t('dashboard.devicesOffline', { count: offlineCount })}</p>
                  <div className="text-[10px] text-orange-600 font-mono bg-white/60 rounded px-2 py-1 mt-1 inline-block text-left max-w-full truncate">
                    {offlineNodes.slice(0, 3).join(', ')}
                    {offlineNodes.length > 3 ? ` ${t('dashboard.moreCount', { count: offlineNodes.length - 3 })}` : ''}
                  </div>
                </div>
              ) : (
                <div className="text-center">
                  <CheckCircle className="mx-auto text-emerald-500 mb-1" size={24} />
                  <p className="text-xs font-bold text-emerald-700">{t('dashboard.systemHealthy')}</p>
                  <p className="text-[10px] font-medium text-emerald-600 mt-0.5">{t('dashboard.allDevicesOnline')}</p>
                </div>
              )}
            </div>
          </div>

          {/* SYSTEM ACTIVITY LOG */}
          <div className="bg-slate-900 rounded-xl shadow-sm border border-slate-800 p-4 flex flex-col h-72 sm:h-80 lg:h-auto lg:flex-1 min-h-0 overflow-hidden">
            <div className="flex items-center justify-between gap-2 mb-3 border-b border-slate-700 pb-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Terminal size={16} className="text-emerald-400 shrink-0" />
                <h3 className="text-sm font-semibold text-slate-100 truncate">{t('dashboard.systemLogs')}</h3>
              </div>
              <select
                value={logFilter}
                onChange={(e) => setLogFilter(e.target.value)}
                className="bg-slate-800 text-slate-300 text-[10px] uppercase font-bold border border-slate-700 rounded px-2 py-1 outline-none cursor-pointer hover:border-slate-500 transition-colors shrink-0"
              >
                <option value="ALL">{t('dashboard.logFilters.ALL')}</option>
                <option value="MANUAL">{t('dashboard.logFilters.MANUAL')}</option>
                <option value="RULE">{t('dashboard.logFilters.RULE')}</option>
                <option value="SCHEDULE">{t('dashboard.logFilters.SCHEDULE')}</option>
                <option value="SYSTEM">{t('dashboard.logFilters.SYSTEM')}</option>
              </select>
            </div>

            <div className="flex-1 overflow-y-auto overflow-x-hidden space-y-2 dark-scrollbar pr-1 min-h-0">
              {filteredLogs.length === 0 ? (
                <div className="text-xs text-slate-500 text-center mt-4 font-mono">
                  {t('dashboard.noActivities', { filter: logFilter !== 'ALL' ? ` (${t(`dashboard.logFilters.${logFilter}`)})` : '' })}
                </div>
              ) : (
                filteredLogs.map(log => (
                  <div key={log.id} className="min-w-0 text-[11px] font-mono border-l-2 border-slate-700 pl-2.5 py-0.5 hover:bg-slate-800/50 transition-colors rounded-r-md">
                    <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                      <span className="text-slate-500">{log.time}</span>
                      <span className={`px-1.5 py-0.5 rounded bg-slate-800 font-bold text-[9px] ${getLogColor(log.type, log.source)}`}>
                        [{log.source}]
                      </span>
                    </div>
                    <div className="text-slate-300 wrap-anywhere leading-relaxed">{log.msg}</div>
                  </div>
                ))
              )}
            </div>
          </div>

        </div>
      </div>

      {/* ---------------- 3. FULL WIDTH BOTTOM (UNIVERSAL CHART) ---------------- */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-6 w-full">
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-3 sm:gap-4 mb-5 sm:mb-6">
          <div className="flex items-center gap-2.5">
            <h3 className="text-base sm:text-lg font-semibold text-slate-800">{t('dashboard.telemetryData')}</h3>
            {displayedTelemetryData.length > 0 && (
              <span className="text-xs text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">
                {t('dashboard.pointsCount', { count: displayedTelemetryData.length })}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-wrap items-stretch lg:items-center gap-2 sm:gap-2.5 w-full lg:w-auto">
            {/* 1. Dropdown เลือกประเภทข้อมูล */}
            <select
              value={activeMetric}
              onChange={(e) => setSelectedMetric(e.target.value)}
              disabled={availableMetrics.length === 0}
              className="w-full lg:w-auto text-sm border border-slate-300 rounded-md shadow-sm bg-slate-50 focus:ring focus:ring-blue-200 px-3 py-1.5 outline-none font-semibold text-slate-700 disabled:opacity-50"
            >
              {availableMetrics.includes('power') && <option value="power">{t('dashboard.metrics.power')}</option>}
              {availableMetrics.includes('presence') && <option value="presence">{t('dashboard.metrics.presence')}</option>}
              {availableMetrics.includes('temperature') && <option value="temperature">{t('dashboard.metrics.temperature')}</option>}
              {availableMetrics.includes('humidity') && <option value="humidity">{t('dashboard.metrics.humidity')}</option>}
              {availableMetrics.includes('light_lux') && <option value="light_lux">{t('dashboard.metrics.light_lux')}</option>}
              {availableMetrics.length === 0 && <option value="">{t('dashboard.metrics.noSensors')}</option>}
            </select>

            {/* 2. Dropdown เลือกโหนด */}
            <select
              value={activeGraphNode}
              onChange={(e) => setSelectedGraphNode(e.target.value)}
              disabled={graphNodes.length === 0}
              className="w-full lg:w-auto text-sm border border-slate-300 rounded-md shadow-sm bg-slate-50 focus:ring focus:ring-slate-200 px-3 py-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {graphNodes.length === 0 ? (
                <option value="">{t('dashboard.noCompatibleNode')}</option>
              ) : (
                graphNodes.map(d => <option key={d.node_id} value={d.node_id}>{d.device_name || d.node_id}</option>)
              )}
            </select>

            {/* 3. Dropdown เลือกจำนวนจุด / ช่วงเวลา */}
            <select
              value={timeRange}
              onChange={(e) => setTimeRange(e.target.value)}
              disabled={graphNodes.length === 0}
              className="w-full lg:w-auto text-sm border border-slate-300 rounded-md shadow-sm bg-slate-50 focus:ring focus:ring-slate-200 px-3 py-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <optgroup label={t('dashboard.byPoints')}>
                <option value="20">{t('dashboard.latestPoints', { count: 20 })}</option>
                <option value="50">{t('dashboard.latestPoints', { count: 50 })}</option>
                <option value="100">{t('dashboard.latestPoints', { count: 100 })}</option>
              </optgroup>
              <optgroup label={t('dashboard.byTimeRange')}>
                <option value="1h">{t('dashboard.last1h')}</option>
                <option value="24h">{t('dashboard.last24h')}</option>
                <option value="7d">{t('dashboard.last7d')}</option>
              </optgroup>
            </select>

            {/* 4. ปุ่ม Export CSV */}
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!activeGraphNode || isExporting}
              className="w-full lg:w-auto inline-flex items-center justify-center gap-1.5 text-sm font-medium px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              title={t('dashboard.exportCsv')}
            >
              <Download size={15} />
              {isExporting ? t('dashboard.exporting') : t('dashboard.exportCsv')}
            </button>
          </div>
        </div>

        <div className={`h-56 sm:h-64 w-full transition-opacity ${graphNodes.length === 0 ? 'opacity-40' : 'opacity-100'}`}>
          {graphNodes.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-slate-400 border-2 border-dashed border-slate-200 rounded-lg bg-slate-50 p-4 text-center">
              <AlertTriangle className="text-amber-500 mb-2" size={28} />
              <p className="text-sm font-medium text-slate-600">{t('dashboard.noTargetNode')}</p>
              <p className="text-xs text-slate-400 mt-1">{t('dashboard.noTargetNodeHint')}</p>
            </div>
          ) : !activeGraphNode || displayedTelemetryData.length === 0 ? (
            <div className="h-full flex items-center justify-center text-slate-400 border-2 border-dashed border-slate-100 rounded-lg text-sm">
              {t('dashboard.waitingTelemetry')}
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={displayedTelemetryData} margin={{ top: 10, right: 12, left: 0, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis
                  dataKey="time"
                  axisLine={false}
                  tickLine={false}
                  minTickGap={25}
                  tick={{ fill: '#94a3b8', fontSize: 11 }}
                  dy={15}
                  label={{
                    value: timeRange === '7d' ? t('dashboard.dateTimeAxis') : t('dashboard.timeAxis'),
                    position: 'insideBottom',
                    offset: -15,
                    fill: '#64748b',
                    fontSize: 12,
                    fontWeight: 500,
                  }}
                />
                <YAxis
                  width={isPresenceChart ? 64 : 52}
                  axisLine={false}
                  tickLine={false}
                  domain={isPresenceChart ? [0, 1] : ['auto', 'auto']}
                  ticks={isPresenceChart ? [0, 1] : undefined}
                  tickFormatter={isPresenceChart ? (v) => (v === 1 ? t('dashboard.occupied') : t('dashboard.vacant')) : undefined}
                  tick={{ fill: '#94a3b8', fontSize: 11 }}
                  label={
                    isPresenceChart
                      ? undefined
                      : {
                          value: activeMetricLabel,
                          angle: -90,
                          position: 'insideLeft',
                          offset: 12,
                          fill: '#64748b',
                          fontSize: 12,
                          fontWeight: 500,
                          style: { textAnchor: 'middle' },
                        }
                  }
                />
                <Tooltip
                  labelFormatter={(_, payload) => payload?.[0]?.payload?.fullTime || ''}
                  formatter={(val, name) => [
                    isPresenceChart ? (val === 1 ? t('dashboard.occupiedVal') : t('dashboard.vacantVal')) : val,
                    name,
                  ]}
                  contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                />
                <Line
                  type={isPresenceChart ? 'stepAfter' : 'monotone'}
                  dataKey="value"
                  name={activeMetricLabel}
                  stroke={activeMetricColor}
                  strokeWidth={2}
                  dot={displayedTelemetryData.length <= 60 ? { r: 3, fill: '#fff', strokeWidth: 2 } : false}
                  activeDot={{ r: 5 }}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      <ConfirmModal
        isOpen={modalState.isOpen}
        title={modalState.title}
        message={modalState.message}
        type={modalState.type}
        confirmText={modalState.confirmText || t('common.confirm')}
        onConfirm={modalState.onConfirm}
        onCancel={() => setModalState(prev => ({ ...prev, isOpen: false }))}
      />
      {isAdmin && (
        <BlocklistModal
          isOpen={isBlocklistOpen}
          onClose={() => {
            setIsBlocklistOpen(false);
            refreshDevicesNow();
            fetchTelemetryAndLogs();
          }}
        />
      )}
    </div>
  );
}
