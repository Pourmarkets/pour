'use client';

import { HARD_ASSET_CATALOG } from '@pour/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { ArrowDownUp, ArrowUpRight, ChevronDown, LayoutGrid, List, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { zeroAddress } from 'viem';
import { PourMark } from '@/components/brand/PourMark';
import { TokenCard } from '@/components/home/TokenCard';
import { ActivityMeter } from '@/components/ui/ActivityMeter';
import { AssetBadge, getCtoBadgeTag } from '@/components/ui/AssetBadge';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { fetchStats, fetchTokens } from '@/lib/api';
import { getWebConfig, isDeploymentCtoSupported } from '@/lib/config';
import { formatBps, formatCompactUsd, formatUsd } from '@/lib/format';
import type { TokenFilter, TokenSort, TokenSummary } from '@/lib/schemas';

const PAGE_LIMIT = 12;
const SEARCH_DEBOUNCE_MS = 200;

interface FilterPill {
  readonly id: TokenFilter;
  readonly label: string;
}

const HAS_CATALOG_SILVER = HARD_ASSET_CATALOG.some(
  (asset) => asset.category === 'metal' && /silver|slv/i.test(asset.symbol),
);

const FILTER_PILLS: readonly FilterPill[] = [
  { id: 'all', label: 'All' },
  { id: 'gold', label: 'Gold' },
  ...(HAS_CATALOG_SILVER ? ([{ id: 'silver', label: 'Silver' }] as const) : []),
  { id: 'spacex', label: 'SpaceX' },
  { id: 'nvda', label: 'NVIDIA' },
  { id: 'tsla', label: 'Tesla' },
  { id: 'khype', label: 'kHYPE' },
  { id: 'kntq', label: 'KNTQ' },
  { id: 'x-claimable', label: 'X Vaults' },
  { id: 'cto', label: 'Migrated' },
];

interface SortOption {
  readonly id: TokenSort;
  readonly label: string;
}

const SORT_OPTIONS: readonly SortOption[] = [
  { id: 'trending', label: 'Trending' },
  { id: 'volume24h', label: '24h Volume' },
  { id: 'marketCap', label: 'Market Cap' },
  { id: 'newest', label: 'Newest' },
  { id: 'dividends', label: 'Dividends Paid' },
];

export interface TokenDirectoryProps {
  readonly className?: string;
}

function renderVaultPill(token: TokenSummary) {
  if (token.vaultMode === 3) {
    return <AssetBadge tag="buyback" size="sm" label="Buyback & Burn" />;
  }
  if (token.vaultMode === 4) {
    return <AssetBadge tag="team" size="sm" label="Team Split" />;
  }
  if (token.vaultMode === 5) {
    return <AssetBadge tag="buyback" size="sm" label="POUR Split" />;
  }
  if (token.vaultMode === 1) {
    return (
      <AssetBadge
        tag="x-claimable"
        size="sm"
        label={token.xHandle ? `@${token.xHandle}` : 'X Vault'}
      />
    );
  }
  if (token.dividendRewardAsset.toLowerCase() !== zeroAddress) {
    return <AssetBadge address={token.dividendRewardAsset} size="sm" />;
  }
  return <span className="text-xs text-ink-muted">—</span>;
}

/** Trending 5-across editorial strip + Pro Table / 4-column Grid markets board with animated filter pills. */
export function TokenDirectory({ className = '' }: TokenDirectoryProps) {
  const [filter, setFilter] = useState<TokenFilter>('all');
  const [sort, setSort] = useState<TokenSort>('trending');
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('grid');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === debouncedQ) return;
    const timer = setTimeout(() => {
      setDebouncedQ(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [searchInput, debouncedQ]);

  const { data: statsResult } = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    retry: false,
  });

  const { data: trendingResult } = useQuery({
    queryKey: pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 5 }),
    queryFn: () => fetchTokens({ filter: 'all', sort: 'trending', limit: 5 }),
    retry: false,
  });

  const activeQuery = {
    filter,
    sort,
    q: debouncedQ.length > 0 ? debouncedQ : undefined,
    limit: PAGE_LIMIT,
  };

  const {
    data,
    isPending,
    isError,
    error,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    refetch,
  } = useInfiniteQuery({
    queryKey: pourQueryKeys.tokensInfinite(activeQuery),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      fetchTokens({
        ...activeQuery,
        cursor: pageParam,
      }),
    getNextPageParam: (lastPage) =>
      lastPage.data.hasMore ? (lastPage.data.nextCursor ?? undefined) : undefined,
  });

  const webConfig = getWebConfig();
  const trendingTokens = trendingResult?.data.items.slice(0, 5) ?? [];
  const rawTokens = data?.pages.flatMap((page) => page.data.items) ?? [];
  const tokens =
    filter === 'cto'
      ? rawTokens.filter((token) => isDeploymentCtoSupported(webConfig, token.deployment))
      : rawTokens;
  const isFiltered = filter !== 'all' || debouncedQ.length > 0;
  const totalListed = statsResult?.data.totalLaunches ?? tokens.length;
  const countLabel = isFiltered
    ? `${tokens.length} matching`
    : `${Math.max(totalListed, tokens.length).toLocaleString('en-US')} listed`;

  function handleResetFilters(): void {
    setFilter('all');
    setSort('trending');
    setSearchInput('');
    setDebouncedQ('');
  }

  return (
    <section
      id="markets"
      aria-label="Token discovery directory"
      className={`min-w-0 space-y-6 ${className}`.trim()}
    >
      {/* Trending 5-across editorial strip (immediately visible above the fold) */}
      {trendingTokens.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
              Trending Now
            </h2>
            <Link
              href="/arena"
              className="inline-flex items-center gap-1 text-xs font-medium text-ink-secondary transition-colors hover:text-ink"
            >
              <span>Daily Leaderboard</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {trendingTokens.map((item, idx) => (
              <Link
                key={item.address}
                href={`/token/${item.address}`}
                className="card-porcelain-interactive group flex flex-col justify-between gap-2.5 rounded-xl p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <TokenAvatar
                      symbol={item.symbol}
                      name={item.name}
                      imageUrl={item.imageUrl}
                      size={32}
                    />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-ink transition-colors group-hover:text-[var(--pour-accent-text)]">
                        {item.name}
                      </p>
                      <p className="font-mono text-[11px] text-ink-muted">${item.symbol}</p>
                    </div>
                  </div>
                  <span className="font-mono text-[10px] font-semibold text-ink-muted">
                    #{idx + 1}
                  </span>
                </div>

                <div className="flex items-end justify-between gap-2">
                  <div>
                    <p className="font-mono text-sm font-bold tabular-nums text-ink">
                      {formatCompactUsd(item.marketCapUsd)}
                    </p>
                    <p className="font-mono text-[10px] tabular-nums text-ink-secondary">
                      Vol {formatCompactUsd(item.volume24hUsd)}
                    </p>
                  </div>
                  <ActivityMeter
                    volume24hUsd={item.volume24hUsd}
                    marketCapUsd={item.marketCapUsd}
                    compact
                    showLabel={false}
                  />
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Main Markets Controls */}
      <div className="space-y-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex items-baseline gap-3">
            <h2 className="font-display text-3xl text-ink">Markets</h2>
            <span className="font-mono text-xs text-ink-muted tabular-nums">
              {countLabel}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full min-w-0 sm:w-72 sm:flex-none">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Search name, ticker, or 0x..."
                aria-label="Search tokens by name, symbol, X handle, or address"
                className="input-porcelain h-9 w-full rounded-lg py-1.5 pr-8 pl-8 text-xs placeholder:text-ink-muted"
              />
              {searchInput.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setDebouncedQ('');
                  }}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-2 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-ink-muted hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="relative inline-flex shrink-0 items-center">
              <ArrowDownUp
                className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-ink-muted"
                aria-hidden="true"
              />
              <select
                value={sort}
                onChange={(event) => setSort(event.target.value as TokenSort)}
                aria-label="Sort tokens"
                className="input-porcelain h-9 cursor-pointer appearance-none rounded-lg pr-8 pl-8 text-xs font-medium"
              >
                {SORT_OPTIONS.map((option) => (
                  <option
                    key={option.id}
                    value={option.id}
                    className="bg-[var(--pour-surface)] text-ink"
                  >
                    {option.label}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-ink-muted"
                aria-hidden="true"
              />
            </div>

            <div
              role="group"
              aria-label="Toggle market view mode"
              className="inline-flex h-9 items-center rounded-lg border border-hairline bg-[var(--pour-surface)] p-0.5"
            >
              <button
                type="button"
                aria-pressed={viewMode === 'grid'}
                onClick={() => setViewMode('grid')}
                aria-label="Grid view"
                className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors ${
                  viewMode === 'grid'
                    ? 'bg-[var(--pour-surface-secondary)] text-ink'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'table'}
                onClick={() => setViewMode('table')}
                aria-label="Table view"
                className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors ${
                  viewMode === 'table'
                    ? 'bg-[var(--pour-surface-secondary)] text-ink'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                <List className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {/* Animated Filter Bar */}
        <div
          role="group"
          aria-label="Filter launches by hard asset or vault mode"
          className="-mx-4 flex items-center gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:mx-0 sm:px-0"
        >
          {FILTER_PILLS.map((pill) => {
            const active = filter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(pill.id)}
                className={`relative isolate z-0 shrink-0 cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  active ? 'text-[var(--pour-canvas)]' : 'text-ink-secondary hover:text-ink'
                }`}
              >
                {active ? (
                  <motion.span
                    layoutId="pour-market-filter-pill"
                    transition={{ type: 'spring', stiffness: 450, damping: 35 }}
                    className="absolute inset-0 -z-10 rounded-full bg-[var(--pour-ink)]"
                  />
                ) : (
                  <span className="absolute inset-0 -z-10 rounded-full border border-hairline bg-[var(--pour-surface)]" />
                )}
                <span>{pill.label}</span>
              </button>
            );
          })}
        </div>

        {/* Directory Body */}
        {isPending ? (
          <div
            aria-label="Loading launches"
            className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          >
            {Array.from({ length: 8 }, (_, index) => (
              <div key={index} className="card-porcelain h-48 animate-pulse rounded-2xl p-4">
                <div className="flex items-center gap-2.5">
                  <div className="h-10 w-10 rounded-xl bg-[var(--pour-surface-secondary)]" />
                  <div className="space-y-2">
                    <div className="h-3.5 w-28 rounded bg-[var(--pour-surface-secondary)]" />
                    <div className="h-3 w-14 rounded bg-[var(--pour-surface-secondary)]" />
                  </div>
                </div>
                <div className="mt-5 h-14 rounded-lg bg-[var(--pour-surface-secondary)]" />
                <div className="mt-4 h-3 w-24 rounded bg-[var(--pour-surface-secondary)]" />
              </div>
            ))}
          </div>
        ) : isError ? (
          <div role="alert" className="card-porcelain rounded-2xl p-8 text-center">
            <p className="text-sm font-semibold text-ink">Live data is unavailable right now.</p>
            <p className="mt-1 text-xs text-ink-secondary">
              {error instanceof Error ? error.message : 'Check your connection and retry.'}
            </p>
            <button
              type="button"
              onClick={() => {
                void refetch();
              }}
              className="btn-porcelain mt-4 inline-flex cursor-pointer items-center rounded-lg px-4 py-2 text-xs"
            >
              Retry
            </button>
          </div>
        ) : tokens.length === 0 ? (
          <div className="card-porcelain flex flex-col items-center rounded-2xl px-6 py-12 text-center">
            <PourMark size={56} title="No matching launches" />
            <h3 className="mt-4 font-display text-2xl text-ink">
              {isFiltered ? 'No markets match your filter' : 'No tokens have launched yet.'}
            </h3>
            <p className="mt-1 max-w-sm text-xs text-ink-secondary">
              Clear your search or switch back to all Elysium markets.
            </p>
            <button
              type="button"
              onClick={handleResetFilters}
              className="btn-editorial-primary mt-5 inline-flex cursor-pointer items-center rounded-lg px-4 py-2 text-xs"
            >
              Reset Filters
            </button>
          </div>
        ) : viewMode === 'table' ? (
          <div className="card-porcelain overflow-hidden rounded-2xl">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-xs">
                <thead className="border-b border-hairline bg-[var(--pour-surface-secondary)] text-[11px] font-medium text-ink-muted uppercase">
                  <tr>
                    <th className="px-4 py-3">Token</th>
                    <th className="px-4 py-3 text-right">Price</th>
                    <th className="px-4 py-3 text-right">Market Cap</th>
                    <th className="px-4 py-3 text-right">24h Vol</th>
                    <th className="px-4 py-3 text-right">Dividends Paid</th>
                    <th className="px-4 py-3">Vault</th>
                    <th className="px-4 py-3 text-right">Activity</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--pour-border)]">
                  {tokens.map((token) => (
                    <tr
                      key={token.address}
                      className="transition-colors hover:bg-[var(--pour-surface-secondary)]/55"
                    >
                      <td className="px-4 py-3">
                        <Link
                          href={`/token/${token.address}`}
                          className="group flex items-center gap-2.5"
                        >
                          <TokenAvatar
                            symbol={token.symbol}
                            name={token.name}
                            imageUrl={token.imageUrl}
                            size={32}
                          />
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-ink group-hover:text-[var(--pour-accent-text)]">
                              {token.name}
                            </p>
                            <p className="font-mono text-[11px] text-ink-muted">
                              ${token.symbol} · {formatBps(token.totalFeeBps)}
                            </p>
                          </div>
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-medium tabular-nums text-ink">
                        {formatUsd(token.priceUsd)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-ink">
                        {formatCompactUsd(token.marketCapUsd)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-ink-secondary">
                        {formatCompactUsd(token.volume24hUsd)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-medium tabular-nums text-[var(--pour-positive)]">
                        {formatUsd(token.totalDividendsUsd)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {renderVaultPill(token)}
                          {token.isCto && (
                            <AssetBadge tag={getCtoBadgeTag(token.ctoOriginAddress)} size="sm" />
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end">
                          <ActivityMeter
                            volume24hUsd={token.volume24hUsd}
                            marketCapUsd={token.marketCapUsd}
                            compact
                            showLabel={false}
                          />
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/token/${token.address}`}
                          className="btn-porcelain inline-flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-medium"
                        >
                          <span>Trade</span>
                          <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div
            data-testid="token-directory-grid"
            className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          >
            {tokens.map((token) => (
              <TokenCard key={token.address} token={token} />
            ))}
          </div>
        )}

        {hasNextPage && (
          <div className="flex justify-center pt-2">
            <button
              type="button"
              disabled={isFetchingNextPage}
              onClick={() => {
                void fetchNextPage();
              }}
              className="btn-porcelain inline-flex cursor-pointer items-center rounded-xl px-5 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isFetchingNextPage ? 'Loading more...' : 'Load More Markets'}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
