import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ELYSIUM_MAINNET, ELYSIUM_TESTNET, assertRpcChainId, sanitizeErrorMessage } from '@pour/shared';
import { type PublicClient, createPublicClient, http } from 'viem';
import { loadIndexerConfig } from './config.js';
import { createIndexerDb, type IndexerDbHandle } from './db/client.js';
import { type CtoSecurityEvent, ElysiumIndexer, createViemIndexerRpcClient } from './ingest.js';
import { PostgresIndexerStore } from './store.js';

export * from './config.js';
export * from './db/schema.js';
export * from './db/client.js';
export * from './candles.js';
export * from './decoder.js';
export * from './multicall.js';
export * from './price.js';
export * from './store.js';
export * from './ingest.js';

export interface IndexerServiceHandle {
  readonly indexer: ElysiumIndexer;
  readonly indexers: readonly ElysiumIndexer[];
  readonly dbHandle: IndexerDbHandle;
  shutdown(): Promise<void>;
}

export interface StartIndexerServiceOptions {
  readonly dbHandle?: IndexerDbHandle;
  readonly publicClient?: PublicClient;
  readonly skipChainIdCheck?: boolean;
  readonly onCtoSecurityEvent?: (event: CtoSecurityEvent) => void | Promise<void>;
}

/** Boots the Drizzle-backed Elysium (~100 ms blocks) indexer service with deterministic shutdown. */
export async function startIndexerService(
  env: NodeJS.ProcessEnv = process.env,
  options: StartIndexerServiceOptions = {},
): Promise<IndexerServiceHandle> {
  const config = loadIndexerConfig(env);
  const ownsDb = !options.dbHandle;
  const dbHandle = options.dbHandle ?? createIndexerDb(config.databaseUrl);
  const chain = config.chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const publicClient =
    options.publicClient ??
    createPublicClient({
      chain,
      transport: http(config.rpcUrl, { timeout: 10_000 }),
    });
  if (!options.skipChainIdCheck) {
    try {
      await assertRpcChainId(publicClient, config.chainId, 'indexer');
    } catch (error) {
      if (ownsDb) {
        await dbHandle.close();
      }
      throw error;
    }
  }
  const rpc = createViemIndexerRpcClient(publicClient);
  const store = new PostgresIndexerStore(dbHandle.db);

  const indexers = config.deployments.map(
    (deployment) =>
      new ElysiumIndexer({
        config,
        deployment,
        rpc,
        store,
        onError: (error) => {
          console.error(`[indexer:${deployment.id}] sync cycle failed:`, sanitizeErrorMessage(error));
        },
        onCtoSecurityEvent: deployment.supportsCto ? options.onCtoSecurityEvent : undefined,
      }),
  );

  const defaultIndex = config.deployments.findIndex((dep) => dep.isDefault);
  const defaultIndexer = indexers[defaultIndex >= 0 ? defaultIndex : 0]!;

  await Promise.all(indexers.map((idx) => idx.start()));

  let shutdownPromise: Promise<void> | null = null;
  return {
    indexer: defaultIndexer,
    indexers,
    dbHandle,
    shutdown(): Promise<void> {
      if (!shutdownPromise) {
        shutdownPromise = (async () => {
          await Promise.all(indexers.map((idx) => idx.stop()));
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
  startIndexerService()
    .then((service) => {
      let shuttingDown = false;
      const handleSignal = async (signal: string): Promise<void> => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.info(`[indexer] received ${signal}, shutting down cleanly`);
        await service.shutdown();
        process.exit(0);
      };
      process.once('SIGINT', () => void handleSignal('SIGINT'));
      process.once('SIGTERM', () => void handleSignal('SIGTERM'));
    })
    .catch((error: unknown) => {
      console.error('[indexer] fatal startup error:', sanitizeErrorMessage(error));
      process.exit(1);
    });
}
