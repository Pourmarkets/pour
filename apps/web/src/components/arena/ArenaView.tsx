'use client';

import { ELYSIUM_V3_WHYPE_USDC_500, POUR_LENS_ABI } from '@pour/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { type Address, getAddress, zeroAddress } from 'viem';
import { useAccount, useReadContracts } from 'wagmi';
import { ArenaBattlesTab } from '@/components/arena/ArenaBattlesTab';
import {
  ArenaOverview,
  resolveArenaEpochStatus,
} from '@/components/arena/ArenaOverview';
import { ArenaReferrerTable } from '@/components/arena/ArenaReferrerTable';
import { ArenaTokenTable } from '@/components/arena/ArenaTokenTable';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { fetchArenaLeaderboard, fetchStats } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import {
  type PourLensAccountPortfolio,
  type PourLensArenaSnapshot,
  V3_SLOT0_ABI,
  mergeArenaLeaderboardWithLens,
  resolveEffectiveLiveHypeUsd,
} from '@/lib/lens';

/** Interactive Daily HYPE Buyback Arena view wired to live WebSocket updates and epoch selection. */
export function ArenaView() {
  useLiveStream({ subscribeArena: true, subscribeClaims: true });
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const { address: account, isConnected } = useAccount();
  const webConfig = getWebConfig();
  const pourLensAddress = webConfig.contracts.pourLens;
  const hasPredictBattles = webConfig.deployments.some(
    (dep) => dep.contracts.pourPredict !== zeroAddress,
  );
  const lensConfigured = pourLensAddress !== zeroAddress;
  const [arenaTab, setArenaTab] = useState<'daily' | 'battles'>('daily');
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
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const activeQuery = useQuery({
    queryKey: pourQueryKeys.arena(selectedEpoch),
    queryFn: () => fetchArenaLeaderboard(selectedEpoch),
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const effectiveNow = nowSeconds ?? statsQuery.data?.data.hypeUsdAsOf ?? 0;
  const targetEpoch =
    selectedEpoch ??
    currentQuery.data?.data.epoch ??
    (nowSeconds !== null ? Math.floor(nowSeconds / 86_400) : 0);
  const candidateTokens = useMemo(
    () => (activeQuery.data?.data.tokens ?? []).map((t) => getAddress(t.token)),
    [activeQuery.data],
  );
  const candidateReferrers = useMemo(
    () => (activeQuery.data?.data.referrers ?? []).map((r) => getAddress(r.referrer)),
    [activeQuery.data],
  );

  const needsArenaChainFallback = !webConfig.apiUrl || activeQuery.isError;
  const walletConnected = mounted && isConnected && Boolean(account);

  const { lensContracts, snapshotCallIndex, slot0CallIndex, portfolioCallIndex } = useMemo(() => {
    if (!lensConfigured) {
      return { lensContracts: [], snapshotCallIndex: -1, slot0CallIndex: -1, portfolioCallIndex: -1 };
    }
    const calls: Array<{
      readonly address: Address;
      readonly abi: readonly unknown[];
      readonly functionName: string;
      readonly args?: readonly unknown[];
      readonly chainId: number;
    }> = [];
    let snapshotIdx = -1;
    let slot0Idx = -1;
    let portfolioIdx = -1;
    if (needsArenaChainFallback && targetEpoch > 0) {
      snapshotIdx = calls.length;
      calls.push({
        address: pourLensAddress,
        abi: POUR_LENS_ABI,
        functionName: 'getArenaSnapshot',
        args: [BigInt(targetEpoch), candidateTokens, candidateReferrers],
        chainId: webConfig.chainId,
      });
      slot0Idx = calls.length;
      calls.push({
        address: ELYSIUM_V3_WHYPE_USDC_500,
        abi: V3_SLOT0_ABI,
        functionName: 'slot0',
        chainId: webConfig.chainId,
      });
    }
    if (walletConnected && account) {
      portfolioIdx = calls.length;
      calls.push({
        address: pourLensAddress,
        abi: POUR_LENS_ABI,
        functionName: 'getAccountPortfolio',
        args: [account, [], []],
        chainId: webConfig.chainId,
      });
    }
    return {
      lensContracts: calls,
      snapshotCallIndex: snapshotIdx,
      slot0CallIndex: slot0Idx,
      portfolioCallIndex: portfolioIdx,
    };
  }, [
    account,
    candidateReferrers,
    candidateTokens,
    lensConfigured,
    needsArenaChainFallback,
    pourLensAddress,
    targetEpoch,
    walletConnected,
    webConfig.chainId,
  ]);

  const lensQuery = useReadContracts({
    contracts: lensContracts as never,
    query: {
      enabled: mounted && lensConfigured && lensContracts.length > 0,
      placeholderData: keepPreviousData,
      refetchInterval: walletConnected && isVisible ? 20_000 : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const lensBatch = lensQuery.data as
    | readonly { readonly status?: string; readonly result?: unknown }[]
    | undefined;
  const lensBatchAligned = lensBatch !== undefined && lensBatch.length === lensContracts.length;
  const lensSnapshot =
    lensBatchAligned && snapshotCallIndex >= 0 && lensBatch[snapshotCallIndex]?.status === 'success'
      ? (lensBatch[snapshotCallIndex].result as PourLensArenaSnapshot)
      : undefined;
  const onChainSlot0 =
    lensBatchAligned && slot0CallIndex >= 0 && lensBatch[slot0CallIndex]?.status === 'success'
      ? (lensBatch[slot0CallIndex].result as readonly [bigint, ...unknown[]])
      : undefined;
  const onChainHypeSqrtPriceX96 =
    onChainSlot0 && typeof onChainSlot0[0] === 'bigint' ? onChainSlot0[0] : null;
  const lensPortfolio =
    lensBatchAligned && portfolioCallIndex >= 0 && lensBatch[portfolioCallIndex]?.status === 'success'
      ? (lensBatch[portfolioCallIndex].result as PourLensAccountPortfolio)
      : undefined;

  const indexerArena = activeQuery.data?.data ?? null;
  const hasLens = lensSnapshot !== undefined;
  const isLoading =
    (lensConfigured && !hasLens && lensQuery.isPending && activeQuery.isPending) ||
    (!lensConfigured && activeQuery.isPending);

  const effectiveTab = hasPredictBattles ? arenaTab : 'daily';

  const tabSwitcher = hasPredictBattles ? (
    <div className="flex items-center justify-start">
      <div
        className="pour-seg w-full max-w-xs border border-[var(--line)]"
        data-v={effectiveTab === 'battles' ? 'sell' : 'buy'}
        role="tablist"
        aria-label="Arena mode"
      >
        <i aria-hidden="true" />
        <button
          type="button"
          role="tab"
          aria-selected={effectiveTab === 'daily'}
          onClick={() => setArenaTab('daily')}
        >
          Daily Arena
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={effectiveTab === 'battles'}
          onClick={() => setArenaTab('battles')}
        >
          Token Battles
        </button>
      </div>
    </div>
  ) : null;

  if (effectiveTab === 'battles') {
    return (
      <div className="space-y-8">
        {tabSwitcher}
        <ArenaBattlesTab />
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="space-y-8">
        {tabSwitcher}
        <header className="pour-ph">
          <div>
            <h1>Daily HYPE Buyback Arena</h1>
          </div>
          <p>
            Every swap, on every pair, feeds today&apos;s pot. After UTC midnight, anyone can propose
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

  if (!hasLens && (activeQuery.isError || !indexerArena)) {
    return (
      <div className="space-y-8">
        {tabSwitcher}
        <header className="pour-ph">
          <div>
            <h1>Daily HYPE Buyback Arena</h1>
          </div>
          <p>
            Every swap, on every pair, feeds today&apos;s pot. After UTC midnight, anyone can propose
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
              void lensQuery.refetch();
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

  const livePrice = resolveEffectiveLiveHypeUsd({
    stats: statsQuery.data?.data ?? null,
    onChainSqrtPriceX96: onChainHypeSqrtPriceX96,
    nowSeconds: effectiveNow,
  });

  const arena = hasLens
    ? mergeArenaLeaderboardWithLens({
        lensSnapshot,
        indexerArena,
        livePrice,
      })
    : indexerArena!;
  const currentEpoch = hasLens
    ? Number(lensSnapshot.currentEpoch)
    : (currentQuery.data?.data.epoch ?? arena.epoch);
  const isCurrentSelection = selectedEpoch === undefined || selectedEpoch === currentEpoch;
  const historyUnavailable = hasLens && activeQuery.isError;

  const status = resolveArenaEpochStatus({
    finalized: arena.finalized,
    isPreview: false,
    isCurrentSelection,
    mounted,
    nowSeconds,
    epochEnd: arena.epochEnd,
    challengeWindowEnd: arena.challengeWindowEnd,
  });

  return (
    <div className="space-y-8">
      {tabSwitcher}
      {historyUnavailable && (
        <div
          role="status"
          data-testid="arena-history-unavailable"
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-[var(--ink)]"
        >
          Full contender history is temporarily unavailable. Showing live on-chain Arena state.
        </div>
      )}
      <ArenaOverview
        arena={arena}
        currentEpoch={currentEpoch}
        selectedEpoch={selectedEpoch}
        onSelectEpoch={setSelectedEpoch}
        status={status}
        isPreview={false}
        livePrice={livePrice}
        freshnessState={statsQuery.data?.data.freshnessState ?? (statsQuery.isError ? 'stale' : undefined)}
        indexedBlock={statsQuery.data?.data.indexedBlock}
      />
      <ArenaTokenTable
        arena={arena}
        status={status}
        onRefetchLens={() => {
          void lensQuery.refetch();
        }}
      />
      <ArenaReferrerTable
        arena={arena}
        status={status}
        lensClaimablePrize={lensPortfolio?.arenaClaimablePrize}
        onRefetchLens={() => {
          void lensQuery.refetch();
        }}
      />
    </div>
  );
}
