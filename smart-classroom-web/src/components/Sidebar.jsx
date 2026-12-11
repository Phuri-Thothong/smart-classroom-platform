import { useEffect } from 'react';
import {
  LayoutDashboard, Server, Clock, Users, Package, Zap, LogOut,
  Shield, Eye, Code2, KeyRound, X
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';

export default function Sidebar({
  activeTab,
  setActiveTab,
  isOpen = false,
  onClose,
  onOpenChangePassword,
}) {
  const { user, isAdmin, isDeveloper, logout } = useAuth();
  const { t } = useLanguage();

  const navTabs = isAdmin
    ? ['dashboard', 'gateways', 'automation', 'users']
    : isDeveloper
      ? ['dashboard', 'gateways', 'automation', 'firmware']
      : ['dashboard', 'gateways', 'automation'];

  // ปิด Drawer เมื่อกดปุ่ม Esc
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const handleSelectTab = (tab) => {
    setActiveTab(tab);
    onClose?.();
  };

  const renderTabIcon = (tab) => {
    if (tab === 'dashboard') return <LayoutDashboard className="mr-3 shrink-0" size={20} />;
    if (tab === 'gateways') return <Server className="mr-3 shrink-0" size={20} />;
    if (tab === 'automation') return <Clock className="mr-3 shrink-0" size={20} />;
    if (tab === 'firmware') return <Package className="mr-3 shrink-0" size={20} />;
    return <Users className="mr-3 shrink-0" size={20} />;
  };

  const roleBadgeClass = isAdmin
    ? 'bg-blue-500/20 text-blue-300'
    : isDeveloper
      ? 'bg-indigo-500/20 text-indigo-300'
      : 'bg-slate-600 text-slate-200';

  return (
    <>
      {/* Backdrop สำหรับจอมือถือ/แท็บเล็ต */}
      <div
        onClick={() => onClose?.()}
        aria-hidden="true"
        className={`fixed inset-0 bg-slate-900/50 backdrop-blur-[1px] z-30 lg:hidden transition-opacity duration-200 ${
          isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      />

      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-slate-800 text-slate-100 flex flex-col shadow-xl shrink-0 transform transition-transform duration-200 ease-out lg:static lg:translate-x-0 lg:z-20 ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-14 sm:h-16 flex items-center justify-between px-5 sm:px-6 border-b border-slate-700 shrink-0">
          <div className="flex items-center">
            <Zap className="text-blue-400 mr-3 shrink-0" size={24} />
            <h1 className="text-lg font-bold">Smart Class</h1>
          </div>
          <button
            type="button"
            onClick={() => onClose?.()}
            aria-label="Close navigation menu"
            className="lg:hidden p-1.5 -mr-1.5 rounded-lg text-slate-400 hover:bg-slate-700 hover:text-white transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 sm:py-6 px-3 space-y-2">
          {navTabs.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => handleSelectTab(tab)}
              className={`w-full flex items-center px-4 py-3 rounded-lg transition-colors ${
                activeTab === tab
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:bg-slate-700 hover:text-white'
              }`}
            >
              {renderTabIcon(tab)}
              <span className="font-medium">{t(`nav.${tab}`)}</span>
            </button>
          ))}
        </nav>

        {user && (
          <div className="p-3 sm:p-4 border-t border-slate-700 bg-slate-800/80 shrink-0 space-y-2">
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white truncate">{user.full_name || user.username}</p>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <span className="text-xs text-slate-400 font-mono truncate">@{user.username}</span>
                  <span className={`inline-flex items-center gap-0.5 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded shrink-0 ${roleBadgeClass}`}>
                    {isAdmin ? <Shield size={10} /> : isDeveloper ? <Code2 size={10} /> : <Eye size={10} />}
                    {user.role}
                  </span>
                </div>
              </div>
            </div>

            {onOpenChangePassword && (
              <button
                type="button"
                onClick={() => {
                  onClose?.();
                  onOpenChangePassword();
                }}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-medium bg-slate-700/50 hover:bg-slate-700 text-slate-200 hover:text-white transition-colors"
              >
                <KeyRound size={14} />
                {t('nav.changePassword')}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                onClose?.();
                logout();
              }}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-medium bg-slate-700/70 hover:bg-red-600/90 text-slate-200 hover:text-white transition-colors"
            >
              <LogOut size={14} />
              {t('nav.signOut')}
            </button>
          </div>
        )}
      </aside>
    </>
  );
}
