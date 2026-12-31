import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  CheckCircle2,
  Clock,
  FolderInput,
  Info,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import { formatBytes, formatEta, formatSpeed } from '../../lib/format';
import { useEscapeKey } from '../../lib/useEscapeKey';
import {
  getSessionCache,
  getSessionCacheEntry,
  loadWarmState,
  patchWarmState,
  setSessionCache,
} from '../../lib/viewCache';
import type { ActionResult, DownloadItem, DownloadsQueueScanItem, DownloadsQueueScanResponse } from '../../types';
import { ConfirmModal } from '../ui/ConfirmModal';

interface DownloadsViewProps {
  client: AgentClient;
  liveDownloads?: DownloadItem[] | null;
  onActionResult: (res: ActionResult) => void;
  refreshKey?: number;
  isActive?: boolean;
}

type FilterMode = 'all' | 'downloading' | 'queued' | 'requested';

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

export function DownloadsView({ client, liveDownloads, onActionResult, refreshKey = 0, isActive = true }: DownloadsViewProps) {
  const cacheKey = 'getBaseUrl' in client && typeof client.getBaseUrl === 'function' ? client.getBaseUrl() : null;
  const readCachedDownloads = () =>
    liveDownloads ?? getSessionCache<DownloadItem[]>(cacheKey, 'downloads') ?? loadWarmState(cacheKey)?.downloads ?? [];
  const [items, setItems] = useState<DownloadItem[]>(() => readCachedDownloads());
  const hasItemsRef = useRef(items.length > 0);
  hasItemsRef.current = items.length > 0;
  const [loading, setLoading] = useState(() => !hasItemsRef.current);
  const [loadError, setLoadError] = useState<string | null>(null);
  const lastFetchedAtRef = useRef<number>(
    getSessionCacheEntry<DownloadItem[]>(cacheKey, 'downloads')?.updatedAt ?? 0
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterMode>('all');
  const [confirmDelete, setConfirmDelete] = useState<DownloadItem | null>(null);
  const [confirmCleanupAll, setConfirmCleanupAll] = useState(false);
  const [confirmDeleteScanned, setConfirmDeleteScanned] = useState<DownloadsQueueScanItem | null>(null);
  const [selectedAttentionKeys, setSelectedAttentionKeys] = useState<string[]>([]);
  const [confirmDeleteSelectedAttention, setConfirmDeleteSelectedAttention] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupLoading, setCleanupLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [queueScan, setQueueScan] = useState<DownloadsQueueScanResponse | null>(null);
  const [moveTarget, setMoveTarget] = useState<DownloadsQueueScanItem | null>(null);
  const [moveDestination, setMoveDestination] = useState('');
  const [moveMode, setMoveMode] = useState<'move' | 'copy'>('move');

  const fetchDownloads = async (background = false) => {
    if (!background || !hasItemsRef.current) setLoading(true);
    if (!hasItemsRef.current) setLoadError(null);
    try {
      const next = await client.downloads();
      setItems(next);
      setLoadError(null);
      lastFetchedAtRef.current = Date.now();
      if (cacheKey) {
        setSessionCache(cacheKey, 'downloads', next, lastFetchedAtRef.current);
        patchWarmState(cacheKey, { downloads: next });
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load active downloads.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchDownloads(hasItemsRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, refreshKey]);

  useEffect(() => {
    if (!isActive) return;
    if (Date.now() - lastFetchedAtRef.current > 10_000) {
      void fetchDownloads(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive]);

  useEffect(() => {
    if (liveDownloads) {
      setItems(liveDownloads);
      if (cacheKey) {
        setSessionCache(cacheKey, 'downloads', liveDownloads);
      }
    }
  }, [liveDownloads, cacheKey]);

  useEscapeKey(
    isActive && (cleanupOpen || Boolean(moveTarget) || Boolean(confirmDelete) || confirmCleanupAll || Boolean(confirmDeleteScanned) || confirmDeleteSelectedAttention) && busyId === null,
    () => {
      if (moveTarget) setMoveTarget(null);
      else if (confirmDeleteScanned) setConfirmDeleteScanned(null);
      else if (confirmDeleteSelectedAttention) setConfirmDeleteSelectedAttention(false);
      else if (confirmCleanupAll) setConfirmCleanupAll(false);
      else if (confirmDelete) setConfirmDelete(null);
      else if (cleanupOpen) setCleanupOpen(false);
    }
  );

  const openCleanupModal = async () => {
    setCleanupOpen(true);
    setCleanupLoading(true);
    setScanError(null);
    setSelectedAttentionKeys([]);
    try {
      setQueueScan(await client.downloadsQueueScan());
    } catch (err) {
      setQueueScan(null);
      setScanError(err instanceof Error ? err.message : 'Failed to scan downloads queue.');
    } finally {
      setCleanupLoading(false);
    }
  };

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
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'downloads',
        action,
        message: err instanceof Error ? err.message : `Failed to ${action} download.`,
        data: {},
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleFixAction = async (item: DownloadItem) => {
    if (!item.fix_action) return;
    setBusyId(`fix:${item.id}`);
    try {
      const res = await client.dispatchAction('downloads', item.fix_action.action, {
        source: item.fix_action.source,
        id: item.id,
        hashes: item.id,
        ...(item.fix_action.payload ?? {}),
      });
      onActionResult(res);
      await fetchDownloads();
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'downloads',
        action: item.fix_action.action,
        message: err instanceof Error ? err.message : 'Fix action failed.',
        data: {},
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (item: DownloadItem, deleteFiles: boolean) => {
    setBusyId(item.id);
    try {
      const res = await client.dispatchAction('downloads', 'delete', {
        id: item.id,
        hashes: item.id,
        source: item.source,
        delete_files: deleteFiles,
      });
      onActionResult(res);
      await fetchDownloads();
      setConfirmDelete(null);
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'downloads',
        action: 'delete',
        message: err instanceof Error ? err.message : 'Failed to remove download.',
        data: {},
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleCleanupAll = async () => {
    setBusyId('cleanup');
    try {
      const resStale = await client.dispatchAction('downloads', 'cleanup_stale', {
        delete_files: false,
      });
      const resDisk = await client.dispatchAction('storage', 'cleanup_downloads', {});
      onActionResult({
        ok: resStale.ok || resDisk.ok,
        module: 'downloads',
        action: 'cleanup',
        message: `${resStale.message} ${resDisk.message}`.trim(),
        data: {},
      });
      await fetchDownloads();
      setQueueScan(await client.downloadsQueueScan());
      setConfirmCleanupAll(false);
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'downloads',
        action: 'cleanup',
        message: err instanceof Error ? err.message : 'Cleanup failed.',
        data: {},
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteScannedItem = async (item: DownloadsQueueScanItem) => {
    setBusyId(`scan:${item.id}`);
    try {
      let res: ActionResult;
      if (item.source === 'disk' && item.path) {
        res = await client.dispatchAction('storage', 'delete_files', { paths: [item.path] });
      } else {
        res = await client.dispatchAction('downloads', 'delete', {
          id: item.id,
          hashes: item.id,
          source: item.source,
          delete_files: !item.is_hardlink,
        });
      }
      onActionResult(res);
      await fetchDownloads();
      setQueueScan(await client.downloadsQueueScan());
      setConfirmDeleteScanned(null);
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'downloads',
        action: 'delete',
        message: err instanceof Error ? err.message : 'Failed to delete scanned item.',
        data: {},
      });
    } finally {
      setBusyId(null);
    }
  };

  const openMoveModal = (item: DownloadsQueueScanItem) => {
    setMoveTarget(item);
    setMoveDestination(item.suggested_destination || item.path || '');
    setMoveMode('move');
  };

  const handleMoveDownload = async () => {
    if (!moveTarget?.path || !moveDestination.trim()) return;
    setBusyId(`move:${moveTarget.id}`);
    try {
      const res = await client.dispatchAction('downloads', 'move_download', {
        path: moveTarget.path,
        destination: moveDestination.trim(),
        mode: moveMode,
      });
      onActionResult(res);
      setMoveTarget(null);
      await fetchDownloads();
      setQueueScan(await client.downloadsQueueScan());
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'downloads',
        action: 'move_download',
        message: err instanceof Error ? err.message : `Failed to ${moveMode} file.`,
        data: {},
      });
    } finally {
      setBusyId(null);
    }
  };

  const attentionItemKey = (item: DownloadsQueueScanItem) => `${item.source}:${item.id}`;
  const canDeleteAttentionItem = (item: DownloadsQueueScanItem) =>
    Boolean((item.source === 'disk' && item.path) || ['qbittorrent', 'sonarr', 'radarr'].includes(item.source));

  const handleDeleteSelectedAttention = async () => {
    if (!queueScan || selectedAttentionKeys.length === 0) return;
    const targets = queueScan.needs_attention.filter(
      (u) => selectedAttentionKeys.includes(attentionItemKey(u)) && canDeleteAttentionItem(u)
    );
    if (targets.length === 0) return;
    setBusyId('scan:batch');
    try {
      const diskPaths = targets.filter((u) => u.source === 'disk' && u.path).map((u) => u.path!);
      const queueTargets = targets.filter((u) => u.source !== 'disk');
      let okCount = 0;
      let lastMessage = '';
      if (diskPaths.length > 0) {
        const res = await client.dispatchAction('storage', 'delete_files', { paths: diskPaths });
        if (res.ok) okCount += diskPaths.length;
        lastMessage = res.message;
      }
      for (const item of queueTargets) {
        const res = await client.dispatchAction('downloads', 'delete', {
          id: item.id,
          hashes: item.id,
          source: item.source,
          delete_files: !item.is_hardlink,
        });
        if (res.ok) okCount += 1;
        lastMessage = res.message;
      }
      onActionResult({
        ok: okCount > 0,
        module: 'downloads',
        action: 'delete_selected',
        message: `Deleted ${okCount} of ${targets.length} selected item(s). ${lastMessage}`.trim(),
        data: { deleted: okCount, total: targets.length },
      });
      setSelectedAttentionKeys([]);
      setConfirmDeleteSelectedAttention(false);
      await fetchDownloads();
      setQueueScan(await client.downloadsQueueScan());
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'downloads',
        action: 'delete_selected',
        message: err instanceof Error ? err.message : 'Batch delete failed.',
        data: {},
      });
    } finally {
      setBusyId(null);
    }
  };

  const grouped = useMemo(() => {
    const downloading: DownloadItem[] = [];
    const queued: DownloadItem[] = [];
    const requested: DownloadItem[] = [];
    for (const item of items) {
      const b = item.bucket ?? (item.source === 'seerr' ? 'requested' : 'downloading');
      if (b === 'requested') requested.push(item);
      else if (b === 'queued') queued.push(item);
      else downloading.push(item);
    }
    return { downloading, queued, requested };
  }, [items]);

  const totalDown = items.reduce((acc, i) => acc + i.download_speed_bps, 0);

  const renderCard = (item: DownloadItem) => {
    const stateL = item.status.toLowerCase();
    const isPaused = stateL.includes('paused') || stateL.includes('stopped');
    const isBusy = busyId === item.id || busyId === `fix:${item.id}`;
    const isRequest = item.source === 'seerr';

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
                  <p className="mt-0.5 truncate font-mono text-[11px] text-ng-muted">{item.title}</p>
                )}
              </div>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="rounded-lg bg-[#8B5CF6]/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#8B5CF6] dark:text-violet-300">
                {item.source}
              </span>
              <span className="glass-well rounded-lg px-2 py-0.5 font-medium capitalize text-ng-secondary">
                {item.status}
              </span>
              {item.release_stage && (
                <span className="inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 font-semibold text-amber-700 dark:text-amber-300">
                  <Clock className="h-3 w-3" /> {item.release_stage}
                </span>
              )}
              {item.safe_to_delete ? (
                <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-600 dark:text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" /> Safe to Delete
                </span>
              ) : item.in_library ? (
                <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 font-semibold text-emerald-600 dark:text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" /> Already in Library
                </span>
              ) : null}
              {item.folder_status === 'wrong_folder' && (
                <span className="inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 font-semibold text-amber-600 dark:text-amber-300">
                  <AlertTriangle className="h-3 w-3" /> Wrong Folder
                </span>
              )}
              {item.is_phantom && !item.safe_to_delete && (
                <span className="inline-flex items-center gap-1 rounded-lg border border-[#FF2A85]/35 bg-[#FF2A85]/12 px-2 py-0.5 font-semibold text-[#FF2A85]">
                  <AlertTriangle className="h-3 w-3" /> Stuck / Attention Needed
                </span>
              )}
            </div>

            <div className="glass-well mt-2.5 space-y-1.5 rounded-xl px-3 py-2 text-[11px] text-ng-secondary">
              {item.diagnosis && (
                <div className="flex items-start gap-1.5 text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-words font-medium">{item.diagnosis}</span>
                </div>
              )}
              {item.matched_library_path && (
                <div className="truncate font-mono text-[10px] text-emerald-600 dark:text-emerald-300">
                  Library path: {item.matched_library_path}
                </div>
              )}
              {item.reason && (
                <div className="flex items-start gap-1.5">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#8B5CF6] dark:text-[#00F0FF]" />
                  <span className="break-words">{item.reason}</span>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ng-muted">
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3 w-3 shrink-0" />
                  Requested:{' '}
                  <strong className="font-medium text-ng-secondary">
                    {formatRequestedTime(item.added_at)}
                  </strong>
                </span>
                {item.size_bytes > 0 && (
                  <span className="font-mono">
                    {formatBytes(item.downloaded_bytes)} / {formatBytes(item.size_bytes)}
                  </span>
                )}
                {typeof item.seeds === 'number' && (
                  <span className="font-mono">
                    {item.seeds} seed{item.seeds === 1 ? '' : 's'}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            {item.fix_action && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleFixAction(item)}
                className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold disabled:opacity-50"
              >
                <Wrench className="h-3.5 w-3.5" />
                {busyId === `fix:${item.id}` ? 'Fixing...' : item.fix_action.label}
              </button>
            )}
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
            {!isRequest && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setConfirmDelete(item)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#FF2A85]/35 bg-[#FF2A85]/12 px-3 py-2 text-xs font-semibold text-[#FF2A85] transition hover:bg-[#FF2A85]/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove
              </button>
            )}
          </div>
        </div>

        {!isRequest && (
          <>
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
          </>
        )}
      </div>
    );
  };

  const renderSection = (title: string, list: DownloadItem[], emptyText: string) => (
    <div className="space-y-3">
      <div className="flex items-center justify-between px-1">
        <h3 className="text-xs font-bold uppercase tracking-wider text-ng-muted">
          {title} ({list.length})
        </h3>
      </div>
      {list.length === 0 ? (
        <div className="glass-panel rounded-2xl p-6 text-center text-xs text-ng-muted">{emptyText}</div>
      ) : (
        <div className="space-y-3">{list.map(renderCard)}</div>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Header with Clean Up ALWAYS visible */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-xl font-bold tracking-tight text-ng-primary">Active Downloads</h2>
          <p className="text-xs text-ng-secondary">
            {grouped.downloading.length} downloading · {grouped.queued.length} in queue ·{' '}
            {grouped.requested.length} requested ·{' '}
            <span className="font-mono font-semibold text-[#8B5CF6] dark:text-[#00F0FF]">
              {formatSpeed(totalDown)}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyId !== null}
            onClick={openCleanupModal}
            className="btn-neon-magenta inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Clean Up
          </button>
          <button
            type="button"
            onClick={() => void fetchDownloads(false)}
            disabled={loading}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${loading ? 'animate-spin' : ''}`}
            />
            Refresh
          </button>
        </div>
      </div>

      {loadError && (
        <div className="glass-panel flex items-center justify-between gap-3 rounded-2xl border-amber-500/35 px-4 py-3 text-xs">
          <span className="text-ng-secondary">{loadError}</span>
          <button
            type="button"
            onClick={() => void fetchDownloads()}
            className="btn-glass shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold"
          >
            Retry
          </button>
        </div>
      )}

      {/* Section Filter Pills */}
      <div className="glass-panel flex gap-1.5 overflow-x-auto rounded-2xl p-1.5">
        {[
          { id: 'all' as FilterMode, label: `All (${items.length})` },
          { id: 'downloading' as FilterMode, label: `Downloading (${grouped.downloading.length})` },
          { id: 'queued' as FilterMode, label: `In Queue (${grouped.queued.length})` },
          { id: 'requested' as FilterMode, label: `Requested (${grouped.requested.length})` },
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

      {(filter === 'all' || filter === 'downloading') &&
        renderSection('Downloading', grouped.downloading, 'Nothing actively downloading right now.')}

      {(filter === 'all' || filter === 'queued') &&
        renderSection('In Queue & Stalled', grouped.queued, 'No queued or stalled downloads.')}

      {(filter === 'all' || filter === 'requested') &&
        renderSection('Requested (Seerr)', grouped.requested, 'No pending media requests in Seerr.')}

      {/* Smart Queue & Downloads Scanner Modal */}
      {cleanupOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
          <div className="glass-modal flex max-h-[88vh] w-full max-w-2xl flex-col rounded-2xl p-5">
            <div className="mb-3 flex items-center justify-between border-b border-ng-subtle pb-3">
              <div>
                <h3 className="text-base font-bold text-ng-primary">Smart Queue & Downloads Scanner</h3>
                <p className="text-[11px] text-ng-secondary">
                  Verifies active downloads against your Media Library (exact files, normalized titles & anime alternate titles) and checks folder placement.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCleanupOpen(false)}
                className="btn-glass rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
              {cleanupLoading ? (
                <div className="py-10 text-center text-xs text-ng-secondary">
                  Scanning active queue, folder placement, and Media Library...
                </div>
              ) : scanError ? (
                <div className="rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/12 p-4 text-xs text-[#FF2A85]">
                  <p>{scanError}</p>
                  <button
                    type="button"
                    onClick={() => void openCleanupModal()}
                    className="btn-glass mt-3 rounded-lg px-3 py-1.5 text-xs font-semibold text-ng-primary"
                  >
                    Retry Scan
                  </button>
                </div>
              ) : queueScan ? (
                <>
                  <div className="glass-well flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 text-xs">
                    <div className="flex flex-wrap items-center gap-3">
                      <span>
                        <strong>{queueScan.summary.safe_count}</strong> Safe to Delete (
                        {formatBytes(queueScan.total_reclaimable_bytes)} reclaimable)
                      </span>
                      {queueScan.summary.wrong_folder_count > 0 && (
                        <span className="font-semibold text-amber-400">
                          {queueScan.summary.wrong_folder_count} Wrong Folder
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busyId !== null || queueScan.safe_to_delete.length === 0}
                      onClick={() => setConfirmCleanupAll(true)}
                      className="btn-neon-magenta inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {busyId === 'cleanup' ? 'Cleaning...' : 'Clean Up Safe Items'}
                    </button>
                  </div>

                  {queueScan.safe_to_delete.length > 0 && (
                    <div className="space-y-1.5">
                      <h4 className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                        Safe to Delete (Already Imported / Seeded in Library)
                      </h4>
                      {queueScan.safe_to_delete.map((it) => (
                        <div key={`${it.source}-${it.id}`} className="glass-well rounded-xl px-3 py-2.5 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate font-semibold text-ng-primary">{it.title}</span>
                                <span className="rounded bg-[#8B5CF6]/15 px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#8B5CF6] dark:text-violet-300">
                                  {it.source}
                                </span>
                                {it.match_kind && (
                                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">
                                    {it.match_kind.replace(/_/g, ' ')}
                                  </span>
                                )}
                                <span className="font-mono text-[10px] text-ng-muted">
                                  {it.is_hardlink ? 'Hardlink (0 B extra)' : formatBytes(it.size_bytes)}
                                </span>
                              </div>
                              <p className="mt-1 text-[11px] text-ng-secondary">{it.explanation}</p>
                              {it.matched_library_path && (
                                <p className="mt-1 truncate font-mono text-[10px] text-emerald-400/95">
                                  Library path: {it.matched_library_path}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              disabled={busyId !== null}
                              onClick={() => setConfirmDeleteScanned(it)}
                              className="shrink-0 rounded-lg border border-[#FF2A85]/35 bg-[#FF2A85]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[#FF2A85] hover:bg-[#FF2A85]/20 disabled:opacity-50"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-[11px] font-bold uppercase tracking-wider text-amber-400">
                        Queue & Folder Checks ({queueScan.needs_attention.length})
                      </h4>
                      {queueScan.needs_attention.some(canDeleteAttentionItem) && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => {
                              const allKeys = queueScan.needs_attention
                                .filter(canDeleteAttentionItem)
                                .map(attentionItemKey);
                              setSelectedAttentionKeys((prev) =>
                                prev.length === allKeys.length ? [] : allKeys
                              );
                            }}
                            className="text-[11px] font-semibold text-ng-secondary hover:text-ng-primary disabled:opacity-50"
                          >
                            {selectedAttentionKeys.length ===
                            queueScan.needs_attention.filter(canDeleteAttentionItem).length
                              ? 'Clear'
                              : 'Select All'}
                          </button>
                          {selectedAttentionKeys.length > 0 && (
                            <button
                              type="button"
                              disabled={busyId !== null}
                              onClick={() => setConfirmDeleteSelectedAttention(true)}
                              className="btn-neon-magenta inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
                            >
                              <Trash2 className="h-3 w-3" />
                              Delete Selected ({selectedAttentionKeys.length})
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    {queueScan.needs_attention.length === 0 ? (
                      <p className="glass-well rounded-xl p-3 text-xs text-ng-muted">
                        All active downloads and queue items are accounted for!
                      </p>
                    ) : (
                      queueScan.needs_attention.map((u) => {
                        const key = attentionItemKey(u);
                        const deletable = canDeleteAttentionItem(u);
                        const checked = selectedAttentionKeys.includes(key);
                        return (
                          <div
                            key={`${u.source}-${u.id}`}
                            className={`glass-well flex flex-wrap items-start justify-between gap-2 rounded-xl px-3 py-2.5 text-xs ${
                              u.folder_status === 'wrong_folder' ? 'border border-amber-500/35' : ''
                            }`}
                          >
                            {deletable && (
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  setSelectedAttentionKeys((prev) =>
                                    checked ? prev.filter((k) => k !== key) : [...prev, key]
                                  );
                                }}
                                className="mt-1 h-3.5 w-3.5 shrink-0 accent-[#FF2A85]"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate font-semibold text-ng-primary">{u.title}</span>
                                <span className="rounded bg-[#8B5CF6]/15 px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#8B5CF6] dark:text-violet-300">
                                  {u.source}
                                </span>
                                {u.folder_status === 'wrong_folder' && (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-[10px] text-amber-300">
                                    Wrong Folder
                                  </span>
                                )}
                                {u.size_bytes > 0 && (
                                  <span className="shrink-0 font-mono text-[10px] text-ng-muted">
                                    {formatBytes(u.size_bytes)}
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 text-[11px] text-amber-300">{u.explanation}</p>
                              <p className="mt-0.5 truncate font-mono text-[10px] text-ng-muted">{u.folder_detail}</p>
                              {u.matched_library_path && (
                                <p className="mt-0.5 truncate font-mono text-[10px] text-emerald-400/90">
                                  Library path: {u.matched_library_path}
                                </p>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {u.path && (
                                <button
                                  type="button"
                                  disabled={busyId !== null}
                                  onClick={() => openMoveModal(u)}
                                  className="rounded-lg border border-ng-accent/40 bg-ng-accent/10 p-1.5 text-ng-accent hover:bg-ng-accent/20"
                                  title="Move / Copy to library"
                                >
                                  <FolderInput className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {deletable && (
                                <button
                                  type="button"
                                  disabled={busyId !== null}
                                  onClick={() => setConfirmDeleteScanned(u)}
                                  className="rounded-lg border border-[#FF2A85]/35 bg-[#FF2A85]/10 p-1.5 text-[#FF2A85] hover:bg-[#FF2A85]/20"
                                  title="Delete item"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Move / Copy Download Modal */}
      {moveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-ng-border bg-ng-surface p-5 shadow-2xl">
            <h3 className="text-base font-bold text-ng-primary">Move Download to Library</h3>
            <p className="mt-1 text-xs text-ng-secondary">
              Review the suggested destination path or edit it before moving.
            </p>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-ng-muted">
                  Source File
                </label>
                <p className="mt-1 truncate rounded-lg border border-ng-border bg-ng-surface-2 px-3 py-2 font-mono text-xs text-ng-secondary">
                  {moveTarget.path}
                </p>
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-ng-muted">
                  Destination Path
                </label>
                <input
                  type="text"
                  value={moveDestination}
                  onChange={(e) => setMoveDestination(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-ng-border bg-ng-surface-2 px-3 py-2 font-mono text-xs text-ng-primary focus:border-ng-accent focus:outline-none"
                  placeholder="/tv/Show Name/Season 01/episode.mkv"
                />
              </div>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs text-ng-secondary">
                  <input
                    type="radio"
                    name="moveMode"
                    checked={moveMode === 'move'}
                    onChange={() => setMoveMode('move')}
                  />
                  Move (remove from Downloads)
                </label>
                <label className="flex items-center gap-1.5 text-xs text-ng-secondary">
                  <input
                    type="radio"
                    name="moveMode"
                    checked={moveMode === 'copy'}
                    onChange={() => setMoveMode('copy')}
                  />
                  Copy (keep seeding)
                </label>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => setMoveTarget(null)}
                className="rounded-lg border border-ng-border bg-ng-surface-2 px-3 py-1.5 text-xs font-semibold text-ng-secondary hover:text-ng-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId !== null || !moveDestination.trim()}
                onClick={() => void handleMoveDownload()}
                className="rounded-lg bg-ng-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {busyId === `move:${moveTarget.id}`
                  ? 'Working...'
                  : moveMode === 'copy'
                    ? 'Copy File'
                    : 'Move File'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Remove Download Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
          <div className="glass-modal w-full max-w-md rounded-2xl border-[#FF2A85]/40 p-5">
            <h3 className="text-base font-bold text-ng-primary">Remove Download</h3>
            <p className="mt-1.5 break-words text-xs text-ng-secondary">
              Choose how to remove{' '}
              <strong className="text-ng-primary">{confirmDelete.media_label || confirmDelete.title}</strong>:
            </p>
            {confirmDelete.in_library && (
              <p className="mt-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                This item is already in your media library, so stopping & removing it will not affect your library copy.
              </p>
            )}
            <div className="mt-5 flex flex-col gap-2">
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => handleRemove(confirmDelete, false)}
                className="btn-glass w-full rounded-xl px-4 py-2.5 text-xs font-semibold disabled:opacity-50"
              >
                {busyId === confirmDelete.id ? 'Removing...' : 'Remove from List Only (Keep Downloaded Files)'}
              </button>
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => handleRemove(confirmDelete, true)}
                className="btn-neon-magenta w-full rounded-xl px-4 py-2.5 text-xs font-semibold disabled:opacity-50"
              >
                {busyId === confirmDelete.id ? 'Deleting...' : 'Remove & Delete Downloaded Files'}
              </button>
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => setConfirmDelete(null)}
                className="w-full rounded-xl px-4 py-2 text-xs font-medium text-ng-muted hover:text-ng-primary disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmCleanupAll && Boolean(queueScan)}
        title="Clean Up Safe Items"
        description={
          <>
            Remove{' '}
            <strong className="text-ng-primary">{queueScan?.safe_to_delete.length ?? 0}</strong>{' '}
            completed/imported items from the downloads queue and disk?
          </>
        }
        target={
          queueScan
            ? `${queueScan.safe_to_delete.length} items · ${formatBytes(queueScan.total_reclaimable_bytes)} reclaimable`
            : undefined
        }
        confirmLabel="Clean Up Safe Items"
        busyLabel="Cleaning..."
        busy={busyId === 'cleanup'}
        onCancel={() => setConfirmCleanupAll(false)}
        onConfirm={handleCleanupAll}
      />

      <ConfirmModal
        open={confirmDeleteSelectedAttention && selectedAttentionKeys.length > 0}
        title="Delete Selected Items"
        description={
          <>
            Are you sure you want to delete{' '}
            <strong className="text-ng-primary">{selectedAttentionKeys.length}</strong>{' '}
            selected review item(s) from the queue / downloads?
          </>
        }
        confirmLabel={`Delete Selected (${selectedAttentionKeys.length})`}
        busyLabel="Deleting..."
        busy={busyId === 'scan:batch'}
        onCancel={() => setConfirmDeleteSelectedAttention(false)}
        onConfirm={() => {
          void handleDeleteSelectedAttention();
        }}
      />

      <ConfirmModal
        open={Boolean(confirmDeleteScanned)}
        title="Delete Scanned Item"
        description={
          <>
            Are you sure you want to delete{' '}
            <strong className="text-ng-primary">{confirmDeleteScanned?.title}</strong>?
          </>
        }
        target={confirmDeleteScanned?.path || confirmDeleteScanned?.folder_detail || confirmDeleteScanned?.title}
        confirmLabel="Delete"
        busyLabel="Deleting..."
        busy={Boolean(confirmDeleteScanned && busyId === `scan:${confirmDeleteScanned.id}`)}
        onCancel={() => setConfirmDeleteScanned(null)}
        onConfirm={() => {
          if (confirmDeleteScanned) void handleDeleteScannedItem(confirmDeleteScanned);
        }}
      />
    </div>
  );
}
