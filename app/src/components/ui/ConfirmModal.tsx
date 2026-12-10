import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useEscapeKey } from '../../lib/useEscapeKey';

interface ConfirmModalProps {
  open: boolean;
  title: string;
  description: ReactNode;
  target?: string;
  warning?: string;
  confirmLabel?: string;
  busyLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmModal({
  open,
  title,
  description,
  target,
  warning,
  confirmLabel = 'Confirm',
  busyLabel = 'Working...',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  useEscapeKey(open && !busy, onCancel);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-modal-title"
        className="glass-modal w-full max-w-md rounded-2xl border-[#FF2A85]/40 p-6"
      >
        <div className="mb-3 flex items-center gap-2.5 text-[#FF2A85]">
          <AlertTriangle className="h-5 w-5 shrink-0" />
          <h3 id="confirm-modal-title" className="text-base font-bold text-ng-primary">
            {title}
          </h3>
        </div>

        <div className="break-words text-xs text-ng-secondary">{description}</div>

        {target && (
          <p className="glass-well mt-2.5 break-all rounded-lg px-2.5 py-1.5 font-mono text-[11px] text-ng-primary">
            {target}
          </p>
        )}

        {warning && (
          <p className="mt-2.5 text-[11px] font-medium text-amber-600 dark:text-amber-300">
            {warning}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="btn-glass rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="btn-neon-magenta rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
