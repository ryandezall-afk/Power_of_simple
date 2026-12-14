import { useState } from 'react';
import { AlertCircle, Cloud, KeyRound, Lock, Mail, QrCode, ShieldCheck, User } from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import {
  isEcosystemConfigured,
  signIn as ecosystemSignIn,
  signUp as ecosystemSignUp,
  type Session as EcosystemSession,
} from '../../lib/ecosystem';
import type { AuthUser } from '../../types';
import { LazyQrScannerModal } from '../modals/LazyQrScannerModal';

interface LoginViewProps {
  client: AgentClient;
  serverName: string;
  initialized: boolean;
  onAuthenticated: (user: AuthUser) => void;
  onEcosystemAuthenticated?: (session: EcosystemSession | null) => void;
  onQrSignIn?: (payload: string) => Promise<void>;
}

export function LoginView({
  client,
  serverName,
  initialized,
  onAuthenticated,
  onEcosystemAuthenticated,
  onQrSignIn,
}: LoginViewProps) {
  const supabaseAvailable = isEcosystemConfigured();
  const [authMode, setAuthMode] = useState<'ecosystem' | 'local'>(
    supabaseAvailable ? 'ecosystem' : 'local'
  );
  const [ecosystemRegister, setEcosystemRegister] = useState(false);

  const [email, setEmail] = useState('');
  const [username, setUsername] = useState(initialized ? '' : 'admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (authMode === 'ecosystem') {
      if (ecosystemRegister) {
        if (password.length < 8) {
          setError('Password must be at least 8 characters.');
          return;
        }
        if (password !== confirmPassword) {
          setError('Passwords do not match.');
          return;
        }
      }
      setSubmitting(true);
      try {
        const res = ecosystemRegister
          ? await ecosystemSignUp(email, password)
          : await ecosystemSignIn(email, password);
        if (res.session) {
          onEcosystemAuthenticated?.(res.session);
        } else if (ecosystemRegister) {
          setNotice('Account created! Check your email to confirm your address, then sign in.');
          setEcosystemRegister(false);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Ecosystem authentication failed');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!initialized) {
      if (password.length < 8) {
        setError('Password must be at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }
    setSubmitting(true);
    try {
      const res = initialized
        ? await client.authLogin(username, password)
        : await client.authSetup(username, password);
      onAuthenticated(res.user);
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Authentication failed';
      try {
        const idx = raw.indexOf('{');
        if (idx >= 0) {
          const parsed = JSON.parse(raw.slice(idx));
          setError(parsed.detail || raw);
          return;
        }
      } catch {
        // ignore JSON parse failure
      }
      setError(raw);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-[75vh] items-center justify-center p-4">
      <div className="glass-modal w-full max-w-md rounded-3xl p-7">
        <div className="mb-5 flex items-center gap-3.5">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] shadow-[0_0_20px_rgba(139,92,246,0.3)] dark:text-[#00F0FF]">
            {authMode === 'ecosystem' ? (
              <Cloud className="h-5 w-5" />
            ) : initialized ? (
              <Lock className="h-5 w-5" />
            ) : (
              <ShieldCheck className="h-5 w-5" />
            )}
          </div>
          <div>
            <h2 className="text-lg font-bold tracking-tight text-ng-primary">
              {authMode === 'ecosystem'
                ? ecosystemRegister
                  ? 'Create Ecosystem Account'
                  : 'Ecosystem Sign In'
                : initialized
                  ? 'Sign In'
                  : 'Create Admin Account'}
            </h2>
            <p className="text-xs text-ng-secondary">
              {serverName} ·{' '}
              {authMode === 'ecosystem'
                ? 'Unified login across Power of Simple, Nocturne & Music'
                : initialized
                  ? 'Local server account'
                  : 'First-time local security setup'}
            </p>
          </div>
        </div>

        {supabaseAvailable && (
          <div className="glass-well mb-5 grid grid-cols-2 gap-1.5 rounded-xl p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setAuthMode('ecosystem');
                setError(null);
                setNotice(null);
              }}
              className={`rounded-lg py-1.5 transition ${
                authMode === 'ecosystem'
                  ? 'btn-neon'
                  : 'text-ng-secondary hover:text-ng-primary'
              }`}
            >
              Ecosystem Cloud
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('local');
                setError(null);
                setNotice(null);
              }}
              className={`rounded-lg py-1.5 transition ${
                authMode === 'local'
                  ? 'btn-neon'
                  : 'text-ng-secondary hover:text-ng-primary'
              }`}
            >
              Local Server
            </button>
          </div>
        )}

        <form
          method="post"
          autoComplete="on"
          onSubmit={handleSubmit}
          className="space-y-4"
        >
          {authMode === 'ecosystem' ? (
            <div>
              <label htmlFor="pos-email" className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ng-secondary">
                <Mail className="h-3.5 w-3.5 text-ng-muted" /> Email
              </label>
              <input
                id="pos-email"
                name="email"
                type="email"
                autoComplete="email"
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
          ) : (
            <div>
              <label htmlFor="pos-username" className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ng-secondary">
                <User className="h-3.5 w-3.5 text-ng-muted" /> Username
              </label>
              <input
                id="pos-username"
                name="username"
                type="text"
                inputMode="text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
          )}

          <div>
            <label htmlFor="pos-password" className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ng-secondary">
              <KeyRound className="h-3.5 w-3.5 text-ng-muted" /> Password
            </label>
            <input
              id="pos-password"
              name="password"
              type="password"
              autoComplete={
                (authMode === 'ecosystem' && ecosystemRegister) || (authMode === 'local' && !initialized)
                  ? 'new-password'
                  : 'current-password'
              }
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={
                (authMode === 'ecosystem' && ecosystemRegister) || (authMode === 'local' && !initialized)
                  ? 'At least 8 characters'
                  : 'Enter your password'
              }
              className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
          </div>

          {((authMode === 'ecosystem' && ecosystemRegister) || (authMode === 'local' && !initialized)) && (
            <div>
              <label htmlFor="pos-confirm-password" className="mb-1.5 block text-xs font-medium text-ng-secondary">
                Confirm Password
              </label>
              <input
                id="pos-confirm-password"
                name="confirm-password"
                type="password"
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
          )}

          {notice && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/12 p-3 text-xs text-emerald-600 dark:text-emerald-300">
              {notice}
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/12 p-3 text-xs text-[#FF2A85]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="btn-neon w-full rounded-xl py-2.5 text-sm font-semibold disabled:opacity-50"
          >
            {submitting
              ? authMode === 'ecosystem'
                ? ecosystemRegister
                  ? 'Creating Account...'
                  : 'Signing in...'
                : initialized
                  ? 'Signing in...'
                  : 'Creating Admin...'
              : authMode === 'ecosystem'
                ? ecosystemRegister
                  ? 'Create Ecosystem Account'
                  : 'Sign In'
                : initialized
                  ? 'Sign In'
                  : 'Create Admin & Enter'}
          </button>

          {authMode === 'ecosystem' && (
            <button
              type="button"
              onClick={() => {
                setEcosystemRegister((v) => !v);
                setError(null);
                setNotice(null);
              }}
              className="w-full text-center text-xs font-medium text-ng-secondary hover:text-ng-primary"
            >
              {ecosystemRegister ? 'Already have an account? Sign in' : 'Need an account? Create one'}
            </button>
          )}

          {onQrSignIn && (authMode === 'ecosystem' || initialized) && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => setScannerOpen(true)}
              className="btn-glass inline-flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-semibold"
            >
              <QrCode className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
              Scan Sign-In QR Code
            </button>
          )}
        </form>
      </div>

      <LazyQrScannerModal
        open={scannerOpen}
        title="Scan Sign-In QR Code"
        subtitle="Open Settings on an already signed-in device and show the Quick Phone Sign-In QR."
        onClose={() => setScannerOpen(false)}
        onScan={async (payload) => {
          setScannerOpen(false);
          if (!onQrSignIn) return;
          setError(null);
          setSubmitting(true);
          try {
            await onQrSignIn(payload);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'QR sign-in failed');
          } finally {
            setSubmitting(false);
          }
        }}
      />
    </div>
  );
}
