'use client';

import { useQuery } from '@tanstack/react-query';
import { FreshnessPill } from '@/components/ui/FreshnessPill';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useUtcCountdown } from '@/hooks/useUtcCountdown';
import { fetchStats } from '@/lib/api';
import { formatHypeFromWei, formatUsd } from '@/lib/format';
import { getPreviewStats } from '@/lib/previewData';

export interface TopLiveStripProps {
  readonly className?: string;
}

/** Single canonical KPI bar displaying Daily Buyback Pot, UTC reset timer, X vaults, and dividends paid. */
export function TopLiveStrip({ className = '' }: TopLiveStripProps) {
  useLiveStream();
  const countdown = useUtcCountdown();

  const { data: statsResult } = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    placeholderData: () => ({ data: getPreviewStats(), isPreview: true }),
  });

  const stats = statsResult?.data ?? getPreviewStats();
  const isPreview = statsResult?.isPreview ?? true;

  return (
    <div
      aria-label="Live protocol telemetry"
      className={`w-full border-b border-[#EAE2D6] bg-[#F4EFE6] text-[#6B655D] ${className}`.trim()}
    >
      <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-4 overflow-x-auto px-4 py-2 text-[11px] whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:px-6 sm:text-xs lg:px-8">
        <div className="flex shrink-0 items-center gap-4 sm:gap-6">
          <span className="inline-flex items-center gap-2">
            <span className="relative flex h-2 w-2 shrink-0 items-center justify-center" aria-hidden="true">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-500 opacity-60" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[#F59E0B]" />
            </span>
            <span className="font-semibold tracking-wide text-[#6B655D]">DAILY BUYBACK POT:</span>
            <span className="font-mono font-semibold tabular-nums text-[#141210]">
              {formatUsd(stats.dailyPotUsd)} ({formatHypeFromWei(stats.dailyPotHype, 2)} HYPE)
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Resets in{' '}
              <span className="font-mono font-semibold tabular-nums text-[#B45309]">
                {countdown.formatted}
              </span>
            </span>
          </span>

          <span className="h-3 w-px bg-[#D9CEBC]" aria-hidden="true" />

          <span className="inline-flex items-center gap-1.5">
            <span className="font-semibold tracking-wide text-[#6B655D]">UNCLAIMED X VAULTS:</span>
            <span className="font-mono font-semibold tabular-nums text-[#141210]">
              {formatUsd(stats.totalUnclaimedXUsd)}
            </span>
          </span>

          <span className="h-3 w-px bg-[#D9CEBC]" aria-hidden="true" />

          <span className="inline-flex items-center gap-1.5">
            <span className="font-semibold tracking-wide text-[#6B655D]">HARD ASSETS PAID:</span>
            <span className="font-mono font-semibold tabular-nums text-[#047857]">
              {formatUsd(stats.totalDividendsPaidUsd)}
            </span>
          </span>
        </div>

        <FreshnessPill
          state={stats.freshnessState}
          indexedBlock={stats.indexedBlock}
          isPreview={isPreview}
          className="hidden shrink-0 py-0.5 text-[11px] lg:inline-flex"
        />
      </div>
    </div>
  );
}
