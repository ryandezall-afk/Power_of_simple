import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  HardDrive,
  LayoutDashboard,
  Loader2,
  LogIn,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  User,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { AgentClient, isUnreachableError, normalizeAgentUrl } from './lib/api';
import { LiveConnectionManager } from './lib/liveConnection';
import { clearWarmState, loadWarmState, patchWarmState } from './lib/viewCache';
import { DemoAgentClient } from './lib/demoClient';
import {
  generateId,
  loadActiveServerId,
  loadLastServerUrl,
  loadServers,
  parsePairingPayload,
  saveActiveServerId,
  saveLastServerUrl,
  saveServers,
} from './lib/storage';
import {
  createDemoServerProfile,
  DEMO_SERVER_URL,
  determineLandingStage,
  exitDemoServerList,
  resolvePostLoginServers,
  type OnboardingMode,
  type WizardStep,
} from './lib/onboarding';
import { useTheme, type ThemePreference } from './lib/theme';
import { applyTextSize, saveTextSize, type TextSizePreference } from './lib/textSize';
import {
  claimQrSignInSession,
  getLinkedServers,
  getProfile,
  getSession,
  handleAuthCallbackFromUrl,
  initPowerOfSimpleEcosystem,
  isEcosystemConfigured,
  onAuthStateChange,
  parseEcosystemQrPayload,
  removeUserServer,
  setCachedEcosystemAccessToken,
  signOut as ecosystemSignOut,
  syncPreferences,
  upsertUserServer,
  type Session as EcosystemSession,
} from './lib/ecosystem';
import { useBackHandler, useEscapeKey } from './lib/useEscapeKey';
import { isNativeTauriApp, platformFeatures } from './lib/platform';
import {
  checkForAppUpdate,
  CURRENT_APP_VERSION,
  getAgentUpdateStatus,
  type AppUpdateInfo,
} from './lib/updates';
import type {
  ActionResult,
  ActivityEvent,
  AuthStatusResponse,
  CapabilitiesResponse,
  DownloadItem,
  OverviewResponse,
  ServerProfile,
} from './types';
import { PairingModal } from './components/modals/PairingModal';
import { ConfirmModal } from './components/ui/ConfirmModal';
import { WelcomeOnboardingView } from './components/views/WelcomeOnboardingView';
import type { SettingsSection } from './components/views/SettingsView';

const SettingsView = lazy(() =>
  import('./components/views/SettingsView').then((m) => ({ default: m.SettingsView }))
);
import { LoginView } from './components/views/LoginView';
import { DashboardView } from './components/views/DashboardView';
import { AppsView } from './components/views/AppsView';
import { StorageView } from './components/views/StorageView';
import { DownloadsView } from './components/views/DownloadsView';
import { SecurityView } from './components/views/SecurityView';

const MODULE_ICONS: Record<string, typeof Box> = {
  apps: Box,
  storage: HardDrive,
  downloads: ArrowDownToLine,
  diagnostics: Shield,
};

const MODULE_SHORT_LABELS: Record<string, string> = {
  overview: 'Home',
  apps: 'Apps',
  storage: 'Storage',
  downloads: 'Queue',
  diagnostics: 'Security',
  settings: 'Settings',
};

export function App() {
  const { preference: themePreference, setPreference: setThemePreferenceLocal, resolvedTheme } = useTheme();
  const [ecosystemSession, setEcosystemSession] = useState<EcosystemSession | null>(null);
  const [sessionBootstrapping, setSessionBootstrapping] = useState<boolean>(() =>
    isEcosystemConfigured()
  );
  const [discoveringServers, setDiscoveringServers] = useState(false);
  const [onboardingStart, setOnboardingStart] = useState<{
    mode: OnboardingMode;
    step: WizardStep;
    nonce: number;
  }>({ mode: 'welcome', step: 1, nonce: 0 });
  const [demoBannerDismissed, setDemoBannerDismissed] = useState(false);
  const [authCallbackState, setAuthCallbackState] = useState<'idle' | 'processing' | 'error'>(() => {
    if (typeof window === 'undefined') return 'idle';
    const { search, hash } = window.location;
    const sp = new URLSearchParams(search);
    const hp = new URLSearchParams(hash.replace(/^#/, ''));
    if (
      sp.has('code') ||
      hp.has('access_token') ||
      sp.has('error_description') ||
      hp.has('error_description') ||
      sp.has('error') ||
      hp.has('error')
    ) {
      return 'processing';
    }
    return 'idle';
  });
  const [authCallbackError, setAuthCallbackError] = useState<string | null>(null);
  const [servers, setServers] = useState<ServerProfile[]>(() => loadServers());
  const [activeId, setActiveId] = useState<string | null>(() => {
    const saved = loadActiveServerId();
    const list = loadServers();
    if (saved && list.some((s) => s.id === saved)) return saved;
    const lastUrl = loadLastServerUrl();
    if (lastUrl) {
      const normalizedLast = normalizeAgentUrl(lastUrl);
      const matched = list.find((s) => s.url !== DEMO_SERVER_URL && normalizeAgentUrl(s.url) === normalizedLast);
      if (matched) return matched.id;
    }
    return list[0]?.id ?? null;
  });

  const initialServer = useMemo(() => {
    const found = servers.find((s) => s.id === activeId) ?? servers[0] ?? null;
    if (!found || found.url === 'demo://local') return null;
    return normalizeAgentUrl(found.url) || found.url.trim().replace(/\/+$/, '');
  }, []);
  const initialWarm = useMemo(() => loadWarmState(initialServer), [initialServer]);

  const [pairingOpen, setPairingOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    () => (initialWarm?.settingsSection as SettingsSection | undefined) ?? 'general'
  );
  const [editingServer, setEditingServer] = useState<ServerProfile | null>(null);
  const [confirmRemoveServer, setConfirmRemoveServer] = useState<ServerProfile | null>(null);
  const [mobileServerMenuOpen, setMobileServerMenuOpen] = useState(false);
  const [authState, setAuthState] = useState<AuthStatusResponse | null>(() => initialWarm?.authState ?? null);
  const [serverClaimStatus, setServerClaimStatus] = useState<{
    claimed: boolean;
    supabase_auth_enabled?: boolean;
    server_name?: string;
  } | null>(null);
  const [claimingServer, setClaimingServer] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [caps, setCaps] = useState<CapabilitiesResponse | null>(() => initialWarm?.caps ?? null);
  const [agentVersion, setAgentVersion] = useState<string | null>(() => initialWarm?.agentVersion ?? null);
  const [connError, setConnError] = useState<string | null>(null);
  const [serverUnreachable, setServerUnreachable] = useState(false);
  const capsRef = useRef(caps);
  capsRef.current = caps;
  const unreachableTimerRef = useRef<number | null>(null);
  const [retryingConnection, setRetryingConnection] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [dataRefreshKey, setDataRefreshKey] = useState(0);
  const [wsConnected, setWsConnected] = useState(false);
  const [liveDownloads, setLiveDownloads] = useState<DownloadItem[] | null>(null);
  const [liveSystem, setLiveSystem] = useState<{
    cpu: OverviewResponse['cpu'];
    memory: OverviewResponse['memory'];
  } | null>(null);
  const [liveEvents, setLiveEvents] = useState<ActivityEvent[]>([]);
  const [activeTab, setActiveTab] = useState<string>(() => initialWarm?.activeTab ?? 'overview');
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const [mountedTabs, setMountedTabs] = useState<string[]>(() => [initialWarm?.activeTab ?? 'overview']);
  const scrollByTabRef = useRef<Record<string, number>>({});
  const prevTabRef = useRef<string>(activeTab);
  const prevWsClientRef = useRef<AgentClient | null>(null);
  const lastAuthUserIdRef = useRef<string | null>(null);
  const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);
  const [toastCopied, setToastCopied] = useState(false);
  const toastTimerRef = useRef<number | null>(null);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const canSelfUpdate = platformFeatures.supportsSelfUpdateUI();

  useBackHandler(activeTab !== 'overview', () => setActiveTab('overview'), {
    escape: false,
    isOverlay: false,
  });
  useEscapeKey(mobileServerMenuOpen, () => setMobileServerMenuOpen(false));

  const openSettings = (initial: SettingsSection = 'general') => {
    setSettingsSection(initial === 'updates' && !canSelfUpdate ? 'general' : initial);
    setActiveTab('settings');
  };

  useEffect(() => {
    if (!canSelfUpdate) return;
    checkForAppUpdate().then(({ info, error }) => {
      if (info) setUpdateInfo(info);
      if (error) setUpdateError(error);
    });
  }, [canSelfUpdate]);

  const handleManualUpdateCheck = async () => {
    if (!canSelfUpdate) return;
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const { info, error } = await checkForAppUpdate();
      if (error) setUpdateError(error);
      if (info) {
        setUpdateInfo(info);
        setUpdateDismissed(false);
      }
    } finally {
      setCheckingUpdate(false);
    }
  };

  const setThemePreference = (pref: ThemePreference) => {
    setThemePreferenceLocal(pref);
    if (ecosystemSession) {
      void syncPreferences({ theme_preference: pref }).catch(() => {});
    }
  };

  useEffect(() => {
    initPowerOfSimpleEcosystem();
    if (!isEcosystemConfigured()) {
      setAuthCallbackState('idle');
      setSessionBootstrapping(false);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        try {
          const cb = await handleAuthCallbackFromUrl();
          if (cancelled) return;
          if (cb.handled) {
            if (cb.error) {
              setAuthCallbackError(cb.error);
              setAuthCallbackState('error');
            } else if (cb.session) {
              setCachedEcosystemAccessToken(cb.session.access_token);
              setEcosystemSession(cb.session);
              setRetryNonce((n) => n + 1);
              setAuthCallbackState('idle');
              showToast({
                ok: true,
                module: 'auth',
                action: 'ecosystem_confirmed',
                message: 'Account confirmed — signed in.',
                data: {},
              });
            } else {
              setAuthCallbackState('idle');
            }
            return;
          }
        } catch (err) {
          if (!cancelled && authCallbackState === 'processing') {
            setAuthCallbackError(
              err instanceof Error ? err.message : 'Unable to complete email confirmation.'
            );
            setAuthCallbackState('error');
            return;
          }
        }

        const session = await getSession().catch(() => null);
        if (cancelled) return;
        setCachedEcosystemAccessToken(session?.access_token ?? null);
        lastAuthUserIdRef.current = session?.user?.id ?? null;
        setEcosystemSession(session);
        setAuthCallbackState('idle');
        if (session) {
          // If WebView storage lost server list during an app update but native store kept lastServerUrl,
          // restore it immediately so returning users reconnect seamlessly without seeing Welcome.
          const persistedLastUrl = loadLastServerUrl();
          if (persistedLastUrl) {
            const normalizedLast = normalizeAgentUrl(persistedLastUrl);
            setServers((prev) => {
              const realPrev = prev.filter((s) => s.url !== DEMO_SERVER_URL);
              if (realPrev.length > 0) return prev;
              const restored: ServerProfile = {
                id: generateId(),
                name: 'Home Server',
                url: normalizedLast,
                apiKey: '',
                createdAt: Date.now(),
              };
              setActiveId(restored.id);
              return [restored];
            });
          }
          setRetryNonce((n) => n + 1);
        }
      } finally {
        if (!cancelled) {
          setSessionBootstrapping(false);
        }
      }
    })();

    const unsubscribe = onAuthStateChange((event, session) => {
      setCachedEcosystemAccessToken(session?.access_token ?? null);
      const nextUserId = session?.user?.id ?? null;
      const prevUserId = lastAuthUserIdRef.current;
      lastAuthUserIdRef.current = nextUserId;
      setEcosystemSession(session);
      // Do NOT trigger a full connection/capabilities reset on routine JWT token refreshes
      // or duplicate INITIAL_SESSION events for the same signed-in user.
      if (event === 'TOKEN_REFRESHED' && nextUserId && nextUserId === prevUserId) {
        return;
      }
      if (event === 'INITIAL_SESSION' && nextUserId === prevUserId) {
        return;
      }
      if (nextUserId !== prevUserId) {
        setRetryNonce((n) => n + 1);
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ecosystemSession) {
      setDiscoveringServers(false);
      return;
    }
    let cancelled = false;

    // 1. Pull shared profile preferences (theme + text size) across apps
    void getProfile()
      .then((profile) => {
        if (cancelled || !profile) return;
        if (
          profile.theme_preference === 'system' ||
          profile.theme_preference === 'light' ||
          profile.theme_preference === 'dark'
        ) {
          setThemePreferenceLocal(profile.theme_preference);
        }
        if (
          profile.text_size === 'system' ||
          profile.text_size === 'small' ||
          profile.text_size === 'default' ||
          profile.text_size === 'large' ||
          profile.text_size === 'xlarge'
        ) {
          applyTextSize(profile.text_size as TextSizePreference);
          saveTextSize(profile.text_size as TextSizePreference);
        }
      })
      .catch(() => {});

    // 2. Discover linked Home Servers from user_servers (and publish local active server if not in cloud yet)
    const hasRealLocal = servers.some((s) => s.url !== DEMO_SERVER_URL);
    if (!hasRealLocal) {
      setDiscoveringServers(true);
    }

    void getLinkedServers()
      .then((remoteServers) => {
        if (cancelled) return;
        const currentReal = servers.find((s) => s.id === activeId && s.url !== DEMO_SERVER_URL);
        if (remoteServers.length > 0) {
          const resolved = resolvePostLoginServers({
            remoteServers,
            localServers: servers,
            activeServerId: activeId,
            lastServerUrl: loadLastServerUrl(),
          });
          const serversChanged =
            resolved.servers.length !== servers.length ||
            resolved.servers.some(
              (s, idx) =>
                s.id !== servers[idx]?.id ||
                s.url !== servers[idx]?.url ||
                s.name !== servers[idx]?.name ||
                s.apiKey !== servers[idx]?.apiKey
            );
          if (serversChanged) {
            setServers(resolved.servers);
          }
          if (resolved.activeServerId && resolved.activeServerId !== activeId) {
            setActiveId(resolved.activeServerId);
          }
          if (resolved.activeServer) {
            saveLastServerUrl(resolved.activeServer.url);
          }
          // If the user is already connected to a real local server not yet in user_servers, link it too
          if (currentReal) {
            const cleanLocal = normalizeAgentUrl(currentReal.url);
            const alreadyLinked = remoteServers.some(
              (r) => normalizeAgentUrl(r.server_url) === cleanLocal
            );
            if (!alreadyLinked) {
              void upsertUserServer({
                server_name: currentReal.name,
                server_url: cleanLocal,
                is_primary: true,
              }).catch(() => {});
            }
          }
        } else if (currentReal) {
          void upsertUserServer({
            server_name: currentReal.name,
            server_url: normalizeAgentUrl(currentReal.url),
            is_primary: true,
          }).catch(() => {});
        } else {
          // Account has no linked servers yet — route straight to Step 2 of the guided setup wizard
          setOnboardingStart((prev) => ({ mode: 'wizard', step: 2, nonce: prev.nonce + 1 }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setDiscoveringServers(false);
        }
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ecosystemSession?.user?.id]);

  const activeServer = useMemo(
    () => servers.find((s) => s.id === activeId) ?? null,
    [servers, activeId]
  );

  const isDemo = activeServer?.url === 'demo://local';

  const activeServerUrl = activeServer?.url ?? null;
  const activeServerApiKey = activeServer?.apiKey ?? '';

  const client = useMemo(() => {
    if (!activeServerUrl) return null;
    return isDemo
      ? (new DemoAgentClient() as unknown as AgentClient)
      : new AgentClient({ url: activeServerUrl, apiKey: activeServerApiKey });
  }, [activeServerUrl, activeServerApiKey, isDemo]);

  useEffect(() => {
    saveServers(servers);
  }, [servers]);

  useEffect(() => {
    saveActiveServerId(activeId);
    if (activeServer && activeServer.url !== DEMO_SERVER_URL) {
      saveLastServerUrl(normalizeAgentUrl(activeServer.url) || activeServer.url);
    }
  }, [activeId, activeServer]);

  useEffect(() => {
    if (servers.length > 0) return;
    if (isNativeTauriApp() || window.location.port === '1420') return;
    AgentClient.autoPair(window.location.origin)
      .then((paired) => {
        handleSaveServer({
          id: generateId(),
          name: paired.server_name || 'Home Server',
          url: window.location.origin,
          apiKey: paired.api_key,
          createdAt: Date.now(),
        });
      })
      .catch(() => {
        // Ignore if not served by an agent
      });
  }, []);

  useEffect(() => {
    const clearUnreachableTimer = () => {
      if (unreachableTimerRef.current !== null) {
        window.clearTimeout(unreachableTimerRef.current);
        unreachableTimerRef.current = null;
      }
    };

    if (!activeServer || isDemo) {
      clearUnreachableTimer();
      setServerUnreachable(false);
      return;
    }
    const targetBase = normalizeAgentUrl(activeServer.url) || activeServer.url.trim().replace(/\/+$/, '');
    const unsub = AgentClient.subscribeReachability((baseUrl, reachable) => {
      if (baseUrl !== targetBase) return;
      if (reachable) {
        clearUnreachableTimer();
        setServerUnreachable(false);
        setConnError(null);
        return;
      }
      const isDeviceOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (!capsRef.current || isDeviceOffline) {
        clearUnreachableTimer();
        setServerUnreachable(true);
        return;
      }
      if (unreachableTimerRef.current === null) {
        unreachableTimerRef.current = window.setTimeout(() => {
          unreachableTimerRef.current = null;
          if (!client) {
            setServerUnreachable(true);
            return;
          }
          client
            .health()
            .then(() => {
              setServerUnreachable(false);
              setConnError(null);
            })
            .catch(() => {
              setServerUnreachable(true);
            });
        }, 2500);
      }
    });
    return () => {
      clearUnreachableTimer();
      unsub();
    };
  }, [activeServer, isDemo, client]);

  useEffect(() => {
    if (!activeServer || isDemo) return;
    const handleOffline = () => {
      setWsConnected(false);
    };
    window.addEventListener('offline', handleOffline);
    return () => window.removeEventListener('offline', handleOffline);
  }, [activeServer, isDemo]);

  const handleRetryConnection = async () => {
    if (!client || isDemo) return;
    setRetryingConnection(true);
    try {
      await client.health();
      setServerUnreachable(false);
      setConnError(null);
      setRetryNonce((n) => n + 1);
    } catch (err) {
      if (isUnreachableError(err)) {
        setServerUnreachable(true);
      }
      setConnError(err instanceof Error ? err.message : 'Unable to reach server');
    } finally {
      setRetryingConnection(false);
    }
  };

  useEffect(() => {
    if (!client) {
      setAuthState(null);
      setServerClaimStatus(null);
      setClaimError(null);
      setCaps(null);
      setAgentVersion(null);
      setConnError(null);
      setServerUnreachable(false);
      return;
    }
    const cacheKey = !isDemo && 'getBaseUrl' in client ? client.getBaseUrl() : null;
    const warm = loadWarmState(cacheKey);
    if (warm) {
      if (warm.authState?.authenticated) setAuthState((prev) => prev ?? warm.authState ?? null);
      if (warm.caps) setCaps((prev) => prev ?? warm.caps ?? null);
      if (warm.agentVersion) setAgentVersion((prev) => prev ?? warm.agentVersion ?? null);
    }
    let cancelled = false;
    setConnError(null);
    setClaimError(null);
    client
      .health()
      .then((h) => {
        if (!cancelled && h?.version) {
          setAgentVersion(h.version);
          if (cacheKey) patchWarmState(cacheKey, { agentVersion: h.version });
        }
      })
      .catch(() => {
        if (!cancelled && !warm?.agentVersion) setAgentVersion(null);
      });
    if (!isDemo) {
      client
        .claimStatus()
        .then((cs) => {
          if (!cancelled) setServerClaimStatus(cs);
        })
        .catch(() => {
          if (!cancelled) setServerClaimStatus({ claimed: true });
        });
    } else {
      setServerClaimStatus({ claimed: true });
    }
    client
      .authStatus()
      .then((st) => {
        if (!cancelled) {
          setAuthState(st);
          if (cacheKey && st.authenticated) {
            patchWarmState(cacheKey, { authState: st });
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (isUnreachableError(err)) {
          if (!capsRef.current) {
            setServerUnreachable(true);
            setConnError(err instanceof Error ? err.message : 'Unable to reach server');
            setAuthState(null);
          }
          return;
        }
        setAuthState({
          initialized: false,
          authenticated: false,
          user: null,
          detail: err instanceof Error ? err.message : 'Unable to verify server authentication.',
        });
      });

    client
      .capabilities()
      .then((res) => {
        if (cancelled) return;
        setCaps(res);
        if (cacheKey) patchWarmState(cacheKey, { caps: res });
        setServerUnreachable(false);
        const enabled = res.modules.filter((m) => m.enabled && m.configured);
        const validTabIds = new Set<string>(['overview', 'settings']);
        if (enabled.some((m) => m.id === 'docker' || m.id === 'custom')) {
          validTabIds.add('apps');
        }
        for (const m of enabled) {
          if (m.id !== 'docker' && m.id !== 'custom') {
            validTabIds.add(m.id);
          }
        }
        if (enabled.length > 0 && !validTabIds.has(activeTabRef.current)) {
          setActiveTab('overview');
        }
      })
      .catch(async (err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Unable to reach server';
        if (isUnreachableError(err)) {
          if (!capsRef.current) {
            setServerUnreachable(true);
          }
        }
        if (msg.includes('401') && activeServer && !isDemo) {
          // HTTP 401 on a protected endpoint means authentication is required — preserve detail so UI never silently loops.
          if (!cancelled) {
            setConnError(msg);
            setAuthState((prev) =>
              prev
                ? { ...prev, authenticated: false, user: null, detail: prev.detail || msg }
                : { initialized: true, authenticated: false, user: null, detail: msg }
            );
          }
          return;
        }
        if (!cancelled) {
          setConnError(msg);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [client, retryNonce]);

  useEffect(() => {
    setMountedTabs((prev) => (prev.includes(activeTab) ? prev : [...prev, activeTab]));
    const prevTab = prevTabRef.current;
    if (prevTab !== activeTab) {
      scrollByTabRef.current[prevTab] = window.scrollY || document.documentElement.scrollTop || 0;
      prevTabRef.current = activeTab;
      const targetY = scrollByTabRef.current[activeTab] ?? 0;
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, behavior: 'auto' });
      });
    }
  }, [activeTab]);

  useEffect(() => {
    setMountedTabs([activeTabRef.current]);
    scrollByTabRef.current = {};
  }, [client]);

  useEffect(() => {
    if (!client || isDemo || !('getBaseUrl' in client)) return;
    patchWarmState(client.getBaseUrl(), { activeTab, settingsSection });
  }, [client, isDemo, activeTab, settingsSection]);

  useEffect(() => {
    const switchedClient = prevWsClientRef.current !== client;
    prevWsClientRef.current = client;
    if (switchedClient) {
      setLiveDownloads(null);
      setLiveSystem(null);
      setLiveEvents([]);
    }
    if (!client || isDemo) {
      setWsConnected(isDemo);
      return;
    }
    if (!authState?.authenticated) {
      setWsConnected(false);
      return;
    }
    const manager = new LiveConnectionManager({
      url: () => client.eventsWebSocketUrl(),
      getAuthToken: () => client.eventsWebSocketAuthToken(),
      staleHiddenMs: 60_000,
      onStatusChange: (connected) => setWsConnected(connected),
      onRefreshNeeded: () => setDataRefreshKey((n) => n + 1),
      onMessage: (raw) => {
        if (!raw || typeof raw !== 'object') return;
        const msg = raw as Record<string, unknown>;
        if (msg.type === 'telemetry.tick') {
          const data = msg.data as
            | { downloads?: DownloadItem[]; system?: { cpu: OverviewResponse['cpu']; memory: OverviewResponse['memory'] } }
            | undefined;
          if (Array.isArray(data?.downloads)) {
            setLiveDownloads(data.downloads);
          }
          if (data?.system?.cpu && data?.system?.memory) {
            setLiveSystem(data.system);
          }
        } else if (msg.type === 'module.action' && msg.id) {
          setLiveEvents((prev) => [msg as unknown as ActivityEvent, ...prev].slice(0, 20));
        }
      },
    });

    manager.start();
    return () => {
      manager.stop();
    };
  }, [client, isDemo, authState?.authenticated]);

  const dismissToast = () => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
    setToastCopied(false);
  };

  const showToast = (res: ActionResult) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToastCopied(false);
    setToast({ ok: res.ok, msg: res.message });
    const durationMs = res.ok ? 4000 : 30000;
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
      setToastCopied(false);
    }, durationMs);
  };

  const handleCopyToast = async () => {
    if (!toast) return;
    try {
      await navigator.clipboard.writeText(toast.msg);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = toast.msg;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        // ignore clipboard fallback failure
      }
      document.body.removeChild(ta);
    }
    setToastCopied(true);
    window.setTimeout(() => setToastCopied(false), 2000);
  };

  const renderToast = () => {
    if (!toast) return null;
    return (
      <div
        className={`glass-modal safe-toast-bottom fixed right-4 z-50 flex max-w-[min(92vw,32rem)] items-start gap-2.5 rounded-xl px-4 py-2.5 text-xs font-medium md:right-5 ${
          toast.ok
            ? 'border-emerald-500/40 text-emerald-700 shadow-[0_0_20px_rgba(16,185,129,0.25)] dark:text-emerald-300'
            : 'border-[#FF2A85]/45 text-[#FF2A85] shadow-[0_0_20px_rgba(255,42,133,0.28)]'
        }`}
      >
        <div className="min-w-0 flex-1 select-text break-words leading-relaxed">{toast.msg}</div>
        <div className="flex shrink-0 items-center gap-1 pt-0.5">
          {!toast.ok && (
            <button
              type="button"
              onClick={() => void handleCopyToast()}
              title="Copy error message"
              className="btn-glass inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-ng-primary hover:bg-white/15"
            >
              {toastCopied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" /> Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" /> Copy
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={dismissToast}
            aria-label="Dismiss notification"
            className="rounded-lg p-1 text-ng-muted transition hover:bg-white/10 hover:text-ng-primary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const handleSignOut = async () => {
    if (ecosystemSession) {
      await ecosystemSignOut().catch(() => {});
    }
    setCachedEcosystemAccessToken(null);
    setEcosystemSession(null);
    if (client && !isDemo) {
      await client.authLogout().catch(() => {});
    }
    clearWarmState();
    setWsConnected(false);
    setCaps(null);
    setLiveDownloads(null);
    setLiveSystem(null);
    setLiveEvents([]);
    setConnError(null);
    setActiveTab('overview');
    setOnboardingStart((prev) => ({ mode: 'welcome', step: 1, nonce: prev.nonce + 1 }));
    setAuthState((prev) =>
      prev ? { ...prev, authenticated: false, user: null, access_denied: false, detail: null } : null
    );
  };

  const handleEcosystemSessionReady = async (
    session: EcosystemSession,
    opts?: { fromWizard?: boolean }
  ): Promise<'home' | 'wizard_step_2'> => {
    setCachedEcosystemAccessToken(session.access_token);
    setEcosystemSession(session);

    if (opts?.fromWizard) {
      return 'wizard_step_2';
    }

    let remoteServers: Awaited<ReturnType<typeof getLinkedServers>> = [];
    try {
      remoteServers = await getLinkedServers();
    } catch {
      remoteServers = [];
    }

    const resolved = resolvePostLoginServers({
      remoteServers,
      localServers: servers,
      activeServerId: activeId,
      lastServerUrl: loadLastServerUrl(),
    });

    if (resolved.route === 'home' && resolved.activeServer && resolved.activeServerId) {
      setServers(resolved.servers);
      setActiveId(resolved.activeServerId);
      saveLastServerUrl(resolved.activeServer.url);
      setActiveTab('overview');
      setConnError(null);

      // Verify reachability right away so the user gets immediate feedback on reconnect
      const probe = new AgentClient(resolved.activeServer);
      try {
        await probe.health();
        setServerUnreachable(false);
        showToast({
          ok: true,
          module: 'auth',
          action: 'auto_reconnect',
          message: `Reconnected to ${resolved.activeServer.name}.`,
          data: {},
        });
      } catch {
        setServerUnreachable(true);
      }

      setRetryNonce((n) => n + 1);
      return 'home';
    }

    setOnboardingStart((prev) => ({ mode: 'wizard', step: 2, nonce: prev.nonce + 1 }));
    return 'wizard_step_2';
  };

  const handleSaveServer = (profile: ServerProfile) => {
    const isReal = profile.url !== 'demo://local';
    const normalizedProfile: ServerProfile = isReal
      ? {
          ...profile,
          name: profile.name.trim() || 'Home Server',
          url: normalizeAgentUrl(profile.url) || profile.url.trim().replace(/\/+$/, ''),
          apiKey: profile.apiKey.trim(),
        }
      : profile;
    setServers((prev) => {
      const cleaned = isReal ? prev.filter((s) => s.url !== 'demo://local') : prev;
      const exists = cleaned.some((s) => s.id === normalizedProfile.id);
      return exists
        ? cleaned.map((s) => (s.id === normalizedProfile.id ? normalizedProfile : s))
        : [...cleaned, normalizedProfile];
    });
    setActiveId(normalizedProfile.id);
    if (isReal && ecosystemSession) {
      void upsertUserServer({
        server_name: normalizedProfile.name,
        server_url: normalizedProfile.url,
        is_primary: true,
      }).catch(() => {});
    }
  };

  const handleQrScanSignIn = async (rawPayload: string) => {
    // 1. Check unified Ecosystem QR Sign-In (pos://ecosystem-signin?code=...&k=...)
    const ecoQr = parseEcosystemQrPayload(rawPayload);
    if (ecoQr) {
      const { session, user } = await claimQrSignInSession(rawPayload);
      if (session) {
        await handleEcosystemSessionReady(session, { fromWizard: false });
      }
      showToast({
        ok: true,
        module: 'auth',
        action: 'qr_login',
        message: `Signed in to Ecosystem as ${user?.email || 'your account'} via QR code`,
        data: {},
      });
      return;
    }

    // 2. Fallback to legacy local server QR pairing/sign-in
    const parsed = parsePairingPayload(rawPayload);
    if (!parsed) {
      throw new Error('Unrecognized QR sign-in code.');
    }
    const cleanUrl = normalizeAgentUrl(parsed.url);
    const existing = servers.find((s) => normalizeAgentUrl(s.url) === cleanUrl);
    let resolvedApiKey = parsed.apiKey || existing?.apiKey || '';
    let resolvedName = parsed.name || existing?.name || 'Home Server';
    const nextClient = new AgentClient({ url: cleanUrl, apiKey: resolvedApiKey });
    if (parsed.qrToken) {
      const loginRes = await nextClient.authQrLogin(parsed.qrToken);
      if (!resolvedApiKey) {
        try {
          const paired = await AgentClient.autoPair(cleanUrl);
          resolvedApiKey = paired.api_key;
          if (!parsed.name && paired.server_name) {
            resolvedName = paired.server_name;
          }
        } catch {
          // Auto-pair may be disabled; session token still authenticates requests.
        }
      }
      const profile: ServerProfile = {
        id: existing?.id ?? generateId(),
        name: resolvedName,
        url: cleanUrl,
        apiKey: resolvedApiKey,
        createdAt: existing?.createdAt ?? Date.now(),
      };
      handleSaveServer(profile);
      setAuthState({ initialized: true, authenticated: true, user: loginRes.user });
      showToast({
        ok: true,
        module: 'auth',
        action: 'qr_login',
        message: `Signed in as ${loginRes.user.username} via QR code`,
        data: {},
      });
    } else {
      const profile: ServerProfile = {
        id: existing?.id ?? generateId(),
        name: resolvedName,
        url: cleanUrl,
        apiKey: resolvedApiKey,
        createdAt: existing?.createdAt ?? Date.now(),
      };
      handleSaveServer(profile);
      showToast({
        ok: true,
        module: 'servers',
        action: 'pair',
        message: `Paired server '${profile.name}'.`,
        data: {},
      });
    }
  };

  const handleExitDemo = () => {
    const { servers: realServers, remainingRealServer } = exitDemoServerList(servers);
    setServers(realServers);
    setDemoBannerDismissed(false);
    setActiveTab('overview');
    if (ecosystemSession && remainingRealServer) {
      setActiveId(remainingRealServer.id);
    } else {
      setActiveId(null);
      setOnboardingStart((prev) => ({ mode: 'welcome', step: 1, nonce: prev.nonce + 1 }));
    }
  };

  const handleActivateDemo = () => {
    setDemoBannerDismissed(false);
    setActiveTab('overview');
    handleSaveServer(createDemoServerProfile());
  };

  const handleClaimServer = async () => {
    if (!client || !activeServer || isDemo) return;
    setClaimingServer(true);
    setClaimError(null);
    try {
      const res = await client.claimServer();
      const canonicalName = res.server_name || activeServer.name;
      const canonicalUrl = normalizeAgentUrl(activeServer.url);
      setServerClaimStatus({
        claimed: true,
        supabase_auth_enabled: true,
        server_name: canonicalName,
      });
      setConnError(null);

      // Update local server profile with canonical name/URL
      setServers((prev) =>
        prev.map((s) =>
          s.id === activeServer.id
            ? { ...s, name: canonicalName, url: canonicalUrl }
            : s
        )
      );

      let cloudLinked = false;
      let cloudLinkError: string | null = null;
      if (ecosystemSession) {
        try {
          await upsertUserServer({
            server_name: canonicalName,
            server_url: canonicalUrl,
            is_primary: true,
          });
          cloudLinked = true;
        } catch (linkErr) {
          cloudLinkError =
            linkErr instanceof Error ? linkErr.message : 'Unable to sync server to Ecosystem cloud.';
        }
        if (ecosystemSession.user) {
          setAuthState({
            initialized: true,
            authenticated: true,
            user: {
              id: ecosystemSession.user.id,
              username: ecosystemSession.user.email || ecosystemSession.user.id,
              role: 'admin',
            },
          });
        }
      }
      showToast({
        ok: true,
        module: 'auth',
        action: 'claim_server',
        message: cloudLinked
          ? `Claimed '${canonicalName}' and linked to your ecosystem account.`
          : cloudLinkError
            ? `Claimed '${canonicalName}' on server, but cloud sync failed: ${cloudLinkError}`
            : `Claimed '${canonicalName}'.`,
        data: {},
      });
      setRetryNonce((n) => n + 1);
    } catch (err) {
      setClaimError(err instanceof Error ? err.message : 'Failed to claim Home Server.');
    } finally {
      setClaimingServer(false);
    }
  };

  const handleDeleteServer = (id: string) => {
    const target = servers.find((s) => s.id === id);
    if (target && target.url !== 'demo://local' && ecosystemSession) {
      void removeUserServer(target.url).catch(() => {});
    }
    setServers((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (activeId === id) {
        setActiveId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const visibleModules = useMemo(() => {
    const enabled = (caps?.modules ?? []).filter((m) => m.enabled && m.configured);
    const hasApps = enabled.some((m) => m.id === 'docker' || m.id === 'custom');
    const list: { id: string; name: string }[] = [];
    if (hasApps) list.push({ id: 'apps', name: 'Apps & Containers' });
    for (const m of enabled) {
      if (m.id === 'docker' || m.id === 'custom') continue;
      list.push({
        id: m.id,
        name: m.id === 'diagnostics' ? 'VPN & Security' : m.name,
      });
    }
    return list;
  }, [caps]);

  const navItems = useMemo(
    () => [
      { id: 'overview', name: 'Dashboard', icon: LayoutDashboard },
      ...visibleModules.map((mod) => ({
        id: mod.id,
        name: mod.name,
        icon: MODULE_ICONS[mod.id] ?? Box,
      })),
      { id: 'settings', name: 'Settings', icon: Settings },
    ],
    [visibleModules]
  );

  // Hide mobile top bar on scroll down, reveal on scroll up (threshold + always visible near top for iOS bounce)
  const [topBarHidden, setTopBarHidden] = useState(false);
  const lastScrollY = useRef(0);
  useEffect(() => {
    const THRESHOLD = 10;
    const TOP_ZONE = 8;
    let ticking = false;
    const update = () => {
      ticking = false;
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      if (y <= TOP_ZONE) {
        // At top or iOS rubber-band overscroll (negative y): always visible
        setTopBarHidden(false);
        lastScrollY.current = Math.max(y, 0);
        return;
      }
      const maxY = document.documentElement.scrollHeight - window.innerHeight;
      if (y > maxY) return; // bottom overscroll bounce: ignore
      const delta = y - lastScrollY.current;
      if (Math.abs(delta) < THRESHOLD) return;
      setTopBarHidden(delta > 0);
      lastScrollY.current = y;
    };
    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(update);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const landingStage = determineLandingStage({
    sessionBootstrapping,
    isDemo,
    hasEcosystemSession: Boolean(ecosystemSession),
    hasActiveServer: Boolean(activeServer),
    legacyAuthenticated: Boolean(authState?.authenticated),
  });

  if (authCallbackState !== 'idle' || landingStage === 'bootstrapping' || landingStage === 'onboarding') {
    return (
      <div className="neon-bg min-h-dvh text-ng-primary">
        <main className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col justify-center px-4 py-8">
          {authCallbackState !== 'idle' ? (
            <div className="flex min-h-[70vh] items-center justify-center p-4">
              <div className="glass-modal w-full max-w-md rounded-3xl p-7 text-center">
                <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] shadow-[0_0_24px_rgba(139,92,246,0.3)] dark:text-[#00F0FF]">
                  {authCallbackState === 'error' ? (
                    <Shield className="h-7 w-7 text-[#FF2A85]" />
                  ) : (
                    <CheckCircle2 className="h-7 w-7 animate-pulse text-emerald-400" />
                  )}
                </div>
                <h2 className="text-lg font-bold tracking-tight text-ng-primary">
                  {authCallbackState === 'error'
                    ? 'Confirmation Link Issue'
                    : 'Account confirmed — signing you in...'}
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-ng-secondary">
                  {authCallbackState === 'error'
                    ? authCallbackError || 'The confirmation link may have expired or already been used.'
                    : 'Securing your Power of Simple Ecosystem session and syncing your Home Server.'}
                </p>
                {authCallbackState === 'error' && (
                  <button
                    type="button"
                    onClick={() => {
                      setAuthCallbackError(null);
                      setAuthCallbackState('idle');
                    }}
                    className="btn-neon mt-5 w-full rounded-xl py-2.5 text-sm font-semibold"
                  >
                    Continue to Sign In
                  </button>
                )}
              </div>
            </div>
          ) : landingStage === 'bootstrapping' ? (
            <div className="flex min-h-[70vh] items-center justify-center p-4">
              <div className="glass-modal w-full max-w-sm rounded-3xl p-8 text-center">
                <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 p-1.5 shadow-[0_0_28px_rgba(139,92,246,0.35)]">
                  <img src="/logo.png" alt="Power of Simple" className="h-full w-full rounded-xl" />
                </div>
                <div className="inline-flex items-center gap-2 text-sm font-semibold text-ng-primary">
                  <Loader2 className="h-4 w-4 animate-spin text-[#8B5CF6] dark:text-[#00F0FF]" />
                  Restoring your session...
                </div>
                <p className="mt-1.5 text-xs text-ng-secondary">
                  Checking your saved account and Home Server connection.
                </p>
              </div>
            </div>
          ) : (
            <WelcomeOnboardingView
              key={onboardingStart.nonce}
              initialMode={ecosystemSession ? 'wizard' : onboardingStart.mode}
              initialWizardStep={ecosystemSession ? 2 : onboardingStart.step}
              ecosystemSession={ecosystemSession}
              discoveringServers={discoveringServers}
              onEcosystemSessionReady={handleEcosystemSessionReady}
              onQrSignIn={handleQrScanSignIn}
              onActivateDemo={handleActivateDemo}
              onServerLinked={(profile) => {
                handleSaveServer(profile);
                saveLastServerUrl(profile.url);
                setActiveTab('overview');
                setRetryNonce((n) => n + 1);
              }}
              onSignOut={handleSignOut}
              onActionResult={showToast}
            />
          )}
        </main>

        {renderToast()}
      </div>
    );
  }

  return (
    <div className="neon-bg flex min-h-dvh flex-col text-ng-primary md:flex-row">
      {/* ==================== MOBILE TOP BAR (< md) ==================== */}
      <div className="mobile-top-bar sticky top-0 z-30 md:hidden" data-hidden={topBarHidden}>
        <header className="glass-nav safe-top-header flex items-center justify-between gap-2 border-b pb-3">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            title="Dashboard"
            className="flex min-w-0 items-center gap-2.5 text-left transition active:scale-[0.98]"
          >
            <div className="relative h-9 w-9 shrink-0">
              <img
                src="/logo.png"
                alt="Power of Simple"
                className="h-9 w-9 rounded-xl shadow-[0_0_16px_rgba(139,92,246,0.5)]"
              />
              {canSelfUpdate && updateInfo?.hasUpdate && (
                <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-[#FF2A85] ring-2 ring-[#0B0D19]" />
              )}
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold tracking-tight text-ng-primary">
                Power of Simple
              </h1>
              <div className="flex items-center gap-1.5 text-[11px]">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    wsConnected
                      ? 'bg-emerald-400 shadow-[0_0_8px_#10B981]'
                      : 'bg-slate-400 dark:bg-slate-600'
                  }`}
                />
                <span className={wsConnected ? 'font-medium text-emerald-500 dark:text-emerald-400' : 'text-ng-muted'}>
                  {wsConnected ? 'Live' : 'Offline'}
                </span>
              </div>
            </div>
          </button>

          {servers.length > 0 && (
            <button
              type="button"
              onClick={() => setMobileServerMenuOpen((v) => !v)}
              className="btn-glass inline-flex max-w-[165px] shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
            >
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  wsConnected ? 'bg-emerald-400 shadow-[0_0_6px_#10B981]' : 'bg-slate-400'
                }`}
              />
              <span className="truncate">{activeServer?.name ?? 'Servers'}</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ng-muted" />
            </button>
          )}
        </header>

        {/* Mobile Server Fleet Dropdown Drawer */}
        {mobileServerMenuOpen && servers.length > 0 && (
          <div className="glass-nav border-b px-4 py-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-ng-muted">
                Server Fleet ({servers.length})
              </p>
              <button
                type="button"
                onClick={() => {
                  setMobileServerMenuOpen(false);
                  setEditingServer(null);
                  setPairingOpen(true);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#8B5CF6] dark:text-[#00F0FF]"
              >
                <Plus className="h-3 w-3" /> Pair Server
              </button>
            </div>
          <div className="space-y-1.5">
            {servers.map((s) => {
              const selected = s.id === activeId;
              return (
                <div
                  key={s.id}
                  className={`flex items-center justify-between rounded-xl px-3 py-2 text-xs transition ${
                    selected
                      ? 'border border-[#8B5CF6]/50 bg-[#8B5CF6]/15 text-ng-primary shadow-[0_0_12px_rgba(139,92,246,0.2)]'
                      : 'glass-well text-ng-secondary'
                  }`}
                >
                  <button
                    onClick={() => {
                      setActiveId(s.id);
                      setMobileServerMenuOpen(false);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        selected ? 'bg-emerald-400 shadow-[0_0_8px_#10B981]' : 'bg-slate-400/60'
                      }`}
                    />
                    <div className="min-w-0">
                      <span className="block truncate font-semibold">{s.name}</span>
                      <span className="block truncate font-mono text-[10px] text-ng-muted">{s.url}</span>
                    </div>
                  </button>
                  <div className="ml-2 flex items-center gap-1">
                    <button
                      onClick={() => {
                        setEditingServer(s);
                        setPairingOpen(true);
                        setMobileServerMenuOpen(false);
                      }}
                      className="rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileServerMenuOpen(false);
                        setConfirmRemoveServer(s);
                      }}
                      className="rounded-lg p-1.5 text-ng-muted hover:text-[#FF2A85]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-3 flex items-center justify-between border-t border-ng-subtle pt-2.5 text-[11px]">
            <span className="font-mono text-ng-muted">App v{CURRENT_APP_VERSION}</span>
            {canSelfUpdate && (
              <button
                type="button"
                onClick={() => {
                  setMobileServerMenuOpen(false);
                  openSettings('updates');
                }}
                className="btn-glass inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
              >
                <Download className="h-3 w-3 text-[#8B5CF6] dark:text-[#00F0FF]" />
                Update App
              </button>
            )}
          </div>
        </div>
        )}
      </div>

      {/* ==================== DESKTOP GLASS SIDEBAR (md+) ==================== */}
      <aside className="glass-nav hidden md:sticky md:top-0 md:flex md:h-dvh md:w-60 md:shrink-0 md:flex-col md:border-r md:p-4 lg:w-64">
        <div className="mb-5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            title="Dashboard"
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-1 text-left transition hover:bg-[#8B5CF6]/8"
          >
            <div className="relative h-9 w-9 shrink-0">
              <img
                src="/logo.png"
                alt="Power of Simple"
                className="h-9 w-9 rounded-xl shadow-[0_0_18px_rgba(139,92,246,0.5)]"
              />
              {canSelfUpdate && updateInfo?.hasUpdate && (
                <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-[#FF2A85] ring-2 ring-[#0B0D19]" />
              )}
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold tracking-tight text-ng-primary">
                Power of Simple
              </h1>
              <div className="flex items-center gap-1.5 text-[11px] text-ng-muted">
                {wsConnected ? (
                  <>
                    <Wifi className="h-3 w-3 text-emerald-500 dark:text-emerald-400" />
                    <span className="font-medium text-emerald-600 dark:text-emerald-400">Live</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3 w-3 text-ng-muted" />
                    <span>Offline</span>
                  </>
                )}
              </div>
            </div>
          </button>
        </div>

        {/* Multi-Server Switcher (Server Fleet) */}
        {servers.length > 0 && (
          <div className="mb-5 space-y-1.5">
            <span className="px-1.5 text-[10px] font-semibold uppercase tracking-wider text-ng-muted">
              Server Fleet
            </span>
            {servers.map((s) => {
              const selected = s.id === activeId;
              return (
                <div
                  key={s.id}
                  className={`group flex items-center justify-between rounded-xl px-2.5 py-2 text-xs transition ${
                    selected
                      ? 'border border-[#8B5CF6]/50 bg-[#8B5CF6]/15 text-ng-primary shadow-[0_0_14px_rgba(139,92,246,0.2)]'
                      : 'border border-transparent text-ng-secondary hover:border-ng hover:bg-[#8B5CF6]/5 hover:text-ng-primary'
                  }`}
                >
                  <button
                    onClick={() => setActiveId(s.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        selected
                          ? 'bg-emerald-400 shadow-[0_0_8px_#10B981]'
                          : 'bg-slate-400/50 dark:bg-slate-600'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{s.name}</span>
                      <span className="block truncate font-mono text-[10px] text-ng-muted">{s.url}</span>
                    </div>
                  </button>
                  <div className="ml-1 flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      onClick={() => {
                        setEditingServer(s);
                        setPairingOpen(true);
                      }}
                      className="rounded-lg p-1 text-ng-muted hover:bg-[#8B5CF6]/15 hover:text-ng-primary"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRemoveServer(s)}
                      className="rounded-lg p-1 text-ng-muted hover:bg-[#FF2A85]/15 hover:text-[#FF2A85]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Capability-Driven Navigation */}
        {caps && (
          <nav className="flex flex-col gap-1.5">
            <span className="px-1.5 text-[10px] font-semibold uppercase tracking-wider text-ng-muted">
              Modules
            </span>
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id)}
                  className={`flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2.5 text-xs font-medium transition ${
                    active
                      ? 'border border-[#8B5CF6]/45 bg-gradient-to-r from-[#8B5CF6]/20 via-[#8B5CF6]/10 to-[#00F0FF]/10 text-ng-primary shadow-[0_0_16px_rgba(139,92,246,0.22)]'
                      : 'border border-transparent text-ng-secondary hover:bg-[#8B5CF6]/8 hover:text-ng-primary'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 ${
                      active ? 'text-[#8B5CF6] dark:text-[#00F0FF]' : 'text-ng-muted'
                    }`}
                  />
                  <span>{item.name}</span>
                  {active && (
                    <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[#8B5CF6] shadow-[0_0_8px_#8B5CF6] dark:bg-[#00F0FF] dark:shadow-[0_0_8px_#00F0FF]" />
                  )}
                </button>
              );
            })}
          </nav>
        )}

        {/* Signed-in User Footer & App Version */}
        <div className="mt-auto space-y-2 pt-4">
          {authState?.authenticated && authState.user && (
            <div className="glass-well flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#8B5CF6]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
                  <User className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <p className="truncate font-semibold text-ng-primary">{authState.user.username}</p>
                  <span className="text-[10px] font-medium uppercase tracking-wider text-ng-muted">
                    {authState.user.role}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                title="Sign out"
                className="rounded-lg p-1.5 text-ng-muted transition hover:bg-[#FF2A85]/15 hover:text-[#FF2A85]"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="flex items-center justify-between px-1 text-[11px] text-ng-muted">
            <span className="font-mono">v{CURRENT_APP_VERSION}</span>
            {canSelfUpdate && (
              <button
                type="button"
                onClick={() => openSettings('updates')}
                className="inline-flex items-center gap-1 font-medium text-ng-secondary transition hover:text-[#8B5CF6] dark:hover:text-[#00F0FF]"
              >
                <Download className="h-3 w-3" />
                {updateInfo?.hasUpdate
                  ? `Update v${updateInfo.latestVersion}`
                  : getAgentUpdateStatus(agentVersion, updateInfo?.latestVersion).hasUpdate
                    ? `Server Update v${updateInfo?.latestVersion}`
                    : 'Updates'}
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* ==================== MAIN CONTENT ==================== */}
      <main className="safe-main-pb min-w-0 flex-1 p-4 sm:p-6 lg:p-8">
        <div className="mx-auto w-full max-w-7xl">
          {isDemo && (
            demoBannerDismissed ? (
              <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-400">
                  <Sparkles className="h-3.5 w-3.5" />
                  Demo Mode • Simulated Data
                </span>
                <button
                  type="button"
                  onClick={handleExitDemo}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#8B5CF6] hover:underline dark:text-[#00F0FF]"
                >
                  <LogIn className="h-3 w-3" />
                  Sign In / Connect Server
                </button>
              </div>
            ) : (
              <div className="glass-panel mb-5 flex flex-col gap-3 rounded-2xl border-amber-500/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500 dark:text-amber-400">
                    <Sparkles className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-ng-primary">Demo Mode • Simulated Data</p>
                    <p className="text-[11px] text-ng-secondary">
                      Exploring isolated sample telemetry. Write actions are simulated locally.
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExitDemo}
                    className="btn-neon inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    Sign In / Connect Server
                  </button>
                  <button
                    type="button"
                    onClick={() => setDemoBannerDismissed(true)}
                    title="Minimize demo banner"
                    aria-label="Minimize demo banner"
                    className="btn-glass rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )
          )}

          {canSelfUpdate && updateInfo?.hasUpdate && !updateDismissed && (
            <div className="glass-panel mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border-[#8B5CF6]/45 px-4 py-3 shadow-[0_0_24px_rgba(139,92,246,0.22)]">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
                  <Download className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-ng-primary">
                    Update Available — v{updateInfo.latestVersion}
                  </p>
                  <p className="truncate text-[11px] text-ng-secondary">
                    Installed: v{updateInfo.currentVersion}
                    {updateInfo.assetName ? ` · Ready: ${updateInfo.assetName}` : ''}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openSettings('updates')}
                  className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  <Download className="h-3.5 w-3.5" />
                  Update Now
                </button>
                <button
                  type="button"
                  onClick={() => setUpdateDismissed(true)}
                  title="Dismiss update notice"
                  className="btn-glass rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          {activeServer && !isDemo && serverUnreachable && (
            <div
              role="status"
              className="glass-panel mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border-amber-500/40 bg-amber-500/8 px-4 py-3"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500 dark:text-amber-400">
                  <WifiOff className="h-4 w-4" />
                </div>
                <p className="text-xs font-medium text-ng-primary">
                  Can&apos;t reach server — check Wi-Fi or VPN/Tailscale
                </p>
              </div>
              <button
                type="button"
                disabled={retryingConnection}
                onClick={handleRetryConnection}
                className="btn-glass inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${
                    retryingConnection ? 'animate-spin' : ''
                  }`}
                />
                {retryingConnection ? 'Retrying...' : 'Retry'}
              </button>
            </div>
          )}

          {activeTab === 'settings' ? (
            <Suspense fallback={<div className="py-12 text-center text-sm text-[#94A3B8]">Loading Settings...</div>}>
              <SettingsView
                initialSection={settingsSection}
                themePreference={themePreference}
                resolvedTheme={resolvedTheme}
                onSelectTheme={setThemePreference}
                servers={servers}
                activeServerId={activeId}
                wsConnected={wsConnected}
                onSelectServer={setActiveId}
                onPairNewServer={() => {
                  setEditingServer(null);
                  setPairingOpen(true);
                }}
                onEditServer={(s) => {
                  setEditingServer(s);
                  setPairingOpen(true);
                }}
                onDeleteServer={handleDeleteServer}
                authUser={authState?.authenticated ? authState.user : null}
                ecosystemSession={ecosystemSession}
                onEcosystemSessionChange={(nextSession) => {
                  if (!nextSession) {
                    void handleSignOut();
                    return;
                  }
                  setCachedEcosystemAccessToken(nextSession.access_token);
                  setEcosystemSession(nextSession);
                  setRetryNonce((n) => n + 1);
                }}
                client={client}
                isDemo={isDemo}
                updateInfo={updateInfo}
                updateError={updateError}
                checkingUpdate={checkingUpdate}
                onCheckUpdates={handleManualUpdateCheck}
                agentVersion={agentVersion}
                onServerUpdated={() => setRetryNonce((n) => n + 1)}
                enabledModules={
                  caps?.modules.filter((m) => m.enabled).map((m) => m.id) ?? []
                }
                onActionResult={showToast}
              />
            </Suspense>
          ) : !activeServer ? (
            <WelcomeOnboardingView
              key={onboardingStart.nonce}
              initialMode={ecosystemSession ? 'wizard' : onboardingStart.mode}
              initialWizardStep={ecosystemSession ? 2 : onboardingStart.step}
              ecosystemSession={ecosystemSession}
              discoveringServers={discoveringServers}
              onEcosystemSessionReady={handleEcosystemSessionReady}
              onQrSignIn={handleQrScanSignIn}
              onActivateDemo={handleActivateDemo}
              onServerLinked={(profile) => {
                handleSaveServer(profile);
                saveLastServerUrl(profile.url);
                setActiveTab('overview');
                setRetryNonce((n) => n + 1);
              }}
              onSignOut={handleSignOut}
              onActionResult={showToast}
            />
          ) : !isDemo &&
            serverClaimStatus &&
            !serverClaimStatus.claimed &&
            serverClaimStatus.supabase_auth_enabled ? (
            ecosystemSession ? (
              <div className="flex min-h-[70vh] items-center justify-center p-4">
                <div className="glass-modal w-full max-w-md rounded-3xl p-7 text-center">
                  <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] shadow-[0_0_24px_rgba(139,92,246,0.3)] dark:text-[#00F0FF]">
                    <Shield className="h-7 w-7" />
                  </div>
                  <h2 className="text-lg font-bold tracking-tight text-ng-primary">
                    Claim This Home Server
                  </h2>
                  <p className="mt-2 text-xs leading-relaxed text-ng-secondary">
                    <span className="font-semibold text-ng-primary">
                      {serverClaimStatus.server_name || activeServer.name}
                    </span>{' '}
                    has not been claimed yet. Claiming locks ownership to{' '}
                    <span className="font-semibold text-ng-primary">
                      {ecosystemSession.user?.email || ecosystemSession.user?.id}
                    </span>{' '}
                    and automatically syncs this server to Nocturne, Music, and all your devices.
                  </p>
                  {claimError && (
                    <div className="mt-4 rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/12 p-3 text-left text-xs text-[#FF2A85]">
                      {claimError}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={claimingServer}
                    onClick={handleClaimServer}
                    className="btn-neon mt-5 w-full rounded-xl py-2.5 text-sm font-semibold disabled:opacity-50"
                  >
                    {claimingServer ? 'Claiming Home Server...' : 'Claim This Home Server'}
                  </button>
                </div>
              </div>
            ) : (
              <LoginView
                serverName={serverClaimStatus.server_name || activeServer.name}
                onEcosystemAuthenticated={(session) => {
                  setCachedEcosystemAccessToken(session?.access_token ?? null);
                  setEcosystemSession(session);
                  setRetryNonce((n) => n + 1);
                }}
                onQrSignIn={handleQrScanSignIn}
              />
            )
          ) : client && authState && authState.access_denied && ecosystemSession && !isDemo ? (
            <div className="flex min-h-[70vh] items-center justify-center p-4">
              <div className="glass-modal w-full max-w-md rounded-3xl p-7 text-center">
                <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FF2A85]/15 text-[#FF2A85]">
                  <Shield className="h-7 w-7" />
                </div>
                <h2 className="text-lg font-bold tracking-tight text-ng-primary">
                  Account Not Authorized
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-ng-secondary">
                  {authState.detail ||
                    `Signed in as ${ecosystemSession.user?.email || ecosystemSession.user?.id}, which is not authorized on ${activeServer.name}. Ask the server owner to add your user ID in Settings → Servers → Allowed Users.`}
                </p>
                <p className="glass-well mt-3 break-all rounded-xl px-3 py-2 font-mono text-[11px] text-ng-muted">
                  Your User ID: {ecosystemSession.user?.id}
                </p>
                <div className="mt-5 flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => setRetryNonce((n) => n + 1)}
                    className="btn-glass w-full rounded-xl py-2.5 text-xs font-semibold"
                  >
                    Retry Access Check
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    className="btn-neon-magenta w-full rounded-xl py-2.5 text-xs font-semibold"
                  >
                    Sign Out &amp; Switch Account
                  </button>
                </div>
              </div>
            </div>
          ) : client && authState && !authState.authenticated && !isDemo && !serverUnreachable ? (
            ecosystemSession ? (
              <div className="flex min-h-[70vh] items-center justify-center p-4">
                <div className="glass-modal w-full max-w-md rounded-3xl p-7 text-center">
                  <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-500 dark:text-amber-400">
                    <Shield className="h-7 w-7" />
                  </div>
                  <h2 className="text-lg font-bold tracking-tight text-ng-primary">
                    Server Did Not Accept Your Session
                  </h2>
                  <p className="mt-2 text-xs leading-relaxed text-ng-secondary">
                    You are signed in as{' '}
                    <span className="font-semibold text-ng-primary">
                      {ecosystemSession.user?.email || ecosystemSession.user?.id}
                    </span>
                    , but <span className="font-semibold text-ng-primary">{activeServer.name}</span> rejected
                    your session token.
                  </p>
                  <p className="glass-well mt-3 break-words rounded-xl px-3 py-2 text-left font-mono text-[11px] text-amber-500 dark:text-amber-300">
                    {authState.detail ||
                      connError ||
                      'Make sure pos-agent on your Home Server is updated to v1.0.14+ and can reach Supabase.'}
                  </p>
                  <div className="mt-5 flex flex-col gap-2">
                    <button
                      type="button"
                      disabled={retryingConnection}
                      onClick={() => void handleRetryConnection()}
                      className="btn-neon inline-flex w-full items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${retryingConnection ? 'animate-spin' : ''}`} />
                      {retryingConnection ? 'Retrying...' : 'Retry Connection'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingServer(activeServer);
                        setPairingOpen(true);
                      }}
                      className="btn-glass inline-flex w-full items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold"
                    >
                      <Pencil className="h-3.5 w-3.5" /> Edit Server URL
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSignOut()}
                      className="btn-glass inline-flex w-full items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold text-[#FF2A85]"
                    >
                      <LogOut className="h-3.5 w-3.5" /> Sign Out &amp; Switch Account
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <LoginView
                serverName={activeServer.name}
                onEcosystemAuthenticated={(session) => {
                  setCachedEcosystemAccessToken(session?.access_token ?? null);
                  setEcosystemSession(session);
                  setServers((prev) => prev.filter((s) => s.url !== 'demo://local'));
                  if (session?.user) {
                    setAuthState({
                      initialized: true,
                      authenticated: true,
                      user: {
                        id: session.user.id,
                        username: session.user.email || session.user.id,
                        role: 'admin',
                      },
                    });
                  }
                  setConnError(null);
                  setRetryNonce((n) => n + 1);
                }}
                onQrSignIn={handleQrScanSignIn}
              />
            )
          ) : connError && !caps ? (
            <div className="glass-panel flex flex-col items-start justify-between gap-4 rounded-2xl border-amber-500/35 p-6 sm:flex-row sm:items-center">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500 dark:text-amber-400">
                  <WifiOff className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-ng-primary">
                    {serverUnreachable
                      ? `Can't reach ${activeServer.name} — check Wi-Fi or VPN/Tailscale`
                      : `Connection failed (${activeServer.name})`}
                  </p>
                  <p className="mt-1 text-xs text-ng-secondary">{connError}</p>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={retryingConnection}
                  onClick={handleRetryConnection}
                  className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${retryingConnection ? 'animate-spin' : ''}`} />
                  {retryingConnection ? 'Retrying...' : 'Retry'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingServer(activeServer);
                    setPairingOpen(true);
                  }}
                  className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  <Pencil className="h-3.5 w-3.5" /> Edit Server
                </button>
                {connError.includes('403') && ecosystemSession && (
                  <button
                    type="button"
                    onClick={async () => {
                      await ecosystemSignOut().catch(() => {});
                      setCachedEcosystemAccessToken(null);
                      setEcosystemSession(null);
                      setAuthState({ initialized: true, authenticated: false, user: null });
                      setConnError(null);
                    }}
                    className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-[#FF2A85]"
                  >
                    <LogOut className="h-3.5 w-3.5" /> Switch Account
                  </button>
                )}
              </div>
            </div>
          ) : client && caps ? (
            <>
              {(mountedTabs.includes('overview') || activeTab === 'overview') && (
                <div className={activeTab === 'overview' ? undefined : 'hidden'}>
                  <DashboardView
                    client={client}
                    serverName={activeServer.name}
                    liveSystem={liveSystem}
                    liveEvents={liveEvents}
                    onNavigate={setActiveTab}
                    availableModules={visibleModules.map((m) => m.id)}
                    refreshKey={retryNonce + dataRefreshKey}
                    isActive={activeTab === 'overview'}
                  />
                </div>
              )}
              {(mountedTabs.includes('apps') || activeTab === 'apps') && (
                <div className={activeTab === 'apps' ? undefined : 'hidden'}>
                  <AppsView
                    client={client}
                    serverUrl={activeServer?.url}
                    onActionResult={showToast}
                    refreshKey={retryNonce + dataRefreshKey}
                    isActive={activeTab === 'apps'}
                  />
                </div>
              )}
              {(mountedTabs.includes('storage') || activeTab === 'storage') && (
                <div className={activeTab === 'storage' ? undefined : 'hidden'}>
                  <StorageView
                    client={client}
                    onActionResult={showToast}
                    refreshKey={retryNonce + dataRefreshKey}
                    isActive={activeTab === 'storage'}
                  />
                </div>
              )}
              {(mountedTabs.includes('downloads') || activeTab === 'downloads') && (
                <div className={activeTab === 'downloads' ? undefined : 'hidden'}>
                  <DownloadsView
                    client={client}
                    liveDownloads={liveDownloads}
                    onActionResult={showToast}
                    refreshKey={retryNonce + dataRefreshKey}
                    isActive={activeTab === 'downloads'}
                  />
                </div>
              )}
              {(mountedTabs.includes('diagnostics') || activeTab === 'diagnostics') && (
                <div className={activeTab === 'diagnostics' ? undefined : 'hidden'}>
                  <SecurityView
                    client={client}
                    onActionResult={showToast}
                    refreshKey={retryNonce + dataRefreshKey}
                    isActive={activeTab === 'diagnostics'}
                  />
                </div>
              )}
            </>
          ) : (
            <div className="glass-panel rounded-2xl p-8 text-center text-sm text-ng-secondary">
              Discovering capabilities on <span className="font-semibold text-ng-primary">{activeServer.name}</span>...
            </div>
          )}
        </div>
      </main>

      {/* ==================== MOBILE BOTTOM NAVIGATION BAR (< md) ==================== */}
      {caps && (
        <nav
          aria-label="Mobile navigation"
          className="glass-nav safe-bottom-nav fixed inset-x-0 bottom-0 z-30 border-t pt-1.5 md:hidden"
        >
          <div className="mx-auto flex max-w-md items-center justify-around gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative flex min-h-[48px] min-w-[54px] flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 py-1 text-[10px] font-medium transition ${
                    active
                      ? 'bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#00F0FF]'
                      : 'text-ng-muted hover:text-ng-primary'
                  }`}
                >
                  {active && (
                    <span className="absolute top-0 h-0.5 w-7 rounded-full bg-gradient-to-r from-[#8B5CF6] to-[#00F0FF] shadow-[0_0_8px_#00F0FF]" />
                  )}
                  <Icon className="h-5 w-5" />
                  <span className="truncate">{MODULE_SHORT_LABELS[item.id] ?? item.name}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* Glassmorphic Toast Notification */}
      {renderToast()}

      <PairingModal
        key={editingServer?.id ?? (pairingOpen ? 'new' : 'closed')}
        open={pairingOpen}
        onClose={() => setPairingOpen(false)}
        onSave={handleSaveServer}
        initialServer={editingServer}
        onQrSignIn={handleQrScanSignIn}
      />

      <ConfirmModal
        open={Boolean(confirmRemoveServer)}
        title="Remove Server Profile"
        description={
          <>
            Remove <strong className="text-ng-primary">{confirmRemoveServer?.name}</strong> from
            your saved servers?
          </>
        }
        target={confirmRemoveServer ? `${confirmRemoveServer.name} (${confirmRemoveServer.url})` : undefined}
        confirmLabel="Remove Server"
        busyLabel="Removing..."
        onCancel={() => setConfirmRemoveServer(null)}
        onConfirm={() => {
          if (!confirmRemoveServer) return;
          handleDeleteServer(confirmRemoveServer.id);
          setConfirmRemoveServer(null);
        }}
      />
    </div>
  );
}

export default App;
