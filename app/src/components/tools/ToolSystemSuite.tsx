import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Archive,
  Clock,
  Download,
  HardDrive,
  Play,
  RefreshCw,
  Server,
  Zap,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import type { ActionResult, ToolSystemResponse } from '../../types';

interface ToolSystemSuiteProps {
  client: AgentClient;
  serviceId: string;
  serviceName: string;
  onActionResult: (res: ActionResult) => void;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(1)} ${units[idx]}`;
}

export function ToolSystemSuite({
  client,
  serviceId,
  serviceName,
  onActionResult,
}: ToolSystemSuiteProps) {
  const [sys, setSys] = useState<ToolSystemResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const loadSystem = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await client.toolSystem(serviceId);
      setSys(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load system suite');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSystem();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceId]);

  const runAction = async (action: string, payload?: Record<string, unknown>) => {
    setBusy(action + String(payload?.taskName ?? ''));
    try {
      const res = await client.runToolSystemAction(serviceId, action, payload);
      onActionResult({ ok: res.ok, module: 'system', action, message: res.message, data: {} });
      await loadSystem();
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'system',
        action,
        message: err instanceof Error ? err.message : `System action '${action}' failed.`,
        data: {},
      });
    } finally {
      setBusy(null);
    }
  };

  if (loading && !sys) {
    return (
      <div className="glass-panel rounded-2xl p-8 text-center text-sm text-ng-secondary">
        Loading {serviceName} system suite...
      </div>
    );
  }

  if (error) {
    return (
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border-[#FF2A85]/40 p-5 text-xs text-[#FF2A85]">
        <span>{error}</span>
        <button onClick={loadSystem} className="btn-glass rounded-xl px-3 py-1.5 text-xs font-semibold">
          Retry
        </button>
      </div>
    );
  }

  if (!sys) return null;

  const statusEntries = Object.entries(sys.status).filter(
    ([, v]) => v !== null && v !== undefined && typeof v !== 'object' && String(v) !== ''
  );

  return (
    <div className="space-y-5">
      {/* System Actions Bar */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-2 rounded-2xl p-3">
        <div className="flex flex-wrap gap-2">
          {sys.actions.filter((act) => !['docker_restart', 'docker_stop', 'docker_start'].includes(act.id)).map((act) => (
            <button
              key={act.id}
              type="button"
              disabled={busy !== null}
              onClick={() => runAction(act.id)}
              className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
            >
              <Zap className="h-3.5 w-3.5" />
              {busy === act.id ? 'Running...' : act.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={loadSystem}
          disabled={loading}
          className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
        >
          <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Health Warnings */}
      {sys.health.length > 0 && (
        <div className="glass-panel rounded-2xl border-amber-500/35 p-4">
          <h3 className="mb-2.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-500">
            <AlertTriangle className="h-4 w-4" />
            Health Checks ({sys.health.length})
          </h3>
          <div className="space-y-2">
            {sys.health.map((h, i) => (
              <div key={i} className="glass-well flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-xs">
                <div>
                  <span className="font-semibold text-ng-primary">{h.source || h.type || 'Check'}: </span>
                  <span className="text-ng-secondary">{h.message}</span>
                </div>
                {h.wikiUrl && (
                  <a
                    href={h.wikiUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-[11px] text-[#8B5CF6] underline dark:text-[#00F0FF]"
                  >
                    Docs
                  </a>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* System Status Info */}
      {statusEntries.length > 0 && (
        <div className="glass-panel rounded-2xl p-5">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-ng-primary">
            <Server className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
            System Status
          </h3>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            {statusEntries.slice(0, 16).map(([k, v]) => (
              <div key={k} className="glass-well overflow-hidden rounded-xl p-3">
                <span className="block truncate font-mono text-[10px] uppercase text-ng-muted">{k}</span>
                <span className="mt-1 block truncate font-mono text-xs font-semibold text-ng-primary">
                  {String(v)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Disk Space */}
      {sys.disks.length > 0 && (
        <div className="glass-panel rounded-2xl p-5">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-ng-primary">
            <HardDrive className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
            Disk Space
          </h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {sys.disks.map((d, i) => {
              const total = d.totalSpace || 0;
              const free = d.freeSpace || 0;
              const usedPct = total > 0 ? Math.min(100, Math.round(((total - free) / total) * 100)) : 0;
              return (
                <div key={i} className="glass-well rounded-xl p-3.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="truncate font-mono font-semibold text-ng-primary">
                      {d.path || d.label || `Disk ${i + 1}`}
                    </span>
                    <span className="font-mono text-[11px] text-ng-muted">
                      {formatBytes(free)} free / {formatBytes(total)}
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-black/20">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#8B5CF6] to-[#00F0FF]"
                      style={{ width: `${usedPct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Scheduled Tasks */}
      {sys.tasks.length > 0 && (
        <div className="glass-panel rounded-2xl p-5">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-ng-primary">
            <Clock className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
            Scheduled Tasks ({sys.tasks.length})
          </h3>
          <div className="space-y-2">
            {sys.tasks.map((t, i) => {
              const taskKey = String(t.taskName || t.id || t.name || '');
              return (
                <div
                  key={taskKey || i}
                  className="glass-well flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-ng-primary">
                      {t.name || t.taskName}
                    </span>
                    <span className="block truncate font-mono text-[10px] text-ng-muted">
                      {t.state ? `${t.state} · ` : ''}
                      {t.interval ? `Every ${t.interval}m · ` : ''}
                      {t.lastExecution ? `Last: ${new Date(t.lastExecution).toLocaleString()}` : ''}
                    </span>
                  </div>
                  {taskKey && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => runAction('run_task', { taskName: taskKey })}
                      className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
                    >
                      <Play className="h-3 w-3 text-[#8B5CF6] dark:text-[#00F0FF]" />
                      Run
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Backups & Updates */}
      {(sys.backups.length > 0 || sys.updates.length > 0) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {sys.backups.length > 0 && (
            <div className="glass-panel rounded-2xl p-5">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-ng-primary">
                <Archive className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                Backups ({sys.backups.length})
              </h3>
              <div className="space-y-2">
                {sys.backups.slice(0, 10).map((b, i) => (
                  <div key={b.id ?? i} className="glass-well flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs">
                    <span className="truncate font-mono text-ng-primary">{b.name}</span>
                    <span className="shrink-0 font-mono text-[10px] text-ng-muted">
                      {formatBytes(b.size)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {sys.updates.length > 0 && (
            <div className="glass-panel rounded-2xl p-5">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-ng-primary">
                <Download className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                Updates
              </h3>
              <div className="space-y-2">
                {sys.updates.slice(0, 6).map((u, i) => (
                  <div key={u.version ?? i} className="glass-well flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs">
                    <div>
                      <span className="font-mono font-bold text-ng-primary">v{u.version}</span>
                      {u.branch && <span className="ml-2 text-[10px] text-ng-muted">({u.branch})</span>}
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        u.installed
                          ? 'bg-emerald-500/15 text-emerald-500'
                          : u.installable
                            ? 'bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#00F0FF]'
                            : 'text-ng-muted'
                      }`}
                    >
                      {u.installed ? 'Installed' : u.installable ? 'Available' : 'Release'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Recent App Events */}
      {sys.events.length > 0 && (
        <div className="glass-panel rounded-2xl p-5">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-ng-primary">
            <Activity className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
            Recent Events ({sys.events.length})
          </h3>
          <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
            {sys.events.map((ev, i) => (
              <div key={i} className="glass-well rounded-xl px-3 py-2 font-mono text-[11px]">
                <div className="flex items-center justify-between gap-2 text-[10px] text-ng-muted">
                  <span className="font-semibold uppercase text-[#8B5CF6] dark:text-[#00F0FF]">
                    {ev.level} · {ev.logger}
                  </span>
                  <span>{ev.time}</span>
                </div>
                <p className="mt-0.5 break-words text-ng-primary">{ev.message}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
