import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { IndexerDbHandle } from '@pour/indexer/db';
import { indexerState } from '@pour/indexer/schema';
import {
  ELYSIUM_ADDRESSES,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  EPOCH_DURATION,
  assertRpcChainId,
  sanitizeErrorMessage,
} from '@pour/shared';
import { eq } from 'drizzle-orm';
import { type Address, type PublicClient, createPublicClient, formatEther, http, zeroAddress } from 'viem';
import { LowGasAlerter } from './alerts.js';
import { loadKeeperConfig } from './config.js';
import {
  PostgresKeeperTargetsProvider,
  createKeeperDbHandle,
  createViemKeeperGateway,
  queryRecentFillerFillsSummary,
} from './gateway.js';
import { KeeperRunner, type KeeperTargetsProvider } from './runner.js';

export * from './config.js';
export * from './alerts.js';
export * from './errors.js';
export * from './dividendLoop.js';
export * from './fillerLoop.js';
export * from './hookLoop.js';
export * from './arenaLoop.js';
export * from './arenaAssetLoop.js';
export * from './buybackLoop.js';
export * from './quoter.js';
export * from './runner.js';
export * from './txManager.js';
export * from './gateway.js';

export interface KeeperServiceHandle {
  readonly runner: KeeperRunner;
  readonly dbHandle: IndexerDbHandle | null;
  shutdown(): Promise<void>;
}

export interface StartKeeperServiceOptions {
  readonly dbHandle?: IndexerDbHandle;
  readonly publicClient?: PublicClient;
  readonly skipChainIdCheck?: boolean;
}

export interface KeeperStartupSelfCheckOptions {
  readonly keeperAddress: Address | null;
  readonly dryRun: boolean;
  readonly getKeeperBalance: (address: Address) => Promise<bigint>;
  readonly lowGasAlerter: LowGasAlerter;
  readonly getLastProcessedBlock?: () => Promise<bigint | null>;
  readonly getPendingConversionsCount?: () => Promise<number>;
  readonly getPendingArenaAssets?: () => Promise<ReadonlyArray<{ readonly asset: Address; readonly pending: bigint }>>;
  readonly logger?: { info(message: string): void; warn(message: string): void };
}

export interface KeeperStartupSelfCheckResult {
  readonly balanceWei: bigint | null;
  readonly lastProcessedBlock: bigint | null;
  readonly pendingConversions: number;
  readonly pendingArenaAssets: ReadonlyArray<{ readonly asset: Address; readonly pending: bigint }>;
}

/** Logs keeper wallet balance, last processed block, pending dividend conversions, and pending non-HYPE Arena balances. */
export async function runKeeperStartupSelfCheck(
  options: KeeperStartupSelfCheckOptions,
): Promise<KeeperStartupSelfCheckResult> {
  const logger = options.logger ?? console;
  let balanceWei: bigint | null = null;
  let lastProcessedBlock: bigint | null = null;
  let pendingConversions = 0;
  let pendingArenaAssets: ReadonlyArray<{ readonly asset: Address; readonly pending: bigint }> = [];

  if (options.keeperAddress) {
    try {
      balanceWei = await options.getKeeperBalance(options.keeperAddress);
      await options.lowGasAlerter.checkBalance(options.keeperAddress, balanceWei);
    } catch (error: unknown) {
      logger.warn(`[keeper][startup] balance check failed: ${sanitizeErrorMessage(error)}`);
    }
  }

  if (options.getLastProcessedBlock) {
    try {
      lastProcessedBlock = await options.getLastProcessedBlock();
    } catch (error: unknown) {
      logger.warn(`[keeper][startup] lastProcessedBlock check failed: ${sanitizeErrorMessage(error)}`);
    }
  }

  if (options.getPendingConversionsCount) {
    try {
      pendingConversions = await options.getPendingConversionsCount();
    } catch (error: unknown) {
      logger.warn(`[keeper][startup] pendingConversions check failed: ${sanitizeErrorMessage(error)}`);
    }
  }

  if (options.getPendingArenaAssets) {
    try {
      pendingArenaAssets = await options.getPendingArenaAssets();
    } catch (error: unknown) {
      logger.warn(`[keeper][startup] pendingArenaAssets check failed: ${sanitizeErrorMessage(error)}`);
    }
  }

  const addrLabel = options.keeperAddress ?? 'none';
  const balanceLabel = balanceWei !== null ? formatEther(balanceWei) : 'unknown';
  const blockLabel = lastProcessedBlock !== null ? lastProcessedBlock.toString() : 'unknown';
  const arenaLabel =
    pendingArenaAssets.length > 0
      ? pendingArenaAssets.map((entry) => `${entry.asset}:${entry.pending.toString()}`).join(',')
      : 'none';
  logger.info(
    `[keeper][startup] address=${addrLabel} balance=${balanceLabel} HYPE lastProcessedBlock=${blockLabel} pendingConversions=${pendingConversions} pendingArenaAssets=${arenaLabel} dryRun=${options.dryRun}`,
  );

  return { balanceWei, lastProcessedBlock, pendingConversions, pendingArenaAssets };
}

/** Boots the POUR keeper service with bounded-concurrency RPC, serialized tx queue, and low-gas ops alerts. */
export async function startKeeperService(
  env: NodeJS.ProcessEnv = process.env,
  options: StartKeeperServiceOptions = {},
): Promise<KeeperServiceHandle> {
  const config = loadKeeperConfig(env);
  const ownsDb = !options.dbHandle;
  const dbHandle = options.dbHandle ?? (config.databaseUrl ? createKeeperDbHandle(config.databaseUrl) : null);
  const chain = config.chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const publicClient =
    options.publicClient ??
    createPublicClient({
      chain,
      transport: http(config.rpcUrl, { timeout: 15_000 }),
    });
  if (!options.skipChainIdCheck) {
    try {
      await assertRpcChainId(publicClient, config.chainId, 'keeper');
    } catch (error) {
      if (ownsDb && dbHandle) {
        await dbHandle.close();
      }
      throw error;
    }
  }

  const targetsProvider: KeeperTargetsProvider = dbHandle
    ? new PostgresKeeperTargetsProvider(dbHandle.db)
    : {
        getTargets(nowSeconds: number) {
          const currentEpoch = BigInt(Math.floor(nowSeconds / Number(EPOCH_DURATION)));
          return Promise.resolve({
            quoteAssets: [
              zeroAddress,
              ELYSIUM_ADDRESSES.WHYPE,
              ELYSIUM_ADDRESSES.USDC,
              ELYSIUM_ADDRESSES.KHYPE,
              ELYSIUM_ADDRESSES.KNTQ,
              ELYSIUM_ADDRESSES.UBTC,
              ELYSIUM_ADDRESSES.WNVDAX,
              ELYSIUM_ADDRESSES.EQSPCX,
              ELYSIUM_ADDRESSES.WSPYX,
              ELYSIUM_ADDRESSES.EQTSLA,
              ELYSIUM_ADDRESSES.WQQQX,
            ],
            erc20QuoteAssets: [
              ELYSIUM_ADDRESSES.WHYPE,
              ELYSIUM_ADDRESSES.USDC,
              ELYSIUM_ADDRESSES.KHYPE,
              ELYSIUM_ADDRESSES.KNTQ,
              ELYSIUM_ADDRESSES.UBTC,
              ELYSIUM_ADDRESSES.WNVDAX,
              ELYSIUM_ADDRESSES.EQSPCX,
              ELYSIUM_ADDRESSES.WSPYX,
              ELYSIUM_ADDRESSES.EQTSLA,
              ELYSIUM_ADDRESSES.WQQQX,
            ],
            arenaEpochs: currentEpoch > 0n ? [currentEpoch - 1n, currentEpoch] : [currentEpoch],
            poolIds: [],
            referralTargets: [],
            dividendTokens: [],
            buybackCandidates: [],
            arenaCandidateTokens: [],
            arenaCandidateReferrers: [],
          });
        },
      };

  const lowGasAlerter = new LowGasAlerter({
    chainId: config.chainId,
    thresholdWei: config.lowGasThresholdWei,
    cooldownMs: config.lowGasAlertCooldownMs,
    telegramBotToken: config.telegramBotToken,
    telegramChatId: config.telegramChatId,
    dryRun: config.dryRun,
  });

  const gateways = createViemKeeperGateway(
    config,
    undefined,
    dbHandle ? (windowStart) => queryRecentFillerFillsSummary(dbHandle.db, windowStart) : undefined,
    publicClient,
    lowGasAlerter,
  );

  const runner = new KeeperRunner({
    keeperAddress: config.keeperAddress,
    getKeeperBalance: gateways.getKeeperBalance,
    getChainTimestamp: gateways.getChainTimestamp,
    lowGasAlerter,
    targetsProvider,
    hookGateway: gateways.hookGateway,
    dividendGateway: gateways.dividendGateway,
    arenaGateway: gateways.arenaGateway,
    arenaAssetGateway: config.contracts.dailyArena !== zeroAddress ? gateways.arenaAssetGateway : null,
    arenaAssetStallAlertSeconds: config.arenaAssetStallAlertSeconds,
    buybackGateway: gateways.buybackGateway,
    fillerGateway: config.contracts.hardAssetFiller !== zeroAddress ? gateways.fillerGateway : null,
    fillerRateMaxAge: config.fillerRateMaxAge,
    fillerSpreadBps: config.fillerSpreadBps,
    fillerRateMoveBps: config.fillerRateMoveBps,
    fillerLowStockDays: config.fillerLowStockDays,
    loopIntervalMs: config.loopIntervalMs,
    minFlushWei: config.minFlushWei,
    minBurnHypeWei: config.minBurnHypeWei,
    slippageBps: config.slippageBps,
    txDeadlineSeconds: config.txDeadlineSeconds,
    dryRun: config.dryRun,
    enableEmergencyFallback: config.enableEmergencyFallback,
    stallAlertSeconds: config.stallAlertSeconds,
  });

  await runKeeperStartupSelfCheck({
    keeperAddress: config.keeperAddress,
    dryRun: config.dryRun,
    getKeeperBalance: gateways.getKeeperBalance,
    lowGasAlerter,
    getLastProcessedBlock: async () => {
      if (dbHandle) {
        const rows = await dbHandle.db
          .select({ lastIndexedBlock: indexerState.lastIndexedBlock })
          .from(indexerState)
          .where(eq(indexerState.id, 1))
          .limit(1);
        if (rows[0]?.lastIndexedBlock !== undefined) {
          return rows[0].lastIndexedBlock;
        }
      }
      return publicClient.getBlockNumber();
    },
    getPendingConversionsCount: async () => {
      const targets = await targetsProvider.getTargets(Math.floor(Date.now() / 1000));
      const cfgCache = new Map<
        Address,
        Awaited<ReturnType<typeof gateways.dividendGateway.getQuoteAssetConfig>>
      >();
      let pending = 0;
      for (const token of targets.dividendTokens) {
        const state = await gateways.dividendGateway.getTokenState(token);
        if (!state || !state.registered || state.pendingQuote <= 0n) continue;
        let cfg = cfgCache.get(state.quoteAsset);
        if (cfg === undefined) {
          cfg = await gateways.dividendGateway.getQuoteAssetConfig(state.quoteAsset);
          cfgCache.set(state.quoteAsset, cfg);
        }
        if (cfg && cfg.minConvertAmount > 0n && state.pendingQuote >= cfg.minConvertAmount) {
          pending += 1;
        }
      }
      return pending;
    },
    getPendingArenaAssets: async () => {
      if (config.contracts.dailyArena === zeroAddress) return [];
      const targets = await targetsProvider.getTargets(Math.floor(Date.now() / 1000));
      const items: Array<{ readonly asset: Address; readonly pending: bigint }> = [];
      for (const asset of targets.erc20QuoteAssets) {
        const [hookPending, arenaPending] = await Promise.all([
          gateways.arenaAssetGateway.getPendingHookArenaAssetPot(asset),
          gateways.arenaAssetGateway.getPendingArenaAssetPot(asset),
        ]);
        const total = hookPending + arenaPending;
        if (total > 0n) {
          items.push({ asset, pending: total });
        }
      }
      return items;
    },
  });

  runner.start();

  let shutdownPromise: Promise<void> | null = null;
  return {
    runner,
    dbHandle,
    shutdown(): Promise<void> {
      if (!shutdownPromise) {
        shutdownPromise = (async () => {
          await runner.stop();
          if (ownsDb && dbHandle) {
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
  startKeeperService()
    .then((service) => {
      let shuttingDown = false;
      const handleSignal = async (signal: string): Promise<void> => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.info(`[keeper] received ${signal}, shutting down cleanly`);
        try {
          await service.shutdown();
          process.exit(0);
        } catch (err: unknown) {
          console.error('[keeper] error during shutdown:', sanitizeErrorMessage(err));
          process.exit(1);
        }
      };
      process.once('SIGINT', () => void handleSignal('SIGINT'));
      process.once('SIGTERM', () => void handleSignal('SIGTERM'));
    })
    .catch((error: unknown) => {
      console.error('[keeper] fatal startup error:', sanitizeErrorMessage(error));
      process.exit(1);
    });
}
