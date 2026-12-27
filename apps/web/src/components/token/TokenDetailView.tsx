'use client';

import {
  CTO_MIN_TOKEN_AGE_SECONDS,
  ELYSIUM_V3_WHYPE_USDC_500,
  ERC20_ABI,
  LAUNCH_HOOK_ABI,
  POUR_LENS_ABI,
  computePriceChange24hPct,
  formatPriceChange24h,
  getExplorerTxUrl,
} from '@pour/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, Globe, Pencil, Send, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type Address, type Hex, getAddress, isAddress, zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useReadContracts,
  useWriteContract,
} from 'wagmi';
import { PourMark } from '@/components/brand/PourMark';
import { CandleChart } from '@/components/token/CandleChart';
import { ClaimableDividendBox } from '@/components/token/ClaimableDividendBox';
import { ReferralShareBox } from '@/components/token/ReferralShareBox';
import { TokenEditMetadataModal } from '@/components/token/TokenEditMetadataModal';
import { TradeAndDividendFeed } from '@/components/token/TradeAndDividendFeed';
import { XBeneficiaryCard } from '@/components/token/XBeneficiaryCard';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { AssetBadge, getCtoBadgeTag, resolveAssetMeta } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { FreshnessPill } from '@/components/ui/FreshnessPill';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { fetchStats, fetchTokenCandles, fetchTokenDetail } from '@/lib/api';
import { getWebConfig, resolveWebDeployment } from '@/lib/config';
import { formatBps, formatCountdown, formatDaysHours, formatUsd } from '@/lib/format';
import {
  LENS_QUOTE_ASSETS,
  type PourLensAccountPortfolio,
  type PourLensTokenOverview,
  V3_SLOT0_ABI,
  buildTokenSummaryFromLens,
  resolveEffectiveLiveHypeUsd,
} from '@/lib/lens';
import { formatPriceAge, formatUsdForAsset } from '@/lib/pool';
import {
  deriveMilestoneTargetPriceUsd,
  formatTargetGainLabel,
  usePredictMarkets,
} from '@/lib/predict';
import type { PendingCtoTakeover, TokenSummary } from '@/lib/schemas';
import { formatWalletError } from '@/lib/walletError';

interface ParsedOnChainPendingCto {
  readonly active: boolean;
  readonly proposedLead: Address;
  readonly executableAt: number;
  readonly proposedSplits: readonly { readonly account: Address; readonly bps: number }[];
  readonly cooldownUntil: number;
}

function isPourLensAccountPortfolio(raw: unknown): raw is PourLensAccountPortfolio {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    Array.isArray((raw as { tokenPositions?: unknown }).tokenPositions) &&
    Array.isArray((raw as { assetClaims?: unknown }).assetClaims)
  );
}

function parsePendingCtoTakeoverResult(raw: unknown): ParsedOnChainPendingCto | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const proposalRaw = raw[0] as
    | { proposedLead?: unknown; executableAt?: unknown; active?: unknown }
    | undefined;
  const splitsRaw = raw[1] as
    | readonly { account?: unknown; bps?: unknown }[]
    | undefined;
  const cooldownRaw = raw[2];
  if (!proposalRaw || typeof proposalRaw !== 'object') return null;

  const active = proposalRaw.active === true;
  const proposedLead =
    typeof proposalRaw.proposedLead === 'string' && isAddress(proposalRaw.proposedLead)
      ? getAddress(proposalRaw.proposedLead)
      : zeroAddress;
  const executableAt =
    typeof proposalRaw.executableAt === 'bigint' || typeof proposalRaw.executableAt === 'number'
      ? Number(proposalRaw.executableAt)
      : 0;
  const cooldownUntil =
    typeof cooldownRaw === 'bigint' || typeof cooldownRaw === 'number' ? Number(cooldownRaw) : 0;

  const proposedSplits: Array<{ account: Address; bps: number }> = [];
  if (Array.isArray(splitsRaw)) {
    for (const item of splitsRaw) {
      if (item && typeof item.account === 'string' && isAddress(item.account)) {
        proposedSplits.push({
          account: getAddress(item.account),
          bps: Number(item.bps ?? 0),
        });
      }
    }
  }
  return { active, proposedLead, executableAt, proposedSplits, cooldownUntil };
}

const BADGE_DOT_COLORS: Record<string, string> = {
  Gold: '#E9B10C',
  Bitcoin: '#F7931A',
  UBTC: '#F7931A',
  Ether: '#8A93D8',
  NVIDIA: '#76B82A',
  SpaceX: '#574E42',
  'S&P 500': '#3B78E0',
  Tesla: '#C81E1E',
  'Nasdaq 100': '#2563EB',
  'Nasdaq-100': '#2563EB',
  HYPE: '#5FD6B5',
  kHYPE: '#3FB89A',
  KNTQ: '#7C6CF0',
  USDC: '#2775CA',
};

function formatShortMonoAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function buildTokenBadgeSummary(token: TokenSummary): {
  readonly text: string;
  readonly dotColor: string;
} {
  const pairMeta = resolveAssetMeta(token.quoteAsset);
  if (token.vaultMode === 1) {
    const who = token.xHandle ? `@${token.xHandle}` : 'an X account';
    return { text: `${pairMeta.label} pair · fees to ${who}`, dotColor: '#574E42' };
  }
  if (token.vaultMode === 3) {
    return { text: `${pairMeta.label} pair · buyback and burn`, dotColor: '#12100E' };
  }
  if (token.vaultMode === 4) {
    return { text: `${pairMeta.label} pair · team split`, dotColor: '#7C6CF0' };
  }
  if (token.vaultMode === 5) {
    return { text: `${pairMeta.label} pair · POUR split`, dotColor: '#EA7317' };
  }
  const rewardMeta = resolveAssetMeta(token.dividendRewardAsset);
  const rewardWord = /^(Gold|Bitcoin|Ether)$/.test(rewardMeta.label)
    ? rewardMeta.label.toLowerCase()
    : rewardMeta.label;
  return {
    text: `${pairMeta.label} pair · pays holders in ${rewardWord}`,
    dotColor: BADGE_DOT_COLORS[rewardMeta.label] ?? '#E9B10C',
  };
}

export interface TokenDetailViewProps {
  readonly address: string;
  readonly className?: string;
}

/** Restyled Token page using PourLens as on-chain source of truth and merging indexer history on top. */
export function TokenDetailView({ address, className = '' }: TokenDetailViewProps) {
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const { address: account, isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const webConfig = getWebConfig();
  const isMultiDeployment = webConfig.deployments.length > 1;
  const onConfiguredChain = chainId === webConfig.chainId;
  const [nowSeconds, setNowSeconds] = useState<number>(0);
  const [editDetailsOpen, setEditDetailsOpen] = useState<boolean>(false);
  const [vetoError, setVetoError] = useState<string | null>(null);
  const handledVetoHashRef = useRef<Hex | null>(null);
  const trimmed = address.trim();
  const normalizedAddress =
    trimmed.length > 0 && isAddress(trimmed) && getAddress(trimmed) !== zeroAddress
      ? getAddress(trimmed)
      : null;

  const detailQuery = useQuery({
    queryKey: pourQueryKeys.tokenDetail(normalizedAddress ?? 'invalid'),
    queryFn: () => fetchTokenDetail(normalizedAddress!),
    enabled: normalizedAddress !== null,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const indexerDetail = detailQuery.data?.data ?? null;
  const indexerDeploymentId = indexerDetail?.token.deployment ?? null;
  const waitingForApiDeployment =
    isMultiDeployment &&
    indexerDeploymentId === null &&
    Boolean(webConfig.apiUrl) &&
    detailQuery.isPending;

  const probeDeployments = useMemo(
    () =>
      isMultiDeployment
        ? webConfig.deployments.filter((dep) => dep.contracts.pourLens !== zeroAddress)
        : [],
    [isMultiDeployment, webConfig.deployments],
  );
  const needsOnChainDeploymentProbe =
    isMultiDeployment &&
    indexerDeploymentId === null &&
    !waitingForApiDeployment &&
    probeDeployments.length > 0;
  const probeContracts = useMemo(
    () =>
      normalizedAddress && needsOnChainDeploymentProbe
        ? probeDeployments.map((dep) => ({
            address: dep.contracts.pourLens,
            abi: POUR_LENS_ABI,
            functionName: 'getTokenOverview' as const,
            args: [normalizedAddress] as const,
            chainId: webConfig.chainId,
          }))
        : [],
    [needsOnChainDeploymentProbe, normalizedAddress, probeDeployments, webConfig.chainId],
  );
  const probeQuery = useReadContracts({
    contracts: probeContracts as never,
    query: {
      enabled: mounted && normalizedAddress !== null && probeContracts.length > 0,
      placeholderData: keepPreviousData,
    },
  });
  const probeBatchData = probeQuery.data as
    | readonly { readonly status?: string; readonly result?: unknown }[]
    | undefined;
  const probedDeployment = useMemo(() => {
    if (!needsOnChainDeploymentProbe || !probeBatchData) return null;
    for (let idx = 0; idx < probeDeployments.length; idx += 1) {
      const entry = probeBatchData[idx];
      if (
        entry?.status === 'success' &&
        (entry.result as PourLensTokenOverview | undefined)?.exists === true
      ) {
        return probeDeployments[idx]!;
      }
    }
    return null;
  }, [needsOnChainDeploymentProbe, probeBatchData, probeDeployments]);
  const probeConfirmedMissing = useMemo(() => {
    if (!needsOnChainDeploymentProbe || !probeBatchData || probeBatchData.length < probeDeployments.length) {
      return false;
    }
    return probeDeployments.every((_, idx) => {
      const entry = probeBatchData[idx];
      return (
        entry?.status === 'success' &&
        (entry.result as PourLensTokenOverview | undefined)?.exists === false
      );
    });
  }, [needsOnChainDeploymentProbe, probeBatchData, probeDeployments]);

  const tokenDeployment =
    indexerDeploymentId !== null
      ? resolveWebDeployment(webConfig, indexerDeploymentId)
      : probedDeployment ?? resolveWebDeployment(webConfig, null);
  const pourLensAddress = tokenDeployment.contracts.pourLens;
  const launchHookAddress = tokenDeployment.contracts.launchHook;
  const pourPredictAddress = tokenDeployment.contracts.pourPredict;
  const lensConfigured = pourLensAddress !== zeroAddress;
  const hookConfigured = launchHookAddress !== zeroAddress;
  const predictConfigured = pourPredictAddress !== zeroAddress;
  const supportsCto = tokenDeployment.supportsCto;
  const waitingForDeploymentResolution =
    waitingForApiDeployment || (needsOnChainDeploymentProbe && probeQuery.isPending && probedDeployment === null);

  const {
    writeContractAsync: writeVetoAsync,
    data: vetoTxHash,
    isPending: isVetoWriting,
    reset: resetVetoWrite,
  } = useWriteContract();
  const resetVetoWriteRef = useRef(resetVetoWrite);
  resetVetoWriteRef.current = resetVetoWrite;
  const vetoReceipt = useWalletFirstReceipt({
    hash: vetoTxHash,
    chainId: webConfig.chainId,
    enabled: Boolean(vetoTxHash),
  });
  const vetoReverted = vetoReceipt.data?.status === 'reverted';
  const vetoConfirmed = vetoReceipt.isSuccess && !vetoReverted;
  const vetoFailed = vetoReceipt.isError || vetoReverted;

  useEffect(() => {
    setEditDetailsOpen(false);
    setVetoError(null);
    if (typeof resetVetoWriteRef.current === 'function') {
      resetVetoWriteRef.current();
    }
  }, [account, normalizedAddress]);

  const { status: wsStatus, lastDataAtMs: wsLastDataAtMs } = useLiveStream({
    tokenAddress: normalizedAddress,
    subscribeArena: false,
    enabled: normalizedAddress !== null,
  });

  const needsMarketChainFallback = !webConfig.apiUrl || detailQuery.isError;
  const walletConnected = mounted && isConnected && Boolean(account);

  const {
    lensContracts,
    overviewCallIndex,
    nameCallIndex,
    symbolCallIndex,
    slot0CallIndex,
    portfolioCallIndex,
    pendingCtoCallIndex,
  } = useMemo(() => {
    if (!normalizedAddress) {
      return {
        lensContracts: [],
        overviewCallIndex: -1,
        nameCallIndex: -1,
        symbolCallIndex: -1,
        slot0CallIndex: -1,
        portfolioCallIndex: -1,
        pendingCtoCallIndex: -1,
      };
    }
    const calls: Array<{
      readonly address: Address;
      readonly abi: readonly unknown[];
      readonly functionName: string;
      readonly args?: readonly unknown[];
      readonly chainId: number;
    }> = [];
    let overviewIdx = -1;
    let nameIdx = -1;
    let symbolIdx = -1;
    let slot0Idx = -1;
    let portfolioIdx = -1;
    if (lensConfigured) {
      if (needsMarketChainFallback) {
        overviewIdx = calls.length;
        calls.push({
          address: pourLensAddress,
          abi: POUR_LENS_ABI,
          functionName: 'getTokenOverview',
          args: [normalizedAddress],
          chainId: webConfig.chainId,
        });
        nameIdx = calls.length;
        calls.push({
          address: normalizedAddress,
          abi: ERC20_ABI,
          functionName: 'name',
          chainId: webConfig.chainId,
        });
        symbolIdx = calls.length;
        calls.push({
          address: normalizedAddress,
          abi: ERC20_ABI,
          functionName: 'symbol',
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
          args: [account, [normalizedAddress], LENS_QUOTE_ASSETS],
          chainId: webConfig.chainId,
        });
      }
    }
    let ctoIndex = -1;
    if (hookConfigured && supportsCto && (needsMarketChainFallback || walletConnected)) {
      ctoIndex = calls.length;
      calls.push({
        address: launchHookAddress,
        abi: LAUNCH_HOOK_ABI,
        functionName: 'getPendingCtoTakeover',
        args: [normalizedAddress],
        chainId: webConfig.chainId,
      });
    }
    return {
      lensContracts: calls,
      overviewCallIndex: overviewIdx,
      nameCallIndex: nameIdx,
      symbolCallIndex: symbolIdx,
      slot0CallIndex: slot0Idx,
      portfolioCallIndex: portfolioIdx,
      pendingCtoCallIndex: ctoIndex,
    };
  }, [
    account,
    hookConfigured,
    launchHookAddress,
    lensConfigured,
    needsMarketChainFallback,
    normalizedAddress,
    pourLensAddress,
    supportsCto,
    walletConnected,
    webConfig.chainId,
  ]);

  const lensBatchQuery = useReadContracts({
    contracts: lensContracts as never,
    query: {
      enabled:
        mounted &&
        normalizedAddress !== null &&
        !waitingForDeploymentResolution &&
        lensContracts.length > 0,
      placeholderData: keepPreviousData,
      refetchInterval: walletConnected && isVisible ? 20_000 : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const candlesQuery = useQuery({
    queryKey: pourQueryKeys.tokenCandles(normalizedAddress ?? 'invalid', { limit: 240 }),
    queryFn: () => fetchTokenCandles(normalizedAddress!, { limit: 240 }),
    enabled: normalizedAddress !== null,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    enabled: normalizedAddress !== null,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const predictMarketsQuery = usePredictMarkets(
    {
      token: normalizedAddress ?? undefined,
      kind: 'milestone',
      status: 'active',
      deployment: tokenDeployment.id,
      limit: 5,
    },
    {
      enabled: normalizedAddress !== null && predictConfigured && !waitingForDeploymentResolution,
      subscribeLive: true,
    },
  );
  const activePredictMarket =
    predictMarketsQuery.data?.markets.find((m) => m.outcome === 'unresolved') ??
    predictMarketsQuery.data?.markets[0] ??
    null;

  const lensBatchData = lensBatchQuery.data as
    | readonly { readonly status?: string; readonly result?: unknown }[]
    | undefined;
  const lensBatchAligned =
    lensBatchData !== undefined && lensBatchData.length === lensContracts.length;
  const onChainPendingCto = useMemo(() => {
    if (!lensBatchAligned || pendingCtoCallIndex < 0) return null;
    const entry = lensBatchData[pendingCtoCallIndex];
    if (entry?.status !== 'success') return null;
    return parsePendingCtoTakeoverResult(entry.result);
  }, [lensBatchAligned, lensBatchData, pendingCtoCallIndex]);
  const hasActiveCtoProposal =
    supportsCto &&
    (onChainPendingCto !== null
      ? onChainPendingCto.active
      : Boolean(detailQuery.data?.data?.token.pendingCto));

  useEffect(() => {
    if (!mounted) return;
    const tick = (): void => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    };
    tick();
    const intervalMs = hasActiveCtoProposal ? 1_000 : 5_000;
    const timer = window.setInterval(tick, intervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [hasActiveCtoProposal, mounted]);

  // Refetch strictly once per confirmed veto tx hash to prevent render/confirmation loops.
  useEffect(() => {
    if (
      !normalizedAddress ||
      !vetoTxHash ||
      !vetoConfirmed ||
      handledVetoHashRef.current === vetoTxHash
    ) {
      return;
    }
    handledVetoHashRef.current = vetoTxHash;
    void lensBatchQuery.refetch();
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(normalizedAddress) });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
  }, [lensBatchQuery, normalizedAddress, queryClient, vetoConfirmed, vetoTxHash]);

  if (normalizedAddress === null) {
    return (
      <div className={`min-h-[85vh] ${className}`.trim()}>
        <div className="pour-box mx-auto max-w-xl text-center">
          <span className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--down)]/25 bg-[var(--down)]/10 text-[var(--down)]">
            <ShieldAlert className="h-6 w-6" aria-hidden="true" />
          </span>
          <h1 className="mt-4 font-display text-3xl text-[var(--ink)] sm:text-4xl">
            Invalid Token Address
          </h1>
          <p className="mt-2 text-sm text-[var(--ink2)]">
            The requested path does not contain a valid Elysium token address.
          </p>
          <Link href="/markets" className="pour-btn pour-btn-solid pour-btn-sm mt-6">
            ← All markets
          </Link>
        </div>
      </div>
    );
  }

  const lensOverview =
    lensConfigured &&
    overviewCallIndex >= 0 &&
    lensBatchData?.[overviewCallIndex]?.status === 'success'
      ? (lensBatchData[overviewCallIndex].result as PourLensTokenOverview)
      : undefined;
  const onChainName =
    lensConfigured &&
    nameCallIndex >= 0 &&
    lensBatchData?.[nameCallIndex]?.status === 'success' &&
    typeof lensBatchData[nameCallIndex].result === 'string'
      ? lensBatchData[nameCallIndex].result
      : null;
  const onChainSymbol =
    lensConfigured &&
    symbolCallIndex >= 0 &&
    lensBatchData?.[symbolCallIndex]?.status === 'success' &&
    typeof lensBatchData[symbolCallIndex].result === 'string'
      ? lensBatchData[symbolCallIndex].result
      : null;
  const onChainSlot0 =
    lensConfigured &&
    slot0CallIndex >= 0 &&
    lensBatchData?.[slot0CallIndex]?.status === 'success'
      ? (lensBatchData[slot0CallIndex].result as readonly [bigint, ...unknown[]])
      : undefined;
  const onChainHypeSqrtPriceX96 =
    onChainSlot0 && typeof onChainSlot0[0] === 'bigint' ? onChainSlot0[0] : null;
  const lensPortfolio =
    lensConfigured &&
    lensBatchAligned &&
    portfolioCallIndex >= 0 &&
    lensBatchData[portfolioCallIndex]?.status === 'success' &&
    isPourLensAccountPortfolio(lensBatchData[portfolioCallIndex].result)
      ? lensBatchData[portfolioCallIndex].result
      : undefined;

  const lensConfirmedExists = lensOverview?.exists === true;
  const lensConfirmedMissing =
    !waitingForDeploymentResolution &&
    lensConfigured &&
    lensOverview !== undefined &&
    !lensOverview.exists &&
    (!needsOnChainDeploymentProbe || probeConfirmedMissing);
  const lensWaiting =
    waitingForDeploymentResolution || (lensConfigured && (!mounted || lensBatchQuery.isPending));

  // Loading: wait for lens (when configured) or indexer (when lens is not configured)
  if (
    waitingForDeploymentResolution ||
    (lensConfigured && lensWaiting && !indexerDetail) ||
    (!lensConfigured && detailQuery.isPending)
  ) {
    return (
      <div aria-label="Loading token terminal" className={`min-h-[85vh] space-y-6 ${className}`.trim()}>
        <div className="pour-box h-28 animate-pulse" />
        <div className="pour-tgrid">
          <div className="pour-box h-96 animate-pulse" />
          <div className="pour-box h-96 animate-pulse" />
        </div>
      </div>
    );
  }

  // Authoritative "Token Not Found": only when PourLens confirms exists == false (or no lens and API returned 404)
  if (lensConfirmedMissing || (!lensConfigured && !detailQuery.isError && !indexerDetail)) {
    return (
      <div className={`min-h-[85vh] ${className}`.trim()}>
        <div className="pour-box mx-auto max-w-xl text-center">
          <PourMark size={64} expression="sleep" title="Token not found" className="mx-auto" />
          <h1 className="mt-4 font-display text-3xl text-[var(--ink)] sm:text-4xl">
            Token Not Found
          </h1>
          <p className="mt-2 text-sm text-[var(--ink2)]">
            No POUR launch was found at <span className="font-mono">{normalizedAddress}</span>.
          </p>
          <Link href="/markets" className="pour-btn pour-btn-solid pour-btn-sm mt-6">
            ← All markets
          </Link>
        </div>
      </div>
    );
  }

  // Both chain lens and indexer unavailable
  if (!lensConfirmedExists && !indexerDetail) {
    return (
      <div className={`min-h-[85vh] ${className}`.trim()}>
        <div className="pour-box mx-auto max-w-xl text-center">
          <h1 className="font-display text-3xl text-[var(--ink)]">Unable to Load Token Terminal</h1>
          <p className="mt-2 text-sm text-[var(--ink2)]">
            {detailQuery.error instanceof Error ? detailQuery.error.message : 'Please retry shortly.'}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                void lensBatchQuery.refetch();
                void detailQuery.refetch();
              }}
              className="pour-btn pour-btn-solid pour-btn-sm"
            >
              Retry
            </button>
            <Link href="/markets" className="pour-btn pour-btn-sm">
              ← All markets
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const stats = statsQuery.data?.data ?? null;
  const effectiveNow = nowSeconds > 0 ? nowSeconds : (stats?.hypeUsdAsOf ?? 0);
  const livePrice = resolveEffectiveLiveHypeUsd({
    stats,
    onChainSqrtPriceX96: onChainHypeSqrtPriceX96,
    nowSeconds: effectiveNow,
  });
  const priceAge = formatPriceAge(livePrice.ageSeconds);

  const token: TokenSummary = lensConfirmedExists
    ? buildTokenSummaryFromLens({
        overview: lensOverview,
        onChainName,
        onChainSymbol,
        livePrice,
        indexerToken: indexerDetail?.token ?? null,
        deployment: tokenDeployment.id,
      })
    : {
        ...indexerDetail!.token,
        deployment: indexerDetail!.token.deployment ?? tokenDeployment.id,
      };

  const recentSwaps = indexerDetail?.recentSwaps ?? [];
  const feedLastDataAtMs =
    Math.max(
      wsLastDataAtMs ?? 0,
      !detailQuery.isError && detailQuery.dataUpdatedAt > 0 ? detailQuery.dataUpdatedAt : 0,
      !statsQuery.isError && statsQuery.dataUpdatedAt > 0 ? statsQuery.dataUpdatedAt : 0,
    ) || null;
  const recentConversions = indexerDetail?.recentConversions ?? [];
  const historyUnavailable =
    lensConfirmedExists && (detailQuery.isError || (!detailQuery.isPending && indexerDetail === null));
  const candles = candlesQuery.data?.data?.candles ?? [];
  const badgeSummary = buildTokenBadgeSummary(token);
  const milestoneTargetPriceUsd =
    predictConfigured && activePredictMarket
      ? deriveMilestoneTargetPriceUsd(activePredictMarket, token.priceUsd)
      : null;
  const milestoneTargetLabel =
    predictConfigured && activePredictMarket
      ? formatTargetGainLabel(activePredictMarket)
      : null;
  const checkpointHitCount =
    predictConfigured && activePredictMarket ? activePredictMarket.hitCount : null;

  const userTokenPosition = lensPortfolio?.tokenPositions.find(
    (pos) => pos.token.toLowerCase() === token.address.toLowerCase(),
  );
  const userNativeReferralClaim = lensPortfolio?.assetClaims.find(
    (c) => c.asset.toLowerCase() === zeroAddress,
  );
  const userQuoteReferralClaim = lensPortfolio?.assetClaims.find(
    (c) => c.asset.toLowerCase() === token.quoteAsset.toLowerCase(),
  );

  const referencePriceUsd = token.price24hRefUsd ?? candles[0]?.open ?? null;
  const change24hPct = computePriceChange24hPct(token.priceUsd, referencePriceUsd);
  const isUp = change24hPct !== null && change24hPct >= 0;
  const canEditMetadata =
    mounted &&
    isConnected &&
    Boolean(account) &&
    token.creator !== zeroAddress &&
    account!.toLowerCase() === token.creator.toLowerCase();

  // On-chain getPendingCtoTakeover is authoritative whenever available; fall back to indexed API fields.
  const effectivePendingCto: PendingCtoTakeover | null = !supportsCto
    ? null
    : onChainPendingCto !== null
      ? onChainPendingCto.active
        ? {
            proposedLead: onChainPendingCto.proposedLead,
            executableAt: onChainPendingCto.executableAt,
            proposedSplits: onChainPendingCto.proposedSplits.map((split) => ({
              account: split.account,
              bps: split.bps,
            })),
          }
        : null
      : (token.pendingCto ?? null);
  const pendingCtoActive = supportsCto && effectivePendingCto !== null;
  const effectiveCooldownUntil = !supportsCto
    ? 0
    : onChainPendingCto !== null
      ? onChainPendingCto.cooldownUntil
      : (token.ctoVetoCooldownUntil ?? 0);
  const vetoCooldownActive = supportsCto && effectiveCooldownUntil > effectiveNow;
  const tokenAgeEligible =
    token.launchedAt > 0 && effectiveNow - token.launchedAt >= CTO_MIN_TOKEN_AGE_SECONDS;
  const canApplyForCto =
    supportsCto &&
    mounted &&
    tokenAgeEligible &&
    token.vaultMode !== 5 &&
    !pendingCtoActive &&
    !vetoCooldownActive &&
    !canEditMetadata;
  const vetoBusy = isVetoWriting || vetoReceipt.isLoading;
  const vetoDisplayError =
    vetoError ??
    (vetoFailed
      ? formatWalletError(
          vetoReceipt.error,
          vetoReverted ? 'CTO veto transaction reverted on-chain.' : 'CTO veto transaction failed.',
        )
      : null);

  async function handleVetoCto(): Promise<void> {
    if (!normalizedAddress || !supportsCto || vetoBusy) return;
    setVetoError(null);
    if (!hookConfigured) {
      setVetoError('LaunchHook contract address is not configured.');
      return;
    }
    if (!onConfiguredChain) {
      setVetoError(`Switch wallet to ${webConfig.chain.name} (${webConfig.chainId}) to veto.`);
      return;
    }
    try {
      await writeVetoAsync({
        address: launchHookAddress,
        abi: LAUNCH_HOOK_ABI,
        functionName: 'vetoCtoTakeover',
        args: [normalizedAddress],
      });
    } catch (err) {
      setVetoError(formatWalletError(err, 'CTO veto transaction failed.'));
    }
  }

  return (
    <div className={`min-h-[85vh] min-w-0 pb-16 lg:pb-0 ${className}`.trim()}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/markets" className="pour-back">
          ← All markets
        </Link>

        <div className="flex flex-wrap items-center gap-3">
          {(stats || livePrice.isFresh) && (
            <span
              data-testid="live-hype-price"
              className="pour-mono text-xs font-medium text-[var(--ink2)]"
            >
              HYPE {livePrice.isFresh && livePrice.priceUsd !== null ? formatUsd(livePrice.priceUsd, 2) : '—'}
              {livePrice.isFresh && priceAge ? ` · ${priceAge}` : ''}
            </span>
          )}
          <span className="inline-flex flex-wrap items-center gap-2 pour-mono text-xs font-semibold text-[var(--ink2)]">
            <span>{formatBps(token.totalFeeBps)} swap fee</span>
            <span
              data-testid="token-fee-lock-badge"
              className={
                token.feeLocked
                  ? 'rounded-full border border-[var(--up)]/35 bg-[var(--up)]/10 px-2 py-0.5 text-[10px] font-semibold text-[var(--up)]'
                  : 'rounded-full border border-[var(--line)] bg-[var(--raise)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ink2)]'
              }
            >
              {token.feeLocked ? 'Fee locked' : 'Fee mutable'}
            </span>
            <span>
              · MC{' '}
              {formatUsdForAsset(token.marketCapUsd, token.quoteAsset, livePrice, { compact: true })}{' '}
              · 24h{' '}
              {historyUnavailable
                ? '—'
                : formatUsdForAsset(token.volume24hUsd, token.quoteAsset, livePrice, { compact: true })}
            </span>
          </span>
        </div>
      </div>

      {historyUnavailable && (
        <div
          role="status"
          data-testid="history-unavailable-note"
          className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-[var(--ink)]"
        >
          Trade history and candles are temporarily unavailable. Live on-chain data is shown.
        </div>
      )}

      {/* Reference token header (.th) */}
      <header className="pour-th">
        <TokenAvatar
          symbol={token.symbol}
          name={token.name}
          imageUrl={token.imageUrl}
          size={68}
        />
        <div className="min-w-0">
          <h1>{token.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <p className="pour-mono text-[var(--ink2)]">
              ${token.symbol} · {formatShortMonoAddress(token.address)}
            </p>
            <CopyAddress address={token.address} className="px-2 py-0.5 text-[11px]" />
            {canEditMetadata && (
              <button
                type="button"
                onClick={() => setEditDetailsOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--raise)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ink)] transition-colors hover:border-[var(--ink)]"
              >
                <Pencil className="h-3 w-3" aria-hidden="true" />
                <span>Edit details</span>
              </button>
            )}
          </div>
          {indexerDetail?.metadata?.description && (
            <p
              data-testid="token-description"
              className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--ink2)]"
            >
              {indexerDetail.metadata.description}
            </p>
          )}
          {(indexerDetail?.metadata?.xUrl?.startsWith('https://') ||
            indexerDetail?.metadata?.websiteUrl?.startsWith('https://') ||
            indexerDetail?.metadata?.telegramUrl?.startsWith('https://')) && (
            <div data-testid="token-social-links" className="mt-2.5 flex flex-wrap items-center gap-2">
              {indexerDetail.metadata.xUrl?.startsWith('https://') && (
                <a
                  href={indexerDetail.metadata.xUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--raise)] px-3 py-1 text-xs font-semibold text-[var(--ink)] transition-colors hover:border-[var(--ink)]"
                >
                  <span>X</span>
                  <ExternalLink className="h-3 w-3 opacity-70" aria-hidden="true" />
                </a>
              )}
              {indexerDetail.metadata.websiteUrl?.startsWith('https://') && (
                <a
                  href={indexerDetail.metadata.websiteUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--raise)] px-3 py-1 text-xs font-semibold text-[var(--ink)] transition-colors hover:border-[var(--ink)]"
                >
                  <Globe className="h-3 w-3 opacity-70" aria-hidden="true" />
                  <span>Website</span>
                  <ExternalLink className="h-3 w-3 opacity-70" aria-hidden="true" />
                </a>
              )}
              {indexerDetail.metadata.telegramUrl?.startsWith('https://') && (
                <a
                  href={indexerDetail.metadata.telegramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--raise)] px-3 py-1 text-xs font-semibold text-[var(--ink)] transition-colors hover:border-[var(--ink)]"
                >
                  <Send className="h-3 w-3 opacity-70" aria-hidden="true" />
                  <span>Telegram</span>
                  <ExternalLink className="h-3 w-3 opacity-70" aria-hidden="true" />
                </a>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {stats ? (
            <FreshnessPill state={stats.freshnessState} indexedBlock={stats.indexedBlock} />
          ) : statsQuery.isError ? (
            <FreshnessPill state="stale" />
          ) : null}
          <span className="pour-badge">
            <i style={{ background: badgeSummary.dotColor }} aria-hidden="true" />
            <span>{badgeSummary.text}</span>
          </span>
          {token.isCto && (
            <AssetBadge tag={getCtoBadgeTag(token.ctoOriginAddress)} size="sm" />
          )}
          {canApplyForCto && (
            <Link
              href={`/cto?token=${normalizedAddress}`}
              className="inline-flex items-center rounded-full border border-[var(--line)] bg-[var(--raise)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ink2)] transition-colors hover:border-[var(--ink)] hover:text-[var(--ink)]"
            >
              Apply for CTO
            </Link>
          )}
          {mounted &&
            vetoCooldownActive &&
            !pendingCtoActive &&
            token.vaultMode !== 5 &&
            tokenAgeEligible &&
            !canEditMetadata && (
              <span className="font-mono text-[11px] text-[var(--ink2)]">
                CTO cooldown: {formatDaysHours(effectiveCooldownUntil - effectiveNow)} left
              </span>
            )}
        </div>
      </header>

      {pendingCtoActive && effectivePendingCto && (
        <section
          role="region"
          aria-label="Community Takeover Proposed (48h Timelock)"
          data-testid="cto-challenge-banner"
          className="mb-6 rounded-2xl border border-[var(--m2)]/50 bg-[color-mix(in_srgb,var(--m2)_12%,var(--paper))] p-4 text-[var(--ink)] sm:p-5"
        >
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--pour-accent-text)]" aria-hidden="true" />
                <h2 className="text-sm font-bold text-[var(--ink)]">
                  Community Takeover Proposed (48h Timelock)
                </h2>
                <span className="rounded-full border border-[var(--m2)]/40 bg-[var(--raise)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--pour-accent-text)]">
                  {effectiveNow >= effectivePendingCto.executableAt
                    ? 'Timelock elapsed: ready for governance execution'
                    : `${formatCountdown(effectivePendingCto.executableAt - effectiveNow)} remaining`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink2)]">
                <span>Proposed CTO lead:</span>
                <CopyAddress address={effectivePendingCto.proposedLead} className="px-2 py-0.5 text-[11px]" />
              </div>

              {effectivePendingCto.proposedSplits.length > 0 && (
                <div className="space-y-1 text-xs text-[var(--ink2)]">
                  <p className="font-semibold text-[var(--ink)]">Proposed team fee splits:</p>
                  <ul className="flex flex-wrap gap-2">
                    {effectivePendingCto.proposedSplits.map((split) => (
                      <li
                        key={`${split.account}-${split.bps}`}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--raise)] px-2 py-1 font-mono text-[11px] text-[var(--ink)]"
                      >
                        <span>{formatShortMonoAddress(split.account)}</span>
                        <span className="font-bold text-[var(--pour-accent-text)]">
                          {formatBps(split.bps)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {!canEditMetadata && (
                <p className="text-xs text-[var(--ink2)]">
                  The current creator can veto on-chain before the countdown ends.
                </p>
              )}

              {vetoDisplayError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--down)]/30 bg-[var(--down)]/10 px-3 py-2 text-xs font-medium text-[var(--down)]"
                >
                  {vetoDisplayError}
                </div>
              )}

              {vetoTxHash && (
                <div
                  role="status"
                  className="flex flex-wrap items-center gap-3 text-xs font-semibold text-[var(--ink)]"
                >
                  {vetoConfirmed ? (
                    <span className="inline-flex items-center gap-1.5 text-[var(--up)]">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>CTO vetoed. Refreshing on-chain status.</span>
                    </span>
                  ) : vetoFailed ? (
                    <span className="text-[var(--down)]">
                      {vetoReverted ? 'Veto transaction reverted on-chain.' : 'Veto transaction failed.'}
                    </span>
                  ) : (
                    <span>Veto transaction pending...</span>
                  )}
                  <a
                    href={getExplorerTxUrl(vetoTxHash, webConfig.chainId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono underline"
                  >
                    <span>Explorer</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              )}
            </div>

            {canEditMetadata && (
              <div className="shrink-0">
                <button
                  type="button"
                  disabled={vetoBusy || vetoConfirmed}
                  onClick={() => {
                    void handleVetoCto();
                  }}
                  className="pour-btn pour-btn-solid pour-btn-sm disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {vetoBusy ? 'Submitting veto...' : "I'm still active: Veto CTO"}
                </button>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Main 2-column token grid (.tgrid) */}
      <div className="pour-tgrid">
        <div className="pour-box min-w-0">
          <div className="pour-price">
            <b>{formatUsdForAsset(token.priceUsd, token.quoteAsset, livePrice)}</b>
            {change24hPct !== null ? (
              <span
                data-testid="token-change-24h"
                className={`pour-chg pour-num ${isUp ? 'up' : 'down'}`}
              >
                {formatPriceChange24h(change24hPct)} today
              </span>
            ) : (
              <span data-testid="token-change-24h" className="pour-chg pour-num text-[var(--ink2)]">
                —
              </span>
            )}
          </div>

          <CandleChart
            candles={candles}
            symbol={token.symbol}
            isLoading={candlesQuery.isPending && !historyUnavailable}
            milestoneTargetPriceUsd={milestoneTargetPriceUsd}
            milestoneTargetLabel={milestoneTargetLabel}
            checkpointHitCount={checkpointHitCount}
            className="mt-4"
          />

          <TradeAndDividendFeed
            token={token}
            recentSwaps={recentSwaps}
            recentConversions={recentConversions}
            livePrice={livePrice}
            liveStatus={detailQuery.isError ? 'closed' : wsStatus}
            lastDataAtMs={feedLastDataAtMs}
            onRetry={() => {
              void detailQuery.refetch();
              void statsQuery.refetch();
            }}
          />
        </div>

        <div className="grid min-w-0 content-start gap-6">
          <ZapTradePanel
            token={token}
            livePrice={livePrice}
            activePredictMarket={predictConfigured ? activePredictMarket : undefined}
          />
          <ClaimableDividendBox
            token={token}
            recentConversions={recentConversions}
            livePrice={livePrice}
            lensDividend={lensConfirmedExists ? lensOverview.dividend : undefined}
            lensPendingReward={userTokenPosition?.pendingDividend}
            onRefetchLens={() => {
              void lensBatchQuery.refetch();
            }}
          />
          <XBeneficiaryCard token={token} />
          <ReferralShareBox
            tokenAddress={token.address}
            quoteAsset={token.quoteAsset}
            deployment={tokenDeployment.id}
            lensNativeClaimable={userNativeReferralClaim?.referralClaimable}
            lensQuoteClaimable={userQuoteReferralClaim?.referralClaimable}
            onRefetchLens={() => {
              void lensBatchQuery.refetch();
            }}
          />
        </div>
      </div>
      {canEditMetadata && (
        <TokenEditMetadataModal
          open={editDetailsOpen && canEditMetadata}
          tokenAddress={getAddress(token.address)}
          tokenSymbol={token.symbol}
          deployment={tokenDeployment.id}
          initialMetadata={indexerDetail?.metadata ?? null}
          initialImageUrl={token.imageUrl}
          poolId={token.poolId as Hex}
          totalFeeBps={token.totalFeeBps}
          feeLocked={token.feeLocked}
          onOnChainUpdated={() => {
            void lensBatchQuery.refetch();
            void detailQuery.refetch();
          }}
          onClose={() => setEditDetailsOpen(false)}
        />
      )}
    </div>
  );
}
