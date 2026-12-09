import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Lock,
  Network,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import type { AgentClient } from '../lib/api';
import type { ActionResult, AuthUser, SecurityOverviewResponse } from '../types';
import { AppIcon } from './AppIcon';

interface SecurityViewProps {
  client: AgentClient;
  onActionResult: (res: ActionResult) => void;
}

type SecurityPage = 'overview' | 'protonvpn' | 'tailscale' | 'agent' | 'ports' | 'checks';

export function SecurityView({ client, onActionResult }: SecurityViewProps) {
  const [page, setPage] = useState<SecurityPage>('overview');
  const [data, setData] = useState<SecurityOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [protonForm, setProtonForm] = useState<Record<string, string>>({});
  const [gluetunLogs, setGluetunLogs] = useState<string>('');
  const [gluetunLogsLoading, setGluetunLogsLoading] = useState(false);

  const [tsPrefs, setTsPrefs] = useState({
    WantRunning: true,
    RunSSH: false,
    RunWebClient: false,
    ShieldsUp: false,
    CorpDNS: true,
    RouteAll: false,
    ExitNodeAllowLANAccess: false,
    NoSNAT: false,
    AutoUpdateApply: true,
    Hostname: '',
    AdvertiseExitNode: false,
    SubnetRoutesText: '',
  });

  const [portFilter, setPortFilter] = useState<'all' | 'tailscale' | 'lan' | 'vpn'>('all');
  const [portSearch, setPortSearch] = useState('');
  const [customServeHttpsPort, setCustomServeHttpsPort] = useState('');
  const [customServeLocalPort, setCustomServeLocalPort] = useState('');

  // Tailscale ACLs Builder & API Sync
  const [aclMemberLogins, setAclMemberLogins] = useState<string[]>([]);
  const [aclAllowedPorts, setAclAllowedPorts] = useState<string[]>(['443', '18096', '8096', '15055', '18123']);
  const [aclPolicyText, setAclPolicyText] = useState('');
  const [aclCopied, setAclCopied] = useState(false);
  const [tsApiKeyInput, setTsApiKeyInput] = useState('');

  // User accounts management (Admin only)
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'user' | 'admin'>('user');

  // Password change (current user) & admin password reset
  const [curPw, setCurPw] = useState('');
  const [nextPw, setNextPw] = useState('');
  const [confirmNextPw, setConfirmNextPw] = useState('');
  const [resettingUserId, setResettingUserId] = useState<string | null>(null);
  const [resetPwValue, setResetPwValue] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await client.securityOverview();
      setData(res);
      setProtonForm(res.protonvpn.settings || {});
      if (res.tailscale.prefs) {
        const p = res.tailscale.prefs;
        setTsPrefs({
          WantRunning: p.WantRunning ?? true,
          RunSSH: p.RunSSH,
          RunWebClient: p.RunWebClient ?? false,
          ShieldsUp: p.ShieldsUp,
          CorpDNS: p.CorpDNS,
          RouteAll: p.RouteAll,
          ExitNodeAllowLANAccess: p.ExitNodeAllowLANAccess,
          NoSNAT: p.NoSNAT ?? false,
          AutoUpdateApply: p.AutoUpdateApply ?? true,
          Hostname: p.Hostname ?? '',
          AdvertiseExitNode: p.AdvertiseExitNode ?? false,
          SubnetRoutesText: (p.SubnetRoutes ?? []).join(', '),
        });
      }
      const owners = res.tailscale.acl_info?.owners ?? [];
      const adminLogin = res.tailscale.acl_info?.admin_login || '';
      setAclMemberLogins((prev) =>
        prev.length > 0
          ? prev
          : owners.filter((o) => o.login_name && o.login_name !== adminLogin).map((o) => o.login_name)
      );
    } finally {
      setLoading(false);
    }
  };

  const loadGluetunLogs = async () => {
    setGluetunLogsLoading(true);
    try {
      setGluetunLogs(await client.containerLogs('gluetun', 120));
    } catch {
      setGluetunLogs('(Unable to load gluetun logs)');
    } finally {
      setGluetunLogsLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [client]);

  useEffect(() => {
    if (page === 'protonvpn' && data?.protonvpn.found) {
      loadGluetunLogs();
    }
    if (page === 'agent') {
      client.listUsers().then(setUsers).catch(() => setUsers([]));
    }
  }, [page]);

  const handleRestartVpn = async () => {
    setBusy(true);
    try {
      const res = await client.dispatchAction('diagnostics', 'restart_vpn');
      onActionResult(res);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProton = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const containers = await client.containers(false);
      const gluetun = containers.find((c) => c.name === 'gluetun');
      if (!gluetun) {
        onActionResult({
          ok: false,
          module: 'diagnostics',
          action: 'update_protonvpn',
          message: 'Gluetun container not found.',
          data: {},
        });
        return;
      }
      const envMap = new Map<string, string>();
      for (const line of gluetun.env ?? []) {
        const idx = line.indexOf('=');
        if (idx > 0) envMap.set(line.slice(0, idx), line.slice(idx + 1));
      }
      for (const [k, v] of Object.entries(protonForm)) {
        if (v !== '') envMap.set(k, v);
      }
      const nextEnv = Array.from(envMap.entries()).map(([k, v]) => `${k}=${v}`);
      const res = await client.dispatchAction('docker', 'update_env', {
        container_id: gluetun.id,
        env: nextEnv,
      });
      onActionResult(res);
      if (res.ok) await load();
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTailscale = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { SubnetRoutesText, ...rest } = tsPrefs;
      const subnetRoutes = SubnetRoutesText.split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await client.dispatchAction('diagnostics', 'update_tailscale_prefs', {
        prefs: { ...rest, SubnetRoutes: subnetRoutes },
      });
      onActionResult(res);
      if (res.ok) await load();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleTailscaleServe = async (enable: boolean, targetPort = 8420, httpsPort?: number) => {
    setBusy(true);
    try {
      const res = await client.dispatchAction('diagnostics', 'set_tailscale_serve', {
        enabled: enable,
        port: targetPort,
        https_port: httpsPort ?? (targetPort === 8420 ? 443 : targetPort),
      });
      onActionResult(res);
      if (res.ok) await load();
    } finally {
      setBusy(false);
    }
  };

  const generateAclPolicy = (
    adminLogin: string,
    serverIp: string,
    members: string[],
    ports: string[]
  ): string => {
    const adminList = adminLogin ? [adminLogin] : ['autogroup:admin'];
    const memberTargets = ports.map((p) => `${serverIp || '*'}:${p}`);
    const policy: Record<string, unknown> = {
      groups: {
        'group:admins': adminList,
        ...(members.length > 0 ? { 'group:family': members } : {}),
      },
      acls: [
        {
          action: 'accept',
          src: ['group:admins'],
          dst: ['*:*'],
        },
        ...(members.length > 0 && memberTargets.length > 0
          ? [
              {
                action: 'accept',
                src: ['group:family'],
                dst: memberTargets,
              },
            ]
          : []),
      ],
      ssh: [
        {
          action: 'accept',
          src: ['group:admins'],
          dst: ['autogroup:self'],
          users: ['autogroup:nonroot'],
        },
      ],
    };
    return JSON.stringify(policy, null, 2);
  };

  useEffect(() => {
    if (data?.tailscale.available && !aclPolicyText) {
      const info = data.tailscale.acl_info;
      const admin = info?.admin_login || '';
      const srvIp = info?.server_ip || data.tailscale.tailscale_ips?.[0] || '*';
      const members = (info?.owners ?? [])
        .filter((o) => o.login_name && o.login_name !== admin)
        .map((o) => o.login_name);
      setAclPolicyText(generateAclPolicy(admin, srvIp, members, aclAllowedPorts));
    }
  }, [data?.tailscale.available]);

  const rebuildAclFromBuilder = (nextMembers = aclMemberLogins, nextPorts = aclAllowedPorts) => {
    const info = data?.tailscale.acl_info;
    const admin = info?.admin_login || '';
    const srvIp = info?.server_ip || data?.tailscale.tailscale_ips?.[0] || '*';
    setAclPolicyText(generateAclPolicy(admin, srvIp, nextMembers, nextPorts));
  };

  const handleSaveTsApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await client.dispatchAction('diagnostics', 'save_tailscale_api_key', {
        api_key: tsApiKeyInput,
      });
      onActionResult(res);
      if (res.ok) {
        setTsApiKeyInput('');
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleFetchAcl = async () => {
    setBusy(true);
    try {
      const res = await client.dispatchAction('diagnostics', 'fetch_tailscale_acl', {});
      onActionResult(res);
      const pol = res.data?.policy;
      if (res.ok && typeof pol === 'string') {
        setAclPolicyText(pol);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleApplyAcl = async () => {
    setBusy(true);
    try {
      const res = await client.dispatchAction('diagnostics', 'apply_tailscale_acl', {
        policy: aclPolicyText,
      });
      onActionResult(res);
    } finally {
      setBusy(false);
    }
  };

  const handleClearTailscaleServe = async () => {
    setBusy(true);
    try {
      const res = await client.dispatchAction('diagnostics', 'set_tailscale_serve', {
        clear_all: true,
      });
      onActionResult(res);
      if (res.ok) await load();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAutoPair = async () => {
    if (!data) return;
    setBusy(true);
    try {
      const res = await client.dispatchAction('diagnostics', 'set_auto_pair', {
        enabled: !data.agent_security.auto_pair,
      });
      onActionResult(res);
      if (res.ok) await load();
    } finally {
      setBusy(false);
    }
  };

  // ---------------- SUB-PAGE: PROTONVPN ----------------
  if (page === 'protonvpn' && data) {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setPage('overview')}
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> VPN & Security
            </button>
            <div>
              <h2 className="text-lg font-bold tracking-tight text-ng-primary">ProtonVPN (Gluetun Killswitch)</h2>
              <p className="text-xs text-ng-secondary">
                {data.protonvpn.detail || data.protonvpn.state}
              </p>
            </div>
          </div>
          <button
            disabled={busy}
            onClick={handleRestartVpn}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <RotateCw className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" /> Restart VPN Tunnel
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <form onSubmit={handleSaveProton} className="glass-panel space-y-4 rounded-2xl p-5">
            <div>
              <h3 className="text-sm font-semibold text-ng-primary">WireGuard & Killswitch Configuration</h3>
              <p className="text-xs text-ng-secondary">
                Saving updates Gluetun&apos;s environment and recreates the VPN container cleanly.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {[
                { key: 'VPN_SERVICE_PROVIDER', label: 'VPN Provider', desc: 'Usually custom (manual WireGuard) or protonvpn' },
                { key: 'VPN_TYPE', label: 'VPN Protocol', desc: 'wireguard (fastest) or openvpn' },
                { key: 'WIREGUARD_ENDPOINT_IP', label: 'WireGuard Endpoint IP', desc: 'ProtonVPN server IP from your WireGuard config' },
                { key: 'WIREGUARD_ENDPOINT_PORT', label: 'WireGuard Endpoint Port', desc: 'Default UDP port (51820)' },
                { key: 'WIREGUARD_ADDRESSES', label: 'WireGuard Tunnel Address', desc: 'Private tunnel IP (e.g. 10.2.0.2/32)' },
                { key: 'FIREWALL_OUTBOUND_SUBNETS', label: 'LAN Outbound Subnets', desc: 'Local LAN allowed past killswitch so you can open qBittorrent' },
                { key: 'VPN_PORT_FORWARDING_PROVIDER', label: 'Port Forwarding Provider', desc: 'Set to protonvpn for NAT-PMP torrent peering' },
                { key: 'SERVER_COUNTRIES', label: 'Server Countries (optional)', desc: 'Exit country filter when using provider mode' },
                { key: 'SERVER_CITIES', label: 'Server Cities (optional)', desc: 'Exit city filter (e.g. Seattle)' },
              ].map((f) => (
                <div key={f.key}>
                  <label className="mb-0.5 block text-[11px] font-medium text-ng-secondary">{f.label}</label>
                  <p className="mb-1 text-[10px] text-ng-muted">{f.desc}</p>
                  <input
                    value={protonForm[f.key] || ''}
                    onChange={(e) => setProtonForm((p) => ({ ...p, [f.key]: e.target.value }))}
                    className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                  />
                </div>
              ))}
              <div>
                <label className="mb-0.5 block text-[11px] font-medium text-ng-secondary">Port Forwarding</label>
                <p className="mb-1 text-[10px] text-ng-muted">Enables ProtonVPN NAT-PMP for faster torrent peers</p>
                <select
                  value={protonForm.VPN_PORT_FORWARDING || 'on'}
                  onChange={(e) => setProtonForm((p) => ({ ...p, VPN_PORT_FORWARDING: e.target.value }))}
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                >
                  <option value="on">on</option>
                  <option value="off">off</option>
                </select>
              </div>
              <div>
                <label className="mb-0.5 block text-[11px] font-medium text-ng-secondary">DNS-over-TLS (DOT)</label>
                <p className="mb-1 text-[10px] text-ng-muted">Encrypts DNS lookups inside the VPN tunnel to prevent leaks</p>
                <select
                  value={protonForm.DOT || 'on'}
                  onChange={(e) => setProtonForm((p) => ({ ...p, DOT: e.target.value }))}
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                >
                  <option value="on">on</option>
                  <option value="off">off</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ng-subtle pt-3">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-ng-muted">Protected:</span>
                {data.protonvpn.routed_containers.map((rc) => (
                  <span key={rc.name} className="rounded-md border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 font-mono font-medium text-emerald-600 dark:text-emerald-300">
                    {rc.name}
                  </span>
                ))}
              </div>
              <button
                type="submit"
                disabled={busy}
                className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Save & Apply
              </button>
            </div>
          </form>

          <div className="glass-panel flex flex-col overflow-hidden rounded-2xl p-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#FF2A85]" />
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                </div>
                <Terminal className="ml-1 h-4 w-4 text-emerald-500 dark:text-emerald-400" />
                <h3 className="text-sm font-semibold text-ng-primary">Gluetun Tunnel Logs</h3>
              </div>
              <button
                onClick={loadGluetunLogs}
                disabled={gluetunLogsLoading}
                className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold"
              >
                <RefreshCw className={`h-3 w-3 text-[#8B5CF6] dark:text-[#00F0FF] ${gluetunLogsLoading ? 'animate-spin' : ''}`} /> Refresh
              </button>
            </div>
            <pre className="terminal-glass max-h-[55vh] flex-1 overflow-auto rounded-xl p-3.5 text-[11px] leading-relaxed">
              {gluetunLogsLoading && !gluetunLogs ? 'Loading logs...' : gluetunLogs}
            </pre>
          </div>
        </div>
      </div>
    );
  }

  // ---------------- SUB-PAGE: TAILSCALE ----------------
  if (page === 'tailscale' && data) {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setPage('overview')}
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> VPN & Security
            </button>
            <div>
              <h2 className="text-lg font-bold tracking-tight text-ng-primary">Tailscale Mesh VPN</h2>
              <p className="text-xs text-ng-secondary">
                {data.tailscale.available
                  ? `${data.tailscale.hostname} · ${data.tailscale.dns_name?.replace(/\.$/, '')}`
                  : 'Tailscale socket unavailable'}
              </p>
            </div>
          </div>
          <button
            onClick={load}
            disabled={loading}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>

        {!data.tailscale.available ? (
          <div className="glass-panel rounded-2xl p-6 text-xs text-ng-secondary">
            {data.tailscale.reason}
          </div>
        ) : (
          <div className="space-y-4">
            {/* Tailscale HTTPS Serve Card */}
            <div className="glass-panel space-y-4 rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                      data.tailscale.serve?.enabled
                        ? 'bg-emerald-500/15 text-emerald-500 dark:text-emerald-400'
                        : 'bg-[#8B5CF6]/15 text-[#8B5CF6]'
                    }`}
                  >
                    <Lock className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-ng-primary">Tailscale Private HTTPS (Serve)</h3>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          data.tailscale.serve?.enabled
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                            : 'glass-well text-ng-muted'
                        }`}
                      >
                        {data.tailscale.serve?.routes?.length ?? 0} Active Route(s)
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-ng-secondary">
                      Serves your server apps over private TLS/HTTPS inside your Tailnet (never public) — unlocks password manager autofill and works from anywhere.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {data.tailscale.serve?.enable_url && (
                    <a
                      href={data.tailscale.serve.enable_url}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> Tailscale Admin
                    </a>
                  )}
                </div>
              </div>

              {/* Quick Service HTTPS Toggles */}
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-ng-muted">
                    Quick HTTPS Service Toggles (Auto-Discovered)
                  </p>
                  {(data.tailscale.serve?.routes ?? []).length > 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleClearTailscaleServe}
                      className="text-[11px] font-semibold text-[#FF2A85] hover:underline disabled:opacity-50"
                    >
                      Clear All Routes
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {(data.tailscale.discoverable_services ?? []).map((svc) => (
                    <button
                      key={`${svc.id}-${svc.local_port}`}
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        handleToggleTailscaleServe(
                          !svc.active,
                          svc.local_port,
                          svc.active ? svc.active_https_port : svc.suggested_https_port
                        )
                      }
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                        svc.active
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-200'
                          : 'btn-glass text-ng-secondary'
                      }`}
                    >
                      <span className={`h-2 w-2 rounded-full ${svc.active ? 'bg-emerald-400 shadow-[0_0_6px_#10B981]' : 'bg-slate-400'}`} />
                      <AppIcon name={svc.name} size="sm" />
                      {svc.name}
                      <span className="font-mono text-[10px] opacity-70">
                        :{svc.active ? svc.active_https_port : svc.suggested_https_port}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Active HTTPS Routes List */}
              {(data.tailscale.serve?.routes ?? []).length > 0 && (
                <div className="glass-well divide-y divide-ng overflow-hidden rounded-xl text-xs">
                  {(data.tailscale.serve?.routes ?? []).map((r) => {
                    const extPort = Number(r.https_port || r.host_port.split(':').pop() || 443);
                    const href = r.url || data.tailscale.serve?.https_url || '#';
                    return (
                      <div key={`${r.host_port}-${r.path}`} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          {r.service_name && (
                            <span className="inline-flex items-center gap-1.5 rounded-md bg-[#8B5CF6]/15 px-2 py-0.5 text-[11px] font-semibold text-[#8B5CF6] dark:text-violet-300">
                              <AppIcon name={r.service_name} size="sm" />
                              {r.service_name}
                            </span>
                          )}
                          <a
                            href={href}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 font-mono font-medium text-emerald-600 hover:underline dark:text-emerald-300"
                          >
                            {href} <ExternalLink className="h-3 w-3" />
                          </a>
                          <span className="font-mono text-[11px] text-ng-muted">→ {r.target}</span>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleToggleTailscaleServe(false, extPort, extPort)}
                          className="rounded-lg p-1.5 text-ng-muted hover:bg-[#FF2A85]/15 hover:text-[#FF2A85]"
                          title="Remove HTTPS route"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Custom Port Form */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const lp = Number(customServeLocalPort);
                  const hp = Number(customServeHttpsPort || customServeLocalPort);
                  if (!lp || !hp) return;
                  handleToggleTailscaleServe(true, lp, hp);
                  setCustomServeHttpsPort('');
                  setCustomServeLocalPort('');
                }}
                className="flex flex-wrap items-center gap-2 pt-1"
              >
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={customServeLocalPort}
                  onChange={(e) => setCustomServeLocalPort(e.target.value)}
                  placeholder="Local port (e.g. 8000)"
                  className="glass-input w-40 rounded-xl px-3 py-1.5 font-mono text-xs"
                />
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={customServeHttpsPort}
                  onChange={(e) => setCustomServeHttpsPort(e.target.value)}
                  placeholder="HTTPS port (optional)"
                  className="glass-input w-44 rounded-xl px-3 py-1.5 font-mono text-xs"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="btn-neon rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                >
                  Add HTTPS Route
                </button>
              </form>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <form onSubmit={handleSaveTailscale} className="glass-panel space-y-3 rounded-2xl p-5">
                <div className="mb-2 flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-ng-primary">Tailscale Node & Security Settings</h3>
                    <p className="font-mono text-xs text-ng-muted">
                      IPs: {(data.tailscale.tailscale_ips ?? []).join(' · ')}
                    </p>
                  </div>
                  <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
                    {data.tailscale.backend_state}
                  </span>
                </div>

                {[
                  { key: 'WantRunning', label: 'Tailscale Connected', desc: 'Keep this server online and connected to your Tailnet' },
                  { key: 'RunSSH', label: 'Tailscale SSH', desc: 'Allow authenticated SSH connections over your Tailnet without SSH keys' },
                  { key: 'RunWebClient', label: 'Tailscale Web Client', desc: 'Serve Tailscale’s built-in node management UI on port 5252' },
                  { key: 'ShieldsUp', label: 'Shields Up', desc: 'Block all incoming connections from other Tailscale devices' },
                  { key: 'CorpDNS', label: 'MagicDNS', desc: 'Resolve devices by hostname across your Tailnet' },
                  { key: 'RouteAll', label: 'Accept Subnet Routes', desc: 'Accept advertised subnet routes from other Tailscale nodes' },
                  { key: 'AdvertiseExitNode', label: 'Advertise as Exit Node', desc: 'Let your phone or laptop route all internet traffic through your home network' },
                  { key: 'ExitNodeAllowLANAccess', label: 'Exit Node LAN Access', desc: 'Keep local LAN access while routing through an exit node' },
                  { key: 'NoSNAT', label: 'Disable Subnet NAT (NoSNAT)', desc: 'Preserve original Tailscale client IPs when routing to LAN subnets' },
                  { key: 'AutoUpdateApply', label: 'Auto-Apply Tailscale Updates', desc: 'Automatically install Tailscale security updates on this server' },
                ].map((item) => {
                  const checked = Boolean(tsPrefs[item.key as keyof typeof tsPrefs]);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() =>
                        setTsPrefs((prev) => ({ ...prev, [item.key]: !checked }))
                      }
                      className="glass-well flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left text-xs transition hover:border-[#8B5CF6]/40"
                    >
                      <div>
                        <p className="font-semibold text-ng-primary">{item.label}</p>
                        <p className="text-[11px] text-ng-muted">{item.desc}</p>
                      </div>
                      <span className="neon-switch" data-checked={checked}>
                        <span className="neon-switch-thumb" />
                      </span>
                    </button>
                  );
                })}

                <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-ng-secondary">
                      Advertised Subnet Routes (CIDRs)
                    </label>
                    <input
                      value={tsPrefs.SubnetRoutesText}
                      onChange={(e) => setTsPrefs((prev) => ({ ...prev, SubnetRoutesText: e.target.value }))}
                      placeholder="192.168.1.0/24"
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-ng-secondary">
                      Custom Hostname (optional)
                    </label>
                    <input
                      value={tsPrefs.Hostname}
                      onChange={(e) => setTsPrefs((prev) => ({ ...prev, Hostname: e.target.value }))}
                      placeholder={data.tailscale.hostname || 'nighthawk'}
                      className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                    />
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" /> Save Tailscale Settings
                  </button>
                </div>
              </form>

              <div className="glass-panel rounded-2xl p-5">
                <h3 className="mb-3 text-sm font-semibold text-ng-primary">
                  Tailnet Peers ({data.tailscale.peers?.length ?? data.tailscale.peer_count ?? 0})
                </h3>
                <div className="glass-well divide-y divide-ng overflow-hidden rounded-xl text-xs">
                  {(data.tailscale.peers ?? []).length === 0 ? (
                    <div className="p-6 text-center text-ng-muted">No peers found on your Tailnet.</div>
                  ) : (
                    (data.tailscale.peers ?? []).map((peer) => (
                      <div key={peer.dns_name || peer.hostname} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`h-2 w-2 rounded-full ${peer.online ? 'bg-emerald-400 shadow-[0_0_6px_#10B981]' : 'bg-slate-400'}`} />
                            <span className="truncate font-semibold text-ng-primary">{peer.hostname}</span>
                            {peer.is_self && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-300">
                                This Server
                              </span>
                            )}
                            {peer.owner && (
                              <span className="rounded bg-[#8B5CF6]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#8B5CF6] dark:text-violet-300">
                                {peer.owner}
                              </span>
                            )}
                            {peer.os && <span className="text-[10px] uppercase text-ng-muted">{peer.os}</span>}
                          </div>
                          <p className="truncate pl-4 font-mono text-[11px] text-ng-muted">{peer.ip}</p>
                        </div>
                        <span className="glass-well shrink-0 rounded-md px-2 py-0.5 text-[10px] font-medium text-ng-secondary">
                          {peer.online ? 'Online' : 'Offline'}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            {/* Tailscale Access Controls (ACLs) Builder & Live Sync */}
            <div className="glass-panel space-y-4 rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500 dark:text-amber-400">
                    <Shield className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-ng-primary">Tailscale Access Controls (ACLs)</h3>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          data.tailscale.acl_info?.api_key_configured
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                            : 'glass-well text-ng-muted'
                        }`}
                      >
                        {data.tailscale.acl_info?.api_key_configured ? 'API Sync Connected' : 'Policy Builder Mode'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-ng-secondary">
                      Lock down what non-admin Tailnet members can reach on <span className="font-mono font-semibold text-ng-primary">{data.tailscale.acl_info?.server_ip || 'nighthawk'}</span> (blocks SSH, Portainer, qBittorrent, and *arr apps for guests/family).
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {data.tailscale.acl_info?.acl_console_url && (
                    <a
                      href={data.tailscale.acl_info.acl_console_url}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> Open Tailscale ACLs
                    </a>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Left: Visual Rule Builder */}
                <div className="glass-well space-y-3 rounded-xl p-4 text-xs">
                  <div>
                    <p className="font-semibold text-ng-primary">1. Admin (Full Access *:*)</p>
                    <p className="mt-1 font-mono text-[11px] text-emerald-600 dark:text-emerald-300">
                      {data.tailscale.acl_info?.admin_login || 'Current Tailnet Admin'}
                    </p>
                  </div>

                  <div>
                    <p className="mb-1.5 font-semibold text-ng-primary">2. Restricted Members (Family / Guests)</p>
                    <div className="flex flex-wrap gap-1.5">
                      {(data.tailscale.acl_info?.owners ?? [])
                        .filter((o) => o.login_name && o.login_name !== data.tailscale.acl_info?.admin_login)
                        .map((o) => {
                          const selected = aclMemberLogins.includes(o.login_name);
                          return (
                            <button
                              key={o.login_name}
                              type="button"
                              onClick={() => {
                                const next = selected
                                  ? aclMemberLogins.filter((m) => m !== o.login_name)
                                  : [...aclMemberLogins, o.login_name];
                                setAclMemberLogins(next);
                                rebuildAclFromBuilder(next, aclAllowedPorts);
                              }}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                                selected
                                  ? 'border-[#8B5CF6]/55 bg-[#8B5CF6]/18 text-[#8B5CF6] dark:text-violet-200'
                                  : 'btn-glass text-ng-muted'
                              }`}
                            >
                              {o.display_name} ({o.devices.length} device{o.devices.length === 1 ? '' : 's'})
                            </button>
                          );
                        })}
                      {(data.tailscale.acl_info?.owners ?? []).filter(
                        (o) => o.login_name && o.login_name !== data.tailscale.acl_info?.admin_login
                      ).length === 0 && (
                        <span className="text-[11px] text-ng-muted">
                          No other Tailnet users detected yet (invite someone in Tailscale Admin to restrict them here).
                        </span>
                      )}
                    </div>
                  </div>

                  <div>
                    <p className="mb-1.5 font-semibold text-ng-primary">3. Allowed Services for Restricted Members</p>
                    <div className="flex flex-wrap gap-1.5">
                      {(data.tailscale.discoverable_services ?? []).map((svc) => {
                        const portStr = String(svc.active ? svc.active_https_port : svc.suggested_https_port);
                        const allowed = aclAllowedPorts.includes(portStr);
                        return (
                          <button
                            key={`acl-${svc.id}-${portStr}`}
                            type="button"
                            onClick={() => {
                              const next = allowed
                                ? aclAllowedPorts.filter((p) => p !== portStr)
                                : [...aclAllowedPorts, portStr];
                              setAclAllowedPorts(next);
                              rebuildAclFromBuilder(aclMemberLogins, next);
                            }}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                              allowed
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-200'
                                : 'btn-glass text-ng-muted'
                            }`}
                          >
                            {svc.name}
                            <span className="font-mono text-[10px] opacity-75">:{portStr}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Optional Tailscale API Key for Direct Push */}
                  <form onSubmit={handleSaveTsApiKey} className="space-y-2 border-t border-ng-subtle pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <label className="font-semibold text-ng-primary">Optional: Tailscale API Key (Live Sync)</label>
                      {data.tailscale.acl_info?.keys_console_url && (
                        <a
                          href={data.tailscale.acl_info.keys_console_url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] font-medium text-[#8B5CF6] hover:underline dark:text-[#00F0FF]"
                        >
                          Generate Key →
                        </a>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="password"
                        value={tsApiKeyInput}
                        onChange={(e) => setTsApiKeyInput(e.target.value)}
                        placeholder={
                          data.tailscale.acl_info?.api_key_configured
                            ? 'API key saved (paste new key or leave blank to clear)'
                            : 'tskey-api-...'
                        }
                        className="glass-input min-w-0 flex-1 rounded-xl px-3 py-1.5 font-mono text-xs"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="btn-glass rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                      >
                        {tsApiKeyInput.trim() ? 'Save Key' : data.tailscale.acl_info?.api_key_configured ? 'Clear' : 'Save'}
                      </button>
                    </div>
                  </form>
                </div>

                {/* Right: Generated / Live policy.hujson */}
                <div className="flex flex-col space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono font-semibold text-ng-primary">policy.hujson</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => rebuildAclFromBuilder()}
                        className="btn-glass rounded-lg px-2.5 py-1 text-[11px] font-medium"
                      >
                        Regenerate
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(aclPolicyText);
                          setAclCopied(true);
                          setTimeout(() => setAclCopied(false), 2000);
                        }}
                        className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium"
                      >
                        {aclCopied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                        {aclCopied ? 'Copied' : 'Copy'}
                      </button>
                      {data.tailscale.acl_info?.api_key_configured && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={handleFetchAcl}
                            className="btn-glass rounded-lg px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
                          >
                            Fetch Live
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={handleApplyAcl}
                            className="btn-neon rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
                          >
                            Apply to Tailnet
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <textarea
                    rows={14}
                    value={aclPolicyText}
                    onChange={(e) => setAclPolicyText(e.target.value)}
                    spellCheck={false}
                    className="terminal-glass w-full flex-1 rounded-xl p-3 text-[11px] leading-relaxed focus:border-[#8B5CF6] focus:outline-none"
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ---------------- SUB-PAGE: AGENT HARDENING ----------------
  if (page === 'agent' && data) {
    return (
      <div className="space-y-5">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setPage('overview')}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> VPN & Security
          </button>
          <div>
            <h2 className="text-lg font-bold tracking-tight text-ng-primary">Agent Access & Hardening</h2>
            <p className="text-xs text-ng-secondary">Control pairing policy and API authentication</p>
          </div>
        </div>

        <div className="glass-panel space-y-3 rounded-2xl p-5 text-xs">
          <div className="glass-well flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
            <div>
              <p className="text-sm font-semibold text-ng-primary">1-Click LAN Auto-Pairing</p>
              <p className="mt-0.5 text-ng-secondary">
                When enabled, devices on your network can pair automatically with just the server URL. Lock this after pairing your devices for maximum security.
              </p>
            </div>
            <button
              disabled={busy}
              onClick={handleToggleAutoPair}
              className={`rounded-xl border px-4 py-2 text-xs font-semibold transition ${
                data.agent_security.auto_pair
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-300'
                  : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300'
              }`}
            >
              {data.agent_security.auto_pair ? 'Enabled — Click to Lock Down' : 'Locked (Strict API Key Required)'}
            </button>
          </div>

          <div className="glass-well flex items-center justify-between rounded-xl p-4">
            <div>
              <p className="text-sm font-semibold text-ng-primary">Bearer API Key Authentication</p>
              <p className="mt-0.5 text-ng-secondary">All API endpoints and WebSocket streams require a valid token.</p>
            </div>
            <span className="rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3 py-1 font-mono font-semibold text-emerald-600 dark:text-emerald-300">Active</span>
          </div>
        </div>

        {/* User Accounts Management */}
        <div className="glass-panel space-y-4 rounded-2xl p-5 text-xs">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
            <h3 className="text-sm font-semibold text-ng-primary">User Accounts ({users.length})</h3>
          </div>

          <div className="glass-well divide-y divide-ng overflow-hidden rounded-xl">
            {users.length === 0 ? (
              <div className="p-4 text-center text-ng-muted">No user accounts loaded.</div>
            ) : (
              users.map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-ng-primary">{u.username}</span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        u.role === 'admin'
                          ? 'bg-[#8B5CF6]/18 text-[#8B5CF6] dark:text-violet-300'
                          : 'glass-well text-ng-muted'
                      }`}
                    >
                      {u.role}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {resettingUserId === u.id ? (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          setBusy(true);
                          try {
                            await client.adminResetPassword(u.id, resetPwValue);
                            onActionResult({
                              ok: true,
                              module: 'auth',
                              action: 'reset_password',
                              message: `Password reset for '${u.username}' (other sessions signed out).`,
                              data: {},
                            });
                            setResettingUserId(null);
                            setResetPwValue('');
                          } catch (err) {
                            onActionResult({
                              ok: false,
                              module: 'auth',
                              action: 'reset_password',
                              message: err instanceof Error ? err.message : 'Failed to reset password',
                              data: {},
                            });
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="flex items-center gap-1.5"
                      >
                        <input
                          required
                          type="password"
                          autoComplete="new-password"
                          value={resetPwValue}
                          onChange={(e) => setResetPwValue(e.target.value)}
                          placeholder="New password (8+)"
                          className="glass-input w-36 rounded-lg px-2.5 py-1 text-xs"
                        />
                        <button
                          type="submit"
                          disabled={busy}
                          className="btn-neon rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setResettingUserId(null);
                            setResetPwValue('');
                          }}
                          className="btn-glass rounded-lg px-2 py-1 text-[11px]"
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        title={`Reset password for ${u.username}`}
                        onClick={() => {
                          setResettingUserId(u.id);
                          setResetPwValue('');
                        }}
                        className="rounded-lg p-1.5 text-ng-muted hover:bg-[#8B5CF6]/15 hover:text-[#8B5CF6] dark:hover:text-[#00F0FF]"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      disabled={busy}
                      title={`Delete ${u.username}`}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await client.deleteUser(u.id);
                          onActionResult({
                            ok: true,
                            module: 'auth',
                            action: 'delete_user',
                            message: `Deleted user '${u.username}'.`,
                            data: {},
                          });
                          setUsers(await client.listUsers());
                        } catch (err) {
                          onActionResult({
                            ok: false,
                            module: 'auth',
                            action: 'delete_user',
                            message: err instanceof Error ? err.message : 'Failed to delete user',
                            data: {},
                          });
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="rounded-lg p-1.5 text-ng-muted hover:bg-[#FF2A85]/15 hover:text-[#FF2A85]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <form
            method="post"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await client.createUser(newUsername, newPassword, newRole);
                onActionResult({
                  ok: true,
                  module: 'auth',
                  action: 'create_user',
                  message: `Created ${newRole} account '${newUsername}'.`,
                  data: {},
                });
                setNewUsername('');
                setNewPassword('');
                setUsers(await client.listUsers());
              } catch (err) {
                onActionResult({
                  ok: false,
                  module: 'auth',
                  action: 'create_user',
                  message: err instanceof Error ? err.message : 'Failed to create user',
                  data: {},
                });
              } finally {
                setBusy(false);
              }
            }}
            className="grid grid-cols-1 gap-2.5 pt-2 sm:grid-cols-4"
          >
            <input
              required
              name="new-username"
              autoComplete="username"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              placeholder="New username"
              className="glass-input rounded-xl px-3 py-2 text-xs"
            />
            <input
              required
              name="new-password"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Password (8+ chars)"
              className="glass-input rounded-xl px-3 py-2 text-xs"
            />
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as 'user' | 'admin')}
              className="glass-input rounded-xl px-3 py-2 text-xs"
            >
              <option value="user">User (View + Music)</option>
              <option value="admin">Admin (Full Control)</option>
            </select>
            <button
              type="submit"
              disabled={busy}
              className="btn-neon inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold disabled:opacity-50"
            >
              <UserPlus className="h-3.5 w-3.5" /> Add Account
            </button>
          </form>
        </div>

        {/* Change My Password */}
        <div className="glass-panel space-y-4 rounded-2xl p-5">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-emerald-500 dark:text-emerald-400" />
            <div>
              <h3 className="text-sm font-semibold text-ng-primary">Change My Password</h3>
              <p className="text-xs text-ng-secondary">
                Updates your password and signs out all other devices/sessions.
              </p>
            </div>
          </div>

          <form
            method="post"
            onSubmit={async (e) => {
              e.preventDefault();
              if (nextPw.length < 8) {
                onActionResult({
                  ok: false,
                  module: 'auth',
                  action: 'change_password',
                  message: 'New password must be at least 8 characters.',
                  data: {},
                });
                return;
              }
              if (nextPw !== confirmNextPw) {
                onActionResult({
                  ok: false,
                  module: 'auth',
                  action: 'change_password',
                  message: 'New passwords do not match.',
                  data: {},
                });
                return;
              }
              setBusy(true);
              try {
                await client.changePassword(curPw, nextPw);
                onActionResult({
                  ok: true,
                  module: 'auth',
                  action: 'change_password',
                  message: 'Password updated! All other sessions have been signed out.',
                  data: {},
                });
                setCurPw('');
                setNextPw('');
                setConfirmNextPw('');
              } catch (err) {
                onActionResult({
                  ok: false,
                  module: 'auth',
                  action: 'change_password',
                  message: err instanceof Error ? err.message : 'Failed to change password',
                  data: {},
                });
              } finally {
                setBusy(false);
              }
            }}
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-4"
          >
            <input
              required
              name="current-password"
              type="password"
              autoComplete="current-password"
              value={curPw}
              onChange={(e) => setCurPw(e.target.value)}
              placeholder="Current password"
              className="glass-input rounded-xl px-3 py-2 text-xs"
            />
            <input
              required
              name="new-password"
              type="password"
              autoComplete="new-password"
              value={nextPw}
              onChange={(e) => setNextPw(e.target.value)}
              placeholder="New password (8+ chars)"
              className="glass-input rounded-xl px-3 py-2 text-xs"
            />
            <input
              required
              name="confirm-new-password"
              type="password"
              autoComplete="new-password"
              value={confirmNextPw}
              onChange={(e) => setConfirmNextPw(e.target.value)}
              placeholder="Confirm new password"
              className="glass-input rounded-xl px-3 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={busy}
              className="btn-neon-emerald inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" /> Update Password
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ---------------- SUB-PAGE: EXPOSED PORTS ----------------
  if (page === 'ports' && data) {
    const isLocalhostOnly = (ip: string) => ip === '127.0.0.1' || ip === '::1';
    const filteredPorts = data.exposed_ports.filter((ep) => {
      if (portFilter === 'vpn' && !ep.via_vpn) return false;
      if (portFilter === 'tailscale' && !isLocalhostOnly(ep.host_ip)) return false;
      if (portFilter === 'lan' && (ep.via_vpn || isLocalhostOnly(ep.host_ip))) return false;
      const q = portSearch.trim().toLowerCase();
      if (!q) return true;
      return ep.container.toLowerCase().includes(q) || ep.host_port.includes(q);
    });

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setPage('overview')}
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> VPN & Security
            </button>
            <div>
              <h2 className="text-lg font-bold tracking-tight text-ng-primary">Exposed Host Ports Audit</h2>
              <p className="text-xs text-ng-secondary">{filteredPorts.length} port binding(s)</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-ng-muted" />
              <input
                value={portSearch}
                onChange={(e) => setPortSearch(e.target.value)}
                placeholder="Filter container or port..."
                className="glass-input w-48 rounded-xl py-1.5 pl-8 pr-3 text-xs"
              />
            </div>
            <div className="glass-well flex rounded-xl p-1 text-xs">
              {(['all', 'tailscale', 'lan', 'vpn'] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setPortFilter(f)}
                  className={`rounded-lg px-2.5 py-1 font-semibold uppercase transition ${
                    portFilter === f ? 'btn-neon' : 'text-ng-muted hover:text-ng-primary'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="glass-panel divide-y divide-ng overflow-hidden rounded-2xl text-xs">
          {filteredPorts.map((ep, idx) => {
            const localhostOnly = isLocalhostOnly(ep.host_ip);
            return (
              <div key={`${ep.container}-${ep.host_port}-${idx}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <span className="font-semibold text-ng-primary">{ep.container}</span>
                  <span className="ml-3 font-mono text-ng-muted">
                    {ep.host_ip}:{ep.host_port} → {ep.container_port}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {ep.via_vpn && (
                    <span className="rounded-md bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
                      VPN Routed
                    </span>
                  )}
                  <span
                    className={`rounded-md px-2.5 py-0.5 text-[11px] font-semibold ${
                      localhostOnly
                        ? 'bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-violet-300'
                        : 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                    }`}
                  >
                    {localhostOnly ? 'Tailscale-Only (Localhost)' : 'LAN Open'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // ---------------- SUB-PAGE: SERVICE REACHABILITY ----------------
  if (page === 'checks' && data) {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setPage('overview')}
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> VPN & Security
            </button>
            <div>
              <h2 className="text-lg font-bold tracking-tight text-ng-primary">Service Reachability Checks</h2>
              <p className="text-xs text-ng-secondary">
                {data.checks.filter((c) => c.ok).length} of {data.checks.length} healthy
              </p>
            </div>
          </div>
          <button
            onClick={load}
            disabled={loading}
            className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Re-run Checks
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {data.checks.map((c) => (
            <div
              key={c.id}
              className={`glass-panel overflow-hidden rounded-2xl p-4 ${
                c.ok ? 'border-emerald-500/35' : 'border-[#FF2A85]/40'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  {c.ok ? (
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500 dark:text-emerald-400" />
                  ) : (
                    <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-[#FF2A85]" />
                  )}
                  <div className="min-w-0 flex-1">
                    <h4 className="truncate text-sm font-semibold text-ng-primary">{c.name}</h4>
                    <p className="mt-0.5 break-words text-xs text-ng-secondary">{c.detail}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[11px] text-ng-muted">
                  <Activity className="h-3 w-3 text-[#8B5CF6] dark:text-[#00F0FF]" />
                  {c.latency_ms !== null ? `${c.latency_ms} ms` : '—'}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // ---------------- OVERVIEW: ALL CLICKABLE CARDS ----------------
  const passingChecks = (data?.checks ?? []).filter((c) => c.ok).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-ng-primary">VPN & Security</h2>
          <p className="text-xs text-ng-secondary">
            Click any card to open its full configuration, logs, and security controls
          </p>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Run Security Scan
        </button>
      </div>

      {!data && loading ? (
        <div className="glass-panel rounded-2xl p-10 text-center text-sm text-ng-secondary">
          Loading VPN & Security overview...
        </div>
      ) : data ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* Card 1: ProtonVPN */}
          <button
            type="button"
            onClick={() => setPage('protonvpn')}
            className="glass-panel glass-panel-hover group flex flex-col justify-between overflow-hidden rounded-2xl p-5 text-left"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                    data.protonvpn.connected
                      ? 'bg-emerald-500/15 text-emerald-500 dark:text-emerald-400'
                      : 'bg-[#FF2A85]/15 text-[#FF2A85]'
                  }`}
                >
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-ng-primary">ProtonVPN (Gluetun Killswitch)</h3>
                  <p className="mt-0.5 text-xs text-ng-secondary">
                    {data.protonvpn.detail || data.protonvpn.state}
                  </p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-ng-muted transition group-hover:translate-x-0.5 group-hover:text-ng-primary" />
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-[11px] text-ng-muted">
              <span>{data.protonvpn.routed_containers.length} protected container(s)</span>
              <span>·</span>
              <span>Configure WireGuard, subnets, port forwarding & logs</span>
            </div>
          </button>

          {/* Card 2: Tailscale */}
          <button
            type="button"
            onClick={() => setPage('tailscale')}
            className="glass-panel glass-panel-hover group flex flex-col justify-between overflow-hidden rounded-2xl p-5 text-left"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#8B5CF6]/15 text-[#8B5CF6]">
                  <Network className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-ng-primary">Tailscale Mesh VPN</h3>
                  <p className="mt-0.5 text-xs text-ng-secondary">
                    {data.tailscale.available
                      ? `${data.tailscale.backend_state} · ${data.tailscale.tailscale_ips?.[0] || 'No IP'} · ${data.tailscale.peer_count ?? 0} peers`
                      : 'Socket not connected'}
                  </p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-ng-muted transition group-hover:translate-x-0.5 group-hover:text-ng-primary" />
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-[11px] text-ng-muted">
              <span>{data.tailscale.dns_name?.replace(/\.$/, '') || 'Tailnet'}</span>
              <span>·</span>
              <span>Manage SSH, Shields Up, MagicDNS & peers</span>
            </div>
          </button>

          {/* Card 3: Agent Access & Hardening */}
          <button
            type="button"
            onClick={() => setPage('agent')}
            className="glass-panel glass-panel-hover group flex flex-col justify-between overflow-hidden rounded-2xl p-5 text-left"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500 dark:text-amber-400">
                  <Lock className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-ng-primary">Agent Access & Hardening</h3>
                  <p className="mt-0.5 text-xs text-ng-secondary">
                    Auto-Pairing: {data.agent_security.auto_pair ? 'Open (LAN)' : 'Locked (Strict)'} · API Key Active
                  </p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-ng-muted transition group-hover:translate-x-0.5 group-hover:text-ng-primary" />
            </div>
            <div className="mt-4 text-[11px] text-ng-muted">
              Lock down pairing mode and inspect authentication security
            </div>
          </button>

          {/* Card 4: Exposed Host Ports */}
          <button
            type="button"
            onClick={() => setPage('ports')}
            className="glass-panel glass-panel-hover group flex flex-col justify-between overflow-hidden rounded-2xl p-5 text-left"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#00F0FF]/15 text-sky-600 dark:text-[#00F0FF]">
                  <Globe className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-ng-primary">Exposed Host Ports Audit</h3>
                  <p className="mt-0.5 text-xs text-ng-secondary">
                    {data.exposed_ports.length} bound port(s) across your containers
                  </p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-ng-muted transition group-hover:translate-x-0.5 group-hover:text-ng-primary" />
            </div>
            <div className="mt-4 text-[11px] text-ng-muted">
              Filter by LAN vs VPN-routed bindings and audit open ports
            </div>
          </button>

          {/* Card 5: Service Reachability Checks (Full Width) */}
          <button
            type="button"
            onClick={() => setPage('checks')}
            className="glass-panel glass-panel-hover group flex flex-col justify-between overflow-hidden rounded-2xl p-5 text-left md:col-span-2"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-500 dark:text-emerald-400">
                  <Shield className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-ng-primary">Service Reachability Checks</h3>
                  <p className="mt-0.5 text-xs text-ng-secondary">
                    {passingChecks} of {data.checks.length} services reachable and responding normally
                  </p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-ng-muted transition group-hover:translate-x-0.5 group-hover:text-ng-primary" />
            </div>
          </button>
        </div>
      ) : null}
    </div>
  );
}
