import type {
  ActionResult,
  AuthStatusResponse,
  AuthUser,
  CapabilitiesResponse,
  ContainerInfo,
  CustomService,
  DeezerTrack,
  DiagnosticCheck,
  DownloadItem,
  DownloadsCleanupPreview,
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

export class AgentClient {
  private baseUrl: string;
  private apiKey: string;

  constructor(server: Pick<ServerProfile, 'url' | 'apiKey'>) {
    this.baseUrl = server.url.replace(/\/+$/, '');
    this.apiKey = server.apiKey;
  }

  static async autoPair(url: string): Promise<{ server_name: string; api_key: string }> {
    const base = normalizeAgentUrl(url);
    const resp = await fetch(`${base}/api/pair`);
    if (!resp.ok) {
      const detail = await resp.text().catch(() => resp.statusText);
      throw new Error(`HTTP ${resp.status}: ${detail}`);
    }
    return (await resp.json()) as { server_name: string; api_key: string };
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${this.apiKey}`);
    if (init?.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const resp = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      credentials: 'include',
      headers,
    });

    if (!resp.ok) {
      const detail = await resp.text().catch(() => resp.statusText);
      throw new Error(`HTTP ${resp.status}: ${detail}`);
    }

    return (await resp.json()) as T;
  }

  health(): Promise<{ ok: boolean; server_name: string; version: string }> {
    return this.request('/api/health');
  }

  authStatus(): Promise<AuthStatusResponse> {
    return this.request('/api/auth/status');
  }

  authSetup(username: string, password: string): Promise<{ ok: boolean; user: AuthUser; token: string }> {
    return this.request('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  }

  authLogin(username: string, password: string): Promise<{ ok: boolean; user: AuthUser; token: string }> {
    return this.request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  }

  authLogout(): Promise<{ ok: boolean }> {
    return this.request('/api/auth/logout', { method: 'POST' });
  }

  createQrToken(): Promise<{ token: string; expires_in: number }> {
    return this.request('/api/auth/qr-token', { method: 'POST', body: JSON.stringify({}) });
  }

  authQrLogin(token: string): Promise<{ ok: boolean; user: AuthUser; token: string }> {
    return this.request('/api/auth/qr-login', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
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
    const res = await this.request<{ folders: FolderBreakdown[] }>('/api/storage/breakdown');
    return res.folders;
  }

  files(path?: string): Promise<FileListResponse> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : '';
    return this.request(`/api/storage/files${qs}`);
  }

  filePreview(path: string): Promise<FilePreviewResponse> {
    return this.request(`/api/storage/file?path=${encodeURIComponent(path)}`);
  }

  fileRawUrl(path: string): string {
    return `${this.baseUrl}/api/storage/raw?path=${encodeURIComponent(path)}&token=${encodeURIComponent(this.apiKey)}`;
  }

  downloadsCleanupPreview(path?: string): Promise<DownloadsCleanupPreview> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : '';
    return this.request(`/api/storage/downloads-cleanup-preview${qs}`);
  }

  storageDuplicatesPreview(path?: string): Promise<DuplicatesPreviewResponse> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : '';
    return this.request(`/api/storage/duplicates-preview${qs}`);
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

  dispatchAction(
    module: string,
    action: string,
    payload: Record<string, unknown> = {}
  ): Promise<ActionResult> {
    return this.request(`/api/modules/${encodeURIComponent(module)}/actions/${encodeURIComponent(action)}`, {
      method: 'POST',
      body: JSON.stringify({ payload }),
    });
  }

  eventsWebSocketUrl(): string {
    const wsBase = this.baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    return `${wsBase}/api/events?token=${encodeURIComponent(this.apiKey)}`;
  }
}
