import { useEffect, useId, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Globe,
  KeyRound,
  Package,
  Play,
  RefreshCw,
  RotateCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Wrench,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import type { ActionResult, TechnitiumStatsSummary, TechnitiumStatusResponse } from '../../types';
import { TechnitiumBlockingTab, TechnitiumZonesTab } from './TechnitiumZonesBlockingTabs';
import {
  TechnitiumAppsDhcpTab,
  TechnitiumLogsCacheTab,
  TechnitiumToolsSettingsTab,
} from './TechnitiumLogsAppsToolsTabs';

type TechnitiumTabId = 'overview' | 'zones' | 'blocking' | 'logs_cache' | 'apps_dhcp' | 'tools_settings';

interface TechnitiumPanelProps {
  client: AgentClient;
  onActionResult: (res: ActionResult) => void;
  onRefreshParent?: () => Promise<void>;
}

const TABS: Array<{ id: TechnitiumTabId; label: string; icon: typeof Activity }> = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'zones', label: 'Zones & Domains', icon: Globe },
  { id: 'blocking', label: 'Blocking', icon: Ban },
  { id: 'logs_cache', label: 'Logs & Cache', icon: Database },
  { id: 'apps_dhcp', label: 'Apps & DHCP', icon: Package },
  { id: 'tools_settings', label: 'Tools & Settings', icon: Wrench },
];

export function TechnitiumPanel({ client, onActionResult, onRefreshParent }: TechnitiumPanelProps) {
  const tabIdPrefix = useId();
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const [activeTab, setActiveTab] = useState<TechnitiumTabId>('overview');
  const [statusData, setStatusData] = useState<TechnitiumStatusResponse | null>(null);
  const [stats, setStats] = useState<TechnitiumStatsSummary | null>(null);
  const [topDomains, setTopDomains] = useState<Array<{ name: string; hits: number }>>([]);
  const [topBlocked, setTopBlocked] = useState<Array<{ name: string; hits: number }>>([]);
  const [blockingEnabled, setBlockingEnabled] = useState<boolean>(true);
  const [tempDisableUntil, setTempDisableUntil] = useState<string | null>(null);
  const [statsRange, setStatsRange] = useState<'LastHour' | 'LastDay' | 'LastWeek'>('LastHour');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [activeNode, setActiveNode] = useState<string>('');

  // Inline connection / API token config drawer (inside service controls, never global settings)
  const [configOpen, setConfigOpen] = useState(false);
  const [cfgUrl, setCfgUrl] = useState('http://localhost:5380');
  const [cfgToken, setCfgToken] = useState('');
  const [cfgNode, setCfgNode] = useState('');
  const [savingCfg, setSavingCfg] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const notify = (ok: boolean, message: string) => {
    onActionResult({ ok, module: 'technitium', action: 'technitium', message, data: {} });
  };

  const loadOverview = async (range = statsRange, nodeOverride = activeNode) => {
    setLoading(true);
    try {
      const nodeParam = nodeOverride.trim() || undefined;
      const st = await client.technitiumStatus(nodeParam);
      setStatusData(st);
      setCfgUrl(st.config.url || 'http://localhost:5380');
      if (!activeNode && st.config.default_node) {
        setActiveNode(st.config.default_node);
        setCfgNode(st.config.default_node);
      }

      if (st.config.token_configured && st.api.online) {
        const [metricsRes, settingsRes] = await Promise.all([
          client.technitiumMetrics(range, nodeParam),
          client.technitiumGetSettings(nodeParam),
        ]);
        if (metricsRes.ok && metricsRes.response) {
          setStats((metricsRes.response.stats as TechnitiumStatsSummary | undefined) ?? null);
          setTopDomains((metricsRes.response.top_domains as Array<{ name: string; hits: number }> | undefined) ?? []);
          setTopBlocked((metricsRes.response.top_blocked_domains as Array<{ name: string; hits: number }> | undefined) ?? []);
        }
        if (settingsRes.ok && settingsRes.response) {
          setBlockingEnabled(Boolean(settingsRes.response.enableBlocking ?? true));
          const until = settingsRes.response.temporaryDisableBlockingTill;
          setTempDisableUntil(typeof until === 'string' && until ? until : null);
        }
      } else {
        setStats(null);
      }
    } catch (err) {
      notify(false, err instanceof Error ? err.message : 'Failed to load Technitium DNS status.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, [client]);

  const handleLifecycle = async (action: 'deploy' | 'start' | 'stop' | 'restart') => {
    setBusyAction(action);
    try {
      const res = await client.technitiumLifecycle(action);
      notify(res.ok, res.message || res.error || `Technitium ${action} completed.`);
      await loadOverview();
      if (onRefreshParent) await onRefreshParent();
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveConfig = async () => {
    setSavingCfg(true);
    try {
      const res = await client.technitiumUpdateConfig({
        url: cfgUrl.trim() || 'http://localhost:5380',
        api_token: cfgToken.trim() || undefined,
        default_node: cfgNode.trim(),
      });
      if (res.ok) {
        notify(true, 'Saved Technitium DNS connection settings.');
        setCfgToken('');
        setActiveNode(cfgNode.trim());
        setConfigOpen(false);
        await loadOverview(statsRange, cfgNode.trim());
      }
    } finally {
      setSavingCfg(false);
    }
  };

  const handleBlockingToggle = async () => {
    const next = !blockingEnabled;
    const res = await client.technitiumToggleBlocking(next, activeNode.trim() || undefined);
    if (res.ok) {
      setBlockingEnabled(next);
      setTempDisableUntil(null);
      notify(true, `DNS blocking ${next ? 'enabled' : 'disabled'}.`);
    } else {
      notify(false, res.error || 'Failed to toggle DNS blocking.');
    }
  };

  const handlePauseBlocking = async (minutes: number) => {
    if (!minutes) return;
    const res = await client.technitiumPauseBlocking(minutes, activeNode.trim() || undefined);
    if (res.ok) {
      const until = res.response?.temporaryDisableBlockingTill;
      setTempDisableUntil(typeof until === 'string' ? until : `${minutes}m`);
      notify(true, `Paused DNS blocking for ${minutes} minutes.`);
    } else {
      notify(false, res.error || 'Failed to pause blocking.');
    }
  };

  const selectTab = (id: TechnitiumTabId) => {
    setActiveTab(id);
    tabRefs.current[id]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const totalQ = Number(stats?.totalQueries ?? 0);
  const blockedQ = Number(stats?.totalBlocked ?? 0);
  const cachedQ = Number(stats?.totalCached ?? 0);
  const recursiveQ = Number(stats?.totalRecursive ?? 0);
  const authQ = Number(stats?.totalAuthoritative ?? 0);
  const blockPct = totalQ > 0 ? Math.round((blockedQ / totalQ) * 1000) / 10 : 0;
  const cachePct = totalQ > 0 ? Math.round((cachedQ / totalQ) * 1000) / 10 : 0;

  const breakdownBars = [
    { label: 'Cached', value: cachedQ, color: 'bg-cyan-400' },
    { label: 'Recursive', value: recursiveQ, color: 'bg-violet-500' },
    { label: 'Authoritative', value: authQ, color: 'bg-emerald-400' },
    { label: 'Blocked', value: blockedQ, color: 'bg-rose-500' },
  ];

  const containerRunning = Boolean(statusData?.container.running);
  const containerExists = Boolean(statusData?.container.exists);
  const apiOnline = Boolean(statusData?.api.online && statusData?.api.ok);
  const tokenConfigured = Boolean(statusData?.config.token_configured);

  return (
    <div className="space-y-4">
      {/* Header Status & Docker Lifecycle Bar */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
        <div className="flex items-center gap-3">
          <div
            className={`flex h-10 w-10 items-center justify-center rounded-xl border ${
              apiOnline
                ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-400'
                : containerRunning
                  ? 'border-amber-500/35 bg-amber-500/15 text-amber-400'
                  : 'border-ng-subtle glass-well text-ng-muted'
            }`}
          >
            <Shield className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold text-ng-primary">Technitium DNS Server</h3>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase ${
                  containerRunning
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-slate-500/15 text-ng-muted'
                }`}
              >
                {containerRunning ? 'Container Running' : containerExists ? 'Stopped' : 'Not Deployed'}
              </span>
              {apiOnline && (
                <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-cyan-400">
                  <CheckCircle2 className="h-3 w-3" /> API Connected
                </span>
              )}
            </div>
            <p className="font-mono text-[11px] text-ng-muted">
              {statusData?.config.url || 'http://localhost:5380'}
              {activeNode ? ` · node=${activeNode}` : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!containerExists ? (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleLifecycle('deploy')}
              className="btn-neon-emerald inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" /> {busyAction === 'deploy' ? 'Deploying...' : 'Deploy Technitium'}
            </button>
          ) : containerRunning ? (
            <>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleLifecycle('restart')}
                className="btn-glass inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold"
              >
                <RotateCw className={`h-3.5 w-3.5 ${busyAction === 'restart' ? 'animate-spin' : ''}`} /> Restart
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleLifecycle('stop')}
                className="btn-glass inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-rose-400"
              >
                <Square className="h-3.5 w-3.5" /> Stop
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleLifecycle('start')}
              className="btn-neon-emerald inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold"
            >
              <Play className="h-3.5 w-3.5" /> Start
            </button>
          )}
          <button
            type="button"
            onClick={() => setConfigOpen((v) => !v)}
            className="btn-glass inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold"
          >
            <KeyRound className="h-3.5 w-3.5" /> API Token
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOverview()}
            className="btn-glass inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Port 53 / systemd-resolved Pre-flight Warning */}
      {statusData?.preflight.warning && (
        <div className="glass-panel space-y-2 rounded-2xl border-amber-500/40 bg-amber-500/10 p-4 text-xs">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div className="space-y-1">
              <p className="font-bold text-amber-400">Host Port 53 Pre-flight Warning</p>
              <p className="text-ng-secondary">{statusData.preflight.warning}</p>
            </div>
          </div>
          {statusData.preflight.remediation.length > 0 && (
            <div className="flex items-start justify-between gap-2 rounded-xl bg-[var(--ng-terminal-bg)] p-2.5 font-mono text-[11px] text-[var(--ng-terminal-text)]">
              <pre className="overflow-x-auto whitespace-pre-wrap">{statusData.preflight.remediation.join('\n')}</pre>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(statusData.preflight.remediation.join('\n'));
                  setCopiedCmd(true);
                  setTimeout(() => setCopiedCmd(false), 1800);
                }}
                className="btn-glass shrink-0 rounded-lg px-2 py-1 text-[10px] font-semibold"
              >
                <Copy className="inline h-3 w-3" /> {copiedCmd ? 'Copied' : 'Copy'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* API Unconfigured / Offline / Auth Error Banner */}
      {statusData && !apiOnline && (
        <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border-amber-500/35 px-4 py-3 text-xs">
          <div className="flex items-center gap-2 text-ng-secondary">
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              {statusData.api.error ||
                (!tokenConfigured
                  ? 'TECHNITIUM_API_TOKEN is not set yet. Configure an API token to unlock live stats, zones, blocking, logs, and settings.'
                  : 'Technitium DNS API is currently unreachable.')}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setConfigOpen(true)}
            className="btn-neon rounded-xl px-3 py-1.5 text-xs font-semibold"
          >
            Configure Connection
          </button>
        </div>
      )}

      {/* Collapsible Connection / Token Drawer */}
      {configOpen && (
        <div className="glass-panel space-y-3 rounded-2xl p-4">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
            <h4 className="text-sm font-bold text-ng-primary">Technitium Connection & API Token</h4>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-ng-muted">Technitium URL</label>
              <input
                value={cfgUrl}
                onChange={(e) => setCfgUrl(e.target.value)}
                placeholder="http://localhost:5380"
                className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-ng-muted">
                API Token {statusData?.config.token_preview ? `(current: ${statusData.config.token_preview})` : ''}
              </label>
              <input
                type="password"
                value={cfgToken}
                onChange={(e) => setCfgToken(e.target.value)}
                placeholder="Paste Technitium API token..."
                className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-ng-muted">Default Cluster Node (optional)</label>
              <input
                value={cfgNode}
                onChange={(e) => setCfgNode(e.target.value)}
                placeholder="Leave blank for primary"
                className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setConfigOpen(false)} className="btn-glass rounded-xl px-3 py-1.5 text-xs">
              Cancel
            </button>
            <button
              type="button"
              disabled={savingCfg}
              onClick={() => void handleSaveConfig()}
              className="btn-neon rounded-xl px-4 py-1.5 text-xs font-semibold"
            >
              {savingCfg ? 'Saving...' : 'Save Connection'}
            </button>
          </div>
        </div>
      )}

      {/* Single-Row Scrollable Accessible Tablist */}
      <div
        role="tablist"
        aria-label="Technitium DNS controls"
        className="flex items-center gap-1 overflow-x-auto border-b border-ng-subtle pb-0.5 [scroll-snap-type:inline_proximity]"
      >
        {TABS.map((t) => {
          const Icon = t.icon;
          const selected = activeTab === t.id;
          return (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[t.id] = el;
              }}
              id={`${tabIdPrefix}-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => selectTab(t.id)}
              className={`relative flex shrink-0 items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold transition [scroll-snap-align:start] ${
                selected
                  ? 'text-[#8B5CF6] dark:text-[#00F0FF] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-[#8B5CF6] dark:after:border-[#00F0FF]'
                  : 'text-ng-muted hover:text-ng-primary'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Panels */}
      <div role="tabpanel" aria-labelledby={`${tabIdPrefix}-tab-${activeTab}`} className="min-w-0">
        {activeTab === 'overview' && (
          <div className="space-y-4">
            {/* Blocking Quick Control + Time Range */}
            <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleBlockingToggle()}
                  className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition ${
                    blockingEnabled
                      ? 'bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-500/40'
                      : 'bg-rose-500/20 text-rose-400 ring-1 ring-rose-500/40'
                  }`}
                >
                  {blockingEnabled ? <ShieldCheck className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
                  Blocking: {blockingEnabled ? 'ON' : 'OFF'}
                </button>

                <div className="inline-flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-ng-muted" />
                  <select
                    aria-label="Temporarily pause DNS blocking"
                    defaultValue=""
                    onChange={(e) => {
                      const mins = Number(e.target.value);
                      if (mins > 0) void handlePauseBlocking(mins);
                      e.target.value = '';
                    }}
                    className="glass-input rounded-xl px-3 py-1.5 text-xs"
                  >
                    <option value="">Pause blocking for...</option>
                    <option value="5">Pause for 5 minutes</option>
                    <option value="15">Pause for 15 minutes</option>
                    <option value="30">Pause for 30 minutes</option>
                    <option value="60">Pause for 60 minutes</option>
                  </select>
                </div>

                {tempDisableUntil && (
                  <span className="rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-400">
                    Paused until {tempDisableUntil}
                  </span>
                )}
              </div>

              <select
                aria-label="Dashboard statistics range"
                value={statsRange}
                onChange={(e) => {
                  const next = e.target.value as typeof statsRange;
                  setStatsRange(next);
                  void loadOverview(next);
                }}
                className="glass-input rounded-xl px-3 py-1.5 text-xs"
              >
                <option value="LastHour">Last Hour</option>
                <option value="LastDay">Last 24 Hours</option>
                <option value="LastWeek">Last 7 Days</option>
              </select>
            </div>

            {/* Key Metrics Cards */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="glass-panel rounded-2xl p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ng-muted">Total Queries</p>
                <p className="mt-1 font-mono text-2xl font-bold text-ng-primary">{totalQ.toLocaleString()}</p>
                <p className="mt-0.5 text-[11px] text-ng-muted">{stats?.totalClients ?? 0} active clients</p>
              </div>
              <div className="glass-panel rounded-2xl p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ng-muted">Blocked</p>
                <p className="mt-1 font-mono text-2xl font-bold text-rose-400">{blockedQ.toLocaleString()}</p>
                <p className="mt-0.5 text-[11px] text-ng-muted">{blockPct}% of queries</p>
              </div>
              <div className="glass-panel rounded-2xl p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ng-muted">Cache Hit Rate</p>
                <p className="mt-1 font-mono text-2xl font-bold text-cyan-400">{cachePct}%</p>
                <p className="mt-0.5 text-[11px] text-ng-muted">{(stats?.cachedEntries ?? 0).toLocaleString()} cached entries</p>
              </div>
              <div className="glass-panel rounded-2xl p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ng-muted">Zones & Blocklists</p>
                <p className="mt-1 font-mono text-2xl font-bold text-emerald-400">{stats?.zones ?? 0}</p>
                <p className="mt-0.5 text-[11px] text-ng-muted">{(stats?.blockListZones ?? 0).toLocaleString()} blocked rules</p>
              </div>
            </div>

            {/* Query Breakdown Chart */}
            <div className="glass-panel space-y-3 rounded-2xl p-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-ng-muted">Query Breakdown</h4>
              <div className="flex h-4 w-full overflow-hidden rounded-full bg-white/10">
                {breakdownBars.map((b) => {
                  const pct = totalQ > 0 ? (b.value / totalQ) * 100 : 0;
                  if (pct <= 0) return null;
                  return (
                    <div
                      key={b.label}
                      style={{ width: `${pct}%` }}
                      className={`${b.color} h-full transition-all`}
                      title={`${b.label}: ${b.value.toLocaleString()} (${pct.toFixed(1)}%)`}
                    />
                  );
                })}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {breakdownBars.map((b) => (
                  <div key={b.label} className="glass-well flex items-center justify-between rounded-xl px-3 py-2 text-xs">
                    <span className="flex items-center gap-2 text-ng-secondary">
                      <span className={`h-2.5 w-2.5 rounded-full ${b.color}`} />
                      {b.label}
                    </span>
                    <span className="font-mono font-semibold text-ng-primary">{b.value.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Top Domains & Top Blocked */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="glass-panel space-y-2 rounded-2xl p-4">
                <h4 className="text-xs font-bold uppercase tracking-wider text-ng-muted">Top Queried Domains</h4>
                {topDomains.length === 0 ? (
                  <p className="py-4 text-center text-xs text-ng-muted">No domain stats yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {topDomains.slice(0, 8).map((d) => (
                      <div key={d.name} className="flex items-center justify-between text-xs">
                        <span className="truncate font-mono text-ng-primary">{d.name}</span>
                        <span className="ml-2 shrink-0 font-mono text-ng-muted">{d.hits.toLocaleString()}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="glass-panel space-y-2 rounded-2xl p-4">
                <h4 className="text-xs font-bold uppercase tracking-wider text-ng-muted">Top Blocked Domains</h4>
                {topBlocked.length === 0 ? (
                  <p className="py-4 text-center text-xs text-ng-muted">No blocked domain stats yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {topBlocked.slice(0, 8).map((d) => (
                      <div key={d.name} className="flex items-center justify-between text-xs">
                        <span className="truncate font-mono text-rose-400">{d.name}</span>
                        <span className="ml-2 shrink-0 font-mono text-ng-muted">{d.hits.toLocaleString()}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'zones' && (
          <TechnitiumZonesTab client={client} node={activeNode.trim() || undefined} onNotify={notify} />
        )}

        {activeTab === 'blocking' && (
          <TechnitiumBlockingTab client={client} node={activeNode.trim() || undefined} onNotify={notify} />
        )}

        {activeTab === 'logs_cache' && (
          <TechnitiumLogsCacheTab client={client} node={activeNode.trim() || undefined} onNotify={notify} />
        )}

        {activeTab === 'apps_dhcp' && (
          <TechnitiumAppsDhcpTab client={client} node={activeNode.trim() || undefined} onNotify={notify} />
        )}

        {activeTab === 'tools_settings' && (
          <TechnitiumToolsSettingsTab
            client={client}
            node={activeNode.trim() || undefined}
            tailscale={statusData?.tailscale}
            onNotify={notify}
          />
        )}
      </div>
    </div>
  );
}
