'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { FreshnessPill } from '@/components/ui/FreshnessPill';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { fetchStats, fetchTokens } from '@/lib/api';
import { formatCompactUsd, formatHypeFromWei, formatUsd } from '@/lib/format';
import { getPreviewStats, listPreviewTokens } from '@/lib/previewData';
import { useUtcCountdown } from '@/hooks/useUtcCountdown';

export interface TopLiveStripProps {
  readonly className?: string;
}

/** Slim live market ticker tape pairing real Elysium markets with Daily Buyback Pot telemetry. */
export function TopLiveStrip({ className = '' }: TopLiveStripProps) {
  useLiveStream();
  const countdown = useUtcCountdown();

  const { data: statsResult } = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    placeholderData: () => ({ data: getPreviewStats(), isPreview: true }),
  });

  const { data: tickerResult } = useQuery({
    queryKey: pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 8 }),
    queryFn: () => fetchTokens({ filter: 'all', sort: 'trending', limit: 8 }),
    placeholderData: () => ({
      data: listPreviewTokens({ filter: 'all', sort: 'trending', limit: 8 }),
      isPreview: true,
    }),
  });

  const stats = statsResult?.data ?? getPreviewStats();
  const isPreview = statsResult?.isPreview ?? true;
  const tickerTokens = tickerResult?.data.items ?? [];

  const marqueeItems = tickerTokens.length > 0 ? [...tickerTokens, ...tickerTokens] : [];

  return (
    <div
      aria-label="Live market ticker"
      className={`w-full border-b border-hairline bg-[var(--pour-surface-secondary)] text-[11px] text-ink-secondary ${className}`.trim()}
    >
      <div className="mx-auto flex h-9 w-full max-w-[1360px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <Link
          href="/arena"
          className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap transition-colors hover:text-ink"
        >
          <span className="relative flex h-1.5 w-1.5 shrink-0" aria-hidden="true">
            <span className="absolute inline-flex h-full w-full motion-safe:animate-ping rounded-full bg-[var(--pour-accent)] opacity-60" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[var(--pour-accent)]" />
          </span>
          <span className="font-medium tracking-wide uppercase">Buyback Pot</span>
          <span className="font-mono font-semibold tabular-nums text-ink">
            {formatUsd(stats.dailyPotUsd)}
          </span>
          <span className="hidden font-mono text-ink-muted tabular-nums sm:inline">
            ({formatHypeFromWei(stats.dailyPotHype, 1)} HYPE · {countdown.formatted})
          </span>
        </Link>

        <div className="marquee-edge-mask relative hidden min-w-0 flex-1 overflow-hidden md:block">
          <div className="pour-marquee-track items-center gap-5">
            {marqueeItems.map((token, idx) => {
              const isDuplicate = idx >= tickerTokens.length;
              return (
                <Link
                  key={`${token.address}-${idx}`}
                  href={`/token/${token.address}`}
                  aria-hidden={isDuplicate ? 'true' : undefined}
                  tabIndex={isDuplicate ? -1 : undefined}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap transition-colors hover:text-ink"
                >
                  <span className="font-mono font-semibold text-ink">${token.symbol}</span>
                  <span className="font-mono tabular-nums text-ink-secondary">
                    {formatCompactUsd(token.marketCapUsd)}
                  </span>
                  <span className="font-mono text-[10px] font-medium tabular-nums text-[var(--pour-positive)]">
                    {formatUsd(token.totalDividendsUsd)} paid
                  </span>
                  <span className="ml-2 text-ink-muted/40" aria-hidden="true">
                    /
                  </span>
                </Link>
              );
            })}
          </div>
        </div>

        <FreshnessPill
          state={stats.freshnessState}
          indexedBlock={stats.indexedBlock}
          isPreview={isPreview}
          className="shrink-0 py-0.5 text-[10px]"
        />
      </div>
    </div>
  );
}
