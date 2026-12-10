import type { FreshnessState } from '@pour/shared';

const BLOCK_FORMATTER = new Intl.NumberFormat('en-US');

interface FreshnessStyle {
  readonly label: string;
  readonly pillClass: string;
  readonly dotClass: string;
  readonly pulse: boolean;
}

const FRESHNESS_STYLES: Record<FreshnessState, FreshnessStyle> = {
  live: {
    label: 'Live',
    pillClass: 'border-[#047857]/20 bg-[#ECFDF5] text-[#047857]',
    dotClass: 'bg-[#059669]',
    pulse: true,
  },
  syncing: {
    label: 'Syncing',
    pillClass: 'border-[#B45309]/20 bg-[#FEF3C7] text-[#B45309]',
    dotClass: 'bg-[#D97706]',
    pulse: true,
  },
  delayed: {
    label: 'Delayed',
    pillClass: 'border-[#C2410C]/20 bg-[#FFEDD5] text-[#C2410C]',
    dotClass: 'bg-[#EA580C]',
    pulse: false,
  },
  stale: {
    label: 'Stale',
    pillClass: 'border-[#B91C1C]/20 bg-[#FEE2E2] text-[#B91C1C]',
    dotClass: 'bg-[#DC2626]',
    pulse: false,
  },
};

export interface FreshnessPillProps {
  readonly state: FreshnessState;
  readonly indexedBlock?: number | null;
  readonly isPreview?: boolean;
  readonly className?: string;
}

/** Displays Elysium indexer freshness state alongside optional block number and preview badge. */
export function FreshnessPill({
  state,
  indexedBlock,
  isPreview = false,
  className = '',
}: FreshnessPillProps) {
  const style = FRESHNESS_STYLES[state];
  const hasBlock = typeof indexedBlock === 'number' && Number.isFinite(indexedBlock) && indexedBlock >= 0;

  return (
    <span
      data-freshness={state}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${style.pillClass} ${className}`.trim()}
    >
      <span className="relative flex h-2 w-2 shrink-0 items-center justify-center" aria-hidden="true">
        {style.pulse && !isPreview && (
          <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-55 ${style.dotClass}`} />
        )}
        <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${style.dotClass}`} />
      </span>
      <span>{style.label}</span>
      {isPreview && (
        <span className="rounded-full border border-[#EAE2D6] bg-[#FFFFFF]/80 px-1.5 py-0.2 text-[10px] font-semibold text-[#6B655D]">
          Preview
        </span>
      )}
      {hasBlock && (
        <span className="font-mono text-[11px] font-medium tabular-nums opacity-85">
          #{BLOCK_FORMATTER.format(Math.floor(indexedBlock))}
        </span>
      )}
    </span>
  );
}
