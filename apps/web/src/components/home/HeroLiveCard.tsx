'use client';

import { HARD_ASSET_CATALOG } from '@pour/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Clock, Flame, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { zeroAddress } from 'viem';
import { GoldenGooseMark } from '@/components/brand/GoldenGooseMark';
import { AssetBadge, resolveAssetMeta } from '@/components/ui/AssetBadge';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useUtcCountdown } from '@/hooks/useUtcCountdown';
import { fetchArenaLeaderboard, fetchUnclaimedXVaults } from '@/lib/api';
import {
  formatDaysHours,
  formatHypeFromWei,
  formatTokenAmount,
  formatUsd,
  shortenAddress,
} from '@/lib/format';
import {
  getPreviewArenaLeaderboard,
  listPreviewUnclaimedXVaults,
} from '@/lib/previewData';

type HeroCardTab = 'arena' | 'unclaimed';

const UNCLAIMED_TOP_QUERY = {
  limit: 3,
  sort: 'amount',
  includeExpired: false,
} as const;

const QUOTE_DECIMALS_BY_ADDRESS = new Map<string, number>(
  HARD_ASSET_CATALOG.map((asset) => [asset.address.toLowerCase(), asset.decimals]),
);

function resolveQuoteDecimals(quoteAsset: string): number {
  if (quoteAsset.toLowerCase() === zeroAddress) {
    return 18;
  }
  return QUOTE_DECIMALS_BY_ADDRESS.get(quoteAsset.toLowerCase()) ?? 18;
}

export interface HeroLiveCardProps {
  readonly className?: string;
}

/** Elevated porcelain telemetry card toggling between the live Daily Buyback War and Top Unclaimed X vaults. */
export function HeroLiveCard({ className = '' }: HeroLiveCardProps) {
  const [activeTab, setActiveTab] = useState<HeroCardTab>('arena');
  const mounted = useMounted();
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);
  const countdown = useUtcCountdown();
  const arenaTabId = useId();
  const arenaPanelId = useId();
  const unclaimedTabId = useId();
  const unclaimedPanelId = useId();

  useEffect(() => {
    if (!mounted) return;
    setNowSeconds(Math.floor(Date.now() / 1000));
  }, [mounted]);

  const { data: arenaResult } = useQuery({
    queryKey: pourQueryKeys.arena(),
    queryFn: () => fetchArenaLeaderboard(),
    placeholderData: () => ({ data: getPreviewArenaLeaderboard(), isPreview: true }),
  });

  const { data: unclaimedResult } = useQuery({
    queryKey: pourQueryKeys.unclaimedX(UNCLAIMED_TOP_QUERY),
    queryFn: () => fetchUnclaimedXVaults(UNCLAIMED_TOP_QUERY),
    placeholderData: () => ({
      data: listPreviewUnclaimedXVaults(UNCLAIMED_TOP_QUERY),
      isPreview: true,
    }),
  });

  const arena = arenaResult?.data ?? getPreviewArenaLeaderboard();
  const topContenders = arena.tokens.slice(0, 3);
  const unclaimedVaults = (unclaimedResult?.data ?? listPreviewUnclaimedXVaults(UNCLAIMED_TOP_QUERY)).items.slice(0, 3);

  return (
    <aside
      aria-label="Live arena and X vault highlights"
      className={`card-porcelain min-w-0 rounded-3xl p-5 sm:p-6 ${className}`.trim()}
    >
      <div
        role="tablist"
        aria-label="Foundry live leaderboards"
        className="grid grid-cols-2 gap-1 rounded-2xl border border-[#EAE2D6] bg-[#F4EFE6] p-1"
      >
        <button
          id={arenaTabId}
          type="button"
          role="tab"
          aria-selected={activeTab === 'arena'}
          aria-controls={arenaPanelId}
          onClick={() => setActiveTab('arena')}
          className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition-all sm:text-sm ${
            activeTab === 'arena'
              ? 'bg-white text-[#141210] shadow-xs'
              : 'text-[#6B655D] hover:text-[#141210]'
          }`}
        >
          <Flame
            className={`h-3.5 w-3.5 shrink-0 ${
              activeTab === 'arena' ? 'text-[#FF7A18]' : 'text-[#6B655D]'
            }`}
            aria-hidden="true"
          />
          <span className="truncate">Daily Buyback War</span>
        </button>

        <button
          id={unclaimedTabId}
          type="button"
          role="tab"
          aria-selected={activeTab === 'unclaimed'}
          aria-controls={unclaimedPanelId}
          onClick={() => setActiveTab('unclaimed')}
          className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition-all sm:text-sm ${
            activeTab === 'unclaimed'
              ? 'bg-white text-[#141210] shadow-xs'
              : 'text-[#6B655D] hover:text-[#141210]'
          }`}
        >
          <Sparkles
            className={`h-3.5 w-3.5 shrink-0 ${
              activeTab === 'unclaimed' ? 'text-[#B45309]' : 'text-[#6B655D]'
            }`}
            aria-hidden="true"
          />
          <span className="truncate">Top Unclaimed X</span>
        </button>
      </div>

      {activeTab === 'arena' ? (
        <div
          id={arenaPanelId}
          role="tabpanel"
          aria-labelledby={arenaTabId}
          className="mt-4 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#EAE2D6] bg-gradient-to-br from-[#FFFBEB] via-[#FAF7F2] to-[#F4EFE6] p-4">
            <div className="flex min-w-0 items-center gap-3">
              <GoldenGooseMark size={42} title="Daily HYPE Buyback Pot" />
              <div className="min-w-0">
                <p className="text-[11px] font-semibold tracking-wider text-[#6B655D] uppercase">
                  Epoch #{arena.epoch} Pot
                </p>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-display text-2xl font-extrabold tabular-nums text-[#141210]">
                    {formatUsd(arena.potUsd)}
                  </span>
                  <span className="font-mono text-xs font-semibold tabular-nums text-[#B45309]">
                    {formatHypeFromWei(arena.potHype, 2)} HYPE
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 rounded-xl border border-[#EAE2D6] bg-white px-2.5 py-1.5 text-xs">
              <Clock className="h-3.5 w-3.5 text-[#B45309]" aria-hidden="true" />
              <span className="text-[#6B655D]">Resets</span>
              <span className="font-mono font-bold tabular-nums text-[#141210]">
                {countdown.formatted}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            {topContenders.map((entry, idx) => {
              const buyerPercent = Math.min(100, Math.round((entry.uniqueBuyers / 15) * 100));
              return (
                <Link
                  key={entry.token}
                  href={`/token/${entry.token}`}
                  className="group flex items-center justify-between gap-3 rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] px-3.5 py-2.5 transition-colors hover:border-[#D9CEBC] hover:bg-white"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold tabular-nums ${
                        idx === 0
                          ? 'bg-molten-gold text-[#141210]'
                          : 'border border-[#EAE2D6] bg-white text-[#6B655D]'
                      }`}
                    >
                      #{idx + 1}
                    </span>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-display text-sm font-extrabold text-[#141210] group-hover:text-[#B45309]">
                          ${entry.symbol}
                        </span>
                        {entry.isCtoBoost && (
                          <AssetBadge tag="cto" size="sm" label="1.2x" />
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <span className="h-1.5 w-16 overflow-hidden rounded-full bg-[#EAE2D6]">
                          <span
                            className="block h-full rounded-full bg-[#F59E0B]"
                            style={{ width: `${buyerPercent}%` }}
                          />
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-[#6B655D]">
                          {entry.uniqueBuyers}/15 buyers
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    <p className="font-mono text-xs font-bold tabular-nums text-[#141210]">
                      {formatHypeFromWei(entry.projectedBuybackHype, 2)} HYPE
                    </p>
                    <p className="text-[11px] text-[#6B655D]">
                      {idx === 0 ? 'Proj. buyback' : `${formatHypeFromWei(entry.feesHype, 1)} fees`}
                    </p>
                  </div>
                </Link>
              );
            })}
          </div>

          <Link
            href="/arena"
            className="btn-porcelain flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-bold"
          >
            <span>Open Daily Buyback Arena</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <div
          id={unclaimedPanelId}
          role="tabpanel"
          aria-labelledby={unclaimedTabId}
          className="mt-4 space-y-4"
        >
          <div className="rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] px-4 py-3 text-xs leading-relaxed text-[#6B655D]">
            Creator fees accrue trustlessly to any X handle for{' '}
            <span className="font-semibold text-[#141210]">60 days</span> before sweeping into
            token buybacks.
          </div>

          <div className="space-y-2">
            {unclaimedVaults.map((vault) => {
              const quoteMeta = resolveAssetMeta(vault.quoteAsset);
              const quoteDecimals = resolveQuoteDecimals(vault.quoteAsset);
              const remainingLabel =
                !mounted || nowSeconds === null
                  ? '60d window'
                  : vault.expired || vault.expiresAt <= nowSeconds
                    ? 'Expired'
                    : `${formatDaysHours(vault.expiresAt - nowSeconds)} left`;

              return (
                <Link
                  key={`${vault.handleHash}-${vault.token}-${vault.quoteAsset}`}
                  href="/claim"
                  className="group flex items-center justify-between gap-3 rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] px-3.5 py-2.5 transition-colors hover:border-[#D9CEBC] hover:bg-white"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-display text-sm font-extrabold text-[#141210] group-hover:text-[#B45309]">
                        {vault.xHandle ? `@${vault.xHandle}` : shortenAddress(vault.handleHash)}
                      </span>
                      <span className="rounded-md bg-white px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#6B655D] border border-[#EAE2D6]">
                        ${vault.tokenSymbol}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#6B655D]">
                      {remainingLabel}
                    </p>
                  </div>

                  <div className="shrink-0 text-right">
                    <p className="font-mono text-sm font-bold tabular-nums text-[#141210]">
                      {formatUsd(vault.unclaimedUsd)}
                    </p>
                    <p className="font-mono text-[11px] tabular-nums text-[#B45309]">
                      {formatTokenAmount(vault.unclaimedAmount, quoteDecimals, 2)} {quoteMeta.symbol}
                    </p>
                  </div>
                </Link>
              );
            })}
          </div>

          <Link
            href="/claim"
            className="btn-porcelain flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-bold"
          >
            <span>Verify X &amp; Claim Fees</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      )}
    </aside>
  );
}
