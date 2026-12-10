import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  Info,
  LogOut,
  Monitor,
  Moon,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Server,
  Settings,
  Sparkles,
  Sun,
  Trash2,
  User,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { AgentClient } from '../lib/api';
import { encodeSignInQrPayload } from '../lib/storage';
import type { ResolvedTheme, ThemePreference } from '../lib/theme';
import {
  CURRENT_APP_VERSION,
  detectPlatform,
  installUpdateInApp,
  platformDisplayName,
  type AppUpdateInfo,
} from '../lib/updates';
import type { ActionResult, AuthUser, ServerProfile } from '../types';

export type SettingsSection = 'general' | 'servers' | 'updates' | 'about';

interface SettingsViewProps {
  initialSection?: SettingsSection;
  themePreference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  onSelectTheme: (pref: ThemePreference) => void;
  servers: ServerProfile[];
  activeServerId: string | null;
  wsConnected: boolean;
  onSelectServer: (id: string) => void;
  onPairNewServer: () => void;
  onEditServer: (server: ServerProfile) => void;
  onDeleteServer: (id: string) => void;
  authUser: AuthUser | null;
  client?: AgentClient | null;
  onSignOut?: () => void;
  updateInfo: AppUpdateInfo | null;
  updateError: string | null;
  checkingUpdate: boolean;
  onCheckUpdates: () => Promise<void>;
  onActionResult: (res: ActionResult) => void;
}

export function SettingsView({
  initialSection = 'general',
  themePreference,
  resolvedTheme,
  onSelectTheme,
  servers,
  activeServerId,
  wsConnected,
  onSelectServer,
  onPairNewServer,
  onEditServer,
  onDeleteServer,
  authUser,
  client,
  onSignOut,
  updateInfo,
  updateError,
  checkingUpdate,
  onCheckUpdates,
  onActionResult,
}: SettingsViewProps) {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [installing, setInstalling] = useState(false);
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrCopied, setQrCopied] = useState(false);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    if (section === 'updates' && !updateInfo && !checkingUpdate) {
      void onCheckUpdates();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  const activeServer = servers.find((s) => s.id === activeServerId) ?? null;
  const platformLabel = platformDisplayName(detectPlatform());

  const handleInstallNow = async () => {
    if (!updateInfo) return;
    setInstalling(true);
    try {
      const res = await installUpdateInApp(updateInfo);
      onActionResult({
        ok: res.ok,
        module: 'updates',
        action: 'install',
        message: res.message,
        data: {},
      });
    } finally {
      setInstalling(false);
    }
  };

  const generateQuickSignInQr = async () => {
    if (!client || !activeServer) return;
    setQrLoading(true);
    try {
      const res = await client.createQrToken();
      setQrPayload(encodeSignInQrPayload(activeServer, res.token));
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'auth',
        action: 'qr_token',
        message: err instanceof Error ? err.message : 'Failed to generate QR sign-in token.',
        data: {},
      });
    } finally {
      setQrLoading(false);
    }
  };

  const navItems: { id: SettingsSection; label: string; icon: typeof Sun; badge?: boolean }[] = [
    { id: 'general', label: 'General & Account', icon: Settings },
    { id: 'servers', label: `Servers (${servers.length})`, icon: Server },
    { id: 'updates', label: 'App Updates', icon: Download, badge: Boolean(updateInfo?.hasUpdate) },
    { id: 'about', label: 'About', icon: Info },
  ];

  return (
    <div className="space-y-5">
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
            <Settings className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold tracking-tight text-ng-primary">App Settings</h2>
            <p className="text-xs text-ng-secondary">
              Theme, account, Quick Phone Sign-In QR, servers, and updates
            </p>
          </div>
        </div>
        <span className="glass-well rounded-full px-3 py-1 font-mono text-[11px] text-ng-muted">
          v{CURRENT_APP_VERSION} · {platformLabel}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left Navigation */}
        <div className="glass-panel rounded-2xl p-2.5 lg:col-span-3">
          <div className="flex gap-1.5 overflow-x-auto lg:flex-col lg:overflow-x-visible">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`flex shrink-0 items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left text-xs font-semibold transition ${
                    active ? 'btn-neon' : 'text-ng-secondary hover:bg-[#8B5CF6]/10 hover:text-ng-primary'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </span>
                  {item.badge && (
                    <span className="h-2 w-2 rounded-full bg-[#FF2A85] shadow-[0_0_8px_#FF2A85]" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Panel */}
        <div className="glass-panel rounded-2xl p-5 lg:col-span-9">
          {section === 'general' && (
            <div className="space-y-6">
              <div>
                <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-ng-muted">
                  Appearance & Theme
                </h3>
                <div className="grid grid-cols-3 gap-2.5">
                  {[
                    { id: 'light' as ThemePreference, label: 'Light', icon: Sun },
                    { id: 'dark' as ThemePreference, label: 'Dark', icon: Moon },
                    { id: 'system' as ThemePreference, label: 'System', icon: Monitor },
                  ].map((opt) => {
                    const Icon = opt.icon;
                    const active = themePreference === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onSelectTheme(opt.id)}
                        className={`flex flex-col items-center gap-2 rounded-xl border p-3.5 text-xs font-semibold transition ${
                          active
                            ? 'border-[#8B5CF6]/60 bg-[#8B5CF6]/15 text-ng-primary shadow-[0_0_16px_rgba(139,92,246,0.2)]'
                            : 'glass-well text-ng-secondary hover:text-ng-primary'
                        }`}
                      >
                        <Icon className={`h-4 w-4 ${active ? 'text-[#8B5CF6] dark:text-[#00F0FF]' : ''}`} />
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-[11px] text-ng-muted">
                  Currently rendering <span className="font-semibold text-ng-primary">{resolvedTheme}</span> mode.
                </p>
              </div>

              {authUser && (
                <div>
                  <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-ng-muted">
                    Account & Session
                  </h3>
                  <div className="glass-well flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#8B5CF6]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
                        <User className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="truncate font-bold text-ng-primary">{authUser.username}</p>
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-ng-muted">
                          {authUser.role}
                        </p>
                      </div>
                    </div>
                    {onSignOut && (
                      <button
                        type="button"
                        onClick={onSignOut}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#FF2A85]/35 bg-[#FF2A85]/12 px-3 py-1.5 text-xs font-semibold text-[#FF2A85] hover:bg-[#FF2A85]/20"
                      >
                        <LogOut className="h-3.5 w-3.5" /> Sign Out
                      </button>
                    )}
                  </div>
                </div>
              )}

              {authUser && client && activeServer && (
                <div>
                  <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-ng-muted">
                    Quick Phone Sign-In (QR Code)
                  </h3>
                  <div className="glass-well rounded-xl p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-ng-primary">
                          Sign in on your phone without typing
                        </p>
                        <p className="mt-0.5 text-[11px] text-ng-muted">
                          Single-use, expires in 5 minutes. Pairs & signs in as {authUser.username}.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={qrLoading}
                        onClick={generateQuickSignInQr}
                        className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        {qrLoading ? 'Generating...' : qrPayload ? 'Regenerate QR' : 'Show Sign-In QR'}
                      </button>
                    </div>

                    {qrPayload && (
                      <div className="mt-4 flex flex-col items-center gap-3 border-t border-ng-subtle pt-4">
                        <div className="rounded-2xl bg-white p-3 shadow-md">
                          <QRCodeSVG value={qrPayload} size={192} />
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              await navigator.clipboard.writeText(qrPayload);
                              setQrCopied(true);
                              setTimeout(() => setQrCopied(false), 1800);
                            }}
                            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                          >
                            {qrCopied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                            {qrCopied ? 'Copied Link' : 'Copy Sign-In Link'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setQrPayload(null)}
                            className="btn-glass rounded-xl px-3 py-1.5 text-xs font-semibold text-ng-muted"
                          >
                            Hide
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {section === 'servers' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  {wsConnected ? (
                    <>
                      <Wifi className="h-4 w-4 text-emerald-500 dark:text-emerald-400" />
                      <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                        Live Telemetry Connected
                      </span>
                    </>
                  ) : (
                    <>
                      <WifiOff className="h-4 w-4 text-ng-muted" />
                      <span className="text-ng-muted">Telemetry Offline</span>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={onPairNewServer}
                  className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" /> Pair New Server
                </button>
              </div>

              <div className="space-y-2.5">
                {servers.map((s) => {
                  const isActive = s.id === activeServerId;
                  return (
                    <div
                      key={s.id}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 transition ${
                        isActive ? 'border-[#8B5CF6]/55 bg-[#8B5CF6]/12' : 'glass-well'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectServer(s.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-bold text-ng-primary">{s.name}</span>
                          {isActive && (
                            <span className="rounded-full bg-[#00F0FF]/20 px-2 py-0.5 text-[10px] font-bold text-[#0284C7] dark:text-[#00F0FF]">
                              ACTIVE
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-ng-muted">{s.url}</p>
                      </button>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {s.url !== 'demo://local' && (
                          <button
                            type="button"
                            onClick={() => onEditServer(s)}
                            className="btn-glass rounded-lg p-2 text-ng-secondary hover:text-ng-primary"
                            title="Edit Server"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onDeleteServer(s.id)}
                          className="rounded-lg border border-[#FF2A85]/35 bg-[#FF2A85]/10 p-2 text-[#FF2A85] hover:bg-[#FF2A85]/20"
                          title="Remove Server"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {servers.length === 0 && (
                  <p className="py-6 text-center text-xs text-ng-muted">
                    No servers paired yet. Click Pair New Server above.
                  </p>
                )}
              </div>
            </div>
          )}

          {section === 'updates' && (
            <div className="space-y-4">
              <div className="glass-well flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
                <div>
                  <span className="text-[11px] font-medium uppercase tracking-wider text-ng-muted">
                    Installed Version ({platformLabel})
                  </span>
                  <p className="mt-0.5 font-mono text-base font-bold text-ng-primary">
                    v{CURRENT_APP_VERSION}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={checkingUpdate}
                  onClick={() => void onCheckUpdates()}
                  className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                  {checkingUpdate ? 'Checking...' : 'Check for Updates'}
                </button>
              </div>

              {updateError && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-300">
                  {updateError}
                </div>
              )}

              {updateInfo && (
                <div className="glass-well rounded-xl p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {updateInfo.hasUpdate ? (
                        <Sparkles className="h-4 w-4 text-[#00F0FF]" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      )}
                      <h4 className="text-sm font-bold text-ng-primary">
                        {updateInfo.hasUpdate
                          ? `New Version Available: v${updateInfo.latestVersion}`
                          : `You're Up to Date (v${updateInfo.latestVersion})`}
                      </h4>
                    </div>
                    {updateInfo.publishedAt && (
                      <span className="font-mono text-[10px] text-ng-muted">
                        {new Date(updateInfo.publishedAt).toLocaleDateString()}
                      </span>
                    )}
                  </div>

                  <div className="mt-3 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl border border-ng-subtle bg-black/20 p-3 text-xs leading-relaxed text-ng-secondary">
                    {updateInfo.releaseNotes}
                  </div>

                  {updateInfo.assetName && (
                    <p className="mt-2.5 truncate font-mono text-[11px] text-ng-muted">
                      Package: {updateInfo.assetName}
                    </p>
                  )}

                  {updateInfo.hasUpdate && (
                    <button
                      type="button"
                      disabled={installing}
                      onClick={handleInstallNow}
                      className="btn-neon mt-3.5 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold disabled:opacity-50"
                    >
                      <Download className={`h-4 w-4 ${installing ? 'animate-bounce' : ''}`} />
                      {installing
                        ? `Downloading & Installing v${updateInfo.latestVersion}...`
                        : `Update Now to v${updateInfo.latestVersion}`}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {section === 'about' && (
            <div className="space-y-3 text-xs">
              <div className="glass-well space-y-2 rounded-xl p-4">
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">Application</span>
                  <span className="font-semibold text-ng-primary">Power of Simple</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">Version</span>
                  <span className="font-mono font-semibold text-ng-primary">v{CURRENT_APP_VERSION}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">Platform</span>
                  <span className="font-semibold text-ng-primary">{platformLabel}</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
