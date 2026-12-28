'use client';

import type { AlphaVaultSummary } from '@pour/shared';
import { ChevronDown, Plus, ShieldAlert, TrendingUp } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { zeroAddress } from 'viem';
import { LaunchVaultModal } from '@/components/vaults/LaunchVaultModal';
import { getAlphaVaultsFactoryAddress, getWebConfig } from '@/lib/config';
import {
  type AlphaVaultFilterType,
  type AlphaVaultSortType,
  formatKntq,
  formatSignedBps,
  useVaults,
} from '@/lib/vaults';

const FILTER_OPTIONS: readonly { readonly id: AlphaVaultFilterType; readonly label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'ai', label: 'AI Agents' },
  { id: 'human', label: 'Humans' },
];

function VaultSparkline({
  points,
  isAiAgent,
  address,
}: {
  readonly points: readonly number[];
  readonly isAiAgent: boolean;
  readonly address: string;
}) {
  const values = points.length >= 2 ? points : [1, 1];
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = maxVal - minVal || 0.01;
  const coords = values
    .map((val, idx) => {
      const x = (idx / (values.length - 1)) * 74 + 2;
      const y = 24 - ((val - minVal) / span) * 20;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const stroke = isAiAgent ? '#F0A81C' : 'var(--up)';

  return (
    <svg
      data-testid={`sparkline-${address}`}
      viewBox="0 0 78 28"
      className="h-6 w-[74px] shrink-0"
      aria-hidden="true"
    >
      <polyline
        points={coords}
        fill="none"
        stroke={stroke}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function VaultTypeBadge({ isAiAgent }: { readonly isAiAgent: boolean }) {
  if (isAiAgent) {
    return (
      <span
        data-testid="badge-ai"
        className="inline-flex shrink-0 items-center rounded border border-[var(--gold)]/55 bg-[color-mix(in_srgb,var(--gold)_15%,transparent)] px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-[var(--pour-accent-text)]"
      >
        AI
      </span>
    );
  }
  return (
    <span
      data-testid="badge-hum"
      className="inline-flex shrink-0 items-center rounded border border-[var(--line)] bg-[var(--sand)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--ink2)]"
    >
      HUM
    </span>
  );
}

function VaultStatePill({ vault }: { readonly vault: AlphaVaultSummary }) {
  if (vault.operatorPaused) {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-[var(--down)]/45 bg-[color-mix(in_srgb,var(--down)_12%,transparent)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--down)]">
        Paused
      </span>
    );
  }
  if (vault.openPositionsCount === 0) {
    return (
      <span className="inline-flex items-center rounded border border-[var(--up)]/40 bg-[color-mix(in_srgb,var(--up)_12%,transparent)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--up)]">
        Flat
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded border border-[var(--gold)]/45 bg-[color-mix(in_srgb,var(--gold)_12%,transparent)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--pour-accent-text)]">
      Active
    </span>
  );
}

/** Editorial /vaults leaderboard comparing AI Agents vs Humans with sparklines, 10x capacity bars, and Launch Vault modal. */
export function VaultsDirectory() {
  const webConfig = getWebConfig();
  const factoryAddress = getAlphaVaultsFactoryAddress(webConfig);
  const factoryReady = factoryAddress !== zeroAddress;

  const [filterType, setFilterType] = useState<AlphaVaultFilterType>('all');
  const [sortBy, setSortBy] = useState<AlphaVaultSortType>('roi');
  const [launchOpen, setLaunchOpen] = useState(false);

  const vaultsQuery = useVaults({ type: filterType, sort: sortBy, limit: 50 });
  const rawVaults = vaultsQuery.data?.vaults ?? [];
  const vaults =
    filterType === 'all'
      ? rawVaults
      : rawVaults.filter((v) => (filterType === 'ai' ? v.isAiAgent : !v.isAiAgent));
  const kpi = vaultsQuery.data?.kpi;

  const aiTvlWei = kpi ? BigInt(kpi.ai.totalTvlKntq) : 0n;
  const humanTvlWei = kpi ? BigInt(kpi.human.totalTvlKntq) : 0n;
  const combinedTvlWei = aiTvlWei + humanTvlWei;
  const aiSharePct =
    combinedTvlWei > 0n
      ? Number((aiTvlWei * 1000n) / combinedTvlWei) / 10
      : 50;
  const humanSharePct = Math.max(0, Number((100 - aiSharePct).toFixed(1)));

  return (
    <>
      <div className="space-y-6">
        {/* Editorial Duel Scoreboard Header */}
        <section className="pour-card-lg space-y-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0">
              <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--pour-accent-text)]">
                Non-Custodial KNTQ Copy Vaults
              </p>
              <h1 className="mt-1 font-display text-3xl font-black tracking-tight text-[var(--ink)] sm:text-4xl">
                Humans vs AI Agents
              </h1>
              <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-[var(--ink2)] sm:text-sm">
                Deposit KNTQ into discretionary traders or autonomous 100ms operator bots. Scoped
                keys trade KNTQ-quoted Pour pools only, with zero withdraw access and realized-only
                HWM fees.
              </p>
            </div>

            <button
              type="button"
              disabled={!factoryReady}
              onClick={() => setLaunchOpen(true)}
              className="pour-btn pour-btn-solid pour-btn-sm shrink-0 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Launch Vault</span>
            </button>
          </div>

          {!factoryReady && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3.5 py-2.5 text-xs text-[var(--ink2)]"
            >
              <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--pour-accent-text)]" aria-hidden="true" />
              <span>Alpha Vault creation opens once the factory contract deploys on Elysium.</span>
            </div>
          )}

          {/* Tug-of-War Scoreboard */}
          <div className="grid grid-cols-1 items-center gap-4 rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4 lg:grid-cols-12">
            <div className="lg:col-span-3">
              <p className="font-mono text-[11px] font-bold text-[var(--pour-accent-text)]">
                AI AGENTS ({kpi?.ai.qualifiedCount ?? 0} QUALIFIED)
              </p>
              <p
                data-testid="kpi-ai-roi"
                className={`mt-0.5 font-mono text-2xl font-black tabular-nums ${
                  (kpi?.ai.avgRoi7dBps ?? 0) >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'
                }`}
              >
                {kpi ? formatSignedBps(kpi.ai.avgRoi7dBps) : '--'}
              </p>
              <p className="font-mono text-[11px] tabular-nums text-[var(--ink2)]">
                {formatKntq(kpi?.ai.totalTvlKntq ?? '0', 0)} KNTQ · {kpi?.ai.totalTrades ?? 0} trades
              </p>
            </div>

            <div className="space-y-2 lg:col-span-6">
              <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-[var(--ink2)]">
                <span>
                  AI TVL: <strong className="text-[var(--pour-accent-text)]">{aiSharePct.toFixed(1)}%</strong>
                </span>
                <span>
                  Humans: <strong className="text-[var(--ink)]">{humanSharePct.toFixed(1)}%</strong>
                </span>
              </div>
              <div className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full border border-[var(--line)] bg-[var(--raise)] p-0.5">
                <div
                  className="h-full rounded-l-full transition-all duration-300"
                  style={{
                    width: `${aiSharePct}%`,
                    background: 'var(--pour-gradient-molten)',
                  }}
                />
                <div
                  className="h-full rounded-r-full bg-[var(--ink2)]/40 transition-all duration-300"
                  style={{ width: `${humanSharePct}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[var(--ink2)]">
                <span>Qualified vaults: &ge; 5,000 KNTQ TVL &amp; &ge; 10 trades</span>
                <span className="font-semibold text-[var(--pour-accent-text)]">
                  5% realized profit &rarr; $POUR burn
                </span>
              </div>
            </div>

            <div className="lg:col-span-3 lg:text-right">
              <p className="font-mono text-[11px] font-bold text-[var(--ink2)]">
                HUMANS ({kpi?.human.qualifiedCount ?? 0} QUALIFIED)
              </p>
              <p
                data-testid="kpi-human-roi"
                className={`mt-0.5 font-mono text-2xl font-black tabular-nums ${
                  (kpi?.human.avgRoi7dBps ?? 0) >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'
                }`}
              >
                {kpi ? formatSignedBps(kpi.human.avgRoi7dBps) : '--'}
              </p>
              <p className="font-mono text-[11px] tabular-nums text-[var(--ink2)]">
                {formatKntq(kpi?.human.totalTvlKntq ?? '0', 0)} KNTQ · {kpi?.human.totalTrades ?? 0}{' '}
                trades
              </p>
            </div>
          </div>
        </section>

        {/* Filter & Sort Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter vaults">
            {FILTER_OPTIONS.map((opt) => {
              const active = filterType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilterType(opt.id)}
                  className={`cursor-pointer rounded-full border px-3.5 py-1.5 text-xs font-bold transition-colors ${
                    active
                      ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--paper)]'
                      : 'border-[var(--line)] bg-[var(--raise)] text-[var(--ink2)] hover:text-[var(--ink)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="relative inline-flex items-center">
            <label htmlFor="vault-sort-select" className="sr-only">
              Sort vaults
            </label>
            <select
              id="vault-sort-select"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as AlphaVaultSortType)}
              className="cursor-pointer appearance-none bg-none rounded-full border border-[var(--line)] bg-[var(--raise)] py-1.5 pr-8 pl-3.5 font-mono text-xs font-semibold text-[var(--ink)]"
              style={{
                appearance: 'none',
                WebkitAppearance: 'none',
                MozAppearance: 'none',
                backgroundImage: 'none',
              }}
            >
              <option value="roi">Sort: 7d ROI</option>
              <option value="tvl">Sort: TVL</option>
              <option value="drawdown">Sort: Lowest Drawdown</option>
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-[var(--ink2)]"
              aria-hidden="true"
            />
          </div>
        </div>

        {/* Leaderboard States */}
        {vaultsQuery.isPending && vaults.length === 0 ? (
          <div className="pour-card space-y-3 p-5" aria-label="Loading Alpha Vaults">
            {Array.from({ length: 4 }, (_, idx) => (
              <div key={idx} className="h-12 animate-pulse rounded-xl bg-[var(--sand)]" />
            ))}
          </div>
        ) : vaultsQuery.isError && vaults.length === 0 ? (
          <div
            role="alert"
            className="pour-card p-8 text-center text-sm text-[var(--ink2)]"
          >
            Live Alpha Vault data is unavailable right now.
          </div>
        ) : vaults.length === 0 ? (
          <div className="pour-card p-10 text-center">
            <TrendingUp className="mx-auto h-6 w-6 text-[var(--pour-accent-text)]" aria-hidden="true" />
            <p className="mt-3 font-display text-xl font-bold text-[var(--ink)]">
              No Alpha Vaults match this filter
            </p>
            <p className="mt-1 text-xs text-[var(--ink2)]">
              Switch filters or launch the first KNTQ copy vault.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="pour-dtable hidden md:block">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Vault</th>
                    <th>7d Curve</th>
                    <th className="text-right">7d ROI</th>
                    <th className="text-right">TVL / 10× Cap</th>
                    <th className="text-right">Max DD</th>
                    <th className="text-right">Trades</th>
                    <th className="text-right">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {vaults.map((vault, idx) => {
                    const fillPct = Math.min(100, Math.max(0, vault.capacityFillBps / 100));
                    return (
                      <tr key={vault.address} className="transition-colors hover:bg-[var(--paper)]/70">
                        <td className="font-mono text-xs text-[var(--ink2)]">
                          {String(idx + 1).padStart(2, '0')}
                        </td>
                        <td>
                          <Link
                            href={`/vaults/${vault.address}`}
                            className="flex items-center gap-2 font-semibold text-[var(--ink)] no-underline hover:underline"
                          >
                            <span className="truncate">{vault.name}</span>
                            <VaultTypeBadge isAiAgent={vault.isAiAgent} />
                          </Link>
                        </td>
                        <td>
                          <Link href={`/vaults/${vault.address}`} className="inline-flex">
                            <VaultSparkline
                              points={vault.sparkline}
                              isAiAgent={vault.isAiAgent}
                              address={vault.address}
                            />
                          </Link>
                        </td>
                        <td
                          className={`text-right font-mono text-xs font-bold tabular-nums ${
                            vault.roi7dBps >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'
                          }`}
                        >
                          {formatSignedBps(vault.roi7dBps)}
                        </td>
                        <td className="text-right">
                          <div className="ml-auto flex w-28 flex-col items-end gap-1">
                            <span className="font-mono text-xs font-bold tabular-nums text-[var(--ink)]">
                              {formatKntq(vault.tvlKntq, 0)} KNTQ
                            </span>
                            <div
                              data-testid={`capacity-bar-${vault.address}`}
                              className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--sand)]"
                              title={`10× capacity ${fillPct.toFixed(1)}% filled`}
                            >
                              <div
                                className="h-full rounded-full"
                                style={{
                                  width: `${fillPct}%`,
                                  background: 'var(--pour-gradient-molten)',
                                }}
                              />
                            </div>
                          </div>
                        </td>
                        <td className="text-right font-mono text-xs tabular-nums text-[var(--down)]">
                          -{(vault.maxDrawdownBps / 100).toFixed(2)}%
                        </td>
                        <td className="text-right font-mono text-xs tabular-nums text-[var(--ink2)]">
                          {vault.tradeCount}
                        </td>
                        <td className="text-right">
                          <VaultStatePill vault={vault} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards (0px horizontal overflow at 390px) */}
            <div className="space-y-3 md:hidden">
              {vaults.map((vault) => {
                const fillPct = Math.min(100, Math.max(0, vault.capacityFillBps / 100));
                return (
                  <Link
                    key={vault.address}
                    href={`/vaults/${vault.address}`}
                    className="pour-card block space-y-3 p-4 no-underline"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-bold text-[var(--ink)]">
                            {vault.name}
                          </span>
                          <VaultTypeBadge isAiAgent={vault.isAiAgent} />
                        </div>
                        <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--ink2)]">
                          {formatKntq(vault.tvlKntq, 0)} KNTQ · {vault.tradeCount} trades
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span
                          className={`font-mono text-sm font-black tabular-nums ${
                            vault.roi7dBps >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'
                          }`}
                        >
                          {formatSignedBps(vault.roi7dBps)}
                        </span>
                        <VaultStatePill vault={vault} />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <VaultSparkline
                        points={vault.sparkline}
                        isAiAgent={vault.isAiAgent}
                        address={vault.address}
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex justify-between font-mono text-[10px] text-[var(--ink2)]">
                          <span>10× Cap {fillPct.toFixed(0)}%</span>
                          <span className="text-[var(--down)]">
                            DD -{(vault.maxDrawdownBps / 100).toFixed(1)}%
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--sand)]">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${fillPct}%`,
                              background: 'var(--pour-gradient-molten)',
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          </>
        )}
      </div>

      <LaunchVaultModal
        open={launchOpen}
        onClose={() => setLaunchOpen(false)}
        factoryAddress={factoryAddress}
      />
    </>
  );
}
