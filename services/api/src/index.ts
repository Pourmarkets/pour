import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { zeroAddress } from 'viem';
import { buildApiApp } from './app.js';
import { loadApiConfig } from './config.js';
import { type RealtimeBroadcaster, createRealtimeBroadcaster } from './realtime.js';
import { createViemUsedSaltChecker } from './routes/salts.js';
import { createViemSocialNonceReader, createXOAuthClient } from './routes/social.js';
import { type ApiDbHandle, PostgresApiRepository, createApiDb } from './store.js';
import type { WsHub } from './ws.js';

export * from './config.js';
export * from './errors.js';
export * from './images.js';
export * from './realtime.js';
export * from './store.js';
export * from './ws.js';
export * from './app.js';
export * from './routes/stats.js';
export * from './routes/tokens.js';
export * from './routes/arena.js';
export * from './routes/social.js';
export * from './routes/salts.js';

export interface ApiServiceHandle {
  readonly app: FastifyInstance;
  readonly wsHub: WsHub;
  readonly realtime: RealtimeBroadcaster;
  readonly dbHandle: ApiDbHandle;
  shutdown(): Promise<void>;
}

/** Boots the Fastify 5 POUR API server with Postgres repository, OAuth client, and graceful shutdown. */
export async function startApiService(env: NodeJS.ProcessEnv = process.env): Promise<ApiServiceHandle> {
  const config = loadApiConfig(env);
  const dbHandle = createApiDb(config.databaseUrl);
  const repo = new PostgresApiRepository(dbHandle.db, {
    hypeUsdPrice: config.hypeUsdPrice,
    quoteUsdPrices: config.quoteUsdPrices,
    assetFilters: config.assetFilters,
  });

  const xOAuthClient =
    config.xClientId && config.xClientSecret
      ? createXOAuthClient({
          clientId: config.xClientId,
          clientSecret: config.xClientSecret,
        })
      : null;

  const socialNonceReader =
    config.contracts.socialFeeVault !== zeroAddress
      ? createViemSocialNonceReader({
          chainId: config.chainId,
          rpcUrl: config.rpcUrl,
          socialFeeVault: config.contracts.socialFeeVault,
        })
      : null;

  const usedSaltChecker =
    config.contracts.launchFactory !== zeroAddress
      ? createViemUsedSaltChecker({
          chainId: config.chainId,
          rpcUrl: config.rpcUrl,
          launchFactory: config.contracts.launchFactory,
        })
      : null;

  const { app, wsHub } = buildApiApp({
    config,
    repo,
    xOAuthClient,
    socialNonceReader,
    usedSaltChecker,
    logger: config.nodeEnv !== 'test',
  });

  await app.listen({
    host: config.host,
    port: config.port,
  });

  const realtime = createRealtimeBroadcaster({
    repo,
    wsHub,
    onError: (error) => {
      app.log.warn({ err: error }, 'realtime broadcast poll failed');
    },
  });
  realtime.start();

  let shutdownPromise: Promise<void> | null = null;
  return {
    app,
    wsHub,
    realtime,
    dbHandle,
    shutdown(): Promise<void> {
      if (!shutdownPromise) {
        shutdownPromise = (async () => {
          realtime.stop();
          wsHub.closeAll();
          await app.close();
          await dbHandle.close();
        })();
      }
      return shutdownPromise;
    },
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isMainModule()) {
  startApiService()
    .then((service) => {
      let shuttingDown = false;
      const handleSignal = async (signal: string): Promise<void> => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.info(`[api] received ${signal}, shutting down cleanly`);
        await service.shutdown();
        process.exit(0);
      };
      process.once('SIGINT', () => void handleSignal('SIGINT'));
      process.once('SIGTERM', () => void handleSignal('SIGTERM'));
    })
    .catch((error: unknown) => {
      console.error('[api] fatal startup error:', error);
      process.exit(1);
    });
}
