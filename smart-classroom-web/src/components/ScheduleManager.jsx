import { useState, useEffect, useMemo } from 'react';
import { Calendar, Trash2, Edit3, X, AlertCircle, Clock, Wind, Save, CalendarOff, PauseCircle, PlayCircle, Download } from 'lucide-react';
import ConfirmModal from './ConfirmModal';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import { authFetch } from '../utils/api';

const DAY_IDS = [2, 3, 4, 5, 6, 7, 1];
const HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
const PALETTE = [
  "bg-slate-500", "bg-indigo-400", "bg-teal-500", "bg-rose-400",
  "bg-sky-500", "bg-violet-400", "bg-emerald-400", "bg-fuchsia-400",
  "bg-orange-400", "bg-cyan-500", "bg-pink-400", "bg-blue-400"
];

export default function ScheduleManager({ roomsList = [], onAddClick, refreshTrigger }) {
  const { showToast } = useToast();
  const { isAdmin } = useAuth();
  const { t } = useLanguage();

  const [schedules, setSchedules] = useState([]);
  const [selectedRoom, setSelectedRoom] = useState('');
  const [deleteConfirmData, setDeleteConfirmData] = useState(null);
  const [editScheduleData, setEditScheduleData] = useState(null);
  const [editError, setEditError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [activeClassMenu, setActiveClassMenu] = useState(null);

  const activeRoom = selectedRoom || (roomsList.length > 0 ? roomsList[0].room_id : '');

  const [roomPreCoolOverrides, setRoomPreCoolOverrides] = useState({});
  const [preCoolDraft, setPreCoolDraft] = useState({ roomId: '', value: null });
  const [isSavingPreCool, setIsSavingPreCool] = useState(false);

  const activeRoomObj = useMemo(
    () => roomsList.find(r => r.room_id === activeRoom),
    [roomsList, activeRoom]
  );

  const savedPreCool = roomPreCoolOverrides[activeRoom]
    ?? (activeRoomObj?.pre_cool_minutes !== undefined && activeRoomObj?.pre_cool_minutes !== null
      ? activeRoomObj.pre_cool_minutes
      : 15);

  const preCoolInput = preCoolDraft.roomId === activeRoom && preCoolDraft.value !== null
    ? preCoolDraft.value
    : String(savedPreCool);

  const parsedPreCool = Number.parseInt(preCoolInput, 10);
  const isPreCoolDirty = Number.isFinite(parsedPreCool) && parsedPreCool !== savedPreCool;

  const handleSavePreCool = async (e) => {
    e.preventDefault();
    if (!isAdmin || !activeRoom) return;
    const clamped = Math.max(0, Math.min(60, Number.parseInt(preCoolInput, 10) || 0));
    setIsSavingPreCool(true);
    try {
      const res = await authFetch(`/rooms/${encodeURIComponent(activeRoom)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pre_cool_minutes: clamped }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || 'Failed to update pre-cool setting');
      }
      setRoomPreCoolOverrides(prev => ({ ...prev, [activeRoom]: clamped }));
      setPreCoolDraft({ roomId: '', value: null });
      showToast(t('toast.preCoolUpdated', { room: activeRoom, min: clamped }), 'success');
    } catch (error) {
      showToast(t('toast.preCoolUpdateError', { error: error.message }), 'error');
    } finally {
      setIsSavingPreCool(false);
    }
  };

  const [roomEnabledOverrides, setRoomEnabledOverrides] = useState({});
  const [isTogglingSchedule, setIsTogglingSchedule] = useState(false);

  const isScheduleEnabled = roomEnabledOverrides[activeRoom]
    ?? (activeRoomObj?.schedule_enabled !== undefined && activeRoomObj?.schedule_enabled !== null
      ? Boolean(activeRoomObj.schedule_enabled)
      : true);

  const handleToggleRoomSchedule = async () => {
    if (!isAdmin || !activeRoom || isTogglingSchedule) return;
    const nextEnabled = !isScheduleEnabled;
    setIsTogglingSchedule(true);
    try {
      const res = await authFetch(`/rooms/${encodeURIComponent(activeRoom)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schedule_enabled: nextEnabled }),
      });
      if (!res.ok) throw new Error('Failed to toggle room schedule');
      setRoomEnabledOverrides(prev => ({ ...prev, [activeRoom]: nextEnabled }));
      showToast(
        nextEnabled
          ? t('toast.scheduleResumed', { room: activeRoom })
          : t('toast.schedulePaused', { room: activeRoom }),
        'success'
      );
    } catch (error) {
      showToast(t('toast.scheduleToggleError', { error: error.message }), 'error');
    } finally {
      setIsTogglingSchedule(false);
    }
  };

  // --- Holiday Calendar State ---
  const [holidays, setHolidays] = useState([]);
  const [isHolidayModalOpen, setIsHolidayModalOpen] = useState(false);
  const [isSyncingHolidays, setIsSyncingHolidays] = useState(false);
  const [holidayForm, setHolidayForm] = useState({ start_date: '', end_date: '', name: '' });

  const fetchHolidays = async () => {
    try {
      const res = await authFetch('/holidays');
      if (res.ok) {
        const data = await res.json();
        setHolidays(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      console.error('Error fetching holidays:', err.message);
    }
  };

  useEffect(() => {
    let isMounted = true;
    authFetch('/holidays')
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (isMounted && Array.isArray(data)) setHolidays(data);
      })
      .catch(() => {});
    return () => { isMounted = false; };
  }, [refreshTrigger]);

  const handleAddHoliday = async (e) => {
    e.preventDefault();
    if (!isAdmin || !holidayForm.start_date || !holidayForm.name.trim()) return;
    const endDate = holidayForm.end_date || holidayForm.start_date;
    try {
      const res = await authFetch('/holidays', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          start_date: holidayForm.start_date,
          end_date: endDate,
          name: holidayForm.name.trim(),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to add holiday');
      }
      setHolidayForm({ start_date: '', end_date: '', name: '' });
      fetchHolidays();
      showToast(t('toast.holidayAdded'), 'success');
    } catch (error) {
      showToast(t('toast.holidayError', { error: error.message }), 'error');
    }
  };

  const handleDeleteHoliday = async (id) => {
    if (!isAdmin) return;
    try {
      const res = await authFetch(`/holidays/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete holiday');
      fetchHolidays();
      showToast(t('toast.holidayDeleted'), 'success');
    } catch (error) {
      showToast(t('toast.holidayError', { error: error.message }), 'error');
    }
  };

  const handleSyncThaiHolidays = async () => {
    if (!isAdmin || isSyncingHolidays) return;
    setIsSyncingHolidays(true);
    try {
      const year = new Date().getFullYear();
      const res = await authFetch(`/holidays/sync-th?year=${year}`, { method: 'POST' });
      if (!res.ok) throw new Error('Failed to sync Thai holidays');
      const data = await res.json();
      fetchHolidays();
      showToast(t('toast.holidaysSynced', { count: data.added, year: data.year }), 'success');
    } catch (error) {
      showToast(t('toast.holidayError', { error: error.message }), 'error');
    } finally {
      setIsSyncingHolidays(false);
    }
  };

  const fetchSchedules = async () => {
    try {
      const res = await authFetch('/schedules');
      if (res.ok) {
        const data = await res.json();
        setSchedules(Array.isArray(data) ? data : []);
      }
    } catch (error) {
      console.error("Error:", error.message);
    }
  };

  useEffect(() => {
    let isMounted = true;
    authFetch('/schedules')
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (isMounted && Array.isArray(data)) setSchedules(data);
      })
      .catch(err => console.error(err.message));
    return () => { isMounted = false; };
  }, [refreshTrigger]);

  useEffect(() => {
    const handleClickOutside = () => setActiveClassMenu(null);
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  const executeDelete = async () => {
    if (!deleteConfirmData || !isAdmin) return;
    try {
      const res = await authFetch(`/schedules/${deleteConfirmData.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error("Failed to delete from database");
      setDeleteConfirmData(null);
      showToast(t('toast.classRemoved'), "success");
      fetchSchedules();
    } catch (error) {
      showToast(t('toast.classDeleteError', { error: error.message }), "error");
    }
  };

  const handleUpdateSchedule = async (e) => {
    e.preventDefault();
    if (!isAdmin) return;
    setEditError('');
    if (editScheduleData.start_time >= editScheduleData.end_time) {
      setEditError(t('modals.addClass.errEndAfterStart'));
      return;
    }
    setIsSaving(true);
    const submitData = {
      room_id: editScheduleData.room_id,
      day_of_week: parseInt(editScheduleData.day_of_week, 10),
      start_time: `${editScheduleData.start_time}:00`,
      end_time: `${editScheduleData.end_time}:00`,
      subject_code: editScheduleData.subject_code,
      subject_name: editScheduleData.subject_name
    };
    try {
      const res = await authFetch(`/schedules/${editScheduleData.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(submitData)
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        const errMsg = Array.isArray(errData.detail) ? errData.detail[0] : errData.detail;
        throw new Error(errMsg || 'Failed to update schedule');
      }
      setEditScheduleData(null);
      fetchSchedules();
      showToast(t('toast.classUpdated'), "success");
    } catch (error) {
      setEditError(error.message);
      showToast(error.message, "error");
    } finally {
      setIsSaving(false);
    }
  };

  const calculatePosition = (start, end) => {
    const timeToFloat = (timeStr) => {
      const [h, m] = timeStr.split(':').map(Number);
      return h + (m / 60);
    };
    const s = timeToFloat(start);
    const e = timeToFloat(end);
    const leftPercent = Math.max(0, ((s - 8) / 10) * 100);
    const widthPercent = ((e - s) / 10) * 100;
    return { left: `${leftPercent}%`, width: `${widthPercent}%` };
  };

  const roomSchedules = useMemo(() => {
    return schedules.filter(s => s.room_id === activeRoom);
  }, [schedules, activeRoom]);

  const uniqueSubjects = useMemo(() => {
    const codes = roomSchedules.map(s => s.subject_code);
    return [...new Set(codes)].sort();
  }, [roomSchedules]);

  const getSubjectColor = (code) => {
    const index = uniqueSubjects.indexOf(code);
    if (index === -1) return PALETTE[0];
    return PALETTE[index % PALETTE.length];
  };

  const formatTimeForInput = (timeStr) => timeStr ? timeStr.substring(0, 5) : '';

  const getDeleteMessage = () => {
    if (!deleteConfirmData) return '';
    const dayName = t(`automation.days.${deleteConfirmData.day_of_week}`);
    const timeStr = `${formatTimeForInput(deleteConfirmData.start_time)} - ${formatTimeForInput(deleteConfirmData.end_time)}`;
    return t('modals.confirm.deleteClassMsg', {
      subject: deleteConfirmData.subject_code,
      day: dayName,
      time: timeStr,
    });
  };

  const openEditModal = (cls) => {
    setEditError('');
    setEditScheduleData({
      ...cls,
      start_time: formatTimeForInput(cls.start_time),
      end_time: formatTimeForInput(cls.end_time)
    });
    setActiveClassMenu(null);
  };

  return (
    <div className="bg-white p-4 sm:p-6 rounded-xl shadow-sm border border-slate-200 mt-4 sm:mt-6 relative">

      {isAdmin && (
        <ConfirmModal
          isOpen={!!deleteConfirmData}
          title={t('modals.confirm.deleteClassTitle')}
          message={getDeleteMessage()}
          onConfirm={executeDelete}
          onCancel={() => setDeleteConfirmData(null)}
        />
      )}

      {isHolidayModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-3 sm:p-4">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg flex flex-col max-h-[90dvh] overflow-hidden">
            <div className="flex justify-between items-center px-5 py-4 border-b border-slate-100 bg-slate-50 shrink-0">
              <div className="flex items-center gap-2">
                <CalendarOff size={18} className="text-rose-500" />
                <h3 className="text-base font-semibold text-slate-800">{t('automation.holidaysTitle')}</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsHolidayModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-600"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto flex-1 custom-scrollbar">
              {isAdmin && (
                <>
                  <div className="flex items-center justify-between gap-2 p-3 rounded-lg bg-indigo-50/70 border border-indigo-200/80">
                    <p className="text-xs text-indigo-800">{t('automation.syncThaiHint')}</p>
                    <button
                      type="button"
                      onClick={handleSyncThaiHolidays}
                      disabled={isSyncingHolidays}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shrink-0 disabled:opacity-50"
                    >
                      <Download size={13} />
                      {isSyncingHolidays ? t('common.saving') : t('automation.syncThaiBtn')}
                    </button>
                  </div>

                  <form onSubmit={handleAddHoliday} className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-500 mb-1">{t('automation.holidayStart')}</label>
                        <input
                          type="date"
                          required
                          value={holidayForm.start_date}
                          onChange={e => setHolidayForm(prev => ({
                            ...prev,
                            start_date: e.target.value,
                            end_date: prev.end_date && prev.end_date >= e.target.value ? prev.end_date : e.target.value,
                          }))}
                          className="w-full border border-slate-300 rounded-md px-2.5 py-1.5 text-sm bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-500 mb-1">{t('automation.holidayEnd')}</label>
                        <input
                          type="date"
                          required
                          min={holidayForm.start_date}
                          value={holidayForm.end_date}
                          onChange={e => setHolidayForm(prev => ({ ...prev, end_date: e.target.value }))}
                          className="w-full border border-slate-300 rounded-md px-2.5 py-1.5 text-sm bg-white"
                        />
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        placeholder={t('automation.holidayNamePlaceholder')}
                        value={holidayForm.name}
                        onChange={e => setHolidayForm(prev => ({ ...prev, name: e.target.value }))}
                        className="flex-1 border border-slate-300 rounded-md px-3 py-1.5 text-sm bg-white"
                      />
                      <button
                        type="submit"
                        className="px-4 py-1.5 rounded-md text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white shrink-0"
                      >
                        {t('common.add')}
                      </button>
                    </div>
                  </form>
                </>
              )}

              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                {holidays.length === 0 ? (
                  <p className="text-center py-6 text-sm text-slate-400">{t('automation.noHolidays')}</p>
                ) : (
                  holidays.map(h => (
                    <div key={h.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white hover:bg-slate-50">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-800 truncate">{h.name}</p>
                        <p className="text-xs text-slate-400 font-mono">
                          {h.start_date === h.end_date ? h.start_date : `${h.start_date} → ${h.end_date}`}
                        </p>
                      </div>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => handleDeleteHoliday(h.id)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md shrink-0"
                          title={t('common.delete')}
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {isAdmin && editScheduleData && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-3 sm:p-4">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md flex flex-col max-h-[92dvh] sm:max-h-[90dvh] overflow-hidden">
            <div className="flex justify-between items-center px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-100 bg-slate-50 shrink-0">
              <h3 className="text-base sm:text-lg font-semibold text-slate-800">{t('modals.addClass.editTitle')}</h3>
              <button
                type="button"
                onClick={() => setEditScheduleData(null)}
                aria-label={t('common.close')}
                className="p-1 -mr-1 rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleUpdateSchedule} className="flex flex-col flex-1 min-h-0 overflow-hidden">
              <div className="p-4 sm:p-6 space-y-4 overflow-y-auto flex-1 min-h-0 custom-scrollbar">
                {editError && (
                  <div className="bg-red-50 text-red-600 p-3 rounded-md text-sm flex items-start gap-2 border border-red-100">
                    <AlertCircle size={16} className="mt-0.5 shrink-0" />
                    <span>{editError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-500 mb-1">{t('common.room')}</label>
                    <select
                      className="w-full border-slate-300 rounded-md shadow-sm text-sm p-2 bg-slate-50 border outline-none focus:ring-2 focus:ring-blue-100"
                      value={editScheduleData.room_id}
                      onChange={e => setEditScheduleData({ ...editScheduleData, room_id: e.target.value })}
                      required
                    >
                      {roomsList.map(r => <option key={r.room_id} value={r.room_id}>{r.room_id}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-500 mb-1">{t('modals.addClass.day')}</label>
                    <select
                      className="w-full border-slate-300 rounded-md shadow-sm text-sm p-2 bg-slate-50 border outline-none focus:ring-2 focus:ring-blue-100"
                      value={editScheduleData.day_of_week}
                      onChange={e => setEditScheduleData({ ...editScheduleData, day_of_week: e.target.value })}
                      required
                    >
                      {DAY_IDS.map(id => <option key={id} value={id}>{t(`automation.days.${id}`)}</option>)}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-500 mb-1">{t('modals.addClass.startTime')}</label>
                    <input
                      type="time"
                      required
                      className="w-full border-slate-300 rounded-md shadow-sm text-sm p-2 border outline-none focus:ring-2 focus:ring-blue-100"
                      value={editScheduleData.start_time}
                      onChange={e => setEditScheduleData({ ...editScheduleData, start_time: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-500 mb-1">{t('modals.addClass.endTime')}</label>
                    <input
                      type="time"
                      required
                      className="w-full border-slate-300 rounded-md shadow-sm text-sm p-2 border outline-none focus:ring-2 focus:ring-blue-100"
                      value={editScheduleData.end_time}
                      onChange={e => setEditScheduleData({ ...editScheduleData, end_time: e.target.value })}
                    />
                  </div>
                </div>

                <div className="space-y-3 sm:space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-500 mb-1">{t('modals.addClass.subjectCode')}</label>
                    <input
                      type="text"
                      required
                      className="w-full border-slate-300 rounded-md shadow-sm text-sm p-2 border outline-none focus:ring-2 focus:ring-blue-100 uppercase"
                      value={editScheduleData.subject_code}
                      onChange={e => setEditScheduleData({ ...editScheduleData, subject_code: e.target.value.toUpperCase() })}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-500 mb-1">{t('modals.addClass.subjectName')}</label>
                    <input
                      type="text"
                      required
                      className="w-full border-slate-300 rounded-md shadow-sm text-sm p-2 border outline-none focus:ring-2 focus:ring-blue-100 uppercase"
                      value={editScheduleData.subject_name}
                      onChange={e => setEditScheduleData({ ...editScheduleData, subject_name: e.target.value.toUpperCase() })}
                    />
                  </div>
                </div>
              </div>

              <div className="px-4 sm:px-6 py-3 sm:py-4 border-t border-slate-100 bg-slate-50 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 sm:gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => setEditScheduleData(null)}
                  disabled={isSaving}
                  className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-slate-600 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors disabled:opacity-50"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-sm transition-colors flex items-center justify-center disabled:opacity-50"
                >
                  {isSaving ? t('modals.addClass.updating') : t('modals.addClass.updateClass')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 mb-5 sm:mb-6">
        <h2 className="text-lg sm:text-xl font-bold text-slate-800 flex items-center gap-2">
          <div className="bg-blue-600 p-1.5 rounded-lg text-white shadow-sm shrink-0">
            <Calendar size={18} />
          </div>
          {t('automation.timetableView')}
        </h2>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto">
          <select
            value={activeRoom}
            onChange={(e) => {
              setSelectedRoom(e.target.value);
              setPreCoolDraft({ roomId: '', value: null });
            }}
            className="w-full sm:w-auto text-sm border border-slate-300 rounded-md shadow-sm bg-slate-50 focus:ring focus:ring-blue-200 px-3 py-2 outline-none font-medium"
          >
            {roomsList.length === 0 && <option value="">{t('automation.noRooms')}</option>}
            {roomsList.map(r => (
              <option key={r.room_id} value={r.room_id}>{r.room_name || `${t('common.room')} ${r.room_id}`}</option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setIsHolidayModalOpen(true)}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md text-sm font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 shadow-sm transition-colors"
          >
            <CalendarOff size={15} className="text-rose-500" />
            <span>{t('automation.holidaysBtn')}</span>
            {holidays.length > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] font-bold rounded-full bg-rose-50 text-rose-600 border border-rose-200">
                {holidays.length}
              </span>
            )}
          </button>

          {activeRoom && isAdmin && (
            <button
              type="button"
              onClick={handleToggleRoomSchedule}
              disabled={isTogglingSchedule}
              className={`w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md text-sm font-medium border shadow-sm transition-colors disabled:opacity-50 ${
                isScheduleEnabled
                  ? 'border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-700'
                  : 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700'
              }`}
            >
              {isScheduleEnabled ? <PauseCircle size={15} /> : <PlayCircle size={15} />}
              <span>{isScheduleEnabled ? t('automation.pauseSchedule') : t('automation.resumeSchedule')}</span>
            </button>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={onAddClick}
              className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-md text-sm font-medium shadow-sm transition-colors text-center"
            >
              {t('automation.addClass')}
            </button>
          )}
        </div>
      </div>

      {activeRoom && !isScheduleEnabled && (
        <div className="mb-3 px-3.5 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs font-medium text-amber-800">
          {t('automation.schedulePausedBanner', { room: activeRoom })}
        </div>
      )}

      {/* Room Pre-cool Bar */}
      {activeRoom && (
        <form
          onSubmit={handleSavePreCool}
          className="mb-4 sm:mb-5 px-3.5 py-2.5 rounded-lg bg-sky-50/70 border border-sky-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
        >
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <div className="p-1.5 rounded-md bg-sky-100 text-sky-600 shrink-0 mt-0.5 sm:mt-0">
              <Wind size={15} />
            </div>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-semibold text-slate-700">
                {t('automation.preCoolLabel')}
              </p>
              <p className="text-[11px] text-slate-500">
                {t('automation.preCoolHint')}
              </p>
            </div>
          </div>

          {isAdmin ? (
            <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
              <input
                type="number"
                min="0"
                max="60"
                value={preCoolInput}
                onChange={(e) => setPreCoolDraft({ roomId: activeRoom, value: e.target.value })}
                className="w-20 border border-slate-300 rounded-md px-2.5 py-1.5 text-sm text-center font-semibold bg-white outline-none focus:ring-2 focus:ring-sky-200"
              />
              <span className="text-xs font-medium text-slate-600">{t('automation.minutesUnit')}</span>
              <button
                type="submit"
                disabled={isSavingPreCool || !isPreCoolDirty}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-sky-600 hover:bg-sky-700 text-white shadow-sm transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Save size={13} />
                {isSavingPreCool ? t('common.saving') : t('common.save')}
              </button>
            </div>
          ) : (
            <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-semibold bg-white text-sky-700 border border-sky-200 shrink-0 self-start sm:self-center">
              {savedPreCool > 0
                ? t('automation.preCoolReadOnly', { min: savedPreCool })
                : t('automation.preCoolOnTime')}
            </span>
          )}
        </form>
      )}

      {/* Mobile Agenda View (< md) */}
      <div className="md:hidden space-y-3">
        {roomSchedules.length === 0 ? (
          <div className="text-center py-8 px-4 border-2 border-dashed border-slate-200 rounded-lg bg-slate-50 text-sm text-slate-400">
            {t('automation.noClasses')}
          </div>
        ) : (
          DAY_IDS.map((dayId) => {
            const dayClasses = roomSchedules
              .filter(s => s.day_of_week === dayId)
              .sort((a, b) => (a.start_time || '').localeCompare(b.start_time || ''));

            if (dayClasses.length === 0) return null;

            return (
              <div key={`m-day-${dayId}`} className="border border-slate-200 rounded-lg overflow-hidden bg-white">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-700">{t(`automation.days.${dayId}`)}</span>
                  <span className="text-[11px] text-slate-400">
                    {t('automation.classesCount', { count: dayClasses.length, es: dayClasses.length > 1 ? 'es' : '' })}
                  </span>
                </div>
                <div className="divide-y divide-slate-100">
                  {dayClasses.map((cls) => {
                    const colorClass = getSubjectColor(cls.subject_code);
                    return (
                      <div key={`m-cls-${cls.id}`} className="p-3.5 flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div className={`w-1.5 self-stretch rounded-full shrink-0 ${colorClass}`} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                              <Clock size={12} className="shrink-0" />
                              <span>{formatTimeForInput(cls.start_time)} - {formatTimeForInput(cls.end_time)}</span>
                            </div>
                            <p className="text-sm font-bold text-slate-800 mt-0.5 truncate">{cls.subject_code}</p>
                            <p className="text-xs text-slate-500 wrap-break-words">{cls.subject_name}</p>
                          </div>
                        </div>

                        {isAdmin && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => openEditModal(cls)}
                              className="p-1.5 text-slate-500 bg-slate-50 hover:bg-blue-50 hover:text-blue-600 rounded-md transition-colors"
                              title={t('common.edit')}
                            >
                              <Edit3 size={15} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteConfirmData(cls)}
                              className="p-1.5 text-slate-500 bg-slate-50 hover:bg-red-50 hover:text-red-600 rounded-md transition-colors"
                              title={t('common.delete')}
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Desktop Timeline View (>= md) */}
      <div className="hidden md:block border border-slate-200 rounded-lg overflow-x-auto bg-slate-50">
        <div className="min-w-170">
          <div className="flex pl-24 border-b border-slate-200 bg-white">
            <div className="relative w-full h-10">
              {HOURS.map((hour, i) => (
                <div
                  key={hour}
                  className={`absolute text-xs text-slate-500 font-medium bottom-2 ${
                    i === 0 ? 'translate-x-0' : i === HOURS.length - 1 ? '-translate-x-full' : '-translate-x-1/2'
                  }`}
                  style={{ left: `${(i / 10) * 100}%` }}
                >
                  {hour.toString().padStart(2, '0')}:00
                </div>
              ))}
            </div>
          </div>

          {DAY_IDS.map((dayId, dayIdx) => {
            const dayClasses = roomSchedules.filter(s => s.day_of_week === dayId);
            const isFirstRow = dayIdx === 0;

            return (
              <div key={dayId} className="flex border-b border-slate-200 last:border-b-0 min-h-15 bg-white group/row hover:bg-slate-50 transition-colors">
                <div className="w-24 shrink-0 flex items-center justify-center border-r border-slate-200 font-medium text-slate-700 text-sm">
                  {t(`automation.daysShort.${dayId}`)}
                </div>

                <div className="relative w-full py-2">
                  {HOURS.map((_, i) => (
                    <div key={i} className="absolute top-0 bottom-0 border-l border-dashed border-slate-200" style={{ left: `${(i / 10) * 100}%` }} />
                  ))}

                  {dayClasses.map((cls) => {
                    const style = calculatePosition(cls.start_time, cls.end_time);
                    const colorClass = getSubjectColor(cls.subject_code);

                    return (
                      <div
                        key={cls.id}
                        className={`absolute top-1 bottom-1 rounded-md shadow-sm text-white px-2 py-1 text-xs ${colorClass} ${isAdmin ? 'hover:ring-2 hover:ring-offset-1 hover:ring-slate-300 cursor-pointer' : 'cursor-default'} transition-all flex flex-col justify-center`}
                        style={{ left: style.left, width: style.width }}
                        title={`${cls.start_time.substring(0, 5)} - ${cls.end_time.substring(0, 5)}\n${cls.subject_code} ${cls.subject_name}`}
                        onClick={(e) => {
                          if (!isAdmin) return;
                          e.stopPropagation();
                          setActiveClassMenu(activeClassMenu === cls.id ? null : cls.id);
                        }}
                      >
                        <div className="font-semibold truncate">{cls.subject_code}</div>
                        <div className="truncate opacity-90">{cls.subject_name}</div>

                        {isAdmin && activeClassMenu === cls.id && (
                          <div
                            className={`absolute z-50 left-1/2 -translate-x-1/2 bg-slate-800 text-white shadow-xl rounded-md p-1 flex items-center gap-1 cursor-default min-w-max ${
                              isFirstRow ? 'top-full mt-2' : 'bottom-full mb-2'
                            }`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditModal(cls);
                              }}
                              className="hover:bg-slate-700 text-slate-100 hover:text-white px-2 py-1.5 rounded transition-colors flex items-center gap-1.5 text-xs font-medium"
                            >
                              <Edit3 size={14} /> <span>{t('common.edit')}</span>
                            </button>
                            <div className="w-px h-4 bg-slate-600"></div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDeleteConfirmData(cls);
                                setActiveClassMenu(null);
                              }}
                              className="hover:bg-rose-500 text-rose-300 hover:text-white px-2 py-1.5 rounded transition-colors flex items-center gap-1.5 text-xs font-medium"
                            >
                              <Trash2 size={14} /> <span>{t('common.delete')}</span>
                            </button>

                            <div
                              className={`absolute left-1/2 -translate-x-1/2 w-2.5 h-2.5 bg-slate-800 rotate-45 ${
                                isFirstRow ? '-top-1' : '-bottom-1'
                              }`}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
