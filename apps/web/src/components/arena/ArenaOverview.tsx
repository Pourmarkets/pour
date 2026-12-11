'use client';

import type { ArenaLeaderboard } from '@pour/shared';
import { Award, Clock, Flame, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { GoldenGooseMark } from '@/components/brand/GoldenGooseMark';
import { useUtcCountdown } from '@/hooks/useUtcCountdown';
import { formatHypeFromWei, formatUsd } from '@/lib/format';

export type ArenaEpochStatus = 'active' | 'challenge' | 'ready' | 'finalized';

export interface ResolveArenaStatusInput {
  readonly finalized: boolean;
  readonly isPreview: boolean;
  readonly isCurrentSelection: boolean;
  readonly mounted: boolean;
  readonly nowSeconds: number | null;
  readonly epochEnd: number;
  readonly challengeWindowEnd: number;
}

/** Resolves hydration-safe epoch phase (`active`, `challenge`, `ready`, or `finalized`). */
export function resolveArenaEpochStatus(input: ResolveArenaStatusInput): ArenaEpochStatus {
  if (input.finalized) return 'finalized';
  if (input.isPreview && input.isCurrentSelection) return 'active';
  if (!input.mounted || input.nowSeconds === null) return 'active';
  if (input.nowSeconds < input.epochEnd) return 'active';
  if (input.nowSeconds < input.challengeWindowEnd) return 'challenge';
  return 'ready';
}

interface StatusBadgeMeta {
  readonly label: string;
  readonly pillClass: string;
  readonly dotClass: string;
}

const STATUS_META: Record<ArenaEpochStatus, StatusBadgeMeta> = {
  active: {
    label: 'Active Epoch',
    pillClass: 'border-emerald-500/25 bg-emerald-500/10 text-[var(--pour-positive)]',
    dotClass: 'bg-emerald-500',
  },
  challenge: {
    label: '15m Challenge Open',
    pillClass: 'border-amber-500/30 bg-amber-500/10 text-[var(--pour-accent)]',
    dotClass: 'bg-amber-500',
  },
  ready: {
    label: 'Ready to Finalize',
    pillClass: 'border-blue-500/25 bg-blue-500/10 text-blue-600 dark:text-blue-400',
    dotClass: 'bg-blue-500',
  },
  finalized: {
    label: 'Finalized',
    pillClass: 'border-hairline bg-[var(--pour-surface-secondary)] text-ink',
    dotClass: 'bg-[var(--pour-ink-muted)]',
  },
};

const ECONOMICS_RULES = [
  {
    icon: Flame,
    tone: 'text-[var(--pour-accent)]',
    title: '70% Token Buyback',
    cap: '<= 50% fee cap',
    body: '70% of the daily HYPE pot buys and burns the #1 token, capped at 50% of its daily fees.',
  },
  {
    icon: Award,
    tone: 'text-[var(--pour-accent)]',
    title: '30% Top-5 Referrers',
    cap: '<= 20% fee cap',
    body: 'Split 40% / 25% / 15% / 10% / 10% across the top 5 referrers, capped at 20% of referred fees.',
  },
  {
    icon: Users,
    tone: 'text-[var(--pour-positive)]',
    title: '>= 15 Unique Buyers',
    cap: '>= 0.25 HYPE',
    body: 'Tokens require 15+ qualifying buyers (referrers need 5+). Day-1 Montra migrations receive a 1.2x rank boost.',
  },
  {
    icon: RefreshCw,
    tone: 'text-blue-600 dark:text-blue-400',
    title: 'Surplus Rolls Over',
    cap: '100% on-chain',
    body: 'Any wash-capped remainder or unclaimed slot rolls automatically into tomorrow’s HYPE pot.',
  },
] as const;

export interface ArenaOverviewProps {
  readonly arena: ArenaLeaderboard;
  readonly currentEpoch: number;
  readonly selectedEpoch: number | undefined;
  readonly onSelectEpoch: (epoch: number | undefined) => void;
  readonly status: ArenaEpochStatus;
  readonly isPreview: boolean;
  readonly className?: string;
}

/** Daily HYPE Buyback Arena header displaying live pot, UTC countdown, epoch selector, and protocol payout rules. */
export function ArenaOverview({
  arena,
  currentEpoch,
  selectedEpoch,
  onSelectEpoch,
  status,
  isPreview,
  className = '',
}: ArenaOverviewProps) {
  const isCurrentSelection = selectedEpoch === undefined || selectedEpoch === currentEpoch;
  const targetTimestamp =
    status === 'challenge' ? arena.challengeWindowEnd : arena.epochEnd;

  const midnightCountdown = useUtcCountdown();
  const targetCountdown = useUtcCountdown(targetTimestamp);

  const countdownText =
    status === 'finalized' || status === 'ready'
      ? '00:00:00'
      : isPreview && isCurrentSelection
        ? midnightCountdown.formatted
        : targetCountdown.formatted;

  const countdownLabel =
    status === 'challenge'
      ? 'Challenge closes in'
      : status === 'ready'
        ? 'Awaiting finalization'
        : status === 'finalized'
          ? 'Epoch settled'
          : 'Epoch resets in';

  const statusMeta = STATUS_META[status];
  const previousEpochs = [1, 2, 3]
    .map((offset) => currentEpoch - offset)
    .filter((ep) => ep >= 0);

  return (
    <section
      aria-label="Daily HYPE Buyback Arena overview"
      className={`min-w-0 space-y-6 ${className}`.trim()}
    >
      <div className="card-porcelain rounded-2xl p-5 sm:p-8">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-start gap-4">
            <GoldenGooseMark size={56} title="Daily HYPE Buyback Arena Golden Goose" />
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  data-arena-status={status}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold whitespace-nowrap ${statusMeta.pillClass}`}
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusMeta.dotClass}`}
                    aria-hidden="true"
                  />
                  <span>{statusMeta.label}</span>
                </span>

                <span className="inline-flex items-center gap-1 rounded-full border border-hairline bg-[var(--pour-surface-secondary)]/65 px-3 py-1 font-mono text-xs font-semibold tabular-nums text-ink-secondary">
                  Epoch #{arena.epoch}
                </span>
              </div>

              <h1 className="font-serif-editorial text-3xl font-normal tracking-tight text-ink sm:text-4xl">
                Daily HYPE Buyback Arena
              </h1>
              <p className="max-w-2xl text-sm leading-relaxed text-ink-secondary sm:text-base">
                Every native HYPE swap feeds today’s King-of-the-Hill pot. After UTC midnight,
                anyone can propose top contenders during the 15-minute challenge window and
                finalize buyback-and-burn payouts on-chain.
              </p>
            </div>
          </div>

          <div className="grid shrink-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:min-w-[330px]">
            <div className="rounded-2xl border border-[var(--pour-accent)]/25 bg-[var(--pour-accent-soft)] p-4">
              <p className="text-[11px] font-semibold tracking-wider text-ink-secondary uppercase">
                Epoch Prize Pot
              </p>
              <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-ink">
                {formatUsd(arena.potUsd)}
              </p>
              <p className="mt-0.5 font-mono text-xs font-bold tabular-nums text-[var(--pour-accent)]">
                {formatHypeFromWei(arena.potHype, 2)} HYPE
              </p>
            </div>

            <div className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-ink-secondary uppercase">
                <Clock className="h-3.5 w-3.5 text-[var(--pour-accent)]" aria-hidden="true" />
                <span>{countdownLabel}</span>
              </div>
              <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-ink">
                {countdownText}
              </p>
              <p className="mt-0.5 flex items-center gap-1 text-[11px] font-medium text-ink-secondary">
                <ShieldCheck className="h-3 w-3 text-[var(--pour-positive)]" aria-hidden="true" />
                <span>24h UTC · 15m challenge</span>
              </p>
            </div>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
          <div
            role="group"
            aria-label="Epoch selector"
            className="flex items-center gap-2 overflow-x-auto pb-1 sm:pb-0"
          >
            <button
              type="button"
              aria-pressed={isCurrentSelection}
              onClick={() => onSelectEpoch(undefined)}
              className={`shrink-0 cursor-pointer rounded-xl border px-3.5 py-1.5 text-xs font-bold whitespace-nowrap transition-colors ${
                isCurrentSelection
                  ? 'border-[var(--pour-ink)] bg-[var(--pour-ink)] text-[var(--pour-canvas)]'
                  : 'border-hairline bg-[var(--pour-surface)] text-ink-secondary hover:bg-[var(--pour-surface-secondary)]/65 hover:text-ink'
              }`}
            >
              Current (#{currentEpoch})
            </button>

            {previousEpochs.map((ep) => {
              const active = selectedEpoch === ep;
              return (
                <button
                  key={ep}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectEpoch(ep)}
                  className={`shrink-0 cursor-pointer rounded-xl border px-3.5 py-1.5 font-mono text-xs font-semibold tabular-nums whitespace-nowrap transition-colors ${
                    active
                      ? 'border-[var(--pour-ink)] bg-[var(--pour-ink)] text-[var(--pour-canvas)]'
                      : 'border-hairline bg-[var(--pour-surface)] text-ink-secondary hover:bg-[var(--pour-surface-secondary)]/65 hover:text-ink'
                  }`}
                >
                  Epoch #{ep}
                </button>
              );
            })}
          </div>

          <span className="font-mono text-[11px] text-ink-secondary">
            Score = fees × √uniqueBuyers
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {ECONOMICS_RULES.map((rule) => {
          const Icon = rule.icon;
          return (
            <div key={rule.title} className="card-porcelain rounded-2xl p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Icon className={`h-4 w-4 shrink-0 ${rule.tone}`} aria-hidden="true" />
                  <h2 className="font-display text-sm font-extrabold text-ink">
                    {rule.title}
                  </h2>
                </div>
                <span className="rounded-full border border-hairline bg-[var(--pour-surface-secondary)]/65 px-2 py-0.5 font-mono text-[10px] font-semibold text-ink-secondary">
                  {rule.cap}
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-ink-secondary">{rule.body}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}
