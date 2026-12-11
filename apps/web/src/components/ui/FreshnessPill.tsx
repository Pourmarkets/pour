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
    pillClass: 'border-emerald-500/25 bg-emerald-500/10 text-[var(--pour-positive)]',
    dotClass: 'bg-[var(--pour-positive)]',
    pulse: true,
  },
  syncing: {
    label: 'Syncing',
    pillClass: 'border-amber-500/25 bg-amber-500/10 text-[var(--pour-accent-text)]',
    dotClass: 'bg-[var(--pour-accent)]',
    pulse: true,
  },
  delayed: {
    label: 'Delayed',
    pillClass: 'border-orange-500/25 bg-orange-500/10 text-orange-700 dark:text-orange-400',
    dotClass: 'bg-orange-500',
    pulse: false,
  },
  stale: {
    label: 'Stale',
    pillClass: 'border-red-500/25 bg-red-500/10 text-[var(--pour-negative)]',
    dotClass: 'bg-[var(--pour-negative)]',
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
  const hasBlock =
    typeof indexedBlock === 'number' && Number.isFinite(indexedBlock) && indexedBlock >= 0;

  return (
    <span
      data-freshness={state}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${style.pillClass} ${className}`.trim()}
    >
      <span className="relative flex h-1.5 w-1.5 shrink-0 items-center justify-center" aria-hidden="true">
        {style.pulse && !isPreview && (
          <span
            className={`absolute inline-flex h-full w-full motion-safe:animate-ping rounded-full opacity-55 ${style.dotClass}`}
          />
        )}
        <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${style.dotClass}`} />
      </span>
      <span>{style.label}</span>
      {isPreview && (
        <span className="rounded-full border border-hairline bg-[var(--pour-surface)] px-1.5 text-[9px] font-medium text-ink-secondary">
          Preview
        </span>
      )}
      {hasBlock && (
        <span className="font-mono text-[10px] tabular-nums opacity-85">
          #{BLOCK_FORMATTER.format(Math.floor(indexedBlock))}
        </span>
      )}
    </span>
  );
}
