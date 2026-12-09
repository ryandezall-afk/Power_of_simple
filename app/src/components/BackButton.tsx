import { ArrowLeft } from 'lucide-react';

interface BackButtonProps {
  onClick: () => void;
  title?: string;
}

export function BackButton({ onClick, title = 'Go back' }: BackButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className="btn-glass inline-flex h-8 shrink-0 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold text-ng-primary"
    >
      <ArrowLeft className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
      <span>Back</span>
    </button>
  );
}
