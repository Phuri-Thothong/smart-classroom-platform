import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import ConfirmModal from './ConfirmModal';
import BlocklistModal from './BlocklistModal';
import OtaProgressBanner from './dashboard/OtaProgressBanner';
import KpiSummaryGrid from './dashboard/KpiSummaryGrid';
import QuickControlsPanel from './dashboard/QuickControlsPanel';
import DeviceManagementPanel from './dashboard/DeviceManagementPanel';
import AlertsLogsPanel from './dashboard/AlertsLogsPanel';
import TelemetryChartPanel from './dashboard/TelemetryChartPanel';
import {
  parseBangkokDate,
  formatBkkDateTime,
  parsePresenceValue,
  parseCapabilities,
} from './dashboard/dashboardUtils';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import { authFetch } from '../utils/api';

export default function DashboardTab({
  devices, roomsList, gatewayStatus, otaJobs = [], onDismissOtaJob,
  onToggleDevice, onDeleteDevice, onOpenAddRoom, onOpenManageRooms, onOpenDeviceSetup, onOpenOta
}) {
  const [telemetryData, setTelemetryData] = useState([]);
  const [systemLogs, setSystemLogs] = useState([]);
  const [optimisticStates, setOptimisticStates] = useState({});
  const optimisticTimersRef = useRef({});
  const [manualSync, setManualSync] = useState({ baseDevices: null, data: null });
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

  const offlineNodes = useMemo(
    () => filteredDevices.filter(d => d.status === 'offline').map(d => d.node_id),
    [filteredDevices]
  );

  const offlineGateways = useMemo(
    () => Object.entries(gatewayStatus).filter(([, status]) => status === 'offline').map(([id]) => id),
    [gatewayStatus]
  );

    const activeNodeOtaMap = useMemo(() => {
    const map = {};
    otaJobs.forEach(job => {
      if (job.target_type === 'node' && job.status === 'in_progress') {
        map[job.target_id] = job;
      }
    });
    return map;
  }, [otaJobs]);

  const busyGatewayOtaMap = useMemo(() => {
    const map = {};
    otaJobs.forEach(job => {
      if (job.status === 'in_progress') {
        const gwId = job.gateway_id || (job.target_type === 'gateway' ? job.target_id : '');
        if (gwId) {
          map[gwId] = job;
        }
      }
    });
    return map;
  }, [otaJobs]);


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

  useEffect(() => {
    fetchTelemetryAndLogs();
    const interval = setInterval(fetchTelemetryAndLogs, 5000);
    return () => clearInterval(interval);
  }, [fetchTelemetryAndLogs]);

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

  const handleRebootNode = (device) => {
    const label = device.device_name || device.node_id;
    setModalState({
      isOpen: true,
      title: t('modals.confirm.rebootNodeTitle'),
      message: t('modals.confirm.rebootNodeMsg', { name: label, id: device.node_id }),
      type: 'warning',
      confirmText: t('modals.confirm.yesReboot'),
      onConfirm: () => {
        authFetch(`/devices/${device.node_id}/reboot`, { method: 'POST' })
          .then(async res => {
            if (!res.ok) {
              const err = await res.json().catch(() => ({}));
              throw new Error(err.detail || 'Reboot failed');
            }
            fetchTelemetryAndLogs();
            showToast(t('toast.nodeRebootSent', { id: device.node_id }), 'success');
          })
          .catch(err => showToast(t('toast.nodeRebootError', { error: err.message }), 'error'));
        setModalState(prev => ({ ...prev, isOpen: false }));
      }
    });
  };

  return (
    <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6">
      {/* ACTIVE OTA PROGRESS BANNER */}
      <OtaProgressBanner
        otaJobs={otaJobs}
        canOperateOta={canOperateOta}
        onDismissOtaJob={onDismissOtaJob}
      />

      {/* 0. KPI SUMMARY CARDS */}
      <KpiSummaryGrid kpiStats={kpiStats} selectedRoom={selectedRoom} />

      {/* 1. QUICK CONTROLS */}
      {Object.keys(controllersByRoom).length > 0 && (
        <QuickControlsPanel
          controllersByRoom={controllersByRoom}
          isAdmin={isAdmin}
          onToggle={handleToggle}
        />
      )}

      {/* 2. MIDDLE LAYOUT */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6 lg:h-120">
        <DeviceManagementPanel
          filteredDevices={filteredDevices}
          uniqueRooms={uniqueRooms}
          selectedRoom={selectedRoom}
          onSelectRoom={setSelectedRoom}
          selectedType={selectedType}
          onSelectType={setSelectedType}
          gatewayStatus={gatewayStatus}
          activeNodeOtaMap={activeNodeOtaMap}
          busyGatewayOtaMap={busyGatewayOtaMap}
          isAdmin={isAdmin}
          canOperateOta={canOperateOta}
          onOpenBlocklist={() => setIsBlocklistOpen(true)}
          onOpenAddRoom={onOpenAddRoom}
          onOpenManageRooms={onOpenManageRooms}
          onOpenDeviceSetup={onOpenDeviceSetup}
          onOpenOta={onOpenOta}
          onRebootNode={handleRebootNode}
          onReject={handleReject}
          onFactoryReset={handleFactoryReset}
          onDeleteDevice={onDeleteDevice}
        />

        <AlertsLogsPanel
          offlineGateways={offlineGateways}
          offlineNodes={offlineNodes}
          systemLogs={systemLogs}
        />
      </div>

      {/* 3. FULL WIDTH BOTTOM (UNIVERSAL CHART) */}
      <TelemetryChartPanel
        telemetryData={displayedTelemetryData}
        availableMetrics={availableMetrics}
        activeMetric={activeMetric}
        onSelectMetric={setSelectedMetric}
        graphNodes={graphNodes}
        activeGraphNode={activeGraphNode}
        onSelectGraphNode={setSelectedGraphNode}
        timeRange={timeRange}
        onSelectTimeRange={setTimeRange}
        isExporting={isExporting}
        onExportCsv={handleExportCsv}
      />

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
