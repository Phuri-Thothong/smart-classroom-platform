import { Cpu, Users, Thermometer, Sun } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';

export default function KpiSummaryGrid({ kpiStats, selectedRoom }) {
  const { t } = useLanguage();

  return (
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
  );
}
