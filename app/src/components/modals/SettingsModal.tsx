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
  Sparkles,
  Sun,
  Trash2,
  User,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import { platformFeatures } from '../../lib/platform';
import { encodeSignInQrPayload } from '../../lib/storage';
import type { ResolvedTheme, ThemePreference } from '../../lib/theme';
import { useEscapeKey } from '../../lib/useEscapeKey';
import {
  CURRENT_APP_VERSION,
  detectPlatform,
  installUpdateInApp,
  platformDisplayName,
  type AppUpdateInfo,
} from '../../lib/updates';
import type { ActionResult, AuthUser, ServerProfile } from '../../types';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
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

export type SettingsTab = 'general' | 'servers' | 'updates' | 'about';

export function SettingsModal({
  open,
  initialTab = 'general',
  onClose,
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
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [installing, setInstalling] = useState(false);
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrCopied, setQrCopied] = useState(false);

  const activeServer = servers.find((s) => s.id === activeServerId) ?? null;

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

  useEffect(() => {
    if (open) {
      setTab(initialTab);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (open && tab === 'updates' && !updateInfo && !checkingUpdate) {
      onCheckUpdates();
    }
  }, [open, tab]);

  if (!open) return null;

  const platformLabel = platformDisplayName(detectPlatform());

  const themeOptions: { id: ThemePreference; label: string; desc: string; icon: typeof Sun }[] = [
    {
      id: 'system',
      label: 'Auto (Device)',
      desc: `Follows your device (${resolvedTheme === 'dark' ? 'Dark' : 'Light'})`,
      icon: Monitor,
    },
    {
      id: 'dark',
      label: 'Dark',
      desc: 'Deep Neon Glassmorphic',
      icon: Moon,
    },
    {
      id: 'light',
      label: 'Light',
      desc: 'Luminous Neon Glassmorphic',
      icon: Sun,
    },
  ];

  const canSelfUpdate = platformFeatures.supportsSelfUpdateUI();

  const handleInstallNow = async () => {
    if (!canSelfUpdate || !updateInfo) return;
    setInstalling(true);
    try {
      const res = await installUpdateInApp(updateInfo);
      onActionResult({
        ok: res.ok,
        module: 'app',
        action: 'install_update',
        message: res.message,
        data: {},
      });
    } finally {
      setInstalling(false);
    }
  };

  useEscapeKey(open, onClose);

  const tabs: { id: SettingsTab; label: string; badge?: boolean }[] = [
    { id: 'general', label: 'Appearance' },
    { id: 'servers', label: 'Servers' },
    ...(canSelfUpdate
      ? [{ id: 'updates' as const, label: 'Update App', badge: Boolean(updateInfo?.hasUpdate) }]
      : []),
    { id: 'about', label: 'About' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
      <div className="glass-modal flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-ng-subtle px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <img
              src="/logo.png"
              alt="Power of Simple"
              className="h-9 w-9 shrink-0 rounded-xl shadow-[0_0_14px_rgba(139,92,246,0.45)]"
            />
            <div className="min-w-0">
              <h2 className="truncate text-base font-bold tracking-tight text-ng-primary">
                App Settings
              </h2>
              <p className="font-mono text-[11px] text-ng-muted">
                Power of Simple v{CURRENT_APP_VERSION} · {platformLabel}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn-glass rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="border-b border-ng-subtle px-4 py-2.5">
          <div className="glass-well flex gap-1 overflow-x-auto rounded-xl p-1">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`relative flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  tab === t.id ? 'btn-neon' : 'text-ng-secondary hover:text-ng-primary'
                }`}
              >
                {t.label}
                {t.badge && (
                  <span className="h-2 w-2 rounded-full bg-[#FF2A85] shadow-[0_0_6px_#FF2A85]" />
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {/* TAB 1: APPEARANCE & ACCOUNT */}
          {tab === 'general' && (
            <div className="space-y-5">
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-ng-muted">
                  Theme Preference
                </p>
                <div className="space-y-2">
                  {themeOptions.map((opt) => {
                    const Icon = opt.icon;
                    const active = themePreference === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onSelectTheme(opt.id)}
                        className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left transition ${
                          active
                            ? 'border-[#8B5CF6]/60 bg-[#8B5CF6]/15 shadow-[0_0_14px_rgba(139,92,246,0.2)]'
                            : 'glass-well hover:border-[#8B5CF6]/35'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                              active
                                ? 'bg-[#8B5CF6]/25 text-[#8B5CF6] dark:text-[#00F0FF]'
                                : 'glass-well text-ng-muted'
                            }`}
                          >
                            <Icon className="h-4 w-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-ng-primary">{opt.label}</p>
                            <p className="truncate text-[11px] text-ng-muted">{opt.desc}</p>
                          </div>
                        </div>
                        <span
                          className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 ${
                            active
                              ? 'border-[#8B5CF6] bg-[#8B5CF6] shadow-[0_0_8px_#8B5CF6] dark:border-[#00F0FF] dark:bg-[#00F0FF]'
                              : 'border-ng'
                          }`}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              {authUser && (
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-ng-muted">
                    Signed-in Account
                  </p>
                  <div className="glass-well flex items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-xs">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#8B5CF6]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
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
                        onClick={() => {
                          onSignOut();
                          onClose();
                        }}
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
                        className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        {qrLoading ? 'Generating...' : qrPayload ? 'Regenerate QR' : 'Show Sign-In QR'}
                      </button>
                    </div>

                    {qrPayload && (
                      <div className="mt-4 flex flex-col items-center gap-3 border-t border-ng-subtle pt-4">
                        <div className="rounded-2xl bg-white p-3 shadow-md">
                          <QRCodeSVG value={qrPayload} size={184} />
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

          {/* TAB 2: SERVERS & CONNECTION */}
          {tab === 'servers' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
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
                  onClick={() => {
                    onClose();
                    onPairNewServer();
                  }}
                  className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" /> Pair Server
                </button>
              </div>

              {servers.length === 0 ? (
                <div className="glass-well rounded-xl p-6 text-center text-xs text-ng-muted">
                  No servers paired yet. Click <strong>Pair Server</strong> above to connect.
                </div>
              ) : (
                <div className="space-y-2">
                  {servers.map((s) => {
                    const active = s.id === activeServerId;
                    return (
                      <div
                        key={s.id}
                        className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                          active
                            ? 'border-[#8B5CF6]/55 bg-[#8B5CF6]/15'
                            : 'glass-well'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelectServer(s.id);
                            onClose();
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <Server
                            className={`h-4 w-4 shrink-0 ${
                              active ? 'text-[#8B5CF6] dark:text-[#00F0FF]' : 'text-ng-muted'
                            }`}
                          />
                          <div className="min-w-0">
                            <p className="truncate font-bold text-ng-primary">{s.name}</p>
                            <p className="truncate font-mono text-[10px] text-ng-muted">{s.url}</p>
                          </div>
                        </button>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onEditServer(s);
                            }}
                            className="rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
                            title="Edit server"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteServer(s.id)}
                            className="rounded-lg p-1.5 text-ng-muted hover:text-[#FF2A85]"
                            title="Remove server"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: UPDATE APP SCREEN */}
          {canSelfUpdate && tab === 'updates' && (
            <div className="space-y-4">
              <div className="glass-well flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-ng-muted">
                    Installed Version
                  </p>
                  <p className="mt-0.5 font-mono text-lg font-bold text-ng-primary">
                    v{CURRENT_APP_VERSION}
                  </p>
                  <p className="text-[11px] text-ng-secondary">Platform: {platformLabel}</p>
                </div>
                <button
                  type="button"
                  disabled={checkingUpdate}
                  onClick={onCheckUpdates}
                  className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${
                      checkingUpdate ? 'animate-spin' : ''
                    }`}
                  />
                  {checkingUpdate ? 'Checking...' : 'Check for Updates'}
                </button>
              </div>

              {updateError && (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs text-amber-700 dark:text-amber-200">
                  <div className="flex items-start gap-2">
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                    <p>{updateError}</p>
                  </div>
                </div>
              )}

              {updateInfo && (
                <div
                  className={`rounded-2xl border p-4 ${
                    updateInfo.hasUpdate
                      ? 'border-[#8B5CF6]/50 bg-[#8B5CF6]/10 shadow-[0_0_20px_rgba(139,92,246,0.18)]'
                      : 'border-emerald-500/35 bg-emerald-500/10'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {updateInfo.hasUpdate ? (
                        <Sparkles className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4 text-emerald-500 dark:text-emerald-400" />
                      )}
                      <h3 className="text-sm font-bold text-ng-primary">
                        {updateInfo.hasUpdate
                          ? `New Version Available: v${updateInfo.latestVersion}`
                          : `You're Up to Date (v${updateInfo.latestVersion})`}
                      </h3>
                    </div>
                    {updateInfo.publishedAt && (
                      <span className="font-mono text-[10px] text-ng-muted">
                        {new Date(updateInfo.publishedAt).toLocaleDateString()}
                      </span>
                    )}
                  </div>

                  {/* Release Description / What's New */}
                  <div className="glass-well mt-3 max-h-48 overflow-y-auto rounded-xl p-3 text-xs leading-relaxed text-ng-secondary whitespace-pre-wrap">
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

          {/* TAB 4: ABOUT & DIAGNOSTICS */}
          {tab === 'about' && (
            <div className="space-y-3 text-xs">
              <div className="glass-well space-y-2 rounded-xl p-4">
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">App Version</span>
                  <span className="font-mono font-semibold text-ng-primary">v{CURRENT_APP_VERSION}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">Device Platform</span>
                  <span className="font-semibold text-ng-primary">{platformLabel}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">Design Language</span>
                  <span className="font-semibold text-ng-primary">Neon Glassmorphic</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">Paired Servers</span>
                  <span className="font-mono font-semibold text-ng-primary">{servers.length}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  localStorage.removeItem('pos.storage.favorites.v1');
                  onActionResult({
                    ok: true,
                    module: 'app',
                    action: 'clear_cache',
                    message: 'Cleared local UI cache (servers & theme kept).',
                    data: {},
                  });
                }}
                className="btn-glass w-full rounded-xl px-4 py-2.5 text-xs font-semibold"
              >
                Clear Local UI Cache
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
