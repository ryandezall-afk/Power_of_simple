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

import {
  createPersistentEcosystemStorage,
  getCustomSupabaseConfig,
  setCustomSupabaseConfig,
  type CustomSupabaseConfig,
} from './secureStorage';

let cachedAccessToken: string | null = null;
let unsubscribeAuthListener: (() => void) | null = null;

function resolveActiveSupabaseCredentials(): { supabaseUrl: string; supabaseAnonKey: string } {
  const custom = getCustomSupabaseConfig();
  if (custom.useCustomServer && custom.customSupabaseUrl && custom.customSupabaseAnonKey) {
    return {
      supabaseUrl: custom.customSupabaseUrl.replace(/\/+$/, ''),
      supabaseAnonKey: custom.customSupabaseAnonKey,
    };
  }
  return {
    supabaseUrl: import.meta.env.VITE_SUPABASE_URL?.trim() || '',
    supabaseAnonKey: import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() || '',
  };
}

function attachTokenSubscription(): void {
  if (unsubscribeAuthListener) {
    unsubscribeAuthListener();
    unsubscribeAuthListener = null;
  }
  if (!isEcosystemConfigured()) {
    cachedAccessToken = null;
    return;
  }
  void getSession()
    .then((session) => {
      cachedAccessToken = session?.access_token ?? null;
    })
    .catch(() => {
      cachedAccessToken = null;
    });

  unsubscribeAuthListener = onAuthStateChange((_event, session) => {
    cachedAccessToken = session?.access_token ?? null;
  });
}

function ensureEcosystemInitialized(forceReinit = false): void {
  if (forceReinit || !isEcosystemConfigured()) {
    const { supabaseUrl, supabaseAnonKey } = resolveActiveSupabaseCredentials();
    if (!supabaseUrl || !supabaseAnonKey) {
      return;
    }
    initEcosystem({
      supabaseUrl,
      supabaseAnonKey,
      storage: createPersistentEcosystemStorage(),
    });
  }
}

export function initPowerOfSimpleEcosystem(): void {
  ensureEcosystemInitialized(false);
  attachTokenSubscription();
}

export async function applyCustomSupabaseConfig(config: CustomSupabaseConfig): Promise<void> {
  try {
    await signOut();
  } catch {
    // ignore sign-out errors when switching servers
  }
  cachedAccessToken = null;
  setCustomSupabaseConfig(config);
  ensureEcosystemInitialized(true);
  attachTokenSubscription();
}

export async function resetToOfficialCloud(): Promise<void> {
  const current = getCustomSupabaseConfig();
  await applyCustomSupabaseConfig({
    ...current,
    useCustomServer: false,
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
  getCustomSupabaseConfig,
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
  CustomSupabaseConfig,
  EcosystemConnectionDetails,
  EcosystemConnectionState,
  EcosystemProfile,
  EcosystemTextSize,
  EcosystemThemePreference,
  QrSignInSessionResult,
  Session,
  UserServer,
};
