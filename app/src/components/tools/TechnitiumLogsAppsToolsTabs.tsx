import { useEffect, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  Copy,
  Database,
  Download,
  KeyRound,
  Network,
  Package,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Server,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import type {
  TechnitiumDhcpLease,
  TechnitiumDhcpScope,
  TechnitiumDnsApp,
  TechnitiumQueryLogEntry,
  TechnitiumStoreApp,
  TechnitiumTailscaleInfo,
} from '../../types';

interface SharedTabProps {
  client: AgentClient;
  node?: string;
  onNotify: (ok: boolean, message: string) => void;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ============================================================================
// Tab 4: Logs & Cache
// ============================================================================
export function TechnitiumLogsCacheTab({ client, node, onNotify }: SharedTabProps) {
  // Query logs state
  const [entries, setEntries] = useState<TechnitiumQueryLogEntry[]>([]);
  const [logError, setLogError] = useState<string | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [qnameFilter, setQnameFilter] = useState('');
  const [clientFilter, setClientFilter] = useState('');
  const [respFilter, setRespFilter] = useState('');
  const [logFiles, setLogFiles] = useState<Array<{ fileName: string; size?: string }>>([]);

  // Cache browser state
  const [cacheDomain, setCacheDomain] = useState('');
  const [cacheZones, setCacheZones] = useState<string[]>([]);
  const [cacheRecords, setCacheRecords] = useState<Array<{ name: string; type: string; ttl: number; rData?: Record<string, unknown> }>>([]);
  const [loadingCache, setLoadingCache] = useState(false);

  const loadQueryLogs = async () => {
    setLoadingLogs(true);
    setLogError(null);
    try {
      const res = await client.technitiumQueryLogs({
        entriesPerPage: 50,
        descendingOrder: true,
        qname: qnameFilter.trim() || undefined,
        clientIpAddress: clientFilter.trim() || undefined,
        responseType: respFilter || undefined,
        node,
      });
      if (!res.ok) {
        setLogError(res.error || 'Unable to fetch query logs.');
        setEntries([]);
        return;
      }
      if (res.status === 'no-logger' && res.error) {
        setLogError(res.error);
      }
      setEntries((res.response?.entries as TechnitiumQueryLogEntry[] | undefined) ?? []);
    } finally {
      setLoadingLogs(false);
    }
  };

  const loadLogFiles = async () => {
    const res = await client.technitiumListLogFiles(node);
    if (res.ok && res.response) {
      setLogFiles((res.response.logFiles as Array<{ fileName: string; size?: string }> | undefined) ?? []);
    }
  };

  const loadCache = async (domain = cacheDomain) => {
    setLoadingCache(true);
    try {
      const res = await client.technitiumListCache(domain.trim(), node);
      if (res.ok && res.response) {
        setCacheZones((res.response.zones as string[] | undefined) ?? []);
        setCacheRecords(
          (res.response.records as Array<{ name: string; type: string; ttl: number; rData?: Record<string, unknown> }> | undefined) ?? []
        );
      } else {
        setCacheZones([]);
        setCacheRecords([]);
      }
    } finally {
      setLoadingCache(false);
    }
  };

  useEffect(() => {
    void loadQueryLogs();
    void loadLogFiles();
    void loadCache('');
  }, [node]);

  const handleQuickBlock = async (domain: string) => {
    const res = await client.technitiumAddBlocked(domain, node);
    onNotify(res.ok, res.ok ? `Blocked '${domain}'.` : res.error || 'Failed to block domain.');
  };

  const handleQuickAllow = async (domain: string) => {
    const res = await client.technitiumAddAllowed(domain, node);
    onNotify(res.ok, res.ok ? `Allowed '${domain}'.` : res.error || 'Failed to allow domain.');
  };

  const handleExportLogs = async () => {
    const qs = new URLSearchParams({ format: 'csv' });
    if (qnameFilter.trim()) qs.set('qname', qnameFilter.trim());
    if (clientFilter.trim()) qs.set('clientIpAddress', clientFilter.trim());
    if (respFilter) qs.set('responseType', respFilter);
    if (node) qs.set('node', node);
    const res = await client.technitiumDownloadBlob(`/api/technitium/logs/export?${qs.toString()}`);
    if (res.ok && res.blob) {
      triggerDownload(res.blob, res.filename || 'technitium-query-logs.csv');
    } else {
      onNotify(false, res.error || 'Failed to export query logs.');
    }
  };

  return (
    <div className="space-y-4">
      {/* Query Log Inspector */}
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-bold text-ng-primary">Query Log Inspector</h4>
            <p className="text-xs text-ng-muted">Filter DNS queries and Block or Allow domains in one click.</p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleExportLogs()}
              className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
            >
              <Download className="h-3.5 w-3.5" /> Export CSV
            </button>
            <button
              type="button"
              onClick={() => void loadQueryLogs()}
              className="btn-neon inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-[11px] font-semibold"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingLogs ? 'animate-spin' : ''}`} /> Search
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <input
            type="text"
            value={qnameFilter}
            onChange={(e) => setQnameFilter(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void loadQueryLogs()}
            placeholder="Filter domain (qname)..."
            className="glass-input rounded-xl px-3 py-2 font-mono text-xs"
          />
          <input
            type="text"
            value={clientFilter}
            onChange={(e) => setClientFilter(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void loadQueryLogs()}
            placeholder="Filter client IP..."
            className="glass-input rounded-xl px-3 py-2 font-mono text-xs"
          />
          <select
            value={respFilter}
            onChange={(e) => setRespFilter(e.target.value)}
            className="glass-input rounded-xl px-3 py-2 text-xs"
          >
            <option value="">All Response Types</option>
            <option value="Blocked">Blocked</option>
            <option value="Cached">Cached</option>
            <option value="Recursive">Recursive</option>
            <option value="Authoritative">Authoritative</option>
          </select>
        </div>

        {logError && (
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-300">
            {logError}
          </div>
        )}

        <div
          tabIndex={0}
          role="region"
          aria-label="Technitium DNS query logs"
          className="max-h-80 overflow-auto rounded-xl border border-ng-subtle"
        >
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-[var(--ng-bg-elevated)] text-[11px] uppercase tracking-wider text-ng-muted">
              <tr className="border-b border-ng-subtle">
                <th className="px-3 py-2">Domain</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2">Client</th>
                <th className="px-3 py-2">Response</th>
                <th className="px-3 py-2 text-right">Quick Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ng-subtle">
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-ng-muted">
                    {loadingLogs ? 'Querying logs...' : 'No query log entries found.'}
                  </td>
                </tr>
              ) : (
                entries.map((row, idx) => (
                  <tr key={`${row.timestamp}-${row.qname}-${idx}`} className="hover:bg-white/5">
                    <th scope="row" className="max-w-[220px] truncate px-3 py-2 font-mono font-medium text-ng-primary" title={row.qname}>
                      {row.qname}
                    </th>
                    <td className="px-3 py-2 font-mono text-ng-muted">{row.qtype}</td>
                    <td className="px-3 py-2 font-mono text-ng-secondary">{row.clientIpAddress}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          row.responseType === 'Blocked'
                            ? 'bg-rose-500/15 text-rose-400'
                            : row.responseType === 'Cached'
                              ? 'bg-cyan-500/15 text-cyan-400'
                              : 'bg-emerald-500/15 text-emerald-400'
                        }`}
                      >
                        {row.responseType} · {row.rcode}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleQuickBlock(row.qname)}
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-2 py-1 text-[10px] font-semibold text-rose-400 hover:bg-rose-500/25"
                          title={`Block ${row.qname}`}
                        >
                          <Ban className="h-3 w-3" /> Block
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleQuickAllow(row.qname)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-400 hover:bg-emerald-500/25"
                          title={`Allow ${row.qname}`}
                        >
                          <CheckCircle2 className="h-3 w-3" /> Allow
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {logFiles.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
            <span className="font-semibold text-ng-muted">Log files:</span>
            {logFiles.slice(0, 6).map((lf) => (
              <button
                key={lf.fileName}
                type="button"
                onClick={async () => {
                  const res = await client.technitiumDownloadBlob(
                    `/api/technitium/logs/download/${encodeURIComponent(lf.fileName)}${node ? `?node=${encodeURIComponent(node)}` : ''}`
                  );
                  if (res.ok && res.blob) triggerDownload(res.blob, `${lf.fileName}.log`);
                  else onNotify(false, res.error || 'Download failed.');
                }}
                className="btn-glass inline-flex items-center gap-1 rounded-lg px-2 py-1 font-mono text-[10px]"
              >
                <Download className="h-3 w-3" /> {lf.fileName}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Cache Browser */}
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
            <h4 className="text-sm font-bold text-ng-primary">DNS Cache Browser</h4>
          </div>
          <button
            type="button"
            onClick={async () => {
              const res = await client.technitiumFlushCache(node);
              if (res.ok) {
                onNotify(true, 'Flushed Technitium DNS cache.');
                await loadCache('');
              } else {
                onNotify(false, res.error || 'Failed to flush cache.');
              }
            }}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-rose-400"
          >
            <Trash2 className="h-3.5 w-3.5" /> Flush All Cache
          </button>
        </div>

        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-ng-muted" />
            <input
              type="text"
              value={cacheDomain}
              onChange={(e) => setCacheDomain(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void loadCache(cacheDomain)}
              placeholder="Browse cached domain (leave blank for root zones)..."
              className="glass-input w-full rounded-xl py-2 pl-8 pr-3 font-mono text-xs"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadCache(cacheDomain)}
            className="btn-neon rounded-xl px-4 py-2 text-xs font-semibold"
          >
            {loadingCache ? 'Loading...' : 'Browse'}
          </button>
        </div>

        {cacheZones.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {cacheZones.slice(0, 30).map((z) => (
              <div key={z} className="inline-flex items-center gap-1 rounded-lg border border-ng-subtle glass-well px-2 py-1 font-mono text-[11px]">
                <button type="button" onClick={() => { setCacheDomain(z); void loadCache(z); }} className="hover:underline">
                  {z}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await client.technitiumDeleteCacheEntry(z, node);
                    if (res.ok) {
                      onNotify(true, `Evicted '${z}' from cache.`);
                      await loadCache(cacheDomain);
                    } else {
                      onNotify(false, res.error || 'Cache delete failed.');
                    }
                  }}
                  className="text-rose-400 hover:text-rose-300"
                  title={`Delete ${z} from cache`}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        {cacheRecords.length > 0 && (
          <div className="max-h-52 overflow-auto rounded-xl border border-ng-subtle">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[var(--ng-bg-elevated)] text-[11px] uppercase text-ng-muted">
                <tr className="border-b border-ng-subtle">
                  <th className="px-3 py-1.5">Name</th>
                  <th className="px-3 py-1.5">Type</th>
                  <th className="px-3 py-1.5">TTL</th>
                  <th className="px-3 py-1.5">Data</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ng-subtle">
                {cacheRecords.map((r, i) => (
                  <tr key={`${r.name}-${r.type}-${i}`}>
                    <td className="px-3 py-1.5 font-mono text-ng-primary">{r.name}</td>
                    <td className="px-3 py-1.5 font-mono text-ng-muted">{r.type}</td>
                    <td className="px-3 py-1.5 font-mono text-ng-muted">{r.ttl}s</td>
                    <td className="max-w-xs truncate px-3 py-1.5 font-mono text-ng-secondary">{JSON.stringify(r.rData ?? {})}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// Tab 5: Apps & DHCP
// ============================================================================
export function TechnitiumAppsDhcpTab({ client, node, onNotify }: SharedTabProps) {
  const [apps, setApps] = useState<TechnitiumDnsApp[]>([]);
  const [storeApps, setStoreApps] = useState<TechnitiumStoreApp[]>([]);
  const [showStore, setShowStore] = useState(false);
  const [selectedApp, setSelectedApp] = useState<string>('');
  const [appConfigText, setAppConfigText] = useState('');
  const [savingAppCfg, setSavingAppCfg] = useState(false);

  // DHCP
  const [scopes, setScopes] = useState<TechnitiumDhcpScope[]>([]);
  const [leases, setLeases] = useState<TechnitiumDhcpLease[]>([]);
  const [scopeName, setScopeName] = useState('');
  const [scopeStart, setScopeStart] = useState('192.168.1.100');
  const [scopeEnd, setScopeEnd] = useState('192.168.1.200');
  const [scopeMask, setScopeMask] = useState('255.255.255.0');
  const [scopeRouter, setScopeRouter] = useState('192.168.1.1');

  const loadAll = async () => {
    const [appsRes, scopesRes, leasesRes] = await Promise.all([
      client.technitiumListApps(node),
      client.technitiumListDhcpScopes(node),
      client.technitiumListDhcpLeases(node),
    ]);
    if (appsRes.ok) setApps((appsRes.response?.apps as TechnitiumDnsApp[] | undefined) ?? []);
    if (scopesRes.ok) setScopes((scopesRes.response?.scopes as TechnitiumDhcpScope[] | undefined) ?? []);
    if (leasesRes.ok) setLeases((leasesRes.response?.leases as TechnitiumDhcpLease[] | undefined) ?? []);
  };

  useEffect(() => {
    void loadAll();
  }, [node]);

  const openAppConfig = async (name: string) => {
    setSelectedApp(name);
    const res = await client.technitiumGetAppConfig(name, node);
    if (res.ok && res.response) {
      const raw = res.response.config;
      setAppConfigText(typeof raw === 'string' ? raw : JSON.stringify(raw ?? {}, null, 2));
    } else {
      setAppConfigText('');
      onNotify(false, res.error || `Failed to load config for ${name}.`);
    }
  };

  const handleSaveAppConfig = async () => {
    if (!selectedApp) return;
    setSavingAppCfg(true);
    try {
      const res = await client.technitiumSaveAppConfig(selectedApp, appConfigText, node);
      onNotify(res.ok, res.ok ? `Saved config for '${selectedApp}'.` : res.error || 'Failed to save app config.');
    } finally {
      setSavingAppCfg(false);
    }
  };

  const loadStore = async () => {
    setShowStore(true);
    const res = await client.technitiumListStoreApps(node);
    if (res.ok) {
      setStoreApps((res.response?.storeApps as TechnitiumStoreApp[] | undefined) ?? []);
    } else {
      onNotify(false, res.error || 'Failed to load DNS App Store.');
    }
  };

  const handleCreateScope = async () => {
    if (!scopeName.trim()) return;
    const res = await client.technitiumSaveDhcpScope(
      {
        name: scopeName.trim(),
        startingAddress: scopeStart.trim(),
        endingAddress: scopeEnd.trim(),
        subnetMask: scopeMask.trim(),
        routerAddress: scopeRouter.trim(),
      },
      node
    );
    if (res.ok) {
      onNotify(true, `Saved DHCP scope '${scopeName.trim()}'.`);
      setScopeName('');
      await loadAll();
    } else {
      onNotify(false, res.error || 'Failed to save DHCP scope.');
    }
  };

  return (
    <div className="space-y-4">
      {/* DNS Apps Section */}
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Package className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
            <h4 className="text-sm font-bold text-ng-primary">Installed DNS Apps ({apps.length})</h4>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => (showStore ? setShowStore(false) : void loadStore())}
              className="btn-neon inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold"
            >
              <Plus className="h-3.5 w-3.5" /> {showStore ? 'Hide Store' : 'Browse App Store'}
            </button>
            <button type="button" onClick={() => void loadAll()} className="btn-glass rounded-xl p-1.5">
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="space-y-2">
            {apps.length === 0 ? (
              <p className="py-4 text-center text-xs text-ng-muted">No DNS Apps installed (try Split Horizon, Advanced Blocking, or Query Logs).</p>
            ) : (
              apps.map((app) => (
                <div
                  key={app.name}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                    selectedApp === app.name ? 'border-[#8B5CF6]/50 bg-[#8B5CF6]/10' : 'border-ng-subtle glass-well'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-ng-primary">
                      {app.name} <span className="font-mono text-[10px] text-ng-muted">v{app.version || '?'}</span>
                    </p>
                    <p className="truncate text-[11px] text-ng-muted">{app.description || 'Technitium DNS App'}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void openAppConfig(app.name)}
                      className="btn-glass rounded-lg px-2.5 py-1 text-[11px] font-semibold"
                    >
                      Config
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await client.technitiumUninstallApp(app.name, node);
                        if (res.ok) {
                          onNotify(true, `Uninstalled '${app.name}'.`);
                          if (selectedApp === app.name) setSelectedApp('');
                          await loadAll();
                        } else {
                          onNotify(false, res.error || 'Uninstall failed.');
                        }
                      }}
                      className="rounded-lg p-1 text-rose-500 hover:bg-rose-500/15"
                      title={`Uninstall ${app.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="glass-well space-y-2 rounded-xl p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-ng-primary">
                {selectedApp ? `JSON Config: ${selectedApp}` : 'Select an app to edit JSON config'}
              </span>
              {selectedApp && (
                <button
                  type="button"
                  disabled={savingAppCfg}
                  onClick={() => void handleSaveAppConfig()}
                  className="btn-neon-emerald inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
                >
                  <Save className="h-3 w-3" /> {savingAppCfg ? 'Saving...' : 'Save Config'}
                </button>
              )}
            </div>
            <textarea
              rows={8}
              value={appConfigText}
              onChange={(e) => setAppConfigText(e.target.value)}
              disabled={!selectedApp}
              placeholder="Click 'Config' on any installed DNS App (e.g. Split Horizon, Advanced Blocking)..."
              className="glass-input w-full rounded-xl p-2.5 font-mono text-xs disabled:opacity-50"
            />
          </div>
        </div>

        {showStore && (
          <div className="glass-well space-y-2 rounded-xl p-3">
            <h5 className="text-xs font-bold uppercase tracking-wider text-ng-muted">Technitium DNS App Store</h5>
            <div className="grid max-h-56 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
              {storeApps.map((sa) => (
                <div key={sa.name} className="flex items-center justify-between gap-2 rounded-lg border border-ng-subtle px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-ng-primary">{sa.name}</p>
                    <p className="truncate text-[10px] text-ng-muted">v{sa.version} · {sa.description}</p>
                  </div>
                  {sa.url && (
                    <button
                      type="button"
                      onClick={async () => {
                        const res = sa.installed
                          ? await client.technitiumUpdateApp(sa.name, sa.url!, node)
                          : await client.technitiumInstallApp(sa.name, sa.url!, node);
                        onNotify(res.ok, res.ok ? `${sa.installed ? 'Updated' : 'Installed'} '${sa.name}'.` : res.error || 'App action failed.');
                        if (res.ok) await loadAll();
                      }}
                      className="btn-neon shrink-0 rounded-lg px-2.5 py-1 text-[10px] font-semibold"
                    >
                      {sa.installed ? 'Update' : 'Install'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* DHCP Scopes & Leases */}
      <div className="glass-panel space-y-4 rounded-2xl p-4">
        <div className="flex items-center gap-2">
          <Network className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
          <h4 className="text-sm font-bold text-ng-primary">DHCP Scopes & Active Leases</h4>
        </div>

        {/* Create Scope */}
        <div className="glass-well grid grid-cols-1 gap-2 rounded-xl p-3 sm:grid-cols-6">
          <input value={scopeName} onChange={(e) => setScopeName(e.target.value)} placeholder="Scope Name" className="glass-input rounded-lg px-2.5 py-1.5 text-xs" />
          <input value={scopeStart} onChange={(e) => setScopeStart(e.target.value)} placeholder="Start IP" className="glass-input rounded-lg px-2.5 py-1.5 font-mono text-xs" />
          <input value={scopeEnd} onChange={(e) => setScopeEnd(e.target.value)} placeholder="End IP" className="glass-input rounded-lg px-2.5 py-1.5 font-mono text-xs" />
          <input value={scopeMask} onChange={(e) => setScopeMask(e.target.value)} placeholder="Subnet Mask" className="glass-input rounded-lg px-2.5 py-1.5 font-mono text-xs" />
          <input value={scopeRouter} onChange={(e) => setScopeRouter(e.target.value)} placeholder="Router IP" className="glass-input rounded-lg px-2.5 py-1.5 font-mono text-xs" />
          <button
            type="button"
            disabled={!scopeName.trim()}
            onClick={() => void handleCreateScope()}
            className="btn-neon rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
          >
            Save Scope
          </button>
        </div>

        {/* Scopes Table */}
        <div tabIndex={0} role="region" aria-label="DHCP scopes" className="overflow-auto rounded-xl border border-ng-subtle">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-[var(--ng-bg-elevated)] text-[11px] uppercase text-ng-muted">
              <tr className="border-b border-ng-subtle">
                <th className="px-3 py-2">Scope</th>
                <th className="px-3 py-2">Range</th>
                <th className="px-3 py-2">Mask</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ng-subtle">
              {scopes.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-4 text-center text-ng-muted">No DHCP scopes configured.</td>
                </tr>
              ) : (
                scopes.map((sc) => (
                  <tr key={sc.name}>
                    <th scope="row" className="px-3 py-2 font-semibold text-ng-primary">{sc.name}</th>
                    <td className="px-3 py-2 font-mono text-ng-secondary">{sc.startingAddress} – {sc.endingAddress}</td>
                    <td className="px-3 py-2 font-mono text-ng-muted">{sc.subnetMask}</td>
                    <td className="px-3 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${sc.enabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-slate-500/15 text-ng-muted'}`}>
                        {sc.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await client.technitiumSetDhcpScopeEnabled(sc.name, !sc.enabled, node);
                            if (res.ok) await loadAll();
                            else onNotify(false, res.error || 'Toggle failed.');
                          }}
                          className="btn-glass rounded-lg px-2 py-1 text-[10px] font-semibold"
                        >
                          {sc.enabled ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await client.technitiumDeleteDhcpScope(sc.name, node);
                            if (res.ok) {
                              onNotify(true, `Deleted DHCP scope '${sc.name}'.`);
                              await loadAll();
                            } else {
                              onNotify(false, res.error || 'Delete failed.');
                            }
                          }}
                          className="rounded-lg p-1 text-rose-500 hover:bg-rose-500/15"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Leases Table */}
        <div tabIndex={0} role="region" aria-label="Active DHCP leases" className="max-h-60 overflow-auto rounded-xl border border-ng-subtle">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 bg-[var(--ng-bg-elevated)] text-[11px] uppercase text-ng-muted">
              <tr className="border-b border-ng-subtle">
                <th className="px-3 py-2">IP Address</th>
                <th className="px-3 py-2">Host</th>
                <th className="px-3 py-2">MAC</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ng-subtle">
              {leases.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-4 text-center text-ng-muted">No active DHCP leases.</td>
                </tr>
              ) : (
                leases.map((l, idx) => (
                  <tr key={`${l.scope}-${l.address}-${idx}`}>
                    <th scope="row" className="px-3 py-2 font-mono text-ng-primary">{l.address}</th>
                    <td className="px-3 py-2 text-ng-secondary">{l.hostName || '—'}</td>
                    <td className="px-3 py-2 font-mono text-ng-muted">{l.hardwareAddress}</td>
                    <td className="px-3 py-2 text-ng-muted">{l.type}</td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={async () => {
                            const action = l.type === 'Reserved' ? 'convert-to-dynamic' : 'convert-to-reserved';
                            const res = await client.technitiumLeaseAction(
                              action,
                              { scope: l.scope, hardwareAddress: l.hardwareAddress, clientIdentifier: l.clientIdentifier },
                              node
                            );
                            if (res.ok) await loadAll();
                            else onNotify(false, res.error || 'Lease update failed.');
                          }}
                          className="btn-glass rounded-lg px-2 py-1 text-[10px] font-semibold"
                        >
                          {l.type === 'Reserved' ? 'Dynamic' : 'Reserve'}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await client.technitiumLeaseAction(
                              'remove',
                              { scope: l.scope, hardwareAddress: l.hardwareAddress, clientIdentifier: l.clientIdentifier },
                              node
                            );
                            if (res.ok) await loadAll();
                            else onNotify(false, res.error || 'Lease remove failed.');
                          }}
                          className="rounded-lg p-1 text-rose-500 hover:bg-rose-500/15"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// Tab 6: Tools & Settings
// ============================================================================
export function TechnitiumToolsSettingsTab({
  client,
  node,
  tailscale,
  onNotify,
}: SharedTabProps & { tailscale?: TechnitiumTailscaleInfo | null }) {
  // DNS Lookup Client
  const [lookupServer, setLookupServer] = useState('this-server');
  const [lookupDomain, setLookupDomain] = useState('example.com');
  const [lookupType, setLookupType] = useState('A');
  const [lookupProto, setLookupProto] = useState('Udp');
  const [lookupDnssec, setLookupDnssec] = useState(false);
  const [lookupResult, setLookupResult] = useState<Record<string, unknown> | null>(null);
  const [resolving, setResolving] = useState(false);

  // Server Settings
  const [recursion, setRecursion] = useState('AllowOnlyForPrivateNetworks');
  const [forwarders, setForwarders] = useState('');
  const [forwarderProtocol, setForwarderProtocol] = useState('Https');
  const [dnssecValidation, setDnssecValidation] = useState(true);
  const [serveStale, setServeStale] = useState(true);
  const [cachePrefetchEligibility, setCachePrefetchEligibility] = useState('2');
  const [cachePrefetchTrigger, setCachePrefetchTrigger] = useState('9');
  const [webServiceHttpPort, setWebServiceHttpPort] = useState('5380');
  const [webServiceEnableTls, setWebServiceEnableTls] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  // Admin & Cluster
  const [users, setUsers] = useState<Array<{ username: string; displayName?: string; disabled?: boolean }>>([]);
  const [sessions, setSessions] = useState<Array<{ username: string; type?: string; tokenName?: string; partialToken: string }>>([]);
  const [cluster, setCluster] = useState<Record<string, unknown> | null>(null);
  const [updateInfo, setUpdateInfo] = useState<Record<string, unknown> | null>(null);
  const [newTokenName, setNewTokenName] = useState('pos-agent');
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copiedTs, setCopiedTs] = useState(false);

  const loadSettingsAndAdmin = async () => {
    const [sRes, uRes, sesRes, cRes, upRes] = await Promise.all([
      client.technitiumGetSettings(node),
      client.technitiumAdminUsers(node),
      client.technitiumAdminSessions(node),
      client.technitiumClusterState(node),
      client.technitiumCheckUpdate(node),
    ]);
    if (sRes.ok && sRes.response) {
      const r = sRes.response;
      if (typeof r.recursion === 'string') setRecursion(r.recursion);
      if (Array.isArray(r.forwarders)) setForwarders(r.forwarders.join('\n'));
      if (typeof r.forwarderProtocol === 'string') setForwarderProtocol(r.forwarderProtocol);
      if (typeof r.dnssecValidation === 'boolean') setDnssecValidation(r.dnssecValidation);
      if (typeof r.serveStale === 'boolean') setServeStale(r.serveStale);
      if (r.cachePrefetchEligibility !== undefined) setCachePrefetchEligibility(String(r.cachePrefetchEligibility));
      if (r.cachePrefetchTrigger !== undefined) setCachePrefetchTrigger(String(r.cachePrefetchTrigger));
      if (r.webServiceHttpPort !== undefined) setWebServiceHttpPort(String(r.webServiceHttpPort));
      if (typeof r.webServiceEnableTls === 'boolean') setWebServiceEnableTls(r.webServiceEnableTls);
    }
    if (uRes.ok && uRes.response) {
      setUsers((uRes.response.users as Array<{ username: string; displayName?: string; disabled?: boolean }> | undefined) ?? []);
    }
    if (sesRes.ok && sesRes.response) {
      setSessions((sesRes.response.sessions as Array<{ username: string; type?: string; tokenName?: string; partialToken: string }> | undefined) ?? []);
    }
    if (cRes.response) setCluster(cRes.response);
    if (upRes.ok && upRes.response) setUpdateInfo(upRes.response);
  };

  useEffect(() => {
    void loadSettingsAndAdmin();
  }, [node]);

  const handleResolve = async () => {
    if (!lookupDomain.trim()) return;
    setResolving(true);
    try {
      const res = await client.technitiumResolveDns({
        server: lookupServer.trim() || 'this-server',
        domain: lookupDomain.trim(),
        type: lookupType,
        protocol: lookupProto,
        dnssec: lookupDnssec,
        node,
      });
      if (res.ok) {
        setLookupResult(res.response);
      } else {
        onNotify(false, res.error || 'DNS lookup failed.');
        setLookupResult(null);
      }
    } finally {
      setResolving(false);
    }
  };

  const handleSaveServerSettings = async () => {
    setSavingSettings(true);
    try {
      const fwdList = forwarders
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await client.technitiumSaveSettings(
        {
          recursion,
          forwarders: fwdList.length > 0 ? fwdList : false,
          forwarderProtocol,
          dnssecValidation,
          serveStale,
          cachePrefetchEligibility: Number(cachePrefetchEligibility) || 2,
          cachePrefetchTrigger: Number(cachePrefetchTrigger) || 9,
          webServiceHttpPort: Number(webServiceHttpPort) || 5380,
          webServiceEnableTls,
        },
        node
      );
      onNotify(res.ok, res.ok ? 'Saved Technitium DNS server settings.' : res.error || 'Failed to save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleBackupDownload = async () => {
    const res = await client.technitiumDownloadBlob(
      `/api/technitium/settings/backup${node ? `?node=${encodeURIComponent(node)}` : ''}`
    );
    if (res.ok && res.blob) {
      triggerDownload(res.blob, res.filename || 'technitium-dns-backup.zip');
      onNotify(true, 'Downloaded Technitium DNS backup zip.');
    } else {
      onNotify(false, res.error || 'Backup download failed.');
    }
  };

  const handleRestoreFile = async (file: File | null) => {
    if (!file) return;
    const res = await client.technitiumRestoreBackup(file, node);
    onNotify(res.ok, res.ok ? 'Restored Technitium DNS backup successfully.' : res.error || 'Restore failed.');
  };

  return (
    <div className="space-y-4">
      {/* Tailscale Global Nameservers Helper Note */}
      <div className="glass-panel rounded-2xl border-[#00F0FF]/30 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-[#8B5CF6] dark:text-[#00F0FF]">
              Tailscale Global Nameservers Helper ({tailscale?.hostname || 'nighthawk'})
            </h4>
            <p className="mt-1 text-xs text-ng-secondary">
              {tailscale?.note ||
                'Add nighthawk’s Tailscale IP (100.x.y.z) under Tailscale Admin Console → DNS → Global Nameservers to route Tailnet DNS through Technitium.'}
            </p>
          </div>
          {tailscale?.tailscale_ip && (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(tailscale.tailscale_ip!);
                setCopiedTs(true);
                setTimeout(() => setCopiedTs(false), 1800);
              }}
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 font-mono text-xs font-semibold"
            >
              <Copy className="h-3.5 w-3.5" /> {copiedTs ? 'Copied!' : tailscale.tailscale_ip}
            </button>
          )}
        </div>
      </div>

      {/* Built-in DNS Lookup Client */}
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <h4 className="text-sm font-bold text-ng-primary">Built-in DNS Client (Resolve / Dig)</h4>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
          <input
            value={lookupServer}
            onChange={(e) => setLookupServer(e.target.value)}
            placeholder="Server (this-server or 1.1.1.1)"
            className="glass-input rounded-xl px-3 py-2 font-mono text-xs sm:col-span-3"
          />
          <input
            value={lookupDomain}
            onChange={(e) => setLookupDomain(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void handleResolve()}
            placeholder="Domain (e.g. nighthawk.home.arpa)"
            className="glass-input rounded-xl px-3 py-2 font-mono text-xs sm:col-span-4"
          />
          <select value={lookupType} onChange={(e) => setLookupType(e.target.value)} className="glass-input rounded-xl px-2 py-2 text-xs sm:col-span-2">
            {['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'PTR', 'SRV', 'SOA', 'ANY'].map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          <select value={lookupProto} onChange={(e) => setLookupProto(e.target.value)} className="glass-input rounded-xl px-2 py-2 text-xs sm:col-span-2">
            {['Udp', 'Tcp', 'Tls', 'Https', 'Quic'].map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
          <button
            type="button"
            disabled={resolving}
            onClick={() => void handleResolve()}
            className="btn-neon inline-flex items-center justify-center gap-1 rounded-xl px-3 py-2 text-xs font-semibold sm:col-span-1"
          >
            <Play className="h-3.5 w-3.5" />
          </button>
        </div>
        <label className="inline-flex items-center gap-2 text-xs text-ng-secondary">
          <input type="checkbox" checked={lookupDnssec} onChange={(e) => setLookupDnssec(e.target.checked)} />
          Request DNSSEC records
        </label>
        {lookupResult && (
          <pre className="max-h-60 overflow-auto rounded-xl bg-[var(--ng-terminal-bg)] p-3 font-mono text-[11px] text-[var(--ng-terminal-text)]">
            {JSON.stringify(lookupResult.result ?? lookupResult, null, 2)}
          </pre>
        )}
      </div>

      {/* Resolver / Forwarder / DoH / DoT / DoQ & Cache Settings */}
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-bold text-ng-primary">Resolver, Forwarders & Server Settings</h4>
          <button
            type="button"
            disabled={savingSettings}
            onClick={() => void handleSaveServerSettings()}
            className="btn-neon-emerald inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" /> {savingSettings ? 'Saving...' : 'Save Settings'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-ng-muted">Recursion Policy</label>
            <select value={recursion} onChange={(e) => setRecursion(e.target.value)} className="glass-input w-full rounded-xl px-3 py-2 text-xs">
              <option value="AllowOnlyForPrivateNetworks">AllowOnlyForPrivateNetworks (Recommended)</option>
              <option value="Allow">Allow</option>
              <option value="Deny">Deny</option>
              <option value="UseSpecifiedNetworkACL">UseSpecifiedNetworkACL</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-ng-muted">Forwarder Protocol (DoH / DoT / DoQ)</label>
            <select value={forwarderProtocol} onChange={(e) => setForwarderProtocol(e.target.value)} className="glass-input w-full rounded-xl px-3 py-2 text-xs">
              <option value="Https">DNS-over-HTTPS (DoH)</option>
              <option value="Tls">DNS-over-TLS (DoT)</option>
              <option value="Quic">DNS-over-QUIC (DoQ)</option>
              <option value="Udp">UDP</option>
              <option value="Tcp">TCP</option>
            </select>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-semibold text-ng-muted">Upstream Forwarders (one per line; leave empty for pure root recursion)</label>
          <textarea
            rows={3}
            value={forwarders}
            onChange={(e) => setForwarders(e.target.value)}
            placeholder="https://cloudflare-dns.com/dns-query&#10;https://dns.quad9.net/dns-query"
            className="glass-input w-full rounded-xl p-2.5 font-mono text-xs"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-ng-muted">Prefetch Eligibility (s)</label>
            <input type="number" value={cachePrefetchEligibility} onChange={(e) => setCachePrefetchEligibility(e.target.value)} className="glass-input w-full rounded-xl px-3 py-1.5 font-mono text-xs" />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-ng-muted">Prefetch Trigger (s)</label>
            <input type="number" value={cachePrefetchTrigger} onChange={(e) => setCachePrefetchTrigger(e.target.value)} className="glass-input w-full rounded-xl px-3 py-1.5 font-mono text-xs" />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-ng-muted">Web Service HTTP Port</label>
            <input type="number" value={webServiceHttpPort} onChange={(e) => setWebServiceHttpPort(e.target.value)} className="glass-input w-full rounded-xl px-3 py-1.5 font-mono text-xs" />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-ng-secondary">
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={dnssecValidation} onChange={(e) => setDnssecValidation(e.target.checked)} />
            DNSSEC Validation
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={serveStale} onChange={(e) => setServeStale(e.target.checked)} />
            Serve Stale Cache
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={webServiceEnableTls} onChange={(e) => setWebServiceEnableTls(e.target.checked)} />
            Web Service TLS
          </label>
        </div>
      </div>

      {/* Backup / Restore + Admin / API Tokens / Cluster */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="glass-panel space-y-3 rounded-2xl p-4">
          <h4 className="text-sm font-bold text-ng-primary">Backup & Restore</h4>
          <p className="text-xs text-ng-muted">Download a full Technitium DNS zip archive or restore from an existing backup zip.</p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleBackupDownload()}
              className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
            >
              <Download className="h-3.5 w-3.5" /> Download Backup (.zip)
            </button>
            <label className="btn-glass inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold">
              <Upload className="h-3.5 w-3.5" /> Restore Backup (.zip)
              <input
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={(e) => void handleRestoreFile(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>

          <div className="glass-well space-y-1.5 rounded-xl p-3 text-xs">
            <div className="flex items-center gap-2 font-semibold text-ng-primary">
              <Server className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
              Cluster & Version Status
            </div>
            <p className="text-ng-secondary">
              Cluster:{' '}
              <span className="font-mono font-semibold text-ng-primary">
                {cluster?.clusterInitialized ? `Active (${Array.isArray(cluster.nodes) ? cluster.nodes.length : 1} nodes)` : 'Standalone node'}
              </span>
            </p>
            {updateInfo && (
              <p className="text-ng-secondary">
                Version:{' '}
                <span className="font-mono font-semibold text-ng-primary">
                  {String(updateInfo.currentVersion ?? '—')}
                </span>
                {updateInfo.updateAvailable ? (
                  <span className="ml-2 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-400">
                    Update {String(updateInfo.updateVersion ?? '')} available
                  </span>
                ) : (
                  <span className="ml-2 text-emerald-400">Up to date</span>
                )}
              </p>
            )}
          </div>
        </div>

        <div className="glass-panel space-y-3 rounded-2xl p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
              <h4 className="text-sm font-bold text-ng-primary">Users & API Tokens</h4>
            </div>
            <span className="text-[11px] text-ng-muted">{users.length} users · {sessions.length} sessions</span>
          </div>

          <div className="flex gap-2">
            <input
              value={newTokenName}
              onChange={(e) => setNewTokenName(e.target.value)}
              placeholder="New API Token Name"
              className="glass-input flex-1 rounded-xl px-3 py-1.5 text-xs"
            />
            <button
              type="button"
              onClick={async () => {
                const res = await client.technitiumAdminCreateToken('admin', newTokenName.trim() || 'pos-agent', node);
                if (res.ok && res.response?.token) {
                  setCreatedToken(String(res.response.token));
                  onNotify(true, 'Created new non-expiring API token.');
                  await loadSettingsAndAdmin();
                } else {
                  onNotify(false, res.error || 'Token creation failed.');
                }
              }}
              className="btn-neon inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold"
            >
              <KeyRound className="h-3.5 w-3.5" /> Create Token
            </button>
          </div>

          {createdToken && (
            <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-2.5 text-xs">
              <p className="font-semibold text-emerald-400">New API Token (copy now):</p>
              <code className="mt-1 block break-all font-mono text-[11px] text-ng-primary">{createdToken}</code>
            </div>
          )}

          <div className="max-h-36 divide-y divide-ng-subtle overflow-y-auto rounded-xl border border-ng-subtle text-xs">
            {sessions.length === 0 ? (
              <p className="py-4 text-center text-ng-muted">No active sessions returned.</p>
            ) : (
              sessions.map((s) => (
                <div key={s.partialToken} className="flex items-center justify-between px-3 py-1.5">
                  <span className="truncate font-mono text-ng-primary">
                    {s.username} · {s.tokenName || s.type || 'Session'}
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await client.technitiumAdminDeleteSession(s.partialToken, node);
                      if (res.ok) await loadSettingsAndAdmin();
                      else onNotify(false, res.error || 'Failed to revoke session.');
                    }}
                    className="text-[10px] font-semibold text-rose-400 hover:underline"
                  >
                    Revoke
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
