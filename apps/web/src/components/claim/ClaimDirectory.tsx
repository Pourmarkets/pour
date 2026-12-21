'use client';

import { POUR_LENS_ABI, UnclaimedXVaultSchema, type UnclaimedXVault } from '@pour/shared';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Clock, Search, ShieldCheck, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { type Hex, getAddress, zeroAddress } from 'viem';
import { useReadContract, useReadContracts } from 'wagmi';
import { PourMark } from '@/components/brand/PourMark';
import { UnclaimedVaultCard } from '@/components/claim/UnclaimedVaultCard';
import {
  type OAuthCallbackParams,
  PENDING_X_CLAIM_STORAGE_KEY,
  XClaimModal,
} from '@/components/claim/XClaimModal';
import { SegmentedPill } from '@/components/motion/MotionPrimitives';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useOnChainHypeUsdSlot0 } from '@/hooks/usePourLens';
import { fetchStats, fetchUnclaimedXVaults } from '@/lib/api';
import { getWebConfig, resolveWebDeployment } from '@/lib/config';
import { formatUsd } from '@/lib/format';
import {
  type PourLensXVaultOverview,
  mergeXVaultsWithLens,
  resolveEffectiveLiveHypeUsd,
} from '@/lib/lens';
import { formatPriceAge } from '@/lib/pool';

type ClaimSort = 'amount' | 'expiring';

const PAGE_LIMIT = 12;
const SEARCH_DEBOUNCE_MS = 200;

interface RestoredPendingClaim {
  readonly vault: UnclaimedXVault;
  readonly recipient: string | null;
}

function readPendingVaultFromStorage(expectedState: string): RestoredPendingClaim | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_X_CLAIM_STORAGE_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(PENDING_X_CLAIM_STORAGE_KEY);
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('state' in parsed) ||
      !('vault' in parsed) ||
      (parsed as { state?: unknown }).state !== expectedState
    ) {
      return null;
    }
    const validated = UnclaimedXVaultSchema.safeParse((parsed as { vault?: unknown }).vault);
    if (!validated.success) return null;
    const rawRecipient = (parsed as { recipient?: unknown }).recipient;
    return {
      vault: validated.data,
      recipient: typeof rawRecipient === 'string' && rawRecipient.length > 0 ? rawRecipient : null,
    };
  } catch {
    return null;
  }
}

export interface ClaimDirectoryProps {
  readonly className?: string;
}

/** Unclaimed X-handle escrow directory with 60-day expiry filtering, cursor pagination, and OAuth callback claim modal. */
export function ClaimDirectory({ className = '' }: ClaimDirectoryProps) {
  const mounted = useMounted();
  useLiveStream({ subscribeArena: false, subscribeClaims: true });
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [sort, setSort] = useState<ClaimSort>('amount');
  const [includeExpired, setIncludeExpired] = useState(false);

  const [selectedVault, setSelectedVault] = useState<UnclaimedXVault | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [oauthCallback, setOauthCallback] = useState<OAuthCallbackParams | null>(null);
  const [oauthAlert, setOauthAlert] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === debouncedQ) return;
    const timer = setTimeout(() => {
      setDebouncedQ(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [debouncedQ, searchInput]);

  useEffect(() => {
    if (!mounted || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code')?.trim() ?? '';
    const state = params.get('state')?.trim() ?? '';
    if (code.length === 0 || state.length === 0) return;

    params.delete('code');
    params.delete('state');
    const cleanSearch = params.toString();
    const nextUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}`;
    window.history.replaceState({}, '', nextUrl);

    const restored = readPendingVaultFromStorage(state);
    if (!restored) {
      // Reject unsolicited or mismatched OAuth callbacks (Login CSRF protection).
      setOauthAlert(
        'X sign-in session was missing or expired. Select your vault below and start sign-in again from this browser tab.',
      );
      return;
    }

    setOauthAlert(null);
    setOauthCallback({
      code,
      state,
      expectedRecipient: restored.recipient ?? undefined,
    });
    setSelectedVault(restored.vault);
    setModalOpen(true);
  }, [mounted]);

  const isVisible = useDocumentVisible();
  const webConfig = getWebConfig();

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 20_000 : false,
    refetchIntervalInBackground: false,
  });

  const stats = statsQuery.data?.data ?? null;
  const needsPriceChainFallback = !webConfig.apiUrl || statsQuery.isError;
  const { sqrtPriceX96: onChainSqrtPriceX96 } = useOnChainHypeUsdSlot0(needsPriceChainFallback);
  const livePrice = resolveEffectiveLiveHypeUsd({
    stats,
    onChainSqrtPriceX96,
  });
  const priceAge = formatPriceAge(livePrice.ageSeconds);

  const activeQuery = {
    q: debouncedQ.length > 0 ? debouncedQ : undefined,
    sort,
    includeExpired,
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
    queryKey: pourQueryKeys.unclaimedX(activeQuery),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      fetchUnclaimedXVaults({
        ...activeQuery,
        cursor: pageParam,
      }),
    getNextPageParam: (lastPage) =>
      lastPage.data.hasMore ? (lastPage.data.nextCursor ?? undefined) : undefined,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 20_000 : false,
    refetchIntervalInBackground: false,
  });

  const rawVaults = useMemo(
    () => data?.pages.flatMap((page) => page.data.items) ?? [],
    [data],
  );

  const isMultiDeployment = webConfig.deployments.length > 1;
  const pourLensAddress = webConfig.contracts.pourLens;
  const lensReady = pourLensAddress !== zeroAddress;
  const lensVaultQueries = useMemo(
    () =>
      rawVaults.map((v) => ({
        token: getAddress(v.token),
        handleHash: v.handleHash as Hex,
        quoteAsset: getAddress(v.quoteAsset),
      })),
    [rawVaults],
  );

  const { data: singleLensVaultsData } = useReadContract({
    address: pourLensAddress,
    abi: POUR_LENS_ABI,
    functionName: 'getXVaultsOverview',
    args: [lensVaultQueries],
    chainId: webConfig.chainId,
    query: {
      enabled: !isMultiDeployment && mounted && lensReady && lensVaultQueries.length > 0,
      placeholderData: keepPreviousData,
    },
  });

  const multiVaultContracts = useMemo(() => {
    if (!isMultiDeployment || rawVaults.length === 0) return [];
    const grouped = new Map<
      string,
      {
        readonly pourLens: `0x${string}`;
        readonly queries: Array<{
          readonly token: `0x${string}`;
          readonly handleHash: Hex;
          readonly quoteAsset: `0x${string}`;
        }>;
      }
    >();
    for (const v of rawVaults) {
      const dep = resolveWebDeployment(webConfig, v.deployment);
      if (dep.contracts.pourLens === zeroAddress) continue;
      const existing = grouped.get(dep.id);
      const item = {
        token: getAddress(v.token),
        handleHash: v.handleHash as Hex,
        quoteAsset: getAddress(v.quoteAsset),
      };
      if (existing) {
        existing.queries.push(item);
      } else {
        grouped.set(dep.id, { pourLens: dep.contracts.pourLens, queries: [item] });
      }
    }
    return [...grouped.values()].map((entry) => ({
      address: entry.pourLens,
      abi: POUR_LENS_ABI,
      functionName: 'getXVaultsOverview' as const,
      args: [entry.queries] as const,
      chainId: webConfig.chainId,
    }));
  }, [isMultiDeployment, rawVaults, webConfig]);

  const { data: multiLensVaultsRaw } = useReadContracts({
    contracts: multiVaultContracts as never,
    query: {
      enabled: isMultiDeployment && mounted && multiVaultContracts.length > 0,
      placeholderData: keepPreviousData,
    },
  });

  const lensVaultsData = useMemo(() => {
    if (!isMultiDeployment) {
      return singleLensVaultsData as readonly PourLensXVaultOverview[] | undefined;
    }
    const batch = multiLensVaultsRaw as
      | readonly { readonly status?: string; readonly result?: unknown }[]
      | undefined;
    if (!batch || batch.length === 0) return undefined;
    const merged: PourLensXVaultOverview[] = [];
    for (const entry of batch) {
      if (entry?.status === 'success' && Array.isArray(entry.result)) {
        merged.push(...(entry.result as readonly PourLensXVaultOverview[]));
      }
    }
    return merged;
  }, [isMultiDeployment, multiLensVaultsRaw, singleLensVaultsData]);

  const vaults = useMemo(
    () =>
      mergeXVaultsWithLens({
        indexerVaults: rawVaults,
        lensOverviews: lensVaultsData,
        livePrice,
      }),
    [lensVaultsData, livePrice, rawVaults],
  );

  const handleOpenClaimModal = useCallback((vault: UnclaimedXVault): void => {
    setOauthAlert(null);
    setSelectedVault(vault);
    setModalOpen(true);
  }, []);

  const handleCloseModal = useCallback((): void => {
    setModalOpen(false);
  }, []);

  const handleClearCallback = useCallback((): void => {
    setOauthCallback(null);
  }, []);

  function handleResetFilters(): void {
    setSearchInput('');
    setDebouncedQ('');
    setSort('amount');
    setIncludeExpired(false);
  }

  return (
    <div className={`min-w-0 space-y-8 ${className}`.trim()}>
      <header className="pour-ph">
        <div>
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border-[1.5px] border-[var(--line)] bg-[var(--raise)] px-3 py-1 text-xs font-semibold text-[var(--ink2)]">
            <Sparkles className="h-3.5 w-3.5 text-[var(--m1)]" aria-hidden="true" />
            <span>60-Day X Creator Fee Vault</span>
          </div>
          <h1>Unclaimed X-Handle Fee Vaults</h1>
        </div>
        <p>
          Creators earn swap fees on tokens launched for their X handle before connecting a wallet.
          Sign in with X once to link your payout wallet, or claim directly on-chain.
        </p>
      </header>

      <section
        aria-label="Unclaimed X-Handle Fee Vaults overview"
        className="pour-card-lg flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-7"
      >
        <div>
          <p className="font-mono text-xs font-semibold tracking-wider text-[var(--ink2)] uppercase">
            Total Unclaimed X Fees
          </p>
          <p className="mt-1 font-display text-3xl font-extrabold tabular-nums text-[var(--ink)] sm:text-4xl">
            {stats && livePrice.isFresh ? formatUsd(stats.totalUnclaimedXUsd) : '—'}
          </p>
          {(stats || livePrice.isFresh) && (
            <p
              data-testid="live-hype-price"
              className="mt-1 font-mono text-[11px] font-medium text-[var(--ink2)]"
            >
              HYPE {livePrice.isFresh && livePrice.priceUsd !== null ? formatUsd(livePrice.priceUsd, 2) : '—'}
              {livePrice.isFresh && priceAge ? ` · ${priceAge}` : ''}
            </p>
          )}
        </div>
        <p className="flex items-center gap-2 text-sm font-medium text-[var(--ink2)]">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--up)]" aria-hidden="true" />
          <span>Unclaimed balances sweep to token buyback after 60 days</span>
        </p>
      </section>

      {oauthAlert && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs font-medium text-[var(--pour-accent-text)]"
        >
          <span>{oauthAlert}</span>
          <button
            type="button"
            onClick={() => setOauthAlert(null)}
            aria-label="Dismiss X sign-in alert"
            className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-[var(--pour-surface)]/70"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      <section aria-label="Search and filter X vaults" className="space-y-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative min-w-0 flex-1 lg:max-w-md">
            <Search
              className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-ink-secondary"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search @handle, $SYMBOL, or token 0x..."
              aria-label="Search X fee vaults by handle, token symbol, or address"
              className="input-porcelain w-full rounded-xl py-2.5 pr-9 pl-10 text-sm placeholder:text-ink-muted"
            />
            {searchInput.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setDebouncedQ('');
                }}
                aria-label="Clear search"
                className="absolute top-1/2 right-2.5 inline-flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-ink-secondary hover:bg-[var(--pour-surface-secondary)]/65 hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <SegmentedPill<ClaimSort>
              layoutId="pour-claim-sort-pill"
              ariaLabel="Sort X vaults"
              value={sort}
              onChange={setSort}
              options={[
                { value: 'amount', label: 'Largest First' },
                {
                  value: 'expiring',
                  label: (
                    <>
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Expiring Soon</span>
                    </>
                  ),
                },
              ]}
            />

            <button
              type="button"
              role="switch"
              aria-checked={includeExpired}
              onClick={() => setIncludeExpired((prev) => !prev)}
              className={`inline-flex cursor-pointer items-center gap-2 rounded-full border-[1.5px] px-4 py-2 text-xs font-bold transition-colors ${
                includeExpired
                  ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--paper)]'
                  : 'border-[var(--line)] bg-[var(--raise)] text-[var(--ink2)] hover:text-[var(--ink)]'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  includeExpired ? 'bg-[var(--m1)]' : 'bg-[var(--line)]'
                }`}
                aria-hidden="true"
              />
              <span>Include Expired</span>
            </button>
          </div>
        </div>

        {isPending ? (
          <div
            aria-label="Loading unclaimed X vaults"
            className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
          >
            {Array.from({ length: 3 }, (_, idx) => (
              <div key={idx} className="card-porcelain h-64 animate-pulse rounded-2xl p-5">
                <div className="h-5 w-36 rounded-md bg-[var(--pour-surface-secondary)]" />
                <div className="mt-6 h-20 rounded-2xl bg-[var(--pour-surface-secondary)]/65" />
                <div className="mt-6 h-9 rounded-xl bg-[var(--pour-surface-secondary)]" />
              </div>
            ))}
          </div>
        ) : isError ? (
          <div role="alert" className="card-porcelain rounded-2xl p-8 text-center">
            <p className="font-display text-base font-bold text-ink">
              Live data is unavailable right now.
            </p>
            <p className="mt-1 text-sm text-ink-secondary">
              {error instanceof Error ? error.message : 'Please retry in a moment.'}
            </p>
            <button
              type="button"
              onClick={() => {
                void refetch();
                void statsQuery.refetch();
              }}
              className="btn-porcelain mt-4 inline-flex cursor-pointer items-center rounded-xl px-4 py-2 text-sm"
            >
              Retry
            </button>
          </div>
        ) : vaults.length === 0 ? (
          <div className="pour-card-lg flex flex-col items-center px-6 py-12 text-center">
            <PourMark size={64} title="No matching X vaults" />
            <h2 className="mt-4 font-display text-2xl text-[var(--ink)]">
              {debouncedQ.length > 0
                ? 'No unclaimed X vaults match your search'
                : 'No unclaimed X vaults yet.'}
            </h2>
            <p className="mt-1 max-w-md text-sm text-[var(--ink2)]">
              Try searching a different X handle or toggling expired vaults into view.
            </p>
            <button
              type="button"
              onClick={handleResetFilters}
              className="pour-btn pour-btn-solid mt-5"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <>
            <div
              data-testid="claim-vault-grid"
              className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
            >
              {vaults.map((vault) => (
                <UnclaimedVaultCard
                  key={`${vault.handleHash}-${vault.token}-${vault.quoteAsset}`}
                  vault={vault}
                  livePrice={livePrice}
                  onOpenClaimModal={handleOpenClaimModal}
                />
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

      <XClaimModal
        open={modalOpen}
        vault={selectedVault}
        livePrice={livePrice}
        oauthCallback={oauthCallback}
        onSelectVaultByHandleHash={(handleHash) => {
          const match = vaults.find(
            (item) =>
              !item.expired &&
              item.boundWallet === null &&
              item.handleHash.toLowerCase() === handleHash.toLowerCase(),
          );
          if (match) {
            setSelectedVault(match);
          }
        }}
        onClearCallback={handleClearCallback}
        onClose={handleCloseModal}
      />
    </div>
  );
}
