import { useState, useEffect } from 'react';
import { Settings, Trash2, Power, Plus, Activity, X } from 'lucide-react';
import ConfirmModal from './ConfirmModal';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import { authFetch } from '../utils/api';

const SENSOR_UNITS = {
  temperature: '°C',
  humidity: '%',
  light_lux: 'lx',
  power_usage_watts: 'W',
};

const getNodeGpioConfig = (node) => {
  if (!node?.capabilities) return {};
  try {
    const caps = typeof node.capabilities === 'string'
      ? JSON.parse(node.capabilities)
      : node.capabilities;
    return caps?.gpio_config || {};
  } catch {
    return {};
  }
};

export default function RuleManager({ devices }) {
  const { showToast } = useToast();
  const { isAdmin } = useAuth();
  const { t } = useLanguage();

  const [rules, setRules] = useState([]);
  const [isAdding, setIsAdding] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [formData, setFormData] = useState({
    name: '', sensor_node_id: '', sensor_key: '',
    condition_operator: '>', condition_value: '',
    target_node_id: '', action: 'ON'
  });

  const fetchRules = async () => {
    try {
      const res = await authFetch('/rules');
      if (res.ok) {
        const data = await res.json();
        setRules(Array.isArray(data) ? data : []);
      }
    } catch (error) {
      console.error("Error fetching rules:", error.message);
    }
  };

  useEffect(() => {
    let isMounted = true;
    authFetch('/rules')
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (isMounted && Array.isArray(data)) setRules(data);
      })
      .catch(err => console.error("Error:", err.message));

    return () => { isMounted = false; };
  }, []);

  const approvedDevices = devices.filter(d => d.status !== 'pending' && d.status !== 'rejected');
  const triggerNodes = approvedDevices.filter(d =>
    d.device_type === 'occupancy' ||
    d.device_type === 'energy_node' ||
    d.device_type === 'multi_sensor'
  );
  const controllers = approvedDevices.filter(d => d.device_type === 'lighting' || d.device_type === 'air_control');

  const getSensorKeyOptions = (sensorNode) => {
    if (!sensorNode) return [];
    if (sensorNode.device_type === 'occupancy') {
      return [{ value: 'occupancy', label: t('automation.keyOccupancy') }];
    }
    if (sensorNode.device_type === 'energy_node') {
      return [{ value: 'power_usage_watts', label: t('automation.keyPower') }];
    }
    if (sensorNode.device_type === 'multi_sensor') {
      const gpioCfg = getNodeGpioConfig(sensorNode);
      const hasDht = gpioCfg.has_dht === undefined || Number(gpioCfg.has_dht) !== 0;
      const hasLight = gpioCfg.has_light === undefined || Number(gpioCfg.has_light) !== 0;

      const options = [
        { value: 'occupancy', label: t('automation.keyOccupancy') },
      ];
      if (hasDht) {
        options.push({ value: 'temperature', label: t('automation.keyTemperature') });
        options.push({ value: 'humidity', label: t('automation.keyHumidity') });
      }
      if (hasLight) {
        options.push({ value: 'light_lux', label: t('automation.keyLightLux') });
      }
      return options;
    }
    return [];
  };

  const getSensorKeyLabel = (sensorKey) => {
    switch (sensorKey) {
      case 'occupancy': return t('automation.keyOccupancy');
      case 'power_usage_watts': return t('automation.keyPower');
      case 'temperature': return t('automation.keyTemperature');
      case 'humidity': return t('automation.keyHumidity');
      case 'light_lux': return t('automation.keyLightLux');
      default: return sensorKey;
    }
  };

  const getDeviceLabel = (nodeId) => {
    const found = devices.find(d => d.node_id === nodeId);
    return found?.device_name || nodeId;
  };

  const formatConditionValue = (sensorKey, value) => {
    if (sensorKey === 'occupancy') {
      return String(value).toUpperCase() === 'TRUE'
        ? t('automation.valDetected')
        : t('automation.valClear');
    }
    const unit = SENSOR_UNITS[sensorKey];
    return unit ? `${value} ${unit}` : value;
  };

  const isBooleanKey = formData.sensor_key === 'occupancy';
  const hasSelectedSensor = Boolean(formData.sensor_node_id);
  const selectedSensorObj = triggerNodes.find(s => s.node_id === formData.sensor_node_id);
  const sensorKeyOptions = getSensorKeyOptions(selectedSensorObj);
  const selectedSensorRoom = selectedSensorObj?.room_id || '';
  const availableTargets = controllers.filter(c => c.room_id === selectedSensorRoom);
  const selectedUnit = SENSOR_UNITS[formData.sensor_key] || '';

  const toggleRule = async (ruleId) => {
    if (!isAdmin) return;
    try {
      const res = await authFetch(`/rules/${ruleId}/toggle`, { method: 'PUT' });
      if (!res.ok) throw new Error("API returned an error");
      fetchRules();
    } catch (error) {
      showToast(t('toast.ruleToggledError', { error: error.message }), "error");
    }
  };

  const executeDeleteRule = async () => {
    if (!deleteTarget || !isAdmin) return;
    try {
      const res = await authFetch(`/rules/${deleteTarget.rule_id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error("API returned an error");
      setDeleteTarget(null);
      fetchRules();
      showToast(t('toast.ruleDeleted'), "success");
    } catch (error) {
      showToast(t('toast.ruleDeleteError', { error: error.message }), "error");
      setDeleteTarget(null);
    }
  };

  const handleSaveRule = async (e) => {
    e.preventDefault();
    if (!isAdmin || !formData.sensor_key) return;

    const payloadData = {
      name: formData.name.trim(),
      sensor_node_id: formData.sensor_node_id,
      sensor_key: formData.sensor_key,
      condition_operator: formData.condition_operator,
      condition_value: String(formData.condition_value).trim(),
      target_node_id: formData.target_node_id,
      action: formData.action
    };

    try {
      const res = await authFetch('/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadData)
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        console.error("Backend Validation Error:", errorData);
        throw new Error(errorData.detail ? JSON.stringify(errorData.detail) : "Failed to save rule into database");
      }

      setIsAdding(false);
      setFormData({ name: '', sensor_node_id: '', sensor_key: '', condition_operator: '>', condition_value: '', target_node_id: '', action: 'ON' });
      fetchRules();
      showToast(t('toast.ruleCreated'), "success");
    } catch (error) {
      showToast(t('toast.ruleCreateError', { error: error.message }), "error");
    }
  };

  const handleSensorChange = (e) => {
    const newNodeId = e.target.value;
    const newSensorObj = triggerNodes.find(s => s.node_id === newNodeId);
    const options = getSensorKeyOptions(newSensorObj);
    const defaultKey = options[0]?.value || '';

    let defaultOp = '>';
    let defaultVal = '';

    if (defaultKey === 'occupancy') {
      defaultOp = '==';
      defaultVal = 'TRUE';
    } else if (defaultKey === 'light_lux') {
      defaultOp = '<';
      defaultVal = '';
    }

    setFormData({
      ...formData,
      sensor_node_id: newNodeId,
      sensor_key: defaultKey,
      condition_operator: defaultOp,
      condition_value: defaultVal,
      target_node_id: ''
    });
  };

  const handleSensorKeyChange = (e) => {
    const newKey = e.target.value;
    if (newKey === 'occupancy') {
      setFormData({
        ...formData,
        sensor_key: newKey,
        condition_operator: '==',
        condition_value: 'TRUE',
      });
    } else {
      setFormData({
        ...formData,
        sensor_key: newKey,
        condition_operator: newKey === 'light_lux' ? '<' : '>',
        condition_value: '',
      });
    }
  };

  return (
    <div className="bg-white p-4 sm:p-6 rounded-xl shadow-sm border border-slate-200 mt-4 sm:mt-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 sm:mb-6">
        <h2 className="text-lg sm:text-xl font-bold text-slate-800 flex items-center gap-2">
          <div className="bg-emerald-600 p-1.5 rounded-lg text-white shadow-sm shrink-0">
            <Activity size={18} />
          </div>
          {t('automation.rulesTitle')}
        </h2>
        {isAdmin && (
          <button
            type="button"
            onClick={() => setIsAdding(!isAdding)}
            className={`w-full sm:w-auto px-4 py-2 rounded-md text-sm font-medium shadow-sm transition-colors flex items-center justify-center gap-2 ${
              isAdding
                ? 'bg-slate-200 hover:bg-slate-300 text-slate-700'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
            }`}
          >
            {isAdding ? <X size={16} /> : <Plus size={16} />}
            {isAdding ? t('common.cancel') : t('automation.createRule')}
          </button>
        )}
      </div>

      {isAdmin && isAdding && (
        <form onSubmit={handleSaveRule} className="bg-slate-50 p-4 sm:p-5 rounded-lg border border-slate-200 mb-6 space-y-4">
          <h3 className="text-sm sm:text-base font-semibold text-slate-700 flex items-center gap-2">
            <Settings size={16} className="text-slate-400 shrink-0" />
            {t('automation.newRule')}
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">{t('automation.ruleName')}</label>
              <input
                type="text"
                required
                placeholder={t('automation.ruleNamePlaceholder')}
                className="w-full border border-slate-300 rounded-md text-sm p-2 bg-white outline-none focus:ring-2 focus:ring-emerald-200"
                value={formData.name}
                onChange={e => setFormData({ ...formData, name: e.target.value })}
              />
            </div>
          </div>

          {/* IF Condition Block */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-2 lg:col-span-4">
              <label className="block text-xs font-medium text-slate-500 mb-1">{t('automation.ifTrigger')}</label>
              <select
                required
                className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:ring-2 focus:ring-emerald-200 bg-white"
                value={formData.sensor_node_id}
                onChange={handleSensorChange}
              >
                <option value="">{t('automation.selectTrigger')}</option>
                {triggerNodes.map(s => (
                  <option key={s.node_id} value={s.node_id}>
                    {s.device_name || s.node_id} ({s.room_id || t('dashboard.unassigned')} · {s.device_type})
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block text-xs font-medium text-slate-500 mb-1">{t('automation.key')}</label>
              <select
                required
                disabled={!hasSelectedSensor}
                className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:ring-2 focus:ring-emerald-200 bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                value={formData.sensor_key}
                onChange={handleSensorKeyChange}
              >
                {!hasSelectedSensor && <option value="">{t('automation.selectDeviceFirst')}</option>}
                {sensorKeyOptions.map(opt => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <label className="block text-xs font-medium text-slate-500 mb-1">{t('automation.operator')}</label>
              <select
                disabled={!hasSelectedSensor}
                className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:ring-2 focus:ring-emerald-200 font-bold bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                value={formData.condition_operator}
                onChange={e => setFormData({ ...formData, condition_operator: e.target.value })}
              >
                {isBooleanKey ? (
                  <option value="==">==</option>
                ) : (
                  <>
                    <option value=">">&gt;</option>
                    <option value=">=">&gt;=</option>
                    <option value="<">&lt;</option>
                    <option value="<=">&lt;=</option>
                    <option value="==">==</option>
                  </>
                )}
              </select>
            </div>

            <div className="lg:col-span-3">
              <label className="block text-xs font-medium text-slate-500 mb-1">
                {t('automation.value')}{selectedUnit ? ` (${selectedUnit})` : ''}
              </label>
              {isBooleanKey ? (
                <select
                  disabled={!hasSelectedSensor}
                  className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:ring-2 focus:ring-emerald-200 font-medium bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                  value={formData.condition_value}
                  onChange={e => setFormData({ ...formData, condition_value: e.target.value })}
                >
                  <option value="TRUE">{t('automation.valDetected')}</option>
                  <option value="FALSE">{t('automation.valClear')}</option>
                </select>
              ) : (
                <input
                  type="number"
                  step="0.1"
                  required
                  placeholder={t('automation.valuePlaceholder')}
                  disabled={!hasSelectedSensor}
                  className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:ring-2 focus:ring-emerald-200 bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                  value={formData.condition_value}
                  onChange={e => setFormData({ ...formData, condition_value: e.target.value })}
                />
              )}
            </div>
          </div>

          {/* THEN Action Block */}
          <div className="pt-2 border-t border-slate-200/80 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-6 lg:col-span-6">
              <label className="block text-xs font-medium text-slate-500 mb-1">{t('automation.thenTarget')}</label>
              <select
                required
                disabled={!hasSelectedSensor || availableTargets.length === 0}
                className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:ring-2 focus:ring-emerald-200 bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                value={formData.target_node_id}
                onChange={e => setFormData({ ...formData, target_node_id: e.target.value })}
              >
                <option value="">
                  {hasSelectedSensor && availableTargets.length === 0
                    ? t('automation.noTargetInRoom')
                    : t('automation.selectTarget')}
                </option>
                {availableTargets.map(c => (
                  <option key={c.node_id} value={c.node_id}>{c.device_name || c.node_id}</option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-3 lg:col-span-4">
              <label className="block text-xs font-medium text-slate-500 mb-1">{t('automation.action')}</label>
              <select
                disabled={!hasSelectedSensor || availableTargets.length === 0}
                className="w-full border border-slate-300 rounded-md text-sm p-2 outline-none focus:ring-2 focus:ring-emerald-200 bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                value={formData.action}
                onChange={e => setFormData({ ...formData, action: e.target.value })}
              >
                <option value="ON">{t('automation.turnOn')}</option>
                <option value="OFF">{t('automation.turnOff')}</option>
              </select>
            </div>

            <div className="sm:col-span-3 lg:col-span-2">
              <button
                type="submit"
                disabled={!hasSelectedSensor || availableTargets.length === 0}
                className="w-full bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-md text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {t('automation.saveRule')}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Mobile Card List (< md) */}
      <div className="md:hidden space-y-3">
        {rules.length === 0 ? (
          <div className="text-center py-8 text-sm text-slate-400 border-2 border-dashed border-slate-200 rounded-lg bg-slate-50">
            {t('automation.noRules')}
          </div>
        ) : (
          rules.map(rule => (
            <div key={`m-rule-${rule.rule_id}`} className="border border-slate-200 rounded-lg p-3.5 space-y-2.5 bg-white">
              <div className="flex items-start justify-between gap-3">
                <p className="font-semibold text-sm text-slate-800 wrap-break-words">{rule.name}</p>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => toggleRule(rule.rule_id)}
                    disabled={!isAdmin}
                    title={!isAdmin ? t('automation.adminRequiredRule') : undefined}
                    className={`w-10 h-5 rounded-full relative flex items-center transition-colors duration-300 ${rule.is_active ? 'bg-emerald-500' : 'bg-slate-300'} ${!isAdmin ? 'cursor-not-allowed opacity-70' : ''}`}
                  >
                    <div className={`w-3.5 h-3.5 bg-white rounded-full shadow-md transform transition-transform duration-300 ${rule.is_active ? 'translate-x-5' : 'translate-x-1'}`}></div>
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(rule)}
                      className="text-red-400 hover:text-red-600 p-1 rounded-md hover:bg-red-50 transition-colors"
                      title={t('common.delete')}
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </div>

              <div className="text-xs text-slate-600 bg-slate-50 rounded-md p-2.5 space-y-1.5 border border-slate-100">
                <div className="wrap-break-words">
                  <span className="font-bold text-slate-500 mr-1">IF</span>
                  <span className="font-semibold text-blue-600" title={rule.sensor_node_id}>{getDeviceLabel(rule.sensor_node_id)}</span>{' '}
                  · {getSensorKeyLabel(rule.sensor_key)}{' '}
                  <span className="font-bold text-slate-800">
                    {rule.condition_operator} {formatConditionValue(rule.sensor_key, rule.condition_value)}
                  </span>
                </div>
                <div className="flex items-center flex-wrap gap-1.5">
                  <span className="font-bold text-slate-500">THEN</span>
                  <span className={`font-semibold inline-flex items-center gap-1 ${rule.action === 'ON' ? 'text-emerald-600' : 'text-rose-600'}`}>
                    <Power size={13} />
                    {rule.action}
                  </span>
                  <span className="font-semibold text-slate-800 break-all" title={rule.target_node_id}>{getDeviceLabel(rule.target_node_id)}</span>
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Desktop Table (>= md) */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 text-slate-500 text-xs uppercase tracking-wider border-y border-slate-200">
              <th className="p-4 font-medium">{t('common.status')}</th>
              <th className="p-4 font-medium">{t('automation.ruleNameCol')}</th>
              <th className="p-4 font-medium">{t('automation.conditionCol')}</th>
              <th className="p-4 font-medium">{t('automation.actionCol')}</th>
              {isAdmin && <th className="p-4 font-medium text-right">{t('common.manage')}</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rules.length === 0 ? (
              <tr><td colSpan={isAdmin ? 5 : 4} className="text-center py-8 text-slate-400">{t('automation.noRules')}</td></tr>
            ) : (
              rules.map(rule => (
                <tr key={rule.rule_id} className="hover:bg-slate-50 transition-colors">
                  <td className="p-4">
                    <button
                      type="button"
                      onClick={() => toggleRule(rule.rule_id)}
                      disabled={!isAdmin}
                      title={!isAdmin ? t('automation.adminRequiredRule') : undefined}
                      className={`w-10 h-5 rounded-full relative flex items-center transition-colors duration-300 ${rule.is_active ? 'bg-emerald-500' : 'bg-slate-300'} ${!isAdmin ? 'cursor-not-allowed opacity-70' : ''}`}
                    >
                      <div className={`w-3.5 h-3.5 bg-white rounded-full shadow-md transform transition-transform duration-300 ${rule.is_active ? 'translate-x-5' : 'translate-x-1'}`}></div>
                    </button>
                  </td>
                  <td className="p-4 font-medium text-slate-800">{rule.name}</td>
                  <td className="p-4 text-sm text-slate-600">
                    IF <span className="font-semibold text-blue-600" title={rule.sensor_node_id}>{getDeviceLabel(rule.sensor_node_id)}</span>{' '}
                    · {getSensorKeyLabel(rule.sensor_key)}{' '}
                    <span className="font-bold text-slate-800">
                      {rule.condition_operator} {formatConditionValue(rule.sensor_key, rule.condition_value)}
                    </span>
                  </td>
                  <td className="p-4 text-sm text-slate-600 whitespace-nowrap">
                    <div className="flex items-center gap-1.5">
                      <span className={`font-semibold flex items-center gap-1 ${rule.action === 'ON' ? 'text-emerald-600' : 'text-rose-600'}`}>
                        <Power size={14} />
                        {rule.action}
                      </span>
                      <span className="font-semibold" title={rule.target_node_id}>{getDeviceLabel(rule.target_node_id)}</span>
                    </div>
                  </td>
                  {isAdmin && (
                    <td className="p-4 text-right">
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(rule)}
                        className="text-red-400 hover:text-red-600 p-1.5 rounded-md hover:bg-red-50 transition-colors"
                        title={t('common.delete')}
                      >
                        <Trash2 size={16} />
                      </button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {isAdmin && (
        <ConfirmModal
          isOpen={Boolean(deleteTarget)}
          title={t('modals.confirm.deleteRuleTitle')}
          message={deleteTarget ? t('modals.confirm.deleteRuleMsg', { name: deleteTarget.name }) : ''}
          confirmText={t('common.yesDelete')}
          onConfirm={executeDeleteRule}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
