'use client';

import { ELYSIUM_ADDRESSES, HARD_ASSET_CATALOG } from '@pour/shared';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { MarketListHeader, MarketTokenRow } from '@/components/markets/MarketTokenRow';
import { FreshnessPill } from '@/components/ui/FreshnessPill';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useOnChainHypeUsdSlot0, useProtocolSnapshot } from '@/hooks/usePourLens';
import { fetchStats, fetchTokens } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { formatHypeFromWei, formatUsd } from '@/lib/format';
import { resolveEffectiveLiveHypeUsd } from '@/lib/lens';
import { formatPriceAge } from '@/lib/pool';
import type { TokenSummary } from '@/lib/schemas';
import type { WsConnectionStatus } from '@/lib/ws';

export type MarketsFilterId = 'all' | 'kntq' | 'gold' | 'bitcoin' | 'stocks' | 'ether' | 'x' | 'burn';
export type MarketsSortId = 'trend' | 'new' | 'mc' | 'vol' | 'paid';

const MARKETS_FILTERS: ReadonlyArray<{ readonly id: MarketsFilterId; readonly label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'kntq', label: 'KNTQ' },
  { id: 'bitcoin', label: 'Bitcoin' },
  { id: 'stocks', label: 'Stocks' },
  { id: 'x', label: 'X accounts' },
  { id: 'burn', label: 'Burn' },
];

const MARKETS_SORTS: ReadonlyArray<{ readonly id: MarketsSortId; readonly label: string }> = [
  { id: 'trend', label: 'Trending' },
  { id: 'new', label: 'Newest' },
  { id: 'mc', label: 'Market cap' },
  { id: 'vol', label: '24h volume' },
  { id: 'paid', label: 'Paid to holders' },
];

const STOCK_ADDRESSES = new Set<string>(
  HARD_ASSET_CATALOG.filter(
    (asset) => asset.category === 'equity' || asset.category === 'preipo',
  ).map((asset) => asset.address.toLowerCase()),
);

const GOLD_ADDRESSES = new Set<string>([
  ELYSIUM_ADDRESSES.XAUT0.toLowerCase(),
  ...HARD_ASSET_CATALOG.filter(
    (asset) => asset.category === 'metal' && /gold|xaut|gld/i.test(asset.symbol),
  ).map((asset) => asset.address.toLowerCase()),
]);

const KNTQ_ADDRESS = ELYSIUM_ADDRESSES.KNTQ.toLowerCase();
const BITCOIN_ADDRESS = ELYSIUM_ADDRESSES.UBTC.toLowerCase();
const ETHER_ADDRESS = ELYSIUM_ADDRESSES.UETH.toLowerCase();

const CAT_BODY_PATH =
  'M50 90 C29 90 14 78 14 59 C14 51 16 45 19 40 L22 9 L45 27 C47 26.6 48.5 26.5 50 26.5 C51.5 26.5 53 26.6 55 27 L78 9 L81 40 C84 45 86 51 86 59 C86 78 71 90 50 90 Z';

function formatStatMoney(raw: string): string {
  const num = Number.parseFloat(raw);
  if (!Number.isFinite(num) || num <= 0) return '$0';
  if (num >= 1_000_000) return `$${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `$${(num / 1_000).toFixed(num >= 100_000 ? 0 : 1)}K`;
  return `$${num.toFixed(0)}`;
}

/** Applies the markets filter semantics (KNTQ, Gold, Bitcoin, Ether, Stocks, X accounts, Burn). */
export function matchesMarketsFilter(token: TokenSummary, filter: MarketsFilterId): boolean {
  if (filter === 'all') return true;
  if (filter === 'x') return token.vaultMode === 1 || token.vaultMode === 2;
  if (filter === 'burn') return token.vaultMode === 3 || token.vaultMode === 5;
  const reward = token.dividendRewardAsset.toLowerCase();
  const isDividendMode = token.vaultMode === 0 || token.vaultMode === 2 || token.vaultMode === 5;
  if (!isDividendMode) return false;
  if (filter === 'kntq') return reward === KNTQ_ADDRESS;
  if (filter === 'gold') return GOLD_ADDRESSES.has(reward);
  if (filter === 'bitcoin') return reward === BITCOIN_ADDRESS;
  if (filter === 'ether') return reward === ETHER_ADDRESS;
  if (filter === 'stocks') return STOCK_ADDRESSES.has(reward);
  return true;
}

function sortMarketsTokens(tokens: readonly TokenSummary[], sort: MarketsSortId): TokenSummary[] {
  const copy = [...tokens];
  const score = (t: TokenSummary): number => {
    const vol = Number.parseFloat(t.volume24hUsd) || 0;
    const mc = Number.parseFloat(t.marketCapUsd) || 0;
    const paid = Number.parseFloat(t.totalDividendsUsd) || 0;
    switch (sort) {
      case 'new':
        return t.launchedAt;
      case 'mc':
        return mc;
      case 'vol':
        return vol;
      case 'paid':
        return paid;
      case 'trend':
      default:
        return vol * 1.15 + paid * 0.5;
    }
  };
  return copy.sort((a, b) => score(b) - score(a));
}

export const LIVE_DATA_FRESH_WINDOW_MS = 15_000;

function formatElapsedAge(ageMs: number): string {
  const sec = Math.max(1, Math.floor(ageMs / 1_000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

export interface LiveStatusPillProps {
  readonly status: WsConnectionStatus | 'disabled';
  readonly lastDataAtMs?: number | null;
  readonly nowMs?: number;
  readonly isLoading?: boolean;
  readonly onRetry?: () => void;
}

/** Honest stream badge: "Connecting" on initial load, "Live" while connected with data <=15s, else "Delayed". */
export function LiveStatusPill({
  status,
  lastDataAtMs,
  nowMs,
  isLoading = false,
  onRetry,
}: LiveStatusPillProps) {
  const [tickMs, setTickMs] = useState<number | null>(() => nowMs ?? null);

  useEffect(() => {
    if (nowMs !== undefined) {
      setTickMs(nowMs);
      return;
    }
    setTickMs(Date.now());
    if (lastDataAtMs === undefined) return;
    const timer = window.setInterval(() => {
      setTickMs(Date.now());
    }, 1_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [lastDataAtMs, nowMs]);

  const effectiveNowMs = nowMs ?? tickMs;
  const ageMs =
    typeof lastDataAtMs === 'number' && lastDataAtMs > 0 && effectiveNowMs !== null
      ? Math.max(0, effectiveNowMs - lastDataAtMs)
      : null;

  const isFresh =
    status === 'connected' &&
    (lastDataAtMs === undefined || (ageMs !== null && ageMs <= LIVE_DATA_FRESH_WINDOW_MS));

  if (isLoading) {
    return (
      <span className="pour-livepill" data-live-state="connecting" role="status">
        <i aria-hidden="true" />
        <span>Connecting</span>
      </span>
    );
  }

  if (isFresh) {
    return (
      <span className="pour-livepill" data-live-state="live" role="status">
        <i aria-hidden="true" />
        <span>Live</span>
      </span>
    );
  }

  if (status === 'connected' || status === 'reconnecting' || status === 'connecting') {
    const detail =
      ageMs !== null
        ? formatElapsedAge(ageMs)
        : status === 'reconnecting'
          ? 'reconnecting'
          : 'waiting';
    return (
      <span className="pour-livepill pour-livepill-delayed" data-live-state="delayed" role="status">
        <i aria-hidden="true" />
        <span>Delayed · {detail}</span>
        {onRetry && status !== 'connecting' && (
          <button
            type="button"
            onClick={onRetry}
            className="ml-1.5 cursor-pointer font-semibold underline hover:text-[var(--ink)]"
          >
            Retry
          </button>
        )}
      </span>
    );
  }

  return (
    <span
      className={`pour-livepill ${ageMs !== null ? 'pour-livepill-delayed' : 'pour-livepill-offline'}`}
      data-live-state={ageMs !== null ? 'delayed' : 'offline'}
      role="status"
    >
      <i aria-hidden="true" />
      <span>{ageMs !== null ? `Delayed · ${formatElapsedAge(ageMs)}` : 'Live feed unavailable'}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="ml-1.5 cursor-pointer font-semibold underline hover:text-[var(--ink)]"
        >
          Retry
        </button>
      )}
    </span>
  );
}

/** Full /markets directory with live stats, debounced search, filter chips, 5 sorts, WS live pill, and in-place row patching. */
export function MarketsDirectory() {
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const webConfig = getWebConfig();
  const { connected, status, lastDataAtMs: wsLastDataAtMs } = useLiveStream({
    subscribeArena: true,
    subscribeTrades: true,
  });

  const [filter, setFilter] = useState<MarketsFilterId>('all');
  const [sort, setSort] = useState<MarketsSortId>('trend');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [nowSeconds, setNowSeconds] = useState<number>(0);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed.length === 0) {
      setDebouncedSearch('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearch(trimmed);
    }, 200);
    return () => {
      window.clearTimeout(timer);
    };
  }, [searchInput]);

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? (connected ? 20_000 : 15_000) : false,
    refetchIntervalInBackground: false,
  });

  const apiSort =
    sort === 'new'
      ? 'newest'
      : sort === 'vol'
        ? 'volume24h'
        : sort === 'mc'
          ? 'marketCap'
          : sort === 'paid'
            ? 'dividends'
            : 'trending';

  const searchParam = debouncedSearch.length > 0 ? debouncedSearch : undefined;
  const tokensQuery = useInfiniteQuery({
    queryKey: pourQueryKeys.tokensInfinite({
      filter: 'all',
      sort: apiSort,
      limit: 24,
      ...(searchParam ? { q: searchParam } : {}),
    }),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      fetchTokens({
        filter: 'all',
        sort: apiSort,
        limit: 24,
        q: searchParam,
        cursor: pageParam,
      }),
    getNextPageParam: (lastPage) =>
      lastPage.data.hasMore ? (lastPage.data.nextCursor ?? undefined) : undefined,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? (connected ? 20_000 : 15_000) : false,
    refetchIntervalInBackground: false,
  });

  const lastDataAtMs =
    Math.max(
      wsLastDataAtMs ?? 0,
      !tokensQuery.isError && tokensQuery.dataUpdatedAt > 0 ? tokensQuery.dataUpdatedAt : 0,
      !statsQuery.isError && statsQuery.dataUpdatedAt > 0 ? statsQuery.dataUpdatedAt : 0,
    ) || null;

  const stats = statsQuery.data?.data ?? null;
  const needsMarketChainFallback = !webConfig.apiUrl || statsQuery.isError;
  const { snapshot: protocolSnapshot } = useProtocolSnapshot(needsMarketChainFallback);
  const { sqrtPriceX96: onChainSqrtPriceX96 } = useOnChainHypeUsdSlot0(needsMarketChainFallback);
  const effectiveNow = nowSeconds > 0 ? nowSeconds : Math.floor(Date.now() / 1000);
  const livePrice = resolveEffectiveLiveHypeUsd({
    stats,
    onChainSqrtPriceX96,
    nowSeconds: effectiveNow,
  });
  const priceAge = formatPriceAge(livePrice.ageSeconds);
  const totalLaunches = protocolSnapshot
    ? Number(protocolSnapshot.totalLaunches)
    : (stats?.totalLaunches ?? null);
  const arenaPotHype = protocolSnapshot
    ? protocolSnapshot.currentEpochPot.toString()
    : (stats?.dailyPotHype ?? null);

  useEffect(() => {
    if (!mounted) return;
    const tick = (): void => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    };
    tick();
    const timer = window.setInterval(tick, 30_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [mounted]);

  const allTokens = useMemo(() => {
    const pages = tokensQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const list: TokenSummary[] = [];
    for (const page of pages) {
      for (const item of page.data.items) {
        const key = item.address.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        list.push(item);
      }
    }
    return list;
  }, [tokensQuery.data]);

  const filteredTokens = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    const matching = allTokens.filter((token) => {
      if (!matchesMarketsFilter(token, filter)) return false;
      if (!q) return true;
      return (
        token.name.toLowerCase().includes(q) ||
        token.symbol.toLowerCase().includes(q) ||
        token.address.toLowerCase().includes(q)
      );
    });
    return sortMarketsTokens(matching, sort);
  }, [allTokens, filter, searchInput, sort]);

  return (
    <div className="pour-page">
      <div className="pour-wrap">
        <div className="pour-ph">
          <h1>Markets</h1>
          <p>
            Every token launched on Pour, updating as trades land. Click one to trade it or claim
            what&apos;s inside.
          </p>
        </div>

        <div className="pour-stats" aria-label="Protocol market metrics">
          <div className="pour-stat">
            <span>24h volume</span>
            <b>{stats ? formatStatMoney(stats.totalVolume24hUsd) : '—'}</b>
          </div>
          <div className="pour-stat">
            <span>Tokens launched</span>
            <b>{totalLaunches !== null ? totalLaunches.toLocaleString('en-US') : '—'}</b>
          </div>
          <div className="pour-stat">
            <span>Paid to holders</span>
            <b>{stats ? formatStatMoney(stats.totalDividendsPaidUsd) : '—'}</b>
          </div>
          <div className="pour-stat">
            <span>Arena pot</span>
            <b>{arenaPotHype !== null ? `${formatHypeFromWei(arenaPotHype, 1)} HYPE` : '—'}</b>
          </div>
        </div>

        <div className="pour-tools">
          <label className="sr-only" htmlFor="markets-search">
            Search tokens
          </label>
          <input
            id="markets-search"
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Search name or ticker"
          />

          <div className="pour-filters" role="group" aria-label="Filter markets">
            {MARKETS_FILTERS.map((item) => {
              const active = filter === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(item.id)}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <label className="sr-only" htmlFor="markets-sort">
            Sort by
          </label>
          <div className="relative inline-flex items-center">
            <select
              id="markets-sort"
              aria-label="Sort by"
              value={sort}
              onChange={(event) => setSort(event.target.value as MarketsSortId)}
              className="appearance-none bg-none"
            >
              {MARKETS_SORTS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute right-3.5 h-3.5 w-3.5 text-[var(--ink2)]"
            />
          </div>
        </div>

        <div className="mt-3 flex min-h-[30px] flex-wrap items-center gap-3">
          {stats ? (
            <FreshnessPill state={stats.freshnessState} indexedBlock={stats.indexedBlock} />
          ) : statsQuery.isError ? (
            <FreshnessPill state="stale" />
          ) : null}
          <LiveStatusPill
            status={tokensQuery.isError ? 'closed' : status}
            lastDataAtMs={lastDataAtMs}
            isLoading={
              !tokensQuery.isError &&
              !statsQuery.isError &&
              (!mounted || (tokensQuery.isPending && statsQuery.isPending))
            }
            onRetry={() => {
              void tokensQuery.refetch();
              void statsQuery.refetch();
            }}
          />
          {(stats || livePrice.isFresh) && (
            <span
              data-testid="live-hype-price"
              className="pour-mono text-xs font-medium text-[var(--ink2)]"
            >
              HYPE {livePrice.isFresh && livePrice.priceUsd !== null ? formatUsd(livePrice.priceUsd, 2) : '—'}
              {livePrice.isFresh && priceAge ? ` · ${priceAge}` : ''}
            </span>
          )}
        </div>

        <div className="pour-list min-h-[540px]" data-testid="markets-list">
          {tokensQuery.isPending ? (
            <div data-testid="markets-loading" aria-label="Loading markets" className="space-y-3 py-6">
              {Array.from({ length: 4 }, (_, idx) => (
                <div
                  key={idx}
                  className="h-14 animate-pulse rounded-xl bg-[var(--pour-surface-secondary)]"
                />
              ))}
            </div>
          ) : tokensQuery.isError ? (
            <div role="alert" data-testid="markets-error" className="pour-empty">
              <p>Live data is unavailable right now.</p>
              <button
                type="button"
                onClick={() => {
                  void tokensQuery.refetch();
                  void statsQuery.refetch();
                }}
                className="pour-btn pour-btn-sm mt-4"
              >
                Retry
              </button>
            </div>
          ) : filteredTokens.length > 0 ? (
            <>
              <MarketListHeader />
              {filteredTokens.map((token) => (
                <MarketTokenRow
                  key={token.address}
                  token={token}
                  nowSeconds={nowSeconds}
                  livePrice={stats || livePrice.isFresh ? livePrice : undefined}
                />
              ))}
            </>
          ) : (
            <div className="pour-empty" data-testid="markets-empty">
              <svg viewBox="0 0 100 100" role="img" aria-label="Sleeping Pour cat">
                <path d={CAT_BODY_PATH} fill="var(--sand)" />
                <g stroke="var(--ink)" strokeWidth="5" strokeLinecap="round">
                  <path d="M30 57 H42" />
                  <path d="M58 57 H70" />
                </g>
                <path d="M45.5 66 H54.5 L50 71.5 Z" fill="var(--ink)" />
              </svg>
              <p>
                {allTokens.length === 0 && filter === 'all' && searchInput.trim().length === 0
                  ? 'No tokens have launched yet.'
                  : 'No tokens match that yet.'}
              </p>
            </div>
          )}
        </div>

        {tokensQuery.hasNextPage && (
          <div className="mt-8 flex justify-center">
            <button
              type="button"
              disabled={tokensQuery.isFetchingNextPage}
              onClick={() => {
                void tokensQuery.fetchNextPage();
              }}
              className="pour-btn pour-btn-sm"
            >
              {tokensQuery.isFetchingNextPage ? 'Loading more…' : 'Load more'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
