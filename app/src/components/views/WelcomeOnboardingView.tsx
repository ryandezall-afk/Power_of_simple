import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  LogIn,
  Mail,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Wand2,
} from 'lucide-react';
import { AgentClient } from '../../lib/api';
import {
  setCachedEcosystemAccessToken,
  signIn as ecosystemSignIn,
  signOut as ecosystemSignOut,
  signUp as ecosystemSignUp,
  upsertUserServer,
  type Session as EcosystemSession,
} from '../../lib/ecosystem';
import {
  WELCOME_PATHS,
  validateWizardAccount,
  validateWizardServerUrl,
  type OnboardingMode,
  type WizardStep,
} from '../../lib/onboarding';
import { generateId } from '../../lib/storage';
import type { ActionResult, ServerProfile } from '../../types';
import { LoginView } from './LoginView';

interface WelcomeOnboardingViewProps {
  initialMode?: OnboardingMode;
  initialWizardStep?: WizardStep;
  ecosystemSession: EcosystemSession | null;
  discoveringServers?: boolean;
  onEcosystemSessionReady: (session: EcosystemSession, opts?: { fromWizard?: boolean }) => Promise<'home' | 'wizard_step_2'>;
  onQrSignIn: (payload: string) => Promise<void>;
  onActivateDemo: () => void;
  onServerLinked: (profile: ServerProfile) => void;
  onSignOut: () => Promise<void>;
  onActionResult?: (res: ActionResult) => void;
}

interface TestedServerInfo {
  normalizedUrl: string;
  serverName: string;
  version: string;
  claimed: boolean;
  supabaseAuthEnabled: boolean;
}

type OwnershipCheckState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'authorized'; detail: string }
  | { status: 'denied'; detail: string }
  | { status: 'error'; detail: string };

const WIZARD_STEPS: { num: WizardStep; label: string }[] = [
  { num: 1, label: 'Create Account' },
  { num: 2, label: 'Connect Server' },
  { num: 3, label: 'Claim & Link' },
];

export function WelcomeOnboardingView({
  initialMode = 'welcome',
  initialWizardStep = 1,
  ecosystemSession,
  discoveringServers = false,
  onEcosystemSessionReady,
  onQrSignIn,
  onActivateDemo,
  onServerLinked,
  onSignOut,
  onActionResult,
}: WelcomeOnboardingViewProps) {
  const [mode, setMode] = useState<OnboardingMode>(initialMode);
  const [wizardStep, setWizardStep] = useState<WizardStep>(initialWizardStep);
  const [reconnecting, setReconnecting] = useState(false);

  // Sync mode/step if parent routes an already signed-in user with no servers straight to Step 2
  useEffect(() => {
    if (initialMode === 'wizard' && initialWizardStep === 2 && ecosystemSession) {
      setMode('wizard');
      setWizardStep(2);
    }
  }, [initialMode, initialWizardStep, ecosystemSession]);

  // Step 1: Account form state
  const [step1AuthMode, setStep1AuthMode] = useState<'signup' | 'signin'>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [step1Busy, setStep1Busy] = useState(false);
  const [step1Error, setStep1Error] = useState<string | null>(null);
  const [step1Notice, setStep1Notice] = useState<string | null>(null);

  // Step 2: Connect Server state
  const [serverUrlInput, setServerUrlInput] = useState('');
  const [serverNameInput, setServerNameInput] = useState('');
  const [testingConn, setTestingConn] = useState(false);
  const [step2Error, setStep2Error] = useState<string | null>(null);
  const [testedServer, setTestedServer] = useState<TestedServerInfo | null>(null);

  // Step 3: Claim & Link state
  const [ownershipCheck, setOwnershipCheck] = useState<OwnershipCheckState>({ status: 'idle' });
  const [claimingOrLinking, setClaimingOrLinking] = useState(false);
  const [step3Error, setStep3Error] = useState<string | null>(null);

  // Automatically check ownership when entering Step 3 on an already-claimed server
  useEffect(() => {
    if (mode !== 'wizard' || wizardStep !== 3 || !testedServer) return;
    if (!testedServer.claimed && testedServer.supabaseAuthEnabled) {
      setOwnershipCheck({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setOwnershipCheck({ status: 'checking' });
    setStep3Error(null);
    const probeClient = new AgentClient({ url: testedServer.normalizedUrl, apiKey: '' });
    void probeClient
      .authStatus()
      .then((st) => {
        if (cancelled) return;
        if (st.authenticated) {
          setOwnershipCheck({
            status: 'authorized',
            detail: st.user?.is_owner
              ? 'Ownership verified — your Ecosystem account owns this Home Server.'
              : 'Access verified — your Ecosystem account is authorized on this Home Server.',
          });
        } else if (st.access_denied) {
          setOwnershipCheck({
            status: 'denied',
            detail:
              st.detail ||
              'This Home Server is already claimed by another account. Ask the owner to add your User ID in Settings → Servers → Allowed Users.',
          });
        } else if (st.claimed === false) {
          setTestedServer((prev) => (prev ? { ...prev, claimed: false } : prev));
          setOwnershipCheck({ status: 'idle' });
        } else {
          setOwnershipCheck({
            status: 'error',
            detail: 'Could not verify ownership automatically. Make sure you are signed into the account that owns this server.',
          });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setOwnershipCheck({
          status: 'error',
          detail: err instanceof Error ? err.message : 'Unable to verify server ownership.',
        });
      });
    return () => {
      cancelled = true;
    };
  }, [mode, wizardStep, testedServer, ecosystemSession?.access_token]);

  const handleLoginAuthenticated = async (session: EcosystemSession | null) => {
    if (!session) return;
    setReconnecting(true);
    try {
      const nextRoute = await onEcosystemSessionReady(session, { fromWizard: false });
      if (nextRoute === 'wizard_step_2') {
        setMode('wizard');
        setWizardStep(2);
      }
    } finally {
      setReconnecting(false);
    }
  };

  const handleStep1Submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStep1Error(null);
    setStep1Notice(null);

    const validationErr = validateWizardAccount(email, password, step1AuthMode);
    if (validationErr) {
      setStep1Error(validationErr);
      return;
    }

    const trimmedEmail = email.trim();
    setStep1Busy(true);
    try {
      const res =
        step1AuthMode === 'signup'
          ? await ecosystemSignUp(trimmedEmail, password)
          : await ecosystemSignIn(trimmedEmail, password);

      if (res.session) {
        setCachedEcosystemAccessToken(res.session.access_token);
        setEmail(trimmedEmail);
        setPassword('');
        await onEcosystemSessionReady(res.session, { fromWizard: true });
        setWizardStep(2);
      } else if (step1AuthMode === 'signup') {
        setEmail(trimmedEmail);
        setPassword('');
        setStep1Notice(
          'Account created! Check your email to confirm your address, then switch to Sign In below.'
        );
        setStep1AuthMode('signin');
      } else {
        setStep1Error(
          'Sign-in did not return an active session. Please check your email for a confirmation link or try again.'
        );
      }
    } catch (err) {
      setStep1Error(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setStep1Busy(false);
    }
  };

  const handleTestConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    setStep2Error(null);
    setTestedServer(null);

    const { normalizedUrl, error } = validateWizardServerUrl(serverUrlInput);
    if (error) {
      setStep2Error(error);
      return;
    }

    setTestingConn(true);
    try {
      const probe = new AgentClient({ url: normalizedUrl, apiKey: '' });
      const health = await probe.health();
      let claim = { claimed: false, supabase_auth_enabled: true, server_name: health.server_name };
      try {
        const res = await probe.claimStatus();
        claim = {
          claimed: Boolean(res.claimed),
          supabase_auth_enabled: res.supabase_auth_enabled ?? true,
          server_name: res.server_name || health.server_name,
        };
      } catch {
        claim = { claimed: true, supabase_auth_enabled: true, server_name: health.server_name };
      }

      const resolvedName = serverNameInput.trim() || claim.server_name || health.server_name || 'Home Server';
      setServerUrlInput(normalizedUrl);
      setServerNameInput(resolvedName);
      setTestedServer({
        normalizedUrl,
        serverName: resolvedName,
        version: health.version,
        claimed: claim.claimed,
        supabaseAuthEnabled: claim.supabase_auth_enabled,
      });
    } catch (err) {
      setStep2Error(
        err instanceof Error
          ? err.message
          : 'Could not reach the Home Server. Check the URL, Wi-Fi, or Tailscale connection.'
      );
    } finally {
      setTestingConn(false);
    }
  };

  const handleClaimAndLink = async () => {
    if (!testedServer) return;
    setClaimingOrLinking(true);
    setStep3Error(null);

    const probe = new AgentClient({ url: testedServer.normalizedUrl, apiKey: '' });
    try {
      let canonicalName = serverNameInput.trim() || testedServer.serverName || 'Home Server';

      if (!testedServer.claimed && testedServer.supabaseAuthEnabled) {
        const claimed = await probe.claimServer();
        canonicalName = serverNameInput.trim() || claimed.server_name || canonicalName;
      }

      // Persist to Supabase `user_servers` so other devices & future updates auto-reconnect
      try {
        await upsertUserServer({
          server_name: canonicalName,
          server_url: testedServer.normalizedUrl,
          is_primary: true,
        });
      } catch (cloudErr) {
        onActionResult?.({
          ok: false,
          module: 'auth',
          action: 'link_server',
          message:
            cloudErr instanceof Error
              ? `Connected locally, but cloud server sync failed: ${cloudErr.message}`
              : 'Connected locally, but cloud server sync failed.',
          data: {},
        });
      }

      const profile: ServerProfile = {
        id: generateId(),
        name: canonicalName,
        url: testedServer.normalizedUrl,
        apiKey: '',
        createdAt: Date.now(),
      };

      onActionResult?.({
        ok: true,
        module: 'auth',
        action: testedServer.claimed ? 'link_server' : 'claim_server',
        message: testedServer.claimed
          ? `Linked '${canonicalName}' to your Ecosystem account.`
          : `Claimed '${canonicalName}' and linked to your Ecosystem account.`,
        data: {},
      });

      onServerLinked(profile);
    } catch (err) {
      setStep3Error(
        err instanceof Error ? err.message : 'Failed to claim or link Home Server.'
      );
    } finally {
      setClaimingOrLinking(false);
    }
  };

  const retryOwnershipCheck = () => {
    if (!testedServer) return;
    setTestedServer({ ...testedServer });
  };

  // Busy state while auto-discovering linked servers after login
  if (reconnecting || discoveringServers) {
    return (
      <div className="flex min-h-[75vh] items-center justify-center p-4">
        <div className="glass-modal w-full max-w-md rounded-3xl p-8 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] shadow-[0_0_24px_rgba(139,92,246,0.35)] dark:text-[#00F0FF]">
            <Loader2 className="h-7 w-7 animate-spin" />
          </div>
          <h2 className="text-lg font-bold tracking-tight text-ng-primary">
            Reconnecting Your Home Server...
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-ng-secondary">
            Checking your Power of Simple Ecosystem account for linked servers and verifying reachability.
          </p>
        </div>
      </div>
    );
  }

  // ==================== MODE 2: LOG IN / SIGN UP ====================
  if (mode === 'login') {
    return (
      <LoginView
        onBack={() => setMode('welcome')}
        onEcosystemAuthenticated={(session) => void handleLoginAuthenticated(session)}
        onQrSignIn={async (payload) => {
          setReconnecting(true);
          try {
            await onQrSignIn(payload);
          } finally {
            setReconnecting(false);
          }
        }}
      />
    );
  }

  // ==================== MODE 3: 3-STEP GUIDED WIZARD ====================
  if (mode === 'wizard') {
    return (
      <div className="flex min-h-[78vh] items-center justify-center p-4">
        <div className="glass-modal w-full max-w-lg rounded-3xl p-6 sm:p-8">
          <div className="mb-5 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                if (wizardStep === 1) {
                  setMode('welcome');
                } else if (wizardStep === 2) {
                  setWizardStep(1);
                } else {
                  setWizardStep(2);
                }
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-ng-secondary transition hover:text-ng-primary"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {wizardStep === 1 ? 'Back to Welcome' : `Back to Step ${wizardStep - 1}`}
            </button>
            <span className="rounded-full border border-[#8B5CF6]/35 bg-[#8B5CF6]/12 px-2.5 py-1 text-[11px] font-semibold text-[#8B5CF6] dark:text-[#00F0FF]">
              Step {wizardStep} of 3
            </span>
          </div>

          {/* Numbered Stepper */}
          <ol className="mb-6 grid grid-cols-3 gap-2">
            {WIZARD_STEPS.map((s) => {
              const completed = s.num < wizardStep;
              const current = s.num === wizardStep;
              return (
                <li
                  key={s.num}
                  className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-[11px] font-semibold transition ${
                    current
                      ? 'border-[#8B5CF6]/55 bg-[#8B5CF6]/15 text-ng-primary shadow-[0_0_16px_rgba(139,92,246,0.2)]'
                      : completed
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-500 dark:text-emerald-300'
                        : 'border-ng-subtle bg-white/[0.02] text-ng-muted'
                  }`}
                >
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                      current
                        ? 'bg-gradient-to-br from-[#8B5CF6] to-[#00F0FF] text-white'
                        : completed
                          ? 'bg-emerald-500/25 text-emerald-400'
                          : 'bg-white/10 text-ng-muted'
                    }`}
                  >
                    {completed ? <Check className="h-3 w-3" /> : s.num}
                  </span>
                  <span className="truncate">{s.label}</span>
                </li>
              );
            })}
          </ol>

          {/* STEP 1: CREATE ECOSYSTEM ACCOUNT */}
          {wizardStep === 1 && (
            <div>
              <div className="mb-5 flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
                  <Cloud className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-lg font-bold tracking-tight text-ng-primary">
                    {ecosystemSession
                      ? 'Ecosystem Account Ready'
                      : step1AuthMode === 'signup'
                        ? 'Create Your Ecosystem Account'
                        : 'Sign In to Your Ecosystem Account'}
                  </h2>
                  <p className="text-xs text-ng-secondary">
                    One unified account unlocks your Home Server across all devices and updates.
                  </p>
                </div>
              </div>

              {ecosystemSession ? (
                <div className="space-y-4">
                  <div className="glass-well flex items-center gap-3 rounded-2xl border-emerald-500/35 p-4">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                      <UserCheck className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-ng-primary">Signed In</p>
                      <p className="truncate text-xs text-ng-secondary">
                        {ecosystemSession.user?.email || ecosystemSession.user?.id}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button
                      type="button"
                      onClick={() => setWizardStep(2)}
                      className="btn-neon inline-flex flex-1 items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold"
                    >
                      Continue to Step 2
                      <ArrowRight className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await ecosystemSignOut().catch(() => {});
                        await onSignOut();
                      }}
                      className="btn-glass rounded-xl px-4 py-2.5 text-xs font-semibold text-ng-secondary"
                    >
                      Switch Account
                    </button>
                  </div>
                </div>
              ) : (
                <form
                  key={step1AuthMode}
                  method="post"
                  autoComplete="on"
                  onSubmit={handleStep1Submit}
                  className="space-y-4"
                >
                  <div>
                    <label
                      htmlFor="wizard-email"
                      className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ng-secondary"
                    >
                      <Mail className="h-3.5 w-3.5 text-ng-muted" /> Email
                    </label>
                    <input
                      id="wizard-email"
                      name="email"
                      type="email"
                      inputMode="email"
                      autoComplete="username"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      required
                      autoFocus
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="wizard-password"
                      className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ng-secondary"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-ng-muted" /> Password
                    </label>
                    <div className="relative">
                      <input
                        id="wizard-password"
                        name={step1AuthMode === 'signup' ? 'new-password' : 'password'}
                        type={showPassword ? 'text' : 'password'}
                        autoComplete={step1AuthMode === 'signup' ? 'new-password' : 'current-password'}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        required
                        minLength={step1AuthMode === 'signup' ? 8 : undefined}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={
                          step1AuthMode === 'signup' ? 'At least 8 characters' : 'Enter your password'
                        }
                        className="glass-input w-full rounded-xl py-2.5 pl-3.5 pr-10 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute inset-y-0 right-0 flex items-center px-3 text-ng-muted transition hover:text-ng-primary"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>

                  {step1Notice && (
                    <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/12 p-3 text-xs text-emerald-600 dark:text-emerald-300">
                      {step1Notice}
                    </div>
                  )}

                  {step1Error && (
                    <div className="flex items-start gap-2 rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/12 p-3 text-xs text-[#FF2A85]">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{step1Error}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={step1Busy}
                    className="btn-neon inline-flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold disabled:opacity-50"
                  >
                    {step1Busy ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {step1AuthMode === 'signup' ? 'Creating Account...' : 'Signing In...'}
                      </>
                    ) : (
                      <>
                        {step1AuthMode === 'signup' ? 'Create Account & Continue' : 'Sign In & Continue'}
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setStep1AuthMode((m) => (m === 'signup' ? 'signin' : 'signup'));
                      setStep1Error(null);
                      setStep1Notice(null);
                    }}
                    className="w-full text-center text-xs font-medium text-ng-secondary hover:text-ng-primary"
                  >
                    {step1AuthMode === 'signup'
                      ? 'Already have an account? Sign in instead'
                      : 'Need a new account? Create one'}
                  </button>
                </form>
              )}
            </div>
          )}

          {/* STEP 2: CONNECT YOUR HOME SERVER */}
          {wizardStep === 2 && (
            <div>
              <div className="mb-5 flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
                  <Server className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-lg font-bold tracking-tight text-ng-primary">
                    Connect Your Home Server
                  </h2>
                  <p className="text-xs text-ng-secondary">
                    Enter your LAN IP or Tailscale HTTPS address and test the connection.
                  </p>
                </div>
              </div>

              <form onSubmit={handleTestConnection} className="space-y-4">
                <div>
                  <label
                    htmlFor="wizard-server-url"
                    className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ng-secondary"
                  >
                    <Globe className="h-3.5 w-3.5 text-ng-muted" /> Home Server URL
                  </label>
                  <input
                    id="wizard-server-url"
                    type="text"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    required
                    autoFocus
                    value={serverUrlInput}
                    onChange={(e) => {
                      setServerUrlInput(e.target.value);
                      setTestedServer(null);
                      setStep2Error(null);
                    }}
                    placeholder="https://home.tail1234.ts.net or 192.168.1.50:8420"
                    className="glass-input w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
                  />
                  <p className="mt-1.5 text-[11px] text-ng-muted">
                    Trailing slashes and spaces are trimmed automatically.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="wizard-server-name"
                    className="mb-1.5 block text-xs font-medium text-ng-secondary"
                  >
                    Display Name (optional)
                  </label>
                  <input
                    id="wizard-server-name"
                    type="text"
                    value={serverNameInput}
                    onChange={(e) => setServerNameInput(e.target.value)}
                    placeholder="Home Server"
                    className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                  />
                </div>

                {step2Error && (
                  <div className="flex items-start gap-2 rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/12 p-3 text-xs text-[#FF2A85]">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{step2Error}</span>
                  </div>
                )}

                {testedServer && (
                  <div className="glass-well rounded-2xl border-emerald-500/40 p-3.5">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <div className="min-w-0 flex-1 text-xs">
                        <p className="font-bold text-ng-primary">
                          Connected to {testedServer.serverName}{' '}
                          <span className="font-mono font-normal text-ng-muted">
                            (v{testedServer.version})
                          </span>
                        </p>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-ng-muted">
                          {testedServer.normalizedUrl}
                        </p>
                        <p className="mt-1 text-[11px] font-medium text-emerald-500 dark:text-emerald-300">
                          {!testedServer.claimed && testedServer.supabaseAuthEnabled
                            ? 'Server is unclaimed — ready to claim in Step 3.'
                            : 'Server is claimed — we will verify your ownership in Step 3.'}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-2 sm:flex-row">
                  <button
                    type="submit"
                    disabled={testingConn}
                    className={`${
                      testedServer ? 'btn-glass' : 'btn-neon'
                    } inline-flex flex-1 items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold disabled:opacity-50`}
                  >
                    {testingConn ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Testing Connection...
                      </>
                    ) : (
                      <>
                        <RefreshCw className="h-4 w-4" />
                        Test Connection
                      </>
                    )}
                  </button>

                  {testedServer && (
                    <button
                      type="button"
                      onClick={() => setWizardStep(3)}
                      className="btn-neon inline-flex flex-1 items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold"
                    >
                      Next: Claim &amp; Link
                      <ArrowRight className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </form>
            </div>
          )}

          {/* STEP 3: CLAIM & LINK SERVER */}
          {wizardStep === 3 && testedServer && (
            <div>
              <div className="mb-5 flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-lg font-bold tracking-tight text-ng-primary">
                    {!testedServer.claimed && testedServer.supabaseAuthEnabled
                      ? 'Claim This Home Server'
                      : 'Verify & Link Home Server'}
                  </h2>
                  <p className="text-xs text-ng-secondary">
                    {testedServer.serverName} · {testedServer.normalizedUrl}
                  </p>
                </div>
              </div>

              {!testedServer.claimed && testedServer.supabaseAuthEnabled ? (
                <div className="space-y-4">
                  <div className="glass-well rounded-2xl p-4 text-xs leading-relaxed text-ng-secondary">
                    This Home Server has not been claimed yet. Claiming locks ownership to{' '}
                    <span className="font-semibold text-ng-primary">
                      {ecosystemSession?.user?.email || ecosystemSession?.user?.id}
                    </span>{' '}
                    and automatically saves it to your Power of Simple Ecosystem account so future
                    updates and companion apps reconnect automatically.
                  </div>

                  {step3Error && (
                    <div className="flex items-start gap-2 rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/12 p-3 text-xs text-[#FF2A85]">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{step3Error}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={claimingOrLinking}
                    onClick={() => void handleClaimAndLink()}
                    className="btn-neon inline-flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-semibold disabled:opacity-50"
                  >
                    {claimingOrLinking ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Claiming &amp; Linking...
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-4 w-4" />
                        Claim This Home Server
                      </>
                    )}
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  {ownershipCheck.status === 'checking' && (
                    <div className="glass-well flex items-center gap-3 rounded-2xl p-4 text-xs text-ng-secondary">
                      <Loader2 className="h-4 w-4 animate-spin text-[#8B5CF6] dark:text-[#00F0FF]" />
                      Verifying ownership on {testedServer.serverName}...
                    </div>
                  )}

                  {ownershipCheck.status === 'authorized' && (
                    <div className="glass-well flex items-start gap-2.5 rounded-2xl border-emerald-500/40 p-4 text-xs">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <div className="space-y-1">
                        <p className="font-bold text-ng-primary">Ownership Confirmed</p>
                        <p className="text-ng-secondary">{ownershipCheck.detail}</p>
                      </div>
                    </div>
                  )}

                  {ownershipCheck.status === 'denied' && (
                    <div className="space-y-3">
                      <div className="flex items-start gap-2 rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/12 p-3.5 text-xs text-[#FF2A85]">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{ownershipCheck.detail}</span>
                      </div>
                      {ecosystemSession?.user?.id && (
                        <p className="glass-well break-all rounded-xl px-3 py-2 font-mono text-[11px] text-ng-muted">
                          Your User ID: {ecosystemSession.user.id}
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={retryOwnershipCheck}
                        className="btn-glass inline-flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-semibold"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Retry Access Check
                      </button>
                    </div>
                  )}

                  {ownershipCheck.status === 'error' && (
                    <div className="space-y-3">
                      <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/12 p-3 text-xs text-amber-500 dark:text-amber-300">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{ownershipCheck.detail}</span>
                      </div>
                      <button
                        type="button"
                        onClick={retryOwnershipCheck}
                        className="btn-glass inline-flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-semibold"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Retry Verification
                      </button>
                    </div>
                  )}

                  {step3Error && (
                    <div className="flex items-start gap-2 rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/12 p-3 text-xs text-[#FF2A85]">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{step3Error}</span>
                    </div>
                  )}

                  {ownershipCheck.status === 'authorized' && (
                    <button
                      type="button"
                      disabled={claimingOrLinking}
                      onClick={() => void handleClaimAndLink()}
                      className="btn-neon inline-flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-semibold disabled:opacity-50"
                    >
                      {claimingOrLinking ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Linking Home Server...
                        </>
                      ) : (
                        <>
                          Save &amp; Open Home Dashboard
                          <ArrowRight className="h-4 w-4" />
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ==================== MODE 1: WELCOME SCREEN (3 CLEAR PATHS) ====================
  const PATH_ICONS = {
    login: LogIn,
    setup: Wand2,
    demo: Sparkles,
  } as const;

  const handleSelectWelcomePath = (id: 'login' | 'setup' | 'demo') => {
    if (id === 'login') {
      setMode('login');
      return;
    }
    if (id === 'setup') {
      setMode('wizard');
      setWizardStep(ecosystemSession ? 2 : 1);
      return;
    }
    onActivateDemo();
  };

  return (
    <div className="flex min-h-[82vh] items-center justify-center p-4">
      <div className="w-full max-w-xl">
        {/* Hero Brand Header */}
        <div className="mb-7 text-center">
          <div className="mx-auto mb-4 flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-[#8B5CF6]/25 via-[#8B5CF6]/10 to-[#00F0FF]/20 p-2 shadow-[0_0_38px_rgba(139,92,246,0.4)] ring-1 ring-white/10">
            <img
              src="/logo.png"
              alt="Power of Simple"
              className="h-full w-full rounded-2xl object-cover"
            />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-ng-primary sm:text-3xl">
            Power of Simple
          </h1>
          <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-ng-secondary sm:text-sm">
            Monitor and manage your self-hosted apps, storage, downloads, and VPN security from anywhere.
          </p>
        </div>

        {/* 3 Clear Paths */}
        <div className="space-y-3">
          {WELCOME_PATHS.map((path) => {
            const Icon = PATH_ICONS[path.id];
            const isPrimary = Boolean(path.primary);
            return (
              <button
                key={path.id}
                type="button"
                onClick={() => handleSelectWelcomePath(path.id)}
                className={`group flex w-full items-center gap-4 rounded-2xl p-4 text-left transition active:scale-[0.99] sm:p-5 ${
                  isPrimary
                    ? 'glass-modal border-[#8B5CF6]/55 shadow-[0_0_28px_rgba(139,92,246,0.22)] hover:border-[#00F0FF]/60'
                    : 'glass-panel hover:border-[#8B5CF6]/45'
                }`}
              >
                <div
                  className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl transition ${
                    isPrimary
                      ? 'bg-gradient-to-br from-[#8B5CF6] to-[#00F0FF] text-white shadow-[0_0_20px_rgba(139,92,246,0.45)]'
                      : path.id === 'demo'
                        ? 'bg-amber-500/15 text-amber-400 group-hover:bg-amber-500/25'
                        : 'bg-[#8B5CF6]/15 text-[#8B5CF6] group-hover:bg-[#8B5CF6]/25 dark:text-[#00F0FF]'
                  }`}
                >
                  <Icon className="h-5 w-5" />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-ng-primary sm:text-[15px]">
                      {path.title}
                    </span>
                    {isPrimary && (
                      <span className="rounded-full bg-[#8B5CF6]/20 px-2 py-0.5 text-[10px] font-semibold text-[#8B5CF6] dark:text-[#00F0FF]">
                        Recommended
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-ng-secondary">{path.subtitle}</p>
                </div>

                <ArrowRight
                  className={`h-4 w-4 shrink-0 transition group-hover:translate-x-0.5 ${
                    isPrimary ? 'text-[#8B5CF6] dark:text-[#00F0FF]' : 'text-ng-muted'
                  }`}
                />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
