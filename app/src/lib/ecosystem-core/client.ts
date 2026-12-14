import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { EcosystemConfig, EcosystemStorageAdapter } from './types';

const DEFAULT_STORAGE_KEY = 'pos.ecosystem.supabase.auth.v1';

const memoryStore = new Map<string, string>();

const safeBrowserStorage: EcosystemStorageAdapter = {
  getItem(key: string): string | null {
    try {
      if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
        return globalThis.localStorage.getItem(key);
      }
    } catch {
      // Fall back to in-memory store (private browsing / restricted webview / Node tests)
    }
    return memoryStore.get(key) ?? null;
  },
  setItem(key: string, value: string): void {
    try {
      if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
        globalThis.localStorage.setItem(key, value);
        return;
      }
    } catch {
      // Fall back to in-memory store
    }
    memoryStore.set(key, value);
  },
  removeItem(key: string): void {
    try {
      if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
        globalThis.localStorage.removeItem(key);
        return;
      }
    } catch {
      // Fall back to in-memory store
    }
    memoryStore.delete(key);
  },
};

function readEnvValue(keys: string[]): string {
  // 1. Vite / ESM import.meta.env
  try {
    const metaEnv = (import.meta as unknown as { env?: Record<string, unknown> })?.env;
    if (metaEnv) {
      for (const key of keys) {
        const val = metaEnv[key];
        if (typeof val === 'string' && val.trim()) {
          return val.trim();
        }
      }
    }
  } catch {
    // ignore
  }

  // 2. Node / bundler process.env
  try {
    const procEnv = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } })
      ?.process?.env;
    if (procEnv) {
      for (const key of keys) {
        const val = procEnv[key];
        if (typeof val === 'string' && val.trim()) {
          return val.trim();
        }
      }
    }
  } catch {
    // ignore
  }

  return '';
}

export function resolveEcosystemEnv(config?: EcosystemConfig): {
  supabaseUrl: string;
  supabaseAnonKey: string;
} {
  const supabaseUrl =
    config?.supabaseUrl?.trim() ||
    readEnvValue([
      'VITE_SUPABASE_URL',
      'NEXT_PUBLIC_SUPABASE_URL',
      'PUBLIC_SUPABASE_URL',
      'SUPABASE_URL',
    ]);

  const supabaseAnonKey =
    config?.supabaseAnonKey?.trim() ||
    readEnvValue([
      'VITE_SUPABASE_ANON_KEY',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
      'PUBLIC_SUPABASE_ANON_KEY',
      'SUPABASE_ANON_KEY',
    ]);

  return { supabaseUrl, supabaseAnonKey };
}

let cachedClient: SupabaseClient | null = null;
let cachedConfigKey = '';
let explicitConfig: EcosystemConfig | undefined;

export function initEcosystem(config: EcosystemConfig): SupabaseClient | null {
  explicitConfig = config;
  cachedClient = null;
  cachedConfigKey = '';
  return getEcosystemClient();
}

export function isEcosystemConfigured(config?: EcosystemConfig): boolean {
  const { supabaseUrl, supabaseAnonKey } = resolveEcosystemEnv(config ?? explicitConfig);
  return Boolean(supabaseUrl && supabaseAnonKey);
}

export function getEcosystemClient(): SupabaseClient | null {
  const cfg = explicitConfig;
  const { supabaseUrl, supabaseAnonKey } = resolveEcosystemEnv(cfg);
  if (!supabaseUrl || !supabaseAnonKey) {
    return null;
  }

  const key = `${supabaseUrl}|${supabaseAnonKey}|${cfg?.storageKey ?? DEFAULT_STORAGE_KEY}`;
  if (cachedClient && cachedConfigKey === key) {
    return cachedClient;
  }

  cachedClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: cfg?.storageKey ?? DEFAULT_STORAGE_KEY,
      storage: cfg?.storage ?? safeBrowserStorage,
    },
  });
  cachedConfigKey = key;
  return cachedClient;
}

export function requireEcosystemClient(): SupabaseClient {
  const client = getEcosystemClient();
  if (!client) {
    throw new Error(
      'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (or call initEcosystem).'
    );
  }
  return client;
}

export function resetEcosystemClientForTests(): void {
  cachedClient = null;
  cachedConfigKey = '';
  explicitConfig = undefined;
  memoryStore.clear();
}
