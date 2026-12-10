'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { getAddress, isAddress } from 'viem';
import { getWebConfig } from '@/lib/config';
import type { PreviewCandlesQuery, PreviewTokensQuery, PreviewUnclaimedQuery } from '@/lib/previewData';
import { PourWsClient, type WsConnectionStatus, type WsConstructor } from '@/lib/ws';
import { useMounted } from './useMounted';

export const pourQueryKeys = {
  stats: () => ['pour', 'stats'] as const,
  tokensAll: () => ['pour', 'tokens'] as const,
  tokens: (query?: PreviewTokensQuery) => ['pour', 'tokens', query ?? {}] as const,
  tokenDetail: (address: string) => ['pour', 'token', address.toLowerCase()] as const,
  tokenCandlesAll: (address: string) => ['pour', 'candles', address.toLowerCase()] as const,
  tokenCandles: (address: string, query?: PreviewCandlesQuery) =>
    ['pour', 'candles', address.toLowerCase(), query ?? {}] as const,
  arena: (epoch?: number) => ['pour', 'arena', epoch ?? 'current'] as const,
  unclaimedX: (query?: PreviewUnclaimedQuery) => ['pour', 'social', 'unclaimed', query ?? {}] as const,
  saltStats: () => ['pour', 'salts', 'stats'] as const,
} as const;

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

/** Connects to `PourWsClient` after mount and syncs live `stats`, `arena`, `launch`, and `swap` events into React Query. */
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

    const client = new PourWsClient(resolvedWsUrl, {
      WebSocketImpl: options.WebSocketImpl,
      onStatusChange: setStatus,
    });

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
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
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
          }
        })
      : () => {};

    return () => {
      unsubToken();
      unsubLaunches();
      unsubArena();
      unsubStats();
      client.close();
    };
  }, [enabled, mounted, normalizedToken, options.WebSocketImpl, queryClient, resolvedWsUrl, subscribeArena]);

  return {
    connected: status === 'connected',
    status,
  };
}
