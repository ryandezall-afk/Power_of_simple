import { invoke } from '@tauri-apps/api/core';
import { isNativeTauriApp } from './platform';
import type { ServerProfile } from '../types';

export const SERVERS_STORAGE_KEY = 'pos.servers.v1';
export const SESSION_TOKENS_STORAGE_KEY = 'pos.sessionTokens.v1';
export const LAST_SERVER_URL_STORAGE_KEY = 'pos.lastServerUrl.v1';
export const CUSTOM_SUPABASE_STORAGE_KEY = 'pos.customSupabase.v1';

export interface CustomSupabaseConfig {
  useCustomServer: boolean;
  customSupabaseUrl: string;
  customSupabaseAnonKey: string;
}
const NATIVE_SECRETS_KEY = 'pos.credentials.v1';
const NATIVE_CHUNK_SIZE = 1800; // Safely under Windows Credential Manager's 2560-byte limit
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
  supabaseAuth?: Record<string, string>;
  customSupabase?: CustomSupabaseConfig;
  lastServerUrl?: string;
}

let memoryStore: SecretStorePayload = {
  apiKeys: {},
  sessionTokens: {},
  supabaseAuth: {},
  lastServerUrl: undefined,
};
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

async function readRawNativeSecret(key: string): Promise<{ available: boolean; value: string | null }> {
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

async function writeRawNativeSecret(key: string, value: string): Promise<boolean> {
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

async function readNativeSecret(key: string): Promise<{ available: boolean; value: string | null }> {
  const head = await readRawNativeSecret(key);
  if (!head.available || !head.value) return head;
  if (head.value.startsWith('{"__chunked":true,')) {
    try {
      const manifest = JSON.parse(head.value) as { __chunked?: boolean; count?: number };
      const count = typeof manifest.count === 'number' ? manifest.count : 0;
      if (count > 0 && count <= 32) {
        let joined = '';
        for (let i = 0; i < count; i += 1) {
          const part = await readRawNativeSecret(`${key}.chunk.${i}`);
          if (!part.available || part.value === null) {
            return { available: true, value: null };
          }
          joined += part.value;
        }
        return { available: true, value: joined };
      }
    } catch {
      return { available: true, value: null };
    }
  }
  return head;
}

async function writeNativeSecret(key: string, value: string): Promise<boolean> {
  if (value.length <= NATIVE_CHUNK_SIZE) {
    return writeRawNativeSecret(key, value);
  }
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += NATIVE_CHUNK_SIZE) {
    chunks.push(value.slice(i, i + NATIVE_CHUNK_SIZE));
  }
  for (let i = 0; i < chunks.length; i += 1) {
    const ok = await writeRawNativeSecret(`${key}.chunk.${i}`, chunks[i]);
    if (!ok) return false;
  }
  return writeRawNativeSecret(key, JSON.stringify({ __chunked: true, count: chunks.length }));
}

function parsePayload(raw: string | null): SecretStorePayload {
  if (!raw) return { apiKeys: {}, sessionTokens: {}, supabaseAuth: {}, lastServerUrl: undefined };
  try {
    const parsed = JSON.parse(raw) as Partial<SecretStorePayload>;
    return {
      apiKeys: parsed.apiKeys && typeof parsed.apiKeys === 'object' ? { ...parsed.apiKeys } : {},
      sessionTokens:
        parsed.sessionTokens && typeof parsed.sessionTokens === 'object' ? { ...parsed.sessionTokens } : {},
      supabaseAuth:
        parsed.supabaseAuth && typeof parsed.supabaseAuth === 'object' ? { ...parsed.supabaseAuth } : {},
      lastServerUrl:
        typeof parsed.lastServerUrl === 'string' && parsed.lastServerUrl.trim()
          ? parsed.lastServerUrl.trim()
          : undefined,
    };
  } catch {
    return { apiKeys: {}, sessionTokens: {}, supabaseAuth: {}, lastServerUrl: undefined };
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

    if (!payload.lastServerUrl && typeof localStorage !== 'undefined') {
      try {
        const storedUrl = localStorage.getItem(LAST_SERVER_URL_STORAGE_KEY)?.trim();
        if (storedUrl) {
          payload.lastServerUrl = storedUrl;
          needsMigrationWrite = true;
        }
      } catch {
        // ignore storage errors
      }
    }

    memoryStore = payload;
    nativeStoreAvailable = native.available;

    // If WebView localStorage was cleared during an app update, restore Supabase auth
    // entries and lastServerUrl back into localStorage from the native secret store.
    if (typeof localStorage !== 'undefined') {
      try {
        for (const [k, v] of Object.entries(payload.supabaseAuth ?? {})) {
          if (k && v && !localStorage.getItem(k)) {
            localStorage.setItem(k, v);
          }
        }
        if (payload.lastServerUrl && !localStorage.getItem(LAST_SERVER_URL_STORAGE_KEY)) {
          localStorage.setItem(LAST_SERVER_URL_STORAGE_KEY, payload.lastServerUrl);
        }
      } catch {
        // ignore storage errors
      }
    }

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

export function getCachedLastServerUrl(): string | null {
  if (memoryStore.lastServerUrl) return memoryStore.lastServerUrl;
  if (typeof localStorage !== 'undefined') {
    try {
      const val = localStorage.getItem(LAST_SERVER_URL_STORAGE_KEY)?.trim();
      if (val) return val;
    } catch {
      // ignore storage errors
    }
  }
  return null;
}

export function setCachedLastServerUrl(url: string | null): void {
  const clean = url?.trim() || undefined;
  memoryStore = { ...memoryStore, lastServerUrl: clean };
  if (typeof localStorage !== 'undefined') {
    try {
      if (clean) {
        localStorage.setItem(LAST_SERVER_URL_STORAGE_KEY, clean);
      } else {
        localStorage.removeItem(LAST_SERVER_URL_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }
  if (nativeStoreAvailable) {
    queuePersistNative();
  }
}

export function getCustomSupabaseConfig(): CustomSupabaseConfig {
  if (memoryStore.customSupabase) {
    return memoryStore.customSupabase;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(CUSTOM_SUPABASE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CustomSupabaseConfig>;
        return {
          useCustomServer: Boolean(parsed.useCustomServer),
          customSupabaseUrl: typeof parsed.customSupabaseUrl === 'string' ? parsed.customSupabaseUrl.trim() : '',
          customSupabaseAnonKey:
            typeof parsed.customSupabaseAnonKey === 'string' ? parsed.customSupabaseAnonKey.trim() : '',
        };
      }
    } catch {
      // ignore parse errors
    }
  }
  return { useCustomServer: false, customSupabaseUrl: '', customSupabaseAnonKey: '' };
}

export function setCustomSupabaseConfig(config: CustomSupabaseConfig): void {
  const clean: CustomSupabaseConfig = {
    useCustomServer: Boolean(config.useCustomServer),
    customSupabaseUrl: config.customSupabaseUrl.trim(),
    customSupabaseAnonKey: config.customSupabaseAnonKey.trim(),
  };
  memoryStore = { ...memoryStore, customSupabase: clean };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(CUSTOM_SUPABASE_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // ignore storage errors
    }
  }
  if (nativeStoreAvailable) {
    queuePersistNative();
  }
}

/**
 * Dual-layer storage adapter for Supabase auth sessions: persists to both
 * WebView localStorage AND native Keystore/Keychain so sessions survive app updates.
 */
export function createPersistentEcosystemStorage(): {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
} {
  return {
    getItem(key: string): string | null {
      const memVal = memoryStore.supabaseAuth?.[key];
      if (typeof localStorage !== 'undefined') {
        try {
          const localVal = localStorage.getItem(key);
          if (localVal) return localVal;
        } catch {
          // fall back to native-hydrated memory cache
        }
      }
      return memVal ?? null;
    },
    setItem(key: string, value: string): void {
      memoryStore = {
        ...memoryStore,
        supabaseAuth: { ...(memoryStore.supabaseAuth ?? {}), [key]: value },
      };
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(key, value);
        } catch {
          // ignore storage errors
        }
      }
      if (nativeStoreAvailable) {
        queuePersistNative();
      }
    },
    removeItem(key: string): void {
      const nextAuth = { ...(memoryStore.supabaseAuth ?? {}) };
      delete nextAuth[key];
      memoryStore = { ...memoryStore, supabaseAuth: nextAuth };
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.removeItem(key);
        } catch {
          // ignore storage errors
        }
      }
      if (nativeStoreAvailable) {
        queuePersistNative();
      }
    },
  };
}

/**
 * Resets internal state; intended for automated tests only.
 */
export function _resetSecureStorageForTests(): void {
  memoryStore = { apiKeys: {}, sessionTokens: {}, supabaseAuth: {}, lastServerUrl: undefined };
  nativeStoreAvailable = false;
  initialized = false;
  initPromise = null;
  persistQueue = Promise.resolve();
}
