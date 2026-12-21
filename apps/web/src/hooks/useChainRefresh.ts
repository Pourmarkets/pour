'use client';

import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useBlockNumber } from 'wagmi';
import { getWebConfig } from '@/lib/config';
import { WEB_POLLING_INTERVAL_MS } from '@/lib/wagmi';
import { useDocumentVisible } from './useDocumentVisible';
import { useMounted } from './useMounted';

export const CHAIN_REFRESH_THROTTLE_MS = WEB_POLLING_INTERVAL_MS;

const ON_CHAIN_QUERY_ROOTS = new Set<string>([
  'readContract',
  'readContracts',
  'balance',
  'token',
  'call',
]);

/** Returns true for wagmi / on-chain contract read queries, excluding indexer API, quote, and blockNumber keys. */
export function isOnChainQueryKey(queryKey: QueryKey): boolean {
  if (!Array.isArray(queryKey) || queryKey.length === 0) return false;
  const root = queryKey[0];
  return typeof root === 'string' && ON_CHAIN_QUERY_ROOTS.has(root);
}

/** Invalidates active on-chain read queries for the current view without disturbing indexer, quote, or static-config queries. */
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

/**
 * Watches new blocks on chain only when explicitly enabled (e.g. while a tx is pending) and tab is visible,
 * invalidating active wallet queries at most once per throttle window (>= 6 s). Never mounted globally.
 */
export function useBlockChainRefresh(options: UseBlockChainRefreshOptions = {}): void {
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const cfg = getWebConfig();
  const throttleMs = Math.max(WEB_POLLING_INTERVAL_MS, options.throttleMs ?? CHAIN_REFRESH_THROTTLE_MS);
  const enabled = mounted && isVisible && cfg.appLive && (options.enabled ?? false);

  const { data: blockNumber } = useBlockNumber({
    watch: enabled,
    chainId: cfg.chainId,
    query: {
      enabled,
      refetchInterval: enabled ? WEB_POLLING_INTERVAL_MS : false,
      refetchIntervalInBackground: false,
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
