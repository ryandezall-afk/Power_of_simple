import { useEffect, useState } from 'react';

export interface StoragePathsConfig {
  mediaRoot: string;
  configRoot: string;
}

export const DEFAULT_MEDIA_ROOT = '/mnt/media/Media';
export const DEFAULT_CONFIG_ROOT = '/home/serverfloor/server/configs';

const STORAGE_KEY = 'pos_deploy_storage_paths_v1';
const CHANGE_EVENT = 'pos-storage-paths-changed';

function normalizeRoot(val: string, fallback: string): string {
  const clean = val.trim().replace(/\/+$/, '');
  return clean || fallback;
}

export function loadStoragePaths(): StoragePathsConfig {
  if (typeof window === 'undefined') {
    return { mediaRoot: DEFAULT_MEDIA_ROOT, configRoot: DEFAULT_CONFIG_ROOT };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { mediaRoot: DEFAULT_MEDIA_ROOT, configRoot: DEFAULT_CONFIG_ROOT };
    const parsed = JSON.parse(raw) as Partial<StoragePathsConfig>;
    return {
      mediaRoot: normalizeRoot(parsed.mediaRoot ?? '', DEFAULT_MEDIA_ROOT),
      configRoot: normalizeRoot(parsed.configRoot ?? '', DEFAULT_CONFIG_ROOT),
    };
  } catch {
    return { mediaRoot: DEFAULT_MEDIA_ROOT, configRoot: DEFAULT_CONFIG_ROOT };
  }
}

export function saveStoragePaths(next: Partial<StoragePathsConfig>): StoragePathsConfig {
  const current = loadStoragePaths();
  const merged: StoragePathsConfig = {
    mediaRoot: normalizeRoot(next.mediaRoot ?? current.mediaRoot, DEFAULT_MEDIA_ROOT),
    configRoot: normalizeRoot(next.configRoot ?? current.configRoot, DEFAULT_CONFIG_ROOT),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
      window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: merged }));
    } catch {
      // ignore storage quota errors
    }
  }
  return merged;
}

export function applyStorageRootsToVolumes(volumes: string, paths: StoragePathsConfig): string {
  if (!volumes) return volumes;
  const mediaRoot = normalizeRoot(paths.mediaRoot, DEFAULT_MEDIA_ROOT);
  const configRoot = normalizeRoot(paths.configRoot, DEFAULT_CONFIG_ROOT);
  return volumes
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return '';
      if (trimmed.startsWith('/data/media')) {
        return `${mediaRoot}${trimmed.slice('/data/media'.length)}`;
      }
      if (trimmed.startsWith('/data/configs')) {
        return `${configRoot}${trimmed.slice('/data/configs'.length)}`;
      }
      return trimmed;
    })
    .filter(Boolean)
    .join('\n');
}

export function useStoragePaths(): [StoragePathsConfig, (next: Partial<StoragePathsConfig>) => void] {
  const [paths, setPaths] = useState<StoragePathsConfig>(() => loadStoragePaths());

  useEffect(() => {
    const handler = () => setPaths(loadStoragePaths());
    window.addEventListener(CHANGE_EVENT, handler);
    window.addEventListener('storage', handler);
    return () => {
      window.removeEventListener(CHANGE_EVENT, handler);
      window.removeEventListener('storage', handler);
    };
  }, []);

  const update = (next: Partial<StoragePathsConfig>) => {
    const saved = saveStoragePaths(next);
    setPaths(saved);
  };

  return [paths, update];
}
