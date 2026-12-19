import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { IndexerDbHandle } from '@pour/indexer/db';
import {
  ELYSIUM_ADDRESSES,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  EPOCH_DURATION,
  assertRpcChainId,
  sanitizeErrorMessage,
} from '@pour/shared';
import { type PublicClient, createPublicClient, http, zeroAddress } from 'viem';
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
