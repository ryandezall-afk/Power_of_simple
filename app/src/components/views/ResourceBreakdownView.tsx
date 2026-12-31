import { useEffect, useRef, useState } from 'react';
import {
  Box,
  CheckCircle2,
  Cpu,
  HardDrive,
  MemoryStick,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import { formatBytes } from '../../lib/format';
import { getSessionCache, setSessionCache } from '../../lib/viewCache';
import type { BreakdownCategory, MetricsBreakdownResponse, MetricsWindow } from '../../types';
import { BackButton } from '../ui/BackButton';

interface ResourceBreakdownViewProps {
  client: AgentClient;
  initialCategory: BreakdownCategory;
  onBack: () => void;
}

const WINDOWS: { id: MetricsWindow; label: string }[] = [
  { id: 'live', label: 'Live' },
  { id: '1h', label: '1 Hour' },
  { id: '24h', label: '24 Hours' },
];

const CATEGORIES: { id: BreakdownCategory; label: string; icon: typeof Cpu }[] = [
  { id: 'cpu', label: 'CPU Load', icon: Cpu },
  { id: 'ram', label: 'RAM Usage', icon: MemoryStick },
  { id: 'health', label: 'Overall Health', icon: ShieldCheck },
];

export function ResourceBreakdownView({
  client,
  initialCategory,
  onBack,
}: ResourceBreakdownViewProps) {
  const cacheKey = 'getBaseUrl' in client && typeof client.getBaseUrl === 'function' ? client.getBaseUrl() : null;
  const [category, setCategory] = useState<BreakdownCategory>(initialCategory);
  const [windowFilter, setWindowFilter] = useState<MetricsWindow>('live');
  const [data, setData] = useState<MetricsBreakdownResponse | null>(
    () => getSessionCache<MetricsBreakdownResponse>(cacheKey, `breakdown:${windowFilter}`) ?? null
  );
  const hasDataRef = useRef(data !== null);
  hasDataRef.current = data !== null;
  const [loading, setLoading] = useState(() => !hasDataRef.current);
  const [error, setError] = useState<string | null>(null);

  const loadBreakdown = async (win: MetricsWindow) => {
    const cached = getSessionCache<MetricsBreakdownResponse>(cacheKey, `breakdown:${win}`);
    if (cached) {
      setData(cached);
    }
    setLoading(!cached && !hasDataRef.current);
    setError(null);
    try {
      const next = await client.metricsBreakdown(win);
      setData(next);
      if (cacheKey) setSessionCache(cacheKey, `breakdown:${win}`, next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load resource breakdown');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBreakdown(windowFilter);
  }, [client, windowFilter]);

  const sortedContainers = [...(data?.containers ?? [])].sort((a, b) => {
    if (category === 'ram') return b.memory_percent - a.memory_percent;
    if (category === 'cpu') return b.cpu_percent - a.cpu_percent;
    if (a.state !== b.state) return a.state === 'running' ? 1 : -1;
    return b.cpu_percent + b.memory_percent - (a.cpu_percent + a.memory_percent);
  });

  const sortedProcesses = [...(data?.processes ?? [])].sort((a, b) =>
    category === 'ram' ? b.memory_percent - a.memory_percent : b.cpu_percent - a.cpu_percent
  );

  const sortedDrives = [...(data?.drives ?? [])].sort((a, b) => b.percent - a.percent);

  const containersCpu =
    data?.system.containers_cpu_percent ??
    Number((data?.containers ?? []).reduce((acc, c) => acc + c.cpu_percent, 0).toFixed(2));
  const containersMemMb =
    data?.system.containers_memory_mb ??
    Number((data?.containers ?? []).reduce((acc, c) => acc + c.memory_mb, 0).toFixed(1));
  const totalMemMb = data ? Math.max(1, data.system.memory_total_bytes / (1024 * 1024)) : 1;
  const containersMemPct =
    data?.system.containers_memory_percent ?? Number(((containersMemMb / totalMemMb) * 100).toFixed(2));

  const hostOtherCpu =
    data?.system.host_other_cpu_percent ??
    Number(Math.max(0, (data?.system.cpu_percent ?? 0) - containersCpu).toFixed(2));
  const hostOtherMemMb =
    data?.system.host_other_memory_mb ??
    Number(
      Math.max(0, ((data?.system.memory_used_bytes ?? 0) / (1024 * 1024)) - containersMemMb).toFixed(1)
    );
  const hostOtherMemPct =
    data?.system.host_other_memory_percent ??
    Number(Math.max(0, (data?.system.memory_percent ?? 0) - containersMemPct).toFixed(2));

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <BackButton onClick={onBack} title="Back to Dashboard" />
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold tracking-tight text-ng-primary">
              Resource Usage Breakdown
            </h2>
            <p className="truncate text-xs text-ng-secondary">
              Full host + container accounting ·{' '}
              {data ? `${data.sample_count} sample${data.sample_count === 1 ? '' : 's'}` : 'Loading...'}
            </p>
          </div>
        </div>

        <button
          onClick={() => loadBreakdown(windowFilter)}
          disabled={loading}
          className="btn-glass inline-flex self-start items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold sm:self-auto"
        >
          <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Category & Time Window Filters */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3">
        <div className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((cat) => {
            const Icon = cat.icon;
            const active = category === cat.id;
            return (
              <button
                key={cat.id}
                onClick={() => setCategory(cat.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                  active ? 'btn-neon' : 'glass-well text-ng-secondary hover:text-ng-primary'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {cat.label}
              </button>
            );
          })}
        </div>

        <div className="glass-well flex items-center gap-1 rounded-xl p-1">
          {WINDOWS.map((w) => {
            const active = windowFilter === w.id;
            return (
              <button
                key={w.id}
                onClick={() => setWindowFilter(w.id)}
                className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                  active
                    ? 'bg-[#8B5CF6]/20 text-[#8B5CF6] dark:text-[#00F0FF]'
                    : 'text-ng-muted hover:text-ng-primary'
                }`}
              >
                {w.label}
              </button>
            );
          })}
        </div>
      </div>

      {!data && loading ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-sm text-ng-secondary">
          Loading breakdown...
        </div>
      ) : !data && error ? (
        <div className="glass-panel flex flex-col items-center justify-center gap-3 rounded-2xl p-8 text-center">
          <p className="text-sm font-semibold text-ng-primary">Breakdown unavailable</p>
          <p className="max-w-md text-xs text-ng-secondary">{error}</p>
          <button
            type="button"
            onClick={() => void loadBreakdown(windowFilter)}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
          >
            <RefreshCw className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" /> Retry
          </button>
        </div>
      ) : data ? (
        <div className="space-y-4">
          {error && (
            <div className="glass-panel flex items-center justify-between gap-3 rounded-2xl border-amber-500/35 px-4 py-3 text-xs">
              <span className="text-ng-secondary">{error}</span>
              <button
                type="button"
                onClick={() => void loadBreakdown(windowFilter)}
                className="btn-glass shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold"
              >
                Retry
              </button>
            </div>
          )}
          {/* System Total Banner + Containers vs Host OS Split */}
          {category !== 'health' && (
            <div className="glass-panel overflow-hidden rounded-2xl border-[#8B5CF6]/35 p-5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-xs font-semibold uppercase tracking-wider text-[#8B5CF6] dark:text-[#00F0FF]">
                    Total Server {category === 'cpu' ? 'CPU' : 'RAM'} ({WINDOWS.find((w) => w.id === windowFilter)?.label})
                  </span>
                  <p className="mt-0.5 text-xs text-ng-secondary">
                    {category === 'ram'
                      ? `${formatBytes(data.system.memory_used_bytes)} / ${formatBytes(data.system.memory_total_bytes)}`
                      : 'Host-wide CPU utilization (containers + OS & system services)'}
                  </p>
                </div>
                <span className="font-mono text-2xl font-bold text-ng-primary">
                  {category === 'cpu' ? `${data.system.cpu_percent}%` : `${data.system.memory_percent}%`}
                </span>
              </div>

              <div className="neon-track mt-3.5 h-2.5 overflow-hidden rounded-full">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#8B5CF6] to-[#00F0FF] shadow-[0_0_12px_rgba(0,240,255,0.45)] transition-all"
                  style={{
                    width: `${Math.min(
                      100,
                      category === 'cpu' ? data.system.cpu_percent : data.system.memory_percent
                    )}%`,
                  }}
                />
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2.5 text-xs">
                <div className="glass-well rounded-xl p-3">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-ng-muted">
                    Docker Containers
                  </span>
                  <span className="mt-0.5 block font-mono text-sm font-bold text-[#8B5CF6] dark:text-[#00F0FF]">
                    {category === 'cpu'
                      ? `${containersCpu.toFixed(1)}%`
                      : `${containersMemPct.toFixed(1)}% (${formatBytes(containersMemMb * 1024 * 1024)})`}
                  </span>
                </div>
                <div className="glass-well rounded-xl p-3">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-ng-muted">
                    Host OS, Kernel & System
                  </span>
                  <span className="mt-0.5 block font-mono text-sm font-bold text-[#FF2A85]">
                    {category === 'cpu'
                      ? `${hostOtherCpu.toFixed(1)}%`
                      : `${hostOtherMemPct.toFixed(1)}% (${formatBytes(hostOtherMemMb * 1024 * 1024)})`}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Health: Drives + Diagnostic Checks */}
          {category === 'health' && (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="glass-panel overflow-hidden rounded-2xl p-5">
                <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ng-primary">
                  <HardDrive className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                  Storage Capacity (by % used)
                </h3>
                <div className="space-y-2.5">
                  {sortedDrives.map((d) => (
                    <div key={d.path} className="glass-well rounded-xl p-3">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-mono font-medium text-ng-primary">{d.path}</span>
                        <span className="shrink-0 font-mono font-bold text-ng-primary">{d.percent}%</span>
                      </div>
                      <div className="neon-track mt-2 h-2 overflow-hidden rounded-full">
                        <div
                          className={`h-full rounded-full ${
                            d.percent > 85
                              ? 'bg-gradient-to-r from-[#FF2A85] to-rose-500'
                              : d.percent > 70
                                ? 'bg-gradient-to-r from-amber-400 to-[#FF2A85]'
                                : 'bg-gradient-to-r from-emerald-400 to-[#00F0FF]'
                          }`}
                          style={{ width: `${Math.min(100, d.percent)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="glass-panel overflow-hidden rounded-2xl p-5">
                <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ng-primary">
                  <ShieldCheck className="h-4 w-4 text-emerald-500 dark:text-emerald-400" />
                  Service & VPN Health Checks
                </h3>
                <div className="space-y-2">
                  {data.checks.map((c) => (
                    <div
                      key={c.id}
                      className="glass-well flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-xs"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        {c.ok ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500 dark:text-emerald-400" />
                        ) : (
                          <ShieldAlert className="h-4 w-4 shrink-0 text-[#FF2A85]" />
                        )}
                        <span className="truncate font-medium text-ng-primary">{c.name}</span>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                          c.ok
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                            : 'bg-[#FF2A85]/15 text-[#FF2A85]'
                        }`}
                      >
                        {c.ok ? 'OK' : 'FAIL'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Container List sorted by percentage used */}
          <div className="glass-panel overflow-hidden rounded-2xl p-5">
            <h3 className="mb-3 text-sm font-semibold text-ng-primary">
              Docker Containers ({sortedContainers.length}) — by{' '}
              {category === 'ram' ? 'RAM %' : category === 'cpu' ? 'Host CPU %' : 'Resource Usage'}
            </h3>
            <div className="glass-well divide-y divide-ng overflow-hidden rounded-xl">
              {sortedContainers.map((c) => {
                const pct =
                  category === 'ram'
                    ? c.memory_percent
                    : category === 'cpu'
                      ? c.cpu_percent
                      : Number(Math.max(c.cpu_percent, c.memory_percent).toFixed(2));
                const barWidth = Math.min(100, Math.max(0, pct));
                return (
                  <div key={c.id} className="space-y-2 px-4 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <Box
                          className={`h-4 w-4 shrink-0 ${
                            c.state === 'running' ? 'text-emerald-500 dark:text-emerald-400' : 'text-ng-muted'
                          }`}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-ng-primary">{c.name}</p>
                          <p className="truncate font-mono text-[11px] text-ng-muted">
                            {c.state} · {c.memory_mb} MB RAM · {c.cpu_percent}% CPU
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-xs font-bold text-ng-primary">
                        {pct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="neon-track h-1.5 overflow-hidden rounded-full">
                      <div
                        className={`h-full rounded-full transition-all ${
                          pct > 80
                            ? 'bg-gradient-to-r from-[#FF2A85] to-rose-500'
                            : pct > 50
                              ? 'bg-gradient-to-r from-amber-400 to-[#FF2A85]'
                              : 'bg-gradient-to-r from-[#8B5CF6] to-[#00F0FF]'
                        }`}
                        style={{ width: `${barWidth}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Host OS & System Services Breakdown */}
          {category !== 'health' && (
            <div className="glass-panel overflow-hidden rounded-2xl p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-ng-primary">
                  <Server className="h-4 w-4 text-[#FF2A85]" />
                  Host OS, Kernel & System Processes
                </h3>
                <span className="font-mono text-xs font-semibold text-[#FF2A85]">
                  {category === 'cpu'
                    ? `${hostOtherCpu.toFixed(1)}% non-container`
                    : `${hostOtherMemPct.toFixed(1)}% non-container`}
                </span>
              </div>
              <div className="glass-well divide-y divide-ng overflow-hidden rounded-xl">
                {sortedProcesses.map((proc) => {
                  const pct = category === 'ram' ? proc.memory_percent : proc.cpu_percent;
                  return (
                    <div key={`${proc.pid}-${proc.name}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono font-semibold text-ng-primary">{proc.name}</p>
                        <p className="truncate font-mono text-[11px] text-ng-muted">
                          PID {proc.pid} · {proc.memory_mb} MB RAM · {proc.cpu_percent}% CPU
                        </p>
                      </div>
                      <span className="shrink-0 font-mono text-xs font-bold text-ng-primary">
                        {pct.toFixed(1)}%
                      </span>
                    </div>
                  );
                })}
                <div className="flex items-center justify-between gap-3 bg-[#FF2A85]/5 px-4 py-2.5 text-xs">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-ng-primary">
                      Linux Kernel, Docker Daemon, Tailscale & OS Buffers
                    </p>
                    <p className="text-[11px] text-ng-muted">
                      Remaining host utilization outside Docker containers
                    </p>
                  </div>
                  <span className="shrink-0 font-mono text-xs font-bold text-[#FF2A85]">
                    {category === 'cpu'
                      ? `${hostOtherCpu.toFixed(1)}%`
                      : `${hostOtherMemPct.toFixed(1)}%`}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
