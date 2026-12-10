import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, ClipboardPaste, ImageUp, QrCode, RefreshCw, X } from 'lucide-react';
import { isDesktopOS } from '../../lib/platform';
import { decodeQrFromImageFile } from '../../lib/qrImage';
import { useEscapeKey } from '../../lib/useEscapeKey';

interface QrScannerModalProps {
  open: boolean;
  title?: string;
  subtitle?: string;
  onClose: () => void;
  onScan: (payload: string) => void;
}

export function QrScannerModal({
  open,
  title = 'Scan QR Code',
  subtitle = 'Point your camera at the Sign-In QR code from another signed-in device.',
  onClose,
  onScan,
}: QrScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const [camError, setCamError] = useState<string | null>(null);
  const [camAvailable, setCamAvailable] = useState<boolean>(false);
  const [cameraRetryNonce, setCameraRetryNonce] = useState(0);
  const [manualInput, setManualInput] = useState('');
  const [helperError, setHelperError] = useState<string | null>(null);

  const desktop = isDesktopOS();

  useEscapeKey(open, onClose);

  useEffect(() => {
    if (!open) {
      setHelperError(null);
      return;
    }
    let cancelled = false;
    let stream: MediaStream | null = null;
    let rafId = 0;
    let lastCheck = 0;

    const stopStream = () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
        stream = null;
      }
    };

    const startCamera = async () => {
      setCamError(null);
      setCamAvailable(false);

      if (!navigator.mediaDevices?.getUserMedia) {
        setCamError('Camera access is not available on this device.');
        if (desktop) manualInputRef.current?.focus();
        return;
      }

      // On desktop, check for an attached camera before prompting so missing webcams
      // immediately fall back to manual pairing, clipboard paste, or QR image import.
      if (desktop && navigator.mediaDevices.enumerateDevices) {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const hasVideoInput = devices.some((d) => d.kind === 'videoinput');
          if (!hasVideoInput) {
            if (!cancelled) {
              setCamError('No camera detected on this desktop. Paste a pairing code or import a QR image below.');
              manualInputRef.current?.focus();
            }
            return;
          }
        } catch {
          // Proceed to getUserMedia if enumerateDevices is restricted.
        }
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stopStream();
          return;
        }
        setCamAvailable(true);
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        const tick = (now: number) => {
          if (cancelled) return;
          if (now - lastCheck >= 140 && video.readyState >= 2) {
            lastCheck = now;
            const canvas = canvasRef.current;
            if (canvas && video.videoWidth > 0 && video.videoHeight > 0) {
              canvas.width = video.videoWidth;
              canvas.height = video.videoHeight;
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
                if (code?.data) {
                  stopStream();
                  onScanRef.current(code.data);
                  return;
                }
              }
            }
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch (err) {
        if (cancelled) return;
        setCamAvailable(false);
        setCamError(
          err instanceof Error
            ? `Camera unavailable (${err.message}).`
            : 'Camera permission denied.'
        );
        if (desktop) manualInputRef.current?.focus();
      }
    };

    void startCamera();
    return () => {
      cancelled = true;
      stopStream();
    };
  }, [open, desktop, cameraRetryNonce]);

  const handlePasteFromClipboard = async () => {
    setHelperError(null);
    if (!navigator.clipboard?.readText) {
      setHelperError('Clipboard access is unavailable. Paste directly into the text box.');
      manualInputRef.current?.focus();
      return;
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        setHelperError('Clipboard is empty.');
        return;
      }
      setManualInput(text);
      onScan(text);
    } catch {
      setHelperError('Clipboard permission denied. Paste directly into the text box.');
      manualInputRef.current?.focus();
    }
  };

  const handleImageImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    setHelperError(null);
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const decoded = await decodeQrFromImageFile(file);
      onScan(decoded);
    } catch (err) {
      setHelperError(err instanceof Error ? err.message : 'Failed to decode QR image.');
    }
  };

  if (!open) return null;

  const manualAndFileSection = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (manualInput.trim()) {
          onScan(manualInput.trim());
        }
      }}
      className="space-y-2.5"
    >
      <label className="flex items-center gap-1.5 text-[11px] font-medium text-ng-secondary">
        <QrCode className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
        {camAvailable ? 'Or enter pairing / Sign-In code' : 'Enter pairing / Sign-In code, paste, or import QR image'}
      </label>
      <div className="flex gap-2">
        <input
          ref={manualInputRef}
          type="text"
          value={manualInput}
          onChange={(e) => setManualInput(e.target.value)}
          placeholder="pos://pair?... or pos://signin?..."
          className="glass-input flex-1 rounded-xl px-3 py-2 text-xs"
        />
        <button
          type="submit"
          disabled={!manualInput.trim()}
          className="btn-neon rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
        >
          Use
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={handlePasteFromClipboard}
          className="btn-glass inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
        >
          <ClipboardPaste className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
          Paste from Clipboard
        </button>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="btn-glass inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
        >
          <ImageUp className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
          Import QR Image
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleImageImport}
          className="hidden"
        />
      </div>

      {helperError && (
        <p className="text-xs text-amber-400">{helperError}</p>
      )}
    </form>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
    >
      <div className="glass-modal w-full max-w-md rounded-2xl p-5">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#8B5CF6]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
              <Camera className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-ng-primary">{title}</h3>
              <p className="text-[11px] text-ng-secondary">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="btn-glass rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* On desktop without an available camera, prioritize manual/clipboard/image entry first */}
        {desktop && !camAvailable ? (
          <div className="space-y-4">
            {manualAndFileSection}
            {camError && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-ng-subtle bg-black/25 px-3 py-2 text-[11px] text-ng-secondary">
                <span className="truncate">{camError}</span>
                <button
                  type="button"
                  onClick={() => setCameraRetryNonce((n) => n + 1)}
                  className="btn-glass inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
                >
                  <RefreshCw className="h-3 w-3" />
                  Retry Camera
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="relative overflow-hidden rounded-xl border border-ng-subtle bg-black/60">
              {camError ? (
                <div className="flex h-36 flex-col items-center justify-center gap-2 p-4 text-center text-xs text-amber-300">
                  <span>{camError}</span>
                  <button
                    type="button"
                    onClick={() => setCameraRetryNonce((n) => n + 1)}
                    className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-ng-primary"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Retry Camera
                  </button>
                </div>
              ) : (
                <>
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className="h-60 w-full object-cover"
                  />
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="h-40 w-40 rounded-2xl border-2 border-[#00F0FF]/80 shadow-[0_0_24px_rgba(0,240,255,0.35)]" />
                  </div>
                </>
              )}
              <canvas ref={canvasRef} className="hidden" />
            </div>

            <div className="mt-4">{manualAndFileSection}</div>
          </>
        )}
      </div>
    </div>
  );
}
