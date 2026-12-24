import {
  Lightbulb, Wind, CheckCircle, Activity, Filter, Plus, UserCheck,
  Trash2, Settings, Edit3, Thermometer, X, RotateCcw, RotateCw, ShieldAlert,
  Clock, Upload, RefreshCw
} from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import {
  DEVICE_TYPE_TABS,
  parseBangkokDate,
  formatBkkDateTime,
  formatRelativeTime,
  getOtaStageLabel,
} from './dashboardUtils';

function renderDeviceIcon(type) {
  if (!type) return <Activity size={18} />;
  if (type.includes('light')) return <Lightbulb size={18} />;
  if (type.includes('air')) return <Wind size={18} />;
  if (type.includes('occupancy')) return <UserCheck size={18} />;
  if (type.includes('multi') || type.includes('sensor')) return <Thermometer size={18} />;
  return <Activity size={18} />;
}

export default function DeviceManagementPanel({
  filteredDevices,
  uniqueRooms,
  selectedRoom,
  onSelectRoom,
  selectedType,
  onSelectType,
  gatewayStatus,
  activeNodeOtaMap,
  busyGatewayOtaMap = {},
  isAdmin,
  canOperateOta,
  onOpenBlocklist,
  onOpenAddRoom,
  onOpenManageRooms,
  onOpenDeviceSetup,
  onOpenOta,
  onRebootNode,
  onReject,
  onFactoryReset,
  onDeleteDevice,
}) {
  const { t } = useLanguage();

  const getOtaButtonState = (device, isPending, isOffline, isGwOnline, isNodeOtaRunning) => {
    const busyGwJob = device.gateway_id ? busyGatewayOtaMap[device.gateway_id] : null;
    const isGatewayBusy = Boolean(busyGwJob && !isNodeOtaRunning);
    const disabled = isPending
      ? (!isGwOnline || isNodeOtaRunning || isGatewayBusy)
      : (!isGwOnline || isOffline || isNodeOtaRunning || isGatewayBusy);

    let title = t('dashboard.nodeOta');
    if (isNodeOtaRunning) {
      title = t('dashboard.otaInProgress');
    } else if (isGatewayBusy) {
      title = t('dashboard.otaGatewayBusy', { gatewayId: device.gateway_id });
    } else if (!isGwOnline) {
      title = t('dashboard.otaGatewayOffline');
    } else if (!isPending && isOffline) {
      title = t('dashboard.otaDeviceOffline');
    }

    return { disabled, title };
  };

  return (
    <div className="lg:col-span-2 bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden flex flex-col max-h-135 lg:max-h-none lg:h-120">
      <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h3 className="text-base sm:text-lg font-semibold text-slate-800">{t('dashboard.deviceMgmt')}</h3>
          <span className="px-2.5 py-0.5 bg-slate-100 text-slate-600 text-xs font-medium rounded-full">
            {t('dashboard.totalCount', { count: filteredDevices.length })}
          </span>
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <Filter size={16} className="text-slate-400 shrink-0" />
          <select
            value={selectedRoom}
            onChange={(e) => onSelectRoom(e.target.value)}
            className="flex-1 sm:flex-none min-w-0 text-sm border border-slate-200 rounded-md shadow-sm bg-slate-50 focus:ring focus:ring-blue-200 px-2.5 sm:px-3 py-1.5 outline-none sm:max-w-xs"
          >
            {uniqueRooms.map(room => (
              <option key={room} value={room}>
                {room === 'All' ? t('common.allRooms') : `${t('common.room')} ${room}`}
              </option>
            ))}
          </select>
          {isAdmin && (
            <div className="flex items-center gap-1 border-l pl-2 border-slate-200 shrink-0">
              <button type="button" onClick={onOpenBlocklist} className="p-1.5 text-red-500 hover:bg-red-50 rounded-md transition-colors" title={t('dashboard.viewBlocklist')}>
                <ShieldAlert size={18} />
              </button>
              <button type="button" onClick={onOpenAddRoom} className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-md transition-colors" title={t('dashboard.addRoom')}>
                <Plus size={18} />
              </button>
              <button type="button" onClick={onOpenManageRooms} className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-md transition-colors" title={t('dashboard.manageRooms')}>
                <Edit3 size={18} />
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="px-4 sm:px-5 pt-3 pb-0 border-b border-slate-100 flex flex-wrap gap-x-4 sm:gap-x-5 gap-y-1 overflow-x-hidden shrink-0">
        {DEVICE_TYPE_TABS.map(type => (
          <button
            type="button"
            key={type}
            onClick={() => onSelectType(type)}
            className={`pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              selectedType === type ? 'border-blue-500 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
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
              const otaBtn = getOtaButtonState(device, isPending, isOffline, isGwOnline, isNodeOtaRunning);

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
                      <div className={`p-2 rounded-lg shrink-0 mt-0.5 ${iconBgColor}`}>{renderDeviceIcon(device.device_type)}</div>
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
                              <span className="truncate">{getOtaStageLabel(nodeOtaJob, t)}</span>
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
                              disabled={otaBtn.disabled}
                              className={`p-1.5 rounded-md transition-colors ${otaBtn.disabled ? 'text-slate-300 bg-slate-50 cursor-not-allowed' : 'text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border border-indigo-100'}`}
                              title={otaBtn.title}
                            >
                              {isNodeOtaRunning ? <RefreshCw size={14} className="animate-spin" /> : <Upload size={14} />}
                            </button>
                          )}
                          {!isVirtualNode && (
                            <button
                              type="button"
                              onClick={() => onRebootNode?.(device)}
                              disabled={isOffline || !isGwOnline || isNodeOtaRunning}
                              className={`p-1.5 rounded-md transition-colors ${
                                isOffline || !isGwOnline || isNodeOtaRunning
                                  ? 'text-slate-300 bg-slate-50 cursor-not-allowed'
                                  : 'text-amber-600 bg-amber-50/70 hover:bg-amber-100'
                              }`}
                              title={t('dashboard.rebootNode')}
                            >
                              <RotateCw size={16} />
                            </button>
                          )}
                          {isAdmin && (
                            <>
                              <button type="button" onClick={() => onReject(device.node_id)} className="flex items-center px-2.5 py-1.5 bg-red-50 hover:bg-red-100 text-red-600 text-xs font-medium rounded shadow-sm transition-colors border border-red-100">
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
                              disabled={otaBtn.disabled}
                              className={`p-1.5 rounded-md transition-colors ${otaBtn.disabled ? 'text-slate-300 bg-slate-50 cursor-not-allowed' : 'text-indigo-600 bg-indigo-50/70 hover:bg-indigo-100'}`}
                              title={otaBtn.title}
                            >
                              {isNodeOtaRunning ? <RefreshCw size={16} className="animate-spin" /> : <Upload size={16} />}
                            </button>
                          )}
                          {isAdmin && (
                            <>
                              <button type="button" onClick={() => onOpenDeviceSetup(device)} className="p-1.5 text-slate-500 bg-slate-50 hover:bg-blue-50 hover:text-blue-600 rounded-md transition-colors" title={t('dashboard.settings')}><Settings size={16} /></button>
                              <button type="button" onClick={() => onFactoryReset(device.node_id)} disabled={isOffline} className={`p-1.5 rounded-md transition-colors ${isOffline ? 'text-slate-300 bg-slate-50 cursor-not-allowed' : 'text-slate-500 bg-slate-50 hover:bg-orange-50 hover:text-orange-600'}`} title={t('dashboard.factoryReset')}>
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
                  const otaBtn = getOtaButtonState(device, isPending, isOffline, isGwOnline, isNodeOtaRunning);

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
                          <div className={`p-1.5 rounded-lg shrink-0 ${iconBgColor}`}>{renderDeviceIcon(device.device_type)}</div>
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
                                  <span className="truncate">{getOtaStageLabel(nodeOtaJob, t)}</span>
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
                                  disabled={otaBtn.disabled}
                                  className={`p-1.5 rounded shadow-sm transition-colors border shrink-0 ${otaBtn.disabled ? 'text-slate-300 bg-slate-50 border-slate-200 cursor-not-allowed' : 'text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border-indigo-100'}`}
                                  title={otaBtn.title}
                                >
                                  {isNodeOtaRunning ? <RefreshCw size={13} className="animate-spin" /> : <Upload size={13} />}
                                </button>
                              )}
                              {!isVirtualNode && (
                                <button
                                  type="button"
                                  onClick={() => onRebootNode?.(device)}
                                  disabled={isOffline || !isGwOnline || isNodeOtaRunning}
                                  className={`p-1.5 rounded-md transition-colors shrink-0 ${
                                    isOffline || !isGwOnline || isNodeOtaRunning
                                      ? 'text-slate-300 cursor-not-allowed'
                                      : 'text-slate-400 hover:bg-amber-50 hover:text-amber-600'
                                  }`}
                                  title={t('dashboard.rebootNode')}
                                >
                                  <RotateCw size={15} />
                                </button>
                              )}
                              {isAdmin ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => onReject(device.node_id)}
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
                                  disabled={otaBtn.disabled}
                                  className={`p-1.5 rounded-md transition-colors shrink-0 ${otaBtn.disabled ? 'text-slate-300 cursor-not-allowed' : 'text-slate-400 hover:bg-indigo-50 hover:text-indigo-600'}`}
                                  title={otaBtn.title}
                                >
                                  {isNodeOtaRunning ? <RefreshCw size={15} className="animate-spin" /> : <Upload size={15} />}
                                </button>
                              )}
                              {isAdmin ? (
                                <>
                                  <button type="button" onClick={() => onOpenDeviceSetup(device)} className="p-1.5 text-slate-400 hover:bg-blue-50 hover:text-blue-600 rounded-md transition-colors shrink-0" title={t('dashboard.settings')}><Settings size={15} /></button>
                                  <button type="button" onClick={() => onFactoryReset(device.node_id)} disabled={isOffline} className={`p-1.5 rounded-md transition-colors shrink-0 ${isOffline ? 'text-slate-300 cursor-not-allowed' : 'text-slate-400 hover:bg-orange-50 hover:text-orange-600'}`} title={t('dashboard.factoryReset')}>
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
  );
}
