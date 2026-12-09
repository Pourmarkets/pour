import { CanonicalStatsSchema } from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import type { PourApiRepository } from '../store.js';

export interface StatsRouteDeps {
  readonly repo: PourApiRepository;
}

/** Registers canonical protocol KPI route (`GET /v1/stats`). */
export function registerStatsRoutes(app: FastifyInstance, deps: StatsRouteDeps): void {
  app.get('/v1/stats', async (_request, reply) => {
    const stats = await deps.repo.getCanonicalStats();
    const validated = CanonicalStatsSchema.parse(stats);
    return reply.code(200).send(validated);
  });
}
