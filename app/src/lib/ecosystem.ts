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

// Supabase client config injected via VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
// (from .env.local in local dev or GitHub Secrets in CI)
let cachedAccessToken: string | null = null;
let tokenSubscriptionInitialized = false;

function ensureEcosystemInitialized(forceReinit = false): void {
  if (forceReinit || !isEcosystemConfigured()) {
    const envUrl = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env
      ?.VITE_SUPABASE_URL?.trim();
    const envKey = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env
      ?.VITE_SUPABASE_ANON_KEY?.trim();
    if (!envUrl || !envKey) {
      return;
    }
    initEcosystem({
      supabaseUrl: envUrl,
      supabaseAnonKey: envKey,
      storage: createPersistentEcosystemStorage(),
    });
  }
}

export function initPowerOfSimpleEcosystem(): void {
  if (tokenSubscriptionInitialized) return;
  tokenSubscriptionInitialized = true;

  // Initialize once after initSecureStorage() has hydrated native Keystore/Keychain values
  ensureEcosystemInitialized(false);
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
