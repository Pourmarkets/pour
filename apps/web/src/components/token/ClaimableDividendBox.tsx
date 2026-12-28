'use client';

import {
  ASSET_REGISTRY_ABI,
  ELYSIUM_ADDRESSES,
  ERC20_ABI,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  HARD_ASSET_FILLER_ABI,
  POOL_MANAGER_ABI,
  computeV4PoolLiquiditySlot,
  decodeV4Liquidity,
  getExplorerTxUrl,
} from '@pour/shared';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { type Hex, getAddress, isAddress, zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useReadContract,
  useReadContracts,
  useWriteContract,
} from 'wagmi';
import { resolveAssetMeta } from '@/components/ui/AssetBadge';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { getWebConfig, hasCoreContracts, resolveWebDeployment } from '@/lib/config';
import { formatTokenAmount, formatUsd } from '@/lib/format';
import {
  formatFillerConversionSummary,
  formatV4RouteSummary,
  isFillerOnlyDividendAsset,
  parseFillerRateConfig,
  parsePairRouteInfo,
} from '@/lib/launch';
import type { PourLensTokenDividendView } from '@/lib/lens';
import { type LiveHypeUsdStatus, formatUsdForAsset, getAssetDecimals } from '@/lib/pool';
import type { TokenDividendItem, TokenSummary } from '@/lib/schemas';
import { formatWalletError } from '@/lib/walletError';

const CAT_BODY_PATH =
  'M50 90 C29 90 14 78 14 59 C14 51 16 45 19 40 L22 9 L45 27 C47 26.6 48.5 26.5 50 26.5 C51.5 26.5 53 26.6 55 27 L78 9 L81 40 C84 45 86 51 86 59 C86 78 71 90 50 90 Z';

const STREAM_DURATION_SECONDS = 6 * 3600;

const REWARD_FILL_COLORS: Record<string, string> = {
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

interface DividendStreamState {
  readonly isStreaming: boolean;
  readonly hasConverted: boolean;
  readonly label: string | null;
  readonly fillPercent: number;
}

function computeDividendStreamState(
  latestConversionTs: number | undefined,
  nowSeconds: number | null,
): DividendStreamState {
  if (latestConversionTs === undefined || latestConversionTs <= 0) {
    return {
      isStreaming: false,
      hasConverted: false,
      label: null,
      fillPercent: 12,
    };
  }
  if (nowSeconds === null) {
    return {
      isStreaming: false,
      hasConverted: true,
      label: null,
      fillPercent: 25,
    };
  }
  const elapsed = Math.max(0, nowSeconds - latestConversionTs);
  if (elapsed >= STREAM_DURATION_SECONDS) {
    return {
      isStreaming: false,
      hasConverted: true,
      label: null,
      fillPercent: 25,
    };
  }
  const remaining = Math.max(60, STREAM_DURATION_SECONDS - elapsed);
  const hours = Math.floor(remaining / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  const progress = elapsed / STREAM_DURATION_SECONDS;
  return {
    isStreaming: true,
    hasConverted: true,
    label: `${hours}h ${minutes}m`,
    fillPercent: Math.max(25, Math.min(82, Math.round(25 + progress * 55))),
  };
}

export interface ClaimableDividendBoxProps {
  readonly token: TokenSummary;
  readonly recentConversions?: readonly TokenDividendItem[];
  readonly livePrice?: LiveHypeUsdStatus;
  readonly lensDividend?: PourLensTokenDividendView;
  readonly lensPendingReward?: bigint;
  readonly onRefetchLens?: () => void;
  readonly className?: string;
}

/** "What's inside" cat-vessel dividend vault card with 6h stream readout and 1-click claim(token). */
export function ClaimableDividendBox({
  token,
  recentConversions = [],
  livePrice,
  lensDividend,
  lensPendingReward,
  onRefetchLens,
  className = '',
}: ClaimableDividendBoxProps) {
  const clipId = useId();
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const { address, isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const webConfig = getWebConfig();
  const tokenDeployment = resolveWebDeployment(webConfig, token.deployment);
  const dividendVaultAddress = tokenDeployment.contracts.dividendVault;
  const contractsReady =
    hasCoreContracts(tokenDeployment.contracts) && dividendVaultAddress !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;
  const supportsDividends = token.vaultMode === 0 || token.vaultMode === 2 || token.vaultMode === 5;
  const normalizedQuote = getAddress(token.quoteAsset);
  const normalizedReward = getAddress(token.dividendRewardAsset);
  const needsConversion = supportsDividends && normalizedReward !== normalizedQuote;

  const { data: registryAddressData } = useReadContract({
    address: dividendVaultAddress,
    abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
    functionName: 'assetRegistry',
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady && needsConversion,
      placeholderData: keepPreviousData,
      staleTime: Infinity,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      retry: false,
      meta: { skipBlockRefresh: true },
    },
  });

  const resolvedRegistryAddress =
    typeof registryAddressData === 'string' &&
    isAddress(registryAddressData) &&
    getAddress(registryAddressData) !== zeroAddress
      ? getAddress(registryAddressData)
      : undefined;

  const { data: pairRouteData } = useReadContract({
    address: resolvedRegistryAddress ?? zeroAddress,
    abi: ASSET_REGISTRY_ABI,
    functionName: 'getPairRoute',
    args: [normalizedQuote, normalizedReward],
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady && needsConversion && Boolean(resolvedRegistryAddress),
      placeholderData: keepPreviousData,
      staleTime: Infinity,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      retry: false,
      meta: { skipBlockRefresh: true },
    },
  });

  const onChainPairRoute = useMemo(() => parsePairRouteInfo(pairRouteData), [pairRouteData]);
  const latestUsedFiller = recentConversions[0]?.viaFiller === true;
  const isFillerPaid =
    needsConversion &&
    (onChainPairRoute
      ? onChainPairRoute.venue === 0 || latestUsedFiller
      : isFillerOnlyDividendAsset(normalizedReward) || latestUsedFiller);

  const hasLensPending = lensPendingReward !== undefined;
  const pendingEnabled =
    !hasLensPending && mounted && isConnected && Boolean(address) && contractsReady && supportsDividends;
  const { data: pendingData, refetch } = useReadContract({
    address: dividendVaultAddress,
    abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
    functionName: 'pendingReward',
    args: address ? [getAddress(token.address), address] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled: pendingEnabled,
      placeholderData: keepPreviousData,
      refetchInterval: pendingEnabled && isVisible ? 20_000 : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const { data: fillerAddressData } = useReadContract({
    address: dividendVaultAddress,
    abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
    functionName: 'filler',
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady && (isFillerPaid || onChainPairRoute?.venue === 2),
      placeholderData: keepPreviousData,
      staleTime: Infinity,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      retry: false,
      meta: { skipBlockRefresh: true },
    },
  });

  const resolvedFillerAddress =
    typeof fillerAddressData === 'string' &&
    isAddress(fillerAddressData) &&
    getAddress(fillerAddressData) !== zeroAddress
      ? getAddress(fillerAddressData)
      : undefined;

  const v4HealthContracts = useMemo(() => {
    if (onChainPairRoute?.venue !== 2 || !onChainPairRoute.hop1PoolId) return [];
    const calls: Array<{
      readonly address: `0x${string}`;
      readonly abi: readonly unknown[];
      readonly functionName: string;
      readonly args: readonly unknown[];
      readonly chainId: number;
    }> = [
      {
        address: ELYSIUM_ADDRESSES.PoolManager,
        abi: POOL_MANAGER_ABI,
        functionName: 'extsload',
        args: [computeV4PoolLiquiditySlot(onChainPairRoute.hop1PoolId)],
        chainId: webConfig.chainId,
      },
    ];
    if (onChainPairRoute.hasHop2 && onChainPairRoute.hop2PoolId) {
      calls.push({
        address: ELYSIUM_ADDRESSES.PoolManager,
        abi: POOL_MANAGER_ABI,
        functionName: 'extsload',
        args: [computeV4PoolLiquiditySlot(onChainPairRoute.hop2PoolId)],
        chainId: webConfig.chainId,
      });
    }
    if (resolvedFillerAddress && normalizedReward !== zeroAddress) {
      calls.push({
        address: normalizedReward,
        abi: ERC20_ABI,
        functionName: 'balanceOf',
        args: [resolvedFillerAddress],
        chainId: webConfig.chainId,
      });
    }
    return calls;
  }, [normalizedReward, onChainPairRoute, resolvedFillerAddress, webConfig.chainId]);

  const { data: rawV4HealthData } = useReadContracts({
    contracts: v4HealthContracts as never,
    query: {
      enabled: mounted && contractsReady && v4HealthContracts.length > 0,
      placeholderData: keepPreviousData,
      staleTime: Infinity,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      retry: false,
      meta: { skipBlockRefresh: true },
    },
  });

  const v4HealthData = rawV4HealthData as
    | readonly { readonly status?: string; readonly result?: unknown }[]
    | undefined;

  const v4RouteHealth = useMemo(() => {
    if (onChainPairRoute?.venue !== 2 || !v4HealthData || v4HealthData.length === 0) return null;
    const hop1Entry = v4HealthData[0];
    if (hop1Entry?.status !== 'success' || typeof hop1Entry.result !== 'string') return null;
    const hop1Liq = decodeV4Liquidity(hop1Entry.result as Hex);

    let cursor = 1;
    let hop2Ok = true;
    if (onChainPairRoute.hasHop2 && onChainPairRoute.hop2PoolId) {
      const hop2Entry = v4HealthData[cursor++];
      if (hop2Entry?.status !== 'success' || typeof hop2Entry.result !== 'string') return null;
      hop2Ok = decodeV4Liquidity(hop2Entry.result as Hex) > 0n;
    }

    const fillerEntry = v4HealthData[cursor];
    const fillerReserveBalance =
      fillerEntry?.status === 'success' && typeof fillerEntry.result === 'bigint'
        ? fillerEntry.result
        : null;

    return {
      isLiquid: hop1Liq > 0n && hop2Ok,
      fillerReserveStocked: fillerReserveBalance !== null && fillerReserveBalance > 0n,
      hasFillerCheck: fillerReserveBalance !== null,
    };
  }, [onChainPairRoute, v4HealthData]);

  const { data: fillerRateData } = useReadContract({
    address: resolvedFillerAddress ?? zeroAddress,
    abi: HARD_ASSET_FILLER_ABI,
    functionName: 'rates',
    args: [normalizedQuote, normalizedReward],
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady && isFillerPaid && Boolean(resolvedFillerAddress),
      placeholderData: keepPreviousData,
      staleTime: Infinity,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      retry: false,
      meta: { skipBlockRefresh: true },
    },
  });

  const { writeContractAsync, data: txHash, isPending: isWriting, reset: resetWrite } = useWriteContract();
  const {
    isLoading: isConfirming,
    isSuccess: isConfirmed,
    isError: isReceiptError,
    error: receiptError,
  } = useWalletFirstReceipt({
    hash: txHash,
    chainId: webConfig.chainId,
  });

  const [claimError, setClaimError] = useState<string | null>(null);
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (!mounted) return;
    const tick = (): void => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    };
    tick();
    const timer = window.setInterval(tick, 60_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [mounted]);

  useEffect(() => {
    if (isConfirmed) {
      if (onRefetchLens) {
        onRefetchLens();
      } else {
        void refetch();
      }
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(token.address) });
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
    }
  }, [isConfirmed, onRefetchLens, queryClient, refetch, token.address]);

  const rewardMeta = resolveAssetMeta(token.dividendRewardAsset);
  const rewardDecimals = getAssetDecimals(token.dividendRewardAsset);
  const quoteMeta = resolveAssetMeta(token.quoteAsset);
  const quoteDecimals = getAssetDecimals(token.quoteAsset);
  const pendingWei =
    lensPendingReward !== undefined
      ? lensPendingReward
      : typeof pendingData === 'bigint'
        ? pendingData
        : 0n;
  const walletReady = mounted && isConnected && Boolean(address);
  const txBusy = isWriting || isConfirming;
  const fillColor = REWARD_FILL_COLORS[rewardMeta.label] ?? '#E9B10C';

  const latestConvertTs =
    recentConversions[0]?.blockTimestamp ??
    (lensDividend && lensDividend.lastConvertAt > 0 ? lensDividend.lastConvertAt : undefined);
  const streamInfo = useMemo(
    () => computeDividendStreamState(latestConvertTs, nowSeconds),
    [latestConvertTs, nowSeconds],
  );
  const v4RouteSummary = useMemo(() => {
    if (!needsConversion || isFillerPaid) return null;
    return formatV4RouteSummary({
      quoteAsset: normalizedQuote,
      rewardAsset: normalizedReward,
      quoteSymbol: quoteMeta.symbol,
      rewardSymbol: rewardMeta.symbol,
      onChainRoute: onChainPairRoute,
    });
  }, [
    isFillerPaid,
    needsConversion,
    normalizedQuote,
    normalizedReward,
    onChainPairRoute,
    quoteMeta.symbol,
    rewardMeta.symbol,
  ]);
  const fillerRate = useMemo(() => parseFillerRateConfig(fillerRateData), [fillerRateData]);
  const fillerSummary = useMemo(() => {
    if (!isFillerPaid) return null;
    return formatFillerConversionSummary({
      quoteSymbol: quoteMeta.symbol,
      quoteDecimals,
      rewardSymbol: rewardMeta.symbol,
      rewardDecimals,
      fillerRate,
      recentConversions,
      nowSeconds: nowSeconds ?? 0,
    });
  }, [
    fillerRate,
    isFillerPaid,
    nowSeconds,
    quoteDecimals,
    quoteMeta.symbol,
    recentConversions,
    rewardDecimals,
    rewardMeta.symbol,
  ]);
  const translateY = Math.round(92 - (streamInfo.fillPercent / 100) * 62);

  async function handleClaimDividends(): Promise<void> {
    setClaimError(null);
    resetWrite?.();
    if (!supportsDividends) {
      setClaimError('This pool routes creator fees without a hard-asset dividend vault.');
      return;
    }
    if (!contractsReady) {
      setClaimError('Preview mode: dividend claims open once POUR contracts deploy on Elysium.');
      return;
    }
    if (!walletReady) {
      setClaimError('Connect your wallet in the top bar to claim your dividends.');
      return;
    }
    if (!onConfiguredChain) {
      setClaimError(`Switch wallet to ${webConfig.chain.name} (${webConfig.chainId}) to claim.`);
      return;
    }

    try {
      await writeContractAsync({
        address: dividendVaultAddress,
        abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
        functionName: 'claim',
        args: [getAddress(token.address)],
      });
    } catch (error) {
      setClaimError(formatWalletError(error, 'Dividend claim failed.'));
    }
  }

  return (
    <section
      aria-label="What's inside"
      className={`pour-box min-w-0 space-y-4 ${className}`.trim()}
    >
      <h3 className="font-display text-[28px] leading-none font-[850] text-[var(--ink)] [font-variation-settings:'wdth'_80]">
        What&apos;s inside
      </h3>

      {!supportsDividends ? (
        <p className="text-sm text-[var(--ink2)]">
          {token.vaultMode === 1
            ? 'X Creator Vault: 100% of creator fees are held for the tagged X account.'
            : token.vaultMode === 3
              ? 'Buy back and burn: 100% of creator fees buy back and burn supply.'
              : 'Team split: 100% of creator fees split across team wallets.'}
        </p>
      ) : (
        <>
          <div className="pour-vault">
            <svg viewBox="0 0 100 100" aria-hidden="true">
              <defs>
                <clipPath id={clipId}>
                  <path d={CAT_BODY_PATH} />
                </clipPath>
              </defs>
              <path d={CAT_BODY_PATH} fill="var(--paper)" />
              <g clipPath={`url(#${clipId})`}>
                <g className="pour-liq" style={{ transform: `translateY(${translateY}px)` }}>
                  <g className="pour-wv">
                    <path
                      d="M0 0 Q12.5 -5 25 0 T50 0 T75 0 T100 0 T125 0 T150 0 L150 120 L0 120 Z"
                      fill={fillColor}
                    />
                  </g>
                </g>
              </g>
              <path d={CAT_BODY_PATH} fill="none" stroke="var(--ink)" strokeWidth="2.4" />
              <circle cx="36" cy="55" r="7.2" fill="var(--ink)" />
              <circle cx="36" cy="55" r="2.6" fill="var(--paper)" />
              <circle cx="64" cy="55" r="7.2" fill="var(--ink)" />
              <circle cx="64" cy="55" r="2.6" fill="var(--paper)" />
              <path d="M45.5 66 H54.5 L50 71.5 Z" fill="var(--ink)" />
            </svg>

            <div className="min-w-0">
              <p className="pour-vault-big">
                {livePrice
                  ? formatUsdForAsset(token.totalDividendsUsd, token.quoteAsset, livePrice)
                  : formatUsd(token.totalDividendsUsd)}
              </p>
              <p
                data-testid="dividend-stream-copy"
                className="mt-1.5 text-[14px] leading-snug text-[var(--ink2)]"
              >
                {streamInfo.isStreaming && streamInfo.label
                  ? `Paid to holders so far in ${rewardMeta.label}. Next drip is streaming, ${streamInfo.label} left.`
                  : streamInfo.hasConverted
                    ? `Paid to holders so far in ${rewardMeta.label}. Next drip starts once trading fees reach the conversion amount.`
                    : 'No drip yet. The first one starts once trading fees reach the conversion amount.'}
              </p>
              {lensDividend && (lensDividend.totalConverted > 0n || lensDividend.pendingQuote > 0n) && (
                <p
                  data-testid="lens-dividend-stats"
                  className="mt-1 font-mono text-[11px] font-medium text-[var(--ink2)]"
                >
                  {lensDividend.totalConverted > 0n
                    ? `${formatTokenAmount(lensDividend.totalConverted, rewardDecimals, 4)} ${rewardMeta.symbol} distributed`
                    : ''}
                  {lensDividend.totalConverted > 0n && lensDividend.pendingQuote > 0n ? ' · ' : ''}
                  {lensDividend.pendingQuote > 0n
                    ? `${formatTokenAmount(lensDividend.pendingQuote, quoteDecimals, 4)} ${quoteMeta.symbol} queued`
                    : ''}
                </p>
              )}
              {v4RouteSummary && (
                <p
                  data-testid="v4-route-summary"
                  className="mt-1.5 text-xs leading-snug text-[var(--ink2)]"
                >
                  {v4RouteSummary}
                  {v4RouteHealth && (
                    <span
                      data-testid="v4-route-health"
                      className={`ml-1.5 font-medium ${
                        v4RouteHealth.isLiquid ? 'text-[var(--up)]' : 'text-[var(--down)]'
                      }`}
                    >
                      · {v4RouteHealth.isLiquid ? 'Route liquid' : 'Route dry'}
                      {v4RouteHealth.hasFillerCheck
                        ? v4RouteHealth.fillerReserveStocked
                          ? ' (emergency filler stocked)'
                          : ' (no filler reserve)'
                        : ''}
                    </span>
                  )}
                </p>
              )}
              {fillerSummary && (
                <p
                  data-testid="filler-rate-summary"
                  className={`mt-1.5 text-xs leading-snug ${
                    fillerSummary.isStale ? 'font-medium text-[var(--down)]' : 'text-[var(--ink2)]'
                  }`}
                >
                  {fillerSummary.text}
                </p>
              )}
            </div>
          </div>

          {token.vaultMode === 5 && (
            <div
              data-testid="pour-split-breakdown"
              className="grid grid-cols-2 gap-2 rounded-[14px] border border-[var(--line)] bg-[var(--paper)] p-3 text-[11px]"
            >
              <div>
                <p className="font-mono font-bold text-[var(--pour-accent-text)]">50% $POUR Burn</p>
                <p className="text-[var(--ink2)]">Continuous 15s buyback to dead address</p>
              </div>
              <div>
                <p className="font-mono font-bold text-[var(--ink)]">20% KNTQ Dividends</p>
                <p className="text-[var(--ink2)]">Direct KNTQ streamed over 6h</p>
              </div>
              <div>
                <p className="font-mono font-bold text-[var(--ink)]">15% Marketing</p>
                <p className="text-[var(--ink2)]">Auto-pushed in KNTQ</p>
              </div>
              <div>
                <p className="font-mono font-bold text-[var(--ink)]">15% Treasury</p>
                <p className="text-[var(--ink2)]">Auto-pushed in KNTQ</p>
              </div>
            </div>
          )}

          <div className="rounded-[14px] border border-[var(--line)] bg-[var(--paper)] px-3.5 py-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--ink2)]">Your claimable {rewardMeta.symbol}</span>
              <span className="font-mono font-bold tabular-nums text-[var(--ink)]">
                {walletReady
                  ? `${formatTokenAmount(pendingWei, rewardDecimals, 6)} ${rewardMeta.symbol}`
                  : '—'}
              </span>
            </div>
            {!walletReady && (
              <p className="mt-1 text-[11px] text-[var(--ink2)]">
                Connect your wallet to check your claimable dividends.
              </p>
            )}
          </div>

          {claimError && (
            <div
              role="alert"
              className="rounded-[14px] border border-[var(--m1)]/40 bg-[color-mix(in_srgb,var(--m1)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-medium text-[var(--ink)]"
            >
              {claimError}
            </div>
          )}

          {txHash &&
            (isReceiptError ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{receiptError?.message ?? 'Dividend claim failed on-chain.'}</span>
                </span>
                <a
                  href={getExplorerTxUrl(txHash, webConfig.chainId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline"
                >
                  <span>Explorer</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            ) : (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--up)]/30 bg-[color-mix(in_srgb,var(--up)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--up)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{isConfirmed ? 'Dividends claimed!' : 'Claim pending...'}</span>
                </span>
                <a
                  href={getExplorerTxUrl(txHash, webConfig.chainId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline"
                >
                  <span>Explorer</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            ))}

          <button
            type="button"
            disabled={
              txBusy ||
              !walletReady ||
              !contractsReady ||
              !onConfiguredChain ||
              pendingWei === 0n
            }
            onClick={() => {
              void handleClaimDividends();
            }}
            className="pour-btn pour-btn-solid pour-btn-sm w-full disabled:cursor-not-allowed disabled:opacity-55"
          >
            <span>
              {txBusy
                ? 'Claiming…'
                : walletReady && pendingWei > 0n
                  ? `Claim ${formatTokenAmount(pendingWei, rewardDecimals, 4)} ${rewardMeta.symbol}`
                  : 'Claim Dividends'}
            </span>
          </button>
        </>
      )}
    </section>
  );
}
