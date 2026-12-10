'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Lock, ShieldAlert, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { getAddress, isAddress, zeroAddress } from 'viem';
import { GoldenGooseMark } from '@/components/brand/GoldenGooseMark';
import { CandleChart } from '@/components/token/CandleChart';
import { ClaimableDividendBox } from '@/components/token/ClaimableDividendBox';
import { ReferralShareBox } from '@/components/token/ReferralShareBox';
import { TradeAndDividendFeed } from '@/components/token/TradeAndDividendFeed';
import { XBeneficiaryCard } from '@/components/token/XBeneficiaryCard';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { AssetBadge } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { fetchTokenCandles, fetchTokenDetail } from '@/lib/api';
import { formatBps, formatCompactUsd, formatUsd } from '@/lib/format';

export interface TokenDetailViewProps {
  readonly address: string;
  readonly className?: string;
}

/** Full POUR Token Detail Trading Terminal with live WS sync, 1m OHLCV chart, HYPE Zap, dividends, X card, and referrals. */
export function TokenDetailView({ address, className = '' }: TokenDetailViewProps) {
  const trimmed = address.trim();
  const normalizedAddress =
    trimmed.length > 0 && isAddress(trimmed) && getAddress(trimmed) !== zeroAddress
      ? getAddress(trimmed)
      : null;

  useLiveStream({
    tokenAddress: normalizedAddress,
    subscribeArena: false,
    enabled: normalizedAddress !== null,
  });

  const detailQuery = useQuery({
    queryKey: pourQueryKeys.tokenDetail(normalizedAddress ?? 'invalid'),
    queryFn: () => fetchTokenDetail(normalizedAddress!),
    enabled: normalizedAddress !== null,
  });

  const candlesQuery = useQuery({
    queryKey: pourQueryKeys.tokenCandles(normalizedAddress ?? 'invalid', { limit: 240 }),
    queryFn: () => fetchTokenCandles(normalizedAddress!, { limit: 240 }),
    enabled: normalizedAddress !== null,
  });

  if (normalizedAddress === null) {
    return (
      <div className={`card-porcelain mx-auto max-w-xl rounded-3xl p-8 text-center ${className}`.trim()}>
        <span className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FEE2E2] text-[#B91C1C]">
          <ShieldAlert className="h-6 w-6" aria-hidden="true" />
        </span>
        <h1 className="mt-4 font-display text-2xl font-extrabold text-[#141210]">
          Invalid Token Address
        </h1>
        <p className="mt-2 text-sm text-[#6B655D]">
          The requested path does not contain a valid non-zero EVM contract address.
        </p>
        <Link
          href="/"
          className="btn-molten mt-6 inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Explore</span>
        </Link>
      </div>
    );
  }

  if (detailQuery.isPending) {
    return (
      <div aria-label="Loading token terminal" className={`space-y-6 ${className}`.trim()}>
        <div className="card-porcelain h-36 animate-pulse rounded-3xl p-6" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="card-porcelain h-96 animate-pulse rounded-3xl lg:col-span-8" />
          <div className="card-porcelain h-96 animate-pulse rounded-3xl lg:col-span-4" />
        </div>
      </div>
    );
  }

  if (detailQuery.isError) {
    return (
      <div className={`card-porcelain mx-auto max-w-xl rounded-3xl p-8 text-center ${className}`.trim()}>
        <h1 className="font-display text-xl font-extrabold text-[#141210]">
          Unable to Load Token Terminal
        </h1>
        <p className="mt-2 text-sm text-[#6B655D]">
          {detailQuery.error instanceof Error ? detailQuery.error.message : 'Please retry shortly.'}
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => {
              void detailQuery.refetch();
            }}
            className="btn-molten cursor-pointer rounded-2xl px-5 py-2.5 text-sm"
          >
            Retry
          </button>
          <Link href="/" className="btn-porcelain rounded-2xl px-5 py-2.5 text-sm">
            Back to Explore
          </Link>
        </div>
      </div>
    );
  }

  const detail = detailQuery.data?.data ?? null;
  if (!detail) {
    return (
      <div className={`card-porcelain mx-auto max-w-xl rounded-3xl p-8 text-center ${className}`.trim()}>
        <GoldenGooseMark size={64} title="Token not found" className="mx-auto" />
        <h1 className="mt-4 font-display text-2xl font-extrabold text-[#141210]">
          Token Not Found
        </h1>
        <p className="mt-2 text-sm text-[#6B655D]">
          No POUR launch was found at <span className="font-mono">{normalizedAddress}</span>.
        </p>
        <Link
          href="/"
          className="btn-molten mt-6 inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Explore</span>
        </Link>
      </div>
    );
  }

  const { token, recentSwaps, recentConversions } = detail;
  const candles = candlesQuery.data?.data?.candles ?? [];
  const isXClaimable = token.vaultMode === 1 || token.vaultMode === 2;
  const isModeDBuyback = token.vaultMode === 3;
  const isTeamVault = token.vaultMode === 4;
  const hasRewardAsset = token.dividendRewardAsset.toLowerCase() !== zeroAddress;

  return (
    <div className={`min-w-0 space-y-6 ${className}`.trim()}>
      <div className="flex items-center justify-between gap-2">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6B655D] hover:text-[#141210]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to Explore</span>
        </Link>

        <span className="font-mono text-[11px] font-semibold text-[#6B655D]">
          0% token tax · {formatBps(token.totalFeeBps)} swap fee
        </span>
      </div>

      {/* Token Header + 4 Key Metrics */}
      <header className="card-porcelain rounded-3xl p-5 sm:p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-start gap-4">
            <TokenAvatar
              symbol={token.symbol}
              name={token.name}
              imageUrl={token.imageUrl}
              size={56}
            />
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate font-display text-2xl font-extrabold tracking-tight text-[#141210] sm:text-3xl">
                  {token.name}
                </h1>
                <span className="rounded-lg border border-[#EAE2D6] bg-[#FAF7F2] px-2 py-0.5 font-mono text-xs font-extrabold text-[#6B655D]">
                  ${token.symbol}
                </span>
                <CopyAddress address={token.address} />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {isModeDBuyback ? (
                  <AssetBadge tag="buyback" size="sm" label="Mode D Buyback" />
                ) : isTeamVault ? (
                  <AssetBadge tag="team" size="sm" label="Team Vault" />
                ) : (
                  hasRewardAsset && <AssetBadge address={token.dividendRewardAsset} size="sm" />
                )}

                {isXClaimable && (
                  <AssetBadge
                    tag="x-claimable"
                    size="sm"
                    label={token.xHandle ? `X · @${token.xHandle}` : 'X-Claimable'}
                  />
                )}

                {token.isCto && <AssetBadge tag="cto" size="sm" />}

                {token.feeLocked && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#047857]/20 bg-[#ECFDF5] px-2 py-0.5 text-[11px] font-semibold text-[#047857]">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    <span>Fee Locked</span>
                  </span>
                )}

                {token.antiSniperEnabled && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#B45309]/20 bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-semibold text-[#B45309]">
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    <span>Anti-Sniper</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:min-w-[440px]">
            <div className="rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] px-3.5 py-2.5">
              <dt className="text-[11px] font-semibold text-[#6B655D]">Price</dt>
              <dd className="mt-0.5 font-mono text-sm font-extrabold tabular-nums text-[#141210]">
                {formatUsd(token.priceUsd)}
              </dd>
            </div>

            <div className="rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] px-3.5 py-2.5">
              <dt className="text-[11px] font-semibold text-[#6B655D]">Market Cap</dt>
              <dd className="mt-0.5 font-mono text-sm font-extrabold tabular-nums text-[#141210]">
                {formatCompactUsd(token.marketCapUsd)}
              </dd>
            </div>

            <div className="rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] px-3.5 py-2.5">
              <dt className="text-[11px] font-semibold text-[#6B655D]">24h Volume</dt>
              <dd className="mt-0.5 font-mono text-sm font-extrabold tabular-nums text-[#141210]">
                {formatCompactUsd(token.volume24hUsd)}
              </dd>
            </div>

            <div className="rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] px-3.5 py-2.5">
              <dt className="text-[11px] font-semibold text-[#6B655D]">Dividends Paid</dt>
              <dd className="mt-0.5 font-mono text-sm font-extrabold tabular-nums text-[#047857]">
                {formatUsd(token.totalDividendsUsd)}
              </dd>
            </div>
          </dl>
        </div>
      </header>

      {/* Main 2-column Trading Terminal */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="min-w-0 space-y-6 lg:col-span-8">
          <CandleChart
            candles={candles}
            symbol={token.symbol}
            isLoading={candlesQuery.isPending}
          />
          <TradeAndDividendFeed
            token={token}
            recentSwaps={recentSwaps}
            recentConversions={recentConversions}
          />
        </div>

        <aside className="min-w-0 lg:col-span-4">
          <div className="space-y-5 lg:sticky lg:top-20">
            <ZapTradePanel token={token} />
            <ClaimableDividendBox token={token} />
            <XBeneficiaryCard token={token} />
            <ReferralShareBox tokenAddress={token.address} quoteAsset={token.quoteAsset} />
          </div>
        </aside>
      </div>
    </div>
  );
}
