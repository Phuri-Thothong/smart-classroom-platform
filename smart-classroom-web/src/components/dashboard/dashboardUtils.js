export const BKK_TZ = 'Asia/Bangkok';

export const METRIC_COLORS = {
  power: '#3b82f6',
  presence: '#10b981',
  temperature: '#ef4444',
  humidity: '#0ea5e9',
  light_lux: '#eab308',
};

export const DEVICE_TYPE_TABS = ['All', 'Lighting', 'Air Control', 'Sensors', 'Energy'];

export function parseBangkokDate(ts) {
  if (!ts) return null;
  if (ts instanceof Date) return ts;
  const str = String(ts).trim();
  const hasTz = /(Z|[+-]\d{2}:?\d{2})$/i.test(str);
  const normalized = hasTz ? str : `${str.replace(' ', 'T')}+07:00`;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatBkkDateTime(date, options = {}) {
  if (!date) return '-';
  return date.toLocaleString('en-GB', { timeZone: BKK_TZ, hour12: false, ...options });
}

export function formatRelativeTime(ts, t) {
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

export function parsePresenceValue(sensorData) {
  if (!sensorData || typeof sensorData !== 'object') return null;
  const raw = sensorData.presence ?? sensorData.occupancy ?? sensorData.motion ?? sensorData.status;
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  if (typeof raw === 'number') return raw > 0 ? 1 : 0;
  const normalized = String(raw).trim().toUpperCase();
  return ['1', 'ON', 'TRUE', 'OCCUPIED', 'DETECTED', 'MOTION', 'PRESENT', 'ACTIVE'].includes(normalized) ? 1 : 0;
}

export function parseCapabilities(rawCaps) {
  try {
    let caps = typeof rawCaps === 'string' ? JSON.parse(rawCaps) : (rawCaps || {});
    if (typeof caps === 'string') caps = JSON.parse(caps);
    return caps && typeof caps === 'object' ? caps : {};
  } catch {
    return {};
  }
}

export function getOtaStageLabel(job, t) {
  if (job.status === 'error' && job.message) return job.message;
  const key = `dashboard.otaStages.${job.stage}`;
  const translated = t(key);
  return translated === key ? (job.message || job.stage) : translated;
}
