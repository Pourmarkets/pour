import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { IndexerDbHandle } from '@pour/indexer/db';
import { deploymentIndexerState, indexerState } from '@pour/indexer/schema';
import {
  DEFAULT_DEPLOYMENT_ID,
  ELYSIUM_ADDRESSES,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  EPOCH_DURATION,
  assertRpcChainId,
  getDefaultDeployment,
  sanitizeErrorMessage,
} from '@pour/shared';
import { eq } from 'drizzle-orm';
import {
  type Address,
  type PublicClient,
  createPublicClient,
  createWalletClient,
  formatEther,
  http,
  zeroAddress,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { LowGasAlerter } from './alerts.js';
import { loadKeeperConfig } from './config.js';
import {
  KEEPER_HTTP_RETRY,
  KEEPER_MULTICALL_BATCH,
  PostgresKeeperTargetsProvider,
  createKeeperDbHandle,
  createViemKeeperGateway,
  createViemKeeperTxManager,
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
export * from './predictLoop.js';
export * from './vaultLoop.js';
export * from './quoter.js';
export * from './runner.js';
export * from './txManager.js';
export * from './gateway.js';

export interface KeeperServiceHandle {
  readonly runner: KeeperRunner;
  readonly runners: ReadonlyMap<string, KeeperRunner>;
  readonly dbHandle: IndexerDbHandle | null;
  shutdown(): Promise<void>;
}

export interface StartKeeperServiceOptions {
  readonly dbHandle?: IndexerDbHandle;
  /** Multicall-batched read client; when omitted, created with `batch: { multicall: { batchSize: 1024, wait: 32 } }`. */
  readonly publicClient?: PublicClient;
  /** Plain, non-batched client used for tx sends and simulations. */
  readonly sendPublicClient?: PublicClient;
  readonly skipChainIdCheck?: boolean;
}

export interface KeeperStartupSelfCheckOptions {
  readonly deploymentId?: string;
  readonly keeperAddress: Address | null;
  readonly dryRun: boolean;
  readonly getKeeperBalance: (address: Address) => Promise<bigint>;
  readonly lowGasAlerter: LowGasAlerter;
  readonly getLastProcessedBlock?: () => Promise<bigint | null>;
  readonly getPendingConversionsCount?: () => Promise<number>;
  readonly getPendingArenaEpochsCount?: () => Promise<number>;
  readonly getPendingArenaAssets?: () => Promise<ReadonlyArray<{ readonly asset: Address; readonly pending: bigint }>>;
  readonly getAlphaVaultsCount?: () => Promise<number>;
  readonly logger?: { info(message: string): void; warn(message: string): void };
}

export interface KeeperStartupSelfCheckResult {
  readonly deploymentId: string;
  readonly balanceWei: bigint | null;
  readonly lastProcessedBlock: bigint | null;
  readonly pendingConversions: number;
  readonly pendingArenaEpochs: number;
  readonly pendingArenaAssets: ReadonlyArray<{ readonly asset: Address; readonly pending: bigint }>;
  readonly alphaVaults?: number;
}

/** Logs keeper wallet balance, last processed block, pending conversions, unfinalized arena epochs, and non-HYPE Arena balances for a deployment. */
export async function runKeeperStartupSelfCheck(
  options: KeeperStartupSelfCheckOptions,
): Promise<KeeperStartupSelfCheckResult> {
  const deploymentId = options.deploymentId ?? DEFAULT_DEPLOYMENT_ID;
  const logger = options.logger ?? console;
  let balanceWei: bigint | null = null;
  let lastProcessedBlock: bigint | null = null;
  let pendingConversions = 0;
  let pendingArenaEpochs = 0;
  let pendingArenaAssets: ReadonlyArray<{ readonly asset: Address; readonly pending: bigint }> = [];
  let alphaVaults: number | null = null;

  if (options.keeperAddress) {
    try {
      balanceWei = await options.getKeeperBalance(options.keeperAddress);
      await options.lowGasAlerter.checkBalance(options.keeperAddress, balanceWei);
    } catch (error: unknown) {
      logger.warn(`[keeper][startup] deployment=${deploymentId} balance check failed: ${sanitizeErrorMessage(error)}`);
    }
  }

  if (options.getLastProcessedBlock) {
    try {
      lastProcessedBlock = await options.getLastProcessedBlock();
    } catch (error: unknown) {
      logger.warn(
        `[keeper][startup] deployment=${deploymentId} lastProcessedBlock check failed: ${sanitizeErrorMessage(error)}`,
      );
    }
  }

  if (options.getPendingConversionsCount) {
    try {
      pendingConversions = await options.getPendingConversionsCount();
    } catch (error: unknown) {
      logger.warn(
        `[keeper][startup] deployment=${deploymentId} pendingConversions check failed: ${sanitizeErrorMessage(error)}`,
      );
    }
  }

  if (options.getPendingArenaEpochsCount) {
    try {
      pendingArenaEpochs = await options.getPendingArenaEpochsCount();
    } catch (error: unknown) {
      logger.warn(
        `[keeper][startup] deployment=${deploymentId} pendingArenaEpochs check failed: ${sanitizeErrorMessage(error)}`,
      );
    }
  }

  if (options.getPendingArenaAssets) {
    try {
      pendingArenaAssets = await options.getPendingArenaAssets();
    } catch (error: unknown) {
      logger.warn(
        `[keeper][startup] deployment=${deploymentId} pendingArenaAssets check failed: ${sanitizeErrorMessage(error)}`,
      );
    }
  }

  if (options.getAlphaVaultsCount) {
    try {
      alphaVaults = await options.getAlphaVaultsCount();
    } catch (error: unknown) {
      logger.warn(
        `[keeper][startup] deployment=${deploymentId} alphaVaults check failed: ${sanitizeErrorMessage(error)}`,
      );
    }
  }

  const addrLabel = options.keeperAddress ?? 'none';
  const balanceLabel = balanceWei !== null ? formatEther(balanceWei) : 'unknown';
  const blockLabel = lastProcessedBlock !== null ? lastProcessedBlock.toString() : 'unknown';
  const arenaLabel =
    pendingArenaAssets.length > 0
      ? pendingArenaAssets.map((entry) => `${entry.asset}:${entry.pending.toString()}`).join(',')
      : 'none';
  const alphaVaultsSuffix = alphaVaults !== null ? ` alphaVaults=${alphaVaults}` : '';
  logger.info(
    `[keeper][startup] deployment=${deploymentId} address=${addrLabel} balance=${balanceLabel} HYPE lastProcessedBlock=${blockLabel} pendingConversions=${pendingConversions} pendingArenaEpochs=${pendingArenaEpochs} pendingArenaAssets=${arenaLabel}${alphaVaultsSuffix} dryRun=${options.dryRun}`,
  );

  return {
    deploymentId,
    balanceWei,
    lastProcessedBlock,
    pendingConversions,
    pendingArenaEpochs,
    pendingArenaAssets,
    ...(alphaVaults !== null ? { alphaVaults } : {}),
  };
}

function createStaticTargetsProvider(): KeeperTargetsProvider {
  return {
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
        activePredictMarketIds: [],
        predictCandidateTokens: [],
      });
    },
  };
}

/** Boots the multi-deployment POUR keeper service with one shared single-key tx manager, bounded RPC reads, and per-deployment runners. */
export async function startKeeperService(
  env: NodeJS.ProcessEnv = process.env,
  options: StartKeeperServiceOptions = {},
): Promise<KeeperServiceHandle> {
  const config = loadKeeperConfig(env);
  const ownsDb = !options.dbHandle;
  const dbHandle = options.dbHandle ?? (config.databaseUrl ? createKeeperDbHandle(config.databaseUrl) : null);
  const chain = config.chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const readPublicClient =
    options.publicClient ??
    createPublicClient({
      chain,
      batch: { multicall: KEEPER_MULTICALL_BATCH },
      transport: http(config.rpcUrl, { timeout: 15_000, ...KEEPER_HTTP_RETRY }),
    });
  const sendPublicClient =
    options.sendPublicClient ??
    options.publicClient ??
    createPublicClient({
      chain,
      transport: http(config.rpcUrl, { timeout: 15_000 }),
    });
  if (!options.skipChainIdCheck) {
    try {
      await assertRpcChainId(readPublicClient, config.chainId, 'keeper');
    } catch (error) {
      if (ownsDb && dbHandle) {
        await dbHandle.close();
      }
      throw error;
    }
  }

  const lowGasAlerter = new LowGasAlerter({
    chainId: config.chainId,
    thresholdWei: config.lowGasThresholdWei,
    cooldownMs: config.lowGasAlertCooldownMs,
    telegramBotToken: config.telegramBotToken,
    telegramChatId: config.telegramChatId,
    dryRun: config.dryRun,
  });

  const sharedAccount = config.privateKey ? privateKeyToAccount(config.privateKey) : null;
  const sharedWalletClient = sharedAccount
    ? createWalletClient({
        account: sharedAccount,
        chain,
        transport: http(config.rpcUrl, { timeout: 15_000 }),
      })
    : null;
  const sharedTxManager = sharedAccount
    ? createViemKeeperTxManager({
        accountAddress: sharedAccount.address,
        maxFeePerGasWei: config.maxFeePerGasWei,
        publicClient: sendPublicClient,
        alerter: lowGasAlerter,
      })
    : null;

  const runners = new Map<string, KeeperRunner>();
  const deploymentContexts = config.deployments.map((deployment) => {
    const targetsProvider: KeeperTargetsProvider = dbHandle
      ? new PostgresKeeperTargetsProvider(
          dbHandle.db,
          deployment.id,
          deployment.contracts.pourPredict !== null,
        )
      : createStaticTargetsProvider();

    const gateways = createViemKeeperGateway(
      config,
      undefined,
      dbHandle
        ? (windowStart) => queryRecentFillerFillsSummary(dbHandle.db, windowStart, deployment.id)
        : undefined,
      readPublicClient,
      lowGasAlerter,
      {
        txManager: sharedTxManager,
        walletClient: sharedWalletClient,
        sendPublicClient,
        contracts: deployment.contracts,
        deploymentId: deployment.id,
      },
    );

    const runner = new KeeperRunner({
      deploymentId: deployment.id,
      keeperAddress: config.keeperAddress,
      getKeeperBalance: gateways.getKeeperBalance,
      getChainTimestamp: gateways.getChainTimestamp,
      onBeginTick: gateways.beginTick,
      lowGasAlerter,
      targetsProvider,
      hookGateway: gateways.hookGateway,
      dividendGateway: gateways.dividendGateway,
      arenaGateway: gateways.arenaGateway,
      arenaAssetGateway:
        deployment.supportsMultiAssetArena && deployment.contracts.dailyArena !== zeroAddress
          ? gateways.arenaAssetGateway
          : null,
      arenaAssetStallAlertSeconds: config.arenaAssetStallAlertSeconds,
      buybackGateway: gateways.buybackGateway,
      fillerGateway: deployment.contracts.hardAssetFiller !== zeroAddress ? gateways.fillerGateway : null,
      fillerRateMaxAge: config.fillerRateMaxAge,
      fillerSpreadBps: config.fillerSpreadBps,
      fillerRateMoveBps: config.fillerRateMoveBps,
      fillerLowStockDays: config.fillerLowStockDays,
      pourPredict: deployment.contracts.pourPredict,
      pourToken: deployment.contracts.pourToken,
      predictGateway: deployment.contracts.pourPredict ? gateways.predictGateway : null,
      predictAutoCreateEnabled: config.predictAutoCreateEnabled,
      predictMilestoneTargetTickOffset: config.predictMilestoneTargetTickOffset,
      predictMilestoneBetWindowSec: config.predictMilestoneBetWindowSec,
      predictMilestoneRaceDurationSec: config.predictMilestoneRaceDurationSec,
      predictDeathmatchBetWindowSec: config.predictDeathmatchBetWindowSec,
      predictDeathmatchRaceDurationSec: config.predictDeathmatchRaceDurationSec,
      predictMaxConcurrentDeathmatches: config.predictMaxConcurrentDeathmatches,
      pourAlphaVaultFactory: deployment.contracts.pourAlphaVaultFactory,
      vaultGateway: deployment.contracts.pourAlphaVaultFactory ? gateways.vaultGateway : null,
      vaultHarvestMinKntqWei: config.vaultHarvestMinKntqWei,
      vaultSettleMinProfitKntqWei: config.vaultSettleMinProfitKntqWei,
      loopIntervalMs: config.loopIntervalMs,
      minFlushWei: config.minFlushWei,
      minBurnHypeWei: config.minBurnHypeWei,
      minPushHypeWei: config.minPushHypeWei,
      supportsAutoPushTeamFees: deployment.supportsAutoPushTeamFees,
      slippageBps: config.slippageBps,
      txDeadlineSeconds: config.txDeadlineSeconds,
      dryRun: config.dryRun,
      enableEmergencyFallback: config.enableEmergencyFallback,
      stallAlertSeconds: config.stallAlertSeconds,
    });

    runners.set(deployment.id, runner);
    return { deployment, targetsProvider, gateways, runner };
  });

  for (const { deployment, targetsProvider, gateways } of deploymentContexts) {
    try {
      await runKeeperStartupSelfCheck({
        deploymentId: deployment.id,
        keeperAddress: config.keeperAddress,
        dryRun: config.dryRun,
        getKeeperBalance: gateways.getKeeperBalance,
        lowGasAlerter,
        getLastProcessedBlock: async () => {
          if (dbHandle) {
            const depRows = await dbHandle.db
              .select({ lastIndexedBlock: deploymentIndexerState.lastIndexedBlock })
              .from(deploymentIndexerState)
              .where(eq(deploymentIndexerState.deployment, deployment.id))
              .limit(1);
            if (depRows[0]?.lastIndexedBlock !== undefined) {
              return depRows[0].lastIndexedBlock;
            }
            if (deployment.isDefault) {
              const rows = await dbHandle.db
                .select({ lastIndexedBlock: indexerState.lastIndexedBlock })
                .from(indexerState)
                .where(eq(indexerState.id, 1))
                .limit(1);
              if (rows[0]?.lastIndexedBlock !== undefined) {
                return rows[0].lastIndexedBlock;
              }
              return readPublicClient.getBlockNumber();
            }
            return null;
          }
          return readPublicClient.getBlockNumber();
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
        getPendingArenaEpochsCount: async () => {
          if (deployment.contracts.dailyArena === zeroAddress) return 0;
          const nowSeconds = Math.floor(Date.now() / 1000);
          const nowBig = BigInt(nowSeconds);
          const targets = await targetsProvider.getTargets(nowSeconds);
          let pendingEpochs = 0;
          for (const epoch of targets.arenaEpochs) {
            if (nowBig < (epoch + 1n) * EPOCH_DURATION) continue;
            const state = await gateways.arenaGateway.getEpochState(epoch);
            if (!state.finalized && state.potHype + state.pendingHookArenaPot > 0n) {
              pendingEpochs += 1;
            }
          }
          return pendingEpochs;
        },
        getPendingArenaAssets:
          deployment.supportsMultiAssetArena && deployment.contracts.dailyArena !== zeroAddress
            ? async () => {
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
              }
            : undefined,
        getAlphaVaultsCount:
          deployment.contracts.pourAlphaVaultFactory && gateways.vaultGateway
            ? () => gateways.vaultGateway!.getVaultCount()
            : undefined,
      });
    } catch (error: unknown) {
      console.warn(
        `[keeper][startup] deployment=${deployment.id} self-check failed: ${sanitizeErrorMessage(error)}`,
      );
    }
  }

  for (const { runner } of deploymentContexts) {
    runner.start();
  }

  const defaultDeployment = getDefaultDeployment(config.deployments);
  const defaultRunner = runners.get(defaultDeployment.id)!;

  let shutdownPromise: Promise<void> | null = null;
  return {
    runner: defaultRunner,
    runners,
    dbHandle,
    shutdown(): Promise<void> {
      if (!shutdownPromise) {
        shutdownPromise = (async () => {
          await Promise.allSettled([...runners.values()].map((runner) => runner.stop()));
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
