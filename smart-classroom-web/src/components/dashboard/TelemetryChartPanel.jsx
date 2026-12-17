import { AlertTriangle, Download } from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { useLanguage } from '../../contexts/LanguageContext';
import { METRIC_COLORS } from './dashboardUtils';

export default function TelemetryChartPanel({
  telemetryData = [],
  availableMetrics = [],
  activeMetric,
  onSelectMetric,
  graphNodes = [],
  activeGraphNode,
  onSelectGraphNode,
  timeRange,
  onSelectTimeRange,
  isExporting,
  onExportCsv,
}) {
  const { t } = useLanguage();

  const metricKey = activeMetric || 'power';
  const activeMetricColor = METRIC_COLORS[metricKey] || METRIC_COLORS.power;
  const activeMetricLabel = t(`dashboard.metricLabels.${metricKey}`);
  const isPresenceChart = activeMetric === 'presence';

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-6 w-full">
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-3 sm:gap-4 mb-5 sm:mb-6">
        <div className="flex items-center gap-2.5">
          <h3 className="text-base sm:text-lg font-semibold text-slate-800">{t('dashboard.telemetryData')}</h3>
          {telemetryData.length > 0 && (
            <span className="text-xs text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">
              {t('dashboard.pointsCount', { count: telemetryData.length })}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-wrap items-stretch lg:items-center gap-2 sm:gap-2.5 w-full lg:w-auto">
          {/* 1. Dropdown เลือกประเภทข้อมูล */}
          <select
            value={activeMetric}
            onChange={(e) => onSelectMetric(e.target.value)}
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
            onChange={(e) => onSelectGraphNode(e.target.value)}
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
            onChange={(e) => onSelectTimeRange(e.target.value)}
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
            onClick={onExportCsv}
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
        ) : !activeGraphNode || telemetryData.length === 0 ? (
          <div className="h-full flex items-center justify-center text-slate-400 border-2 border-dashed border-slate-100 rounded-lg text-sm">
            {t('dashboard.waitingTelemetry')}
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={telemetryData} margin={{ top: 10, right: 12, left: 0, bottom: 20 }}>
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
                dot={telemetryData.length <= 60 ? { r: 3, fill: '#fff', strokeWidth: 2 } : false}
                activeDot={{ r: 5 }}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
