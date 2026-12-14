import type { ServerProfile } from '../types';
import {
  getCachedApiKey,
  getCachedLastServerUrl,
  isUsingNativeSecretStore,
  SERVERS_STORAGE_KEY,
  setCachedLastServerUrl,
  syncApiKeysToSecureStore,
} from './secureStorage';

const ACTIVE_ID_KEY = 'pos.activeServerId.v1';

export function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function loadServers(): ServerProfile[] {
  try {
    const raw = localStorage.getItem(SERVERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((s) => ({
      ...s,
      apiKey: getCachedApiKey(s.id) || (typeof s.apiKey === 'string' ? s.apiKey : ''),
    }));
  } catch {
    return [];
  }
}

export function saveServers(servers: ServerProfile[]): void {
  syncApiKeysToSecureStore(servers);
  const toStore = isUsingNativeSecretStore()
    ? servers.map((s) => ({ ...s, apiKey: '' }))
    : servers;
  localStorage.setItem(SERVERS_STORAGE_KEY, JSON.stringify(toStore));
}

export function loadActiveServerId(): string | null {
  return localStorage.getItem(ACTIVE_ID_KEY);
}

export function saveActiveServerId(id: string | null): void {
  if (id) {
    localStorage.setItem(ACTIVE_ID_KEY, id);
  } else {
    localStorage.removeItem(ACTIVE_ID_KEY);
  }
}

export function loadLastServerUrl(): string | null {
  return getCachedLastServerUrl();
}

export function saveLastServerUrl(url: string | null): void {
  setCachedLastServerUrl(url);
}

export interface ParsedPairingPayload extends Pick<ServerProfile, 'name' | 'url' | 'apiKey'> {
  qrToken?: string;
}

export function encodePairingPayload(server: Pick<ServerProfile, 'name' | 'url' | 'apiKey'>): string {
  return JSON.stringify({
    name: server.name,
    url: server.url,
    apiKey: server.apiKey,
  });
}

export function encodeSignInQrPayload(
  server: Pick<ServerProfile, 'name' | 'url' | 'apiKey'>,
  qrToken: string
): string {
  const params = new URLSearchParams({
    name: server.name,
    url: server.url,
    apiKey: server.apiKey,
    qrToken,
  });
  return `pos://signin?${params.toString()}`;
}

export function parsePairingPayload(input: string): ParsedPairingPayload | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^pos:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed.replace(/^pos:\/\//i, 'https://'));
      const url = parsed.searchParams.get('url');
      const apiKey = parsed.searchParams.get('key') || parsed.searchParams.get('apiKey') || '';
      const name = parsed.searchParams.get('name') || 'My Server';
      const qrToken = parsed.searchParams.get('qrToken') || undefined;
      if (url && (apiKey || qrToken)) {
        return { name, url, apiKey, ...(qrToken ? { qrToken } : {}) };
      }
    } catch {
      return null;
    }
  }

  try {
    const obj = JSON.parse(trimmed);
    if (typeof obj?.url === 'string' && typeof obj?.apiKey === 'string') {
      return {
        name: typeof obj.name === 'string' && obj.name ? obj.name : 'My Server',
        url: obj.url,
        apiKey: obj.apiKey,
      };
    }
  } catch {
    return null;
  }

  return null;
}
