import { useState, useEffect, useCallback } from 'react';
import { Eye, Menu, Languages, Code2 } from 'lucide-react';
import { useToast } from './contexts/ToastContext';
import { useAuth } from './contexts/AuthContext';
import { useLanguage } from './contexts/LanguageContext';
import { authFetch } from './utils/api';
import Sidebar from './components/Sidebar';
import LoginPage from './components/LoginPage';
import UsersTab from './components/UsersTab';
import ConfirmModal from './components/ConfirmModal';
import AddRoomModal from './components/AddRoomModal';
import DeviceSetupModal from './components/DeviceSetupModal';
import ManageRoomsModal from './components/ManageRoomsModal';
import ScheduleManager from './components/ScheduleManager';
import AddClassModal from './components/AddClassModal';
import RuleManager from './components/RuleManager';
import DashboardTab from './components/DashboardTab';
import OtaUpdateModal from './components/OtaUpdateModal';
import FirmwareTab from './components/FirmwareTab';
import ChangePasswordModal from './components/ChangePasswordModal';
import GatewaysTab from './components/GatewaysTab';

export default function App() {
  const { showToast } = useToast();
  const { user, isAdmin, isDeveloper, canOperateOta, isAuthLoading } = useAuth();
  const { lang, toggleLang, t } = useLanguage();

  const [activeTab, setActiveTab] = useState(() => localStorage.getItem('smartclass_tab') || 'dashboard');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [devices, setDevices] = useState([]);
  const [roomsList, setRoomsList] = useState([]);
  const [isBackendOnline, setIsBackendOnline] = useState(true);

  const [deviceStatus, setDeviceStatus] = useState({});
  const [gatewayStatus, setGatewayStatus] = useState({});
  const [otaJobs, setOtaJobs] = useState([]);
  const [globalConfirm, setGlobalConfirm] = useState({
    isOpen: false, title: '', message: '', type: 'danger', confirmText: '', onConfirm: null
  });

  const [isAddRoomOpen, setIsAddRoomOpen] = useState(false);
  const [isManageRoomsOpen, setIsManageRoomsOpen] = useState(false);
  const [isDeviceSetupOpen, setIsDeviceSetupOpen] = useState(false);
  const [setupDevice, setSetupDevice] = useState(null);
  const [isAddClassOpen, setIsAddClassOpen] = useState(false);
  const [scheduleRefreshCount, setScheduleRefreshCount] = useState(0);
  const [otaTarget, setOtaTarget] = useState(null);
  const [isOtaSubmitting, setIsOtaSubmitting] = useState(false);
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);

  const effectiveTab =
    (activeTab === 'users' && !isAdmin) || (activeTab === 'firmware' && !isDeveloper)
      ? 'dashboard'
      : activeTab;

  // ==========================================
  // Core Data Fetching
  // ==========================================
  const fetchRooms = useCallback(() => {
    authFetch('/rooms')
      .then(res => (res.ok ? res.json() : null))
      .then(data => { if (Array.isArray(data)) setRoomsList(data); })
      .catch(err => console.error("Rooms Fetch Error:", err.message));
  }, []);

  const handleRoomUpdated = useCallback((updatedRoom) => {
    if (updatedRoom?.room_id) {
      setRoomsList(prev =>
        prev.map(r => (r.room_id === updatedRoom.room_id ? { ...r, ...updatedRoom } : r))
      );
    } else {
      fetchRooms();
    }
  }, [fetchRooms]);

  const fetchGateways = useCallback(() => {
    authFetch('/gateways/status')
      .then(res => (res.ok ? res.json() : null))
      .then(data => { if (data && typeof data === 'object') setGatewayStatus(data); })
      .catch(err => console.error("Gateway Fetch Error:", err.message));
  }, []);

  const fetchOtaProgress = useCallback(() => {
    authFetch('/gateways/ota/progress')
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (data && Array.isArray(data.jobs)) {
          setOtaJobs(data.jobs);
        }
      })
      .catch(() => {});
  }, []);

  const fetchDevices = useCallback(() => {
    authFetch('/devices')
      .then(res => {
        if (res.status === 401) return null;
        if (!res.ok) throw new Error("Network error");
        return res.json();
      })
      .then(data => {
        if (Array.isArray(data)) {
          setDevices(data);
          setIsBackendOnline(true);
        }
      })
      .catch(err => {
        console.error("Fetch Error:", err.message);
        setIsBackendOnline(false);
      });
  }, []);

  const hasActiveOta = otaJobs.some(j => j.status === 'in_progress');

  useEffect(() => {
    if (!user) return;
    fetchRooms();
    fetchDevices();
    fetchGateways();
    fetchOtaProgress();
    const interval = setInterval(() => {
      fetchDevices();
      fetchGateways();
      fetchOtaProgress();
    }, 5000);
    return () => clearInterval(interval);
  }, [user, fetchDevices, fetchGateways, fetchRooms, fetchOtaProgress]);

  useEffect(() => {
    if (!user || !hasActiveOta) return;
    const fastInterval = setInterval(() => {
      fetchOtaProgress();
      fetchDevices();
    }, 2000);
    return () => clearInterval(fastInterval);
  }, [user, hasActiveOta, fetchOtaProgress, fetchDevices]);

  useEffect(() => {
    localStorage.setItem('smartclass_tab', effectiveTab);
  }, [effectiveTab]);

  // ==========================================
  // Action Handlers
  // ==========================================
  const handleSaveRoom = async (newRoom) => {
    try {
      const res = await authFetch('/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room_id: newRoom.id, room_name: newRoom.name })
      });
      if (!res.ok) throw new Error("Failed to create room");
      setIsAddRoomOpen(false);
      fetchRooms();
      showToast(t('toast.roomCreated'), "success");
    } catch (error) {
      showToast(t('toast.roomCreateError', { error: error.message }), "error");
    }
  };

  const handleDeleteRoom = (roomId) => {
    setGlobalConfirm({
      isOpen: true,
      type: 'danger',
      confirmText: t('common.yesDelete'),
      title: t('modals.confirm.deleteRoomTitle'),
      message: t('modals.confirm.deleteRoomMsg', { roomId }),
      onConfirm: async () => {
        try {
          const res = await authFetch(`/rooms/${roomId}`, { method: 'DELETE' });
          if (!res.ok) throw new Error("Failed to delete room");
          fetchRooms();
          fetchDevices();
          showToast(t('toast.roomDeleted', { roomId }), "success");
        } catch (error) {
          showToast(t('toast.roomDeleteError', { error: error.message }), "error");
        } finally {
          setGlobalConfirm({ isOpen: false });
        }
      }
    });
  };

  const handleSaveDeviceConfig = async (configData, isNewApproval) => {
    const endpoint = isNewApproval ? 'approve' : 'config';
    try {
      const res = await authFetch(`/devices/${configData.device_id}/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(configData)
      });
      if (!res.ok) throw new Error("Failed to save configuration");
      setIsDeviceSetupOpen(false);
      fetchDevices();
      showToast(isNewApproval ? t('toast.deviceApproved') : t('toast.configSaved'), "success");
    } catch (error) {
      showToast(t('toast.configSaveError', { error: error.message }), "error");
    }
  };

  const toggleDevice = async (id, currentStatus) => {
    const newStatus = !currentStatus;
    const action = newStatus ? "ON" : "OFF";
    setDeviceStatus(prev => ({ ...prev, [id]: newStatus }));
    try {
      const res = await authFetch(`/devices/${id}/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action })
      });
      if (!res.ok) throw new Error("API error");
    } catch (error) {
      console.error(`Control Error for ${id}:`, error.message);
      setDeviceStatus(prev => ({ ...prev, [id]: currentStatus }));
      showToast(t('toast.controlError', { error: error.message }), "error");
    }
  };

  const deleteDevice = (deviceId) => {
    setGlobalConfirm({
      isOpen: true,
      type: 'danger',
      confirmText: t('common.yesDelete'),
      title: t('modals.confirm.deleteNodeTitle'),
      message: t('modals.confirm.deleteNodeMsg', { deviceId }),
      onConfirm: async () => {
        try {
          const res = await authFetch(`/devices/${deviceId}`, { method: 'DELETE' });
          if (!res.ok) throw new Error("Failed to delete device");
          fetchDevices();
          showToast(t('toast.deviceDeleted'), "success");
        } catch (error) {
          showToast(t('toast.deviceDeleteError', { error: error.message }), "error");
        } finally {
          setGlobalConfirm({ isOpen: false });
        }
      }
    });
  };

  const handleRequestOta = (otaPayload) => {
    const isGateway = otaPayload.targetType === 'gateway';
    const isRegistry = otaPayload.source === 'registry';
    const verDisplay = otaPayload.version || 'latest';

    const confirmMessage = isGateway
      ? isRegistry
        ? t('modals.confirm.otaGatewayRegistryMsg', {
            gatewayId: otaPayload.gatewayId,
            version: verDisplay,
            filename: otaPayload.filename,
          })
        : t('modals.confirm.otaGatewayMsg', {
            gatewayId: otaPayload.gatewayId,
            version: verDisplay,
            url: otaPayload.url,
          })
      : isRegistry
        ? t('modals.confirm.otaNodeRegistryMsg', {
            deviceId: otaPayload.deviceId,
            gatewayId: otaPayload.gatewayId,
            mode: (otaPayload.mode || 'auto').toUpperCase(),
            version: verDisplay,
            filename: otaPayload.filename,
          })
        : t('modals.confirm.otaNodeMsg', {
            deviceId: otaPayload.deviceId,
            gatewayId: otaPayload.gatewayId,
            mode: (otaPayload.mode || 'auto').toUpperCase(),
            version: verDisplay,
          });

    setGlobalConfirm({
      isOpen: true,
      type: 'warning',
      confirmText: t('modals.confirm.yesStartOta'),
      title: isGateway ? t('modals.confirm.otaGatewayTitle') : t('modals.confirm.otaNodeTitle'),
      message: confirmMessage,
      onConfirm: async () => {
        setGlobalConfirm({ isOpen: false });
        setIsOtaSubmitting(true);
        try {
          const endpoint = isGateway
            ? `/gateways/${encodeURIComponent(otaPayload.gatewayId)}/ota`
            : `/devices/${encodeURIComponent(otaPayload.deviceId)}/ota`;
          const body = isGateway
            ? isRegistry
              ? { firmware_id: otaPayload.firmwareId, force: Boolean(otaPayload.force) }
              : {
                  url: otaPayload.url,
                  version: otaPayload.version,
                  md5: otaPayload.md5,
                  force: Boolean(otaPayload.force),
                }
            : isRegistry
              ? {
                  firmware_id: otaPayload.firmwareId,
                  mode: otaPayload.mode || 'auto',
                  gateway_id: otaPayload.gatewayId,
                  force: Boolean(otaPayload.force),
                }
              : {
                  url: otaPayload.url,
                  version: otaPayload.version,
                  md5: otaPayload.md5,
                  mode: otaPayload.mode || 'auto',
                  gateway_id: otaPayload.gatewayId,
                  force: Boolean(otaPayload.force),
                };

          const res = await authFetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.detail || `HTTP ${res.status}`);
          }

          if (data.job) {
            setOtaJobs(prev => [data.job, ...prev.filter(j => j.job_key !== data.job.job_key)]);
          }
          setOtaTarget(null);
          fetchDevices();
          fetchGateways();
          fetchOtaProgress();
          showToast(
            isGateway
              ? t('toast.otaGatewayQueued', { gatewayId: otaPayload.gatewayId })
              : t('toast.otaNodeQueued', { deviceId: otaPayload.deviceId, mode: (otaPayload.mode || 'auto').toUpperCase() }),
            'success'
          );
        } catch (error) {
          showToast(t('toast.otaError', { error: error.message }), 'error');
        } finally {
          setIsOtaSubmitting(false);
        }
      },
    });
  };

  const handleDismissOtaJob = async (job) => {
    setOtaJobs(prev => prev.filter(j => j.job_key !== job.job_key));
    try {
      await authFetch(`/gateways/ota/progress/${job.target_type}/${encodeURIComponent(job.target_id)}`, {
        method: 'DELETE',
      });
    } catch {
      // ignore
    }
  };

  const handleSaveClass = () => {
    setIsAddClassOpen(false);
    setScheduleRefreshCount(prev => prev + 1);
    showToast(t('toast.classSaved'), "success");
  };

  // ==========================================
  // Auth Gate
  // ==========================================
  if (isAuthLoading) {
    return (
      <div className="min-h-dvh bg-slate-900 flex items-center justify-center text-slate-300 text-sm">
        {t('nav.verifyingSession')}
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  // ==========================================
  // Layout & Rendering
  // ==========================================
  return (
    <div className="flex h-dvh bg-slate-50 text-slate-800 font-sans relative overflow-hidden">
      <Sidebar
        activeTab={effectiveTab}
        setActiveTab={setActiveTab}
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        onOpenChangePassword={() => setIsChangePasswordOpen(true)}
      />

      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <header className="h-14 sm:h-16 bg-white shadow-sm flex items-center justify-between px-4 sm:px-6 lg:px-8 shrink-0 z-10 gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setIsSidebarOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-1 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors"
            >
              <Menu size={22} />
            </button>
            <h2 className="text-lg sm:text-xl font-semibold capitalize truncate">{t(`nav.${effectiveTab}`)}</h2>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={toggleLang}
              title={lang === 'en' ? 'เปลี่ยนเป็นภาษาไทย' : 'Switch to English'}
              className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 transition-colors"
            >
              <Languages size={14} className="text-blue-600 shrink-0" />
              <span>{lang === 'en' ? 'TH' : 'EN'}</span>
            </button>

            {isDeveloper ? (
              <div
                className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700 border border-indigo-200"
                title={t('nav.developerMode')}
              >
                <Code2 size={14} className="shrink-0" />
                <span className="hidden sm:inline">{t('nav.developerMode')}</span>
                <span className="sm:hidden">{t('nav.devShort')}</span>
              </div>
            ) : !isAdmin ? (
              <div
                className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-600 border border-slate-200"
                title={t('nav.readOnlyMode')}
              >
                <Eye size={14} className="shrink-0" />
                <span className="hidden sm:inline">{t('nav.readOnlyMode')}</span>
                <span className="sm:hidden">{t('nav.viewMode')}</span>
              </div>
            ) : null}

            <div className={`flex items-center px-2.5 sm:px-3 py-1 rounded-full text-xs sm:text-sm font-medium border whitespace-nowrap ${isBackendOnline ? 'bg-green-50 text-green-700 border-green-200' : 'bg-red-50 text-red-700 border-red-200'}`}>
              <span className={`w-2 h-2 rounded-full mr-1.5 sm:mr-2 shrink-0 ${isBackendOnline ? 'bg-green-500 animate-pulse' : 'bg-red-500'}`}></span>
              <span className="hidden sm:inline">{isBackendOnline ? t('nav.platformOnline') : t('nav.backendDisconnected')}</span>
              <span className="sm:hidden">{isBackendOnline ? t('common.online') : t('common.offline')}</span>
            </div>
          </div>
        </header>

        <div className="flex-1 overflow-auto p-4 sm:p-6 lg:p-8">
          {effectiveTab === 'dashboard' ? (
            <DashboardTab
              devices={devices} roomsList={roomsList} gatewayStatus={gatewayStatus} deviceStatus={deviceStatus}
              otaJobs={otaJobs}
              onDismissOtaJob={handleDismissOtaJob}
              onToggleDevice={toggleDevice} onDeleteDevice={deleteDevice}
              onOpenAddRoom={() => setIsAddRoomOpen(true)}
              onOpenManageRooms={() => setIsManageRoomsOpen(true)}
              onOpenDeviceSetup={(device) => { setSetupDevice(device); setIsDeviceSetupOpen(true); }}
              onOpenOta={(target) => setOtaTarget(target)}
            />
          ) : effectiveTab === 'gateways' ? (
            <GatewaysTab
              roomsList={roomsList}
              otaJobs={otaJobs}
              onOpenOta={(target) => setOtaTarget(target)}
              onGatewaysChanged={() => {
                fetchGateways();
                fetchDevices();
              }}
            />
          ) : effectiveTab === 'automation' ? (
            <div className="max-w-7xl mx-auto space-y-6">
              <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-6">
                <h3 className="text-lg sm:text-xl font-bold text-slate-800 mb-2">{t('automation.title')}</h3>
                <p className="text-sm sm:text-base text-slate-500 mb-6">{t('automation.subtitle')}</p>
                <ScheduleManager
                  roomsList={roomsList}
                  onAddClick={() => setIsAddClassOpen(true)}
                  refreshTrigger={scheduleRefreshCount}
                  onRoomUpdated={handleRoomUpdated}
                />
                <RuleManager devices={devices} />
              </div>
            </div>
          ) : effectiveTab === 'firmware' ? (
            <FirmwareTab />
          ) : (
            <UsersTab />
          )}
        </div>
      </main>

      {isAdmin && (
        <>
          <AddRoomModal isOpen={isAddRoomOpen} onClose={() => setIsAddRoomOpen(false)} onSave={handleSaveRoom} />
          <ManageRoomsModal isOpen={isManageRoomsOpen} onClose={() => setIsManageRoomsOpen(false)} roomsList={roomsList} onDeleteRoom={handleDeleteRoom} />
          <DeviceSetupModal
            key={isDeviceSetupOpen ? `setup-${setupDevice?.node_id}` : 'setup-closed'}
            isOpen={isDeviceSetupOpen}
            onClose={() => setIsDeviceSetupOpen(false)}
            onSave={handleSaveDeviceConfig}
            device={setupDevice}
            roomsList={roomsList}
          />
          <AddClassModal
            isOpen={isAddClassOpen}
            onClose={() => setIsAddClassOpen(false)}
            onSave={handleSaveClass}
            roomsList={roomsList}
          />
        </>
      )}

      {canOperateOta && (
        <OtaUpdateModal
          key={otaTarget ? `ota-${otaTarget.type}-${otaTarget.device?.node_id || otaTarget.gatewayId || 'gw'}` : 'ota-closed'}
          isOpen={Boolean(otaTarget)}
          onClose={() => setOtaTarget(null)}
          target={otaTarget}
          gatewayStatus={gatewayStatus}
          onSubmit={handleRequestOta}
          onOpenFirmwareTab={
            isDeveloper
              ? () => {
                  setOtaTarget(null);
                  setActiveTab('firmware');
                }
              : undefined
          }
          isSubmitting={isOtaSubmitting}
        />
      )}

      <ChangePasswordModal
        key={isChangePasswordOpen ? 'chg-pw-open' : 'chg-pw-closed'}
        isOpen={isChangePasswordOpen}
        onClose={() => setIsChangePasswordOpen(false)}
      />

      <ConfirmModal
        isOpen={globalConfirm.isOpen}
        title={globalConfirm.title}
        message={globalConfirm.message}
        type={globalConfirm.type || 'danger'}
        confirmText={globalConfirm.confirmText || t('common.confirm')}
        onConfirm={globalConfirm.onConfirm}
        onCancel={() => setGlobalConfirm({ isOpen: false })}
      />
    </div>
  );
}
