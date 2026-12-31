import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  Download,
  Eye,
  File,
  Folder,
  FolderPlus,
  HardDrive,
  Laptop,
  Loader2,
  Pencil,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import { formatBytes } from '../../lib/format';
import { useBackHandler, useEscapeKey } from '../../lib/useEscapeKey';
import { loadWarmState, patchWarmState } from '../../lib/viewCache';
import type {
  ActionResult,
  DriveInfo,
  DuplicatesPreviewResponse,
  FileEntry,
  FileListResponse,
  FilePreviewResponse,
} from '../../types';
import { BackButton } from '../ui/BackButton';

interface StorageViewProps {
  client: AgentClient;
  onActionResult: (res: ActionResult) => void;
  refreshKey?: number;
  isActive?: boolean;
}

const FAVORITES_KEY = 'pos.storage.favorites.v1';

interface FavoriteFolder {
  name: string;
  path: string;
}

function loadFavorites(): FavoriteFolder[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function StorageView({ client, onActionResult, refreshKey = 0, isActive = true }: StorageViewProps) {
  const cacheKey = 'getBaseUrl' in client && typeof client.getBaseUrl === 'function' ? client.getBaseUrl() : null;
  const initialWarm = loadWarmState(cacheKey);
  const [drives, setDrives] = useState<DriveInfo[]>(() => initialWarm?.drives ?? []);
  const [parentMode, setParentMode] = useState<'drives' | 'local'>('drives');
  const [fileList, setFileList] = useState<FileListResponse | null>(() => initialWarm?.storageFiles ?? null);
  const [loading, setLoading] = useState(() => !initialWarm?.storageFiles);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [favorites, setFavorites] = useState<FavoriteFolder[]>(() => loadFavorites());
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renameTarget, setRenameTarget] = useState<FileEntry | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);
  const requestIdRef = useRef(0);
  const requestAbortRef = useRef<AbortController | null>(null);
  const cacheRef = useRef<Map<string, FileListResponse>>(new Map());

  const [preview, setPreview] = useState<FilePreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FileEntry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deletingPaths, setDeletingPaths] = useState<Set<string>>(new Set());

  const [cleanupModalOpen, setCleanupModalOpen] = useState(false);
  const [cleanupLoading, setCleanupLoading] = useState(false);
  const [cleanupError, setCleanupError] = useState<string | null>(null);
  const [cleanupRunning, setCleanupRunning] = useState(false);
  const [cleanupPreview, setCleanupPreview] = useState<DuplicatesPreviewResponse | null>(null);
  const [selectedDupPaths, setSelectedDupPaths] = useState<string[]>([]);

  useEscapeKey(
    isActive && Boolean(renameTarget || deleteTarget || cleanupModalOpen || preview || confirmDeletePath || newFolderOpen),
    () => {
      if (confirmDeletePath) setConfirmDeletePath(null);
      else if (deleteTarget) setDeleteTarget(null);
      else if (renameTarget) setRenameTarget(null);
      else if (newFolderOpen) setNewFolderOpen(false);
      else if (cleanupModalOpen) setCleanupModalOpen(false);
      else if (preview) setPreview(null);
    }
  );
  useBackHandler(
    isActive && Boolean(fileList?.parent),
    () => {
      if (fileList?.parent) {
        loadAll(fileList.parent);
      }
    },
    { escape: false, isOverlay: false }
  );

  useEffect(() => {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  }, [favorites]);

  const externalDrives = useMemo(
    () => drives.filter((d) => d.path.startsWith('/mnt') || d.path.startsWith('/media')),
    [drives]
  );

  const localDrive = useMemo(
    () =>
      drives.find((d) => d.path === '/' || d.path === '/data') ??
      drives.find((d) => !externalDrives.includes(d)) ??
      null,
    [drives, externalDrives]
  );

  const primaryExternalDrive = externalDrives[0] ?? null;

  const loadAll = async (targetPath?: string, background = false) => {
    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    const reqId = ++requestIdRef.current;
    if (!background) setLoading(true);
    setLoadError(null);
    try {
      const [d, fl] = await Promise.all([
        client.drives().catch(() => [] as DriveInfo[]),
        client.files(targetPath, controller.signal),
      ]);
      if (reqId !== requestIdRef.current || controller.signal.aborted) return;
      cacheRef.current.set(fl.path, fl);
      setDrives(d);
      setFileList(fl);
      if (cacheKey) {
        patchWarmState(cacheKey, {
          drives: d,
          storageFiles: fl,
          storagePath: fl.path,
        });
      }
    } catch (err) {
      if (controller.signal.aborted || reqId !== requestIdRef.current) return;
      setLoadError(err instanceof Error ? err.message : 'Unable to load storage files');
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    cacheRef.current.clear();
    const warm = loadWarmState(cacheKey);
    if (warm?.storageFiles) {
      cacheRef.current.set(warm.storageFiles.path, warm.storageFiles);
      setDrives(warm.drives ?? []);
      setFileList(warm.storageFiles);
      setLoading(false);
      loadAll(warm.storagePath ?? warm.storageFiles.path, true);
    } else {
      loadAll(warm?.storagePath, false);
    }
    return () => {
      requestAbortRef.current?.abort();
    };
  }, [client]);

  useEffect(() => {
    if (refreshKey > 0) {
      loadAll(fileList?.path, Boolean(fileList));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  const browse = async (path: string) => {
    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    const reqId = ++requestIdRef.current;
    const cached = cacheRef.current.get(path);
    if (cached) {
      setFileList(cached);
    }
    setLoading(!cached);
    setLoadError(null);
    try {
      const fl = await client.files(path, controller.signal);
      if (reqId !== requestIdRef.current || controller.signal.aborted) return;
      cacheRef.current.set(fl.path, fl);
      setFileList(fl);
      if (cacheKey) {
        patchWarmState(cacheKey, {
          storageFiles: fl,
          storagePath: fl.path,
        });
      }
    } catch (err) {
      if (controller.signal.aborted || reqId !== requestIdRef.current) return;
      setLoadError(err instanceof Error ? err.message : 'Unable to open folder');
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  };

  const resolveRootForMode = (mode: 'drives' | 'local', roots: string[]): string | undefined => {
    const allowed = roots.filter((r) => Boolean(r && r.trim()));
    if (allowed.length === 0) {
      return mode === 'local' ? (localDrive?.path && localDrive.path !== '/' ? localDrive.path : undefined) : primaryExternalDrive?.path;
    }
    if (mode === 'local') {
      const localMatch =
        allowed.find((r) => localDrive?.path && (r === localDrive.path || r.startsWith(localDrive.path + '/'))) ??
        allowed.find((r) => r === '/data' || r.startsWith('/data/')) ??
        allowed.find((r) => !r.startsWith('/mnt') && !r.startsWith('/media')) ??
        allowed[allowed.length - 1];
      return localMatch;
    }
    const externalMatch =
      allowed.find((r) => primaryExternalDrive?.path && (r === primaryExternalDrive.path || r.startsWith(primaryExternalDrive.path + '/'))) ??
      allowed.find((r) => r.startsWith('/mnt') || r.startsWith('/media')) ??
      allowed[0];
    return externalMatch;
  };

  const selectParent = (mode: 'drives' | 'local') => {
    setParentMode(mode);
    const rootPath = resolveRootForMode(mode, fileList?.roots ?? []);
    if (rootPath) {
      void browse(rootPath);
    } else {
      void loadAll();
    }
  };

  const toggleFavorite = (folder: FavoriteFolder) => {
    setFavorites((prev) => {
      const exists = prev.some((f) => f.path === folder.path);
      return exists ? prev.filter((f) => f.path !== folder.path) : [folder, ...prev];
    });
  };

  const isFavorite = (path: string) => favorites.some((f) => f.path === path);

  const openFile = async (entry: FileEntry) => {
    if (entry.is_dir) {
      await browse(entry.path);
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    setConfirmDeletePath(null);
    setPreview({
      name: entry.name,
      path: entry.path,
      size_bytes: entry.size_bytes,
      mime_type: 'application/octet-stream',
      kind: 'binary',
      content: null,
      truncated: false,
    });
    try {
      setPreview(await client.filePreview(entry.path));
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Failed to load file preview');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDelete = async (targetPath: string) => {
    setDeleting(true);
    setDeleteTarget(null);
    setDeletingPaths((prev) => new Set(prev).add(targetPath));
    try {
      const res = await client.dispatchAction('storage', 'delete', { path: targetPath });
      onActionResult(res);
      if (res.ok) {
        setPreview((prev) => (prev?.path === targetPath ? null : prev));
        setConfirmDeletePath(null);
        cacheRef.current.clear();
        if (fileList?.path) {
          await browse(fileList.path);
        }
      }
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'storage',
        action: 'delete',
        message: err instanceof Error ? err.message : 'Failed to delete item.',
        data: {},
      });
    } finally {
      setDeleting(false);
      setDeletingPaths((prev) => {
        const next = new Set(prev);
        next.delete(targetPath);
        return next;
      });
    }
  };

  const openCleanupModal = async () => {
    setCleanupModalOpen(true);
    setCleanupLoading(true);
    setCleanupError(null);
    setCleanupPreview(null);
    setSelectedDupPaths([]);
    try {
      const res = await client.storageDuplicatesPreview();
      setCleanupPreview(res);
      const preselected: string[] = [];
      for (const g of res.groups) {
        for (const f of g.files) {
          if (!f.recommended_keep) preselected.push(f.path);
        }
      }
      setSelectedDupPaths(preselected);
    } catch (err) {
      setCleanupError(err instanceof Error ? err.message : 'Unable to scan for duplicate files.');
    } finally {
      setCleanupLoading(false);
    }
  };

  const handleRunCleanup = async () => {
    if (selectedDupPaths.length === 0) return;
    setCleanupRunning(true);
    setDeletingPaths((prev) => {
      const next = new Set(prev);
      selectedDupPaths.forEach((p) => next.add(p));
      return next;
    });
    try {
      const res = await client.dispatchAction('storage', 'delete_files', {
        paths: selectedDupPaths,
      });
      onActionResult(res);
      if (res.ok) {
        setCleanupModalOpen(false);
        cacheRef.current.clear();
        await loadAll(fileList?.path);
      }
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'storage',
        action: 'delete_files',
        message: err instanceof Error ? err.message : 'Failed to delete selected duplicates.',
        data: {},
      });
    } finally {
      setCleanupRunning(false);
      setDeletingPaths(new Set());
    }
  };

  const childFolders = useMemo(
    () => (fileList?.entries ?? []).filter((e) => e.is_dir),
    [fileList]
  );

  const breadcrumbs = useMemo(() => {
    if (!fileList?.path) return [];
    const matchingRoot = (fileList.roots ?? [])
      .filter((r) => fileList.path === r || fileList.path.startsWith(r === '/' ? '/' : r + '/'))
      .sort((a, b) => b.length - a.length)[0];
    const baseRoot = matchingRoot ?? fileList.path;
    if (fileList.path === baseRoot) {
      return [{ label: baseRoot === '/' ? 'Local (/)' : baseRoot, path: baseRoot }];
    }
    const rel =
      baseRoot === '/'
        ? fileList.path.slice(1)
        : fileList.path.startsWith(baseRoot + '/')
          ? fileList.path.slice(baseRoot.length + 1)
          : fileList.path;
    const parts = rel.split('/').filter(Boolean);
    const crumbs = [{ label: baseRoot === '/' ? 'Local' : baseRoot.split('/').pop() || baseRoot, path: baseRoot }];
    let acc = baseRoot === '/' ? '' : baseRoot;
    for (const part of parts) {
      acc += '/' + part;
      crumbs.push({ label: part, path: acc });
    }
    return crumbs;
  }, [fileList]);

  if (preview) {
    return (
      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <BackButton
              onClick={() => {
                setPreview(null);
                setConfirmDeletePath(null);
              }}
              title="Back to Folder"
            />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-lg font-bold tracking-tight text-ng-primary">{preview.name}</h2>
              <p className="truncate font-mono text-[11px] text-ng-muted">
                {preview.path} · {formatBytes(preview.size_bytes)}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <a
              href={client.fileRawUrl(preview.path)}
              download={preview.name}
              target="_blank"
              rel="noreferrer"
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
            >
              <Download className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
              Download
            </a>
            {confirmDeletePath === preview.path ? (
              <div className="flex items-center gap-1.5">
                <button
                  disabled={deleting}
                  onClick={() => handleDelete(preview.path)}
                  className="btn-neon-magenta rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                >
                  {deleting ? 'Deleting...' : 'Confirm Delete'}
                </button>
                <button
                  disabled={deleting}
                  onClick={() => setConfirmDeletePath(null)}
                  className="btn-glass rounded-xl px-2.5 py-1.5 text-xs font-semibold"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => setConfirmDeletePath(preview.path)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/15 px-3 py-1.5 text-xs font-semibold text-[#FF2A85] transition hover:bg-[#FF2A85]/25"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            )}
          </div>
        </div>

        {preview.duplicates && preview.duplicates.length > 0 && (
          <div className="glass-panel rounded-2xl border-amber-500/35 p-3.5 text-xs text-amber-700 dark:text-amber-200">
            <p className="font-semibold">
              Same file also exists in {preview.duplicates.length} other location
              {preview.duplicates.length === 1 ? '' : 's'}:
            </p>
            <ul className="mt-1.5 space-y-1 font-mono text-[11px]">
              {preview.duplicates.map((dupPath) => (
                <li key={dupPath}>
                  <button
                    type="button"
                    onClick={() =>
                      openFile({
                        name: dupPath.split('/').pop() || preview.name,
                        path: dupPath,
                        is_dir: false,
                        size_bytes: preview.size_bytes,
                        modified_at: 0,
                      })
                    }
                    className="break-all text-left underline decoration-amber-400/60 hover:text-ng-primary"
                  >
                    {dupPath}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="glass-panel overflow-hidden rounded-2xl p-4">
          {previewLoading ? (
            <div className="py-16 text-center text-xs text-ng-muted">Loading file contents...</div>
          ) : previewError ? (
            <div className="rounded-xl border border-[#FF2A85]/35 bg-[#FF2A85]/12 p-4 text-xs text-[#FF2A85]">
              {previewError}
            </div>
          ) : preview.kind === 'text' ? (
            <div>
              {preview.truncated && (
                <div className="mb-3 rounded-lg bg-amber-500/12 px-3 py-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  Showing first 256 KB of file. Use Download for the full file.
                </div>
              )}
              <pre className="terminal-glass max-h-[72vh] overflow-auto whitespace-pre-wrap break-words rounded-xl p-4 text-xs leading-relaxed">
                {preview.content ?? ''}
              </pre>
            </div>
          ) : preview.kind === 'image' ? (
            <div className="glass-well flex justify-center rounded-xl p-4">
              <img
                src={client.fileRawUrl(preview.path)}
                alt={preview.name}
                className="max-h-[75vh] rounded-xl border border-ng object-contain"
              />
            </div>
          ) : preview.kind === 'video' ? (
            <video
              src={client.fileRawUrl(preview.path)}
              controls
              className="max-h-[75vh] w-full rounded-xl border border-ng bg-black"
            />
          ) : preview.kind === 'audio' ? (
            <div className="py-10">
              <audio src={client.fileRawUrl(preview.path)} controls className="w-full" />
            </div>
          ) : (
            <div className="glass-well rounded-xl p-10 text-center text-xs text-ng-secondary">
              Binary file ({preview.mime_type}). Click <strong className="text-ng-primary">Download</strong> above to save or open it.
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-xl font-bold tracking-tight text-ng-primary">Storage</h2>
          <p className="text-xs text-ng-secondary">Browse Local & Hard Drives, favorite folders, and inspect files</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={openCleanupModal}
            className="btn-neon-magenta inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Clean Up Files
          </button>
          <button
            onClick={() => loadAll(fileList?.path)}
            disabled={loading}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Two Parent Options: Drives vs Local */}
      {loadError && (
        <div className="glass-panel flex items-center justify-between gap-3 rounded-2xl border-amber-500/35 px-4 py-3 text-xs">
          <span className="text-ng-secondary">{loadError}</span>
          <button
            type="button"
            onClick={() => loadAll(fileList?.path)}
            className="btn-glass shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold"
          >
            Retry
          </button>
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {/* Hard Drive / Drives */}
        <button
          type="button"
          onClick={() => selectParent('drives')}
          className={`glass-panel glass-panel-hover overflow-hidden rounded-2xl p-5 text-left ${
            parentMode === 'drives'
              ? 'border-[#8B5CF6]/60 shadow-[0_0_20px_rgba(139,92,246,0.22)]'
              : ''
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#8B5CF6]/15 text-[#8B5CF6]">
                <HardDrive className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-bold text-ng-primary">
                  Hard Drive{externalDrives.length > 1 ? 's' : ''}
                </h3>
                <p className="truncate font-mono text-[11px] text-ng-muted">
                  {primaryExternalDrive?.path ?? '/'}
                </p>
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#8B5CF6]/12 px-2.5 py-1 font-mono text-xs font-bold text-[#8B5CF6] dark:text-violet-300">
              {loading && parentMode === 'drives' && <Loader2 className="h-3 w-3 animate-spin" />}
              {primaryExternalDrive ? `${formatBytes(primaryExternalDrive.free_bytes)} left` : '—'}
            </span>
          </div>
          {primaryExternalDrive && (
            <>
              <div className="neon-track mt-3.5 h-2 overflow-hidden rounded-full">
                <div
                  className={`h-full rounded-full ${
                    primaryExternalDrive.percent > 85
                      ? 'bg-gradient-to-r from-[#FF2A85] to-rose-500'
                      : primaryExternalDrive.percent > 70
                        ? 'bg-gradient-to-r from-amber-400 to-[#FF2A85]'
                        : 'bg-gradient-to-r from-[#8B5CF6] to-[#00F0FF]'
                  }`}
                  style={{ width: `${Math.min(100, primaryExternalDrive.percent)}%` }}
                />
              </div>
              <div className="mt-2 flex justify-between font-mono text-[11px] text-ng-muted">
                <span>{formatBytes(primaryExternalDrive.used_bytes)} used</span>
                <span>{formatBytes(primaryExternalDrive.total_bytes)} total</span>
              </div>
            </>
          )}
        </button>

        {/* Local */}
        <button
          type="button"
          onClick={() => selectParent('local')}
          className={`glass-panel glass-panel-hover overflow-hidden rounded-2xl p-5 text-left ${
            parentMode === 'local'
              ? 'border-[#00F0FF]/55 shadow-[0_0_20px_rgba(0,240,255,0.18)]'
              : ''
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#00F0FF]/15 text-sky-600 dark:text-[#00F0FF]">
                <Laptop className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-bold text-ng-primary">Local</h3>
                <p className="truncate font-mono text-[11px] text-ng-muted">
                  {localDrive?.path ?? '/'}
                </p>
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#00F0FF]/12 px-2.5 py-1 font-mono text-xs font-bold text-sky-700 dark:text-[#00F0FF]">
              {loading && parentMode === 'local' && <Loader2 className="h-3 w-3 animate-spin" />}
              {localDrive ? `${formatBytes(localDrive.free_bytes)} left` : '—'}
            </span>
          </div>
          {localDrive && (
            <>
              <div className="neon-track mt-3.5 h-2 overflow-hidden rounded-full">
                <div
                  className={`h-full rounded-full ${
                    localDrive.percent > 85
                      ? 'bg-gradient-to-r from-[#FF2A85] to-rose-500'
                      : localDrive.percent > 70
                        ? 'bg-gradient-to-r from-amber-400 to-[#FF2A85]'
                        : 'bg-gradient-to-r from-[#00F0FF] to-[#8B5CF6]'
                  }`}
                  style={{ width: `${Math.min(100, localDrive.percent)}%` }}
                />
              </div>
              <div className="mt-2 flex justify-between font-mono text-[11px] text-ng-muted">
                <span>{formatBytes(localDrive.used_bytes)} used</span>
                <span>{formatBytes(localDrive.total_bytes)} total</span>
              </div>
            </>
          )}
        </button>
      </div>

      {/* Favorited Folders Bar */}
      {favorites.length > 0 && (
        <div className="glass-panel overflow-hidden rounded-2xl border-amber-500/30 p-3.5">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-300">
            <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
            Favorites
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {favorites.map((fav) => {
              const active = fileList?.path === fav.path;
              return (
                <button
                  key={fav.path}
                  onClick={() => browse(fav.path)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? 'bg-amber-500 text-slate-950 shadow-[0_0_12px_rgba(245,158,11,0.4)]'
                      : 'btn-glass text-amber-700 dark:text-amber-200'
                  }`}
                >
                  <Folder className="h-3.5 w-3.5" />
                  {fav.name}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Scrollable Folder Navbar + Stack Flow Explorer */}
      {fileList && (
        <div className="glass-panel overflow-hidden rounded-2xl p-5">
          {/* Scrollable Subfolder Pills */}
          {childFolders.length > 0 && (
            <div className="mb-3.5 flex gap-2 overflow-x-auto pb-1.5">
              {childFolders.map((folder) => (
                <button
                  key={folder.path}
                  onClick={() => browse(folder.path)}
                  className="btn-glass inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                >
                  <Folder className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
                  <span>{folder.name}</span>
                  <span className="font-mono text-[10px] text-ng-muted">
                    {formatBytes(folder.size_bytes)}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Stack Flow Breadcrumbs + New Folder */}
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {fileList.parent && (
                <button
                  onClick={() => browse(fileList.parent!)}
                  className="btn-glass inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold"
                >
                  <ArrowUp className="h-3.5 w-3.5" /> Up
                </button>
              )}
              <div className="flex flex-wrap items-center gap-1 text-xs">
                {breadcrumbs.map((crumb, idx) => (
                  <div key={crumb.path} className="flex items-center gap-1">
                    {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-ng-muted" />}
                    <button
                      onClick={() => browse(crumb.path)}
                      className={`rounded-md px-2 py-0.5 font-mono transition ${
                        idx === breadcrumbs.length - 1
                          ? 'bg-[#8B5CF6]/18 font-semibold text-[#8B5CF6] dark:text-[#00F0FF]'
                          : 'text-ng-muted hover:bg-[#8B5CF6]/10 hover:text-ng-primary'
                      }`}
                    >
                      {crumb.label}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setNewFolderOpen((v) => !v);
                setNewFolderName('');
              }}
              className="btn-neon inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold"
            >
              <FolderPlus className="h-3.5 w-3.5" /> New Folder
            </button>
          </div>

          {newFolderOpen && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newFolderName.trim()) return;
                setCreatingFolder(true);
                try {
                  const res = await client.dispatchAction('storage', 'mkdir', {
                    parent_path: fileList.path,
                    name: newFolderName.trim(),
                  });
                  onActionResult(res);
                  if (res.ok) {
                    setNewFolderName('');
                    setNewFolderOpen(false);
                    cacheRef.current.clear();
                    await browse(fileList.path);
                  }
                } catch (err) {
                  onActionResult({
                    ok: false,
                    module: 'storage',
                    action: 'mkdir',
                    message: err instanceof Error ? err.message : 'Failed to create folder.',
                    data: {},
                  });
                } finally {
                  setCreatingFolder(false);
                }
              }}
              className="glass-well mb-3.5 flex flex-wrap items-center gap-2 rounded-xl border-[#8B5CF6]/35 p-2.5"
            >
              <FolderPlus className="h-4 w-4 shrink-0 text-[#8B5CF6] dark:text-[#00F0FF]" />
              <input
                autoFocus
                required
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="New folder name..."
                className="glass-input min-w-0 flex-1 rounded-lg px-3 py-1.5 text-xs"
              />
              <button
                type="submit"
                disabled={creatingFolder}
                className="btn-neon rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                {creatingFolder ? 'Creating...' : 'Create'}
              </button>
              <button
                type="button"
                onClick={() => setNewFolderOpen(false)}
                className="btn-glass rounded-lg px-2.5 py-1.5 text-xs font-semibold"
              >
                Cancel
              </button>
            </form>
          )}

          {/* Folder & File List */}
          <div className={`glass-well divide-y divide-ng overflow-hidden rounded-xl transition-opacity ${loading ? 'opacity-60' : 'opacity-100'}`}>
            {fileList.entries.length === 0 ? (
              <div className="p-8 text-center text-xs text-ng-muted">Empty folder</div>
            ) : (
              fileList.entries.map((entry) => {
                const starred = entry.is_dir && isFavorite(entry.path);
                const isDeletingRow = deletingPaths.has(entry.path);
                return (
                  <div
                    key={entry.path}
                    onClick={() => !isDeletingRow && openFile(entry)}
                    className={`group flex items-center justify-between gap-2 px-3 py-2.5 text-xs transition sm:px-4 ${
                      isDeletingRow
                        ? 'cursor-wait bg-[#FF2A85]/10 opacity-70'
                        : 'cursor-pointer hover:bg-[#8B5CF6]/8'
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      {isDeletingRow ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#FF2A85]" />
                      ) : entry.is_dir ? (
                        <Folder className="h-4 w-4 shrink-0 text-amber-500 dark:text-amber-400" />
                      ) : (
                        <File className="h-4 w-4 shrink-0 text-[#8B5CF6] dark:text-[#00F0FF]" />
                      )}
                      <span className="truncate font-medium text-ng-primary">{entry.name}</span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1 sm:gap-2">
                      {isDeletingRow ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-[#FF2A85]/15 px-2 py-0.5 text-[11px] font-medium text-[#FF2A85]">
                          <Loader2 className="h-3 w-3 animate-spin" /> Deleting...
                        </span>
                      ) : (
                        <>
                          <span className="font-mono text-ng-muted">
                            {entry.is_dir && entry.size_bytes <= 0 ? '—' : formatBytes(entry.size_bytes)}
                          </span>
                          {entry.is_dir ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleFavorite({ name: entry.name, path: entry.path });
                              }}
                              title={starred ? 'Remove from favorites' : 'Add to favorites'}
                              className="rounded-md p-1 text-ng-muted hover:bg-amber-500/15 hover:text-amber-500"
                            >
                              <Star
                                className={`h-3.5 w-3.5 ${
                                  starred ? 'fill-amber-400 text-amber-400' : ''
                                }`}
                              />
                            </button>
                          ) : (
                            <Eye className="h-3.5 w-3.5 text-ng-muted opacity-0 transition group-hover:opacity-100" />
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setRenameTarget(entry);
                              setRenameValue(entry.name);
                            }}
                            title={`Rename ${entry.name}`}
                            className="rounded-md p-1 text-ng-muted hover:bg-[#8B5CF6]/15 hover:text-[#8B5CF6] dark:hover:text-[#00F0FF]"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeleteTarget(entry);
                            }}
                            title={`Delete ${entry.name}`}
                            className="rounded-md p-1 text-ng-muted hover:bg-[#FF2A85]/15 hover:text-[#FF2A85]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Rename File / Folder Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!renameValue.trim() || renameValue.trim() === renameTarget.name) {
                setRenameTarget(null);
                return;
              }
              setRenaming(true);
              try {
                const res = await client.dispatchAction('storage', 'rename', {
                  path: renameTarget.path,
                  new_name: renameValue.trim(),
                });
                onActionResult(res);
                if (res.ok && fileList) {
                  setRenameTarget(null);
                  cacheRef.current.clear();
                  await browse(fileList.path);
                }
              } catch (err) {
                onActionResult({
                  ok: false,
                  module: 'storage',
                  action: 'rename',
                  message: err instanceof Error ? err.message : 'Failed to rename item.',
                  data: {},
                });
              } finally {
                setRenaming(false);
              }
            }}
            className="glass-modal w-full max-w-md space-y-4 rounded-2xl p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-ng-primary">
                Rename {renameTarget.is_dir ? 'Folder' : 'File'}
              </h3>
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="btn-glass rounded-lg p-1 text-ng-muted hover:text-ng-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              autoFocus
              required
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className="glass-input w-full rounded-xl px-3.5 py-2 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="btn-glass rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={renaming}
                className="btn-neon rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
              >
                {renaming ? 'Renaming...' : 'Save Name'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete File / Folder Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
          <div className="glass-modal w-full max-w-md rounded-2xl border-[#FF2A85]/40 p-6">
            <div className="mb-3 flex items-center gap-2.5 text-[#FF2A85]">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h3 className="text-base font-bold text-ng-primary">
                Confirm Delete {deleteTarget.is_dir ? 'Folder' : 'File'}
              </h3>
            </div>
            <p className="text-xs text-ng-secondary">
              Are you sure you want to permanently delete{' '}
              <strong className="text-ng-primary">{deleteTarget.name}</strong> (
              <span className="font-mono">{formatBytes(deleteTarget.size_bytes)}</span>)?
            </p>
            <p className="glass-well mt-2 break-all rounded-lg px-2.5 py-1.5 font-mono text-[11px] text-ng-muted">
              {deleteTarget.path}
            </p>
            {deleteTarget.is_dir && (
              <p className="mt-2 text-[11px] font-medium text-amber-600 dark:text-amber-300">
                This will permanently remove the folder and everything inside it.
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="btn-glass rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => handleDelete(deleteTarget.path)}
                className="btn-neon-magenta rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clean Up Files & Duplicate Detector Modal */}
      {cleanupModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
          <div className="glass-modal flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl">
            <div className="flex items-center justify-between border-b border-ng-subtle px-5 py-4">
              <div className="flex items-center gap-2.5">
                <Sparkles className="h-5 w-5 text-[#FF2A85]" />
                <div>
                  <h3 className="text-base font-bold text-ng-primary">Clean Up Files (Duplicate Finder)</h3>
                  <p className="text-xs text-ng-secondary">
                    Scans storage for exact duplicate files (ignoring zero-space hardlinks) and flags similar filenames for manual review
                  </p>
                </div>
              </div>
              <button
                onClick={() => setCleanupModalOpen(false)}
                className="btn-glass rounded-lg p-1 text-ng-muted hover:text-ng-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {cleanupLoading ? (
                <div className="py-12 text-center text-xs text-ng-muted">
                  Scanning storage drives for exact duplicates and close matches...
                </div>
              ) : cleanupError ? (
                <div className="rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/12 p-4 text-xs text-[#FF2A85]">
                  <p>{cleanupError}</p>
                  <button
                    type="button"
                    onClick={() => void openCleanupModal()}
                    className="btn-glass mt-3 rounded-lg px-3 py-1.5 text-xs font-semibold text-ng-primary"
                  >
                    Retry Scan
                  </button>
                </div>
              ) : cleanupPreview ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="glass-well rounded-xl p-3">
                      <span className="block text-[11px] text-ng-muted">Exact Duplicates Found</span>
                      <span className="mt-0.5 block text-lg font-bold text-ng-primary">
                        {cleanupPreview.duplicate_count} file(s)
                      </span>
                    </div>
                    <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
                      <span className="block text-[11px] font-medium text-emerald-700 dark:text-emerald-300">Space Reclaimable</span>
                      <span className="mt-0.5 block text-lg font-bold text-ng-primary">
                        {formatBytes(cleanupPreview.total_reclaimable_bytes)}
                      </span>
                    </div>
                    <div className="glass-well rounded-xl p-3">
                      <span className="block text-[11px] text-ng-muted">Files Scanned</span>
                      <span className="mt-0.5 block text-lg font-bold text-ng-primary">
                        {cleanupPreview.scanned_files.toLocaleString()}
                      </span>
                    </div>
                  </div>

                  {cleanupPreview.groups.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-6 text-xs text-emerald-700 dark:text-emerald-200">
                      <CheckCircle2 className="h-4 w-4" />
                      No exact duplicate files found across your storage!
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {cleanupPreview.groups.map((grp) => (
                        <div key={grp.id} className="glass-well overflow-hidden rounded-xl p-3.5 text-xs">
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-ng-primary">{grp.title}</span>
                              <span className="rounded-md bg-[#8B5CF6]/15 px-1.5 py-0.5 font-mono text-[10px] text-[#8B5CF6] dark:text-violet-300">
                                Exact Duplicate
                              </span>
                            </div>
                            <span className="font-mono text-[11px] font-semibold text-emerald-400">
                              +{formatBytes(grp.reclaimable_bytes)} reclaimable
                            </span>
                          </div>
                          <div className="space-y-1.5">
                            {grp.files.map((f) => {
                              const checked = selectedDupPaths.includes(f.path);
                              return (
                                <label
                                  key={f.path}
                                  className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-ng-subtle bg-black/15 px-2.5 py-2 hover:border-[#8B5CF6]/40"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setSelectedDupPaths((prev) =>
                                        checked ? prev.filter((p) => p !== f.path) : [...prev, f.path]
                                      )
                                    }
                                    className="mt-0.5 accent-[#FF2A85]"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <span className="truncate font-mono text-[11px] font-semibold text-ng-primary">
                                        {f.path}
                                      </span>
                                      <div className="flex shrink-0 items-center gap-1.5">
                                        {f.recommended_keep ? (
                                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-400">
                                            Keep
                                          </span>
                                        ) : (
                                          <span className="rounded bg-[#FF2A85]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#FF2A85]">
                                            Duplicate
                                          </span>
                                        )}
                                        <span className="font-mono text-[10px] text-ng-muted">
                                          {formatBytes(f.size_bytes)}
                                        </span>
                                      </div>
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {(cleanupPreview.close_matches ?? []).length > 0 && (
                    <div className="space-y-2.5 pt-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-amber-400">
                          Possible Close Matches (Manual Review) ({cleanupPreview.close_matches!.length})
                        </h4>
                        <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                          Never auto-selected
                        </span>
                      </div>
                      <p className="text-[11px] text-ng-secondary">
                        These files share a similar normalized name (for example, different video qualities or codecs). Check any files you want to delete, then click Delete Selected below.
                      </p>
                      <div className="space-y-2.5">
                        {cleanupPreview.close_matches!.map((cm) => (
                          <div key={cm.id} className="glass-well overflow-hidden rounded-xl border border-amber-500/25 p-3.5 text-xs">
                            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                              <span className="font-bold text-ng-primary">{cm.title}</span>
                              <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                                Manual Review
                              </span>
                            </div>
                            <p className="mb-2 text-[11px] text-ng-muted">{cm.reason}</p>
                            <div className="space-y-1.5">
                              {cm.files.map((f) => {
                                const checked = selectedDupPaths.includes(f.path);
                                return (
                                  <label
                                    key={f.path}
                                    className="flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded-lg border border-ng-subtle bg-black/15 px-2.5 py-2 hover:bg-black/25"
                                  >
                                    <div className="flex min-w-0 flex-1 items-center gap-2">
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() => {
                                          setSelectedDupPaths((prev) =>
                                            checked ? prev.filter((p) => p !== f.path) : [...prev, f.path]
                                          );
                                        }}
                                        className="h-3.5 w-3.5 shrink-0 accent-[#FF2A85]"
                                      />
                                      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-ng-primary">
                                        {f.path}
                                      </span>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                      {f.quality_label && (
                                        <span className="rounded bg-[#8B5CF6]/15 px-1.5 py-0.5 font-mono text-[10px] text-[#8B5CF6] dark:text-violet-300">
                                          {f.quality_label}
                                        </span>
                                      )}
                                      <span className="font-mono text-[10px] text-ng-muted">
                                        {formatBytes(f.size_bytes)}
                                      </span>
                                    </div>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-ng-subtle px-5 py-3.5">
              <button
                type="button"
                disabled={cleanupRunning}
                onClick={() => setCleanupModalOpen(false)}
                className="btn-glass rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              {selectedDupPaths.length > 0 && (
                <button
                  type="button"
                  disabled={cleanupRunning}
                  onClick={handleRunCleanup}
                  className="btn-neon-magenta rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {cleanupRunning
                    ? 'Deleting...'
                    : `Delete Selected (${selectedDupPaths.length} files)`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
