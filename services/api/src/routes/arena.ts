import { ArenaLeaderboardSchema, CHALLENGE_WINDOW, EPOCH_DURATION } from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import { HOT_ROUTE_CACHE_CONTROL, type SingleFlightTtlCache } from '../cache.js';
import { ApiError } from '../errors.js';
import type { PourApiRepository } from '../store.js';

export interface ArenaRouteDeps {
  readonly repo: PourApiRepository;
  readonly readCache?: SingleFlightTtlCache;
}

const EPOCH_PATTERN = /^\d+$/;
export const MAX_SAFE_ARENA_EPOCH =
  Math.floor((Number.MAX_SAFE_INTEGER - Number(CHALLENGE_WINDOW)) / Number(EPOCH_DURATION)) - 1;

function parseEpochParam(raw: string): number {
  if (!EPOCH_PATTERN.test(raw)) {
    throw new ApiError(400, 'INVALID_EPOCH', 'Arena epoch must be a non-negative integer');
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_SAFE_ARENA_EPOCH) {
    throw new ApiError(400, 'INVALID_EPOCH', 'Arena epoch exceeds safe integer bounds');
  }
  return parsed;
}

/** Registers Daily Arena leaderboard routes (`/v1/arena/current` and `/v1/arena/:epoch`). */
export function registerArenaRoutes(app: FastifyInstance, deps: ArenaRouteDeps): void {
  app.get('/v1/arena/current', async (_request, reply) => {
    const load = async () => ArenaLeaderboardSchema.parse(await deps.repo.getArenaLeaderboard());
    const validated = deps.readCache ? await deps.readCache.getOrLoad('arena:current', load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(validated);
  });

  app.get<{ Params: { epoch: string } }>('/v1/arena/:epoch', async (request, reply) => {
    const epoch = parseEpochParam(request.params.epoch);
    const load = async () => ArenaLeaderboardSchema.parse(await deps.repo.getArenaLeaderboard(epoch));
    const validated = deps.readCache ? await deps.readCache.getOrLoad(`arena:${epoch}`, load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(validated);
  });
}
