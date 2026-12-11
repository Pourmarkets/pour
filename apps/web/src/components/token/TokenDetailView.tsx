'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Lock, ShieldAlert, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { getAddress, isAddress, zeroAddress } from 'viem';
import { GoldenGooseMark } from '@/components/brand/GoldenGooseMark';
import { EditorialReveal } from '@/components/motion/MotionPrimitives';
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
      <div className={`card-porcelain mx-auto max-w-xl rounded-2xl p-8 text-center ${className}`.trim()}>
        <span className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-red-500/25 bg-red-500/10 text-[var(--pour-negative)]">
          <ShieldAlert className="h-6 w-6" aria-hidden="true" />
        </span>
        <h1 className="mt-4 font-serif-editorial text-3xl text-ink sm:text-4xl">
          Invalid Token Address
        </h1>
        <p className="mt-2 text-sm text-ink-secondary">
          The requested path does not contain a valid Elysium token address.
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
        <div className="card-porcelain h-36 animate-pulse rounded-2xl p-6" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="card-porcelain h-96 animate-pulse rounded-2xl lg:col-span-8" />
          <div className="card-porcelain h-96 animate-pulse rounded-2xl lg:col-span-4" />
        </div>
      </div>
    );
  }

  if (detailQuery.isError) {
    return (
      <div className={`card-porcelain mx-auto max-w-xl rounded-2xl p-8 text-center ${className}`.trim()}>
        <h1 className="font-serif-editorial text-3xl text-ink">
          Unable to Load Token Terminal
        </h1>
        <p className="mt-2 text-sm text-ink-secondary">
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
      <div className={`card-porcelain mx-auto max-w-xl rounded-2xl p-8 text-center ${className}`.trim()}>
        <GoldenGooseMark size={64} title="Token not found" className="mx-auto" />
        <h1 className="mt-4 font-serif-editorial text-3xl text-ink sm:text-4xl">
          Token Not Found
        </h1>
        <p className="mt-2 text-sm text-ink-secondary">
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
  const isPourSplit = token.vaultMode === 5;
  const hasRewardAsset = token.dividendRewardAsset.toLowerCase() !== zeroAddress;

  return (
    <div className={`min-w-0 space-y-6 ${className}`.trim()}>
      <div className="flex items-center justify-between gap-2">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-secondary hover:text-ink"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to Explore</span>
        </Link>

        <span className="font-mono text-[11px] font-semibold text-ink-secondary">
          0% token tax · {formatBps(token.totalFeeBps)} swap fee
        </span>
      </div>

      {/* Token Header + 4 Key Metrics */}
      <EditorialReveal>
        <header className="card-porcelain rounded-2xl p-5 sm:p-6">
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
                  <h1 className="truncate font-serif-editorial text-3xl font-normal tracking-tight text-ink sm:text-4xl">
                    {token.name}
                  </h1>
                  <span className="rounded-lg border border-hairline bg-[var(--pour-surface-secondary)]/65 px-2 py-0.5 font-mono text-xs font-extrabold text-ink-secondary">
                    ${token.symbol}
                  </span>
                  <CopyAddress address={token.address} />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {isModeDBuyback ? (
                    <AssetBadge tag="buyback" size="sm" label="Buyback & Burn" />
                  ) : isTeamVault ? (
                    <AssetBadge tag="team" size="sm" label="Team Split" />
                  ) : isPourSplit ? (
                    <>
                      <AssetBadge tag="buyback" size="sm" label="POUR Split 50/20/15/15" />
                      <AssetBadge address={zeroAddress} size="sm" />
                    </>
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
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--pour-positive)]">
                      <Lock className="h-3 w-3" aria-hidden="true" />
                      <span>Fee Locked</span>
                    </span>
                  )}

                  {token.antiSniperEnabled && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--pour-accent-text)]">
                      <Sparkles className="h-3 w-3" aria-hidden="true" />
                      <span>Anti-Sniper</span>
                    </span>
                  )}
                </div>
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:min-w-[440px]">
              <div className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 px-3.5 py-2.5">
                <dt className="text-[11px] font-semibold text-ink-secondary">Price</dt>
                <dd className="mt-0.5 font-mono text-sm font-extrabold tabular-nums text-ink">
                  {formatUsd(token.priceUsd)}
                </dd>
              </div>

              <div className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 px-3.5 py-2.5">
                <dt className="text-[11px] font-semibold text-ink-secondary">Market Cap</dt>
                <dd className="mt-0.5 font-mono text-sm font-extrabold tabular-nums text-ink">
                  {formatCompactUsd(token.marketCapUsd)}
                </dd>
              </div>

              <div className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 px-3.5 py-2.5">
                <dt className="text-[11px] font-semibold text-ink-secondary">24h Volume</dt>
                <dd className="mt-0.5 font-mono text-sm font-extrabold tabular-nums text-ink">
                  {formatCompactUsd(token.volume24hUsd)}
                </dd>
              </div>

              <div className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 px-3.5 py-2.5">
                <dt className="text-[11px] font-semibold text-ink-secondary">Dividends Paid</dt>
                <dd className="mt-0.5 font-mono text-sm font-extrabold tabular-nums text-[var(--pour-positive)]">
                  {formatUsd(token.totalDividendsUsd)}
                </dd>
              </div>
            </dl>
          </div>
        </header>
      </EditorialReveal>

      {/* Main 2-column Trading Terminal: ZapTradePanel sticks beside chart; lower cards scroll freely */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-8">
          <CandleChart
            candles={candles}
            symbol={token.symbol}
            isLoading={candlesQuery.isPending}
          />
        </div>

        <ZapTradePanel token={token} className="lg:sticky lg:top-20 lg:col-span-4" />

        <div className="min-w-0 lg:col-span-8">
          <TradeAndDividendFeed
            token={token}
            recentSwaps={recentSwaps}
            recentConversions={recentConversions}
          />
        </div>

        <aside className="min-w-0 space-y-5 lg:col-span-4">
          <ClaimableDividendBox token={token} />
          <XBeneficiaryCard token={token} />
          <ReferralShareBox tokenAddress={token.address} quoteAsset={token.quoteAsset} />
        </aside>
      </div>
    </div>
  );
}
