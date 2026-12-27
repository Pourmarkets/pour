'use client';

import {
  PredictBetRowSchema,
  PredictCheckpointRowSchema,
  type PredictMarketKind,
  PredictMarketSummarySchema,
  PredictUserPositionSchema,
  tickOffsetToMultiplier,
} from '@pour/shared';
import { type QueryClient, keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { type Address, getAddress, isAddress, zeroAddress } from 'viem';
import { z } from 'zod';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { ApiClientError, type ApiClientOptions } from './api';
import { getWebConfig } from './config';
import { ApiErrorPayloadSchema } from './schemas';
import type { WsServerMessage } from './ws';

const READ_TIMEOUT_MS = 8_000;

export const EnrichedPredictMarketSummarySchema = PredictMarketSummarySchema.extend({
  id: z.string().min(1),
  deployment: z.string().min(1).max(32),
  targetTickOffset: z.number().int().nullable().optional(),
  tokenACurrentTick: z.number().int().nullable().optional(),
  tokenAPriceUsd: z.string().nullable().optional(),
  tokenAMarketCapUsd: z.string().nullable().optional(),
  tokenBCurrentTick: z.number().int().nullable().optional(),
  tokenBPriceUsd: z.string().nullable().optional(),
  tokenBMarketCapUsd: z.string().nullable().optional(),
});

export type EnrichedPredictMarketSummary = z.infer<typeof EnrichedPredictMarketSummarySchema>;

export const PredictMarketsResponseSchema = z.object({
  markets: z.array(EnrichedPredictMarketSummarySchema),
});

export type PredictMarketsResponse = z.infer<typeof PredictMarketsResponseSchema>;

export const PredictMarketDetailResponseSchema = z.object({
  market: EnrichedPredictMarketSummarySchema,
  recentBets: z.array(PredictBetRowSchema),
  checkpoints: z.array(PredictCheckpointRowSchema),
});

export type PredictMarketDetailResponse = z.infer<typeof PredictMarketDetailResponseSchema>;

export const EnrichedPredictUserPositionSchema = PredictUserPositionSchema.extend({
  marketKey: z.string().min(1).optional(),
  deployment: z.string().min(1).max(32).optional(),
  claimedPayoutKntq: z.string().regex(/^\d+$/).optional(),
});

export type EnrichedPredictUserPosition = z.infer<typeof EnrichedPredictUserPositionSchema>;

export const PredictUserPositionsResponseSchema = z.object({
  positions: z.array(EnrichedPredictUserPositionSchema),
});

export type PredictUserPositionsResponse = z.infer<typeof PredictUserPositionsResponseSchema>;

export interface PredictMarketsQuery {
  readonly token?: Address | string;
  readonly kind?: PredictMarketKind | 'all';
  readonly status?: 'active' | 'resolved' | 'all';
  readonly deployment?: string;
  readonly limit?: number;
}

function resolvePredictApiBaseUrl(options?: ApiClientOptions): string | null {
  if (options?.apiUrl === undefined) {
    const cfg = getWebConfig();
    if (!cfg.appLive) return null;
    return cfg.apiUrl ? cfg.apiUrl.replace(/\/+$/, '') : null;
  }
  return options.apiUrl ? options.apiUrl.replace(/\/+$/, '') : null;
}

async function readPredictJson<T>(params: {
  readonly path: string;
  readonly search?: URLSearchParams;
  readonly schema: z.ZodType<T>;
  readonly context: string;
  readonly allowNotFound?: boolean;
  readonly options?: ApiClientOptions;
}): Promise<T | null> {
  const baseUrl = resolvePredictApiBaseUrl(params.options);
  if (!baseUrl) {
    throw new ApiClientError(503, 'API_UNAVAILABLE', 'Live data is unavailable right now.');
  }

  const query = params.search?.toString();
  const url = query && query.length > 0 ? `${baseUrl}${params.path}?${query}` : `${baseUrl}${params.path}`;
  const fetchFn: typeof fetch = (input, init) => (params.options?.fetchImpl ?? fetch)(input, init);

  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'GET',
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
  } catch {
    throw new ApiClientError(503, 'NETWORK_ERROR', 'Live data is unavailable right now.');
  }

  if (params.allowNotFound && res.status === 404) {
    return null;
  }

  if (!res.ok) {
    try {
      const json: unknown = await res.json();
      const parsedErr = ApiErrorPayloadSchema.safeParse(json);
      if (parsedErr.success) {
        throw new ApiClientError(res.status, parsedErr.data.error.code, parsedErr.data.error.message);
      }
    } catch (err) {
      if (err instanceof ApiClientError) throw err;
    }
    throw new ApiClientError(res.status, `HTTP_${res.status}`, res.statusText || `HTTP error ${res.status}`);
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new ApiClientError(502, 'INVALID_API_RESPONSE', `Invalid JSON in ${params.context} response`);
  }

  const parsed = params.schema.safeParse(json);
  if (!parsed.success) {
    throw new ApiClientError(502, 'INVALID_API_RESPONSE', `Malformed ${params.context} payload from API`);
  }
  return parsed.data;
}

/** Fetches filtered PourPredict markets from `/v1/predict/markets`. */
export async function fetchPredictMarkets(
  query: PredictMarketsQuery = {},
  options?: ApiClientOptions,
): Promise<PredictMarketsResponse> {
  const search = new URLSearchParams();
  if (query.token && isAddress(query.token)) {
    search.set('token', getAddress(query.token));
  }
  if (query.kind) search.set('kind', query.kind);
  if (query.status) search.set('status', query.status);
  if (query.deployment && query.deployment.trim().length > 0) {
    search.set('deployment', query.deployment.trim());
  }
  if (query.limit !== undefined) search.set('limit', String(query.limit));

  const result = await readPredictJson({
    path: '/v1/predict/markets',
    search,
    schema: PredictMarketsResponseSchema,
    context: 'predict markets',
    options,
  });
  return result!;
}

/** Fetches a single PourPredict market with recent bets and checkpoints from `/v1/predict/markets/:marketId`. */
export async function fetchPredictMarketDetail(
  marketId: string,
  query?: { readonly deployment?: string },
  options?: ApiClientOptions,
): Promise<PredictMarketDetailResponse | null> {
  const trimmed = marketId.trim();
  if (!trimmed) {
    throw new ApiClientError(400, 'INVALID_MARKET_ID', 'Market id is required');
  }
  const search = new URLSearchParams();
  if (!trimmed.includes(':') && query?.deployment && query.deployment.trim().length > 0) {
    search.set('deployment', query.deployment.trim());
  }

  return readPredictJson({
    path: `/v1/predict/markets/${encodeURIComponent(trimmed)}`,
    search,
    schema: PredictMarketDetailResponseSchema,
    context: 'predict market detail',
    allowNotFound: true,
    options,
  });
}

/** Fetches a connected user's PourPredict stakes and claimable/refundable payouts from `/v1/predict/user/:account`. */
export async function fetchUserPredictPositions(
  account: Address | string,
  query?: { readonly deployment?: string },
  options?: ApiClientOptions,
): Promise<PredictUserPositionsResponse> {
  if (!isAddress(account) || getAddress(account) === zeroAddress) {
    throw new ApiClientError(400, 'INVALID_ADDRESS', 'Invalid EVM account address');
  }
  const normalized = getAddress(account);
  const search = new URLSearchParams();
  if (query?.deployment && query.deployment.trim().length > 0) {
    search.set('deployment', query.deployment.trim());
  }

  const result = await readPredictJson({
    path: `/v1/predict/user/${normalized}`,
    search,
    schema: PredictUserPositionsResponseSchema,
    context: 'predict user positions',
    options,
  });
  return result!;
}

/** Derives the Milestone target price in USD using Uniswap V4 tick spacing and `tickOffsetToMultiplier`. */
export function deriveMilestoneTargetPriceUsd(
  market: EnrichedPredictMarketSummary | null | undefined,
  fallbackSpotPriceUsd?: string | number | null,
): number | null {
  if (!market || market.kind !== 'milestone') return null;
  const rawSpot = market.tokenAPriceUsd ?? fallbackSpotPriceUsd ?? null;
  const spotUsd = typeof rawSpot === 'number' ? rawSpot : rawSpot ? Number.parseFloat(rawSpot) : Number.NaN;
  if (!Number.isFinite(spotUsd) || spotUsd <= 0) return null;

  if (market.targetTick !== null && market.tokenACurrentTick != null) {
    const signedDelta = market.isToken0A
      ? market.targetTick - market.tokenACurrentTick
      : market.tokenACurrentTick - market.targetTick;
    const target = spotUsd * tickOffsetToMultiplier(signedDelta);
    return Number.isFinite(target) && target > 0 ? target : null;
  }

  const offset =
    market.targetTickOffset ??
    (market.targetTick !== null && market.startTickA !== null
      ? market.isToken0A
        ? market.targetTick - market.startTickA
        : market.startTickA - market.targetTick
      : null);
  if (offset === null) return null;

  const target = spotUsd * tickOffsetToMultiplier(Math.abs(offset));
  return Number.isFinite(target) && target > 0 ? target : null;
}

/** Formats a Milestone target tick offset into a crisp percentage label (e.g. `+100%`, `+50%`). */
export function formatTargetGainLabel(
  market: Pick<EnrichedPredictMarketSummary, 'targetTickOffset' | 'targetTick' | 'startTickA' | 'isToken0A'>,
): string {
  const offset =
    market.targetTickOffset ??
    (market.targetTick !== null && market.startTickA !== null
      ? market.isToken0A
        ? market.targetTick - market.startTickA
        : market.startTickA - market.targetTick
      : null);
  if (offset === null) return 'Target';
  const pct = (tickOffsetToMultiplier(Math.abs(offset)) - 1) * 100;
  if (!Number.isFinite(pct) || pct <= 0) return 'Target';
  const rounded = pct >= 100 ? Math.round(pct) : Math.round(pct * 10) / 10;
  return `Target +${rounded}%`;
}

/** Computes a Deathmatch token's live percentage return from its locked start tick to current tick. */
export function computeDeathmatchReturnPct(
  startTick: number | null | undefined,
  currentTick: number | null | undefined,
  isToken0: boolean,
): number | null {
  if (startTick == null || currentTick == null) return null;
  const signedDelta = isToken0 ? currentTick - startTick : startTick - currentTick;
  const pct = (tickOffsetToMultiplier(signedDelta) - 1) * 100;
  return Number.isFinite(pct) ? pct : null;
}

/** Formats remaining seconds for cutoff / resolution countdowns cleanly without hydration drift. */
export function formatPredictCountdown(remainingSeconds: number | null): string {
  if (remainingSeconds === null) return '--:--';
  if (remainingSeconds <= 0) return 'Closed';
  const clamped = Math.floor(remainingSeconds);
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function marketMatchesWsEvent(
  market: EnrichedPredictMarketSummary,
  marketKey: string,
  deployment: string,
  marketId: string,
): boolean {
  return (
    market.id === marketKey ||
    (market.deployment === deployment && market.marketId === marketId)
  );
}

/** Applies a live `predict_bet`, `predict_checkpoint`, or `predict_resolved` WS frame to React Query caches in place. */
export function applyPredictWsMessageToCache(
  queryClient: QueryClient,
  msg: WsServerMessage,
): void {
  if (
    msg.type !== 'predict_bet' &&
    msg.type !== 'predict_checkpoint' &&
    msg.type !== 'predict_resolved'
  ) {
    return;
  }

  const patchMarketSummary = (market: EnrichedPredictMarketSummary): EnrichedPredictMarketSummary => {
    if (!marketMatchesWsEvent(market, msg.data.marketKey, msg.data.deployment, msg.data.marketId)) {
      return market;
    }
    if (msg.type === 'predict_bet') {
      return {
        ...market,
        yesPoolKntq: msg.data.yesPoolKntq,
        noPoolKntq: msg.data.noPoolKntq,
      };
    }
    if (msg.type === 'predict_checkpoint') {
      if (msg.data.kind === 'milestone_hit' || msg.data.kind === 'milestone_reset') {
        const nextHitCount = msg.data.kind === 'milestone_reset' ? 0 : msg.data.sampleCount;
        // Preserve tokenACurrentTick & tokenAPriceUsd from the same snapshot so Milestone target math stays invariant.
        return {
          ...market,
          hitCount: nextHitCount,
          milestoneHit: msg.data.locked || market.milestoneHit,
          lastHitAt: msg.data.blockTimestamp,
        };
      }
      if (msg.data.kind === 'deathmatch_start') {
        return {
          ...market,
          startSampleCount: msg.data.sampleCount,
          startLocked: msg.data.locked || market.startLocked,
          lastStartSampleAt: msg.data.blockTimestamp,
        };
      }
      return {
        ...market,
        endSampleCount: msg.data.sampleCount,
        endLocked: msg.data.locked || market.endLocked,
        lastEndSampleAt: msg.data.blockTimestamp,
      };
    }
    return {
      ...market,
      outcome: msg.data.outcome,
      yesPoolKntq: msg.data.yesPoolKntq,
      noPoolKntq: msg.data.noPoolKntq,
      distributablePotKntq: msg.data.distributablePotKntq,
      burnFeeKntq: msg.data.burnFeeKntq,
      partnerFeeKntq: msg.data.partnerFeeKntq,
    };
  };

  // 1. Patch every cached market list query
  const listEntries = queryClient.getQueriesData<PredictMarketsResponse>({
    queryKey: ['pour', 'predict', 'markets'],
  });
  for (const [key, existing] of listEntries) {
    if (!existing || !Array.isArray(existing.markets)) continue;
    let changed = false;
    const nextMarkets = existing.markets.map((m) => {
      const updated = patchMarketSummary(m);
      if (updated !== m) changed = true;
      return updated;
    });
    if (changed) {
      queryClient.setQueryData<PredictMarketsResponse>(key, { markets: nextMarkets });
    }
  }

  // 2. Patch every cached market detail query
  const detailEntries = queryClient.getQueriesData<PredictMarketDetailResponse | null>({
    queryKey: ['pour', 'predict', 'market'],
  });
  for (const [key, existing] of detailEntries) {
    if (!existing?.market) continue;
    if (
      !marketMatchesWsEvent(
        existing.market,
        msg.data.marketKey,
        msg.data.deployment,
        msg.data.marketId,
      )
    ) {
      continue;
    }

    const updatedMarket = patchMarketSummary(existing.market);
    let recentBets = existing.recentBets;
    let checkpoints = existing.checkpoints;

    if (msg.type === 'predict_bet') {
      const alreadyExists = recentBets.some((b) => b.id === msg.data.id);
      if (!alreadyExists) {
        recentBets = [
          {
            id: msg.data.id,
            marketId: msg.data.marketId,
            bettor: getAddress(msg.data.bettor),
            side: msg.data.side,
            amountKntq: msg.data.amountKntq,
            blockNumber: msg.data.blockNumber,
            blockTimestamp: msg.data.blockTimestamp,
            txHash: msg.data.txHash,
            logIndex: msg.data.logIndex,
          },
          ...recentBets,
        ].slice(0, 50);
      }
    } else if (msg.type === 'predict_checkpoint') {
      const alreadyExists = checkpoints.some((c) => c.id === msg.data.id);
      if (!alreadyExists) {
        checkpoints = [
          ...checkpoints,
          {
            id: msg.data.id,
            marketId: msg.data.marketId,
            kind: msg.data.kind,
            sampleCount: msg.data.sampleCount,
            tickA: msg.data.tickA,
            tickB: msg.data.tickB,
            locked: msg.data.locked,
            actor: msg.data.actor ? getAddress(msg.data.actor) : null,
            blockNumber: msg.data.blockNumber,
            blockTimestamp: msg.data.blockTimestamp,
            txHash: msg.data.txHash,
            logIndex: msg.data.logIndex,
          },
        ].slice(-500);
      }
    }

    queryClient.setQueryData<PredictMarketDetailResponse>(key, {
      market: updatedMarket,
      recentBets,
      checkpoints,
    });
  }

  // 3. Re-hydrate canonical median3 start/end ticks when a Deathmatch lock completes
  if (
    msg.type === 'predict_checkpoint' &&
    msg.data.locked &&
    (msg.data.kind === 'deathmatch_start' || msg.data.kind === 'deathmatch_end')
  ) {
    void queryClient.invalidateQueries({ queryKey: ['pour', 'predict', 'markets'] });
    void queryClient.invalidateQueries({ queryKey: ['pour', 'predict', 'market'] });
  }

  // 4. Refresh user positions when a market resolves so claimable payouts appear
  if (msg.type === 'predict_resolved') {
    void queryClient.invalidateQueries({ queryKey: ['pour', 'predict', 'user'] });
  }
}

export interface UsePredictMarketsOptions {
  readonly enabled?: boolean;
  readonly subscribeLive?: boolean;
}

/** Fetches PourPredict markets from REST and keeps odds/checkpoints synced via WebSocket without RPC polling. */
export function usePredictMarkets(
  query: PredictMarketsQuery = {},
  options: UsePredictMarketsOptions = {},
) {
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const cfg = getWebConfig();
  const enabled = (options.enabled ?? true) && cfg.appLive && Boolean(cfg.apiUrl);
  const subscribeLive = options.subscribeLive ?? false;

  const handlePredictMessage = useCallback(
    (msg: WsServerMessage) => {
      applyPredictWsMessageToCache(queryClient, msg);
    },
    [queryClient],
  );

  const { connected: wsConnected } = useLiveStream({
    subscribeArena: false,
    subscribePredict: subscribeLive,
    onPredictMessage: handlePredictMessage,
    enabled: enabled && subscribeLive,
  });

  return useQuery({
    queryKey: pourQueryKeys.predictMarkets({
      token: query.token ? query.token.toLowerCase() : undefined,
      kind: query.kind ?? 'all',
      status: query.status ?? 'all',
      deployment: query.deployment ?? undefined,
      limit: query.limit ?? 50,
    }),
    queryFn: () => fetchPredictMarkets(query),
    enabled,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: enabled && isVisible && !wsConnected ? 20_000 : false,
    refetchIntervalInBackground: false,
  });
}

export interface UsePredictMarketDetailOptions {
  readonly deployment?: string;
  readonly enabled?: boolean;
}

/** Fetches a single PourPredict market detail + subscribes to `predict:<deployment>:<marketId>` live WS updates. */
export function usePredictMarketDetail(
  marketId: string | null | undefined,
  options: UsePredictMarketDetailOptions = {},
) {
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const cfg = getWebConfig();
  const trimmedId = marketId?.trim() || null;
  const enabled = (options.enabled ?? true) && Boolean(trimmedId) && cfg.appLive && Boolean(cfg.apiUrl);

  const wsChannel = trimmedId
    ? trimmedId.includes(':')
      ? `predict:${trimmedId}`
      : options.deployment
        ? `predict:${options.deployment}:${trimmedId}`
        : `predict:${trimmedId}`
    : null;

  const handlePredictMessage = useCallback(
    (msg: WsServerMessage) => {
      applyPredictWsMessageToCache(queryClient, msg);
    },
    [queryClient],
  );

  const { connected: wsConnected } = useLiveStream({
    subscribeArena: false,
    predictMarketChannel: wsChannel,
    onPredictMessage: handlePredictMessage,
    enabled,
  });

  return useQuery({
    queryKey: pourQueryKeys.predictMarketDetail(trimmedId ?? 'none', options.deployment),
    queryFn: () => fetchPredictMarketDetail(trimmedId!, { deployment: options.deployment }),
    enabled,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: enabled && isVisible && !wsConnected ? 20_000 : false,
    refetchIntervalInBackground: false,
  });
}

export interface UseUserPredictPositionsOptions {
  readonly deployment?: string;
  readonly enabled?: boolean;
}

/** Fetches a wallet's PourPredict stakes and claimable/refundable KNTQ payouts from `/v1/predict/user/:account`. */
export function useUserPredictPositions(
  account: Address | string | null | undefined,
  options: UseUserPredictPositionsOptions = {},
) {
  const isVisible = useDocumentVisible();
  const cfg = getWebConfig();
  const validAccount =
    account && isAddress(account) && getAddress(account) !== zeroAddress ? getAddress(account) : null;
  const enabled = (options.enabled ?? true) && validAccount !== null && cfg.appLive && Boolean(cfg.apiUrl);

  return useQuery({
    queryKey: pourQueryKeys.predictUserPositions(validAccount ?? zeroAddress, options.deployment),
    queryFn: () => fetchUserPredictPositions(validAccount!, { deployment: options.deployment }),
    enabled,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: enabled && isVisible ? 20_000 : false,
    refetchIntervalInBackground: false,
  });
}
