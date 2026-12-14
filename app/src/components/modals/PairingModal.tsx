import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { AlertCircle, Camera, CheckCircle2, Eye, EyeOff, KeyRound, QrCode, Server, X } from 'lucide-react';
import { AgentClient, normalizeAgentUrl } from '../../lib/api';
import { parseEcosystemQrPayload } from '../../lib/ecosystem';
import { encodePairingPayload, generateId, parsePairingPayload } from '../../lib/storage';
import { useEscapeKey } from '../../lib/useEscapeKey';
import type { ServerProfile } from '../../types';
import { LazyQrScannerModal } from './LazyQrScannerModal';

interface PairingModalProps {
  open: boolean;
  onClose: () => void;
  onSave: (profile: ServerProfile) => void;
  initialServer?: ServerProfile | null;
  onQrSignIn?: (payload: string) => Promise<void>;
}

export function PairingModal({ open, onClose, onSave, initialServer, onQrSignIn }: PairingModalProps) {
  const [name, setName] = useState(initialServer?.name ?? '');
  const [url, setUrl] = useState(initialServer?.url ?? '');
  const [apiKey, setApiKey] = useState(initialServer?.apiKey ?? '');
  const [showApiKey, setShowApiKey] = useState(false);
  const [qrInput, setQrInput] = useState('');
  const [testing, setTesting] = useState(false);
  const [testStatus, setTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [showQrShare, setShowQrShare] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  useEscapeKey(open && !scannerOpen, onClose);

  if (!open) return null;

  const handleImportPayload = async () => {
    const trimmed = qrInput.trim();
    if (!trimmed) {
      setTestStatus({ ok: false, msg: 'Paste a QR or pairing payload first.' });
      return;
    }
    const ecoQr = parseEcosystemQrPayload(trimmed);
    if (ecoQr && onQrSignIn) {
      setTesting(true);
      setTestStatus(null);
      try {
        await onQrSignIn(trimmed);
        setQrInput('');
        onClose();
      } catch (err) {
        setTestStatus({ ok: false, msg: err instanceof Error ? err.message : 'QR sign-in failed.' });
      } finally {
        setTesting(false);
      }
      return;
    }
    const parsed = parsePairingPayload(trimmed);
    if (!parsed) {
      setTestStatus({ ok: false, msg: 'Invalid QR / pairing payload.' });
      return;
    }
    setName(parsed.name);
    setUrl(parsed.url);
    setApiKey(parsed.apiKey);
    setQrInput('');
    setTestStatus({ ok: true, msg: 'Pairing payload imported. Click Test & Save.' });
  };

  const handleTestAndSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleanUrl = normalizeAgentUrl(url);
    if (!cleanUrl) {
      setTestStatus({ ok: false, msg: 'Server URL is required.' });
      return;
    }
    setTesting(true);
    setTestStatus(null);
    try {
      let resolvedKey = apiKey.trim();
      let resolvedName = name.trim();

      const probeClient = new AgentClient({ url: cleanUrl, apiKey: resolvedKey });
      const health = await probeClient.health();
      if (!resolvedName && health.server_name) {
        resolvedName = health.server_name;
      }

      if (!resolvedKey && health.auto_pair) {
        try {
          const paired = await AgentClient.autoPair(cleanUrl);
          resolvedKey = paired.api_key;
          if (!resolvedName && paired.server_name) {
            resolvedName = paired.server_name;
          }
        } catch {
          // Auto-pair may be disabled; Supabase Ecosystem auth handles authentication.
        }
      }

      const profile: ServerProfile = {
        id: initialServer?.id ?? generateId(),
        name: resolvedName || 'Home Server',
        url: cleanUrl,
        apiKey: resolvedKey,
        createdAt: initialServer?.createdAt ?? Date.now(),
      };
      onSave(profile);
      onClose();
    } catch (err) {
      setTestStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Failed to connect to server agent',
      });
    } finally {
      setTesting(false);
    }
  };

  const qrPayload = url.trim() && apiKey.trim()
    ? encodePairingPayload({ name: name.trim() || 'Home Server', url: url.trim(), apiKey: apiKey.trim() })
    : '';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
      <div className="glass-modal w-full max-w-lg rounded-2xl p-6">
        <div className="mb-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
              <Server className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold tracking-tight text-ng-primary">
                {initialServer ? 'Edit Server' : 'Pair New Server'}
              </h2>
              <p className="text-xs text-ng-secondary">Connect via LAN, Tailscale, or custom domain</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="btn-glass rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleTestAndSave} className="space-y-4">
          <div className="glass-well rounded-xl p-3">
            <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ng-secondary">
              <QrCode className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
              Paste QR / Pairing Payload (optional)
            </label>
            <div className="space-y-2">
              <input
                type="text"
                value={qrInput}
                onChange={(e) => setQrInput(e.target.value)}
                placeholder='pos://ecosystem-signin?... or pos://pair?...'
                className="glass-input w-full rounded-lg px-3 py-1.5 text-xs"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => void handleImportPayload()}
                  className="btn-glass flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                >
                  Import
                </button>
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => setScannerOpen(true)}
                  className="btn-neon inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                >
                  <Camera className="h-3.5 w-3.5" />
                  Scan
                </button>
              </div>
            </div>
          </div>

          <div>
            <label htmlFor="pair-server-url" className="mb-1 block text-xs font-medium text-ng-secondary">
              Server URL <span className="text-[#FF2A85]">*</span>
            </label>
            <input
              id="pair-server-url"
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="http://192.168.1.50:8420 or https://my-server.ts.net"
              className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
            />
          </div>

          <div>
            <label htmlFor="pair-server-name" className="mb-1 block text-xs font-medium text-ng-secondary">
              Server Name <span className="text-ng-muted">(optional)</span>
            </label>
            <input
              id="pair-server-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Auto-detected from server if blank"
              className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
            />
          </div>

          <div>
            <label htmlFor="pair-server-key" className="mb-1 flex items-center gap-1.5 text-xs font-medium text-ng-secondary">
              <KeyRound className="h-3.5 w-3.5 text-ng-muted" />
              Legacy API Key <span className="text-ng-muted">(optional — leave blank for Ecosystem Account)</span>
            </label>
            <div className="relative">
              <input
                id="pair-server-key"
                type={showApiKey ? 'text' : 'password'}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Leave blank when using Power of Simple Account"
                className="glass-input w-full rounded-xl py-2 pl-3.5 pr-10 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowApiKey((v) => !v)}
                aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-ng-muted hover:text-ng-primary"
              >
                {showApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {qrPayload && (
            <div>
              <button
                type="button"
                onClick={() => setShowQrShare((v) => !v)}
                className="text-xs font-semibold text-[#8B5CF6] hover:underline dark:text-[#00F0FF]"
              >
                {showQrShare ? 'Hide Pairing QR Code' : 'Show Pairing QR Code (for mobile)'}
              </button>
              {showQrShare && (
                <div className="mt-2 flex flex-col items-center rounded-xl bg-white p-4 shadow-md">
                  <QRCodeSVG value={qrPayload} size={160} />
                  <span className="mt-2 text-[11px] font-medium text-slate-700">
                    Scan from another device
                  </span>
                </div>
              )}
            </div>
          )}

          {testStatus && (
            <div
              className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
                testStatus.ok
                  ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'border-[#FF2A85]/40 bg-[#FF2A85]/12 text-[#FF2A85]'
              }`}
            >
              {testStatus.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <span>{testStatus.msg}</span>
            </div>
          )}

          <div className="mt-6 flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-glass rounded-xl px-4 py-2 text-sm font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={testing}
              className="btn-neon rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
            >
              {testing ? 'Connecting...' : 'Test & Save'}
            </button>
          </div>
        </form>
      </div>

      <LazyQrScannerModal
        open={scannerOpen}
        title="Scan Server or Sign-In QR"
        onClose={() => setScannerOpen(false)}
        onScan={async (payload) => {
          setScannerOpen(false);
          const ecoQr = parseEcosystemQrPayload(payload);
          if (ecoQr && onQrSignIn) {
            setTesting(true);
            setTestStatus(null);
            try {
              await onQrSignIn(payload);
              onClose();
            } catch (err) {
              setTestStatus({ ok: false, msg: err instanceof Error ? err.message : 'QR sign-in failed' });
            } finally {
              setTesting(false);
            }
            return;
          }
          const parsed = parsePairingPayload(payload);
          if (!parsed) {
            setTestStatus({ ok: false, msg: 'Unrecognized QR code format.' });
            return;
          }
          if (parsed.qrToken && onQrSignIn) {
            setTesting(true);
            try {
              await onQrSignIn(payload);
              onClose();
            } catch (err) {
              setTestStatus({ ok: false, msg: err instanceof Error ? err.message : 'QR sign-in failed' });
            } finally {
              setTesting(false);
            }
            return;
          }
          setName(parsed.name);
          setUrl(parsed.url);
          setApiKey(parsed.apiKey);
          setTestStatus({ ok: true, msg: 'QR imported! Click Test & Save to connect.' });
        }}
      />
    </div>
  );
}
