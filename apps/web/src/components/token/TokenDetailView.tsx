'use client';

import {
  ELYSIUM_V3_WHYPE_USDC_500,
  ERC20_ABI,
  POUR_LENS_ABI,
  computePriceChange24hPct,
  formatPriceChange24h,
} from '@pour/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ExternalLink, Globe, Pencil, Send, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { type Address, getAddress, isAddress, zeroAddress } from 'viem';
import { useAccount, useReadContracts } from 'wagmi';
import { PourMark } from '@/components/brand/PourMark';
import { CandleChart } from '@/components/token/CandleChart';
import { ClaimableDividendBox } from '@/components/token/ClaimableDividendBox';
import { ReferralShareBox } from '@/components/token/ReferralShareBox';
import { TokenEditMetadataModal } from '@/components/token/TokenEditMetadataModal';
import { TradeAndDividendFeed } from '@/components/token/TradeAndDividendFeed';
import { XBeneficiaryCard } from '@/components/token/XBeneficiaryCard';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { AssetBadge, resolveAssetMeta } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { FreshnessPill } from '@/components/ui/FreshnessPill';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { fetchStats, fetchTokenCandles, fetchTokenDetail } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { formatBps, formatUsd } from '@/lib/format';
import {
  LENS_QUOTE_ASSETS,
  type PourLensAccountPortfolio,
  type PourLensTokenOverview,
  V3_SLOT0_ABI,
  buildTokenSummaryFromLens,
  resolveEffectiveLiveHypeUsd,
} from '@/lib/lens';
import { formatPriceAge, formatUsdForAsset } from '@/lib/pool';
import type { TokenSummary } from '@/lib/schemas';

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
  const { address: account, isConnected } = useAccount();
  const webConfig = getWebConfig();
  const pourLensAddress = webConfig.contracts.pourLens;
  const lensConfigured = pourLensAddress !== zeroAddress;
  const [nowSeconds, setNowSeconds] = useState<number>(0);
  const [editDetailsOpen, setEditDetailsOpen] = useState<boolean>(false);
  const trimmed = address.trim();
  const normalizedAddress =
    trimmed.length > 0 && isAddress(trimmed) && getAddress(trimmed) !== zeroAddress
      ? getAddress(trimmed)
      : null;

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

  useEffect(() => {
    setEditDetailsOpen(false);
  }, [account, normalizedAddress]);

  const { status: wsStatus, lastDataAtMs: wsLastDataAtMs } = useLiveStream({
    tokenAddress: normalizedAddress,
    subscribeArena: false,
    enabled: normalizedAddress !== null,
  });

  const lensContracts = useMemo(() => {
    if (!normalizedAddress || !lensConfigured) return [];
    const calls: Array<{
      readonly address: Address;
      readonly abi: readonly unknown[];
      readonly functionName: string;
      readonly args?: readonly unknown[];
      readonly chainId: number;
    }> = [
      {
        address: pourLensAddress,
        abi: POUR_LENS_ABI,
        functionName: 'getTokenOverview',
        args: [normalizedAddress],
        chainId: webConfig.chainId,
      },
      {
        address: normalizedAddress,
        abi: ERC20_ABI,
        functionName: 'name',
        chainId: webConfig.chainId,
      },
      {
        address: normalizedAddress,
        abi: ERC20_ABI,
        functionName: 'symbol',
        chainId: webConfig.chainId,
      },
      {
        address: ELYSIUM_V3_WHYPE_USDC_500,
        abi: V3_SLOT0_ABI,
        functionName: 'slot0',
        chainId: webConfig.chainId,
      },
    ];
    if (mounted && isConnected && account) {
      calls.push({
        address: pourLensAddress,
        abi: POUR_LENS_ABI,
        functionName: 'getAccountPortfolio',
        args: [account, [normalizedAddress], LENS_QUOTE_ASSETS],
        chainId: webConfig.chainId,
      });
    }
    return calls;
  }, [account, isConnected, lensConfigured, mounted, normalizedAddress, pourLensAddress, webConfig.chainId]);

  const lensBatchQuery = useReadContracts({
    contracts: lensContracts as never,
    query: {
      enabled: mounted && normalizedAddress !== null && lensConfigured,
      placeholderData: keepPreviousData,
    },
  });

  const detailQuery = useQuery({
    queryKey: pourQueryKeys.tokenDetail(normalizedAddress ?? 'invalid'),
    queryFn: () => fetchTokenDetail(normalizedAddress!),
    enabled: normalizedAddress !== null,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });

  const candlesQuery = useQuery({
    queryKey: pourQueryKeys.tokenCandles(normalizedAddress ?? 'invalid', { limit: 240 }),
    queryFn: () => fetchTokenCandles(normalizedAddress!, { limit: 240 }),
    enabled: normalizedAddress !== null,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    enabled: normalizedAddress !== null,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });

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

  const lensBatch = lensBatchQuery.data as
    | readonly { readonly status?: string; readonly result?: unknown }[]
    | undefined;
  const lensOverview =
    lensBatch?.[0]?.status === 'success'
      ? (lensBatch[0].result as PourLensTokenOverview)
      : undefined;
  const onChainName =
    lensBatch?.[1]?.status === 'success' && typeof lensBatch[1].result === 'string'
      ? lensBatch[1].result
      : null;
  const onChainSymbol =
    lensBatch?.[2]?.status === 'success' && typeof lensBatch[2].result === 'string'
      ? lensBatch[2].result
      : null;
  const onChainSlot0 =
    lensBatch?.[3]?.status === 'success'
      ? (lensBatch[3].result as readonly [bigint, ...unknown[]])
      : undefined;
  const onChainHypeSqrtPriceX96 =
    onChainSlot0 && typeof onChainSlot0[0] === 'bigint' ? onChainSlot0[0] : null;
  const lensPortfolio =
    lensBatch?.[4]?.status === 'success'
      ? (lensBatch[4].result as PourLensAccountPortfolio)
      : undefined;

  const indexerDetail = detailQuery.data?.data ?? null;
  const lensConfirmedExists = lensOverview?.exists === true;
  const lensConfirmedMissing = lensConfigured && lensOverview !== undefined && !lensOverview.exists;
  const lensWaiting = lensConfigured && (!mounted || lensBatchQuery.isPending);

  // Loading: wait for lens (when configured) or indexer (when lens is not configured)
  if ((lensConfigured && lensWaiting && !indexerDetail) || (!lensConfigured && detailQuery.isPending)) {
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
  const effectiveNow = nowSeconds > 0 ? nowSeconds : Math.floor(Date.now() / 1000);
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
      })
    : indexerDetail!.token;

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
          <span className="pour-mono text-xs font-semibold text-[var(--ink2)]">
            {formatBps(token.totalFeeBps)} swap fee · MC{' '}
            {formatUsdForAsset(token.marketCapUsd, token.quoteAsset, livePrice, { compact: true })}{' '}
            · 24h{' '}
            {historyUnavailable
              ? '—'
              : formatUsdForAsset(token.volume24hUsd, token.quoteAsset, livePrice, { compact: true })}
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
          {token.isCto && <AssetBadge tag="cto" size="sm" />}
        </div>
      </header>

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
          <ZapTradePanel token={token} livePrice={livePrice} />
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
          initialMetadata={indexerDetail?.metadata ?? null}
          onClose={() => setEditDetailsOpen(false)}
        />
      )}
    </div>
  );
}
