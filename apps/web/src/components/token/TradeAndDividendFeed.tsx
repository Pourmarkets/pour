'use client';

import { getExplorerTxUrl } from '@pour/shared';
import { Activity, Coins, ExternalLink } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { LiveStatusPill } from '@/components/markets/MarketsDirectory';
import { SegmentedPill } from '@/components/motion/MotionPrimitives';
import { AssetBadge, resolveAssetMeta } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { formatCandleTimeUtc } from '@/lib/candles';
import { getWebConfig } from '@/lib/config';
import { formatBps, formatTokenAmount, formatUsd } from '@/lib/format';
import { type LiveHypeUsdStatus, formatUsdForAsset, getAssetDecimals } from '@/lib/pool';
import type { TokenDividendItem, TokenSummary, TokenSwapItem } from '@/lib/schemas';
import type { WsConnectionStatus } from '@/lib/ws';

export interface TradeAndDividendFeedProps {
  readonly token: TokenSummary;
  readonly recentSwaps: readonly TokenSwapItem[];
  readonly recentConversions: readonly TokenDividendItem[];
  readonly livePrice?: LiveHypeUsdStatus;
  readonly liveStatus?: WsConnectionStatus | 'disabled';
  readonly lastDataAtMs?: number | null;
  readonly onRetry?: () => void;
  readonly className?: string;
}

/** Live trades and hard-asset distributions feed with 1s up/down flash on newly arrived swaps. */
export function TradeAndDividendFeed({
  token,
  recentSwaps,
  recentConversions,
  livePrice,
  liveStatus,
  lastDataAtMs,
  onRetry,
  className = '',
}: TradeAndDividendFeedProps) {
  const [tab, setTab] = useState<'swaps' | 'dividends'>('swaps');
  const webConfig = getWebConfig();
  const seenIdsRef = useRef<Set<string> | null>(null);
  const [flashingIds, setFlashingIds] = useState<ReadonlyMap<string, 'up' | 'down'>>(new Map());

  const quoteMeta = resolveAssetMeta(token.quoteAsset);
  const quoteDecimals = getAssetDecimals(token.quoteAsset);

  useEffect(() => {
    if (seenIdsRef.current === null) {
      seenIdsRef.current = new Set(recentSwaps.map((s) => s.id));
      return;
    }

    const newlyArrived: Array<{ id: string; dir: 'up' | 'down' }> = [];
    for (const swap of recentSwaps) {
      if (!seenIdsRef.current.has(swap.id)) {
        seenIdsRef.current.add(swap.id);
        newlyArrived.push({ id: swap.id, dir: swap.isBuy ? 'up' : 'down' });
      }
    }

    if (newlyArrived.length === 0) return;

    setFlashingIds((prev) => {
      const next = new Map(prev);
      for (const item of newlyArrived) {
        next.set(item.id, item.dir);
      }
      return next;
    });

    const timer = window.setTimeout(() => {
      setFlashingIds((prev) => {
        const next = new Map(prev);
        for (const item of newlyArrived) {
          next.delete(item.id);
        }
        return next;
      });
    }, 1000);

    return () => {
      window.clearTimeout(timer);
    };
  }, [recentSwaps]);

  return (
    <section
      aria-label="Recent swaps and hard-asset distributions"
      className={`mt-6 min-w-0 ${className}`.trim()}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
        <SegmentedPill<'swaps' | 'dividends'>
          layoutId="pour-feed-tab-pill"
          role="tablist"
          ariaLabel="Feed tabs"
          value={tab}
          onChange={setTab}
          className="max-w-full bg-[var(--paper)]"
          buttonClassName="rounded-lg px-2.5 py-1.5 text-xs font-bold sm:px-3"
          options={[
            {
              value: 'swaps',
              label: (
                <>
                  <Activity className="h-3.5 w-3.5 text-[var(--m2)]" aria-hidden="true" />
                  <span>
                    <span className="sr-only sm:not-sr-only">Recent </span>Swaps (
                    {recentSwaps.length})
                  </span>
                </>
              ),
            },
            {
              value: 'dividends',
              label: (
                <>
                  <Coins className="h-3.5 w-3.5 text-[var(--up)]" aria-hidden="true" />
                  <span>
                    <span className="sr-only sm:not-sr-only">Hard-Asset </span>Distributions (
                    {recentConversions.length})
                  </span>
                </>
              ),
            },
          ]}
        />

        {liveStatus !== undefined ? (
          <LiveStatusPill status={liveStatus} lastDataAtMs={lastDataAtMs} onRetry={onRetry} />
        ) : (
          <span className="pour-mono text-xs text-[var(--ink2)]">UTC</span>
        )}
      </div>

      {tab === 'swaps' ? (
        recentSwaps.length === 0 ? (
          <div className="py-8 text-center text-sm text-[var(--ink2)]">
            No trades yet for ${token.symbol}.
          </div>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[440px] border-collapse text-left text-[11px]">
              <thead>
                <tr className="border-b border-[var(--line)] text-[10px] font-semibold text-[var(--ink2)]">
                  <th className="py-2 pr-1.5">Side</th>
                  <th className="px-1.5 py-2">Trader</th>
                  <th className="px-1.5 py-2 text-right">{quoteMeta.symbol}</th>
                  <th className="px-1.5 py-2 text-right">USD</th>
                  <th className="px-1.5 py-2 text-right">${token.symbol}</th>
                  <th className="px-1.5 py-2 text-right">Fee</th>
                  <th className="py-2 pl-1.5 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {recentSwaps.map((swap) => {
                  const flash = flashingIds.get(swap.id);
                  const flashClass = flash === 'up' ? 'pour-flash-up' : flash === 'down' ? 'pour-flash-down' : '';
                  return (
                    <tr key={swap.id} className={flashClass}>
                      <td className="py-2 pr-1.5 whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            swap.isBuy ? 'text-[var(--up)]' : 'text-[var(--down)]'
                          }`}
                        >
                          {swap.isBuy ? 'Buy' : 'Sell'}
                        </span>
                      </td>

                      <td className="px-1.5 py-2 whitespace-nowrap">
                        <CopyAddress address={swap.trader} className="px-1.5 py-0.5 text-[10px]" />
                      </td>

                      <td className="px-1.5 py-2 text-right font-mono font-semibold tabular-nums whitespace-nowrap text-[var(--ink)]">
                        {formatTokenAmount(swap.amountQuote, quoteDecimals, 4)} {quoteMeta.symbol}
                      </td>

                      <td className="px-1.5 py-2 text-right font-mono tabular-nums whitespace-nowrap text-[var(--ink2)]">
                        {livePrice
                          ? formatUsdForAsset(swap.volumeUsd, token.quoteAsset, livePrice)
                          : formatUsd(swap.volumeUsd)}
                      </td>

                      <td className="px-1.5 py-2 text-right font-mono tabular-nums whitespace-nowrap text-[var(--ink2)]">
                        {formatTokenAmount(swap.amountToken, 18, 0)}
                      </td>

                      <td className="px-1.5 py-2 text-right font-mono tabular-nums whitespace-nowrap text-[var(--ink2)]">
                        {formatBps(swap.effectiveFeeBps)}
                      </td>

                      <td className="py-2 pl-1.5 text-right whitespace-nowrap">
                        <a
                          href={getExplorerTxUrl(swap.txHash, webConfig.chainId)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 font-mono text-[10px] text-[var(--ink2)] underline hover:text-[var(--ink)]"
                        >
                          <span>{formatCandleTimeUtc(swap.blockTimestamp)}</span>
                          <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : recentConversions.length === 0 ? (
        <div className="py-8 text-center text-sm text-[var(--ink2)]">
          No hard-asset dividend distributions recorded for ${token.symbol} yet.
        </div>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[540px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--line)] text-[11px] font-semibold text-[var(--ink2)]">
                <th className="py-2 pr-3">Hard Asset</th>
                <th className="px-3 py-2 text-right">Reward Distributed</th>
                <th className="px-3 py-2 text-right">Fees Swapped</th>
                <th className="px-3 py-2 text-right">USD Value</th>
                <th className="px-3 py-2">Route</th>
                <th className="py-2 pl-3 text-right">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {recentConversions.map((conv) => {
                const rewardMeta = resolveAssetMeta(conv.rewardAsset);
                const convQuoteMeta = resolveAssetMeta(conv.quoteAsset);
                return (
                  <tr key={conv.id}>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <AssetBadge address={conv.rewardAsset} size="sm" />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums whitespace-nowrap text-[var(--up)]">
                      {formatTokenAmount(conv.rewardReceived, getAssetDecimals(conv.rewardAsset), 4)}{' '}
                      {rewardMeta.symbol}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-[var(--ink2)]">
                      {formatTokenAmount(conv.quoteSpent, getAssetDecimals(conv.quoteAsset), 4)}{' '}
                      {convQuoteMeta.symbol}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap text-[var(--ink)]">
                      {livePrice
                        ? formatUsdForAsset(conv.amountUsd, conv.quoteAsset, livePrice)
                        : formatUsd(conv.amountUsd)}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span className="rounded-full border border-[var(--line)] bg-[var(--paper)] px-2.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink)]">
                        {conv.isEmergency ? 'Auto Swap' : conv.viaFiller ? 'Instant Fill' : 'Pool Swap'}
                      </span>
                    </td>
                    <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                      <a
                        href={getExplorerTxUrl(conv.txHash, webConfig.chainId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--ink2)] underline hover:text-[var(--ink)]"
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
