'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Flame, Layers, TrendingUp } from 'lucide-react';
import Link from 'next/link';
import { HeroLiveCard } from '@/components/home/HeroLiveCard';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { fetchStats } from '@/lib/api';
import { formatCompactUsd } from '@/lib/format';
import { getPreviewStats } from '@/lib/previewData';

const POUR_BURN_FORMATTER = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

function formatPourBurned(raw: string): string {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return '0 POUR';
  }
  return `${POUR_BURN_FORMATTER.format(Math.floor(num))} POUR`;
}

export interface HeroSectionProps {
  readonly className?: string;
}

/** Sunlit Foundry split hero showcasing POUR value proposition, canonical protocol KPIs, and HeroLiveCard. */
export function HeroSection({ className = '' }: HeroSectionProps) {
  const { data: statsResult } = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    placeholderData: () => ({ data: getPreviewStats(), isPreview: true }),
  });

  const stats = statsResult?.data ?? getPreviewStats();

  return (
    <section
      aria-label="Protocol overview"
      className={`grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-center ${className}`.trim()}
    >
      <div className="min-w-0 space-y-6 lg:col-span-7">
        <div className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-full border border-[#EAE2D6] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#6B655D] shadow-2xs">
          <span className="h-2 w-2 shrink-0 rounded-full bg-[#F59E0B]" aria-hidden="true" />
          <span className="text-[#141210]">Kinetiq Elysium · 108ms · $0 Launch Fee</span>
        </div>

        <h1 className="font-display text-3xl leading-[1.08] font-extrabold tracking-tight text-[#141210] sm:text-5xl lg:text-[3.25rem] lg:leading-[1.04]">
          Pour Memes Into{' '}
          <span className="text-molten-gold">Real Gold, Silver &amp; SpaceX.</span> Fees
          Claimable by Any X Handle.
        </h1>

        <p className="max-w-2xl text-base leading-relaxed text-[#6B655D] sm:text-lg">
          Direct-to-Pool Uniswap V4 launches on Elysium with 20+ hard-asset dividend vaults,
          trustless 60-day X creator fee escrow, and instant 25% on-chain referral kickbacks.
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/launch"
            className="btn-molten inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm"
          >
            <span>Launch Token — 0 HYPE</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>

          <Link
            href="/cto"
            className="btn-porcelain inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm"
          >
            <span>Montra CTO Migrate</span>
          </Link>
        </div>

        <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-3">
          <div className="card-porcelain rounded-2xl px-4 py-3.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[#6B655D] uppercase">
              <Layers className="h-3.5 w-3.5 text-[#B45309]" aria-hidden="true" />
              <span>Total Launches</span>
            </div>
            <p className="mt-1 font-display text-xl font-extrabold tabular-nums text-[#141210]">
              {stats.totalLaunches.toLocaleString('en-US')}
            </p>
          </div>

          <div className="card-porcelain rounded-2xl px-4 py-3.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[#6B655D] uppercase">
              <TrendingUp className="h-3.5 w-3.5 text-[#047857]" aria-hidden="true" />
              <span>24h Volume</span>
            </div>
            <p className="mt-1 font-display text-xl font-extrabold tabular-nums text-[#141210]">
              {formatCompactUsd(stats.totalVolume24hUsd)}
            </p>
          </div>

          <div className="card-porcelain rounded-2xl px-4 py-3.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[#6B655D] uppercase">
              <Flame className="h-3.5 w-3.5 text-[#FF7A18]" aria-hidden="true" />
              <span>$POUR Burned</span>
            </div>
            <p className="mt-1 font-display text-xl font-extrabold tabular-nums text-[#141210]">
              {formatPourBurned(stats.totalPourBurned)}
            </p>
          </div>
        </div>
      </div>

      <div className="min-w-0 lg:col-span-5">
        <HeroLiveCard />
      </div>
    </section>
  );
}
