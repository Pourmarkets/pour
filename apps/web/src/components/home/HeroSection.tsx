'use client';

import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { ArrowRight, Flame, Trophy } from 'lucide-react';
import Link from 'next/link';
import { LiquidGoldCanvas } from '@/components/motion/LiquidGoldCanvas';
import { EDITORIAL_EASE } from '@/components/motion/MotionPrimitives';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useUtcCountdown } from '@/hooks/useUtcCountdown';
import { fetchStats } from '@/lib/api';
import { formatCompactUsd, formatHypeFromWei, formatUsd } from '@/lib/format';
import { getPreviewStats } from '@/lib/previewData';

export interface HeroSectionProps {
  readonly className?: string;
}

/** Compact editorial stage backed by Three.js liquid-gold WebGL so live markets remain visible above the fold. */
export function HeroSection({ className = '' }: HeroSectionProps) {
  const countdown = useUtcCountdown();

  const { data: statsResult } = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    placeholderData: () => ({ data: getPreviewStats(), isPreview: true }),
  });

  const stats = statsResult?.data ?? getPreviewStats();

  return (
    <section
      aria-label="POUR Markets overview"
      className={`card-porcelain relative overflow-hidden rounded-2xl ${className}`.trim()}
    >
      <LiquidGoldCanvas variant="hero" />

      <div className="relative z-10 grid grid-cols-1 gap-6 p-6 sm:p-8 lg:grid-cols-12 lg:items-center lg:gap-8">
        <div className="space-y-4 lg:col-span-7">
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: EDITORIAL_EASE }}
          >
            <h1 className="font-serif-editorial text-4xl leading-[1.03] text-ink sm:text-5xl lg:text-[3.4rem]">
              Launch tokens backed by{' '}
              <span className="italic text-molten-gold">real assets</span>.
            </h1>
          </motion.div>

          <motion.p
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.08, ease: EDITORIAL_EASE }}
            className="max-w-xl text-sm leading-relaxed text-ink-secondary sm:text-[15px]"
          >
            Zero launch fee on Elysium. Pick a hard-asset dividend or X creator vault, and your
            locked Uniswap V4 pool opens live the moment you sign.
          </motion.p>

          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.14, ease: EDITORIAL_EASE }}
            className="flex flex-wrap items-center gap-2.5 pt-1"
          >
            <Link
              href="/launch"
              className="btn-editorial-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm"
            >
              <span>Launch a token</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>

            <a
              href="#markets"
              className="btn-porcelain inline-flex items-center rounded-xl px-4 py-2.5 text-sm"
            >
              Explore markets
            </a>

            <Link
              href="/cto"
              className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-ink-secondary transition-colors hover:text-ink"
            >
              <span>Migrate from Montra</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </motion.div>
        </div>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.16, ease: EDITORIAL_EASE }}
          className="grid grid-cols-2 gap-2.5 lg:col-span-5"
        >
          <Link
            href="/arena"
            className="group col-span-2 flex items-center justify-between gap-3 rounded-xl border border-hairline bg-[var(--pour-surface)]/85 p-3.5 backdrop-blur-sm transition-colors hover:border-[var(--pour-border-strong)]"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-ink-secondary">
                <Trophy className="h-3.5 w-3.5 text-[var(--pour-accent)]" aria-hidden="true" />
                <span>Daily Buyback Pot</span>
                <span className="font-mono text-ink-muted">· {countdown.formatted}</span>
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="font-mono text-xl font-bold tabular-nums text-ink">
                  {formatUsd(stats.dailyPotUsd)}
                </span>
                <span className="font-mono text-xs font-medium tabular-nums text-[var(--pour-accent-text)]">
                  {formatHypeFromWei(stats.dailyPotHype, 1)} HYPE
                </span>
              </div>
            </div>
            <ArrowRight
              className="h-4 w-4 shrink-0 text-ink-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
              aria-hidden="true"
            />
          </Link>

          <div className="rounded-xl border border-hairline bg-[var(--pour-surface)]/85 p-3.5 backdrop-blur-sm">
            <p className="text-[11px] font-medium text-ink-secondary">24h Volume</p>
            <p className="mt-1 font-mono text-lg font-bold tabular-nums text-ink">
              {formatCompactUsd(stats.totalVolume24hUsd)}
            </p>
          </div>

          <div className="rounded-xl border border-hairline bg-[var(--pour-surface)]/85 p-3.5 backdrop-blur-sm">
            <p className="flex items-center gap-1 text-[11px] font-medium text-ink-secondary">
              <Flame className="h-3 w-3 text-[var(--pour-accent)]" aria-hidden="true" />
              <span>Hard Assets Paid</span>
            </p>
            <p className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--pour-positive)]">
              {formatCompactUsd(stats.totalDividendsPaidUsd)}
            </p>
          </div>
        </motion.div>
      </div>
    </section>
  );
}
