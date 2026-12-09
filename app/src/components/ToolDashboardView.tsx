import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Box,
  ExternalLink,
  HardDrive,
  KeyRound,
  Play,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Zap,
} from 'lucide-react';
import type { AgentClient } from '../lib/api';
import type { ActionResult, ContainerInfo, CustomService, ToolDashboardData } from '../types';
import { AppIcon } from './AppIcon';

interface ToolDashboardViewProps {
  client: AgentClient;
  service: CustomService;
  container?: ContainerInfo;
  externalUrl?: string;
  onBack: () => void;
  onEdit: () => void;
  onRefreshParent: () => Promise<void>;
  onActionResult: (res: ActionResult) => void;
}

type DetailTab = 'api' | 'resources' | 'env' | 'logs';

export function ToolDashboardView({
  client,
  service,
  container,
  externalUrl,
  onBack,
  onEdit,
  onRefreshParent,
  onActionResult,
}: ToolDashboardViewProps) {
  const [tab, setTab] = useState<DetailTab>('api');
  const [data, setData] = useState<ToolDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [settingsForm, setSettingsForm] = useState<Record<string, string | number | boolean>>({});
  const [savingSettings, setSavingSettings] = useState(false);

  // Container settings state
  const [cpuLimitInput, setCpuLimitInput] = useState(container?.cpu_limit ? String(container.cpu_limit) : '');
  const [memCapInput, setMemCapInput] = useState(container?.memory_cap_mb ? String(container.memory_cap_mb) : '');
  const [restartPolicyInput, setRestartPolicyInput] = useState(container?.restart_policy || 'unless-stopped');
  const [envText, setEnvText] = useState((container?.env ?? []).join('\n'));

  // Logs state
  const [logs, setLogs] = useState('');
  const [logsTail, setLogsTail] = useState(200);
  const [logsLoading, setLogsLoading] = useState(false);

  useEffect(() => {
    setCpuLimitInput(container?.cpu_limit ? String(container.cpu_limit) : '');
    setMemCapInput(container?.memory_cap_mb ? String(container.memory_cap_mb) : '');
    setRestartPolicyInput(container?.restart_policy || 'unless-stopped');
    setEnvText((container?.env ?? []).join('\n'));
  }, [container]);

  const loadApiDashboard = async () => {
    setLoading(true);
    try {
      const res = await client.toolDashboard(service.id);
      setData(res);
      const nextForm: Record<string, string | number | boolean> = {};
      for (const field of res.settings ?? []) {
        nextForm[field.key] = field.value;
      }
      setSettingsForm(nextForm);
    } finally {
      setLoading(false);
    }
  };

  const loadLogs = async (tail = logsTail) => {
    if (!container) return;
    setLogsLoading(true);
    try {
      setLogs(await client.containerLogs(container.id, tail));
    } finally {
      setLogsLoading(false);
    }
  };

  useEffect(() => {
    loadApiDashboard();
  }, [client, service.id, service.api_key]);

  useEffect(() => {
    if (tab === 'logs' && container) {
      loadLogs(logsTail);
    }
  }, [tab, container?.id, logsTail]);

  const runAction = async (actionId: string, itemId?: string) => {
    setBusyAction(`${actionId}:${itemId ?? ''}`);
    try {
      const res = await client.dispatchAction('custom', actionId, {
        service_id: service.id,
        ...(itemId ? { item_id: itemId } : {}),
      });
      onActionResult(res);
      await loadApiDashboard();
    } finally {
      setBusyAction(null);
    }
  };

  const handleContainerAction = async (action: 'start' | 'stop' | 'restart') => {
    if (!container) return;
    setBusyAction(`docker:${action}`);
    try {
      const res = await client.dispatchAction('docker', action, { container_id: container.id });
      onActionResult(res);
      await onRefreshParent();
      await loadApiDashboard();
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const res = await client.dispatchAction('custom', 'update_settings', {
        service_id: service.id,
        settings: settingsForm,
      });
      onActionResult(res);
      if (res.ok) await loadApiDashboard();
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!container) return;
    setSavingSettings(true);
    try {
      const cpuVal = cpuLimitInput.trim() ? Number(cpuLimitInput) : null;
      const memVal = memCapInput.trim() ? Number(memCapInput) : null;
      const res = await client.dispatchAction('docker', 'update_limits', {
        container_id: container.id,
        cpu_limit: cpuVal && cpuVal > 0 ? cpuVal : null,
        memory_cap_mb: memVal && memVal > 0 ? memVal : null,
        restart_policy: restartPolicyInput,
      });
      onActionResult(res);
      if (res.ok) await onRefreshParent();
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!container) return;
    setSavingSettings(true);
    try {
      const envList = envText
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.includes('='));
      const res = await client.dispatchAction('docker', 'update_env', {
        container_id: container.id,
        env: envList,
      });
      onActionResult(res);
      if (res.ok) await onRefreshParent();
    } finally {
      setSavingSettings(false);
    }
  };

  const filteredItems = (data?.items ?? []).filter((item) => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return (
      item.title.toLowerCase().includes(q) ||
      item.subtitle.toLowerCase().includes(q) ||
      item.status.toLowerCase().includes(q)
    );
  });

  const running = container?.state === 'running';

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <button
            onClick={onBack}
            className="btn-glass inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Apps & Containers
          </button>
          <div className="glass-panel flex h-10 w-10 shrink-0 items-center justify-center rounded-xl">
            <AppIcon name={service.id || service.name} size="lg" isContainer={Boolean(container)} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-lg font-bold tracking-tight text-ng-primary">{service.name}</h2>
              {container && (
                <>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                      running
                        ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                        : 'border-ng-subtle glass-well text-ng-muted'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${running ? 'bg-emerald-400 shadow-[0_0_6px_#10B981]' : 'bg-slate-400'}`} />
                    {container.state}
                    {container.uptime ? ` · ${container.uptime}` : ''}
                  </span>
                  {container.vpn_routed ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
                      <ShieldCheck className="h-3 w-3" /> ProtonVPN
                    </span>
                  ) : (
                    <span className="glass-well rounded-full px-2.5 py-0.5 text-[11px] font-medium text-ng-muted">
                      LAN Direct
                    </span>
                  )}
                </>
              )}
              {data && (
                <span className="rounded-md bg-[#8B5CF6]/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#8B5CF6] dark:text-violet-300">
                  {data.adapter}
                </span>
              )}
            </div>
            <p className="truncate text-xs text-ng-secondary">
              {container?.image || service.description || service.url}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {container && (
            !running ? (
              <button
                disabled={busyAction !== null}
                onClick={() => handleContainerAction('start')}
                className="btn-neon-emerald inline-flex items-center gap-1 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" /> Start
              </button>
            ) : (
              <>
                <button
                  disabled={busyAction !== null}
                  onClick={() => handleContainerAction('restart')}
                  className="btn-glass inline-flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  <RotateCw className="h-3.5 w-3.5" /> Restart
                </button>
                <button
                  disabled={busyAction !== null}
                  onClick={() => handleContainerAction('stop')}
                  className="inline-flex items-center gap-1 rounded-xl border border-[#FF2A85]/35 bg-[#FF2A85]/12 px-3 py-2 text-xs font-semibold text-[#FF2A85] transition hover:bg-[#FF2A85]/20 disabled:opacity-50"
                >
                  <Square className="h-3.5 w-3.5" /> Stop
                </button>
              </>
            )
          )}
          <button
            onClick={onEdit}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
          >
            <KeyRound className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
            API Key & URL
          </button>
          {(externalUrl || service.url) && (
            <a
              href={externalUrl || service.url}
              target="_blank"
              rel="noreferrer"
              className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
            >
              Open External <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </div>

      {/* Sub-page Navigation Tabs */}
      <div className="glass-panel flex gap-1.5 overflow-x-auto rounded-2xl p-1.5">
        {[
          { id: 'api' as DetailTab, label: 'API & Controls', icon: Sparkles, show: true },
          { id: 'resources' as DetailTab, label: 'Resources & Limits', icon: SlidersHorizontal, show: Boolean(container) },
          { id: 'env' as DetailTab, label: `Env & Volumes (${container?.mounts.length ?? 0})`, icon: HardDrive, show: Boolean(container) },
          { id: 'logs' as DetailTab, label: 'Live Logs', icon: Terminal, show: Boolean(container) },
        ]
          .filter((t) => t.show)
          .map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                  active ? 'btn-neon' : 'text-ng-secondary hover:bg-[#8B5CF6]/10 hover:text-ng-primary'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
      </div>

      {/* TAB 1: API & Controls */}
      {tab === 'api' && (
        !data && loading ? (
          <div className="glass-panel rounded-2xl p-8 text-center text-sm text-ng-secondary">
            Loading {service.name}...
          </div>
        ) : data ? (
          <div className="space-y-5">
            {data.needs_api_key && (
              <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border-amber-500/35 p-4 text-xs text-amber-700 dark:text-amber-200">
                <div className="flex items-center gap-2.5">
                  <KeyRound className="h-4 w-4 shrink-0 text-amber-500 dark:text-amber-400" />
                  <span>{data.message}</span>
                </div>
                <button
                  onClick={onEdit}
                  className="rounded-xl bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                >
                  Add API Key
                </button>
              </div>
            )}

            {/* Container Live CPU/RAM + API Stats */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {container && running && (
                <>
                  <div className="glass-panel overflow-hidden rounded-2xl p-4">
                    <span className="block truncate text-[11px] font-medium uppercase tracking-wider text-ng-muted">Container CPU</span>
                    <span className="mt-1.5 block truncate font-mono text-xl font-bold text-ng-primary">
                      {container.cpu_percent !== null ? `${container.cpu_percent}%` : '—'}
                    </span>
                  </div>
                  <div className="glass-panel overflow-hidden rounded-2xl p-4">
                    <span className="block truncate text-[11px] font-medium uppercase tracking-wider text-ng-muted">Container RAM</span>
                    <span className="mt-1.5 block truncate font-mono text-xl font-bold text-ng-primary">
                      {container.memory_mb !== null ? `${container.memory_mb} MB` : '—'}
                    </span>
                  </div>
                </>
              )}
              {data.stats.map((st) => (
                <div
                  key={st.label}
                  className="glass-panel overflow-hidden rounded-2xl p-4"
                >
                  <span className="block truncate text-[11px] font-medium uppercase tracking-wider text-ng-muted">{st.label}</span>
                  <span className="mt-1.5 block truncate text-xl font-bold text-ng-primary">{st.value}</span>
                </div>
              ))}
            </div>

            {data.actions.length > 0 && (
              <div className="glass-panel flex flex-wrap items-center justify-between gap-2 rounded-2xl p-3">
                <div className="flex flex-wrap gap-2">
                  {data.actions.map((act) => (
                    <button
                      key={act.id}
                      disabled={busyAction !== null}
                      onClick={() => runAction(act.id)}
                      className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                    >
                      <Zap className="h-3.5 w-3.5" />
                      {act.label}
                    </button>
                  ))}
                </div>
                <button
                  onClick={loadApiDashboard}
                  disabled={loading}
                  className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
                >
                  <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${loading ? 'animate-spin' : ''}`} /> Refresh
                </button>
              </div>
            )}

            {data.settings && data.settings.length > 0 && (
              <form
                onSubmit={handleSaveSettings}
                className="glass-panel overflow-hidden rounded-2xl p-5"
              >
                <div className="mb-4 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Settings className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                    <h3 className="text-sm font-semibold text-ng-primary">{service.name} API Settings</h3>
                  </div>
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {savingSettings ? 'Saving...' : 'Save Settings'}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {data.settings.map((field) => {
                    const val = settingsForm[field.key] ?? field.value;
                    if (field.type === 'boolean') {
                      const checked = Boolean(val);
                      return (
                        <button
                          key={field.key}
                          type="button"
                          onClick={() =>
                            setSettingsForm((prev) => ({ ...prev, [field.key]: !checked }))
                          }
                          className="glass-well flex items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-left text-xs"
                        >
                          <span className="font-medium text-ng-primary">{field.label}</span>
                          <span className="neon-switch" data-checked={checked}>
                            <span className="neon-switch-thumb" />
                          </span>
                        </button>
                      );
                    }
                    if (field.type === 'select' && field.options) {
                      return (
                        <div key={field.key} className="glass-well rounded-xl p-3">
                          <label className="mb-1 block text-[11px] font-medium text-ng-muted">
                            {field.label}
                          </label>
                          <select
                            value={String(val)}
                            onChange={(e) =>
                              setSettingsForm((prev) => ({ ...prev, [field.key]: e.target.value }))
                            }
                            className="glass-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                          >
                            {field.options.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    }
                    return (
                      <div key={field.key} className="glass-well rounded-xl p-3">
                        <label className="mb-1 block text-[11px] font-medium text-ng-muted">
                          {field.label}
                        </label>
                        <input
                          type={field.type === 'number' ? 'number' : 'text'}
                          value={String(val)}
                          onChange={(e) =>
                            setSettingsForm((prev) => ({
                              ...prev,
                              [field.key]:
                                field.type === 'number' ? Number(e.target.value) : e.target.value,
                            }))
                          }
                          className="glass-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    );
                  })}
                </div>
              </form>
            )}

            <div className="glass-panel overflow-hidden rounded-2xl p-5">
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Box className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                  <h3 className="text-sm font-semibold text-ng-primary">
                    Live Items ({filteredItems.length})
                  </h3>
                </div>
                {data.items.length > 0 && (
                  <div className="relative w-full sm:w-64">
                    <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-ng-muted" />
                    <input
                      type="text"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                      placeholder="Filter items..."
                      className="glass-input w-full rounded-xl py-1.5 pl-8 pr-3 text-xs"
                    />
                  </div>
                )}
              </div>

              {filteredItems.length === 0 ? (
                <div className="glass-well rounded-xl p-6 text-center text-xs text-ng-muted">
                  {data.needs_api_key
                    ? 'Enter an API key to load live items.'
                    : 'No active items right now.'}
                </div>
              ) : (
                <div className="glass-well divide-y divide-ng overflow-hidden rounded-xl">
                  {filteredItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-ng-primary">{item.title}</p>
                        <p className="truncate text-[11px] text-ng-muted">{item.subtitle}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="rounded-full bg-[#8B5CF6]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#8B5CF6] dark:text-violet-300">
                          {item.status}
                        </span>
                        {item.actions.map((act) => (
                          <button
                            key={act.id}
                            disabled={busyAction !== null}
                            onClick={() => runAction(act.id, item.id)}
                            className="btn-neon rounded-lg px-2.5 py-1 text-xs font-semibold disabled:opacity-50"
                          >
                            {act.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null
      )}

      {/* TAB 2: Resources & Limits */}
      {tab === 'resources' && container && (
        <form
          onSubmit={handleSaveLimits}
          className="glass-panel space-y-4 rounded-2xl p-5"
        >
          <div>
            <h3 className="text-sm font-semibold text-ng-primary">Live Resource Limits & Restart Policy</h3>
            <p className="text-xs text-ng-secondary">Applied immediately without recreating {container.name}</p>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-ng-secondary">
                CPU Limit (cores, blank = unlimited)
              </label>
              <input
                type="number"
                step="0.25"
                min="0"
                value={cpuLimitInput}
                onChange={(e) => setCpuLimitInput(e.target.value)}
                placeholder="Unlimited (e.g. 2.0)"
                className="glass-input w-full rounded-xl px-3 py-2 text-xs"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {['', '0.5', '1', '2', '4'].map((val) => (
                  <button
                    key={val || 'unlim'}
                    type="button"
                    onClick={() => setCpuLimitInput(val)}
                    className="btn-glass rounded-lg px-2.5 py-1 text-[11px] font-medium"
                  >
                    {val ? `${val} CPU` : 'Unlimited'}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ng-secondary">
                RAM Limit (MB, blank = unlimited)
              </label>
              <input
                type="number"
                step="128"
                min="0"
                value={memCapInput}
                onChange={(e) => setMemCapInput(e.target.value)}
                placeholder="Unlimited (e.g. 2048)"
                className="glass-input w-full rounded-xl px-3 py-2 text-xs"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {[
                  { label: 'Unlimited', val: '' },
                  { label: '512 MB', val: '512' },
                  { label: '1 GB', val: '1024' },
                  { label: '2 GB', val: '2048' },
                  { label: '4 GB', val: '4096' },
                ].map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => setMemCapInput(p.val)}
                    className="btn-glass rounded-lg px-2.5 py-1 text-[11px] font-medium"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="max-w-xs">
            <label className="mb-1 block text-xs font-medium text-ng-secondary">Restart Policy</label>
            <select
              value={restartPolicyInput}
              onChange={(e) => setRestartPolicyInput(e.target.value)}
              className="glass-input w-full rounded-xl px-3 py-2 text-xs"
            >
              <option value="unless-stopped">unless-stopped</option>
              <option value="always">always</option>
              <option value="on-failure">on-failure</option>
              <option value="no">no</option>
            </select>
          </div>

          <div className="flex justify-end border-t border-ng-subtle pt-3">
            <button
              type="submit"
              disabled={savingSettings}
              className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {savingSettings ? 'Applying...' : 'Apply Limits'}
            </button>
          </div>
        </form>
      )}

      {/* TAB 3: Env & Mounts */}
      {tab === 'env' && container && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <form
            onSubmit={handleSaveEnv}
            className="glass-panel space-y-3 rounded-2xl p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-ng-primary">Environment Variables</h3>
                <p className="text-[11px] text-amber-600 dark:text-amber-300">Saving recreates the container with the updated env.</p>
              </div>
              <button
                type="submit"
                disabled={savingSettings}
                className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> {savingSettings ? 'Recreating...' : 'Save & Recreate'}
              </button>
            </div>
            <textarea
              rows={14}
              value={envText}
              onChange={(e) => setEnvText(e.target.value)}
              className="glass-input w-full rounded-xl p-3 font-mono text-xs"
            />
          </form>

          <div className="glass-panel space-y-4 rounded-2xl p-5 text-xs">
            <div>
              <h3 className="mb-2 text-sm font-semibold text-ng-primary">Volume Mounts ({container.mounts.length})</h3>
              {container.mounts.length === 0 ? (
                <p className="text-ng-muted">No volume mounts configured.</p>
              ) : (
                <div className="space-y-1.5">
                  {container.mounts.map((m, idx) => (
                    <div key={idx} className="glass-well rounded-xl p-2.5 font-mono text-[11px]">
                      <div className="truncate text-ng-primary">{m.source}</div>
                      <div className="truncate text-ng-muted">→ {m.destination} ({m.mode || 'rw'})</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold text-ng-primary">Ports & Network</h3>
              <p className="mb-2 text-[11px] text-ng-secondary">
                Network mode: <span className="font-mono font-semibold text-ng-primary">{container.network_mode || 'default'}</span>
              </p>
              <div className="flex flex-wrap gap-1.5">
                {container.ports.length === 0 ? (
                  <span className="text-ng-muted">No directly exposed ports.</span>
                ) : (
                  container.ports.map((p) => (
                    <span key={p} className="glass-well rounded-lg px-2.5 py-1 font-mono text-[11px] text-ng-primary">
                      {p}
                    </span>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Live Logs */}
      {tab === 'logs' && container && (
        <div className="glass-panel overflow-hidden rounded-2xl p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#FF2A85]" />
                <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
              </div>
              <Terminal className="ml-1 h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
              <h3 className="text-sm font-semibold text-ng-primary">{container.name} — Container Logs</h3>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={logsTail}
                onChange={(e) => setLogsTail(Number(e.target.value))}
                className="glass-input rounded-lg px-2.5 py-1 text-xs"
              >
                <option value={100}>Last 100 lines</option>
                <option value={200}>Last 200 lines</option>
                <option value={500}>Last 500 lines</option>
                <option value={1000}>Last 1000 lines</option>
              </select>
              <button
                onClick={() => loadLogs(logsTail)}
                disabled={logsLoading}
                className="btn-glass inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${logsLoading ? 'animate-spin' : ''}`} /> Refresh
              </button>
            </div>
          </div>
          <pre className="terminal-glass max-h-[70vh] overflow-auto rounded-xl p-4 text-xs leading-relaxed">
            {logsLoading && !logs ? 'Loading logs...' : logs || '(No log output)'}
          </pre>
        </div>
      )}
    </div>
  );
}
