'use client';

import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { formatUnits, getAddress, isAddress } from 'viem';
import { resolveAssetMeta } from '@/components/ui/AssetBadge';
import { getWebConfig } from '@/lib/config';
import { formatHypeFromWei } from '@/lib/format';
import {
  pushLiveEvent,
  recordTokenLaunchEnter,
  recordTokenTradeUpdate,
} from '@/lib/liveFeed';
import { getAssetDecimals } from '@/lib/pool';
import type { CandlesQuery, ClaimsQuery, TokensQuery, UnclaimedXVaultsQuery } from '@/lib/api';
import {
  TokenSwapItemSchema,
  type TokenDetail,
  type TokenSummary,
} from '@/lib/schemas';
import {
  PourWsClient,
  type WsClaimData,
  type WsConnectionStatus,
  type WsConstructor,
  type WsDividendData,
  type WsServerMessage,
  type WsTradeData,
} from '@/lib/ws';
import { invalidateOnChainQueries } from './useChainRefresh';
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
  tokens: (query?: TokensQuery) => ['pour', 'tokens', query ?? {}] as const,
  // Distinct suffix keeps useInfiniteQuery ({ pages }) from colliding with useQuery ({ data }) entries.
  tokensInfinite: (query?: TokensQuery) => ['pour', 'tokens', query ?? {}, 'infinite'] as const,
  tokenDetail: (address: string) => ['pour', 'token', address.toLowerCase()] as const,
  tokenCandlesAll: (address: string) => ['pour', 'candles', address.toLowerCase()] as const,
  tokenCandles: (address: string, query?: CandlesQuery) =>
    ['pour', 'candles', address.toLowerCase(), query ?? {}] as const,
  arenaAll: () => ['pour', 'arena'] as const,
  arena: (epoch?: number) => ['pour', 'arena', epoch ?? 'current'] as const,
  unclaimedXAll: () => ['pour', 'social', 'unclaimed'] as const,
  unclaimedX: (query?: UnclaimedXVaultsQuery) => ['pour', 'social', 'unclaimed', query ?? {}] as const,
  saltStats: () => ['pour', 'salts', 'stats'] as const,
  claimsAll: () => ['pour', 'claims'] as const,
  claims: (query?: ClaimsQuery) => ['pour', 'claims', query ?? {}] as const,
  predictAll: () => ['pour', 'predict'] as const,
  predictMarkets: (query?: Record<string, unknown>) =>
    ['pour', 'predict', 'markets', query ?? {}] as const,
  predictMarketDetail: (marketId: string, deployment?: string) =>
    ['pour', 'predict', 'market', deployment ?? 'default', marketId] as const,
  predictUserPositions: (account: string, deployment?: string) =>
    ['pour', 'predict', 'user', account.toLowerCase(), deployment ?? 'all'] as const,
  vaultsAll: () => ['pour', 'vaults'] as const,
  vaultsList: (query?: Record<string, unknown>) => ['pour', 'vaults', 'list', query ?? {}] as const,
  vaultDetail: (address: string, deployment?: string) =>
    ['pour', 'vaults', 'detail', deployment ?? 'default', address.toLowerCase()] as const,
  vaultUserPositions: (account: string, deployment?: string) =>
    ['pour', 'vaults', 'user', account.toLowerCase(), deployment ?? 'all'] as const,
} as const;

interface SharedWsEntry {
  readonly client: PourWsClient;
  readonly statusListeners: Set<(status: WsConnectionStatus) => void>;
  readonly dataListeners: Set<(timestampMs: number) => void>;
  status: WsConnectionStatus;
  lastDataAtMs: number | null;
  refCount: number;
}

const sharedClients = new Map<string, SharedWsEntry>();

function acquireSharedClient(
  wsUrl: string,
  onStatus: (status: WsConnectionStatus) => void,
  onData: (timestampMs: number) => void,
): { readonly client: PourWsClient; release: () => void } {
  let entry = sharedClients.get(wsUrl);
  if (!entry) {
    const statusListeners = new Set<(status: WsConnectionStatus) => void>();
    const dataListeners = new Set<(timestampMs: number) => void>();
    const created: SharedWsEntry = {
      statusListeners,
      dataListeners,
      status: 'connecting',
      lastDataAtMs: null,
      refCount: 0,
      client: new PourWsClient(wsUrl, {
        onStatusChange: (next) => {
          created.status = next;
          for (const listener of [...statusListeners]) {
            listener(next);
          }
        },
        onDataReceived: (ts) => {
          created.lastDataAtMs = ts;
          for (const listener of [...dataListeners]) {
            listener(ts);
          }
        },
      }),
    };
    sharedClients.set(wsUrl, created);
    entry = created;
  }

  entry.refCount += 1;
  entry.statusListeners.add(onStatus);
  entry.dataListeners.add(onData);
  onStatus(entry.status);
  if (entry.lastDataAtMs !== null) {
    onData(entry.lastDataAtMs);
  }

  let released = false;
  return {
    client: entry.client,
    release: () => {
      if (released) return;
      released = true;
      entry.statusListeners.delete(onStatus);
      entry.dataListeners.delete(onData);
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
    const queryMeta = (queryKey[2] ?? {}) as TokensQuery;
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

const FIXED_TOKEN_SUPPLY = 1_000_000_000;

function formatTradeQuoteAmount(rawAmountQuote: string, decimals: number): string | null {
  let val = Number.NaN;
  try {
    val = Number.parseFloat(formatUnits(BigInt(rawAmountQuote.trim()), decimals));
  } catch {
    val = Number.parseFloat(rawAmountQuote);
  }
  if (!Number.isFinite(val) || val <= 0) {
    return null;
  }
  if (val >= 100) return val.toFixed(0);
  if (val >= 1) return val.toFixed(1);
  if (val >= 0.01) return val.toFixed(2).replace(/0$/, '');
  if (val >= 0.0001) return val.toFixed(4).replace(/0+$/, '');
  return val.toFixed(6).replace(/0+$/, '');
}

/** Immediately prepends a verified WS swap into cached tokenDetail.recentSwaps before HTTP refetch settles. */
export function prependTokenSwapToDetailCache(
  queryClient: QueryClient,
  tokenAddress: string,
  rawSwap: unknown,
): void {
  const parsed = TokenSwapItemSchema.safeParse(rawSwap);
  if (!parsed.success) return;
  const swap = parsed.data;
  const rawRecord = rawSwap as { marketCapUsd?: unknown; volume24hUsd?: unknown };
  const nextMc = typeof rawRecord.marketCapUsd === 'string' ? rawRecord.marketCapUsd : null;
  const nextVol24h = typeof rawRecord.volume24hUsd === 'string' ? rawRecord.volume24hUsd : null;

  queryClient.setQueryData<{ data: TokenDetail; isPreview: boolean } | undefined>(
    pourQueryKeys.tokenDetail(tokenAddress),
    (existing) => {
      if (!existing?.data) return existing;
      if (existing.data.recentSwaps.some((item) => item.id === swap.id)) {
        return existing;
      }
      const nextPrice = Number.parseFloat(swap.priceUsd);
      const validPrice = Number.isFinite(nextPrice) && nextPrice > 0;
      const prevVol = Number.parseFloat(existing.data.token.volume24hUsd);
      const swapVol = Number.parseFloat(swap.volumeUsd);
      const computedVol =
        nextVol24h ??
        ((Number.isFinite(prevVol) ? prevVol : 0) + (Number.isFinite(swapVol) ? swapVol : 0)).toFixed(6);
      const computedMc =
        nextMc ??
        (validPrice ? (nextPrice * FIXED_TOKEN_SUPPLY).toFixed(2) : existing.data.token.marketCapUsd);

      return {
        ...existing,
        isPreview: false,
        data: {
          ...existing.data,
          token: {
            ...existing.data.token,
            priceUsd: validPrice ? swap.priceUsd : existing.data.token.priceUsd,
            marketCapUsd: computedMc,
            volume24hUsd: computedVol,
          },
          recentSwaps: [swap, ...existing.data.recentSwaps].slice(0, 50),
        },
      };
    },
  );
}

/** Patches a single token in every cached tokens query in place without triggering a full refetch. */
export function patchTokenTradeInCache(
  queryClient: QueryClient,
  trade: WsTradeData,
): { readonly matchedSymbol: string | null; readonly changeDeltaPct: number } {
  const targetLower = trade.token.toLowerCase();
  const nextPrice = Number.parseFloat(trade.priceUsd);
  const deltaVol = Number.parseFloat(trade.volumeUsd);
  const parsedMc = trade.marketCapUsd !== undefined ? Number.parseFloat(trade.marketCapUsd) : Number.NaN;
  const parsedVol24h = trade.volume24hUsd !== undefined ? Number.parseFloat(trade.volume24hUsd) : Number.NaN;
  const safeNextPrice = Number.isFinite(nextPrice) && nextPrice >= 0 ? nextPrice : null;
  const safeDeltaVol = Number.isFinite(deltaVol) && deltaVol > 0 ? deltaVol : 0;
  const safeAuthoritativeMc = Number.isFinite(parsedMc) && parsedMc >= 0 ? trade.marketCapUsd! : null;
  const safeAuthoritativeVol24h =
    Number.isFinite(parsedVol24h) && parsedVol24h >= 0 ? trade.volume24hUsd! : null;

  let matchedSymbol: string | null = null;
  let matchedQuoteAsset: string | null = null;
  let changeDeltaPct = trade.isBuy ? 0.4 : -0.4;

  const patchItem = (item: TokenSummary): TokenSummary => {
    if (item.address.toLowerCase() !== targetLower) return item;
    matchedSymbol = item.symbol;
    matchedQuoteAsset = item.quoteAsset;
    const prevPrice = Number.parseFloat(item.priceUsd);
    if (safeNextPrice !== null && Number.isFinite(prevPrice) && prevPrice > 0) {
      changeDeltaPct = ((safeNextPrice - prevPrice) / prevPrice) * 100;
    }
    const prevVol = Number.parseFloat(item.volume24hUsd);
    const nextVol =
      safeAuthoritativeVol24h ?? ((Number.isFinite(prevVol) ? prevVol : 0) + safeDeltaVol).toFixed(2);
    const nextMc =
      safeAuthoritativeMc ??
      (safeNextPrice !== null
        ? (safeNextPrice * FIXED_TOKEN_SUPPLY).toFixed(2)
        : item.marketCapUsd);

    return {
      ...item,
      priceUsd: safeNextPrice !== null ? trade.priceUsd : item.priceUsd,
      price24hRefUsd:
        item.price24hRefUsd != null
          ? item.price24hRefUsd
          : safeNextPrice !== null && safeNextPrice > 0
            ? trade.priceUsd
            : null,
      marketCapUsd: nextMc,
      volume24hUsd: nextVol,
    };
  };

  const entries = queryClient.getQueriesData<
    TokenPageResult | InfiniteData<TokenPageResult>
  >({ queryKey: pourQueryKeys.tokensAll() });

  for (const [queryKey, existing] of entries) {
    if (!existing) continue;
    if ('pages' in existing && Array.isArray(existing.pages)) {
      let changed = false;
      const nextPages = existing.pages.map((page) => {
        let pageChanged = false;
        const nextItems = page.data.items.map((item) => {
          const updated = patchItem(item);
          if (updated !== item) pageChanged = true;
          return updated;
        });
        if (!pageChanged) return page;
        changed = true;
        return {
          ...page,
          data: {
            ...page.data,
            items: nextItems,
          },
        };
      });
      if (changed) {
        queryClient.setQueryData(queryKey, { ...existing, pages: nextPages });
      }
    } else if ('data' in existing && Array.isArray(existing.data.items)) {
      let changed = false;
      const nextItems = existing.data.items.map((item) => {
        const updated = patchItem(item);
        if (updated !== item) changed = true;
        return updated;
      });
      if (changed) {
        queryClient.setQueryData(queryKey, {
          ...existing,
          data: {
            ...existing.data,
            items: nextItems,
          },
        });
      }
    }
  }

  const detailKey = pourQueryKeys.tokenDetail(trade.token);
  const existingDetail = queryClient.getQueryData<{
    readonly data: { readonly token: TokenSummary; readonly [k: string]: unknown };
    readonly isPreview: boolean;
  }>(detailKey);
  if (existingDetail?.data?.token) {
    const updatedDetailToken = patchItem(existingDetail.data.token);
    if (updatedDetailToken !== existingDetail.data.token) {
      queryClient.setQueryData(detailKey, {
        ...existingDetail,
        data: {
          ...existingDetail.data,
          token: updatedDetailToken,
        },
      });
    }
  }

  recordTokenTradeUpdate({
    tokenAddress: trade.token,
    isBuy: trade.isBuy,
  });

  const labelSymbol = matchedSymbol ?? `${trade.token.slice(0, 6)}…${trade.token.slice(-4)}`;
  const quoteDecimals = matchedQuoteAsset ? getAssetDecimals(matchedQuoteAsset) : null;
  const quoteSymbol = matchedQuoteAsset ? resolveAssetMeta(matchedQuoteAsset).symbol : null;
  const amt =
    quoteDecimals !== null ? formatTradeQuoteAmount(trade.amountQuote, quoteDecimals) : null;
  const verb = trade.isBuy ? 'Buy' : 'Sell';
  pushLiveEvent({
    kind: 'trade',
    text:
      amt !== null && quoteSymbol !== null
        ? `${verb} ${amt} ${quoteSymbol} of $${labelSymbol}`
        : `${verb} $${labelSymbol}`,
    tokenAddress: trade.token,
    symbol: matchedSymbol ?? undefined,
    isBuy: trade.isBuy,
  });

  return { matchedSymbol, changeDeltaPct };
}

export interface UseLiveStreamOptions {
  readonly wsUrl?: string | null;
  readonly tokenAddress?: string | null;
  readonly subscribeArena?: boolean;
  readonly subscribeTrades?: boolean;
  readonly subscribeDividends?: boolean;
  readonly subscribeClaims?: boolean;
  readonly subscribePredict?: boolean;
  readonly predictMarketChannel?: string | null;
  readonly onPredictMessage?: (message: WsServerMessage) => void;
  readonly subscribeVaults?: boolean;
  readonly vaultAddress?: string | null;
  readonly onVaultMessage?: (message: WsServerMessage) => void;
  readonly enabled?: boolean;
  readonly WebSocketImpl?: WsConstructor;
}

/** Invalidates dividend-dependent indexer and active on-chain queries when a dividend conversion lands. */
export function applyDividendWsEvent(queryClient: QueryClient, data: WsDividendData): void {
  void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(data.token) });
  void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
  void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
  void invalidateOnChainQueries(queryClient);
}

/** Invalidates claim history, vault totals, and active on-chain balances when a claim confirms. */
export function applyClaimWsEvent(queryClient: QueryClient, data: WsClaimData): void {
  void queryClient.invalidateQueries({ queryKey: pourQueryKeys.claimsAll() });
  if (data.token) {
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(data.token) });
  }
  if (data.kind === 'social') {
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.unclaimedXAll() });
  } else if (data.kind === 'arena') {
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.arenaAll() });
  }
  void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
  void invalidateOnChainQueries(queryClient);
}

export interface UseLiveStreamResult {
  readonly connected: boolean;
  readonly status: WsConnectionStatus | 'disabled';
  readonly lastDataAtMs: number | null;
}

/** Shares a single multiplexed `PourWsClient` per WS URL and syncs live launches, trades, swaps, stats, and arena into React Query. */
export function useLiveStream(options: UseLiveStreamOptions = {}): UseLiveStreamResult {
  const mounted = useMounted();
  const queryClient = useQueryClient();
  const cfg = getWebConfig();
  const enabled = (options.enabled ?? true) && (options.wsUrl !== undefined || cfg.appLive);
  const subscribeArena = options.subscribeArena ?? true;
  const subscribeTrades = options.subscribeTrades ?? false;
  const subscribeDividends = options.subscribeDividends ?? false;
  const subscribeClaims = options.subscribeClaims ?? false;
  const subscribePredict = options.subscribePredict ?? false;
  const predictMarketChannel = options.predictMarketChannel?.trim() || null;
  const onPredictMessageRef = useRef(options.onPredictMessage);
  onPredictMessageRef.current = options.onPredictMessage;
  const subscribeVaults = options.subscribeVaults ?? false;
  const normalizedVault =
    options.vaultAddress && isAddress(options.vaultAddress)
      ? getAddress(options.vaultAddress)
      : null;
  const onVaultMessageRef = useRef(options.onVaultMessage);
  onVaultMessageRef.current = options.onVaultMessage;
  const resolvedWsUrl = options.wsUrl !== undefined ? options.wsUrl : cfg.wsUrl;
  const normalizedToken =
    options.tokenAddress && isAddress(options.tokenAddress)
      ? getAddress(options.tokenAddress)
      : null;

  const [status, setStatus] = useState<WsConnectionStatus | 'disabled'>('disabled');
  const [lastDataAtMs, setLastDataAtMs] = useState<number | null>(null);
  const wasDisconnectedRef = useRef(false);

  useEffect(() => {
    if (!mounted || !enabled || !resolvedWsUrl) {
      setStatus('disabled');
      setLastDataAtMs(null);
      wasDisconnectedRef.current = false;
      return;
    }

    const handleStatusChange = (next: WsConnectionStatus): void => {
      setStatus(next);
      if (next === 'reconnecting' || next === 'closed') {
        wasDisconnectedRef.current = true;
      } else if (next === 'connected' && wasDisconnectedRef.current) {
        wasDisconnectedRef.current = false;
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
        if (subscribeArena) {
          void queryClient.invalidateQueries({ queryKey: pourQueryKeys.arenaAll() });
        }
        if (normalizedToken) {
          void queryClient.invalidateQueries({
            queryKey: pourQueryKeys.tokenDetail(normalizedToken),
          });
          void queryClient.invalidateQueries({
            queryKey: pourQueryKeys.tokenCandlesAll(normalizedToken),
          });
        }
        if (subscribeClaims) {
          void queryClient.invalidateQueries({ queryKey: pourQueryKeys.claimsAll() });
        }
        if (subscribePredict || predictMarketChannel) {
          void queryClient.invalidateQueries({ queryKey: pourQueryKeys.predictAll() });
        }
        if (subscribeVaults || normalizedVault) {
          void queryClient.invalidateQueries({ queryKey: pourQueryKeys.vaultsAll() });
        }
      }
    };

    const handleDataReceived = (timestampMs: number): void => {
      setLastDataAtMs(timestampMs);
    };

    const useStandalone = Boolean(options.WebSocketImpl);
    const acquired = useStandalone
      ? {
          client: new PourWsClient(resolvedWsUrl, {
            WebSocketImpl: options.WebSocketImpl,
            onStatusChange: handleStatusChange,
            onDataReceived: handleDataReceived,
          }),
          release: () => {},
        }
      : acquireSharedClient(resolvedWsUrl, handleStatusChange, handleDataReceived);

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
            pushLiveEvent({
              kind: 'arena',
              text: `Arena pot is ${formatHypeFromWei(msg.data.potHype, 1)} HYPE`,
            });
          }
        })
      : () => {};

    const unsubLaunches = client.subscribe('launches', (msg) => {
      if (msg.type === 'launch') {
        recordTokenLaunchEnter(msg.data.address);
        prependLaunchedTokenToCache(queryClient, msg.data);
        pushLiveEvent({
          kind: 'launch',
          text: `New pour: $${msg.data.symbol} is live`,
          tokenAddress: msg.data.address,
          symbol: msg.data.symbol,
        });
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.unclaimedXAll() });
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.saltStats() });
      }
    });

    const unsubTrades = subscribeTrades
      ? client.subscribe('trades', (msg) => {
          if (msg.type === 'trade') {
            patchTokenTradeInCache(queryClient, msg.data);
          }
        })
      : () => {};

    const unsubDividends = subscribeDividends
      ? client.subscribe('dividend', (msg) => {
          if (msg.type === 'dividend') {
            applyDividendWsEvent(queryClient, msg.data);
          }
        })
      : () => {};

    const unsubClaims = subscribeClaims
      ? client.subscribe('claim', (msg) => {
          if (msg.type === 'claim') {
            applyClaimWsEvent(queryClient, msg.data);
          }
        })
      : () => {};

    const unsubToken = normalizedToken
      ? client.subscribe(`token:${normalizedToken}`, (msg) => {
          if (msg.type === 'swap') {
            prependTokenSwapToDetailCache(queryClient, normalizedToken, msg.data);
            void queryClient.invalidateQueries({
              queryKey: pourQueryKeys.tokenDetail(normalizedToken),
            });
            void queryClient.invalidateQueries({
              queryKey: pourQueryKeys.tokenCandlesAll(normalizedToken),
            });
            void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
            void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
            void queryClient.invalidateQueries({ queryKey: pourQueryKeys.unclaimedXAll() });
            void invalidateOnChainQueries(queryClient);
          } else if (msg.type === 'dividend') {
            applyDividendWsEvent(queryClient, msg.data);
          } else if (msg.type === 'claim') {
            applyClaimWsEvent(queryClient, msg.data);
          }
        })
      : () => {};

    const unsubPredictGlobal = subscribePredict
      ? client.subscribe('predict', (msg) => {
          if (
            msg.type === 'predict_bet' ||
            msg.type === 'predict_checkpoint' ||
            msg.type === 'predict_resolved'
          ) {
            onPredictMessageRef.current?.(msg);
          }
        })
      : () => {};

    const unsubPredictMarket =
      predictMarketChannel && predictMarketChannel !== 'predict'
        ? client.subscribe(predictMarketChannel, (msg) => {
            if (
              msg.type === 'predict_bet' ||
              msg.type === 'predict_checkpoint' ||
              msg.type === 'predict_resolved'
            ) {
              onPredictMessageRef.current?.(msg);
            }
          })
        : () => {};

    const unsubVaultsGlobal = subscribeVaults
      ? client.subscribe('vaults', (msg) => {
          if (
            msg.type === 'vault_trade' ||
            msg.type === 'vault_settled' ||
            msg.type === 'vault_paused'
          ) {
            onVaultMessageRef.current?.(msg);
          }
        })
      : () => {};

    const unsubVaultDetail = normalizedVault
      ? client.subscribe(`vault:${normalizedVault}`, (msg) => {
          if (
            msg.type === 'vault_trade' ||
            msg.type === 'vault_settled' ||
            msg.type === 'vault_paused'
          ) {
            onVaultMessageRef.current?.(msg);
          }
        })
      : () => {};

    return () => {
      unsubVaultDetail();
      unsubVaultsGlobal();
      unsubPredictMarket();
      unsubPredictGlobal();
      unsubToken();
      unsubClaims();
      unsubDividends();
      unsubTrades();
      unsubLaunches();
      unsubArena();
      unsubStats();
      if (useStandalone) {
        client.close();
      } else {
        acquired.release();
      }
    };
  }, [
    enabled,
    mounted,
    normalizedToken,
    normalizedVault,
    options.WebSocketImpl,
    predictMarketChannel,
    queryClient,
    resolvedWsUrl,
    subscribeArena,
    subscribeClaims,
    subscribeDividends,
    subscribePredict,
    subscribeTrades,
    subscribeVaults,
  ]);

  return {
    connected: status === 'connected',
    status,
    lastDataAtMs,
  };
}
