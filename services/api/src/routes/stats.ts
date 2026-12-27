import { CanonicalStatsSchema } from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import { HOT_ROUTE_CACHE_CONTROL, type SingleFlightTtlCache } from '../cache.js';
import type { PourApiRepository } from '../store.js';

export interface StatsRouteDeps {
  readonly repo: PourApiRepository;
  readonly readCache?: SingleFlightTtlCache;
}

/** Registers canonical protocol KPI route (`GET /v1/stats`). */
export function registerStatsRoutes(app: FastifyInstance, deps: StatsRouteDeps): void {
  app.get('/v1/stats', async (_request, reply) => {
    const load = async () => CanonicalStatsSchema.parse(await deps.repo.getCanonicalStats());
    const validated = deps.readCache ? await deps.readCache.getOrLoad('stats', load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(validated);
  });
}
