'use client';

import { Lock } from 'lucide-react';
import Link from 'next/link';
import { zeroAddress } from 'viem';
import { AssetBadge } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { formatBps, formatCompactUsd, formatUsd } from '@/lib/format';
import type { TokenSummary } from '@/lib/schemas';

export interface TokenCardProps {
  readonly token: TokenSummary;
  readonly className?: string;
}

/** Elevated porcelain token discovery card with safe link overlay and non-nested address copy action. */
export function TokenCard({ token, className = '' }: TokenCardProps) {
  const isXClaimable = token.vaultMode === 1 || token.vaultMode === 2;
  const isModeDBuyback = token.vaultMode === 3;
  const isTeamVault = token.vaultMode === 4;
  const hasRewardAsset = token.dividendRewardAsset.toLowerCase() !== zeroAddress;

  return (
    <article
      className={`card-porcelain-interactive relative flex min-w-0 flex-col justify-between gap-4 rounded-2xl p-5 ${className}`.trim()}
    >
      <div className="space-y-3.5">
        <div className="flex items-start justify-between gap-3">
          <Link
            href={`/token/${token.address}`}
            className="group flex min-w-0 flex-1 items-center gap-3 rounded-xl focus:outline-none"
          >
            <span className="absolute inset-0 rounded-2xl" aria-hidden="true" />
            <TokenAvatar
              symbol={token.symbol}
              name={token.name}
              imageUrl={token.imageUrl}
              size={44}
            />
            <div className="min-w-0">
              <h3 className="truncate font-display text-base font-extrabold text-[#141210] transition-colors group-hover:text-[#B45309]">
                {token.name}
              </h3>
              <p className="font-mono text-xs font-semibold text-[#6B655D]">${token.symbol}</p>
            </div>
          </Link>

          <div className="relative z-10 shrink-0">
            <CopyAddress address={token.address} />
          </div>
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
        </div>

        <dl className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#EAE2D6] bg-[#FAF7F2] p-3">
          <div className="min-w-0">
            <dt className="text-[11px] font-medium text-[#6B655D]">Price</dt>
            <dd className="mt-0.5 truncate font-mono text-sm font-bold tabular-nums text-[#141210]">
              {formatUsd(token.priceUsd)}
            </dd>
          </div>

          <div className="min-w-0">
            <dt className="text-[11px] font-medium text-[#6B655D]">Market Cap</dt>
            <dd className="mt-0.5 truncate font-mono text-sm font-bold tabular-nums text-[#141210]">
              {formatCompactUsd(token.marketCapUsd)}
            </dd>
          </div>

          <div className="min-w-0">
            <dt className="text-[11px] font-medium text-[#6B655D]">24h Volume</dt>
            <dd className="mt-0.5 truncate font-mono text-xs font-semibold tabular-nums text-[#141210]">
              {formatCompactUsd(token.volume24hUsd)}
            </dd>
          </div>

          <div className="min-w-0">
            <dt className="text-[11px] font-medium text-[#6B655D]">Dividends Paid</dt>
            <dd className="mt-0.5 truncate font-mono text-xs font-semibold tabular-nums text-[#047857]">
              {formatUsd(token.totalDividendsUsd)}
            </dd>
          </div>
        </dl>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EAE2D6] pt-3 text-xs text-[#6B655D]">
        <span className="font-mono font-medium tabular-nums">
          0% tax · {formatBps(token.totalFeeBps)} swap fee
        </span>

        {token.feeLocked ? (
          <span
            className="inline-flex items-center gap-1 rounded-full border border-[#047857]/20 bg-[#ECFDF5] px-2 py-0.5 text-[11px] font-semibold text-[#047857]"
            title="Creator fee tier permanently locked"
          >
            <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Fee Locked</span>
          </span>
        ) : (
          <span className="text-[11px] font-medium text-[#6B655D]">
            {token.antiSniperEnabled ? 'Anti-Sniper' : 'Standard Launch'}
          </span>
        )}
      </div>
    </article>
  );
}
