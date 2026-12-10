import { useState } from 'react';
import { AlertCircle, KeyRound, Lock, QrCode, ShieldCheck, User } from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import type { AuthUser } from '../../types';
import { LazyQrScannerModal } from '../modals/LazyQrScannerModal';

interface LoginViewProps {
  client: AgentClient;
  serverName: string;
  initialized: boolean;
  onAuthenticated: (user: AuthUser) => void;
  onQrSignIn?: (payload: string) => Promise<void>;
}

export function LoginView({ client, serverName, initialized, onAuthenticated, onQrSignIn }: LoginViewProps) {
  const [username, setUsername] = useState(initialized ? '' : 'admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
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
        <div className="mb-6 flex items-center gap-3.5">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] shadow-[0_0_20px_rgba(139,92,246,0.3)] dark:text-[#00F0FF]">
            {initialized ? <Lock className="h-5 w-5" /> : <ShieldCheck className="h-5 w-5" />}
          </div>
          <div>
            <h2 className="text-lg font-bold tracking-tight text-ng-primary">
              {initialized ? 'Sign In' : 'Create Admin Account'}
            </h2>
            <p className="text-xs text-ng-secondary">
              {serverName} · {initialized ? 'Protected by scrypt + rate limiting' : 'First-time security setup'}
            </p>
          </div>
        </div>

        <form
          method="post"
          action={initialized ? '/api/auth/login' : '/api/auth/setup'}
          autoComplete="on"
          onSubmit={handleSubmit}
          className="space-y-4"
        >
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

          <div>
            <label htmlFor="pos-password" className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ng-secondary">
              <KeyRound className="h-3.5 w-3.5 text-ng-muted" /> Password
            </label>
            <input
              id="pos-password"
              name="password"
              type="password"
              autoComplete={initialized ? 'current-password' : 'new-password'}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={initialized ? 'Enter your password' : 'At least 8 characters'}
              className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
          </div>

          {!initialized && (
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
              ? initialized
                ? 'Signing in...'
                : 'Creating Admin...'
              : initialized
                ? 'Sign In'
                : 'Create Admin & Enter'}
          </button>

          {initialized && onQrSignIn && (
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
        subtitle="Open Settings on an already signed-in device and show the Mobile Quick Sign-In QR."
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
