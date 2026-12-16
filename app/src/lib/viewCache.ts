import type {
  AuthStatusResponse,
  CapabilitiesResponse,
  DriveInfo,
  FileListResponse,
  OverviewResponse,
} from '../types';

export const WARM_CACHE_TTL_MS = 60_000;
const STORAGE_KEY_PREFIX = 'pos_warm_state_v1:';

export interface WarmAppState {
  savedAt: number;
  activeTab?: string;
  settingsSection?: string;
  storagePath?: string;
  caps?: CapabilitiesResponse;
  authState?: AuthStatusResponse;
  agentVersion?: string | null;
  overview?: OverviewResponse;
  drives?: DriveInfo[];
  storageFiles?: FileListResponse;
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadWarmState(serverKey: string | null | undefined, now = Date.now()): WarmAppState | null {
  if (!serverKey) return null;
  const store = getStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(`${STORAGE_KEY_PREFIX}${serverKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WarmAppState;
    if (!parsed || typeof parsed.savedAt !== 'number') {
      store.removeItem(`${STORAGE_KEY_PREFIX}${serverKey}`);
      return null;
    }
    if (now - parsed.savedAt > WARM_CACHE_TTL_MS) {
      store.removeItem(`${STORAGE_KEY_PREFIX}${serverKey}`);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function patchWarmState(
  serverKey: string | null | undefined,
  patch: Partial<Omit<WarmAppState, 'savedAt'>>,
  now = Date.now()
): void {
  if (!serverKey) return;
  const store = getStorage();
  if (!store) return;
  try {
    const existing = loadWarmState(serverKey, now) ?? { savedAt: now };
    const next: WarmAppState = {
      ...existing,
      ...patch,
      savedAt: now,
    };
    store.setItem(`${STORAGE_KEY_PREFIX}${serverKey}`, JSON.stringify(next));
  } catch {
    // Ignore storage quota or serialization errors
  }
}

export function clearWarmState(serverKey?: string | null): void {
  const store = getStorage();
  if (!store) return;
  try {
    if (serverKey) {
      store.removeItem(`${STORAGE_KEY_PREFIX}${serverKey}`);
      return;
    }
    const toDelete: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k && k.startsWith(STORAGE_KEY_PREFIX)) {
        toDelete.push(k);
      }
    }
    for (const k of toDelete) {
      store.removeItem(k);
    }
  } catch {
    // ignore
  }
}
