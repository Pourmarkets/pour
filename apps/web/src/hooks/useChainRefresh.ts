'use client';

import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useBlockNumber } from 'wagmi';
import { getWebConfig } from '@/lib/config';
import { useMounted } from './useMounted';

export const CHAIN_REFRESH_THROTTLE_MS = 2_000;

const ON_CHAIN_QUERY_ROOTS = new Set<string>([
  'readContract',
  'readContracts',
  'balance',
  'token',
  'call',
  'simulateContract',
  'zap-quote',
]);

/** Returns true for wagmi / on-chain contract read queries, excluding indexer API queries and blockNumber itself. */
export function isOnChainQueryKey(queryKey: QueryKey): boolean {
  if (!Array.isArray(queryKey) || queryKey.length === 0) return false;
  const root = queryKey[0];
  return typeof root === 'string' && ON_CHAIN_QUERY_ROOTS.has(root);
}

/** Invalidates active on-chain read queries for the current view without disturbing indexer or static-config queries. */
export function invalidateOnChainQueries(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({
    type: 'active',
    predicate: (query) => query.meta?.skipBlockRefresh !== true && isOnChainQueryKey(query.queryKey),
  });
}

export interface UseBlockChainRefreshOptions {
  readonly enabled?: boolean;
  readonly throttleMs?: number;
}

/** Watches new blocks on chain and invalidates active wagmi / PourLens queries at most once per throttle window. */
export function useBlockChainRefresh(options: UseBlockChainRefreshOptions = {}): void {
  const mounted = useMounted();
  const queryClient = useQueryClient();
  const cfg = getWebConfig();
  const throttleMs = options.throttleMs ?? CHAIN_REFRESH_THROTTLE_MS;
  const enabled = mounted && cfg.appLive && (options.enabled ?? true);

  const { data: blockNumber } = useBlockNumber({
    watch: enabled,
    chainId: cfg.chainId,
    query: {
      enabled,
    },
  });

  const lastSeenBlockRef = useRef<bigint | null>(null);
  const lastInvalidatedAtRef = useRef<number>(0);
  const trailingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (trailingTimerRef.current !== null) {
        clearTimeout(trailingTimerRef.current);
        trailingTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!enabled || typeof blockNumber !== 'bigint') return;

    // Seed baseline block on first mount so initial fetches are not immediately re-run.
    if (lastSeenBlockRef.current === null) {
      lastSeenBlockRef.current = blockNumber;
      return;
    }
    if (blockNumber <= lastSeenBlockRef.current) return;
    lastSeenBlockRef.current = blockNumber;

    const now = Date.now();
    const elapsed = now - lastInvalidatedAtRef.current;

    if (elapsed >= throttleMs) {
      if (trailingTimerRef.current !== null) {
        clearTimeout(trailingTimerRef.current);
        trailingTimerRef.current = null;
      }
      lastInvalidatedAtRef.current = now;
      void invalidateOnChainQueries(queryClient);
      return;
    }

    if (trailingTimerRef.current === null) {
      const delay = Math.max(0, throttleMs - elapsed);
      trailingTimerRef.current = setTimeout(() => {
        trailingTimerRef.current = null;
        lastInvalidatedAtRef.current = Date.now();
        void invalidateOnChainQueries(queryClient);
      }, delay);
    }
  }, [blockNumber, enabled, queryClient, throttleMs]);
}
