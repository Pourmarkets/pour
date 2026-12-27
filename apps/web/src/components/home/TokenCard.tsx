'use client';

import { Lock } from 'lucide-react';
import Link from 'next/link';
import { zeroAddress } from 'viem';
import { ActivityMeter } from '@/components/ui/ActivityMeter';
import { AssetBadge, getCtoBadgeTag } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { formatBps, formatCompactUsd, formatUsd } from '@/lib/format';
import type { TokenSummary } from '@/lib/schemas';

export interface TokenCardProps {
  readonly token: TokenSummary;
  readonly className?: string;
}

/** Editorial market card with honest 24h Activity meter, hard-asset badge, and clean tabular figures. */
export function TokenCard({ token, className = '' }: TokenCardProps) {
  const isXClaimable = token.vaultMode === 1 || token.vaultMode === 2;
  const isBuyback = token.vaultMode === 3;
  const isTeamVault = token.vaultMode === 4;
  const isPourSplit = token.vaultMode === 5;
  const hasRewardAsset = token.dividendRewardAsset.toLowerCase() !== zeroAddress;

  return (
    <article
      className={`card-porcelain-interactive relative flex min-w-0 flex-col justify-between gap-3.5 rounded-2xl p-4 focus-within:ring-2 focus-within:ring-[var(--pour-accent)]/50 ${className}`.trim()}
    >
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-2.5">
          <Link
            href={`/token/${token.address}`}
            className="group flex min-w-0 flex-1 items-center gap-2.5 rounded-lg focus-visible:outline-none"
          >
            <span className="absolute inset-0 rounded-2xl" aria-hidden="true" />
            <TokenAvatar
              symbol={token.symbol}
              name={token.name}
              imageUrl={token.imageUrl}
              size={40}
            />
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-ink transition-colors group-hover:text-[var(--pour-accent-text)]">
                {token.name}
              </h3>
              <p className="font-mono text-xs text-ink-secondary">${token.symbol}</p>
            </div>
          </Link>

          <div className="relative z-10 shrink-0">
            <CopyAddress address={token.address} />
          </div>
        </div>

        <div className="flex items-end justify-between gap-2">
          <div>
            <p className="text-[11px] text-ink-muted">Market Cap</p>
            <p className="font-mono text-base font-bold tabular-nums text-ink">
              {formatCompactUsd(token.marketCapUsd)}
            </p>
          </div>
          <ActivityMeter
            volume24hUsd={token.volume24hUsd}
            marketCapUsd={token.marketCapUsd}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isBuyback ? (
            <AssetBadge tag="buyback" size="sm" label="Buyback & Burn" />
          ) : isTeamVault ? (
            <AssetBadge tag="team" size="sm" label="Team Split" />
          ) : isPourSplit ? (
            <>
              <AssetBadge tag="buyback" size="sm" label="POUR Split" />
              <AssetBadge
                address={hasRewardAsset ? token.dividendRewardAsset : token.quoteAsset}
                size="sm"
              />
            </>
          ) : (
            hasRewardAsset && <AssetBadge address={token.dividendRewardAsset} size="sm" />
          )}

          {isXClaimable && (
            <AssetBadge
              tag="x-claimable"
              size="sm"
              label={token.xHandle ? `@${token.xHandle}` : 'X Vault'}
            />
          )}

          {token.isCto && (
            <AssetBadge tag={getCtoBadgeTag(token.ctoOriginAddress)} size="sm" />
          )}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-hairline pt-2.5 text-[11px] text-ink-secondary">
        <span className="font-mono tabular-nums">
          Vol {formatCompactUsd(token.volume24hUsd)} · {formatBps(token.totalFeeBps)}
        </span>

        {token.feeLocked ? (
          <span className="inline-flex items-center gap-1 font-medium text-[var(--pour-positive)]">
            <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Locked</span>
          </span>
        ) : (
          <span className="font-mono tabular-nums text-[var(--pour-positive)]">
            {formatUsd(token.totalDividendsUsd)} paid
          </span>
        )}
      </div>
    </article>
  );
}
