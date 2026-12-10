import { invoke } from '@tauri-apps/api/core';
import { isNativeTauriApp } from './platform';
import type { ServerProfile } from '../types';

export const SERVERS_STORAGE_KEY = 'pos.servers.v1';
export const SESSION_TOKENS_STORAGE_KEY = 'pos.sessionTokens.v1';
const NATIVE_SECRETS_KEY = 'pos.credentials.v1';
const INIT_TIMEOUT_MS = 2000;

interface AndroidSecretsBridge {
  getSecret(key: string): string | null;
  setSecret(key: string, value: string): boolean;
  deleteSecret(key: string): boolean;
}

declare global {
  interface Window {
    __POS_NATIVE_SECRETS__?: AndroidSecretsBridge;
  }
}

export interface SecretStorePayload {
  apiKeys: Record<string, string>;
  sessionTokens: Record<string, string>;
}

let memoryStore: SecretStorePayload = { apiKeys: {}, sessionTokens: {} };
let nativeStoreAvailable = false;
let initialized = false;
let initPromise: Promise<void> | null = null;
let persistQueue: Promise<void> = Promise.resolve();

function getAndroidBridge(): AndroidSecretsBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.__POS_NATIVE_SECRETS__;
  if (bridge && typeof bridge.getSecret === 'function' && typeof bridge.setSecret === 'function') {
    return bridge;
  }
  return null;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Secure storage operation timed out')), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function readNativeSecret(key: string): Promise<{ available: boolean; value: string | null }> {
  const androidBridge = getAndroidBridge();
  if (androidBridge) {
    try {
      return { available: true, value: androidBridge.getSecret(key) ?? null };
    } catch {
      return { available: false, value: null };
    }
  }
  if (!isNativeTauriApp()) {
    return { available: false, value: null };
  }
  try {
    const val = await withTimeout(invoke<string | null>('get_secret', { key }), INIT_TIMEOUT_MS);
    return { available: true, value: val ?? null };
  } catch {
    return { available: false, value: null };
  }
}

async function writeNativeSecret(key: string, value: string): Promise<boolean> {
  const androidBridge = getAndroidBridge();
  if (androidBridge) {
    try {
      return Boolean(androidBridge.setSecret(key, value));
    } catch {
      return false;
    }
  }
  if (!isNativeTauriApp()) {
    return false;
  }
  try {
    await withTimeout(invoke<void>('set_secret', { key, value }), INIT_TIMEOUT_MS);
    return true;
  } catch {
    return false;
  }
}

function parsePayload(raw: string | null): SecretStorePayload {
  if (!raw) return { apiKeys: {}, sessionTokens: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<SecretStorePayload>;
    return {
      apiKeys: parsed.apiKeys && typeof parsed.apiKeys === 'object' ? { ...parsed.apiKeys } : {},
      sessionTokens:
        parsed.sessionTokens && typeof parsed.sessionTokens === 'object' ? { ...parsed.sessionTokens } : {},
    };
  } catch {
    return { apiKeys: {}, sessionTokens: {} };
  }
}

function readLegacyServers(): ServerProfile[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SERVERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readLegacySessionTokens(): Record<string, string> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(SESSION_TOKENS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function stripLegacyLocalStorageSecrets(servers: ServerProfile[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const sanitized = servers.map((s) => ({ ...s, apiKey: '' }));
    localStorage.setItem(SERVERS_STORAGE_KEY, JSON.stringify(sanitized));
    localStorage.removeItem(SESSION_TOKENS_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

function queuePersistNative(): void {
  if (!nativeStoreAvailable) return;
  const snapshot = JSON.stringify(memoryStore);
  persistQueue = persistQueue.then(async () => {
    const ok = await writeNativeSecret(NATIVE_SECRETS_KEY, snapshot);
    if (!ok) {
      nativeStoreAvailable = false;
    }
  });
}

/**
 * Hydrates in-memory credential cache from the platform's native secret store
 * (Android Keystore, iOS Keychain, Linux Secret Service) and performs a seamless
 * one-time migration from legacy plain WebView localStorage if needed.
 */
export async function initSecureStorage(): Promise<void> {
  if (initialized) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const native = await readNativeSecret(NATIVE_SECRETS_KEY);
    const payload = parsePayload(native.value);
    const legacyServers = readLegacyServers();
    const legacyTokens = readLegacySessionTokens();

    let needsMigrationWrite = false;
    for (const s of legacyServers) {
      if (s.id && typeof s.apiKey === 'string' && s.apiKey) {
        if (!payload.apiKeys[s.id]) {
          payload.apiKeys[s.id] = s.apiKey;
        }
        needsMigrationWrite = true;
      }
    }
    for (const [baseUrl, token] of Object.entries(legacyTokens)) {
      if (baseUrl && typeof token === 'string' && token) {
        if (!payload.sessionTokens[baseUrl]) {
          payload.sessionTokens[baseUrl] = token;
        }
        needsMigrationWrite = true;
      }
    }

    memoryStore = payload;
    nativeStoreAvailable = native.available;

    if (native.available) {
      if (needsMigrationWrite || native.value === null) {
        const wrote = await writeNativeSecret(NATIVE_SECRETS_KEY, JSON.stringify(memoryStore));
        if (wrote) {
          if (needsMigrationWrite) {
            stripLegacyLocalStorageSecrets(legacyServers);
          }
        } else {
          nativeStoreAvailable = false;
        }
      }
    }

    initialized = true;
  })();

  return initPromise;
}

export function isUsingNativeSecretStore(): boolean {
  return nativeStoreAvailable;
}

export function getCachedApiKey(serverId: string): string {
  return memoryStore.apiKeys[serverId] ?? '';
}

export function syncApiKeysToSecureStore(servers: ServerProfile[]): void {
  const nextKeys: Record<string, string> = {};
  for (const s of servers) {
    if (s.id && s.apiKey) {
      nextKeys[s.id] = s.apiKey;
    }
  }
  memoryStore = { ...memoryStore, apiKeys: nextKeys };
  queuePersistNative();
}

export function getCachedSessionToken(baseUrl: string): string | null {
  const mem = memoryStore.sessionTokens[baseUrl];
  if (mem) return mem;
  if (!nativeStoreAvailable) {
    const fallback = readLegacySessionTokens();
    return typeof fallback[baseUrl] === 'string' && fallback[baseUrl] ? fallback[baseUrl] : null;
  }
  return null;
}

export function setCachedSessionToken(baseUrl: string, token: string | null): void {
  const next = { ...memoryStore.sessionTokens };
  if (token) {
    next[baseUrl] = token;
  } else {
    delete next[baseUrl];
  }
  memoryStore = { ...memoryStore, sessionTokens: next };

  if (nativeStoreAvailable) {
    queuePersistNative();
  } else if (typeof localStorage !== 'undefined') {
    try {
      const map = readLegacySessionTokens();
      if (token) {
        map[baseUrl] = token;
      } else {
        delete map[baseUrl];
      }
      localStorage.setItem(SESSION_TOKENS_STORAGE_KEY, JSON.stringify(map));
    } catch {
      // ignore storage errors
    }
  }
}

/**
 * Resets internal state; intended for automated tests only.
 */
export function _resetSecureStorageForTests(): void {
  memoryStore = { apiKeys: {}, sessionTokens: {} };
  nativeStoreAvailable = false;
  initialized = false;
  initPromise = null;
  persistQueue = Promise.resolve();
}
