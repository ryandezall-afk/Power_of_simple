import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { AlertCircle, Camera, CheckCircle2, KeyRound, QrCode, Server, X } from 'lucide-react';
import { AgentClient, normalizeAgentUrl } from '../../lib/api';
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
  const [qrInput, setQrInput] = useState('');
  const [testing, setTesting] = useState(false);
  const [testStatus, setTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [showQrShare, setShowQrShare] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  useEscapeKey(open && !scannerOpen, onClose);

  if (!open) return null;

  const handleImportPayload = () => {
    const parsed = parsePairingPayload(qrInput);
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

  const handleTestAndSave = async () => {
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

      if (!resolvedKey) {
        const paired = await AgentClient.autoPair(cleanUrl);
        resolvedKey = paired.api_key;
        if (!resolvedName) {
          resolvedName = paired.server_name;
        }
      }

      const client = new AgentClient({ url: cleanUrl, apiKey: resolvedKey });
      const caps = await client.capabilities();
      const profile: ServerProfile = {
        id: initialServer?.id ?? generateId(),
        name: resolvedName || caps.server_name || 'Home Server',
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

        <div className="space-y-4">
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
                placeholder='{"name":"Home","url":"https://...","apiKey":"..."} or pos://pair?...'
                className="glass-input w-full rounded-lg px-3 py-1.5 text-xs"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleImportPayload}
                  className="btn-glass flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold"
                >
                  Import
                </button>
                <button
                  type="button"
                  onClick={() => setScannerOpen(true)}
                  className="btn-neon inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold"
                >
                  <Camera className="h-3.5 w-3.5" />
                  Scan
                </button>
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-ng-secondary">
              Server URL <span className="text-[#FF2A85]">*</span>
            </label>
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="http://192.168.1.50:8420 or https://my-server.ts.net"
              className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-ng-secondary">
              Server Name <span className="text-ng-muted">(optional)</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Auto-detected from server if blank"
              className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-ng-secondary">
              <KeyRound className="h-3.5 w-3.5 text-ng-muted" />
              API Key <span className="text-ng-muted">(optional — auto-paired if blank)</span>
            </label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Leave blank for 1-click pairing, or paste POS_API_KEY"
              className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
            />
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
        </div>

        <div className="mt-6 flex justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="btn-glass rounded-xl px-4 py-2 text-sm font-semibold"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={testing}
            onClick={handleTestAndSave}
            className="btn-neon rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
          >
            {testing ? 'Connecting...' : 'Test & Save'}
          </button>
        </div>
      </div>

      <LazyQrScannerModal
        open={scannerOpen}
        title="Scan Server or Sign-In QR"
        onClose={() => setScannerOpen(false)}
        onScan={async (payload) => {
          setScannerOpen(false);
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
