import { useState, useMemo } from 'react';
import {
  CalendarOff,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Download,
  Trash2,
  X,
  CalendarDays,
  List,
  Plus,
  Repeat,
} from 'lucide-react';
import { useToast } from '../contexts/ToastContext';
import { useLanguage } from '../contexts/LanguageContext';
import { authFetch } from '../utils/api';

const WEEKDAYS_TH = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const MONTHS_TH = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม',
];
const MONTHS_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const MONTHS_SHORT_TH = [
  'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
  'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.',
];
const MONTHS_SHORT_EN = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function toYmd(year, monthIndex, day) {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseYmd(ymd) {
  if (!ymd || typeof ymd !== 'string') return null;
  const parts = ymd.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  return { year: parts[0], month: parts[1] - 1, day: parts[2] };
}

function getHolidayLabel(holiday, lang) {
  if (!holiday) return '';
  if (lang === 'th') {
    return holiday.name_th || holiday.name || holiday.name_en || '';
  }
  return holiday.name_en || holiday.name || holiday.name_th || '';
}

function formatDateRange(startStr, endStr, lang, isRecurring = false) {
  const s = parseYmd(startStr);
  const e = parseYmd(endStr || startStr);
  if (!s || !e) return startStr || '';

  const monthsShort = lang === 'th' ? MONTHS_SHORT_TH : MONTHS_SHORT_EN;
  if (isRecurring) {
    if (startStr === endStr || !endStr) {
      return `${s.day} ${monthsShort[s.month]}`;
    }
    if (s.month === e.month) {
      return `${s.day}–${e.day} ${monthsShort[s.month]}`;
    }
    return `${s.day} ${monthsShort[s.month]} – ${e.day} ${monthsShort[e.month]}`;
  }

  if (startStr === endStr || !endStr) {
    return `${s.day} ${monthsShort[s.month]} ${s.year}`;
  }
  if (s.year === e.year && s.month === e.month) {
    return `${s.day}–${e.day} ${monthsShort[s.month]} ${s.year}`;
  }
  return `${s.day} ${monthsShort[s.month]} ${s.year} – ${e.day} ${monthsShort[e.month]} ${e.year}`;
}

function holidayMatchesYmd(h, ymd) {
  if (!h?.start_date || !h?.end_date) return false;
  if (!h.is_recurring) {
    return h.start_date <= ymd && h.end_date >= ymd;
  }
  const sMd = h.start_date.slice(5);
  const eMd = h.end_date.slice(5);
  const tMd = ymd.slice(5);
  if (sMd <= eMd) {
    return sMd <= tMd && tMd <= eMd;
  }
  return tMd >= sMd || tMd <= eMd;
}

function holidayOverlapsMonth(h, year, monthIndex) {
  if (!h?.start_date || !h?.end_date) return false;
  const monthStart = toYmd(year, monthIndex, 1);
  const monthEnd = toYmd(year, monthIndex, new Date(year, monthIndex + 1, 0).getDate());
  if (!h.is_recurring) {
    return h.start_date <= monthEnd && h.end_date >= monthStart;
  }
  const mStartMd = monthStart.slice(5);
  const mEndMd = monthEnd.slice(5);
  const sMd = h.start_date.slice(5);
  const eMd = h.end_date.slice(5);
  if (sMd <= eMd) {
    return sMd <= mEndMd && eMd >= mStartMd;
  }
  return mEndMd >= sMd || mStartMd <= eMd;
}

export default function HolidayCalendarModal({ holidays = [], isAdmin, onClose, onRefresh }) {
  const { showToast } = useToast();
  const { t, lang } = useLanguage();

  const todayMeta = useMemo(() => {
    const now = new Date();
    return {
      year: now.getFullYear(),
      month: now.getMonth(),
      ymd: toYmd(now.getFullYear(), now.getMonth(), now.getDate()),
    };
  }, []);

  const [viewYear, setViewYear] = useState(todayMeta.year);
  const [viewMonth, setViewMonth] = useState(todayMeta.month);
  const [viewMode, setViewMode] = useState('calendar'); // 'calendar' | 'year'
  const [isSyncing, setIsSyncing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [holidayForm, setHolidayForm] = useState({
    start_date: '',
    end_date: '',
    name: '',
    is_recurring: false,
  });

  // --- Month / Year Drill-Down Picker State ---
  const [pickerMode, setPickerMode] = useState('none'); // 'none' | 'month' | 'year'
  const [pickerYear, setPickerYear] = useState(todayMeta.year);
  const [yearPageStart, setYearPageStart] = useState(Math.floor((todayMeta.year - 1) / 12) * 12 + 1);

  const monthsShort = lang === 'th' ? MONTHS_SHORT_TH : MONTHS_SHORT_EN;

  const openMonthYearPicker = () => {
    if (pickerMode !== 'none') {
      setPickerMode('none');
      return;
    }
    setPickerYear(viewYear);
    setYearPageStart(Math.floor((viewYear - 1) / 12) * 12 + 1);
    setPickerMode('month');
  };

  const handleSelectPickerMonth = (monthIdx) => {
    setViewYear(pickerYear);
    setViewMonth(monthIdx);
    setPickerMode('none');
  };

  const handleSelectPickerYear = (year) => {
    setPickerYear(year);
    setPickerMode('month');
  };

  const renderPickerContent = () => (
    <div className="flex flex-col flex-1 justify-center">
      {/* Picker Header */}
      <div className="flex items-center justify-between mb-4">
        <button
          type="button"
          onClick={() => {
            if (pickerMode === 'month') setPickerYear(y => Math.max(2020, y - 1));
            else setYearPageStart(s => Math.max(2020, s - 12));
          }}
          className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition-colors"
        >
          <ChevronLeft size={18} />
        </button>

        <button
          type="button"
          onClick={() => {
            if (pickerMode === 'month') {
              setYearPageStart(Math.floor((pickerYear - 1) / 12) * 12 + 1);
              setPickerMode('year');
            } else {
              setPickerMode('month');
            }
          }}
          className="px-3 py-1 rounded-lg text-sm sm:text-base font-bold text-slate-800 underline underline-offset-4 decoration-slate-300 hover:bg-slate-100 transition-colors"
        >
          {pickerMode === 'month'
            ? pickerYear
            : `${yearPageStart} - ${yearPageStart + 11}`}
        </button>

        <button
          type="button"
          onClick={() => {
            if (pickerMode === 'month') setPickerYear(y => Math.min(2100, y + 1));
            else setYearPageStart(s => Math.min(2089, s + 12));
          }}
          className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition-colors"
        >
          <ChevronRight size={18} />
        </button>
      </div>

      {/* Picker 3x4 Grid */}
      {pickerMode === 'month' ? (
        <div className="grid grid-cols-3 gap-2.5">
          {monthsShort.map((label, idx) => {
            const isActive = pickerYear === viewYear && idx === viewMonth;
            return (
              <button
                key={label}
                type="button"
                onClick={() => handleSelectPickerMonth(idx)}
                className={`py-2.5 px-3 rounded-full text-sm font-semibold transition-colors ${
                  isActive
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2.5">
          {Array.from({ length: 12 }, (_, i) => yearPageStart + i).map((y) => {
            const isActive = y === viewYear;
            const isOutOfRange = y < 2020 || y > 2100;
            return (
              <button
                key={y}
                type="button"
                disabled={isOutOfRange}
                onClick={() => handleSelectPickerYear(y)}
                className={`py-2.5 px-3 rounded-full text-sm font-semibold transition-colors disabled:opacity-30 ${
                  isActive
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80'
                }`}
              >
                {y}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );

  const yearOptions = useMemo(() => {
    const set = new Set([
      todayMeta.year - 1,
      todayMeta.year,
      todayMeta.year + 1,
      todayMeta.year + 2,
      viewYear,
    ]);
    holidays.forEach(h => {
      const s = parseYmd(h.start_date);
      const e = parseYmd(h.end_date);
      if (s) set.add(s.year);
      if (e) set.add(e.year);
    });
    return Array.from(set).sort((a, b) => a - b);
  }, [todayMeta.year, holidays, viewYear]);

  const weekdays = lang === 'th' ? WEEKDAYS_TH : WEEKDAYS_EN;
  const monthNames = lang === 'th' ? MONTHS_TH : MONTHS_EN;

  // รายการวันหยุดที่ทับซ้อนกับเดือนที่กำลังเปิดดู
  const monthHolidays = useMemo(() => {
    return holidays
      .filter(h => holidayOverlapsMonth(h, viewYear, viewMonth))
      .sort((a, b) => a.start_date.slice(5).localeCompare(b.start_date.slice(5)));
  }, [holidays, viewYear, viewMonth]);

  // รายการวันหยุดทั้งหมดของปีที่เลือก (จัดกลุ่มตามเดือนสำหรับมุมมอง "รายการทั้งปี")
  const yearHolidaysByMonth = useMemo(() => {
    const yearStart = `${viewYear}-01-01`;
    const yearEnd = `${viewYear}-12-31`;
    const inYear = holidays.filter(
      h => h.is_recurring || (h.start_date <= yearEnd && h.end_date >= yearStart)
    );

    const groups = [];
    for (let m = 0; m < 12; m++) {
      const items = inYear
        .filter(h => holidayOverlapsMonth(h, viewYear, m))
        .sort((a, b) => a.start_date.slice(5).localeCompare(b.start_date.slice(5)));
      if (items.length > 0) {
        groups.push({ monthIndex: m, items });
      }
    }
    return { total: inYear.length, groups };
  }, [holidays, viewYear]);

  // ช่องปฏิทิน 7 คอลัมน์ของเดือนที่เปิดอยู่
  const calendarCells = useMemo(() => {
    const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells = [];

    for (let i = 0; i < firstWeekday; i++) {
      cells.push(null);
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const ymd = toYmd(viewYear, viewMonth, day);
      const matched = monthHolidays.filter(h => holidayMatchesYmd(h, ymd));
      cells.push({ day, ymd, holidays: matched });
    }
    while (cells.length < 42) {
      cells.push(null);
    }
    return cells;
  }, [viewYear, viewMonth, monthHolidays]);

  const handlePrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear(y => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth(m => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear(y => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth(m => m + 1);
    }
  };

  const handleJumpToday = () => {
    setViewYear(todayMeta.year);
    setViewMonth(todayMeta.month);
    setPickerMode('none');
  };

  const handleCalendarDayClick = (ymd) => {
    if (!isAdmin) return;
    setHolidayForm(prev => {
      if (!prev.start_date || (prev.start_date && prev.end_date && prev.start_date !== prev.end_date)) {
        return { ...prev, start_date: ymd, end_date: ymd };
      }
      if (ymd >= prev.start_date) {
        return { ...prev, end_date: ymd };
      }
      return { ...prev, start_date: ymd, end_date: ymd };
    });
  };

  const handleSyncThaiHolidays = async () => {
    if (!isAdmin || isSyncing) return;
    setIsSyncing(true);
    try {
      const res = await authFetch(`/holidays/sync-th?year=${viewYear}`, { method: 'POST' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to sync Thai holidays');
      }
      const data = await res.json();
      await onRefresh?.();
      if ((data.added || 0) > 0 || (data.updated || 0) > 0) {
        showToast(
          t('toast.holidaysSyncedUpdated', {
            year: data.year,
            added: data.added || 0,
            updated: data.updated || 0,
          }),
          'success'
        );
      } else {
        showToast(t('toast.holidaysAlreadyUpToDate', { year: data.year }), 'success');
      }
    } catch (error) {
      showToast(t('toast.holidayError', { error: error.message }), 'error');
    } finally {
      setIsSyncing(false);
    }
  };

  const handleAddHoliday = async (e) => {
    e.preventDefault();
    if (!isAdmin || isSubmitting || !holidayForm.start_date || !holidayForm.name.trim()) return;
    const endDate = holidayForm.end_date || holidayForm.start_date;
    setIsSubmitting(true);
    try {
      const res = await authFetch('/holidays', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          start_date: holidayForm.start_date,
          end_date: endDate,
          name: holidayForm.name.trim(),
          is_recurring: holidayForm.is_recurring,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to add holiday');
      }
      const addedStart = parseYmd(holidayForm.start_date);
      if (addedStart) {
        setViewYear(addedStart.year);
        setViewMonth(addedStart.month);
      }
      setHolidayForm({ start_date: '', end_date: '', name: '', is_recurring: false });
      await onRefresh?.();
      showToast(t('toast.holidayAdded'), 'success');
    } catch (error) {
      showToast(t('toast.holidayError', { error: error.message }), 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteHoliday = async (id) => {
    if (!isAdmin) return;
    try {
      const res = await authFetch(`/holidays/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete holiday');
      await onRefresh?.();
      showToast(t('toast.holidayDeleted'), 'success');
    } catch (error) {
      showToast(t('toast.holidayError', { error: error.message }), 'error');
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-3 sm:p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-4xl flex flex-col max-h-[92dvh] sm:max-h-[90dvh] lg:h-165 overflow-hidden">
        {/* Header */}
        <div className="flex justify-between items-center px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-100 bg-slate-50 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 rounded-lg bg-rose-100 text-rose-600 shrink-0">
              <CalendarOff size={18} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base sm:text-lg font-semibold text-slate-800 truncate">
                {t('automation.holidaysTitle')}
              </h3>
              <p className="text-xs text-slate-500">
                {t('automation.syncYearCount', { count: yearHolidaysByMonth.total, year: viewYear })}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="p-1.5 -mr-1 rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        {/* Top Toolbar: Year Selector + Sync TH + View Mode */}
        <div className="px-4 sm:px-6 py-3 border-b border-slate-100 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5">
              <label htmlFor="holiday-year-select" className="text-xs font-medium text-slate-500">
                {t('automation.yearLabel')}
              </label>
              <select
                id="holiday-year-select"
                value={viewYear}
                onChange={(e) => setViewYear(Number(e.target.value))}
                className="text-sm font-semibold border border-slate-300 rounded-md px-2.5 py-1.5 bg-slate-50 outline-none focus:ring-2 focus:ring-blue-100"
              >
                {yearOptions.map(y => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </div>

            {isAdmin && (
              <button
                type="button"
                onClick={handleSyncThaiHolidays}
                disabled={isSyncing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition-colors disabled:opacity-50"
                title={t('automation.syncThaiHint')}
              >
                <Download size={14} />
                <span>
                  {isSyncing
                    ? t('common.saving')
                    : `${t('automation.syncThaiBtn')} (${viewYear})`}
                </span>
              </button>
            )}
          </div>

          {/* View Switcher */}
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setViewMode('calendar')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                viewMode === 'calendar'
                  ? 'bg-white text-slate-800 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <CalendarDays size={14} />
              <span>{t('automation.viewCalendar')}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('year')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                viewMode === 'year'
                  ? 'bg-white text-slate-800 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <List size={14} />
              <span>{t('automation.viewYearList')}</span>
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-4 sm:p-6 overflow-y-auto flex-1 min-h-0 custom-scrollbar">
          {viewMode === 'calendar' ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:h-full lg:min-h-115">
              {/* Left: Monthly Calendar Grid */}
              <div className="lg:col-span-7 flex flex-col lg:h-full">
                <div className="border border-slate-200 rounded-xl p-3.5 sm:p-4 bg-white flex flex-col lg:h-full">
                  {/* Month Navigation */}
                  <div className="flex items-center justify-between mb-3.5">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={handlePrevMonth}
                        className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition-colors"
                      >
                        <ChevronLeft size={18} />
                      </button>
                      <button
                        type="button"
                        onClick={handleNextMonth}
                        className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition-colors"
                      >
                        <ChevronRight size={18} />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={openMonthYearPicker}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-sm sm:text-base font-bold text-slate-800 hover:bg-slate-100 transition-colors"
                    >
                      <span>{monthNames[viewMonth]} {viewYear}</span>
                      <ChevronDown
                        size={16}
                        className={`text-slate-400 transition-transform ${pickerMode !== 'none' ? 'rotate-180' : ''}`}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={handleJumpToday}
                      className="px-2.5 py-1 rounded-md text-xs font-medium border border-slate-200 text-slate-600 hover:bg-slate-100 transition-colors"
                    >
                      {t('automation.todayBtn')}
                    </button>
                  </div>

                  {/* PC Inline Month/Year Picker */}
                  {pickerMode !== 'none' && (
                    <div className="hidden lg:flex flex-col flex-1 py-2">
                      {renderPickerContent()}
                    </div>
                  )}

                  {/* Weekday Header */}
                  <div className={pickerMode !== 'none' ? 'lg:hidden' : ''}>
                    <div className="grid grid-cols-7 gap-1 mb-1.5">
                        {weekdays.map((dayLabel, idx) => (
                        <div
                            key={dayLabel}
                            className={`text-center text-[11px] font-semibold py-1 ${
                            idx === 0 || idx === 6 ? 'text-rose-500' : 'text-slate-400'
                            }`}
                        >
                            {dayLabel}
                        </div>
                        ))}
                    </div>
                  </div>

                  {/* Days Grid */}
                  <div className={pickerMode !== 'none' ? 'lg:hidden' : ''}>
                    <div className="grid grid-cols-7 gap-1">
                        {calendarCells.map((cell, idx) => {
                        if (!cell) {
                            return <div key={`empty-${idx}`} className="h-11 sm:h-12" />;
                        }

                        const isToday = cell.ymd === todayMeta.ymd;
                        const isHoliday = cell.holidays.length > 0;
                        const isSelected = Boolean(
                            holidayForm.start_date &&
                            cell.ymd >= holidayForm.start_date &&
                            cell.ymd <= (holidayForm.end_date || holidayForm.start_date)
                        );
                        const tooltip = cell.holidays.map(h => getHolidayLabel(h, lang)).join('\n');

                        let cellStyle = 'bg-white border-slate-100 text-slate-700 hover:bg-slate-50';
                        if (isSelected) {
                            cellStyle = 'bg-emerald-50 border-emerald-400 text-emerald-800 font-semibold';
                        } else if (isHoliday) {
                            cellStyle = 'bg-rose-50 border-rose-200 text-rose-700 font-semibold hover:bg-rose-100/80';
                        }

                        return (
                            <button
                            key={cell.ymd}
                            type="button"
                            onClick={() => handleCalendarDayClick(cell.ymd)}
                            title={tooltip || cell.ymd}
                            className={`h-11 sm:h-12 rounded-lg border flex flex-col items-center justify-center relative transition-colors ${cellStyle} ${
                                isToday ? 'ring-2 ring-blue-500 ring-offset-1' : ''
                            } ${isAdmin ? 'cursor-pointer' : 'cursor-default'}`}
                            >
                            <span className="text-xs sm:text-sm leading-none">{cell.day}</span>
                            {isHoliday && (
                                <span className="w-1.5 h-1.5 rounded-full bg-rose-500 mt-1" />
                            )}
                            </button>
                        );
                        })}
                    </div>
                  </div>

                  {/* Legend */}
                  <div className="mt-auto pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full ring-2 ring-blue-500 bg-white" />
                        {t('automation.legendToday')}
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded bg-rose-100 border border-rose-300" />
                        {t('automation.legendHoliday')}
                      </span>
                      {isAdmin && (
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded bg-emerald-100 border border-emerald-400" />
                          {t('automation.legendSelected')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Right: Selected Month Holidays + Add Form */}
              <div className="lg:col-span-5 flex flex-col gap-4 lg:h-full lg:min-h-0">
                {/* Month's Holidays List */}
                <div className="border border-slate-200 rounded-xl overflow-hidden bg-white flex flex-col flex-1 min-h-44 lg:min-h-0">
                  <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700">
                      {t('automation.monthHolidaysTitle')} ({monthNames[viewMonth]})
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-600 border border-rose-200">
                      {monthHolidays.length}
                    </span>
                  </div>

                  <div className="divide-y divide-slate-100 max-h-52 lg:max-h-none flex-1 overflow-y-auto custom-scrollbar">
                    {monthHolidays.length === 0 ? (
                      <p className="text-center py-6 px-3 text-xs text-slate-400">
                        {t('automation.noHolidaysInMonth')}
                      </p>
                    ) : (
                      monthHolidays.map(h => (
                        <div key={h.id} className="px-3.5 py-2.5 flex items-start justify-between gap-2.5 hover:bg-slate-50">
                          <div className="min-w-0 flex-1">
                            <p className="text-xs sm:text-sm font-medium text-slate-800 wrap-break-words leading-snug">
                              {getHolidayLabel(h, lang)}
                            </p>
                            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                              <p className="text-[11px] text-slate-500">
                                {formatDateRange(h.start_date, h.end_date, lang, h.is_recurring)}
                              </p>
                              {h.is_recurring && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-600 border border-indigo-200">
                                  <Repeat size={10} />
                                  {t('automation.yearlyBadge')}
                                </span>
                              )}
                            </div>
                          </div>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => handleDeleteHoliday(h.id)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md shrink-0 transition-colors"
                              title={t('common.delete')}
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Add Holiday Form (Admin Only) */}
                {isAdmin && (
                  <form onSubmit={handleAddHoliday} className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3 shrink-0">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-bold text-slate-700">{t('automation.addHolidayTitle')}</p>
                      {(holidayForm.start_date || holidayForm.end_date) && (
                        <button
                          type="button"
                          onClick={() => setHolidayForm(prev => ({ ...prev, start_date: '', end_date: '' }))}
                          className="text-[11px] font-medium text-slate-500 hover:text-slate-800"
                        >
                          {t('automation.clearDates')}
                        </button>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 -mt-1.5">
                      {t('automation.clickCalendarHint')}
                    </p>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 mb-1">
                          {t('automation.holidayStart')}
                        </label>
                        <input
                          type="date"
                          required
                          value={holidayForm.start_date}
                          onChange={e => setHolidayForm(prev => ({
                            ...prev,
                            start_date: e.target.value,
                            end_date: prev.end_date && prev.end_date >= e.target.value ? prev.end_date : e.target.value,
                          }))}
                          className="w-full border border-slate-300 rounded-md px-2 py-1.5 text-xs sm:text-sm bg-white outline-none focus:ring-2 focus:ring-blue-100"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 mb-1">
                          {t('automation.holidayEnd')}
                        </label>
                        <input
                          type="date"
                          required
                          min={holidayForm.start_date}
                          value={holidayForm.end_date}
                          onChange={e => setHolidayForm(prev => ({ ...prev, end_date: e.target.value }))}
                          className="w-full border border-slate-300 rounded-md px-2 py-1.5 text-xs sm:text-sm bg-white outline-none focus:ring-2 focus:ring-blue-100"
                        />
                      </div>
                    </div>

                    {/* Repeat Toggle: ไม่ซ้ำ / ซ้ำทุกปี */}
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600">
                        <Repeat size={13} className="text-slate-400" />
                        {t('automation.repeatLabel')}
                      </span>
                      <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5">
                        <button
                          type="button"
                          onClick={() => setHolidayForm(prev => ({ ...prev, is_recurring: false }))}
                          className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                            !holidayForm.is_recurring
                              ? 'bg-slate-800 text-white'
                              : 'text-slate-500 hover:text-slate-700'
                          }`}
                        >
                          {t('automation.repeatNone')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setHolidayForm(prev => ({ ...prev, is_recurring: true }))}
                          className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                            holidayForm.is_recurring
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-500 hover:text-slate-700'
                          }`}
                        >
                          {t('automation.repeatYearly')}
                        </button>
                      </div>
                    </div>

                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        placeholder={t('automation.holidayNamePlaceholder')}
                        value={holidayForm.name}
                        onChange={e => setHolidayForm(prev => ({ ...prev, name: e.target.value }))}
                        className="flex-1 min-w-0 border border-slate-300 rounded-md px-3 py-1.5 text-sm bg-white outline-none focus:ring-2 focus:ring-blue-100"
                      />
                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-md text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white shrink-0 transition-colors disabled:opacity-50"
                      >
                        <Plus size={15} />
                        <span>{t('common.add')}</span>
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          ) : (
            /* Full Year Grouped List View */
            <div>
              {yearHolidaysByMonth.groups.length === 0 ? (
                <div className="text-center py-12 px-4 border-2 border-dashed border-slate-200 rounded-xl bg-slate-50 text-sm text-slate-400">
                  {t('automation.noHolidaysInYear', { year: viewYear })}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {yearHolidaysByMonth.groups.map(group => {
                    const isCurrentMonth = viewYear === todayMeta.year && group.monthIndex === todayMeta.month;
                    return (
                      <div
                        key={group.monthIndex}
                        className={`border rounded-xl overflow-hidden bg-white ${
                          isCurrentMonth ? 'border-blue-300 ring-1 ring-blue-100' : 'border-slate-200'
                        }`}
                      >
                        <div className={`px-3.5 py-2 border-b flex items-center justify-between ${
                          isCurrentMonth ? 'bg-blue-50/70 border-blue-200' : 'bg-slate-50 border-slate-200'
                        }`}>
                          <button
                            type="button"
                            onClick={() => {
                              setViewMonth(group.monthIndex);
                              setViewMode('calendar');
                            }}
                            className="text-xs font-bold text-slate-700 hover:text-blue-600 transition-colors"
                          >
                            {monthNames[group.monthIndex]} {viewYear}
                          </button>
                          <span className="text-[11px] font-semibold text-rose-600">
                            {group.items.length}
                          </span>
                        </div>

                        <div className="divide-y divide-slate-100">
                          {group.items.map(h => (
                            <div key={`${group.monthIndex}-${h.id}`} className="px-3.5 py-2.5 flex items-start justify-between gap-2.5 hover:bg-slate-50">
                              <div className="min-w-0 flex-1">
                                <p className="text-xs sm:text-sm font-medium text-slate-800 wrap-break-words leading-snug">
                                  {getHolidayLabel(h, lang)}
                                </p>
                                <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                    <p className="text-[11px] text-slate-500">
                                        {formatDateRange(h.start_date, h.end_date, lang, h.is_recurring)}
                                    </p>
                                    {h.is_recurring && (
                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-600 border border-indigo-200">
                                        <Repeat size={10} />
                                        {t('automation.yearlyBadge')}
                                        </span>
                                    )}
                                </div>
                              </div>
                              {isAdmin && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteHoliday(h.id)}
                                  className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md shrink-0 transition-colors"
                                  title={t('common.delete')}
                                >
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {/* Mobile Bottom Sheet Month/Year Picker (< lg) */}
      {pickerMode !== 'none' && (
        <div
          onClick={() => setPickerMode('none')}
          className="fixed inset-0 z-60 bg-slate-900/40 flex items-end lg:hidden"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full bg-white rounded-t-2xl shadow-2xl px-5 pt-4 pb-6"
          >
            <div className="w-10 h-1 rounded-full bg-slate-200 mx-auto mb-4" />
            {renderPickerContent()}
          </div>
        </div>
      )}
    </div>
  );
}
