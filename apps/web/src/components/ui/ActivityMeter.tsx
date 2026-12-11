'use client';

export interface ActivityMeterProps {
  readonly volume24hUsd: string | number;
  readonly marketCapUsd: string | number;
  readonly compact?: boolean;
  readonly showLabel?: boolean;
  readonly className?: string;
}

/** Computes honest 24h trading activity ratio (Vol / MC %) with hairline progress meter. */
export function computeActivityRatioPercent(
  volume24hUsd: string | number,
  marketCapUsd: string | number,
): number {
  const vol = Number(volume24hUsd);
  const mc = Number(marketCapUsd);
  if (!Number.isFinite(vol) || !Number.isFinite(mc) || vol <= 0 || mc <= 0) {
    return 0;
  }
  return (vol / mc) * 100;
}

function formatActivityPercent(pct: number): string {
  if (pct <= 0) return '0%';
  if (pct < 0.1) return '<0.1%';
  if (pct >= 100) return `${Math.round(pct)}%`;
  return `${pct.toFixed(1)}%`;
}

/** Honest Vol/MC 24h activity gauge replacing decorative price curves in market cards and tables. */
export function ActivityMeter({
  volume24hUsd,
  marketCapUsd,
  compact = false,
  showLabel = true,
  className = '',
}: ActivityMeterProps) {
  const pct = computeActivityRatioPercent(volume24hUsd, marketCapUsd);
  const fillWidth = pct <= 0 ? 0 : Math.min(100, Math.max(6, Math.round(pct)));
  const active = pct >= 8;

  return (
    <div
      aria-label={`24h Activity ${formatActivityPercent(pct)}`}
      className={`flex flex-col items-end ${compact ? 'w-16 gap-1' : 'w-24 gap-1.5'} ${className}`.trim()}
    >
      <div className="flex items-baseline gap-1.5">
        {showLabel && (
          <span className="text-[10px] font-medium text-ink-muted">24h Activity</span>
        )}
        <span
          className={`font-mono font-semibold tabular-nums ${
            compact ? 'text-[10px]' : 'text-[11px]'
          } ${active ? 'text-[var(--pour-positive)]' : 'text-ink-secondary'}`}
        >
          {formatActivityPercent(pct)}
        </span>
      </div>
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--pour-surface-secondary)]"
        aria-hidden="true"
      >
        <div
          className={`h-full rounded-full transition-all ${
            active ? 'bg-[var(--pour-positive)]' : 'bg-[var(--pour-accent)]'
          }`}
          style={{ width: `${fillWidth}%` }}
        />
      </div>
    </div>
  );
}
