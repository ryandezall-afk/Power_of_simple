import { recordDiagnosticError } from './diagnostics';
import {
  getAccessToken,
  getCachedEcosystemAccessToken,
  isEcosystemConfigured,
  setCachedEcosystemAccessToken,
} from './ecosystem';
import { getCachedSessionToken, setCachedSessionToken } from './secureStorage';
import type {
  ActionResult,
  AllowedUsersResponse,
  AuthStatusResponse,
  AuthUser,
  CapabilitiesResponse,
  ContainerInfo,
  CustomService,
  DeezerTrack,
  DiagnosticCheck,
  DownloadItem,
  DownloadsCleanupPreview,
  DownloadsQueueScanResponse,
  DuplicatesPreviewResponse,
  DriveInfo,
  FileListResponse,
  FilePreviewResponse,
  FolderBreakdown,
  MetricsBreakdownResponse,
  MetricsWindow,
  OverviewResponse,
  SecurityOverviewResponse,
  ServerProfile,
  ServiceConnectionsResponse,
  TechnitiumApiEnvelope,
  TechnitiumConfig,
  TechnitiumPreflight,
  TechnitiumStatusResponse,
  ToolDashboardData,
  ToolSettingsResponse,
  ToolSystemResponse,
} from '../types';

export function normalizeAgentUrl(raw: string): string {
  let trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (!parsed.port && parsed.protocol === 'http:') {
      parsed.port = '8420';
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return trimmed;
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;
const STORAGE_LIST_TIMEOUT_MS = 45_000;
const LONG_OPERATION_TIMEOUT_MS = 120_000;
const TRANSIENT_RETRY_DELAY_MS = 250;

export class AgentUnreachableError extends Error {
  readonly isTimeout: boolean;

  constructor(message: string, isTimeout = false) {
    super(message);
    this.name = 'AgentUnreachableError';
    this.isTimeout = isTimeout;
  }
}

export function isUnreachableError(err: unknown): boolean {
  if (err instanceof AgentUnreachableError) return true;
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === 'AbortError' ||
    err.name === 'TypeError' ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('timed out') ||
    msg.includes('http 408') ||
    msg.includes('http 502') ||
    msg.includes('http 503') ||
    msg.includes('http 504') ||
    msg.includes('http 522') ||
    msg.includes('http 524')
  );
}

type ReachabilityListener = (baseUrl: string, reachable: boolean, error?: Error) => void;
const reachabilityListeners = new Set<ReachabilityListener>();

function notifyReachability(baseUrl: string, reachable: boolean, error?: Error): void {
  for (const listener of reachabilityListeners) {
    try {
      listener(baseUrl, reachable, error);
    } catch {
      // ignore listener errors
    }
  }
}

async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Request timed out');
  }
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Request timed out'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function describeNetworkError(input: RequestInfo | URL, err: unknown): string {
  const rawMessage = err instanceof Error && err.message ? err.message : 'Server unreachable';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'Device appears offline — check your network connection and try again.';
  }
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  let targetOrigin = urlStr;
  let targetProtocol = '';
  let targetHost = '';
  try {
    const parsed = new URL(urlStr);
    targetOrigin = parsed.origin;
    targetProtocol = parsed.protocol;
    targetHost = parsed.hostname;
  } catch {
    // keep raw urlStr
  }
  if (
    typeof window !== 'undefined' &&
    window.location?.protocol === 'https:' &&
    targetProtocol === 'http:' &&
    targetHost !== 'localhost' &&
    targetHost !== '127.0.0.1'
  ) {
    return `Blocked by browser Mixed Content policy: cannot connect to HTTP server (${targetOrigin}) from an HTTPS page. Use your server's HTTPS URL instead.`;
  }
  const lower = rawMessage.toLowerCase();
  if (lower === 'failed to fetch' || lower === 'load failed' || lower.includes('networkerror')) {
    return `Unable to reach server at ${targetOrigin} (${rawMessage}). Verify pos-agent is running, reachable on your network/Tailscale, and up to date.`;
  }
  return rawMessage;
}

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init?: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  readBody?: (resp: Response, signal: AbortSignal) => Promise<void>
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init?.signal;
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(externalSignal.reason), { once: true });
    }
  }
  const timer = globalThis.setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);
  try {
    if (controller.signal.aborted) {
      throw controller.signal.reason instanceof Error
        ? controller.signal.reason
        : new DOMException('The operation was aborted.', 'AbortError');
    }
    const resp = await fetch(input, { ...init, signal: controller.signal });
    if (readBody) {
      await readBody(resp, controller.signal);
    }
    return resp;
  } catch (err) {
    if (externalSignal?.aborted) {
      throw err;
    }
    const timedOut =
      (err instanceof Error && err.name === 'AbortError') ||
      (err instanceof Error && err.message.toLowerCase().includes('timed out'));
    if (timedOut) {
      throw new AgentUnreachableError('Connection timed out while reaching server.', true);
    }
    if (err instanceof TypeError || (err instanceof Error && isUnreachableError(err))) {
      throw new AgentUnreachableError(describeNetworkError(input, err), false);
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function readSessionToken(baseUrl: string): string | null {
  return getCachedSessionToken(baseUrl);
}

function writeSessionToken(baseUrl: string, token: string | null): void {
  setCachedSessionToken(baseUrl, token);
}

export class AgentClient {
  private baseUrl: string;
  private apiKey: string;

  constructor(server: Pick<ServerProfile, 'url' | 'apiKey'>) {
    const trimmed = server.url.trim();
    this.baseUrl = trimmed.startsWith('demo://') ? trimmed : normalizeAgentUrl(trimmed) || trimmed.replace(/\/+$/, '');
    this.apiKey = server.apiKey.trim();
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  static subscribeReachability(listener: ReachabilityListener): () => void {
    reachabilityListeners.add(listener);
    return () => {
      reachabilityListeners.delete(listener);
    };
  }

  static async autoPair(url: string): Promise<{ server_name: string; api_key: string }> {
    const base = normalizeAgentUrl(url);
    let bodyText = '';
    const resp = await fetchWithTimeout(`${base}/api/pair`, undefined, DEFAULT_TIMEOUT_MS, async (r, sig) => {
      bodyText = await raceWithAbort(r.text(), sig).catch(() => r.statusText);
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${bodyText || resp.statusText}`);
    }
    return JSON.parse(bodyText) as { server_name: string; api_key: string };
  }

  private async request<T>(
    path: string,
    init?: RequestInit & { timeoutMs?: number; notifyOnTimeout?: boolean },
    allowAuthRetry = true,
    allowNetworkRetry = true
  ): Promise<T> {
    const headers = new Headers(init?.headers);
    let ecosystemToken = getCachedEcosystemAccessToken();
    let usedSupabaseToken = false;
    if (!headers.has('Authorization') && isEcosystemConfigured()) {
      const freshToken = await getAccessToken().catch(() => null);
      if (freshToken) {
        ecosystemToken = freshToken;
        setCachedEcosystemAccessToken(freshToken);
      }
    }
    if (!headers.has('Authorization')) {
      if (ecosystemToken) {
        headers.set('Authorization', `Bearer ${ecosystemToken}`);
        usedSupabaseToken = true;
      } else if (this.apiKey) {
        headers.set('Authorization', `Bearer ${this.apiKey}`);
      }
    }
    const sessionToken = readSessionToken(this.baseUrl);
    if (sessionToken && !headers.has('X-Session-Token')) {
      headers.set('X-Session-Token', sessionToken);
    }
    if (init?.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const { timeoutMs, notifyOnTimeout = true, ...fetchInit } = init ?? {};
    let resp: Response;
    let rawBody = '';
    try {
      resp = await fetchWithTimeout(
        `${this.baseUrl}${path}`,
        {
          ...fetchInit,
          credentials: 'same-origin',
          headers,
        },
        timeoutMs ?? DEFAULT_TIMEOUT_MS,
        async (r, sig) => {
          rawBody = await raceWithAbort(r.text(), sig);
        }
      );
    } catch (err) {
      const method = (fetchInit.method ?? 'GET').toUpperCase();
      const isIdempotent = method === 'GET' || method === 'HEAD';
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      const isTransientNetworkError = err instanceof AgentUnreachableError && !err.isTimeout;
      if (allowNetworkRetry && isIdempotent && isOnline && isTransientNetworkError && !fetchInit.signal?.aborted) {
        await new Promise((resolve) => globalThis.setTimeout(resolve, TRANSIENT_RETRY_DELAY_MS));
        return this.request<T>(path, init, allowAuthRetry, false);
      }
      const isTimeoutErr = err instanceof AgentUnreachableError && err.isTimeout;
      if (!fetchInit.signal?.aborted && isUnreachableError(err) && (notifyOnTimeout || !isTimeoutErr)) {
        notifyReachability(this.baseUrl, false, err instanceof Error ? err : undefined);
      }
      recordDiagnosticError('api', err, [this.baseUrl, this.apiKey]);
      throw err;
    }

    if (
      resp.status === 408 ||
      resp.status === 502 ||
      resp.status === 503 ||
      resp.status === 504 ||
      resp.status === 522 ||
      resp.status === 524
    ) {
      const isTimeout = resp.status === 408 || resp.status === 504 || resp.status === 524;
      const err = new AgentUnreachableError(`HTTP ${resp.status}: ${resp.statusText}`, isTimeout);
      notifyReachability(this.baseUrl, false, err);
      recordDiagnosticError('api', err, [this.baseUrl, this.apiKey]);
      throw err;
    }

    notifyReachability(this.baseUrl, true);

    if (resp.status === 401 && allowAuthRetry && usedSupabaseToken && isEcosystemConfigured()) {
      const refreshed = await getAccessToken({ forceRefresh: true }).catch(() => null);
      if (refreshed && refreshed !== ecosystemToken) {
        setCachedEcosystemAccessToken(refreshed);
        const retryHeaders = new Headers(init?.headers);
        retryHeaders.set('Authorization', `Bearer ${refreshed}`);
        return this.request<T>(path, { ...init, headers: retryHeaders }, false);
      }
    }

    if (!resp.ok) {
      const rawDetail = rawBody || resp.statusText;
      let detail = rawDetail;
      try {
        const parsed = JSON.parse(rawDetail) as { detail?: string };
        if (typeof parsed?.detail === 'string' && parsed.detail) {
          detail = parsed.detail;
        }
      } catch {
        // use raw text
      }
      const err = new Error(`HTTP ${resp.status}: ${detail}`);
      recordDiagnosticError('api', err, [this.baseUrl, this.apiKey]);
      throw err;
    }

    return (rawBody ? JSON.parse(rawBody) : {}) as T;
  }

  health(): Promise<{
    ok: boolean;
    server_name: string;
    version: string;
    min_app_version?: string;
    auto_pair?: boolean;
  }> {
    return this.request('/api/health');
  }

  authStatus(): Promise<AuthStatusResponse> {
    return this.request('/api/auth/status');
  }

  claimStatus(): Promise<{ claimed: boolean; supabase_auth_enabled?: boolean; server_name?: string }> {
    return this.request('/api/auth/claim-status');
  }

  claimServer(): Promise<{ ok: boolean; claimed: boolean; owner_user_id: string; server_name: string }> {
    return this.request('/api/auth/claim', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  listAllowedUsers(): Promise<AllowedUsersResponse> {
    return this.request('/api/auth/allowed-users');
  }

  addAllowedUser(userId: string): Promise<{ ok: boolean } & AllowedUsersResponse> {
    return this.request('/api/auth/allowed-users', {
      method: 'POST',
      body: JSON.stringify({ user_id: userId.trim() }),
    });
  }

  removeAllowedUser(userId: string): Promise<{ ok: boolean } & AllowedUsersResponse> {
    return this.request(`/api/auth/allowed-users/${encodeURIComponent(userId.trim())}`, {
      method: 'DELETE',
    });
  }

  async authSetup(username: string, password: string): Promise<{ ok: boolean; user: AuthUser; token: string }> {
    const res = await this.request<{ ok: boolean; user: AuthUser; token: string }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    if (res.token) writeSessionToken(this.baseUrl, res.token);
    return res;
  }

  async authLogin(username: string, password: string): Promise<{ ok: boolean; user: AuthUser; token: string }> {
    const res = await this.request<{ ok: boolean; user: AuthUser; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    if (res.token) writeSessionToken(this.baseUrl, res.token);
    return res;
  }

  async authLogout(): Promise<{ ok: boolean }> {
    try {
      return await this.request('/api/auth/logout', { method: 'POST' });
    } finally {
      writeSessionToken(this.baseUrl, null);
    }
  }

  createQrToken(): Promise<{ token: string; expires_in: number }> {
    return this.request('/api/auth/qr-token', { method: 'POST', body: JSON.stringify({}) });
  }

  async authQrLogin(token: string): Promise<{ ok: boolean; user: AuthUser; token: string }> {
    const res = await this.request<{ ok: boolean; user: AuthUser; token: string }>('/api/auth/qr-login', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
    if (res.token) writeSessionToken(this.baseUrl, res.token);
    return res;
  }

  async listUsers(): Promise<AuthUser[]> {
    const res = await this.request<{ users: AuthUser[] }>('/api/auth/users');
    return res.users;
  }

  createUser(username: string, password: string, role: 'admin' | 'user'): Promise<{ ok: boolean; user: AuthUser }> {
    return this.request('/api/auth/users', {
      method: 'POST',
      body: JSON.stringify({ username, password, role }),
    });
  }

  deleteUser(userId: string): Promise<{ ok: boolean }> {
    return this.request(`/api/auth/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  }

  changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean; user: AuthUser }> {
    return this.request('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
  }

  adminResetPassword(userId: string, newPassword: string): Promise<{ ok: boolean; user: AuthUser }> {
    return this.request(`/api/auth/users/${encodeURIComponent(userId)}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ new_password: newPassword }),
    });
  }

  capabilities(): Promise<CapabilitiesResponse> {
    return this.request('/api/capabilities');
  }

  overview(): Promise<OverviewResponse> {
    return this.request('/api/overview');
  }

  metricsBreakdown(window: MetricsWindow = 'live'): Promise<MetricsBreakdownResponse> {
    return this.request(`/api/metrics/breakdown?window=${encodeURIComponent(window)}`);
  }

  async containers(includeStats = true): Promise<ContainerInfo[]> {
    const res = await this.request<{ containers: ContainerInfo[] }>(
      `/api/docker/containers?stats=${includeStats ? 'true' : 'false'}`
    );
    return res.containers;
  }

  async containerLogs(id: string, tail = 150): Promise<string> {
    const res = await this.request<{ id: string; logs: string }>(
      `/api/docker/containers/${encodeURIComponent(id)}/logs?tail=${tail}`
    );
    return res.logs;
  }

  async drives(): Promise<DriveInfo[]> {
    const res = await this.request<{ drives: DriveInfo[] }>('/api/storage/drives');
    return res.drives;
  }

  async folderBreakdown(): Promise<FolderBreakdown[]> {
    const res = await this.request<{ folders: FolderBreakdown[] }>('/api/storage/breakdown', {
      timeoutMs: LONG_OPERATION_TIMEOUT_MS,
      notifyOnTimeout: false,
    });
    return res.folders;
  }

  files(path?: string, signal?: AbortSignal): Promise<FileListResponse> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : '';
    return this.request(`/api/storage/files${qs}`, {
      timeoutMs: STORAGE_LIST_TIMEOUT_MS,
      notifyOnTimeout: false,
      signal,
    });
  }

  filePreview(path: string): Promise<FilePreviewResponse> {
    return this.request(`/api/storage/file?path=${encodeURIComponent(path)}`);
  }

  fileRawUrl(path: string): string {
    const token = getCachedEcosystemAccessToken() || this.apiKey;
    return `${this.baseUrl}/api/storage/raw?path=${encodeURIComponent(path)}&token=${encodeURIComponent(token)}`;
  }

  downloadsCleanupPreview(path?: string): Promise<DownloadsCleanupPreview> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : '';
    return this.request(`/api/storage/downloads-cleanup-preview${qs}`, {
      timeoutMs: LONG_OPERATION_TIMEOUT_MS,
      notifyOnTimeout: false,
    });
  }

  downloadsQueueScan(path?: string): Promise<DownloadsQueueScanResponse> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : '';
    return this.request(`/api/downloads/scan${qs}`, {
      timeoutMs: LONG_OPERATION_TIMEOUT_MS,
      notifyOnTimeout: false,
    });
  }

  storageDuplicatesPreview(path?: string): Promise<DuplicatesPreviewResponse> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : '';
    return this.request(`/api/storage/duplicates-preview${qs}`, {
      timeoutMs: LONG_OPERATION_TIMEOUT_MS,
      notifyOnTimeout: false,
    });
  }

  getPathSettings(): Promise<{ media_dirs: string[]; downloads_dir: string | null; storage_roots: string[] }> {
    return this.request('/api/settings/paths');
  }

  savePathSettings(body: {
    media_dirs: string[];
    downloads_dir: string | null;
  }): Promise<{ ok: boolean; media_dirs: string[]; downloads_dir: string | null; storage_roots: string[] }> {
    return this.request('/api/settings/paths', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  async downloads(): Promise<DownloadItem[]> {
    const res = await this.request<{ downloads: DownloadItem[] }>('/api/downloads');
    return res.downloads;
  }

  async diagnostics(): Promise<DiagnosticCheck[]> {
    const res = await this.request<{ checks: DiagnosticCheck[] }>('/api/diagnostics');
    return res.checks;
  }

  securityOverview(): Promise<SecurityOverviewResponse> {
    return this.request('/api/security/overview');
  }

  async customServices(): Promise<CustomService[]> {
    const res = await this.request<{ services: CustomService[] }>('/api/custom-services');
    return res.services;
  }

  async deezerSearch(query: string): Promise<DeezerTrack[]> {
    const res = await this.request<{ results: DeezerTrack[] }>(
      `/api/custom-services/deezer/search?q=${encodeURIComponent(query)}`
    );
    return res.results;
  }

  toolDashboard(serviceId: string): Promise<ToolDashboardData> {
    return this.request(`/api/tools/${encodeURIComponent(serviceId)}/dashboard`);
  }

  toolSettings(serviceId: string): Promise<ToolSettingsResponse> {
    return this.request(`/api/tools/${encodeURIComponent(serviceId)}/settings`);
  }

  saveToolSettings(
    serviceId: string,
    sectionId: string,
    values: Record<string, unknown>
  ): Promise<{ ok: boolean; message: string }> {
    return this.request(
      `/api/tools/${encodeURIComponent(serviceId)}/settings/${encodeURIComponent(sectionId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(values),
      }
    );
  }

  createToolSettingItem(
    serviceId: string,
    sectionId: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; message: string }> {
    return this.request(
      `/api/tools/${encodeURIComponent(serviceId)}/settings/${encodeURIComponent(sectionId)}/items`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  }

  updateToolSettingItem(
    serviceId: string,
    sectionId: string,
    itemId: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; message: string }> {
    return this.request(
      `/api/tools/${encodeURIComponent(serviceId)}/settings/${encodeURIComponent(sectionId)}/items/${encodeURIComponent(itemId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  }

  deleteToolSettingItem(
    serviceId: string,
    sectionId: string,
    itemId: string
  ): Promise<{ ok: boolean; message: string }> {
    return this.request(
      `/api/tools/${encodeURIComponent(serviceId)}/settings/${encodeURIComponent(sectionId)}/items/${encodeURIComponent(itemId)}`,
      {
        method: 'DELETE',
      }
    );
  }

  testToolSettingItem(
    serviceId: string,
    sectionId: string,
    itemId: string,
    payload?: Record<string, unknown>
  ): Promise<{ ok: boolean; message: string }> {
    return this.request(
      `/api/tools/${encodeURIComponent(serviceId)}/settings/${encodeURIComponent(sectionId)}/items/${encodeURIComponent(itemId)}/test`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
  }

  toolSystem(serviceId: string): Promise<ToolSystemResponse> {
    return this.request(`/api/tools/${encodeURIComponent(serviceId)}/system`);
  }

  runToolSystemAction(
    serviceId: string,
    action: string,
    payload?: Record<string, unknown>
  ): Promise<{ ok: boolean; message: string }> {
    return this.request(`/api/tools/${encodeURIComponent(serviceId)}/system/action`, {
      method: 'POST',
      body: JSON.stringify({ action, payload: payload ?? {} }),
    });
  }

  serviceConnections(serviceId: string): Promise<ServiceConnectionsResponse> {
    return this.request(`/api/services/${encodeURIComponent(serviceId)}/connections`);
  }

  regenerateServiceApiKey(
    serviceId: string
  ): Promise<{ ok: boolean; api_key?: string; message: string }> {
    return this.request(`/api/services/${encodeURIComponent(serviceId)}/api-key/regenerate`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  updateServiceConnection(
    serviceId: string,
    payload: {
      conn_id: string;
      host: string;
      port: number;
      use_ssl: boolean;
      api_key?: string;
    }
  ): Promise<{ ok: boolean; message: string }> {
    return this.request(`/api/services/${encodeURIComponent(serviceId)}/connections/update`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  autowireServiceConnections(
    serviceId: string,
    targetIds: string[]
  ): Promise<{ ok: boolean; message: string }> {
    return this.request(`/api/services/${encodeURIComponent(serviceId)}/connections/autowire`, {
      method: 'POST',
      body: JSON.stringify({ target_ids: targetIds }),
    });
  }

  deleteServiceConnection(
    serviceId: string,
    connId: string
  ): Promise<{ ok: boolean; message: string }> {
    return this.request(`/api/services/${encodeURIComponent(serviceId)}/connections/delete`, {
      method: 'POST',
      body: JSON.stringify({ conn_id: connId }),
    });
  }

  dispatchAction(
    module: string,
    action: string,
    payload: Record<string, unknown> = {}
  ): Promise<ActionResult> {
    return this.request(`/api/modules/${encodeURIComponent(module)}/actions/${encodeURIComponent(action)}`, {
      method: 'POST',
      body: JSON.stringify({ payload }),
      timeoutMs: module === 'docker' ? LONG_OPERATION_TIMEOUT_MS : undefined,
    });
  }

  eventsWebSocketUrl(): string {
    const wsBase = this.baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    return `${wsBase}/api/events`;
  }

  eventsWebSocketAuthToken(): string {
    return getCachedEcosystemAccessToken() || this.apiKey;
  }

  // ============================================================================
  // Technitium DNS Server API
  // ============================================================================

  private technitiumQuery(params?: Record<string, string | number | boolean | undefined | null>): string {
    if (!params) return '';
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        sp.set(k, String(v));
      }
    }
    const qs = sp.toString();
    return qs ? `?${qs}` : '';
  }

  technitiumStatus(node?: string): Promise<TechnitiumStatusResponse> {
    return this.request(`/api/technitium/status${this.technitiumQuery({ node })}`);
  }

  technitiumPreflight(): Promise<TechnitiumPreflight> {
    return this.request('/api/technitium/preflight');
  }

  technitiumGetConfig(): Promise<{ ok: boolean } & TechnitiumConfig> {
    return this.request('/api/technitium/config');
  }

  technitiumUpdateConfig(payload: {
    url?: string;
    api_token?: string;
    clear_token?: boolean;
    default_node?: string;
  }): Promise<{ ok: boolean } & TechnitiumConfig> {
    return this.request('/api/technitium/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  technitiumLifecycle(
    action: 'start' | 'stop' | 'restart' | 'deploy',
    payload?: Record<string, unknown>
  ): Promise<TechnitiumApiEnvelope<Record<string, unknown>> & { message?: string }> {
    return this.request(`/api/technitium/lifecycle/${encodeURIComponent(action)}`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
      timeoutMs: LONG_OPERATION_TIMEOUT_MS,
    });
  }

  technitiumStats(params?: {
    type?: string;
    utc?: boolean;
    start?: string;
    end?: string;
    node?: string;
  }): Promise<TechnitiumApiEnvelope<Record<string, unknown>>> {
    return this.request(`/api/technitium/dashboard/stats${this.technitiumQuery(params)}`);
  }

  technitiumTopStats(params?: {
    type?: string;
    statsType?: string;
    limit?: number;
    node?: string;
  }): Promise<TechnitiumApiEnvelope<Record<string, unknown>>> {
    return this.request(`/api/technitium/dashboard/top${this.technitiumQuery(params)}`);
  }

  technitiumMetrics(type = 'LastHour', node?: string): Promise<TechnitiumApiEnvelope<Record<string, unknown>>> {
    return this.request(`/api/technitium/dashboard/metrics${this.technitiumQuery({ type, node })}`);
  }

  technitiumToggleBlocking(enable: boolean, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/blocking/toggle${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ enable }),
    });
  }

  technitiumPauseBlocking(minutes: number, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/blocking/pause${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ minutes }),
    });
  }

  technitiumForceUpdateBlockLists(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/blocking/force-update${this.technitiumQuery({ node })}`, {
      method: 'POST',
      timeoutMs: 35_000,
    });
  }

  technitiumUpdateBlockingLists(
    payload: Record<string, unknown>,
    node?: string
  ): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/blocking/lists${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  technitiumListAllowed(domain = '', node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/allowed${this.technitiumQuery({ domain, node })}`);
  }

  technitiumAddAllowed(domain: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/allowed/add${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ domain }),
    });
  }

  technitiumDeleteAllowed(domain: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/allowed/delete${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ domain }),
    });
  }

  technitiumFlushAllowed(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/allowed/flush${this.technitiumQuery({ node })}`, {
      method: 'POST',
    });
  }

  technitiumListBlocked(domain = '', node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/blocked${this.technitiumQuery({ domain, node })}`);
  }

  technitiumAddBlocked(domain: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/blocked/add${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ domain }),
    });
  }

  technitiumDeleteBlocked(domain: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/blocked/delete${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ domain }),
    });
  }

  technitiumFlushBlocked(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/blocked/flush${this.technitiumQuery({ node })}`, {
      method: 'POST',
    });
  }

  technitiumListZones(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/zones${this.technitiumQuery({ node })}`);
  }

  technitiumCreateZone(payload: Record<string, unknown>, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/zones${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  technitiumDeleteZone(zone: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/zones/${encodeURIComponent(zone)}${this.technitiumQuery({ node })}`, {
      method: 'DELETE',
    });
  }

  technitiumSetZoneEnabled(zone: string, enable: boolean, node?: string): Promise<TechnitiumApiEnvelope> {
    const seg = enable ? 'enable' : 'disable';
    return this.request(`/api/technitium/zones/${encodeURIComponent(zone)}/${seg}${this.technitiumQuery({ node })}`, {
      method: 'POST',
    });
  }

  technitiumGetZoneRecords(zone: string, domain?: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(
      `/api/technitium/zones/${encodeURIComponent(zone)}/records${this.technitiumQuery({ domain, listZone: true, node })}`
    );
  }

  technitiumAddZoneRecord(
    zone: string,
    payload: Record<string, unknown>,
    node?: string
  ): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/zones/${encodeURIComponent(zone)}/records${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  technitiumUpdateZoneRecord(
    zone: string,
    payload: Record<string, unknown>,
    node?: string
  ): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/zones/${encodeURIComponent(zone)}/records${this.technitiumQuery({ node })}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  technitiumDeleteZoneRecord(
    zone: string,
    payload: Record<string, unknown>,
    node?: string
  ): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/zones/${encodeURIComponent(zone)}/records${this.technitiumQuery({ node })}`, {
      method: 'DELETE',
      body: JSON.stringify(payload),
    });
  }

  technitiumZoneDnssecProperties(zone: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(
      `/api/technitium/zones/${encodeURIComponent(zone)}/dnssec/properties${this.technitiumQuery({ node })}`
    );
  }

  technitiumZoneDnssecSign(
    zone: string,
    payload: Record<string, unknown> = {},
    node?: string
  ): Promise<TechnitiumApiEnvelope> {
    return this.request(
      `/api/technitium/zones/${encodeURIComponent(zone)}/dnssec/sign${this.technitiumQuery({ node })}`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
  }

  technitiumZoneDnssecUnsign(zone: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(
      `/api/technitium/zones/${encodeURIComponent(zone)}/dnssec/unsign${this.technitiumQuery({ node })}`,
      { method: 'POST' }
    );
  }

  technitiumImportZone(zone: string, content: string, overwrite = false, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/zones/${encodeURIComponent(zone)}/import${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ content, overwrite }),
    });
  }

  technitiumListCache(domain = '', node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/cache${this.technitiumQuery({ domain, node })}`);
  }

  technitiumDeleteCacheEntry(domain: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/cache/delete${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ domain }),
    });
  }

  technitiumFlushCache(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/cache/flush${this.technitiumQuery({ node })}`, {
      method: 'POST',
    });
  }

  technitiumListLogFiles(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/logs/files${this.technitiumQuery({ node })}`);
  }

  technitiumQueryLogs(
    params?: Record<string, string | number | boolean | undefined | null>
  ): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/logs/query${this.technitiumQuery(params)}`);
  }

  technitiumGetSettings(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/settings${this.technitiumQuery({ node })}`);
  }

  technitiumSaveSettings(payload: Record<string, unknown>, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/settings${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async technitiumDownloadBlob(path: string): Promise<{ ok: boolean; blob?: Blob; filename?: string; error?: string }> {
    const headers = new Headers();
    const ecosystemToken = getCachedEcosystemAccessToken();
    if (ecosystemToken) {
      headers.set('Authorization', `Bearer ${ecosystemToken}`);
    } else if (this.apiKey) {
      headers.set('Authorization', `Bearer ${this.apiKey}`);
    }
    const sessionToken = readSessionToken(this.baseUrl);
    if (sessionToken) {
      headers.set('X-Session-Token', sessionToken);
    }
    const resp = await fetchWithTimeout(`${this.baseUrl}${path}`, { credentials: 'same-origin', headers }, 60_000);
    const ctype = (resp.headers.get('content-type') || '').toLowerCase();
    if (ctype.includes('application/json')) {
      const json = (await resp.json()) as { ok?: boolean; error?: string };
      if (json.ok === false) {
        return { ok: false, error: json.error || 'Download failed.' };
      }
    }
    if (!resp.ok) {
      return { ok: false, error: `HTTP ${resp.status}: ${resp.statusText}` };
    }
    const cd = resp.headers.get('content-disposition') || '';
    const match = cd.match(/filename="?([^";]+)"?/i);
    return { ok: true, blob: await resp.blob(), filename: match?.[1] };
  }

  async technitiumRestoreBackup(file: File, node?: string): Promise<TechnitiumApiEnvelope> {
    const form = new FormData();
    form.append('file', file);
    const headers = new Headers();
    const ecosystemToken = getCachedEcosystemAccessToken();
    if (ecosystemToken) {
      headers.set('Authorization', `Bearer ${ecosystemToken}`);
    } else if (this.apiKey) {
      headers.set('Authorization', `Bearer ${this.apiKey}`);
    }
    const sessionToken = readSessionToken(this.baseUrl);
    if (sessionToken) {
      headers.set('X-Session-Token', sessionToken);
    }
    const resp = await fetchWithTimeout(
      `${this.baseUrl}/api/technitium/settings/restore${this.technitiumQuery({ node })}`,
      { method: 'POST', credentials: 'same-origin', headers, body: form },
      60_000
    );
    return (await resp.json()) as TechnitiumApiEnvelope;
  }

  technitiumListApps(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/apps${this.technitiumQuery({ node })}`);
  }

  technitiumListStoreApps(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/apps/store${this.technitiumQuery({ node })}`);
  }

  technitiumInstallApp(name: string, url: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/apps/install${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ name, url }),
      timeoutMs: 60_000,
    });
  }

  technitiumUpdateApp(name: string, url: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/apps/update${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ name, url }),
      timeoutMs: 60_000,
    });
  }

  technitiumUninstallApp(name: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/apps/uninstall${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  technitiumGetAppConfig(name: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/apps/config${this.technitiumQuery({ name, node })}`);
  }

  technitiumSaveAppConfig(name: string, config: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/apps/config${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ name, config }),
    });
  }

  technitiumListLoggers(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/apps/loggers${this.technitiumQuery({ node })}`);
  }

  technitiumListDhcpScopes(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/dhcp/scopes${this.technitiumQuery({ node })}`);
  }

  technitiumSaveDhcpScope(payload: Record<string, unknown>, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/dhcp/scopes${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  technitiumSetDhcpScopeEnabled(name: string, enable: boolean, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(
      `/api/technitium/dhcp/scopes/${encodeURIComponent(name)}/${enable ? 'enable' : 'disable'}${this.technitiumQuery({ node })}`,
      { method: 'POST' }
    );
  }

  technitiumDeleteDhcpScope(name: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/dhcp/scopes/${encodeURIComponent(name)}${this.technitiumQuery({ node })}`, {
      method: 'DELETE',
    });
  }

  technitiumListDhcpLeases(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/dhcp/leases${this.technitiumQuery({ node })}`);
  }

  technitiumLeaseAction(
    action: 'remove' | 'convert-to-reserved' | 'convert-to-dynamic',
    payload: { scope: string; hardwareAddress?: string; clientIdentifier?: string },
    node?: string
  ): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/dhcp/leases/${action}${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  technitiumResolveDns(payload: {
    server?: string;
    domain: string;
    type?: string;
    protocol?: string;
    dnssec?: boolean;
    eDnsClientSubnet?: string;
    node?: string;
  }): Promise<TechnitiumApiEnvelope> {
    const { node, ...rest } = payload;
    return this.request(`/api/technitium/dns-client/resolve${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify(rest),
    });
  }

  technitiumAdminUsers(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/admin/users${this.technitiumQuery({ node })}`);
  }

  technitiumAdminCreateUser(payload: Record<string, unknown>, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/admin/users${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  technitiumAdminDeleteUser(username: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/admin/users/${encodeURIComponent(username)}${this.technitiumQuery({ node })}`, {
      method: 'DELETE',
    });
  }

  technitiumAdminSessions(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/admin/sessions${this.technitiumQuery({ node })}`);
  }

  technitiumAdminDeleteSession(partialToken: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/admin/sessions/delete${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ partialToken }),
    });
  }

  technitiumAdminCreateToken(user: string, tokenName: string, node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/admin/tokens/create${this.technitiumQuery({ node })}`, {
      method: 'POST',
      body: JSON.stringify({ user, tokenName }),
    });
  }

  technitiumCheckUpdate(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/user/check-update${this.technitiumQuery({ node })}`);
  }

  technitiumClusterState(node?: string): Promise<TechnitiumApiEnvelope> {
    return this.request(`/api/technitium/admin/cluster${this.technitiumQuery({ node })}`);
  }
}
