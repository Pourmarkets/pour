'use client';

import { Activity, Coins, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { AssetBadge, resolveAssetMeta } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { formatCandleTimeUtc } from '@/lib/candles';
import { formatBps, formatTokenAmount, formatUsd } from '@/lib/format';
import { EXPLORER_BASE } from '@/lib/launch';
import { getAssetDecimals } from '@/lib/pool';
import type { TokenDividendItem, TokenSummary, TokenSwapItem } from '@/lib/schemas';

export interface TradeAndDividendFeedProps {
  readonly token: TokenSummary;
  readonly recentSwaps: readonly TokenSwapItem[];
  readonly recentConversions: readonly TokenDividendItem[];
  readonly className?: string;
}

/** Tabbed porcelain activity feed displaying live pool swaps and hard-asset dividend distributions. */
export function TradeAndDividendFeed({
  token,
  recentSwaps,
  recentConversions,
  className = '',
}: TradeAndDividendFeedProps) {
  const [tab, setTab] = useState<'swaps' | 'dividends'>('swaps');
  const quoteMeta = resolveAssetMeta(token.quoteAsset);
  const quoteDecimals = getAssetDecimals(token.quoteAsset);

  return (
    <section
      aria-label="Recent swaps and hard-asset distributions"
      className={`card-porcelain min-w-0 rounded-2xl p-4 sm:p-6 ${className}`.trim()}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-4">
        <div
          role="tablist"
          aria-label="Feed tabs"
          className="inline-flex rounded-xl border border-hairline bg-[var(--pour-surface-secondary)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'swaps'}
            onClick={() => setTab('swaps')}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
              tab === 'swaps'
                ? 'bg-[var(--pour-surface)] text-ink shadow-2xs'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            <Activity className="h-3.5 w-3.5 text-[var(--pour-accent)]" aria-hidden="true" />
            <span>Recent Swaps ({recentSwaps.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={tab === 'dividends'}
            onClick={() => setTab('dividends')}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
              tab === 'dividends'
                ? 'bg-[var(--pour-surface)] text-ink shadow-2xs'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            <Coins className="h-3.5 w-3.5 text-[var(--pour-positive)]" aria-hidden="true" />
            <span>Hard-Asset Distributions ({recentConversions.length})</span>
          </button>
        </div>

        <span className="font-mono text-[11px] font-semibold text-ink-secondary">
          Live · Elysium (UTC)
        </span>
      </div>

      {tab === 'swaps' ? (
        recentSwaps.length === 0 ? (
          <div className="py-10 text-center text-sm text-ink-secondary">
            No swaps indexed for ${token.symbol} yet. Execute the first 1-click HYPE zap!
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-hairline text-[11px] font-bold tracking-wider text-ink-secondary uppercase">
                  <th className="py-2.5 pr-3">Side</th>
                  <th className="px-3 py-2.5 text-right">USD Value</th>
                  <th className="px-3 py-2.5 text-right">${token.symbol}</th>
                  <th className="px-3 py-2.5 text-right">{quoteMeta.symbol}</th>
                  <th className="px-3 py-2.5">Trader</th>
                  <th className="px-3 py-2.5 text-right">Fee</th>
                  <th className="py-2.5 pl-3 text-right">Tx</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--pour-border)]">
                {recentSwaps.map((swap) => (
                  <tr key={swap.id} className="hover:bg-[var(--pour-surface-secondary)]/65">
                    <td className="py-3 pr-3 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                          swap.isBuy
                            ? 'bg-emerald-500/15 text-[var(--pour-positive)]'
                            : 'bg-red-500/15 text-[var(--pour-negative)]'
                        }`}
                      >
                        {swap.isBuy ? 'Buy' : 'Sell'}
                      </span>
                    </td>

                    <td className="px-3 py-3 text-right font-mono font-bold tabular-nums whitespace-nowrap text-ink">
                      {formatUsd(swap.volumeUsd)}
                    </td>

                    <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap text-ink">
                      {formatTokenAmount(swap.amountToken, 18, 0)}
                    </td>

                    <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap text-ink-secondary">
                      {formatTokenAmount(swap.amountQuote, quoteDecimals, 4)}
                    </td>

                    <td className="px-3 py-3 whitespace-nowrap">
                      <CopyAddress address={swap.trader} className="px-2 py-0.5 text-[11px]" />
                    </td>

                    <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap text-ink-secondary">
                      {formatBps(swap.effectiveFeeBps)}
                    </td>

                    <td className="py-3 pl-3 text-right whitespace-nowrap">
                      <a
                        href={`${EXPLORER_BASE}/tx/${swap.txHash}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-ink-secondary underline hover:text-ink"
                      >
                        <span>{formatCandleTimeUtc(swap.blockTimestamp)}</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : recentConversions.length === 0 ? (
        <div className="py-10 text-center text-sm text-ink-secondary">
          No hard-asset dividend distributions recorded for ${token.symbol} yet.
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[580px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-hairline text-[11px] font-bold tracking-wider text-ink-secondary uppercase">
                <th className="py-2.5 pr-3">Hard Asset</th>
                <th className="px-3 py-2.5 text-right">Reward Distributed</th>
                <th className="px-3 py-2.5 text-right">Fees Swapped</th>
                <th className="px-3 py-2.5 text-right">USD Value</th>
                <th className="px-3 py-2.5">Route</th>
                <th className="py-2.5 pl-3 text-right">Tx</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--pour-border)]">
              {recentConversions.map((conv) => {
                const rewardMeta = resolveAssetMeta(conv.rewardAsset);
                const convQuoteMeta = resolveAssetMeta(conv.quoteAsset);
                return (
                  <tr key={conv.id} className="hover:bg-[var(--pour-surface-secondary)]/65">
                    <td className="py-3 pr-3 whitespace-nowrap">
                      <AssetBadge address={conv.rewardAsset} size="sm" />
                    </td>

                    <td className="px-3 py-3 text-right font-mono font-bold tabular-nums whitespace-nowrap text-[var(--pour-positive)]">
                      {formatTokenAmount(conv.rewardReceived, getAssetDecimals(conv.rewardAsset), 4)}{' '}
                      {rewardMeta.symbol}
                    </td>

                    <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap text-ink-secondary">
                      {formatTokenAmount(conv.quoteSpent, getAssetDecimals(conv.quoteAsset), 4)}{' '}
                      {convQuoteMeta.symbol}
                    </td>

                    <td className="px-3 py-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap text-ink">
                      {formatUsd(conv.amountUsd)}
                    </td>

                    <td className="px-3 py-3 whitespace-nowrap">
                      <span className="rounded-full border border-hairline bg-[var(--pour-surface-secondary)]/65 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-ink">
                        {conv.isEmergency ? 'TWAP' : conv.viaFiller ? 'Filler' : 'Pool Swap'}
                      </span>
                    </td>

                    <td className="py-3 pl-3 text-right whitespace-nowrap">
                      <a
                        href={`${EXPLORER_BASE}/tx/${conv.txHash}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-ink-secondary underline hover:text-ink"
                      >
                        <span>{formatCandleTimeUtc(conv.blockTimestamp)}</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
