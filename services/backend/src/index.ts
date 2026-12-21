import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type ApiServiceHandle, type StartApiServiceOptions, startApiService } from '@pour/api';
import {
  type CtoSecurityEvent,
  type IndexerServiceHandle,
  type StartIndexerServiceOptions,
  formatCtoSecurityAlert,
  startIndexerService,
} from '@pour/indexer';
import { type IndexerDbHandle, createIndexerDb } from '@pour/indexer/db';
import {
  KEEPER_HTTP_RETRY,
  KEEPER_MULTICALL_BATCH,
  type KeeperServiceHandle,
  LowGasAlerter,
  type StartKeeperServiceOptions,
  startKeeperService,
} from '@pour/keeper';
import { ELYSIUM_MAINNET, ELYSIUM_TESTNET, assertRpcChainId, sanitizeErrorMessage } from '@pour/shared';
import { type PublicClient, createPublicClient, http } from 'viem';

export interface BackendToggles {
  readonly runApi: boolean;
  readonly runIndexer: boolean;
  readonly runKeeper: boolean;
}

function parseToggle(raw: string | undefined, name: string): boolean {
  if (raw === undefined || raw.trim() === '') return true;
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === '1') return true;
  if (lower === 'false' || lower === '0') return false;
  throw new Error(`${name} must be "true" or "false", got "${raw}"`);
}

/** Parses `BACKEND_RUN_API`, `BACKEND_RUN_INDEXER`, and `BACKEND_RUN_KEEPER` (all default `true`). */
export function parseBackendToggles(env: NodeJS.ProcessEnv = process.env): BackendToggles {
  return {
    runApi: parseToggle(env.BACKEND_RUN_API, 'BACKEND_RUN_API'),
    runIndexer: parseToggle(env.BACKEND_RUN_INDEXER, 'BACKEND_RUN_INDEXER'),
    runKeeper: parseToggle(env.BACKEND_RUN_KEEPER, 'BACKEND_RUN_KEEPER'),
  };
}

function resolveRpcConfig(env: NodeJS.ProcessEnv): { readonly chainId: 99901 | 99801; readonly rpcUrl: string } {
  const chainId: 99901 | 99801 = env.CHAIN_ID?.trim() === '99801' ? 99801 : 99901;
  const chain = chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const fallbackRpc =
    chainId === 99801
      ? (env.ELYSIUM_TESTNET_RPC_URL ?? env.ELYSIUM_RPC_URL ?? chain.rpcUrls.default.http[0]!)
      : (env.ELYSIUM_RPC_URL ?? chain.rpcUrls.default.http[0]!);
  const rpcUrl = (env.RPC_URL?.trim() || fallbackRpc).trim();
  return { chainId, rpcUrl };
}

export interface SharedRpcClientCache {
  getClient(chainId: 99901 | 99801, rpcUrl: string): PublicClient;
  getMulticallClient?(chainId: 99901 | 99801, rpcUrl: string): PublicClient;
  readonly size: number;
}

/** Caches one plain `PublicClient` and one multicall-batched read `PublicClient` per `(chainId, rpcUrl)`. */
export function createSharedRpcClientCache(
  factory?: (chainId: 99901 | 99801, rpcUrl: string) => PublicClient,
): SharedRpcClientCache {
  const clients = new Map<string, PublicClient>();
  const multicallClients = new Map<string, PublicClient>();
  return {
    getClient(chainId: 99901 | 99801, rpcUrl: string): PublicClient {
      const normalizedUrl = rpcUrl.trim();
      const key = `${chainId}:${normalizedUrl}`;
      const existing = clients.get(key);
      if (existing) return existing;
      const created = factory
        ? factory(chainId, normalizedUrl)
        : createPublicClient({
            chain: chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET,
            transport: http(normalizedUrl, { timeout: 15_000 }),
          });
      clients.set(key, created);
      return created;
    },
    getMulticallClient(chainId: 99901 | 99801, rpcUrl: string): PublicClient {
      const normalizedUrl = rpcUrl.trim();
      const key = `${chainId}:${normalizedUrl}`;
      const existing = multicallClients.get(key);
      if (existing) return existing;
      const created = factory
        ? factory(chainId, normalizedUrl)
        : createPublicClient({
            chain: chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET,
            batch: { multicall: KEEPER_MULTICALL_BATCH },
            transport: http(normalizedUrl, { timeout: 15_000, ...KEEPER_HTTP_RETRY }),
          });
      multicallClients.set(key, created);
      return created;
    },
    get size(): number {
      return clients.size;
    },
  };
}

export interface BackendServiceDeps {
  readonly createDb?: (databaseUrl: string) => IndexerDbHandle;
  readonly rpcCache?: SharedRpcClientCache;
  readonly startApi?: (
    env: NodeJS.ProcessEnv,
    options: StartApiServiceOptions,
  ) => Promise<ApiServiceHandle>;
  readonly startIndexer?: (
    env: NodeJS.ProcessEnv,
    options: StartIndexerServiceOptions,
  ) => Promise<IndexerServiceHandle>;
  readonly startKeeper?: (
    env: NodeJS.ProcessEnv,
    options: StartKeeperServiceOptions,
  ) => KeeperServiceHandle | Promise<KeeperServiceHandle>;
}

export interface BackendServiceHandle {
  readonly toggles: BackendToggles;
  readonly api: ApiServiceHandle | null;
  readonly indexer: IndexerServiceHandle | null;
  readonly keeper: KeeperServiceHandle | null;
  readonly dbHandle: IndexerDbHandle | null;
  readonly rpcCache: SharedRpcClientCache;
  shutdown(): Promise<void>;
}

/**
 * Starts the enabled POUR backend components (API, Indexer, Keeper) in a single Node process
 * with one shared Postgres pool and one shared viem client per RPC URL.
 */
export async function startBackendService(
  env: NodeJS.ProcessEnv = process.env,
  deps: BackendServiceDeps = {},
): Promise<BackendServiceHandle> {
  const toggles = parseBackendToggles(env);
  if (!toggles.runApi && !toggles.runIndexer && !toggles.runKeeper) {
    throw new Error(
      'At least one of BACKEND_RUN_API, BACKEND_RUN_INDEXER, or BACKEND_RUN_KEEPER must be true',
    );
  }

  const databaseUrl = env.DATABASE_URL?.trim();
  const needsDb = Boolean(databaseUrl) && (toggles.runApi || toggles.runIndexer || toggles.runKeeper);
  // Keep pool compact for 512 MB Railway free-tier containers while supporting all 3 components.
  const dbHandle = needsDb
    ? (deps.createDb ?? ((url: string) => createIndexerDb(url, { maxConnections: 6 })))(databaseUrl!)
    : null;

  const rpcCache = deps.rpcCache ?? createSharedRpcClientCache();
  const { chainId, rpcUrl } = resolveRpcConfig(env);
  const sharedPublicClient = rpcCache.getClient(chainId, rpcUrl);

  const apiStarter = deps.startApi ?? startApiService;
  const indexerStarter = deps.startIndexer ?? startIndexerService;
  const keeperStarter = deps.startKeeper ?? startKeeperService;

  let api: ApiServiceHandle | null = null;
  let indexer: IndexerServiceHandle | null = null;
  let keeper: KeeperServiceHandle | null = null;

  const shutdownOrdered = async (): Promise<void> => {
    const errors: unknown[] = [];
    if (keeper) {
      try {
        await keeper.shutdown();
      } catch (err) {
        errors.push(err);
      }
    }
    if (indexer) {
      try {
        await indexer.shutdown();
      } catch (err) {
        errors.push(err);
      }
    }
    if (api) {
      try {
        await api.shutdown();
      } catch (err) {
        errors.push(err);
      }
    }
    if (dbHandle) {
      try {
        await dbHandle.close();
      } catch (err) {
        errors.push(err);
      }
    }
    if (errors.length > 0) {
      throw errors[0];
    }
  };

  try {
    await assertRpcChainId(sharedPublicClient, chainId, 'backend');
    if (toggles.runApi) {
      api = await apiStarter(env, {
        dbHandle: dbHandle ?? undefined,
        publicClient: sharedPublicClient,
        skipChainIdCheck: true,
      });
    }
    if (toggles.runIndexer) {
      const telegramBotToken =
        env.TELEGRAM_OPS_BOT_TOKEN?.trim() || env.TELEGRAM_BOT_TOKEN?.trim() || null;
      const telegramChatId =
        env.TELEGRAM_OPS_CHAT_ID?.trim() || env.TELEGRAM_CHAT_ID?.trim() || null;
      const ctoAlerter =
        telegramBotToken && telegramChatId
          ? new LowGasAlerter({
              chainId,
              telegramBotToken,
              telegramChatId,
              dryRun: false,
              // Indexer logs [ALERT][cto] before invoking onCtoSecurityEvent.
              logger: { warn: () => {} },
            })
          : null;
      indexer = await indexerStarter(env, {
        dbHandle: dbHandle ?? undefined,
        publicClient: sharedPublicClient,
        skipChainIdCheck: true,
        onCtoSecurityEvent: ctoAlerter
          ? async (event: CtoSecurityEvent) => {
              const key = `cto:${event.kind}:${event.tokenAddress.toLowerCase()}:${event.txHash.toLowerCase()}`;
              await ctoAlerter.sendOpsAlert(formatCtoSecurityAlert(event), key);
            }
          : undefined,
      });
    }
    if (toggles.runKeeper) {
      const keeperReadClient =
        rpcCache.getMulticallClient?.(chainId, rpcUrl) ?? sharedPublicClient;
      keeper = await keeperStarter(env, {
        dbHandle: dbHandle ?? undefined,
        publicClient: keeperReadClient,
        sendPublicClient: sharedPublicClient,
        skipChainIdCheck: true,
      });
    }
  } catch (error) {
    try {
      await shutdownOrdered();
    } catch {
      // Preserve primary startup error
    }
    throw error;
  }

  let shutdownPromise: Promise<void> | null = null;
  return {
    toggles,
    api,
    indexer,
    keeper,
    dbHandle,
    rpcCache,
    shutdown(): Promise<void> {
      if (!shutdownPromise) {
        shutdownPromise = shutdownOrdered();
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
  let activeService: BackendServiceHandle | null = null;
  let shuttingDown = false;

  const terminate = async (reason: string, exitCode: number): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    const logFn = exitCode === 0 ? console.info : console.error;
    logFn(`[backend] shutting down (${reason})`);
    try {
      if (activeService) {
        await activeService.shutdown();
      }
    } catch (err: unknown) {
      console.error('[backend] shutdown error:', sanitizeErrorMessage(err));
      process.exit(1);
    }
    process.exit(exitCode);
  };

  process.once('SIGINT', () => void terminate('SIGINT', 0));
  process.once('SIGTERM', () => void terminate('SIGTERM', 0));
  process.once('uncaughtException', (error: unknown) => {
    console.error('[backend] uncaught exception:', sanitizeErrorMessage(error));
    void terminate('uncaughtException', 1);
  });
  process.once('unhandledRejection', (reason: unknown) => {
    console.error('[backend] unhandled rejection:', sanitizeErrorMessage(reason));
    void terminate('unhandledRejection', 1);
  });

  startBackendService()
    .then((service) => {
      activeService = service;
      const enabled = [
        service.toggles.runApi ? 'api' : null,
        service.toggles.runIndexer ? 'indexer' : null,
        service.toggles.runKeeper ? 'keeper' : null,
      ]
        .filter(Boolean)
        .join(',');
      console.info(`[backend] started components: ${enabled}`);
    })
    .catch((error: unknown) => {
      console.error('[backend] fatal startup error:', sanitizeErrorMessage(error));
      process.exit(1);
    });
}
