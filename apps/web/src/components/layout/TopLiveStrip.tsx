'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { FreshnessPill } from '@/components/ui/FreshnessPill';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useOnChainHypeUsdSlot0, useProtocolSnapshot } from '@/hooks/usePourLens';
import { useUtcCountdown } from '@/hooks/useUtcCountdown';
import { fetchStats, fetchTokens } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { formatCompactUsd, formatHypeFromWei, formatUsd } from '@/lib/format';
import { computeAssetAmountUsd, resolveEffectiveLiveHypeUsd } from '@/lib/lens';
import { formatPriceAge } from '@/lib/pool';
import { zeroAddress } from 'viem';

export interface TopLiveStripProps {
  readonly className?: string;
}

/** Slim live market ticker tape pairing real Elysium markets with Daily Buyback Pot telemetry. */
export function TopLiveStrip({ className = '' }: TopLiveStripProps) {
  const webConfig = getWebConfig();
  const { appLive } = webConfig;
  const isVisible = useDocumentVisible();
  useLiveStream({ enabled: appLive });
  const countdown = useUtcCountdown();

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    enabled: appLive,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 20_000 : false,
    refetchIntervalInBackground: false,
  });
  const statsResult = statsQuery.data;

  const { data: tickerResult } = useQuery({
    queryKey: pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 8 }),
    queryFn: () => fetchTokens({ filter: 'all', sort: 'trending', limit: 8 }),
    enabled: appLive,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 20_000 : false,
    refetchIntervalInBackground: false,
  });

  const needsStripChainFallback = !webConfig.apiUrl || statsQuery.isError;
  const { snapshot: protocolSnapshot } = useProtocolSnapshot(appLive && needsStripChainFallback);
  const { sqrtPriceX96: onChainSqrtPriceX96 } = useOnChainHypeUsdSlot0(
    appLive && needsStripChainFallback,
  );

  const stats = statsResult?.data ?? null;
  if (!appLive || (!stats && !protocolSnapshot)) {
    return null;
  }

  const livePrice = resolveEffectiveLiveHypeUsd({
    stats,
    onChainSqrtPriceX96,
  });
  const priceAge = formatPriceAge(livePrice.ageSeconds);
  const effectivePotHype = protocolSnapshot
    ? protocolSnapshot.currentEpochPot.toString()
    : (stats?.dailyPotHype ?? '0');
  const livePotUsd = computeAssetAmountUsd(BigInt(effectivePotHype), zeroAddress, livePrice);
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
            {livePotUsd !== null ? formatUsd(livePotUsd) : stats && livePrice.isFresh ? formatUsd(stats.dailyPotUsd) : '—'}
          </span>
          <span className="hidden font-mono text-ink-muted tabular-nums sm:inline">
            ({formatHypeFromWei(effectivePotHype, 1)} HYPE · {countdown.formatted})
          </span>
          <span
            data-testid="live-hype-price"
            className="hidden font-mono text-ink-muted tabular-nums lg:inline"
          >
            · HYPE {livePrice.isFresh && livePrice.priceUsd !== null ? formatUsd(livePrice.priceUsd, 2) : '—'}
            {livePrice.isFresh && priceAge ? ` (${priceAge})` : ''}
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

        {stats && (
          <FreshnessPill
            state={stats.freshnessState}
            indexedBlock={stats.indexedBlock}
            className="shrink-0 py-0.5 text-[10px]"
          />
        )}
      </div>
    </div>
  );
}
