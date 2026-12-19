'use client';

import { computePriceChange24hPct, formatPriceChange24h } from '@pour/shared';
import Link from 'next/link';
import { memo, useMemo, useState } from 'react';
import { resolveAssetMeta } from '@/components/ui/AssetBadge';
import { getWebConfig } from '@/lib/config';
import { useTokenLivePatch } from '@/lib/liveFeed';
import { type LiveHypeUsdStatus, isQuoteUsdKnown } from '@/lib/pool';
import type { TokenSummary } from '@/lib/schemas';

const AVATAR_COLORS = [
  '#F0A81C',
  '#EE8A1B',
  '#76B82A',
  '#E56A0D',
  '#5FD6B5',
  '#3B78E0',
  '#E9B10C',
  '#8A93D8',
  '#C98212',
] as const;

const ASSET_DOT_COLORS: Record<string, string> = {
  Gold: '#E9B10C',
  Silver: '#94A3B8',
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

function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

function formatMoneyCompact(raw: string): string {
  const num = Number.parseFloat(raw);
  if (!Number.isFinite(num) || num <= 0) return '$0';
  if (num >= 1_000_000) return `$${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `$${(num / 1_000).toFixed(num >= 100_000 ? 0 : 1)}K`;
  return `$${num.toFixed(0)}`;
}

function formatAge(launchedAtSeconds: number, nowSeconds: number): {
  readonly text: string;
  readonly isNew: boolean;
} {
  if (nowSeconds <= 0) return { text: '—', isNew: false };
  const diffSec = Math.max(0, nowSeconds - launchedAtSeconds);
  const mins = Math.floor(diffSec / 60);
  if (mins < 1) return { text: 'just now', isNew: true };
  if (mins < 60) return { text: `${mins}m ago`, isNew: mins < 3 };
  if (mins < 1440) return { text: `${Math.floor(mins / 60)}h ago`, isNew: false };
  return { text: `${Math.floor(mins / 1440)}d ago`, isNew: false };
}

function resolveSafeImageUrl(imageUrl: string | null): string | null {
  if (!imageUrl) return null;
  const trimmed = imageUrl.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:') || lower.startsWith('javascript:')) return null;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) return trimmed;
  if (trimmed.startsWith('/')) {
    const apiUrl = getWebConfig().apiUrl;
    return apiUrl ? `${apiUrl.replace(/\/+$/, '')}${trimmed}` : trimmed;
  }
  return null;
}

function resolveInsideBadge(token: TokenSummary): { readonly label: string; readonly color: string } {
  if (token.vaultMode === 1) {
    return { label: 'X account', color: '#574E42' };
  }
  if (token.vaultMode === 3) {
    return { label: 'Buyback and burn', color: '#12100E' };
  }
  if (token.vaultMode === 4) {
    return { label: 'Team split', color: '#7C6CF0' };
  }
  if (token.vaultMode === 5) {
    return { label: 'POUR split', color: '#EA7317' };
  }
  const meta = resolveAssetMeta(token.dividendRewardAsset);
  return {
    label: meta.label,
    color: ASSET_DOT_COLORS[meta.label] ?? '#E9B10C',
  };
}

function buildSparklinePoints(values: readonly number[]): string {
  const count = Math.max(values.length - 1, 1);
  return values
    .map((v, i) => `${((i * 100) / count).toFixed(1)},${(4 + (1 - v) * 26).toFixed(1)}`)
    .join(' ');
}

export function MarketListHeader() {
  return (
    <div className="pour-mrow pour-lh" aria-hidden="true">
      <span>Token</span>
      <span>Pays holders in</span>
      <span>Market cap</span>
      <span>24h volume</span>
      <span>Launched</span>
      <span>24h</span>
    </div>
  );
}

export interface MarketTokenRowProps {
  readonly token: TokenSummary;
  readonly nowSeconds: number;
  readonly livePrice?: LiveHypeUsdStatus;
  readonly change24hPct?: number;
  readonly sparkline?: readonly number[];
  readonly flash?: 'up' | 'down' | 'enter' | null;
}

/** Shared live-patchable market row used in home "Pouring now" and the /markets directory. */
export const MarketTokenRow = memo(function MarketTokenRow({
  token,
  nowSeconds,
  livePrice,
  change24hPct,
  sparkline,
  flash = null,
}: MarketTokenRowProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const livePatch = useTokenLivePatch(token.address);

  const safeImg = resolveSafeImageUrl(token.imageUrl);
  const avatarBg = AVATAR_COLORS[hashSeed(token.symbol) % AVATAR_COLORS.length] ?? '#F0A81C';
  const pairMeta = resolveAssetMeta(token.quoteAsset);
  const rewardBadge = resolveInsideBadge(token);
  const age = formatAge(token.launchedAt, nowSeconds);

  const change =
    change24hPct ?? computePriceChange24hPct(token.priceUsd, token.price24hRefUsd);
  const points =
    sparkline && sparkline.length >= 2
      ? sparkline
      : livePatch.sparkline && livePatch.sparkline.length >= 2
        ? livePatch.sparkline
        : null;
  const isUp = change !== null && change >= 0;
  const polyPoints = useMemo(() => (points ? buildSparklinePoints(points) : null), [points]);

  const activeFlash = flash ?? livePatch.flash;
  const flashClass =
    activeFlash === 'up' ? 'fu' : activeFlash === 'down' ? 'fd' : activeFlash === 'enter' ? 'enter' : '';

  return (
    <Link
      href={`/token/${token.address}`}
      data-token-address={token.address.toLowerCase()}
      className={`pour-mrow ${flashClass}`.trim()}
    >
      <span className="pour-tok">
        <span className="pour-av" style={{ background: avatarBg }}>
          {safeImg && !imgFailed ? (
            /* eslint-disable-next-line @next/next/no-img-element -- dynamic token artwork with fallback */
            <img
              src={safeImg}
              alt=""
              aria-hidden="true"
              width={42}
              height={42}
              className="h-full w-full rounded-[14px] object-cover"
              onError={() => setImgFailed(true)}
            />
          ) : (
            (token.symbol.trim().charAt(0).toUpperCase() || '?')
          )}
        </span>
        <span className="min-w-0">
          <b className="truncate">
            {token.name}
            {age.isNew && <span className="pour-newb">New</span>}
          </b>
          <small className="pour-mono block truncate">
            ${token.symbol} · {pairMeta.label} pair
          </small>
        </span>
      </span>

      <span className="pour-hide">
        <span className="pour-badge">
          <i style={{ background: rewardBadge.color }} aria-hidden="true" />
          <span>{rewardBadge.label}</span>
        </span>
      </span>

      <span className="pour-num pour-hide">
        {livePrice && !isQuoteUsdKnown(token.quoteAsset, livePrice)
          ? '—'
          : formatMoneyCompact(token.marketCapUsd)}
      </span>
      <span className="pour-num pour-hide">
        {livePrice && !isQuoteUsdKnown(token.quoteAsset, livePrice)
          ? '—'
          : formatMoneyCompact(token.volume24hUsd)}
      </span>
      <span className="pour-age pour-hide">{age.text}</span>

      <span>
        {change !== null ? (
          <span className={`pour-chg pour-num ${isUp ? 'up' : 'down'}`}>
            {formatPriceChange24h(change)}
          </span>
        ) : (
          <span className="pour-chg pour-num text-[var(--ink2)]">—</span>
        )}
        {polyPoints && (
          <svg viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true">
            <polyline
              points={polyPoints}
              fill="none"
              stroke={isUp ? 'var(--up)' : 'var(--down)'}
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        )}
      </span>
    </Link>
  );
});
