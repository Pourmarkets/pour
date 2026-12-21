'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { MarketListHeader, MarketTokenRow } from '@/components/markets/MarketTokenRow';
import { LiveStatusPill } from '@/components/markets/MarketsDirectory';
import { WordReveal } from '@/components/motion/MotionPrimitives';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useOnChainHypeUsdSlot0 } from '@/hooks/usePourLens';
import { fetchStats, fetchTokens } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { formatUsd } from '@/lib/format';
import { resolveEffectiveLiveHypeUsd } from '@/lib/lens';
import { formatPriceAge } from '@/lib/pool';

const HOME_MARKETS_QUERY = { filter: 'all', sort: 'trending', limit: 5 } as const;

/** Top 5 trending tokens on the home page, sharing MarketTokenRow with /markets. */
export function PouringNowSection() {
  const webConfig = getWebConfig();
  const { appLive } = webConfig;
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const { connected, status, lastDataAtMs: wsLastDataAtMs } = useLiveStream({
    subscribeArena: false,
    subscribeTrades: true,
    enabled: appLive,
  });
  const [nowSeconds, setNowSeconds] = useState<number>(0);

  const {
    data: result,
    dataUpdatedAt: tokensUpdatedAt,
    isPending,
    isError,
    refetch,
  } = useQuery({
    queryKey: pourQueryKeys.tokens(HOME_MARKETS_QUERY),
    queryFn: () => fetchTokens(HOME_MARKETS_QUERY),
    enabled: appLive,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? (connected ? 20_000 : 15_000) : false,
    refetchIntervalInBackground: false,
  });

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    enabled: appLive,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? (connected ? 20_000 : 15_000) : false,
    refetchIntervalInBackground: false,
  });

  const needsPriceChainFallback = !webConfig.apiUrl || statsQuery.isError;
  const { sqrtPriceX96: onChainSqrtPriceX96 } = useOnChainHypeUsdSlot0(
    appLive && needsPriceChainFallback,
  );

  useEffect(() => {
    if (!mounted) return;
    const tick = (): void => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    };
    tick();
    const timer = window.setInterval(tick, 5_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [mounted]);

  if (!appLive) {
    return null;
  }

  const items = result?.data.items ?? [];
  const stats = statsQuery.data?.data ?? null;
  const effectiveNow = nowSeconds > 0 ? nowSeconds : Math.floor(Date.now() / 1000);
  const livePrice = resolveEffectiveLiveHypeUsd({
    stats,
    onChainSqrtPriceX96,
    nowSeconds: effectiveNow,
  });
  const priceAge = formatPriceAge(livePrice.ageSeconds);
  const lastDataAtMs =
    Math.max(
      wsLastDataAtMs ?? 0,
      !isError && tokensUpdatedAt > 0 ? tokensUpdatedAt : 0,
      !statsQuery.isError && statsQuery.dataUpdatedAt > 0 ? statsQuery.dataUpdatedAt : 0,
    ) || null;

  return (
    <section id="pouring" data-tone="paper" className="pour-markets">
      <div className="pour-wrap">
        <div className="pour-mhead">
          <WordReveal text="Pouring now." as="h2" />
          <div className="flex flex-wrap items-center gap-4">
            {(stats || livePrice.isFresh) && (
              <span
                data-testid="live-hype-price"
                className="pour-mono text-xs font-medium text-[var(--ink2)]"
              >
                HYPE {livePrice.isFresh && livePrice.priceUsd !== null ? formatUsd(livePrice.priceUsd, 2) : '—'}
                {livePrice.isFresh && priceAge ? ` · ${priceAge}` : ''}
              </span>
            )}
            {!isPending && (
              <LiveStatusPill
                status={isError ? 'closed' : status}
                lastDataAtMs={lastDataAtMs}
                onRetry={() => {
                  void refetch();
                  void statsQuery.refetch();
                }}
              />
            )}
            <Link href="/markets" className="pour-btn">
              All markets
            </Link>
          </div>
        </div>

        <div className="pour-list" data-testid="pouring-now-list">
          {isPending ? (
            <div data-testid="pouring-now-loading" aria-label="Loading live markets" className="space-y-3 py-6">
              {Array.from({ length: 3 }, (_, idx) => (
                <div
                  key={idx}
                  className="h-14 animate-pulse rounded-xl bg-[var(--pour-surface-secondary)]"
                />
              ))}
            </div>
          ) : isError ? (
            <div
              role="alert"
              data-testid="pouring-now-error"
              className="pour-empty py-10 text-center"
            >
              <p>Live data is unavailable right now.</p>
              <button
                type="button"
                onClick={() => {
                  void refetch();
                }}
                className="pour-btn pour-btn-sm mt-4"
              >
                Retry
              </button>
            </div>
          ) : items.length === 0 ? (
            <div data-testid="pouring-now-empty" className="pour-empty py-10 text-center">
              <p>No tokens have launched yet.</p>
              <Link href="/launch" className="pour-btn pour-btn-solid pour-btn-sm mt-4">
                Launch the first token
              </Link>
            </div>
          ) : (
            <>
              <MarketListHeader />
              {items.slice(0, 5).map((token) => (
                <MarketTokenRow
                  key={token.address}
                  token={token}
                  nowSeconds={nowSeconds}
                  livePrice={stats || livePrice.isFresh ? livePrice : undefined}
                />
              ))}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
