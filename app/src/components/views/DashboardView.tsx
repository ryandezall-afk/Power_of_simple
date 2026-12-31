import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownToLine,
  Box,
  CheckCircle2,
  Clock,
  Cpu,
  HardDrive,
  MemoryStick,
  RefreshCw,
  Shield,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import { formatBytes } from '../../lib/format';
import { useBackHandler } from '../../lib/useEscapeKey';
import {
  getSessionCache,
  getSessionCacheEntry,
  loadWarmState,
  patchWarmState,
  setSessionCache,
} from '../../lib/viewCache';
import type { ActivityEvent, BreakdownCategory, OverviewResponse } from '../../types';
import { ResourceBreakdownView } from './ResourceBreakdownView';

interface DashboardViewProps {
  client: AgentClient;
  serverName?: string;
  liveSystem?: {
    cpu: OverviewResponse['cpu'];
    memory: OverviewResponse['memory'];
  } | null;
  liveEvents?: ActivityEvent[];
  onNavigate?: (tabId: string) => void;
  availableModules?: string[];
  refreshKey?: number;
  isActive?: boolean;
}

function RadialGauge({ percent, gradientId }: { percent: number; gradientId: string }) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 26;
  const c = 2 * Math.PI * r;
  const offset = c - (clamped / 100) * c;

  return (
    <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
      <svg className="h-16 w-16 -rotate-90" viewBox="0 0 64 64">
        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#8B5CF6" />
            <stop offset="55%" stopColor="#00F0FF" />
            <stop offset="100%" stopColor="#FF2A85" />
          </linearGradient>
        </defs>
        <circle
          cx="32"
          cy="32"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth="5"
          className="text-[#8B5CF6]/15 dark:text-white/10"
        />
        <circle
          cx="32"
          cy="32"
          r={r}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          style={{
            transition: 'stroke-dashoffset 450ms ease',
            filter: 'drop-shadow(0 0 6px rgba(0, 240, 255, 0.45))',
          }}
        />
      </svg>
      <span className="absolute font-mono text-xs font-bold text-ng-primary">
        {Math.round(clamped)}%
      </span>
    </div>
  );
}

export function DashboardView({
  client,
  serverName,
  liveSystem,
  liveEvents = [],
  onNavigate,
  availableModules = [],
  refreshKey = 0,
  isActive = true,
}: DashboardViewProps) {
  const cacheKey = 'getBaseUrl' in client && typeof client.getBaseUrl === 'function' ? client.getBaseUrl() : null;
  const readCachedOverview = () =>
    getSessionCache<OverviewResponse>(cacheKey, 'overview') ?? loadWarmState(cacheKey)?.overview ?? null;
  const [overview, setOverview] = useState<OverviewResponse | null>(() => readCachedOverview());
  const overviewRef = useRef<OverviewResponse | null>(overview);
  overviewRef.current = overview;
  const [loading, setLoading] = useState(() => !readCachedOverview());
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [breakdownCategory, setBreakdownCategory] = useState<BreakdownCategory | null>(null);
  const lastFetchedAtRef = useRef<number>(getSessionCacheEntry<OverviewResponse>(cacheKey, 'overview')?.updatedAt ?? 0);
  const inFlightRef = useRef(false);
  useBackHandler(isActive && Boolean(breakdownCategory), () => setBreakdownCategory(null), {
    escape: false,
    isOverlay: false,
  });

  const fetchOverview = async (background = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const hasExisting = overviewRef.current !== null;
    if (!background && !hasExisting) setLoading(true);
    setRefreshing(true);
    if (!hasExisting) setError(null);
    try {
      const next = await client.overview();
      setOverview(next);
      setError(null);
      lastFetchedAtRef.current = Date.now();
      if (cacheKey) {
        setSessionCache(cacheKey, 'overview', next, lastFetchedAtRef.current);
        patchWarmState(cacheKey, { overview: next });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load server telemetry');
    } finally {
      inFlightRef.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    const cached = readCachedOverview();
    if (cached) {
      setOverview((prev) => prev ?? cached);
      setLoading(false);
      void fetchOverview(true);
    } else {
      void fetchOverview(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, refreshKey]);

  useEffect(() => {
    if (!isActive) return;
    if (Date.now() - lastFetchedAtRef.current > 8_000) {
      void fetchOverview(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive]);

  const cpu = liveSystem?.cpu ?? overview?.cpu;
  const memory = liveSystem?.memory ?? overview?.memory;
  const health = overview?.health;

  const activityList = (() => {
    const combined = [...liveEvents, ...(overview?.recent_activity ?? [])];
    const seen = new Set<string>();
    return combined
      .filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      })
      .slice(0, 15);
  })();

  const isHealthy = health?.status === 'healthy';

  if (breakdownCategory) {
    return (
      <ResourceBreakdownView
        client={client}
        initialCategory={breakdownCategory}
        onBack={() => setBreakdownCategory(null)}
      />
    );
  }

  const quickActions = [
    {
      id: 'apps',
      label: 'Containers',
      desc: 'Start, stop & logs',
      icon: Box,
      accent: 'text-[#8B5CF6] bg-[#8B5CF6]/15',
    },
    {
      id: 'storage',
      label: 'Storage Map',
      desc: 'Drives & files',
      icon: HardDrive,
      accent: 'text-sky-500 dark:text-[#00F0FF] bg-[#00F0FF]/15',
    },
    {
      id: 'downloads',
      label: 'Downloads',
      desc: 'Live transfer queue',
      icon: ArrowDownToLine,
      accent: 'text-[#FF2A85] bg-[#FF2A85]/15',
    },
    {
      id: 'diagnostics',
      label: 'VPN & Security',
      desc: 'Killswitch & Tailnet',
      icon: Shield,
      accent: 'text-emerald-500 dark:text-emerald-400 bg-emerald-500/15',
    },
  ].filter((a) => availableModules.length === 0 || availableModules.includes(a.id));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="truncate text-xl font-bold tracking-tight text-ng-primary">
              {serverName || 'Dashboard'}
            </h2>
            {health && (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                  isHealthy
                    ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-600 shadow-[0_0_12px_rgba(16,185,129,0.2)] dark:text-emerald-300'
                    : 'border-amber-500/40 bg-amber-500/12 text-amber-600 shadow-[0_0_12px_rgba(245,158,11,0.2)] dark:text-amber-300'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isHealthy
                      ? 'bg-emerald-400 shadow-[0_0_6px_#10B981]'
                      : 'bg-amber-400 shadow-[0_0_6px_#F59E0B]'
                  }`}
                />
                {isHealthy ? 'Active & Healthy' : 'Needs Attention'}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-ng-secondary">
            Live telemetry, memory allocation, container health, and activity stream
          </p>
        </div>

        <button
          onClick={() => void fetchOverview(false)}
          disabled={refreshing}
          className="btn-glass inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
        >
          <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {!overview && loading ? (
        <div className="glass-panel rounded-2xl p-10 text-center text-sm text-ng-secondary">
          Loading server telemetry...
        </div>
      ) : !overview && error ? (
        <div className="glass-panel flex flex-col items-center justify-center gap-3 rounded-2xl p-8 text-center">
          <p className="text-sm font-semibold text-ng-primary">Telemetry unavailable</p>
          <p className="max-w-md text-xs text-ng-secondary">{error}</p>
          <button
            type="button"
            onClick={() => void fetchOverview(false)}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
          >
            <RefreshCw className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" /> Retry
          </button>
        </div>
      ) : (
        <>
          {error && (
            <div className="glass-panel flex items-center justify-between gap-3 rounded-2xl border-amber-500/35 px-4 py-3 text-xs">
              <span className="text-ng-secondary">Refresh failed — showing last known telemetry ({error})</span>
              <button
                type="button"
                onClick={() => void fetchOverview(false)}
                className="btn-glass shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold"
              >
                Retry
              </button>
            </div>
          )}
          {/* Live Metrics Bento Grid */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {/* CPU Load Card with Neon Radial Gauge */}
            <button
              type="button"
              onClick={() => setBreakdownCategory('cpu')}
              className="glass-panel glass-panel-hover group overflow-hidden rounded-2xl p-5 text-left"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#8B5CF6]/15 text-[#8B5CF6]">
                      <Cpu className="h-4 w-4" />
                    </div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-ng-muted">
                      CPU Load
                    </h3>
                  </div>
                  <p className="mt-2.5 font-mono text-2xl font-bold tracking-tight text-ng-primary">
                    {cpu ? `${cpu.percent}%` : '—'}
                  </p>
                  <span className="mt-1 inline-block rounded-lg bg-[#8B5CF6]/12 px-2 py-0.5 font-mono text-[11px] font-medium text-[#8B5CF6] dark:text-violet-300">
                    {cpu ? `${cpu.cores} cores` : '—'}
                  </span>
                </div>
                <RadialGauge percent={cpu?.percent ?? 0} gradientId="cpu-neon-grad" />
              </div>
              <p className="mt-3 truncate border-t border-ng-subtle pt-2.5 font-mono text-[11px] text-ng-muted">
                {cpu && cpu.load_avg.length > 0
                  ? `Load avg: ${cpu.load_avg.join(' · ')}`
                  : 'Real-time CPU utilization'}
              </p>
            </button>

            {/* RAM Usage Card */}
            <button
              type="button"
              onClick={() => setBreakdownCategory('ram')}
              className="glass-panel glass-panel-hover group flex flex-col justify-between overflow-hidden rounded-2xl p-5 text-left"
            >
              <div>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#00F0FF]/15 text-sky-600 dark:text-[#00F0FF]">
                      <MemoryStick className="h-4 w-4" />
                    </div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-ng-muted">
                      RAM Usage
                    </h3>
                  </div>
                  <span className="rounded-lg bg-[#00F0FF]/12 px-2 py-0.5 font-mono text-[11px] font-medium text-sky-700 dark:text-[#00F0FF]">
                    {memory ? formatBytes(memory.total_bytes) : '—'}
                  </span>
                </div>
                <p className="mt-2.5 font-mono text-2xl font-bold tracking-tight text-ng-primary">
                  {memory ? `${memory.percent}%` : '—'}
                </p>
              </div>

              <div className="mt-3">
                <div className="neon-track h-2.5 overflow-hidden rounded-full">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      (memory?.percent ?? 0) > 85
                        ? 'bg-gradient-to-r from-[#FF2A85] to-rose-500 shadow-[0_0_10px_rgba(255,42,133,0.6)]'
                        : (memory?.percent ?? 0) > 70
                          ? 'bg-gradient-to-r from-amber-400 to-[#FF2A85]'
                          : 'bg-gradient-to-r from-[#8B5CF6] to-[#00F0FF] shadow-[0_0_10px_rgba(0,240,255,0.45)]'
                    }`}
                    style={{ width: `${Math.min(100, memory?.percent ?? 0)}%` }}
                  />
                </div>
                <p className="mt-2.5 truncate border-t border-ng-subtle pt-2.5 font-mono text-[11px] text-ng-muted">
                  {memory
                    ? `${formatBytes(memory.used_bytes)} used · ${formatBytes(memory.available_bytes)} free`
                    : '—'}
                </p>
              </div>
            </button>

            {/* Overall Health Card */}
            <button
              type="button"
              onClick={() => setBreakdownCategory('health')}
              className={`glass-panel glass-panel-hover flex flex-col justify-between overflow-hidden rounded-2xl p-5 text-left sm:col-span-2 lg:col-span-1 ${
                isHealthy
                  ? 'border-emerald-500/30 shadow-[0_8px_28px_-8px_rgba(16,185,129,0.22)]'
                  : 'border-amber-500/35 shadow-[0_8px_28px_-8px_rgba(245,158,11,0.22)]'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                      isHealthy
                        ? 'bg-emerald-500/15 text-emerald-500 dark:text-emerald-400'
                        : 'bg-amber-500/15 text-amber-500 dark:text-amber-400'
                    }`}
                  >
                    {isHealthy ? (
                      <ShieldCheck className="h-5 w-5" />
                    ) : (
                      <AlertTriangle className="h-5 w-5" />
                    )}
                  </div>
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-ng-muted">
                      Overall Health
                    </h3>
                    <p className="text-lg font-bold text-ng-primary">
                      {isHealthy ? 'Healthy' : 'Needs Attention'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-3 gap-2 text-[11px]">
                <div className="glass-well rounded-xl px-2.5 py-2">
                  <span className="block text-[10px] text-ng-muted">Containers</span>
                  <span className="mt-0.5 block font-mono font-bold text-ng-primary">
                    {health ? `${health.containers_running}/${health.containers_total}` : '—'}
                  </span>
                </div>
                <div className="glass-well rounded-xl px-2.5 py-2">
                  <span className="block text-[10px] text-ng-muted">Checks</span>
                  <span className="mt-0.5 block font-mono font-bold text-ng-primary">
                    {health ? `${health.checks_ok}/${health.checks_total}` : '—'}
                  </span>
                </div>
                <div className="glass-well rounded-xl px-2.5 py-2">
                  <span className="block text-[10px] text-ng-muted">Peak Disk</span>
                  <span className="mt-0.5 block font-mono font-bold text-ng-primary">
                    {health ? `${health.max_disk_percent}%` : '—'}
                  </span>
                </div>
              </div>
            </button>
          </div>

          {/* Quick Actions + Live Activity Stream */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Thumb-Friendly Quick Actions Grid */}
            {onNavigate && quickActions.length > 0 && (
              <div className="glass-panel rounded-2xl p-5">
                <div className="mb-3.5 flex items-center gap-2">
                  <Zap className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                  <h3 className="text-sm font-semibold text-ng-primary">Quick Actions</h3>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {quickActions.map((act) => {
                    const Icon = act.icon;
                    return (
                      <button
                        key={act.id}
                        type="button"
                        onClick={() => onNavigate(act.id)}
                        className="glass-well glass-panel-hover flex min-h-[68px] flex-col items-start justify-between rounded-xl p-3 text-left"
                      >
                        <div className={`flex h-8 w-8 items-center justify-center rounded-lg ${act.accent}`}>
                          <Icon className="h-4 w-4" />
                        </div>
                        <div className="mt-2 min-w-0 w-full">
                          <span className="block truncate text-xs font-semibold text-ng-primary">
                            {act.label}
                          </span>
                          <span className="block truncate text-[10px] text-ng-muted">{act.desc}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Live Activity Stream */}
            <div
              className={`glass-panel overflow-hidden rounded-2xl p-5 ${
                onNavigate && quickActions.length > 0 ? 'lg:col-span-2' : 'lg:col-span-3'
              }`}
            >
              <div className="mb-3.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Activity className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                  <h3 className="text-sm font-semibold text-ng-primary">Live Activity Stream</h3>
                </div>
                <span className="rounded-full bg-[#8B5CF6]/12 px-2.5 py-0.5 font-mono text-[11px] font-medium text-[#8B5CF6] dark:text-violet-300">
                  {activityList.length} event{activityList.length === 1 ? '' : 's'}
                </span>
              </div>

              {activityList.length === 0 ? (
                <div className="glass-well rounded-xl p-8 text-center text-xs text-ng-muted">
                  No recent actions recorded yet. Start, stop, or restart a container to see live events here.
                </div>
              ) : (
                <div className="glass-well divide-y divide-ng overflow-hidden rounded-xl">
                  {activityList.map((evt) => {
                    const ok = evt.data?.ok !== false;
                    const timeStr = new Date(evt.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    });
                    return (
                      <div
                        key={evt.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs transition hover:bg-[#8B5CF6]/5"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          {ok ? (
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500 dark:text-emerald-400" />
                          ) : (
                            <AlertTriangle className="h-4 w-4 shrink-0 text-[#FF2A85]" />
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium text-ng-primary">
                              {evt.data?.message || evt.type}
                            </p>
                            {(evt.data?.module || evt.data?.action) && (
                              <span className="text-[11px] text-ng-muted">
                                {[evt.data.module, evt.data.action].filter(Boolean).join(' · ')}
                              </span>
                            )}
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-ng-muted">
                          <Clock className="h-3 w-3" />
                          {timeStr}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
