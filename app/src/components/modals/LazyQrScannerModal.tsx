import { lazy, Suspense } from 'react';

const QrScannerModal = lazy(() =>
  import('./QrScannerModal').then((m) => ({ default: m.QrScannerModal }))
);

interface LazyQrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onScan: (payload: string) => void;
  title?: string;
  subtitle?: string;
}

export function LazyQrScannerModal(props: LazyQrScannerModalProps) {
  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <QrScannerModal {...props} />
    </Suspense>
  );
}
