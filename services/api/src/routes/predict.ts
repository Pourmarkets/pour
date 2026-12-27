import {
  AddressSchema,
  DEFAULT_DEPLOYMENT_ID,
  DecimalStringSchema,
  DeploymentIdSchema,
  PredictBetRowSchema,
  PredictCheckpointRowSchema,
  PredictMarketSummarySchema,
  PredictUserPositionSchema,
  UintStringSchema,
  getDefaultDeployment,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import { type Address, getAddress } from 'viem';
import { z } from 'zod';
import { HOT_ROUTE_CACHE_CONTROL, type SingleFlightTtlCache } from '../cache.js';
import type { ApiConfig } from '../config.js';
import { ApiError } from '../errors.js';
import type { PourApiRepository } from '../store.js';

export interface PredictRouteDeps {
  readonly config: ApiConfig;
  readonly repo: PourApiRepository;
  readonly readCache?: SingleFlightTtlCache;
}

const ListPredictMarketsQuerySchema = z.object({
  token: AddressSchema.optional(),
  kind: z.enum(['milestone', 'deathmatch', 'all']).default('all'),
  status: z.enum(['active', 'resolved', 'all']).default('all'),
  deployment: DeploymentIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const OptionalDeploymentQuerySchema = z.object({
  deployment: DeploymentIdSchema.optional(),
});

export const EnrichedPredictMarketSummarySchema = PredictMarketSummarySchema.extend({
  id: z.string().min(1),
  targetTickOffset: z.number().int(),
  tokenACurrentTick: z.number().int().nullable(),
  tokenAPriceUsd: DecimalStringSchema.nullable(),
  tokenAMarketCapUsd: DecimalStringSchema.nullable(),
  tokenBCurrentTick: z.number().int().nullable(),
  tokenBPriceUsd: DecimalStringSchema.nullable(),
  tokenBMarketCapUsd: DecimalStringSchema.nullable(),
});

export const PredictMarketsResponseSchema = z.object({
  markets: z.array(EnrichedPredictMarketSummarySchema),
});

export const PredictMarketDetailResponseSchema = z.object({
  market: EnrichedPredictMarketSummarySchema,
  recentBets: z.array(PredictBetRowSchema),
  checkpoints: z.array(PredictCheckpointRowSchema),
});

export const ApiPredictUserPositionSchema = PredictUserPositionSchema.extend({
  marketKey: z.string().min(1),
  deployment: DeploymentIdSchema,
  claimedPayoutKntq: UintStringSchema,
});

export const PredictUserPositionsResponseSchema = z.object({
  positions: z.array(ApiPredictUserPositionSchema),
});

const NUMERIC_MARKET_ID_PATTERN = /^\d{1,30}$/;
const QUALIFIED_MARKET_KEY_PATTERN = /^([a-z0-9][a-z0-9-]{0,31}):(\d{1,30})$/;

function resolveDefaultDeploymentId(config: ApiConfig): string {
  return config.deployments.length > 0 ? getDefaultDeployment(config.deployments).id : DEFAULT_DEPLOYMENT_ID;
}

function parseMarketKeyParam(rawParam: string, queryDeployment: string | undefined, defaultDeploymentId: string): string {
  const trimmed = rawParam.trim();
  if (NUMERIC_MARKET_ID_PATTERN.test(trimmed)) {
    const dep = queryDeployment ?? defaultDeploymentId;
    return `${dep}:${trimmed}`;
  }
  const qualified = QUALIFIED_MARKET_KEY_PATTERN.exec(trimmed);
  if (qualified) {
    const dep = qualified[1]!;
    const marketId = qualified[2]!;
    if (queryDeployment !== undefined && queryDeployment !== dep) {
      throw new ApiError(400, 'INVALID_MARKET_ID', 'Deployment query parameter conflicts with qualified market key');
    }
    return `${dep}:${marketId}`;
  }
  throw new ApiError(400, 'INVALID_MARKET_ID', 'Market ID must be a non-negative integer or "<deployment>:<marketId>"');
}

function parseAccountParam(raw: unknown): Address {
  const parsed = AddressSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(400, 'INVALID_ADDRESS', 'Invalid EVM account address');
  }
  return getAddress(parsed.data);
}

/** Registers PourPredict market discovery, detail, and user position routes (`/v1/predict/*`). */
export function registerPredictRoutes(app: FastifyInstance, deps: PredictRouteDeps): void {
  const defaultDeploymentId = resolveDefaultDeploymentId(deps.config);

  app.get('/v1/predict/markets', async (request, reply) => {
    const query = ListPredictMarketsQuerySchema.parse(request.query);
    const normalizedToken = query.token ? getAddress(query.token) : undefined;
    const cacheKey = `predict:markets:${normalizedToken ?? ''}:${query.kind}:${query.status}:${query.deployment ?? ''}:${query.limit}`;
    const load = async () =>
      PredictMarketsResponseSchema.parse({
        markets: await deps.repo.listPredictMarkets({
          token: normalizedToken,
          kind: query.kind,
          status: query.status,
          deployment: query.deployment,
          limit: query.limit,
        }),
      });
    const payload = deps.readCache ? await deps.readCache.getOrLoad(cacheKey, load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(payload);
  });

  app.get<{ Params: { marketId: string } }>('/v1/predict/markets/:marketId', async (request, reply) => {
    const query = OptionalDeploymentQuerySchema.parse(request.query);
    const marketKey = parseMarketKeyParam(request.params.marketId, query.deployment, defaultDeploymentId);
    const cacheKey = `predict:market:${marketKey}`;
    const load = async () => {
      const detail = await deps.repo.getPredictMarketDetail(marketKey);
      if (!detail) {
        throw new ApiError(404, 'MARKET_NOT_FOUND', `Predict market ${marketKey} was not found`);
      }
      return PredictMarketDetailResponseSchema.parse(detail);
    };
    const payload = deps.readCache ? await deps.readCache.getOrLoad(cacheKey, load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(payload);
  });

  app.get<{ Params: { account: string } }>('/v1/predict/user/:account', async (request, reply) => {
    const account = parseAccountParam(request.params.account);
    const query = OptionalDeploymentQuerySchema.parse(request.query);
    const positions = await deps.repo.listUserPredictPositions(account, query.deployment);
    return reply.code(200).send(PredictUserPositionsResponseSchema.parse({ positions }));
  });
}
