import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, QrCode, X } from 'lucide-react';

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
  const [camError, setCamError] = useState<string | null>(null);
  const [manualInput, setManualInput] = useState('');

  useEffect(() => {
    if (!open) return;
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
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamError('Camera access is not available on this device. Paste the QR payload below.');
        return;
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
                const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
                if (code?.data) {
                  stopStream();
                  onScan(code.data);
                  return;
                }
              }
            }
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch (err) {
        setCamError(
          err instanceof Error
            ? `Camera unavailable (${err.message}). Paste the QR payload below.`
            : 'Camera permission denied. Paste the QR payload below.'
        );
      }
    };

    void startCamera();
    return () => {
      cancelled = true;
      stopStream();
    };
  }, [open, onScan]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md">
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
            className="btn-glass rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative overflow-hidden rounded-xl border border-ng-subtle bg-black/60">
          {camError ? (
            <div className="flex h-52 items-center justify-center p-4 text-center text-xs text-amber-300">
              {camError}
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

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (manualInput.trim()) {
              onScan(manualInput.trim());
            }
          }}
          className="mt-4 space-y-2"
        >
          <label className="flex items-center gap-1.5 text-[11px] font-medium text-ng-secondary">
            <QrCode className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
            Or paste QR / Sign-In link
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              placeholder="pos://signin?..."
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
        </form>
      </div>
    </div>
  );
}
