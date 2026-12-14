import {
  claimQrSignInSession,
  createQrSignInSession,
  getAccessToken,
  getConnectionDetails,
  getConnectionState,
  getLinkedServers,
  getPrimaryServer,
  getProfile,
  getSession,
  handleAuthCallbackFromUrl,
  initEcosystem,
  isEcosystemConfigured,
  onAuthStateChange,
  parseEcosystemQrPayload,
  refreshAccessToken,
  removeUserServer,
  serverFetch,
  signIn,
  signOut,
  signUp,
  syncPreferences,
  updateProfile,
  upsertUserServer,
  type EcosystemConnectionDetails,
  type EcosystemConnectionState,
  type EcosystemProfile,
  type EcosystemTextSize,
  type EcosystemThemePreference,
  type QrSignInSessionResult,
  type Session,
  type UserServer,
} from '@pos/ecosystem-core';

import { createPersistentEcosystemStorage } from './secureStorage';

// Public Supabase client config (RLS-protected; overridable via VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY)
const DEFAULT_SUPABASE_URL = 'https://uxbazomlsrvzqohlfylz.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_g1BMoA8VwB8JWIwyNWzMnQ_u_ryhwui';

let cachedAccessToken: string | null = null;
let tokenSubscriptionInitialized = false;

function ensureEcosystemInitialized(forceReinit = false): void {
  if (forceReinit || !isEcosystemConfigured()) {
    const envUrl = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env
      ?.VITE_SUPABASE_URL;
    const envKey = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env
      ?.VITE_SUPABASE_ANON_KEY;
    initEcosystem({
      supabaseUrl: envUrl?.trim() || DEFAULT_SUPABASE_URL,
      supabaseAnonKey: envKey?.trim() || DEFAULT_SUPABASE_PUBLISHABLE_KEY,
      storage: createPersistentEcosystemStorage(),
    });
  }
}

ensureEcosystemInitialized();

export function initPowerOfSimpleEcosystem(): void {
  if (tokenSubscriptionInitialized) return;
  tokenSubscriptionInitialized = true;

  // Re-initialize after initSecureStorage() has hydrated native Keystore/Keychain values
  ensureEcosystemInitialized(true);
  if (!isEcosystemConfigured()) {
    return;
  }

  void getSession()
    .then((session) => {
      cachedAccessToken = session?.access_token ?? null;
    })
    .catch(() => {
      cachedAccessToken = null;
    });

  onAuthStateChange((_event, session) => {
    cachedAccessToken = session?.access_token ?? null;
  });
}

export function getCachedEcosystemAccessToken(): string | null {
  return cachedAccessToken;
}

export function setCachedEcosystemAccessToken(token: string | null): void {
  cachedAccessToken = token;
}

export {
  claimQrSignInSession,
  createQrSignInSession,
  getAccessToken,
  getConnectionDetails,
  getConnectionState,
  getLinkedServers,
  getPrimaryServer,
  getProfile,
  getSession,
  handleAuthCallbackFromUrl,
  initEcosystem,
  isEcosystemConfigured,
  onAuthStateChange,
  parseEcosystemQrPayload,
  refreshAccessToken,
  removeUserServer,
  serverFetch,
  signIn,
  signOut,
  signUp,
  syncPreferences,
  updateProfile,
  upsertUserServer,
};

export type {
  EcosystemConnectionDetails,
  EcosystemConnectionState,
  EcosystemProfile,
  EcosystemTextSize,
  EcosystemThemePreference,
  QrSignInSessionResult,
  Session,
  UserServer,
};
