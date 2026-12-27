import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import * as schema from './schema.js';

export {
  predictBets,
  predictCheckpoints,
  predictClaims,
  predictMarkets,
  type NewPredictBetRow,
  type NewPredictCheckpointRow,
  type NewPredictClaimRow,
  type NewPredictMarketRow,
  type PredictBetRow,
  type PredictCheckpointRow,
  type PredictClaimRow,
  type PredictMarketRow,
} from './schema.js';

export type IndexerDatabase = PostgresJsDatabase<typeof schema>;
export type AnyIndexerDatabase<TQueryResult extends PgQueryResultHKT = PgQueryResultHKT> = PgDatabase<
  TQueryResult,
  typeof schema
>;

export interface IndexerDbHandle {
  readonly db: IndexerDatabase;
  readonly sql: Sql;
  close(): Promise<void>;
}

export interface CreateIndexerDbOptions {
  readonly maxConnections?: number;
  readonly idleTimeoutSeconds?: number;
  readonly connectTimeoutSeconds?: number;
}

/** Creates a pooled Drizzle + `postgres` client handle with deterministic shutdown. */
export function createIndexerDb(databaseUrl: string, options: CreateIndexerDbOptions = {}): IndexerDbHandle {
  const sql = postgres(databaseUrl, {
    max: options.maxConnections ?? 10,
    idle_timeout: options.idleTimeoutSeconds ?? 20,
    connect_timeout: options.connectTimeoutSeconds ?? 10,
  });
  const db = drizzle(sql, { schema });

  return {
    db,
    sql,
    async close(): Promise<void> {
      await sql.end({ timeout: 5 });
    },
  };
}
