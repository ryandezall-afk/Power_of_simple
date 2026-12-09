import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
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
import type { AgentClient } from '../lib/api';
import { formatBytes } from '../lib/format';
import type {
  ActionResult,
  DownloadsCleanupPreview,
  DriveInfo,
  FileEntry,
  FileListResponse,
  FilePreviewResponse,
} from '../types';

interface StorageViewProps {
  client: AgentClient;
  onActionResult: (res: ActionResult) => void;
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

export function StorageView({ client, onActionResult }: StorageViewProps) {
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [parentMode, setParentMode] = useState<'drives' | 'local'>('drives');
  const [fileList, setFileList] = useState<FileListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [favorites, setFavorites] = useState<FavoriteFolder[]>(() => loadFavorites());
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renameTarget, setRenameTarget] = useState<FileEntry | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);
  const requestIdRef = useRef(0);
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
  const [cleanupRunning, setCleanupRunning] = useState(false);
  const [cleanupPreview, setCleanupPreview] = useState<DownloadsCleanupPreview | null>(null);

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

  const loadAll = async (targetPath?: string) => {
    const reqId = ++requestIdRef.current;
    setLoading(true);
    try {
      const [d, fl] = await Promise.all([client.drives(), client.files(targetPath)]);
      if (reqId !== requestIdRef.current) return;
      cacheRef.current.set(fl.path, fl);
      setDrives(d);
      setFileList(fl);
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    cacheRef.current.clear();
    loadAll();
  }, [client]);

  const browse = async (path: string) => {
    const reqId = ++requestIdRef.current;
    const cached = cacheRef.current.get(path);
    if (cached) {
      setFileList(cached);
    }
    setLoading(true);
    try {
      const fl = await client.files(path);
      if (reqId !== requestIdRef.current) return;
      cacheRef.current.set(fl.path, fl);
      setFileList(fl);
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  };

  const selectParent = (mode: 'drives' | 'local') => {
    setParentMode(mode);
    const rootPath = mode === 'local' ? '/' : (primaryExternalDrive?.path ?? fileList?.roots[0] ?? '/');
    browse(rootPath);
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
    setCleanupPreview(null);
    try {
      const target = fileList?.path.toLowerCase().includes('downloads') ? fileList.path : undefined;
      setCleanupPreview(await client.downloadsCleanupPreview(target));
    } finally {
      setCleanupLoading(false);
    }
  };

  const handleRunCleanup = async () => {
    setCleanupRunning(true);
    const paths = (cleanupPreview?.safe_items ?? []).map((i) => i.path);
    setDeletingPaths((prev) => {
      const next = new Set(prev);
      paths.forEach((p) => next.add(p));
      return next;
    });
    try {
      const res = await client.dispatchAction('storage', 'cleanup_downloads', {
        path: cleanupPreview?.downloads_path || undefined,
      });
      onActionResult(res);
      if (res.ok) {
        setCleanupModalOpen(false);
        cacheRef.current.clear();
        await loadAll(fileList?.path);
      }
    } finally {
      setCleanupRunning(false);
      setDeletingPaths((prev) => {
        const next = new Set(prev);
        paths.forEach((p) => next.delete(p));
        return next;
      });
    }
  };

  const childFolders = useMemo(
    () => (fileList?.entries ?? []).filter((e) => e.is_dir),
    [fileList]
  );

  const breadcrumbs = useMemo(() => {
    if (!fileList?.path) return [];
    const baseRoot =
      parentMode === 'local' ? '/' : (primaryExternalDrive?.path ?? '/');
    if (fileList.path === baseRoot) {
      return [{ label: parentMode === 'local' ? 'Local (/)' : baseRoot, path: baseRoot }];
    }
    const rel =
      baseRoot === '/'
        ? fileList.path.slice(1)
        : fileList.path.startsWith(baseRoot + '/')
          ? fileList.path.slice(baseRoot.length + 1)
          : fileList.path;
    const parts = rel.split('/').filter(Boolean);
    const crumbs = [{ label: parentMode === 'local' ? 'Local' : baseRoot.split('/').pop() || baseRoot, path: baseRoot }];
    let acc = baseRoot === '/' ? '' : baseRoot;
    for (const part of parts) {
      acc += '/' + part;
      crumbs.push({ label: part, path: acc });
    }
    return crumbs;
  }, [fileList, parentMode, primaryExternalDrive]);

  if (preview) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <button
              onClick={() => {
                setPreview(null);
                setConfirmDeletePath(null);
              }}
              className="btn-glass inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Folder
            </button>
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-ng-primary">Storage</h2>
          <p className="text-xs text-ng-secondary">Browse Local & Hard Drives, favorite folders, and inspect files</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={openCleanupModal}
            className="btn-neon-magenta inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Clean Up Downloads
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
                  {primaryExternalDrive?.path ?? '/mnt/media'}
                </p>
              </div>
            </div>
            <span className="shrink-0 rounded-lg bg-[#8B5CF6]/12 px-2.5 py-1 font-mono text-xs font-bold text-[#8B5CF6] dark:text-violet-300">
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
            <span className="shrink-0 rounded-lg bg-[#00F0FF]/12 px-2.5 py-1 font-mono text-xs font-bold text-sky-700 dark:text-[#00F0FF]">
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
                    await browse(fileList.path);
                  }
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
                    className={`group flex items-center justify-between gap-3 px-4 py-2.5 text-xs transition ${
                      isDeletingRow
                        ? 'cursor-wait bg-[#FF2A85]/10 opacity-70'
                        : 'cursor-pointer hover:bg-[#8B5CF6]/8'
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      {isDeletingRow ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#FF2A85]" />
                      ) : entry.is_dir ? (
                        <Folder className="h-4 w-4 shrink-0 text-amber-500 dark:text-amber-400" />
                      ) : (
                        <File className="h-4 w-4 shrink-0 text-[#8B5CF6] dark:text-[#00F0FF]" />
                      )}
                      <span className="truncate font-medium text-ng-primary">{entry.name}</span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {isDeletingRow ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-[#FF2A85]/15 px-2 py-0.5 text-[11px] font-medium text-[#FF2A85]">
                          <Loader2 className="h-3 w-3 animate-spin" /> Deleting...
                        </span>
                      ) : (
                        <>
                          <span className="font-mono text-ng-muted">
                            {formatBytes(entry.size_bytes)}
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
                  await browse(fileList.path);
                }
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

      {/* Safe Downloads Cleanup Modal */}
      {cleanupModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
          <div className="glass-modal flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl">
            <div className="flex items-center justify-between border-b border-ng-subtle px-5 py-4">
              <div className="flex items-center gap-2.5">
                <Sparkles className="h-5 w-5 text-[#FF2A85]" />
                <div>
                  <h3 className="text-base font-bold text-ng-primary">Clean Up Downloads (Safe Mode)</h3>
                  <p className="text-xs text-ng-secondary">
                    Only removes files in Downloads that are verified safely copied into your media library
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
                  Scanning Downloads against Movies, TV, Anime, and Music libraries...
                </div>
              ) : cleanupPreview ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="glass-well rounded-xl p-3">
                      <span className="block text-[11px] text-ng-muted">Safe to Delete</span>
                      <span className="mt-0.5 block text-lg font-bold text-ng-primary">
                        {cleanupPreview.safe_items.length} file(s)
                      </span>
                    </div>
                    <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
                      <span className="block text-[11px] font-medium text-emerald-700 dark:text-emerald-300">Space Reclaimable</span>
                      <span className="mt-0.5 block text-lg font-bold text-ng-primary">
                        {formatBytes(cleanupPreview.total_reclaimable_bytes)}
                      </span>
                    </div>
                    <div className="glass-well rounded-xl p-3">
                      <span className="block text-[11px] text-ng-muted">Unique Files Kept Safe</span>
                      <span className="mt-0.5 block text-lg font-bold text-ng-primary">
                        {cleanupPreview.skipped_count}
                      </span>
                    </div>
                  </div>

                  {cleanupPreview.safe_items.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-6 text-xs text-emerald-700 dark:text-emerald-200">
                      <CheckCircle2 className="h-4 w-4" />
                      Downloads is already clean — no verified duplicates found.
                    </div>
                  ) : (
                    <div className="glass-well divide-y divide-ng overflow-hidden rounded-xl">
                      {cleanupPreview.safe_items.slice(0, 100).map((item) => (
                        <div key={item.path} className="px-3.5 py-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-semibold text-ng-primary">{item.name}</span>
                            <div className="flex shrink-0 items-center gap-2">
                              {item.is_hardlink && (
                                <span className="rounded bg-[#8B5CF6]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#8B5CF6] dark:text-violet-300">
                                  Hardlink
                                </span>
                              )}
                              <span className="font-mono text-ng-secondary">
                                {formatBytes(item.size_bytes)}
                              </span>
                            </div>
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                            Safe copy: {item.matched_path}
                          </p>
                        </div>
                      ))}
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
              {cleanupPreview && cleanupPreview.safe_items.length > 0 && (
                <button
                  type="button"
                  disabled={cleanupRunning}
                  onClick={handleRunCleanup}
                  className="btn-neon-magenta rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {cleanupRunning
                    ? 'Cleaning...'
                    : `Confirm Clean Up (${cleanupPreview.safe_items.length} files)`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
