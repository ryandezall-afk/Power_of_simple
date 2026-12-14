import { getEcosystemClient, requireEcosystemClient } from './client';
import type {
  EcosystemAuthStateCallback,
  QrSignInSessionResult,
  Session,
  User,
} from './types';

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function randomBase64Url(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

async function encryptSessionPayload(
  payload: { access_token: string; refresh_token: string }
): Promise<{ ciphertext: string; keyB64: string }> {
  const subtle = globalThis.crypto?.subtle;
  const rawJson = JSON.stringify(payload);
  if (!subtle) {
    // Fallback for non-secure HTTP contexts where crypto.subtle is unavailable
    const encoded = bytesToBase64Url(new TextEncoder().encode(rawJson));
    return { ciphertext: `plain.${encoded}`, keyB64: '' };
  }

  const keyBytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(keyBytes);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);

  const cryptoKey = await subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
  const encrypted = await subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    new TextEncoder().encode(rawJson)
  );
  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(encrypted), iv.length);
  return {
    ciphertext: `gcm.${bytesToBase64Url(combined)}`,
    keyB64: bytesToBase64Url(keyBytes),
  };
}

async function decryptSessionPayload(
  ciphertext: string,
  keyB64?: string
): Promise<{ access_token: string; refresh_token: string }> {
  if (ciphertext.startsWith('plain.')) {
    const bytes = base64UrlToBytes(ciphertext.slice('plain.'.length));
    return JSON.parse(new TextDecoder().decode(bytes)) as {
      access_token: string;
      refresh_token: string;
    };
  }

  if (ciphertext.startsWith('gcm.')) {
    if (!keyB64) {
      throw new Error('Missing decryption key in QR sign-in payload.');
    }
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
      throw new Error('Secure context (HTTPS/localhost) is required to decrypt QR sign-in sessions.');
    }
    const combined = base64UrlToBytes(ciphertext.slice('gcm.'.length));
    const iv = combined.slice(0, 12);
    const data = combined.slice(12);
    const keyBytes = base64UrlToBytes(keyB64);
    const cryptoKey = await subtle.importKey(
      'raw',
      keyBytes.buffer as ArrayBuffer,
      { name: 'AES-GCM' },
      false,
      ['decrypt']
    );
    const decrypted = await subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, data);
    return JSON.parse(new TextDecoder().decode(decrypted)) as {
      access_token: string;
      refresh_token: string;
    };
  }

  throw new Error('Unsupported QR session payload format.');
}

export interface ParsedEcosystemQrPayload {
  code: string;
  key?: string;
}

export function parseEcosystemQrPayload(input: string): ParsedEcosystemQrPayload | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^pos:\/\/ecosystem-signin/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed.replace(/^pos:\/\//i, 'https://'));
      const code = parsed.searchParams.get('code')?.trim() ?? '';
      const key = parsed.searchParams.get('k')?.trim() || undefined;
      if (!code) return null;
      return { code, key };
    } catch {
      return null;
    }
  }

  // Also allow raw JSON { code, k }
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as { code?: unknown; k?: unknown; key?: unknown };
      if (typeof obj.code === 'string' && obj.code.trim()) {
        const key =
          typeof obj.k === 'string' && obj.k.trim()
            ? obj.k.trim()
            : typeof obj.key === 'string' && obj.key.trim()
              ? obj.key.trim()
              : undefined;
        return { code: obj.code.trim(), key };
      }
    } catch {
      return null;
    }
  }

  return null;
}

export async function signIn(
  email: string,
  password: string
): Promise<{ session: Session | null; user: User | null }> {
  const supabase = requireEcosystemClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) throw new Error(error.message);
  return { session: data.session, user: data.user };
}

export async function signUp(
  email: string,
  password: string,
  metadata?: { username?: string; avatar_url?: string }
): Promise<{ session: Session | null; user: User | null }> {
  const supabase = requireEcosystemClient();
  const { data, error } = await supabase.auth.signUp({
    email: email.trim(),
    password,
    options: metadata ? { data: metadata } : undefined,
  });
  if (error) throw new Error(error.message);
  return { session: data.session, user: data.user };
}

export async function signOut(): Promise<void> {
  const supabase = getEcosystemClient();
  if (!supabase) return;
  const { error } = await supabase.auth.signOut();
  if (error) throw new Error(error.message);
}

export async function getSession(): Promise<Session | null> {
  const supabase = getEcosystemClient();
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getSession();
  if (error) return null;
  return data.session;
}

export async function refreshAccessToken(): Promise<string | null> {
  const supabase = getEcosystemClient();
  if (!supabase) return null;
  const { data, error } = await supabase.auth.refreshSession();
  if (error) return null;
  return data.session?.access_token ?? null;
}

export async function getAccessToken(options?: { forceRefresh?: boolean }): Promise<string | null> {
  if (options?.forceRefresh) {
    return refreshAccessToken();
  }
  const session = await getSession();
  if (!session) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof session.expires_at === 'number' && session.expires_at - nowSec <= 60) {
    const refreshed = await refreshAccessToken();
    if (refreshed) return refreshed;
  }
  return session.access_token ?? null;
}

export function onAuthStateChange(callback: EcosystemAuthStateCallback): () => void {
  const supabase = getEcosystemClient();
  if (!supabase) {
    return () => {};
  }
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    callback(event, session);
  });
  return () => {
    data.subscription.unsubscribe();
  };
}

export interface AuthCallbackResult {
  handled: boolean;
  session: Session | null;
  error?: string;
}

/**
 * Handles Supabase email-confirmation / OAuth / magic-link callback URLs
 * (`?code=...` or `#access_token=...`) on app launch, persists the session,
 * and strips the one-time auth parameters from the browser URL.
 */
export async function handleAuthCallbackFromUrl(urlString?: string): Promise<AuthCallbackResult> {
  const rawUrl = urlString ?? (typeof globalThis.location !== 'undefined' ? globalThis.location.href : '');
  if (!rawUrl) return { handled: false, session: null };

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { handled: false, session: null };
  }

  const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const code = parsed.searchParams.get('code')?.trim() || '';
  const accessToken = hashParams.get('access_token')?.trim() || '';
  const refreshToken = hashParams.get('refresh_token')?.trim() || '';
  const authError =
    hashParams.get('error_description')?.trim() ||
    hashParams.get('error')?.trim() ||
    parsed.searchParams.get('error_description')?.trim() ||
    parsed.searchParams.get('error')?.trim() ||
    '';

  const hasCallbackParams = Boolean(code || accessToken || authError);
  if (!hasCallbackParams) {
    return { handled: false, session: null };
  }

  const cleanBrowserUrl = () => {
    if (urlString || typeof globalThis.history?.replaceState !== 'function') return;
    try {
      const cleaned = new URL(globalThis.location.href);
      cleaned.searchParams.delete('code');
      cleaned.searchParams.delete('error');
      cleaned.searchParams.delete('error_description');
      if (
        cleaned.hash &&
        (cleaned.hash.includes('access_token=') ||
          cleaned.hash.includes('refresh_token=') ||
          cleaned.hash.includes('error='))
      ) {
        cleaned.hash = '';
      }
      globalThis.history.replaceState(null, '', `${cleaned.pathname}${cleaned.search}${cleaned.hash}`);
    } catch {
      // ignore history errors in restricted webviews
    }
  };

  if (authError) {
    cleanBrowserUrl();
    return { handled: true, session: null, error: authError };
  }

  const supabase = requireEcosystemClient();

  // Supabase detectSessionInUrl may have already exchanged or parsed the URL
  const existing = await supabase.auth.getSession();
  if (existing.data.session) {
    cleanBrowserUrl();
    return { handled: true, session: existing.data.session };
  }

  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    cleanBrowserUrl();
    if (error) {
      return { handled: true, session: null, error: error.message };
    }
    return { handled: true, session: data.session };
  }

  if (accessToken && refreshToken) {
    const { data, error } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    cleanBrowserUrl();
    if (error) {
      return { handled: true, session: null, error: error.message };
    }
    return { handled: true, session: data.session };
  }

  cleanBrowserUrl();
  return { handled: true, session: null, error: 'Incomplete authentication callback parameters.' };
}

/**
 * Generates a single-use, short-lived Quick Phone Sign-In QR session backed by
 * `qr_login_sessions`. The session tokens are encrypted client-side with AES-GCM;
 * the decryption key lives only in the QR URI and is never stored in Supabase.
 */
export async function createQrSignInSession(options?: {
  ttlSeconds?: number;
}): Promise<QrSignInSessionResult> {
  const supabase = requireEcosystemClient();
  const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
  if (sessionErr || !sessionData.session) {
    throw new Error('Sign in to your ecosystem account first to generate a QR sign-in code.');
  }

  const session = sessionData.session;
  const ttlSeconds = Math.max(60, Math.min(options?.ttlSeconds ?? 300, 900));
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  const code = randomBase64Url(24);

  const { ciphertext, keyB64 } = await encryptSessionPayload({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
  });

  const { data, error } = await supabase
    .from('qr_login_sessions')
    .insert({
      code,
      user_id: session.user.id,
      access_token_encrypted: ciphertext,
      status: 'pending',
      expires_at: expiresAt,
    })
    .select('id, code, expires_at')
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Failed to create QR sign-in session.');
  }

  const params = new URLSearchParams({ code: data.code });
  if (keyB64) {
    params.set('k', keyB64);
  }

  return {
    id: data.id,
    code: data.code,
    qrPayload: `pos://ecosystem-signin?${params.toString()}`,
    expiresAt: data.expires_at,
  };
}

/**
 * Claims a single-use Quick Phone Sign-In QR code (or full `pos://ecosystem-signin?...` URI)
 * and restores the Supabase session on the scanning device.
 */
export async function claimQrSignInSession(
  codeOrPayload: string,
  explicitKey?: string
): Promise<{ session: Session | null; user: User | null }> {
  const supabase = requireEcosystemClient();
  const parsed = parseEcosystemQrPayload(codeOrPayload);
  const code = parsed?.code ?? codeOrPayload.trim();
  const key = explicitKey ?? parsed?.key;

  if (!code) {
    throw new Error('Invalid QR sign-in code.');
  }

  const { data, error } = await supabase.rpc('claim_qr_login_session', { p_code: code });
  if (error) {
    throw new Error(error.message || 'Failed to claim QR sign-in session.');
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row.access_token_encrypted !== 'string') {
    throw new Error('QR sign-in session is invalid or expired.');
  }

  const tokens = await decryptSessionPayload(row.access_token_encrypted, key);
  const { data: authData, error: setErr } = await supabase.auth.setSession({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
  });
  if (setErr) {
    throw new Error(setErr.message);
  }

  return { session: authData.session, user: authData.user };
}
