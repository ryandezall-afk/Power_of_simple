import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js';

export type EcosystemThemePreference = 'system' | 'light' | 'dark';
export type EcosystemTextSize = 'system' | 'small' | 'default' | 'large' | 'xlarge';

/**
 * Progressive capability state across every app in the Power of Simple ecosystem:
 * - 'standalone':       No Supabase session (local / on-device only).
 * - 'cloud_synced':     Signed into Supabase, but no reachable Home Server linked yet.
 * - 'server_connected': Signed into Supabase + primary Home Server reachable.
 */
export type EcosystemConnectionState = 'standalone' | 'cloud_synced' | 'server_connected';

export interface EcosystemStorageAdapter {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

export interface EcosystemConfig {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  storageKey?: string;
  storage?: EcosystemStorageAdapter;
}

export interface EcosystemProfile {
  id: string;
  username: string | null;
  avatar_url: string | null;
  theme_preference: EcosystemThemePreference;
  text_size: EcosystemTextSize;
  updated_at: string;
}

export interface EcosystemProfilePatch {
  username?: string | null;
  avatar_url?: string | null;
  theme_preference?: EcosystemThemePreference;
  text_size?: EcosystemTextSize;
}

export interface UserServer {
  id: string;
  user_id: string;
  server_name: string;
  server_url: string;
  is_primary: boolean;
  last_seen_at: string;
  created_at: string;
}

export interface UpsertUserServerInput {
  server_name: string;
  server_url: string;
  is_primary?: boolean;
}

export interface QrSignInSessionResult {
  id: string;
  code: string;
  /** Ready-to-encode URI for QR codes: pos://ecosystem-signin?code=...&k=... */
  qrPayload: string;
  expiresAt: string;
}

export interface EcosystemConnectionDetails {
  state: EcosystemConnectionState;
  session: Session | null;
  primaryServer: UserServer | null;
  serverReachable: boolean;
}

export interface ServerFetchOptions extends RequestInit {
  /** Override the discovered primary server URL for a single request. */
  serverUrl?: string;
  /** Request timeout in milliseconds (default: 15000). */
  timeoutMs?: number;
  /** Optional fallback API key header if no Supabase session is active. */
  fallbackApiKey?: string;
}

export interface NocturneProgress {
  id: string;
  user_id: string;
  item_key: string;
  media_type: string;
  format: string | null;
  percent_complete: number;
  current_location: string | null;
  updated_at: string;
}

export interface NocturneBookmark {
  id: string;
  user_id: string;
  item_key: string;
  location: string;
  note: string | null;
  created_at: string;
}

export interface MusicPlaylist {
  id: string;
  user_id: string;
  name: string;
  track_ids: string[];
  updated_at: string;
}

export interface MusicFavorite {
  id: string;
  user_id: string;
  track_id: string;
  created_at: string;
}

export type EcosystemAuthStateCallback = (event: AuthChangeEvent, session: Session | null) => void;

export type { AuthChangeEvent, Session, User };
