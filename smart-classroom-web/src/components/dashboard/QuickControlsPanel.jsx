import { useState } from 'react';
import { Power, ChevronDown, Lightbulb, Wind, Activity } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';

function renderControllerIcon(type) {
  if (!type) return <Activity size={18} />;
  if (type.includes('light')) return <Lightbulb size={18} />;
  if (type.includes('air')) return <Wind size={18} />;
  return <Activity size={18} />;
}

export default function QuickControlsPanel({ controllersByRoom, isAdmin, onToggle }) {
  const { t } = useLanguage();
  const [expandedRooms, setExpandedRooms] = useState(() => {
    const firstRoom = Object.keys(controllersByRoom || {})[0];
    return firstRoom ? [firstRoom] : [];
  });

  const entries = Object.entries(controllersByRoom || {});
  if (entries.length === 0) return null;

  const toggleRoomCollapse = (room) => {
    setExpandedRooms(prev =>
      prev.includes(room) ? prev.filter(r => r !== room) : [...prev, room]
    );
  };

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-6">
      <div className="flex items-center gap-2 mb-4 sm:mb-5">
        <div className="bg-blue-100 p-1.5 rounded-lg text-blue-600">
          <Power size={18} />
        </div>
        <h3 className="text-base sm:text-lg font-semibold text-slate-800">{t('dashboard.quickControls')}</h3>
      </div>

      <div className="space-y-3 sm:space-y-4">
        {entries.map(([room, devicesInRoom]) => {
          const isExpanded = expandedRooms.includes(room);
          return (
            <div key={room} className="bg-slate-50/50 rounded-xl border border-slate-100 overflow-hidden">
              <div
                onClick={() => toggleRoomCollapse(room)}
                className="p-3.5 sm:p-4 flex items-center justify-between cursor-pointer hover:bg-slate-100/50 transition-colors"
              >
                <h4 className="text-sm font-bold text-slate-700 flex items-center gap-2 min-w-0">
                  <div className={`w-2 h-2 rounded-full shrink-0 ${isExpanded ? 'bg-blue-500' : 'bg-slate-400'}`}></div>
                  <span className="truncate">{t('common.room')}: {room === 'Unassigned' ? t('dashboard.unassigned') : room}</span>
                  <span className="text-xs font-normal text-slate-500 shrink-0">({t('dashboard.devicesCount', { count: devicesInRoom.length })})</span>
                </h4>
                <ChevronDown size={18} className={`text-slate-400 shrink-0 transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`} />
              </div>

              <div className={`transition-all duration-300 ease-in-out ${isExpanded ? 'max-h-[2000px] opacity-100 p-3 sm:p-4 pt-0' : 'max-h-0 opacity-0 overflow-hidden'}`}>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
                  {devicesInRoom.map(device => {
                    const isOn = device.device_state === 'ON';
                    const isOffline = device.status === 'offline';

                    return (
                      <div key={`ctrl-${device.node_id}`} className={`border rounded-xl p-3.5 sm:p-4 flex flex-col justify-between transition-colors bg-white ${isOn && !isOffline ? 'border-blue-300 shadow-sm ring-1 ring-blue-100' : 'border-slate-200'} ${isOffline ? 'opacity-60 grayscale' : ''}`}>
                        <div className="flex justify-between items-start mb-3">
                          <div className={`p-2 rounded-lg ${isOn && !isOffline ? 'bg-blue-600 text-white shadow-sm' : 'bg-slate-100 text-slate-500'}`}>
                            {renderControllerIcon(device.device_type)}
                          </div>
                          <button
                            type="button"
                            onClick={() => onToggle(device.node_id, isOn)}
                            disabled={isOffline || !isAdmin}
                            title={!isAdmin ? t('dashboard.adminRequiredControl') : undefined}
                            className={`w-11 h-6 rounded-full relative flex items-center transition-colors duration-300 focus:outline-none ${isOn && !isOffline ? 'bg-blue-600' : 'bg-slate-300'} ${isOffline || !isAdmin ? 'cursor-not-allowed opacity-70' : ''}`}
                          >
                            <div className={`w-4 h-4 bg-white rounded-full shadow-md transform transition-transform duration-300 ${isOn && !isOffline ? 'translate-x-6' : 'translate-x-1'}`}></div>
                          </button>
                        </div>
                        <div>
                          <p className="font-semibold text-slate-800 text-sm truncate">{device.device_name || device.node_id}</p>
                          <div className="flex justify-between items-center mt-1 gap-2">
                            <span className="text-xs text-slate-400 font-mono truncate">{device.node_id.substring(0, 8)}</span>
                            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${isOn && !isOffline ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-600'}`}>
                              {isOffline ? t('common.offline').toUpperCase() : isOn ? t('dashboard.on') : t('dashboard.off')}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
