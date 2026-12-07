import { Trash2, AlertTriangle } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';

export default function ConfirmModal({ isOpen, title, message, onConfirm, onCancel, type = 'danger', confirmText }) {
  const { t } = useLanguage();

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-100 p-4">
      <div className="bg-white border border-slate-200 shadow-xl rounded-xl p-5 sm:p-6 max-w-sm w-full max-h-[90dvh] overflow-y-auto text-center animate-in fade-in zoom-in duration-200">
        <div className={`mx-auto w-12 h-12 rounded-full flex items-center justify-center mb-4 ${type === 'danger' ? 'bg-red-100 text-red-600' : 'bg-orange-100 text-orange-600'}`}>
          {type === 'danger' ? <Trash2 size={24} /> : <AlertTriangle size={24} />}
        </div>
        <h3 className="text-base sm:text-lg font-bold text-slate-800 mb-2">{title}</h3>
        <p className="text-sm text-slate-500 mb-6 whitespace-pre-line wrap-break-words">{message}</p>
        <div className="flex flex-col-reverse sm:flex-row gap-2 sm:gap-3 sm:justify-center">
          <button
            type="button"
            onClick={onCancel}
            className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-slate-600 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg transition-colors"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`w-full sm:w-auto px-4 py-2 text-sm font-medium text-white rounded-lg shadow-sm transition-colors ${type === 'danger' ? 'bg-red-600 hover:bg-red-700' : 'bg-orange-600 hover:bg-orange-700'}`}
          >
            {confirmText || t('common.yesDelete')}
          </button>
        </div>
      </div>
    </div>
  );
}
