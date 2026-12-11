'use client';

import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { getAddress, isAddress } from 'viem';
import { getWebConfig } from '@/lib/config';
import type {
  PreviewCandlesQuery,
  PreviewTokensQuery,
  PreviewUnclaimedQuery,
} from '@/lib/previewData';
import type { TokenSummary } from '@/lib/schemas';
import { PourWsClient, type WsConnectionStatus, type WsConstructor } from '@/lib/ws';
import { useMounted } from './useMounted';

interface TokenCursorPage {
  readonly items: readonly TokenSummary[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly limit: number;
}

interface TokenPageResult {
  readonly data: TokenCursorPage;
  readonly isPreview: boolean;
}

export const pourQueryKeys = {
  stats: () => ['pour', 'stats'] as const,
  tokensAll: () => ['pour', 'tokens'] as const,
  tokens: (query?: PreviewTokensQuery) => ['pour', 'tokens', query ?? {}] as const,
  tokenDetail: (address: string) => ['pour', 'token', address.toLowerCase()] as const,
  tokenCandlesAll: (address: string) => ['pour', 'candles', address.toLowerCase()] as const,
  tokenCandles: (address: string, query?: PreviewCandlesQuery) =>
    ['pour', 'candles', address.toLowerCase(), query ?? {}] as const,
  arenaAll: () => ['pour', 'arena'] as const,
  arena: (epoch?: number) => ['pour', 'arena', epoch ?? 'current'] as const,
  unclaimedXAll: () => ['pour', 'social', 'unclaimed'] as const,
  unclaimedX: (query?: PreviewUnclaimedQuery) => ['pour', 'social', 'unclaimed', query ?? {}] as const,
  saltStats: () => ['pour', 'salts', 'stats'] as const,
} as const;

interface SharedWsEntry {
  readonly client: PourWsClient;
  readonly statusListeners: Set<(status: WsConnectionStatus) => void>;
  status: WsConnectionStatus;
  refCount: number;
}

const sharedClients = new Map<string, SharedWsEntry>();

function acquireSharedClient(
  wsUrl: string,
  onStatus: (status: WsConnectionStatus) => void,
): { readonly client: PourWsClient; release: () => void } {
  let entry = sharedClients.get(wsUrl);
  if (!entry) {
    const statusListeners = new Set<(status: WsConnectionStatus) => void>();
    const created: SharedWsEntry = {
      statusListeners,
      status: 'connecting',
      refCount: 0,
      client: new PourWsClient(wsUrl, {
        onStatusChange: (next) => {
          created.status = next;
          for (const listener of [...statusListeners]) {
            listener(next);
          }
        },
      }),
    };
    sharedClients.set(wsUrl, created);
    entry = created;
  }

  entry.refCount += 1;
  entry.statusListeners.add(onStatus);
  onStatus(entry.status);

  let released = false;
  return {
    client: entry.client,
    release: () => {
      if (released) return;
      released = true;
      entry.statusListeners.delete(onStatus);
      entry.refCount = Math.max(0, entry.refCount - 1);
      if (entry.refCount === 0) {
        entry.client.close();
        sharedClients.delete(wsUrl);
      }
    },
  };
}

/** Optimistically prepends a newly launched token into active unfiltered Markets & Trending queries before refetch completes. */
export function prependLaunchedTokenToCache(queryClient: QueryClient, launched: TokenSummary): void {
  const launchedLower = launched.address.toLowerCase();
  const entries = queryClient.getQueriesData<
    TokenPageResult | InfiniteData<TokenPageResult>
  >({ queryKey: pourQueryKeys.tokensAll() });

  for (const [queryKey, existing] of entries) {
    if (!existing) continue;
    const queryMeta = (queryKey[2] ?? {}) as PreviewTokensQuery;
    const filter = queryMeta.filter ?? 'all';
    const hasSearch = Boolean(queryMeta.q && queryMeta.q.trim().length > 0);
    if (hasSearch) continue;

    const matchesFilter =
      filter === 'all' ||
      (filter === 'cto' && launched.isCto) ||
      (filter === 'x-claimable' && (launched.vaultMode === 1 || launched.vaultMode === 2));
    if (!matchesFilter) continue;

    if ('pages' in existing && Array.isArray(existing.pages) && existing.pages.length > 0) {
      const firstPage = existing.pages[0]!;
      const alreadyPresent = existing.pages.some((page) =>
        page.data.items.some((item) => item.address.toLowerCase() === launchedLower),
      );
      if (alreadyPresent) continue;

      const nextFirst: TokenPageResult = {
        ...firstPage,
        isPreview: false,
        data: {
          ...firstPage.data,
          items: [launched, ...firstPage.data.items],
        },
      };
      queryClient.setQueryData(queryKey, {
        ...existing,
        pages: [nextFirst, ...existing.pages.slice(1)],
      });
    } else if ('data' in existing && Array.isArray(existing.data.items)) {
      const alreadyPresent = existing.data.items.some(
        (item) => item.address.toLowerCase() === launchedLower,
      );
      if (alreadyPresent) continue;
      const limit = queryMeta.limit ?? existing.data.limit ?? 12;
      queryClient.setQueryData(queryKey, {
        ...existing,
        isPreview: false,
        data: {
          ...existing.data,
          items: [launched, ...existing.data.items].slice(0, limit),
        },
      });
    }
  }
}

export interface UseLiveStreamOptions {
  readonly wsUrl?: string | null;
  readonly tokenAddress?: string | null;
  readonly subscribeArena?: boolean;
  readonly enabled?: boolean;
  readonly WebSocketImpl?: WsConstructor;
}

export interface UseLiveStreamResult {
  readonly connected: boolean;
  readonly status: WsConnectionStatus | 'disabled';
}

/** Shares a single multiplexed `PourWsClient` per WS URL and syncs live launches, swaps, stats, and arena into React Query. */
export function useLiveStream(options: UseLiveStreamOptions = {}): UseLiveStreamResult {
  const mounted = useMounted();
  const queryClient = useQueryClient();
  const enabled = options.enabled ?? true;
  const subscribeArena = options.subscribeArena ?? true;
  const resolvedWsUrl = options.wsUrl !== undefined ? options.wsUrl : getWebConfig().wsUrl;
  const normalizedToken =
    options.tokenAddress && isAddress(options.tokenAddress)
      ? getAddress(options.tokenAddress)
      : null;

  const [status, setStatus] = useState<WsConnectionStatus | 'disabled'>('disabled');

  useEffect(() => {
    if (!mounted || !enabled || !resolvedWsUrl) {
      setStatus('disabled');
      return;
    }

    const useStandalone = Boolean(options.WebSocketImpl);
    const acquired = useStandalone
      ? {
          client: new PourWsClient(resolvedWsUrl, {
            WebSocketImpl: options.WebSocketImpl,
            onStatusChange: setStatus,
          }),
          release: () => {},
        }
      : acquireSharedClient(resolvedWsUrl, setStatus);

    const { client } = acquired;

    const unsubStats = client.subscribe('stats', (msg) => {
      if (msg.type === 'stats') {
        queryClient.setQueryData(pourQueryKeys.stats(), {
          data: msg.data,
          isPreview: false,
        });
      }
    });

    const unsubArena = subscribeArena
      ? client.subscribe('arena', (msg) => {
          if (msg.type === 'arena') {
            const entry = { data: msg.data, isPreview: false };
            queryClient.setQueryData(pourQueryKeys.arena(), entry);
            queryClient.setQueryData(pourQueryKeys.arena(msg.data.epoch), entry);
          }
        })
      : () => {};

    const unsubLaunches = client.subscribe('launches', (msg) => {
      if (msg.type === 'launch') {
        prependLaunchedTokenToCache(queryClient, msg.data);
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.unclaimedXAll() });
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.saltStats() });
      }
    });

    const unsubToken = normalizedToken
      ? client.subscribe(`token:${normalizedToken}`, (msg) => {
          if (msg.type === 'swap') {
            void queryClient.invalidateQueries({
              queryKey: pourQueryKeys.tokenDetail(normalizedToken),
            });
            void queryClient.invalidateQueries({
              queryKey: pourQueryKeys.tokenCandlesAll(normalizedToken),
            });
            void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
            void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
            void queryClient.invalidateQueries({ queryKey: pourQueryKeys.unclaimedXAll() });
          }
        })
      : () => {};

    return () => {
      unsubToken();
      unsubLaunches();
      unsubArena();
      unsubStats();
      if (useStandalone) {
        client.close();
      } else {
        acquired.release();
      }
    };
  }, [enabled, mounted, normalizedToken, options.WebSocketImpl, queryClient, resolvedWsUrl, subscribeArena]);

  return {
    connected: status === 'connected',
    status,
  };
}
