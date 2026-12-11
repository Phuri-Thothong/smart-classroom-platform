import { useState } from 'react';
import { X, AlertCircle, Plus, Trash2 } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { authFetch } from '../utils/api';

const DAY_IDS = ['2', '3', '4', '5', '6', '7', '1'];

export default function AddClassModal({ isOpen, onClose, onSave, roomsList }) {
  const { t } = useLanguage();
  const [roomId, setRoomId] = useState('');
  const [subjectCode, setSubjectCode] = useState('');
  const [subjectName, setSubjectName] = useState('');
  const [schedules, setSchedules] = useState([
    { id: 'row-1', day: '2', start_time: '08:00', end_time: '09:50' }
  ]);
  const [errorMessages, setErrorMessages] = useState([]);
  const [isSaving, setIsSaving] = useState(false);

  const activeRoomId = roomId || (roomsList.length > 0 ? roomsList[0].room_id : '');

  if (!isOpen) return null;

  const handleClose = () => {
    setRoomId('');
    setSubjectCode('');
    setSubjectName('');
    setSchedules([{ id: 'row-1', day: '2', start_time: '08:00', end_time: '09:50' }]);
    setErrorMessages([]);
    onClose();
  };

  const addScheduleRow = () => {
    setSchedules([...schedules, { id: `row-${Date.now()}`, day: '2', start_time: '08:00', end_time: '09:50' }]);
  };

  const removeScheduleRow = (id) => {
    if (schedules.length > 1) {
      setSchedules(schedules.filter(s => s.id !== id));
    }
  };

  const updateSchedule = (id, field, value) => {
    setSchedules(schedules.map(s => s.id === id ? { ...s, [field]: value } : s));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMessages([]);
    const collectedErrors = [];

    if (schedules.length === 0) {
      setErrorMessages([t('modals.addClass.errNoSchedule')]);
      return;
    }

    for (const s of schedules) {
      if (s.start_time >= s.end_time) {
        setErrorMessages([t('modals.addClass.errEndAfterStart')]);
        return;
      }
    }

    setIsSaving(true);
    let hasError = false;
    for (const s of schedules) {
      const submitData = {
        room_id: activeRoomId,
        day_of_week: parseInt(s.day, 10),
        start_time: `${s.start_time}:00`,
        end_time: `${s.end_time}:00`,
        subject_code: subjectCode,
        subject_name: subjectName
      };

      try {
        const res = await authFetch('/schedules', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(submitData)
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          const dayName = t(`automation.days.${s.day}`);
          if (Array.isArray(errData.detail)) {
            errData.detail.forEach(errDetail => {
              collectedErrors.push(`${dayName}: ${t('modals.addClass.errTimeConflict')} ${errDetail}`);
            });
          } else {
            collectedErrors.push(`${dayName}: ${errData.detail || 'Failed to save'}`);
          }
          hasError = true;
        }
      } catch (error) {
        collectedErrors.push(`Network Error: ${error.message}`);
        hasError = true;
      }
    }

    setIsSaving(false);

    if (hasError) {
      setErrorMessages(collectedErrors);
    } else {
      handleClose();
      onSave();
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-3 sm:p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[92dvh] sm:max-h-[90dvh]">
        <div className="flex justify-between items-center px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-100 bg-slate-50 shrink-0">
          <h3 className="text-base sm:text-lg font-semibold text-slate-800">{t('modals.addClass.title')}</h3>
          <button
            type="button"
            onClick={handleClose}
            aria-label={t('common.close')}
            className="p-1 -mr-1 rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto flex-1 min-h-0 custom-scrollbar">
          <form id="addClassForm" onSubmit={handleSubmit} className="space-y-5 sm:space-y-6">
            {errorMessages.length > 0 && (
              <div className="bg-red-50 text-red-600 p-3 rounded-md text-sm border border-red-100">
                {errorMessages.map((msg, idx) => (
                  <div key={idx} className="flex items-start gap-2 mb-1 last:mb-0">
                    <AlertCircle size={16} className="mt-0.5 shrink-0" />
                    <span className="wrap-break-words">{msg}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 p-3.5 sm:p-4 bg-slate-50 border border-slate-200 rounded-lg">
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">{t('common.room')}</label>
                <select
                  className="w-full border-slate-300 rounded-md shadow-sm text-sm p-2 bg-white border outline-none focus:ring-2 focus:ring-blue-100"
                  value={activeRoomId}
                  onChange={e => setRoomId(e.target.value)}
                  required
                >
                  {roomsList.map(r => <option key={r.room_id} value={r.room_id}>{r.room_id}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">{t('modals.addClass.subjectCode')}</label>
                <input
                  type="text"
                  placeholder={t('modals.addClass.subjectCodePlaceholder')}
                  required
                  className="w-full border-slate-300 rounded-md shadow-sm text-sm p-2 bg-white border outline-none focus:ring-2 focus:ring-blue-100 uppercase"
                  value={subjectCode}
                  onChange={e => setSubjectCode(e.target.value.toUpperCase())}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">{t('modals.addClass.subjectName')}</label>
                <input
                  type="text"
                  placeholder={t('modals.addClass.subjectNamePlaceholder')}
                  required
                  className="w-full border-slate-300 rounded-md shadow-sm text-sm p-2 bg-white border outline-none focus:ring-2 focus:ring-blue-100 uppercase"
                  value={subjectName}
                  onChange={e => setSubjectName(e.target.value.toUpperCase())}
                />
              </div>
            </div>

            <div>
              <div className="flex justify-between items-center mb-3 gap-2">
                <label className="block text-sm font-medium text-slate-700">{t('modals.addClass.classSchedules')}</label>
                <button
                  type="button"
                  onClick={addScheduleRow}
                  className="flex items-center text-xs font-medium text-blue-600 hover:text-blue-700 bg-blue-50/70 hover:bg-blue-100 px-2.5 py-1.5 rounded-md transition-colors shrink-0"
                >
                  <Plus size={14} className="mr-1" /> {t('modals.addClass.addTime')}
                </button>
              </div>

              <div className="space-y-3">
                {schedules.map((schedule) => (
                  <div
                    key={schedule.id}
                    className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3 p-3 border border-slate-200 rounded-lg bg-white relative group"
                  >
                    <div className="col-span-2 sm:col-span-1">
                      <label className="block text-[10px] font-medium text-slate-400 mb-1 uppercase tracking-wider">{t('modals.addClass.day')}</label>
                      <select
                        className="w-full border border-slate-200 rounded-md text-sm p-2 sm:p-1.5 outline-none focus:ring-2 focus:ring-blue-100 bg-slate-50"
                        value={schedule.day}
                        onChange={e => updateSchedule(schedule.id, 'day', e.target.value)}
                        required
                      >
                        {DAY_IDS.map(id => <option key={id} value={id}>{t(`automation.days.${id}`)}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-slate-400 mb-1 uppercase tracking-wider">{t('modals.addClass.startTime')}</label>
                      <input
                        type="time"
                        required
                        className="w-full border border-slate-200 rounded-md text-sm p-2 sm:p-1.5 outline-none focus:ring-2 focus:ring-blue-100 bg-slate-50"
                        value={schedule.start_time}
                        onChange={e => updateSchedule(schedule.id, 'start_time', e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-slate-400 mb-1 uppercase tracking-wider">{t('modals.addClass.endTime')}</label>
                      <input
                        type="time"
                        required
                        className="w-full border border-slate-200 rounded-md text-sm p-2 sm:p-1.5 outline-none focus:ring-2 focus:ring-blue-100 bg-slate-50"
                        value={schedule.end_time}
                        onChange={e => updateSchedule(schedule.id, 'end_time', e.target.value)}
                      />
                    </div>

                    {schedules.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeScheduleRow(schedule.id)}
                        className="absolute -right-2 -top-2 bg-red-100 text-red-600 p-1.5 rounded-full opacity-100 sm:opacity-0 sm:group-hover:opacity-100 hover:bg-red-200 transition-all shadow-sm"
                        title={t('common.delete')}
                        aria-label="Remove schedule row"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </form>
        </div>

        <div className="px-4 sm:px-6 py-3 sm:py-4 border-t border-slate-100 bg-slate-50 shrink-0 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 sm:gap-3">
          <button
            type="button"
            onClick={handleClose}
            disabled={isSaving}
            className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-slate-600 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors disabled:opacity-50"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            form="addClassForm"
            disabled={isSaving}
            className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-sm transition-colors flex items-center justify-center disabled:opacity-50"
          >
            {isSaving ? t('common.saving') : t('modals.addClass.saveClass')}
          </button>
        </div>
      </div>
    </div>
  );
}
