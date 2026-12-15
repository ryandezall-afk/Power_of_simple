import { useState } from 'react';
import { AlertCircle, ArrowLeft, Cloud, Eye, EyeOff, KeyRound, Mail, QrCode } from 'lucide-react';
import {
  signIn as ecosystemSignIn,
  signUp as ecosystemSignUp,
  type Session as EcosystemSession,
} from '../../lib/ecosystem';
import { LazyQrScannerModal } from '../modals/LazyQrScannerModal';

interface LoginViewProps {
  serverName?: string;
  initialMode?: 'signin' | 'signup';
  onBack?: () => void;
  onEcosystemAuthenticated?: (session: EcosystemSession | null) => void;
  onQrSignIn?: (payload: string) => Promise<void>;
}

export function LoginView({
  serverName,
  initialMode = 'signin',
  onBack,
  onEcosystemAuthenticated,
  onQrSignIn,
}: LoginViewProps) {
  const [isRegister, setIsRegister] = useState(initialMode === 'signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Please enter your email address.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }
    if (isRegister && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    setSubmitting(true);
    try {
      const res = isRegister
        ? await ecosystemSignUp(trimmedEmail, password)
        : await ecosystemSignIn(trimmedEmail, password);
      if (res.session) {
        setEmail(trimmedEmail);
        setPassword('');
        onEcosystemAuthenticated?.(res.session);
      } else if (isRegister) {
        setEmail(trimmedEmail);
        setNotice('Account created! Check your email to confirm your address, then sign in.');
        setIsRegister(false);
        setPassword('');
      } else {
        setError('Sign-in did not return an active session. Please check your email for a confirmation link or try again.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ecosystem authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-[75vh] items-center justify-center p-4">
      <div className="glass-modal w-full max-w-md rounded-3xl p-7">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-ng-secondary transition hover:text-ng-primary"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Welcome
          </button>
        )}
        <div className="mb-5 flex items-center gap-3.5">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] shadow-[0_0_20px_rgba(139,92,246,0.3)] dark:text-[#00F0FF]">
            <Cloud className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold tracking-tight text-ng-primary">
              {isRegister ? 'Create Ecosystem Account' : 'Power of Simple Sign In'}
            </h2>
            <p className="text-xs text-ng-secondary">
              {serverName ? `${serverName} · ` : ''}Unified account across Power of Simple, Nocturne &amp; Music
            </p>
          </div>
        </div>

        <form
          key={isRegister ? 'signup' : 'signin'}
          method="post"
          autoComplete="on"
          onSubmit={handleSubmit}
          className="space-y-4"
        >
          <div>
            <label htmlFor="pos-email" className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ng-secondary">
              <Mail className="h-3.5 w-3.5 text-ng-muted" /> Email
            </label>
            <input
              id="pos-email"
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
            <label htmlFor="pos-password" className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ng-secondary">
              <KeyRound className="h-3.5 w-3.5 text-ng-muted" /> Password
            </label>
            <div className="relative">
              <input
                id="pos-password"
                name={isRegister ? 'new-password' : 'password'}
                type={showPassword ? 'text' : 'password'}
                autoComplete={isRegister ? 'new-password' : 'current-password'}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
                minLength={isRegister ? 8 : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isRegister ? 'At least 8 characters' : 'Enter your password'}
                className="glass-input w-full rounded-xl py-2.5 pl-3.5 pr-10 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                title={showPassword ? 'Hide password' : 'Show password'}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-ng-muted transition hover:text-ng-primary"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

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
              ? isRegister
                ? 'Creating Account...'
                : 'Signing in...'
              : isRegister
                ? 'Create Ecosystem Account'
                : 'Sign In'}
          </button>

          <button
            type="button"
            onClick={() => {
              setIsRegister((v) => !v);
              setError(null);
              setNotice(null);
            }}
            className="w-full text-center text-xs font-medium text-ng-secondary hover:text-ng-primary"
          >
            {isRegister ? 'Already have an account? Sign in' : 'Need an account? Create one'}
          </button>

          {onQrSignIn && (
            <div className="border-t border-ng-subtle pt-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setScannerOpen(true)}
                className="btn-glass inline-flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-semibold"
              >
                <QrCode className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                Quick Phone Sign-In (QR)
              </button>
            </div>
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
