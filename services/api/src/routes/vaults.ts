import {
  DeploymentIdSchema,
  alphaVaultDetailResponseSchema,
  alphaVaultListResponseSchema,
  alphaVaultUserResponseSchema,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import { type Address, getAddress, isAddress } from 'viem';
import { z } from 'zod';
import { HOT_ROUTE_CACHE_CONTROL, type SingleFlightTtlCache } from '../cache.js';
import type { ApiConfig } from '../config.js';
import { ApiError } from '../errors.js';
import type { PourApiRepository } from '../store.js';

export interface VaultRouteDeps {
  readonly config: ApiConfig;
  readonly repo: PourApiRepository;
  readonly readCache?: SingleFlightTtlCache;
  readonly now?: () => number;
}

const ListVaultsQuerySchema = z.object({
  type: z.enum(['all', 'ai', 'human']).default('all'),
  sort: z.enum(['roi', 'tvl', 'drawdown']).default('roi'),
  deployment: DeploymentIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const OptionalDeploymentQuerySchema = z.object({
  deployment: DeploymentIdSchema.optional(),
});

function parseAddressParam(raw: unknown, message: string): Address {
  if (typeof raw !== 'string' || !isAddress(raw)) {
    throw new ApiError(400, 'INVALID_ADDRESS', message);
  }
  return getAddress(raw);
}

/** Registers KNTQ Alpha Vault discovery, detail, and user position routes (`/v1/vaults/*`). */
export function registerVaultRoutes(app: FastifyInstance, deps: VaultRouteDeps): void {
  app.get('/v1/vaults', async (request, reply) => {
    const query = ListVaultsQuerySchema.parse(request.query);
    const cacheKey = `vaults:list:${query.type}:${query.sort}:${query.deployment ?? ''}:${query.limit}:${query.offset}`;
    const load = async () =>
      alphaVaultListResponseSchema.parse(
        await deps.repo.listAlphaVaults({
          type: query.type,
          sort: query.sort,
          deployment: query.deployment,
          limit: query.limit,
          offset: query.offset,
          nowSeconds: deps.now ? deps.now() : undefined,
        }),
      );
    const payload = deps.readCache ? await deps.readCache.getOrLoad(cacheKey, load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(payload);
  });

  app.get<{ Params: { account: string } }>('/v1/vaults/user/:account', async (request, reply) => {
    const account = parseAddressParam(request.params.account, 'Invalid EVM account address');
    const query = OptionalDeploymentQuerySchema.parse(request.query);
    const cacheKey = `vaults:user:${account}:${query.deployment ?? ''}`;
    const load = async () =>
      alphaVaultUserResponseSchema.parse(
        await deps.repo.getAlphaVaultUserPositions(account, {
          deployment: query.deployment,
          nowSeconds: deps.now ? deps.now() : undefined,
        }),
      );
    const payload = deps.readCache ? await deps.readCache.getOrLoad(cacheKey, load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(payload);
  });

  app.get<{ Params: { address: string } }>('/v1/vaults/:address', async (request, reply) => {
    const address = parseAddressParam(request.params.address, 'Invalid EVM vault address');
    const query = OptionalDeploymentQuerySchema.parse(request.query);
    const cacheKey = `vaults:detail:${address}:${query.deployment ?? ''}`;
    const load = async () => {
      const detail = await deps.repo.getAlphaVaultDetail(address, {
        deployment: query.deployment,
        nowSeconds: deps.now ? deps.now() : undefined,
      });
      if (!detail) {
        throw new ApiError(404, 'VAULT_NOT_FOUND', `Alpha vault ${address} was not found`);
      }
      return alphaVaultDetailResponseSchema.parse(detail);
    };
    const payload = deps.readCache ? await deps.readCache.getOrLoad(cacheKey, load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(payload);
  });
}
