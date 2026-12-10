'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowDownUp, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { GoldenGooseMark } from '@/components/brand/GoldenGooseMark';
import { TokenCard } from '@/components/home/TokenCard';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { fetchTokens } from '@/lib/api';
import type { TokenFilter, TokenSort } from '@/lib/schemas';

const PAGE_LIMIT = 12;
const SEARCH_DEBOUNCE_MS = 200;

interface FilterPill {
  readonly id: TokenFilter;
  readonly label: string;
}

const FILTER_PILLS: readonly FilterPill[] = [
  { id: 'all', label: 'All Launches' },
  { id: 'gold', label: 'Gold' },
  { id: 'silver', label: 'Silver' },
  { id: 'spacex', label: 'SpaceX' },
  { id: 'nvda', label: 'NVIDIA' },
  { id: 'tsla', label: 'Tesla' },
  { id: 'khype', label: 'kHYPE' },
  { id: 'x-claimable', label: 'X-Claimable' },
  { id: 'cto', label: 'Montra CTO' },
];

interface SortOption {
  readonly id: TokenSort;
  readonly label: string;
}

const SORT_OPTIONS: readonly SortOption[] = [
  { id: 'trending', label: 'Trending' },
  { id: 'volume24h', label: '24h Volume' },
  { id: 'newest', label: 'Newest' },
  { id: 'marketCap', label: 'Market Cap' },
  { id: 'dividends', label: 'Hard Assets Paid' },
];

export interface TokenDirectoryProps {
  readonly className?: string;
}

/** Searchable, sortable, 9-filter token discovery grid backed by cursor-paginated `useInfiniteQuery`. */
export function TokenDirectory({ className = '' }: TokenDirectoryProps) {
  const [filter, setFilter] = useState<TokenFilter>('all');
  const [sort, setSort] = useState<TokenSort>('trending');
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
    queryKey: pourQueryKeys.tokens(activeQuery),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      fetchTokens({
        ...activeQuery,
        cursor: pageParam,
      }),
    getNextPageParam: (lastPage) =>
      lastPage.data.hasMore ? (lastPage.data.nextCursor ?? undefined) : undefined,
  });

  const tokens = data?.pages.flatMap((page) => page.data.items) ?? [];

  function handleResetFilters(): void {
    setFilter('all');
    setSort('trending');
    setSearchInput('');
    setDebouncedQ('');
  }

  return (
    <section
      aria-label="Token discovery directory"
      className={`min-w-0 space-y-5 ${className}`.trim()}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-extrabold tracking-tight text-[#141210]">
            Discover Launches
          </h2>
          <p className="mt-1 text-sm text-[#6B655D]">
            Filter by hard-asset dividend vault, creator X escrow, or verified Montra CTOs.
          </p>
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <div className="relative min-w-0 sm:w-72">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#6B655D]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search name, $SYMBOL, @handle..."
              aria-label="Search tokens by name, symbol, X handle, or address"
              className="w-full rounded-xl border border-[#EAE2D6] bg-white py-2 pr-8 pl-9 text-sm text-[#141210] placeholder:text-[#6B655D]/70 shadow-2xs transition-colors focus:border-[#F59E0B] focus:outline-none"
            />
            {searchInput.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setDebouncedQ('');
                }}
                aria-label="Clear search"
                className="absolute top-1/2 right-2 inline-flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-[#6B655D] hover:bg-[#FAF7F2] hover:text-[#141210]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="relative inline-flex shrink-0 items-center">
            <ArrowDownUp
              className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[#6B655D]"
              aria-hidden="true"
            />
            <select
              value={sort}
              onChange={(event) => setSort(event.target.value as TokenSort)}
              aria-label="Sort tokens"
              className="w-full cursor-pointer appearance-none rounded-xl border border-[#EAE2D6] bg-white py-2 pr-8 pl-8 text-sm font-semibold text-[#141210] shadow-2xs transition-colors hover:border-[#D9CEBC] focus:border-[#F59E0B] focus:outline-none sm:w-auto"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <div
        role="group"
        aria-label="Filter launches by hard asset or vault mode"
        className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0"
      >
        {FILTER_PILLS.map((pill) => {
          const active = filter === pill.id;
          return (
            <button
              key={pill.id}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(pill.id)}
              className={`shrink-0 cursor-pointer rounded-full border px-3.5 py-1.5 text-xs font-bold whitespace-nowrap transition-all ${
                active
                  ? 'border-[#141210] bg-[#141210] text-white shadow-xs'
                  : 'border-[#EAE2D6] bg-white text-[#6B655D] hover:border-[#D9CEBC] hover:bg-[#FAF7F2] hover:text-[#141210]'
              }`}
            >
              {pill.label}
            </button>
          );
        })}
      </div>

      {isPending ? (
        <div
          aria-label="Loading launches"
          className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
        >
          {Array.from({ length: 6 }, (_, index) => (
            <div
              key={index}
              className="card-porcelain h-64 animate-pulse rounded-2xl p-5"
            >
              <div className="flex items-center gap-3">
                <div className="h-11 w-11 rounded-2xl bg-[#F4EFE6]" />
                <div className="space-y-2">
                  <div className="h-4 w-32 rounded-md bg-[#F4EFE6]" />
                  <div className="h-3 w-16 rounded-md bg-[#F4EFE6]" />
                </div>
              </div>
              <div className="mt-6 h-24 rounded-xl bg-[#FAF7F2]" />
              <div className="mt-4 h-3 w-28 rounded-md bg-[#F4EFE6]" />
            </div>
          ))}
        </div>
      ) : isError ? (
        <div className="card-porcelain rounded-3xl p-8 text-center">
          <p className="font-display text-base font-bold text-[#141210]">
            Unable to load token launches
          </p>
          <p className="mt-1 text-sm text-[#6B655D]">
            {error instanceof Error ? error.message : 'Please check your connection and retry.'}
          </p>
          <button
            type="button"
            onClick={() => {
              void refetch();
            }}
            className="btn-porcelain mt-4 inline-flex cursor-pointer items-center rounded-xl px-4 py-2 text-sm"
          >
            Retry
          </button>
        </div>
      ) : tokens.length === 0 ? (
        <div className="card-porcelain flex flex-col items-center rounded-3xl px-6 py-12 text-center">
          <GoldenGooseMark size={64} title="No matching launches" />
          <h3 className="mt-4 font-display text-lg font-extrabold text-[#141210]">
            No launches match these filters
          </h3>
          <p className="mt-1 max-w-md text-sm text-[#6B655D]">
            Try clearing your search query or switching back to all hard-asset dividend vaults.
          </p>
          <button
            type="button"
            onClick={handleResetFilters}
            className="btn-molten mt-5 inline-flex cursor-pointer items-center rounded-xl px-5 py-2.5 text-sm"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <>
          <div
            data-testid="token-directory-grid"
            className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
          >
            {tokens.map((token) => (
              <TokenCard key={token.address} token={token} />
            ))}
          </div>

          {hasNextPage && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                disabled={isFetchingNextPage}
                onClick={() => {
                  void fetchNextPage();
                }}
                className="btn-porcelain inline-flex cursor-pointer items-center rounded-2xl px-6 py-2.5 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isFetchingNextPage ? 'Loading more...' : 'Load More'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
