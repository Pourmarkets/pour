import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ELYSIUM_MAINNET, ELYSIUM_TESTNET, assertRpcChainId, sanitizeErrorMessage } from '@pour/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type PublicClient, createPublicClient, http, zeroAddress } from 'viem';
import { buildApiApp } from './app.js';
import { loadApiConfig } from './config.js';
import { type RealtimeBroadcaster, createRealtimeBroadcaster } from './realtime.js';
import { createViemCtoOnChainReader } from './routes/cto.js';
import { createViemFillerOnChainReader } from './routes/filler.js';
import { createViemUsedSaltChecker } from './routes/salts.js';
import { createViemSocialNonceReader, createXOAuthClient } from './routes/social.js';
import { type ApiDbHandle, PostgresApiRepository, createApiDb } from './store.js';
import type { WsHub } from './ws.js';

export * from './config.js';
export * from './cache.js';
export * from './errors.js';
export * from './images.js';
export * from './realtime.js';
export * from './store.js';
export * from './ws.js';
export * from './app.js';
export * from './routes/stats.js';
export * from './routes/filler.js';
export * from './routes/tokens.js';
export * from './routes/cto.js';
export * from './routes/arena.js';
export * from './routes/predict.js';
export * from './routes/vaults.js';
export * from './routes/social.js';
export * from './routes/salts.js';

export interface ApiServiceHandle {
  readonly app: FastifyInstance;
  readonly wsHub: WsHub;
  readonly realtime: RealtimeBroadcaster;
  readonly dbHandle: ApiDbHandle;
  shutdown(): Promise<void>;
}

export const API_LOGGER_REDACT_PATHS: readonly string[] = [
  'req.remoteAddress',
  'req.remotePort',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-pour-signature"]',
  '*.rpcUrl',
  '*.databaseUrl',
  '*.privateKey',
  '*.clientSecret',
];

/** Privacy-preserving Fastify Pino logger config that omits user IPs, query strings, and secrets. */
export function createApiLoggerOptions() {
  return {
    redact: [...API_LOGGER_REDACT_PATHS],
    serializers: {
      req(request: Pick<FastifyRequest, 'method' | 'url' | 'hostname'>) {
        const rawUrl = typeof request.url === 'string' ? request.url : '';
        const qIdx = rawUrl.indexOf('?');
        return {
          method: request.method,
          url: qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl,
          hostname: request.hostname,
        };
      },
    },
  };
}

export interface StartApiServiceOptions {
  readonly dbHandle?: ApiDbHandle;
  readonly publicClient?: PublicClient;
  readonly skipChainIdCheck?: boolean;
}

/** Boots the Fastify 5 POUR API server with Postgres repository, OAuth client, and graceful shutdown. */
export async function startApiService(
  env: NodeJS.ProcessEnv = process.env,
  options: StartApiServiceOptions = {},
): Promise<ApiServiceHandle> {
  const config = loadApiConfig(env);
  const ownsDb = !options.dbHandle;
  const dbHandle = options.dbHandle ?? createApiDb(config.databaseUrl);
  const chain = config.chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const publicClient =
    options.publicClient ??
    createPublicClient({
      chain,
      transport: http(config.rpcUrl, { timeout: 10_000 }),
    });
  if (!options.skipChainIdCheck) {
    try {
      await assertRpcChainId(publicClient, config.chainId, 'api');
    } catch (error) {
      if (ownsDb) {
        await dbHandle.close();
      }
      throw error;
    }
  }
  const repo = new PostgresApiRepository(dbHandle.db, {
    hypeUsdPrice: config.hypeUsdPrice,
    assetFilters: config.assetFilters,
    deployments: config.deployments,
  });

  const xOAuthClient =
    config.xClientId && config.xClientSecret
      ? createXOAuthClient({
          clientId: config.xClientId,
          clientSecret: config.xClientSecret,
        })
      : null;

  const fallbackSocialFeeVault =
    config.contracts.socialFeeVault !== zeroAddress
      ? config.contracts.socialFeeVault
      : (config.deployments.find((d) => d.contracts.socialFeeVault !== zeroAddress)?.contracts
          .socialFeeVault ?? zeroAddress);

  const socialNonceReader =
    fallbackSocialFeeVault !== zeroAddress
      ? createViemSocialNonceReader({
          chainId: config.chainId,
          rpcUrl: config.rpcUrl,
          socialFeeVault: fallbackSocialFeeVault,
          publicClient,
        })
      : null;

  const usedSaltChecker =
    config.contracts.launchFactory !== zeroAddress
      ? createViemUsedSaltChecker({
          chainId: config.chainId,
          rpcUrl: config.rpcUrl,
          launchFactory: config.contracts.launchFactory,
          publicClient,
        })
      : null;

  const fillerOnChainReader =
    config.contracts.hardAssetFiller !== zeroAddress
      ? createViemFillerOnChainReader({
          chainId: config.chainId,
          rpcUrl: config.rpcUrl,
          hardAssetFiller: config.contracts.hardAssetFiller,
          publicClient,
        })
      : null;

  const fallbackCtoHook =
    config.contracts.launchHook !== zeroAddress
      ? config.contracts.launchHook
      : (config.deployments.find((d) => d.supportsCto && d.contracts.launchHook !== zeroAddress)?.contracts
          .launchHook ?? zeroAddress);

  const ctoOnChainReader =
    fallbackCtoHook !== zeroAddress
      ? createViemCtoOnChainReader(publicClient, fallbackCtoHook)
      : null;

  const rpcHealthCheck = async () => {
    try {
      const blockNumber = await publicClient.getBlockNumber();
      return { ok: true, blockNumber: blockNumber.toString() };
    } catch {
      return { ok: false };
    }
  };

  const { app, wsHub, readCache } = buildApiApp({
    config,
    repo,
    xOAuthClient,
    socialNonceReader,
    usedSaltChecker,
    fillerOnChainReader,
    ctoOnChainReader,
    rpcHealthCheck,
    logger: config.nodeEnv !== 'test' ? createApiLoggerOptions() : false,
  });

  await app.listen({
    host: config.host,
    port: config.port,
  });

  const realtime = createRealtimeBroadcaster({
    repo,
    wsHub,
    readCache,
    onError: (error) => {
      app.log.warn({ err: sanitizeErrorMessage(error) }, 'realtime broadcast poll failed');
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
          if (ownsDb) {
            await dbHandle.close();
          }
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
      console.error('[api] fatal startup error:', sanitizeErrorMessage(error));
      process.exit(1);
    });
}
