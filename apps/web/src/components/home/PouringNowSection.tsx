'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { MarketListHeader, MarketTokenRow } from '@/components/markets/MarketTokenRow';
import { LiveStatusPill } from '@/components/markets/MarketsDirectory';
import { WordReveal } from '@/components/motion/MotionPrimitives';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { fetchTokens } from '@/lib/api';
import { PREVIEW_NOW_SECONDS, listPreviewTokens } from '@/lib/previewData';

const HOME_MARKETS_QUERY = { filter: 'all', sort: 'trending', limit: 5 } as const;

/** Top 5 trending tokens on the home page, sharing MarketTokenRow with /markets. */
export function PouringNowSection() {
  const mounted = useMounted();
  const { connected, status } = useLiveStream({ subscribeArena: false, subscribeTrades: true });
  const [nowSeconds, setNowSeconds] = useState<number>(PREVIEW_NOW_SECONDS);

  const { data: result } = useQuery({
    queryKey: pourQueryKeys.tokens(HOME_MARKETS_QUERY),
    queryFn: () => fetchTokens(HOME_MARKETS_QUERY),
    placeholderData: () => ({
      data: listPreviewTokens(HOME_MARKETS_QUERY),
      isPreview: true,
    }),
    refetchInterval: connected ? false : 15_000,
  });

  const isPreview = result?.isPreview ?? true;
  const items = result?.data.items ?? listPreviewTokens(HOME_MARKETS_QUERY).items;

  useEffect(() => {
    if (!mounted) return;
    if (isPreview) {
      setNowSeconds(PREVIEW_NOW_SECONDS);
      return;
    }
    const tick = (): void => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    };
    tick();
    const timer = window.setInterval(tick, 30_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [isPreview, mounted]);

  return (
    <section id="pouring" data-tone="paper" className="pour-markets">
      <div className="pour-wrap">
        <div className="pour-mhead">
          <WordReveal text="Pouring now." as="h2" />
          <div className="flex flex-wrap items-center gap-4">
            <LiveStatusPill status={status === 'disabled' ? 'connected' : status} />
            <Link href="/markets" className="pour-btn">
              All markets
            </Link>
          </div>
        </div>

        <div className="pour-list" data-testid="pouring-now-list">
          <MarketListHeader />
          {items.slice(0, 5).map((token) => (
            <MarketTokenRow key={token.address} token={token} nowSeconds={nowSeconds} />
          ))}
        </div>
      </div>
    </section>
  );
}
