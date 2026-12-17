import { useState, useMemo } from 'react';
import { ServerCrash, CheckCircle, Terminal } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';

function getLogColor(type, source) {
  if (type === 'WARN' || type === 'ERROR') return 'text-amber-400';
  if (source === 'SCHEDULE') return 'text-purple-400';
  if (source === 'RULE') return 'text-emerald-400';
  if (source === 'MANUAL') return 'text-blue-400';
  if (source === 'SYSTEM') return 'text-slate-300 font-bold';
  return 'text-slate-400';
}

export default function AlertsLogsPanel({ offlineGateways = [], offlineNodes = [], systemLogs = [] }) {
  const { t } = useLanguage();
  const [logFilter, setLogFilter] = useState('ALL');

  const offlineGatewaysCount = offlineGateways.length;
  const offlineCount = offlineNodes.length;

  const filteredLogs = useMemo(() => {
    if (logFilter === 'ALL') return systemLogs;
    return systemLogs.filter(log => log.source === logFilter);
  }, [systemLogs, logFilter]);

  return (
    <div className="lg:col-span-1 flex flex-col gap-4 lg:h-120">
      {/* SYSTEM ALERTS */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-5 flex flex-col shrink-0 min-h-36">
        <h3 className="text-base font-semibold text-slate-800 mb-2">{t('dashboard.systemAlerts')}</h3>
        <div
          className={`flex-1 flex flex-col items-center justify-center border-2 border-dashed rounded-lg p-4 ${
            offlineGatewaysCount > 0
              ? 'border-red-500 bg-red-50'
              : offlineCount > 0
                ? 'border-orange-300 bg-orange-50/50'
                : 'border-emerald-200 bg-emerald-50/50'
          }`}
        >
          {offlineGatewaysCount > 0 ? (
            <div className="text-center w-full">
              <ServerCrash className="mx-auto text-red-600 mb-1 animate-pulse" size={24} />
              <p className="text-xs font-bold text-red-700">{t('dashboard.criticalError')}</p>
              <p className="text-[11px] font-semibold text-red-600 mb-1">
                {t('dashboard.gatewaysOffline', { count: offlineGatewaysCount })}
              </p>
              <div className="text-[10px] text-red-500 font-mono bg-white/60 rounded px-2 py-1 mt-1 inline-block max-w-full break-all">
                {offlineGateways.join(', ')}
              </div>
            </div>
          ) : offlineCount > 0 ? (
            <div className="text-center w-full">
              <ServerCrash className="mx-auto text-orange-500 mb-1" size={24} />
              <p className="text-xs font-bold text-orange-700">
                {t('dashboard.devicesOffline', { count: offlineCount })}
              </p>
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
              {t('dashboard.noActivities', {
                filter: logFilter !== 'ALL' ? ` (${t(`dashboard.logFilters.${logFilter}`)})` : ''
              })}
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
  );
}
