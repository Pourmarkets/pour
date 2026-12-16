'use client';

import { useQuery } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { getAddress, isAddress, zeroAddress } from 'viem';
import { PourMark } from '@/components/brand/PourMark';
import { CandleChart } from '@/components/token/CandleChart';
import { ClaimableDividendBox } from '@/components/token/ClaimableDividendBox';
import { ReferralShareBox } from '@/components/token/ReferralShareBox';
import { TradeAndDividendFeed } from '@/components/token/TradeAndDividendFeed';
import { XBeneficiaryCard } from '@/components/token/XBeneficiaryCard';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { AssetBadge, resolveAssetMeta } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { fetchStats, fetchTokenCandles, fetchTokenDetail } from '@/lib/api';
import { formatBps, formatUsd } from '@/lib/format';
import { formatPriceAge, formatUsdForAsset, resolveLiveHypeUsdPrice } from '@/lib/pool';
import type { TokenSummary } from '@/lib/schemas';

const BADGE_DOT_COLORS: Record<string, string> = {
  Gold: '#E9B10C',
  Bitcoin: '#EE8A1B',
  Ether: '#8A93D8',
  NVIDIA: '#76B82A',
  SpaceX: '#574E42',
  'S&P 500': '#3B78E0',
  Tesla: '#C81E1E',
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

/** Restyled Token page matching the reference #tokenView layout with gold line chart, trade box, and What's inside vault. */
export function TokenDetailView({ address, className = '' }: TokenDetailViewProps) {
  const mounted = useMounted();
  const [nowSeconds, setNowSeconds] = useState<number>(0);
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

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    enabled: normalizedAddress !== null,
    retry: false,
    refetchInterval: 15_000,
  });

  if (normalizedAddress === null) {
    return (
      <div className={`pour-box mx-auto max-w-xl text-center ${className}`.trim()}>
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
    );
  }

  if (detailQuery.isPending) {
    return (
      <div aria-label="Loading token terminal" className={`space-y-6 ${className}`.trim()}>
        <div className="pour-box h-28 animate-pulse" />
        <div className="pour-tgrid">
          <div className="pour-box h-96 animate-pulse" />
          <div className="pour-box h-96 animate-pulse" />
        </div>
      </div>
    );
  }

  if (detailQuery.isError) {
    return (
      <div className={`pour-box mx-auto max-w-xl text-center ${className}`.trim()}>
        <h1 className="font-display text-3xl text-[var(--ink)]">Unable to Load Token Terminal</h1>
        <p className="mt-2 text-sm text-[var(--ink2)]">
          {detailQuery.error instanceof Error ? detailQuery.error.message : 'Please retry shortly.'}
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => {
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
    );
  }

  const detail = detailQuery.data?.data ?? null;
  if (!detail) {
    return (
      <div className={`pour-box mx-auto max-w-xl text-center ${className}`.trim()}>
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
    );
  }

  const { token, recentSwaps, recentConversions } = detail;
  const candles = candlesQuery.data?.data?.candles ?? [];
  const badgeSummary = buildTokenBadgeSummary(token);
  const stats = statsQuery.data?.data ?? null;
  const effectiveNow = nowSeconds > 0 ? nowSeconds : Math.floor(Date.now() / 1000);
  const livePrice = resolveLiveHypeUsdPrice(stats, effectiveNow);
  const priceAge = formatPriceAge(livePrice.ageSeconds);

  const firstOpen = candles.length > 0 ? Number.parseFloat(candles[0]!.open) : null;
  const lastClose =
    candles.length > 0
      ? Number.parseFloat(candles[candles.length - 1]!.close)
      : Number.parseFloat(token.priceUsd);
  const change24hPct =
    firstOpen !== null && Number.isFinite(firstOpen) && firstOpen > 0 && Number.isFinite(lastClose)
      ? ((lastClose - firstOpen) / firstOpen) * 100
      : 0;
  const isUp = change24hPct >= 0;

  return (
    <div className={`min-w-0 pb-16 lg:pb-0 ${className}`.trim()}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/markets" className="pour-back">
          ← All markets
        </Link>

        <div className="flex flex-wrap items-center gap-3">
          {stats && (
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
            · 24h {formatUsdForAsset(token.volume24hUsd, token.quoteAsset, livePrice, { compact: true })}
          </span>
        </div>
      </div>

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
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
            <span className={`pour-chg pour-num ${isUp ? 'up' : 'down'}`}>
              {isUp ? '+' : ''}
              {change24hPct.toFixed(1)}% today
            </span>
          </div>

          <CandleChart
            candles={candles}
            symbol={token.symbol}
            isLoading={candlesQuery.isPending}
            className="mt-4"
          />

          <TradeAndDividendFeed
            token={token}
            recentSwaps={recentSwaps}
            recentConversions={recentConversions}
            livePrice={livePrice}
          />
        </div>

        <div className="grid min-w-0 content-start gap-6">
          <ZapTradePanel token={token} livePrice={livePrice} />
          <ClaimableDividendBox
            token={token}
            recentConversions={recentConversions}
            livePrice={livePrice}
          />
          <XBeneficiaryCard token={token} />
          <ReferralShareBox tokenAddress={token.address} quoteAsset={token.quoteAsset} />
        </div>
      </div>
    </div>
  );
}
