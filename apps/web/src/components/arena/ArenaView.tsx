'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  ArenaOverview,
  resolveArenaEpochStatus,
} from '@/components/arena/ArenaOverview';
import { ArenaReferrerTable } from '@/components/arena/ArenaReferrerTable';
import { ArenaTokenTable } from '@/components/arena/ArenaTokenTable';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { fetchArenaLeaderboard, fetchStats } from '@/lib/api';
import { resolveLiveHypeUsdPrice } from '@/lib/pool';

/** Interactive Daily HYPE Buyback Arena view wired to live WebSocket updates and epoch selection. */
export function ArenaView() {
  useLiveStream({ subscribeArena: true });
  const mounted = useMounted();
  const [selectedEpoch, setSelectedEpoch] = useState<number | undefined>(undefined);
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (!mounted) return;
    const updateClock = (): void => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    };
    updateClock();
    const timer = setInterval(updateClock, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [mounted]);

  const currentQuery = useQuery({
    queryKey: pourQueryKeys.arena(),
    queryFn: () => fetchArenaLeaderboard(),
    retry: false,
  });

  const activeQuery = useQuery({
    queryKey: pourQueryKeys.arena(selectedEpoch),
    queryFn: () => fetchArenaLeaderboard(selectedEpoch),
    retry: false,
  });

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    retry: false,
    refetchInterval: 15_000,
  });

  if (activeQuery.isPending) {
    return (
      <div className="space-y-8">
        <header className="pour-ph">
          <div>
            <h1>Daily HYPE Buyback Arena</h1>
          </div>
          <p>
            Every native HYPE swap feeds today&apos;s pot. After UTC midnight, anyone can propose
            top contenders during the 15-minute challenge window and finalize payouts on-chain.
          </p>
        </header>
        <div aria-label="Loading Daily Arena" data-testid="arena-loading" className="space-y-6">
          <div className="pour-box h-44 animate-pulse" />
          <div className="pour-box h-64 animate-pulse" />
        </div>
      </div>
    );
  }

  if (activeQuery.isError || !activeQuery.data) {
    return (
      <div className="space-y-8">
        <header className="pour-ph">
          <div>
            <h1>Daily HYPE Buyback Arena</h1>
          </div>
          <p>
            Every native HYPE swap feeds today&apos;s pot. After UTC midnight, anyone can propose
            top contenders during the 15-minute challenge window and finalize payouts on-chain.
          </p>
        </header>
        <div role="alert" data-testid="arena-error" className="pour-box py-10 text-center">
          <p className="font-display text-2xl text-[var(--ink)]">
            Live data is unavailable right now.
          </p>
          <p className="mt-2 text-sm text-[var(--ink2)]">
            {activeQuery.error instanceof Error
              ? activeQuery.error.message
              : 'Please retry in a moment.'}
          </p>
          <button
            type="button"
            onClick={() => {
              void currentQuery.refetch();
              void activeQuery.refetch();
            }}
            className="pour-btn pour-btn-solid pour-btn-sm mt-5"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const arena = activeQuery.data.data;
  const currentEpoch = currentQuery.data?.data.epoch ?? arena.epoch;
  const isCurrentSelection = selectedEpoch === undefined || selectedEpoch === currentEpoch;

  const status = resolveArenaEpochStatus({
    finalized: arena.finalized,
    isPreview: false,
    isCurrentSelection,
    mounted,
    nowSeconds,
    epochEnd: arena.epochEnd,
    challengeWindowEnd: arena.challengeWindowEnd,
  });

  const effectiveNow = nowSeconds ?? Math.floor(Date.now() / 1000);
  const livePrice = resolveLiveHypeUsdPrice(statsQuery.data?.data, effectiveNow);

  return (
    <div className="space-y-8">
      <ArenaOverview
        arena={arena}
        currentEpoch={currentEpoch}
        selectedEpoch={selectedEpoch}
        onSelectEpoch={setSelectedEpoch}
        status={status}
        isPreview={false}
        livePrice={livePrice}
      />
      <ArenaTokenTable arena={arena} status={status} />
      <ArenaReferrerTable arena={arena} status={status} />
    </div>
  );
}
