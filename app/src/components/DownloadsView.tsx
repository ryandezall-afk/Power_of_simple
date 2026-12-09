import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  CheckCircle2,
  Clock,
  Info,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { AgentClient } from '../lib/api';
import { formatBytes, formatEta, formatSpeed } from '../lib/format';
import type { ActionResult, DownloadItem } from '../types';

interface DownloadsViewProps {
  client: AgentClient;
  liveDownloads?: DownloadItem[] | null;
  onActionResult: (res: ActionResult) => void;
}

type FilterMode = 'all' | 'active' | 'library' | 'phantom';

function formatRequestedTime(epochSec?: number | null): string {
  if (!epochSec) return 'Unknown time';
  const ms = epochSec * 1000;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  let rel: string;
  if (diffSec < 60) rel = 'just now';
  else if (diffSec < 3600) rel = `${Math.floor(diffSec / 60)}m ago`;
  else if (diffSec < 86400) rel = `${Math.floor(diffSec / 3600)}h ago`;
  else rel = `${Math.floor(diffSec / 86400)}d ago`;

  const exact = new Date(ms).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${rel} · ${exact}`;
}

export function DownloadsView({ client, liveDownloads, onActionResult }: DownloadsViewProps) {
  const [items, setItems] = useState<DownloadItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterMode>('all');
  const [confirmDelete, setConfirmDelete] = useState<DownloadItem | null>(null);

  const fetchDownloads = async () => {
    setLoading(true);
    try {
      setItems(await client.downloads());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDownloads();
  }, [client]);

  useEffect(() => {
    if (liveDownloads) {
      setItems(liveDownloads);
    }
  }, [liveDownloads]);

  const handleToggle = async (item: DownloadItem, action: 'pause' | 'resume') => {
    setBusyId(item.id);
    try {
      const res = await client.dispatchAction('downloads', action, {
        id: item.id,
        hashes: item.id,
        source: item.source,
      });
      onActionResult(res);
      await fetchDownloads();
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (item: DownloadItem, deleteFiles: boolean) => {
    setBusyId(item.id);
    setConfirmDelete(null);
    try {
      const res = await client.dispatchAction('downloads', 'delete', {
        id: item.id,
        hashes: item.id,
        source: item.source,
        delete_files: deleteFiles,
      });
      onActionResult(res);
      await fetchDownloads();
    } finally {
      setBusyId(null);
    }
  };

  const handleCleanupStale = async (deleteFiles: boolean) => {
    setBusyId('cleanup');
    try {
      const res = await client.dispatchAction('downloads', 'cleanup_stale', {
        delete_files: deleteFiles,
      });
      onActionResult(res);
      await fetchDownloads();
    } finally {
      setBusyId(null);
    }
  };

  const counts = useMemo(() => {
    const library = items.filter((i) => i.in_library).length;
    const phantom = items.filter((i) => i.is_phantom).length;
    const active = items.filter((i) => !i.is_phantom && i.progress < 99.9).length;
    const cleanable = items.filter((i) => i.is_phantom || (i.in_library && i.progress >= 99.9)).length;
    return { all: items.length, active, library, phantom, cleanable };
  }, [items]);

  const filteredItems = useMemo(() => {
    if (filter === 'active') return items.filter((i) => !i.is_phantom && i.progress < 99.9);
    if (filter === 'library') return items.filter((i) => i.in_library);
    if (filter === 'phantom') return items.filter((i) => i.is_phantom);
    return items;
  }, [items, filter]);

  const totalDown = items.reduce((acc, i) => acc + i.download_speed_bps, 0);

  return (
    <div className="space-y-5">
      {/* Mobile-Safe Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-xl font-bold tracking-tight text-ng-primary">Active Downloads</h2>
          <p className="text-xs text-ng-secondary">
            {items.length} item(s) · Total speed{' '}
            <span className="font-mono font-semibold text-[#8B5CF6] dark:text-[#00F0FF]">
              {formatSpeed(totalDown)}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {counts.cleanable > 0 && (
            <button
              type="button"
              disabled={busyId !== null}
              onClick={() => handleCleanupStale(false)}
              className="btn-neon-magenta inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Clean Up ({counts.cleanable})
            </button>
          )}
          <button
            type="button"
            onClick={fetchDownloads}
            disabled={loading}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Filter Pills */}
      {items.length > 0 && (
        <div className="glass-panel flex gap-1.5 overflow-x-auto rounded-2xl p-1.5">
          {[
            { id: 'all' as FilterMode, label: `All (${counts.all})` },
            { id: 'active' as FilterMode, label: `Downloading (${counts.active})` },
            { id: 'library' as FilterMode, label: `In Library (${counts.library})` },
            { id: 'phantom' as FilterMode, label: `Phantom / Stuck (${counts.phantom})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                filter === tab.id ? 'btn-neon' : 'text-ng-secondary hover:text-ng-primary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}

      {filteredItems.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center text-sm text-ng-secondary">
          {items.length === 0
            ? 'No active downloads in qBittorrent, Sonarr, or Radarr.'
            : 'No downloads match this filter.'}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredItems.map((item) => {
            const stateL = item.status.toLowerCase();
            const isPaused = stateL.includes('paused') || stateL.includes('stopped');
            const isBusy = busyId === item.id;

            return (
              <div
                key={`${item.source}-${item.id}`}
                className={`glass-panel glass-panel-hover overflow-hidden rounded-2xl p-4 sm:p-5 ${
                  item.is_phantom
                    ? 'border-[#FF2A85]/40'
                    : item.in_library
                      ? 'border-emerald-500/35'
                      : ''
                }`}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start gap-2.5">
                      <div
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                          item.is_phantom
                            ? 'bg-[#FF2A85]/15 text-[#FF2A85]'
                            : item.in_library
                              ? 'bg-emerald-500/15 text-emerald-500 dark:text-emerald-400'
                              : 'bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#00F0FF]'
                        }`}
                      >
                        {item.is_phantom ? (
                          <AlertTriangle className="h-4 w-4" />
                        ) : item.in_library ? (
                          <CheckCircle2 className="h-4 w-4" />
                        ) : (
                          <ArrowDownToLine className="h-4 w-4" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3 className="break-words text-sm font-bold text-ng-primary">
                          {item.media_label || item.title}
                        </h3>
                        {item.media_label && (
                          <p className="mt-0.5 truncate font-mono text-[11px] text-ng-muted">
                            {item.title}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Badges Row */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="rounded-lg bg-[#8B5CF6]/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#8B5CF6] dark:text-violet-300">
                        {item.source}
                      </span>
                      <span className="glass-well rounded-lg px-2 py-0.5 font-medium capitalize text-ng-secondary">
                        {item.status}
                      </span>
                      {item.in_library && (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 font-semibold text-emerald-600 dark:text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" /> Already in Library
                        </span>
                      )}
                      {item.is_phantom && (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-[#FF2A85]/35 bg-[#FF2A85]/12 px-2 py-0.5 font-semibold text-[#FF2A85]">
                          <AlertTriangle className="h-3 w-3" /> Phantom / Stuck
                        </span>
                      )}
                    </div>

                    {/* Why & When Requested */}
                    <div className="glass-well mt-2.5 space-y-1 rounded-xl px-3 py-2 text-[11px] text-ng-secondary">
                      {item.reason && (
                        <div className="flex items-start gap-1.5">
                          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#8B5CF6] dark:text-[#00F0FF]" />
                          <span className="break-words">{item.reason}</span>
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ng-muted">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3 shrink-0" />
                          Requested: <strong className="font-medium text-ng-secondary">{formatRequestedTime(item.added_at)}</strong>
                        </span>
                        <span className="font-mono">
                          {formatBytes(item.downloaded_bytes)} / {formatBytes(item.size_bytes)}
                        </span>
                        {typeof item.seeds === 'number' && (
                          <span className="font-mono">{item.seeds} seed{item.seeds === 1 ? '' : 's'}</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Action Buttons (wrap cleanly on mobile) */}
                  <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                    {item.source === 'qbittorrent' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleToggle(item, isPaused ? 'resume' : 'pause')}
                        className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold disabled:opacity-50"
                      >
                        {isPaused ? (
                          <Play className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
                        ) : (
                          <Pause className="h-3.5 w-3.5 text-amber-500" />
                        )}
                        {isPaused ? 'Resume' : 'Stop'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setConfirmDelete(item)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#FF2A85]/35 bg-[#FF2A85]/12 px-3 py-2 text-xs font-semibold text-[#FF2A85] transition hover:bg-[#FF2A85]/20 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove
                    </button>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="neon-track mt-3.5 h-2 overflow-hidden rounded-full">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      item.is_phantom
                        ? 'bg-gradient-to-r from-[#FF2A85] to-rose-500'
                        : isPaused
                          ? 'bg-amber-400/80'
                          : 'bg-gradient-to-r from-[#8B5CF6] via-[#00F0FF] to-[#FF2A85] shadow-[0_0_10px_rgba(0,240,255,0.4)]'
                    }`}
                    style={{ width: `${Math.min(100, item.progress)}%` }}
                  />
                </div>

                <div className="mt-2 flex flex-wrap justify-between gap-2 font-mono text-xs text-ng-muted">
                  <span className="font-semibold text-ng-primary">{item.progress}%</span>
                  <span>
                    {formatSpeed(item.download_speed_bps)} · ETA {formatEta(item.eta_seconds)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Confirm Remove Download Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
          <div className="glass-modal w-full max-w-md rounded-2xl border-[#FF2A85]/40 p-5">
            <h3 className="text-base font-bold text-ng-primary">Remove Download</h3>
            <p className="mt-1.5 break-words text-xs text-ng-secondary">
              Choose how to remove <strong className="text-ng-primary">{confirmDelete.media_label || confirmDelete.title}</strong>:
            </p>
            {confirmDelete.in_library && (
              <p className="mt-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                This item is already in your media library, so stopping & removing it will not affect your library copy.
              </p>
            )}
            <div className="mt-5 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => handleRemove(confirmDelete, false)}
                className="btn-glass w-full rounded-xl px-4 py-2.5 text-xs font-semibold"
              >
                Remove from List Only (Keep Downloaded Files)
              </button>
              <button
                type="button"
                onClick={() => handleRemove(confirmDelete, true)}
                className="btn-neon-magenta w-full rounded-xl px-4 py-2.5 text-xs font-semibold"
              >
                Remove & Delete Downloaded Files
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="w-full rounded-xl px-4 py-2 text-xs font-medium text-ng-muted hover:text-ng-primary"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
