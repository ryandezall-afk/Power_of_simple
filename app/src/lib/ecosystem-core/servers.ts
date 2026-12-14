import { getAccessToken, getSession } from './auth';
import { getEcosystemClient, requireEcosystemClient } from './client';
import type {
  EcosystemConnectionDetails,
  EcosystemConnectionState,
  ServerFetchOptions,
  UpsertUserServerInput,
  UserServer,
} from './types';

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    const isLocalOrIp =
      /^(localhost|127\.0\.0\.1|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(trimmed) ||
      /\.local(:\d+)?(\/|$)/i.test(trimmed);
    return `${isLocalOrIp ? 'http' : 'https'}://${trimmed}`;
  }
  return trimmed;
}

export async function getLinkedServers(): Promise<UserServer[]> {
  const supabase = getEcosystemClient();
  if (!supabase) return [];

  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return [];

  const { data, error } = await supabase
    .from('user_servers')
    .select('id, user_id, server_name, server_url, is_primary, last_seen_at, created_at')
    .eq('user_id', userId)
    .order('is_primary', { ascending: false })
    .order('last_seen_at', { ascending: false });

  if (error) {
    throw new Error(error.message);
  }
  return (data as UserServer[]) ?? [];
}

export async function getPrimaryServer(): Promise<UserServer | null> {
  const servers = await getLinkedServers();
  if (servers.length === 0) return null;
  return servers.find((s) => s.is_primary) ?? servers[0];
}

export async function upsertUserServer(input: UpsertUserServerInput): Promise<UserServer> {
  const supabase = requireEcosystemClient();
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) {
    throw new Error('Sign in to link a Home Server to your ecosystem account.');
  }

  const normalizedUrl = normalizeServerUrl(input.server_url);
  if (!normalizedUrl || normalizedUrl.startsWith('demo://')) {
    throw new Error('A valid HTTP or HTTPS server URL is required.');
  }

  const isPrimary = input.is_primary ?? true;
  if (isPrimary) {
    await supabase
      .from('user_servers')
      .update({ is_primary: false })
      .eq('user_id', userId)
      .neq('server_url', normalizedUrl);
  }

  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from('user_servers')
    .upsert(
      {
        user_id: userId,
        server_name: input.server_name.trim() || 'My Home Server',
        server_url: normalizedUrl,
        is_primary: isPrimary,
        last_seen_at: now,
      },
      { onConflict: 'user_id,server_url' }
    )
    .select('id, user_id, server_name, server_url, is_primary, last_seen_at, created_at')
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Failed to save Home Server.');
  }
  return data as UserServer;
}

export async function removeUserServer(serverUrlOrId: string): Promise<void> {
  const supabase = getEcosystemClient();
  if (!supabase) return;
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return;

  const trimmed = serverUrlOrId.trim();
  if (!trimmed) return;

  const isUrl = /^https?:\/\//i.test(trimmed);
  const query = supabase.from('user_servers').delete().eq('user_id', userId);
  const { error } = isUrl
    ? await query.eq('server_url', normalizeServerUrl(trimmed))
    : await query.eq('id', trimmed);

  if (error) {
    throw new Error(error.message);
  }
}

/**
 * Sends an authenticated HTTP request to the user's linked Power of Simple Home Server.
 * Automatically discovers `user_servers` primary URL and attaches `Authorization: Bearer <supabase_access_token>`.
 */
export async function serverFetch(
  path: string,
  options: ServerFetchOptions = {}
): Promise<Response> {
  const { serverUrl, timeoutMs = 15_000, fallbackApiKey, headers: initHeaders, ...rest } = options;

  let baseUrl = serverUrl ? normalizeServerUrl(serverUrl) : '';
  if (!baseUrl) {
    const primary = await getPrimaryServer();
    if (!primary) {
      throw new Error('No Home Server linked to your ecosystem account.');
    }
    baseUrl = normalizeServerUrl(primary.server_url);
  }

  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const headers = new Headers(initHeaders);
  let usedSupabaseToken = false;

  if (!headers.has('Authorization')) {
    const accessToken = await getAccessToken();
    if (accessToken) {
      headers.set('Authorization', `Bearer ${accessToken}`);
      usedSupabaseToken = true;
    } else if (fallbackApiKey) {
      headers.set('Authorization', `Bearer ${fallbackApiKey}`);
    }
  }

  if (rest.body && typeof rest.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const executeOnce = async (reqHeaders: Headers): Promise<Response> => {
    const controller = new AbortController();
    const externalSignal = rest.signal;
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener('abort', () => controller.abort(externalSignal.reason), {
          once: true,
        });
      }
    }

    const timer = globalThis.setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);
    try {
      return await fetch(`${baseUrl}${cleanPath}`, {
        ...rest,
        headers: reqHeaders,
        signal: controller.signal,
      });
    } finally {
      globalThis.clearTimeout(timer);
    }
  };

  const firstResp = await executeOnce(headers);
  if (firstResp.status === 401 && usedSupabaseToken) {
    const refreshed = await getAccessToken({ forceRefresh: true }).catch(() => null);
    if (refreshed && `Bearer ${refreshed}` !== headers.get('Authorization')) {
      const retryHeaders = new Headers(headers);
      retryHeaders.set('Authorization', `Bearer ${refreshed}`);
      return executeOnce(retryHeaders);
    }
  }
  return firstResp;
}

export async function probeServerHealth(
  serverUrl: string,
  timeoutMs = 5_000
): Promise<boolean> {
  try {
    const resp = await serverFetch('/api/health', {
      serverUrl,
      timeoutMs,
      method: 'GET',
    });
    return resp.ok;
  } catch {
    return false;
  }
}

/**
 * Evaluates the current ecosystem connection state:
 * - 'standalone':       No Supabase session (local/on-device only)
 * - 'cloud_synced':     Signed into Supabase, no Home Server linked or server unreachable
 * - 'server_connected': Signed into Supabase + Home Server reachable
 */
export async function getConnectionDetails(options?: {
  probeHealth?: boolean;
  timeoutMs?: number;
}): Promise<EcosystemConnectionDetails> {
  const session = await getSession();
  if (!session) {
    return {
      state: 'standalone',
      session: null,
      primaryServer: null,
      serverReachable: false,
    };
  }

  let primaryServer: UserServer | null = null;
  try {
    primaryServer = await getPrimaryServer();
  } catch {
    primaryServer = null;
  }

  if (!primaryServer) {
    return {
      state: 'cloud_synced',
      session,
      primaryServer: null,
      serverReachable: false,
    };
  }

  const shouldProbe = options?.probeHealth ?? true;
  const reachable = shouldProbe
    ? await probeServerHealth(primaryServer.server_url, options?.timeoutMs ?? 5_000)
    : true;

  return {
    state: reachable ? 'server_connected' : 'cloud_synced',
    session,
    primaryServer,
    serverReachable: reachable,
  };
}

export async function getConnectionState(options?: {
  probeHealth?: boolean;
  timeoutMs?: number;
}): Promise<EcosystemConnectionState> {
  const details = await getConnectionDetails(options);
  return details.state;
}
