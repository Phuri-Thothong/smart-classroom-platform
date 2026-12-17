import { RefreshCw, Server, Cpu, X } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { getOtaStageLabel } from './dashboardUtils';

export default function OtaProgressBanner({ otaJobs = [], canOperateOta, onDismissOtaJob }) {
  const { t } = useLanguage();

  if (otaJobs.length === 0) return null;

  return (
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
                    {getOtaStageLabel(job, t)}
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
  );
}
