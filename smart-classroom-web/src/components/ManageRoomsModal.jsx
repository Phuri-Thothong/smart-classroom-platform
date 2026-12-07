import { X, Trash2, AlertTriangle } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';

export default function ManageRoomsModal({ isOpen, onClose, roomsList, onDeleteRoom }) {
  const { t } = useLanguage();

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-3 sm:p-4">
      <div className="bg-white rounded-xl shadow-lg w-full max-w-md overflow-hidden flex flex-col max-h-[85dvh] sm:max-h-[80dvh]">
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50 shrink-0">
          <h3 className="text-base sm:text-lg font-semibold text-slate-800">{t('modals.manageRooms.title')}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="p-1 -mr-1 rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto flex-1 min-h-0 custom-scrollbar">
          {roomsList.length === 0 ? (
            <p className="text-center text-slate-500 text-sm py-4">{t('modals.manageRooms.noRooms')}</p>
          ) : (
            <div className="space-y-2.5 sm:space-y-3">
              {roomsList.map(room => (
                <div
                  key={room.room_id}
                  className="flex items-center justify-between gap-3 p-3 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-slate-800 text-sm truncate">{room.room_name}</p>
                    <p className="text-xs text-slate-500 font-mono truncate">ID: {room.room_id}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDeleteRoom(room.room_id)}
                    className="p-2 text-slate-400 hover:bg-red-50 hover:text-red-600 rounded-md transition-colors shrink-0"
                    title={t('modals.manageRooms.deleteRoom')}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="mt-4 p-3 bg-yellow-50 border border-yellow-100 rounded-lg flex items-start text-yellow-700 text-xs leading-relaxed">
            <AlertTriangle size={14} className="mr-2 mt-0.5 shrink-0" />
            <p>{t('modals.manageRooms.warning')}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
