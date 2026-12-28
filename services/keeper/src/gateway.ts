import { type IndexerDbHandle, createIndexerDb } from '@pour/indexer/db';
import * as schema from '@pour/indexer/schema';
import {
  dailyArenaEntries,
  dailyArenaEpochs,
  fillerFills,
  predictMarkets,
  swaps,
  tokens,
} from '@pour/indexer/schema';
import {
  ASSET_REGISTRY_ABI,
  DAILY_ARENA_ABI,
  DEFAULT_DEPLOYMENT_ID,
  ELYSIUM_ADDRESSES,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  EPOCH_DURATION,
  ERC20_ABI,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  HARD_ASSET_FILLER_ABI,
  LAUNCH_HOOK_ABI,
  POOL_MANAGER_ABI,
  POUR_ALPHA_VAULT_ABI,
  POUR_ALPHA_VAULT_FACTORY_ABI,
  POUR_BUYBACK_VAULT_ABI,
  POUR_PREDICT_ABI,
  PREDICT_OUTCOME,
  computeV4PoolStateSlot,
  createConcurrencyLimiter,
  decodeV4SqrtPriceX96,
  withRetry,
} from '@pour/shared';
import { and, asc, desc, eq, gt, gte, isNotNull, lt, max } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js';
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  zeroAddress,
  zeroHash,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { ArenaEpochOnChainState, ArenaLoopGateway } from './arenaLoop.js';
import type { ArenaAssetLoopGateway } from './arenaAssetLoop.js';
import type { BuybackLoopGateway, PourBuybackOnChainState } from './buybackLoop.js';
import type { KeeperConfig, KeeperContractAddresses } from './config.js';
import type {
  DividendLoopGateway,
  DividendTokenOnChainState,
  FillerPairQuoteState,
  QuoteAssetClipConfig,
} from './dividendLoop.js';
import type { FillerLoopGateway, FillerRecentFillsStats } from './fillerLoop.js';
import type {
  HookLoopGateway,
  PoolCreatorTarget,
  ReferralBucketTarget,
  SplitPoolTarget,
  TeamFeePushTarget,
  TokenBuybackCandidate,
} from './hookLoop.js';
import type { PredictLoopGateway, PredictMarketOnChainState } from './predictLoop.js';
import {
  type VaultDividendPair,
  type VaultLoopGateway,
  type VaultOnChainSnapshot,
  vaultDividendPairKey,
} from './vaultLoop.js';
import { createOnChainQuoteProvider } from './quoter.js';
import type { KeeperTargetsProvider, KeeperTargetsSnapshot } from './runner.js';
import {
  type KeeperTxPriority,
  KeeperTxManager,
  type KeeperTxSubmitParams,
} from './txManager.js';

export interface KeeperQuoteProvider {
  quoteDexSwap(params: {
    readonly quoteAsset: Address;
    readonly rewardAsset: Address;
    readonly clipAmount: bigint;
  }): Promise<bigint>;
  quoteTokenBuybackOut(params: {
    readonly token: Address;
    readonly quoteAsset: Address;
    readonly clipAmount: bigint;
  }): Promise<bigint>;
  quoteErc20ToHypeOut(asset: Address, clipAmount: bigint): Promise<bigint>;
  quoteHypeToErc20Out?(asset: Address, clipAmount: bigint): Promise<bigint>;
  quoteHypeToPourOut(pourToken: Address, clipAmount: bigint): Promise<bigint>;
  quoteQuoteToPourOut?(pourToken: Address, quoteAsset: Address, clipAmount: bigint): Promise<bigint>;
}

/** Conservative fail-closed quote provider returning 0n until an external or on-chain quoter is plugged in. */
export function createZeroQuoteProvider(): KeeperQuoteProvider {
  return {
    quoteDexSwap(): Promise<bigint> {
      return Promise.resolve(0n);
    },
    quoteTokenBuybackOut(): Promise<bigint> {
      return Promise.resolve(0n);
    },
    quoteErc20ToHypeOut(): Promise<bigint> {
      return Promise.resolve(0n);
    },
    quoteHypeToErc20Out(): Promise<bigint> {
      return Promise.resolve(0n);
    },
    quoteHypeToPourOut(): Promise<bigint> {
      return Promise.resolve(0n);
    },
    quoteQuoteToPourOut(): Promise<bigint> {
      return Promise.resolve(0n);
    },
  };
}

export const KEEPER_MULTICALL_BATCH = {
  batchSize: 1024,
  wait: 32,
} as const;

export const KEEPER_HTTP_RETRY = {
  retryCount: 2,
  retryDelay: 400,
} as const;

/** Extracts signed `int24` current tick (bits 160..183) from a packed Uniswap V4 `slot0` storage word. */
export function decodeV4Slot0Tick(slot0Word: Hex): number {
  const raw = Number((BigInt(slot0Word) >> 160n) & 0xffffffn);
  return raw >= 0x800000 ? raw - 0x1000000 : raw;
}

const STATIC_CONFIG_CACHE_TTL_MS = 300_000;

export interface ViemKeeperGatewayBundle {
  readonly beginTick?: () => void;
  readonly getKeeperBalance: (address: Address) => Promise<bigint>;
  readonly getChainTimestamp: () => Promise<number>;
  readonly dividendGateway: DividendLoopGateway;
  readonly hookGateway: HookLoopGateway;
  readonly arenaGateway: ArenaLoopGateway;
  readonly arenaAssetGateway: ArenaAssetLoopGateway;
  readonly buybackGateway: BuybackLoopGateway;
  readonly fillerGateway: FillerLoopGateway;
  readonly predictGateway: PredictLoopGateway | null;
  readonly vaultGateway: VaultLoopGateway | null;
}

/** Aborts keeper tx submission if current chain gas price exceeds the configured gwei ceiling. */
export async function assertGasPriceWithinCeiling(
  getGasPrice: () => Promise<bigint>,
  maxFeePerGasWei: bigint,
): Promise<bigint> {
  const currentGasPrice = await getGasPrice();
  if (currentGasPrice > maxFeePerGasWei) {
    throw new Error(
      `Gas price ${currentGasPrice.toString()} wei exceeds KEEPER_MAX_FEE_PER_GAS_GWEI ceiling (${maxFeePerGasWei.toString()} wei)`,
    );
  }
  return currentGasPrice;
}

export interface KeeperGatewayAlerter {
  sendOpsAlert(message: string, key?: string): Promise<boolean>;
  resolveOpsAlert(key: string, message?: string): Promise<boolean>;
}

export interface CreateViemKeeperGatewayOptions {
  /** Shared single-key tx manager so multiple deployments serialize nonces without contention. */
  readonly txManager?: KeeperTxManager | null;
  readonly walletClient?: WalletClient | null;
  /** Plain, non-batched public client used for tx simulation and send-path RPC calls. */
  readonly sendPublicClient?: PublicClient;
  readonly contracts?: KeeperContractAddresses;
  readonly deploymentId?: string;
}

/** Creates a viem-backed single-key `KeeperTxManager` that can be shared across all deployment gateways. */
export function createViemKeeperTxManager(options: {
  readonly accountAddress: Address;
  readonly maxFeePerGasWei: bigint;
  readonly publicClient: PublicClient;
  readonly alerter?: KeeperGatewayAlerter;
}): KeeperTxManager {
  const readLimiter = createConcurrencyLimiter(3);
  const boundedRead = <T>(fn: () => Promise<T>): Promise<T> => readLimiter(() => withRetry(fn));
  return new KeeperTxManager({
    accountAddress: options.accountAddress,
    maxFeePerGasWei: options.maxFeePerGasWei,
    getPendingNonce: (address) =>
      boundedRead(() => options.publicClient.getTransactionCount({ address, blockTag: 'pending' })),
    getGasPrice: () => boundedRead(() => options.publicClient.getGasPrice()),
    getTransactionReceipt: async (hash) => {
      try {
        const receipt = await options.publicClient.getTransactionReceipt({ hash });
        return { transactionHash: receipt.transactionHash, status: receipt.status };
      } catch {
        return null;
      }
    },
    onAlert: options.alerter
      ? async (msg, key) => {
          await options.alerter!.sendOpsAlert(msg, key);
        }
      : undefined,
    onResolveAlert: options.alerter
      ? async (key, msg) => {
          await options.alerter!.resolveOpsAlert(key, msg);
        }
      : undefined,
  });
}

/** Creates bounded-concurrency (`<= 3` reads) and priority single-key tx manager gateways for all keeper loops. */
export function createViemKeeperGateway(
  config: KeeperConfig,
  quoteProvider?: KeeperQuoteProvider,
  getRecentFillsSummary?: (windowStartTimestamp: number) => Promise<ReadonlyMap<Address, FillerRecentFillsStats>>,
  sharedPublicClient?: PublicClient,
  alerter?: KeeperGatewayAlerter,
  options?: CreateViemKeeperGatewayOptions,
): ViemKeeperGatewayBundle {
  const contracts = options?.contracts ?? config.contracts;
  const labelPrefix = options?.deploymentId ? `${options.deploymentId}:` : '';
  const chain = config.chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const publicClient: PublicClient =
    sharedPublicClient ??
    createPublicClient({
      chain,
      batch: { multicall: KEEPER_MULTICALL_BATCH },
      transport: http(config.rpcUrl, { timeout: 15_000, ...KEEPER_HTTP_RETRY }),
    });
  const sendPublicClient: PublicClient =
    options?.sendPublicClient ??
    sharedPublicClient ??
    createPublicClient({
      chain,
      transport: http(config.rpcUrl, { timeout: 15_000 }),
    });

  const account = config.privateKey ? privateKeyToAccount(config.privateKey) : null;
  const walletClient: WalletClient | null =
    options?.walletClient !== undefined
      ? options.walletClient
      : account
        ? createWalletClient({
            account,
            chain,
            transport: http(config.rpcUrl, { timeout: 15_000 }),
          })
        : null;

  const resolvedQuoteProvider =
    quoteProvider ??
    createOnChainQuoteProvider({
      publicClient,
      assetRegistry: contracts.assetRegistry,
      launchHook: contracts.launchHook,
      poolManager: ELYSIUM_ADDRESSES.PoolManager,
      swapRouter: ELYSIUM_ADDRESSES.SwapRouter02,
      zapRouter: contracts.zapRouter,
      pourBuybackVault: contracts.pourBuybackVault,
      keeperAddress: account?.address ?? config.keeperAddress ?? undefined,
      whype: ELYSIUM_ADDRESSES.WHYPE,
    });

  // Multicall3-batched reads go straight to viem's 32 ms multicall scheduler (1 eth_call per window);
  // keep a 3-slot limiter for non-multicall RPC methods (getBalance, getBlock, etc.).
  const readLimiter = createConcurrencyLimiter(3);

  const boundedRead = <T>(fn: () => Promise<T>): Promise<T> => withRetry(fn);
  const limitedRpcRead = <T>(fn: () => Promise<T>): Promise<T> => readLimiter(() => withRetry(fn));

  // Per-tick promise memoization prevents duplicate reads across loops in the same tick.
  const tickMemo = new Map<string, Promise<unknown>>();
  const beginTick = (): void => {
    tickMemo.clear();
  };
  const memoizeTick = <T>(key: string, loader: () => Promise<T>): Promise<T> => {
    const existing = tickMemo.get(key) as Promise<T> | undefined;
    if (existing) {
      return existing;
    }
    const pending = loader().catch((error: unknown) => {
      tickMemo.delete(key);
      throw error;
    });
    tickMemo.set(key, pending);
    return pending;
  };

  // Static / slow-changing per-vault and per-asset config cache persisted across ticks.
  const staticAssetConfigCache = new Map<
    string,
    { readonly value: QuoteAssetClipConfig | null; readonly expiresAt: number }
  >();
  const staticPairRouteCache = new Map<
    string,
    { readonly value: { readonly venue: number; readonly maxClipQuote: bigint } | null; readonly expiresAt: number }
  >();
  let lockedBuybackStaticCache: {
    readonly pourToken: Address;
    readonly pourPoolId: Hex;
    readonly pourQuoteAsset: Address;
    readonly whype: Address;
  } | null = null;
  let buybackWhypeCache: Address | null = null;

  const txManager =
    options?.txManager !== undefined
      ? options.txManager
      : account
        ? createViemKeeperTxManager({
            accountAddress: account.address,
            maxFeePerGasWei: config.maxFeePerGasWei,
            publicClient: sendPublicClient,
            alerter,
          })
        : null;

  const sendTx = async (
    writeFn: (client: WalletClient, tx: KeeperTxSubmitParams) => Promise<Hex>,
    priority: KeeperTxPriority = 'routine',
    label: string = 'keeper-tx',
  ): Promise<Hex> => {
    if (!walletClient || !account || !txManager) {
      throw new Error('Keeper wallet client is not initialized (missing KEEPER_PRIVATE_KEY)');
    }
    return txManager.enqueue(priority, `${labelPrefix}${label}`, (tx) => writeFn(walletClient, tx));
  };

  const getQuoteAssetConfig = async (quoteAsset: Address): Promise<QuoteAssetClipConfig | null> => {
    if (contracts.assetRegistry === zeroAddress) return null;
    const normalized = getAddress(quoteAsset);
    const cacheKey = normalized.toLowerCase();
    const cached = staticAssetConfigCache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
    return memoizeTick(`assetCfg:${cacheKey}`, async () => {
      const cfg = await boundedRead(() =>
        publicClient.readContract({
          address: contracts.assetRegistry,
          abi: ASSET_REGISTRY_ABI,
          functionName: 'getAssetConfig',
          args: [normalized],
        }),
      );
      const result: QuoteAssetClipConfig = {
        minConvertAmount: cfg.minConvertAmount,
        maxClipQuote: cfg.maxClipQuote,
        cooldownSeconds: Number(cfg.cooldownSeconds),
        maxImpactBps: Number(cfg.maxImpactBps),
      };
      staticAssetConfigCache.set(cacheKey, {
        value: result,
        expiresAt: Date.now() + STATIC_CONFIG_CACHE_TTL_MS,
      });
      return result;
    });
  };

  const getPairRoute = async (quoteAsset: Address, rewardAsset: Address) => {
    if (contracts.assetRegistry === zeroAddress) return null;
    const q = getAddress(quoteAsset);
    const r = getAddress(rewardAsset);
    const cacheKey = `${q.toLowerCase()}:${r.toLowerCase()}`;
    const cached = staticPairRouteCache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
    return memoizeTick(`pairRoute:${cacheKey}`, async () => {
      const route = await boundedRead(() =>
        publicClient.readContract({
          address: contracts.assetRegistry,
          abi: ASSET_REGISTRY_ABI,
          functionName: 'getPairRoute',
          args: [q, r],
        }),
      );
      const result = {
        venue: Number(route.venue),
        maxClipQuote: route.maxClipQuote,
      };
      staticPairRouteCache.set(cacheKey, {
        value: result,
        expiresAt: Date.now() + STATIC_CONFIG_CACHE_TTL_MS,
      });
      return result;
    });
  };

  const dividendGateway: DividendLoopGateway = {
    async getTokenState(token: Address): Promise<DividendTokenOnChainState | null> {
      if (contracts.dividendVault === zeroAddress) return null;
      const addr = getAddress(token);
      return memoizeTick(`divState:${addr.toLowerCase()}`, async () => {
        const res = await boundedRead(() =>
          publicClient.readContract({
            address: contracts.dividendVault,
            abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
            functionName: 'tokenStates',
            args: [addr],
          }),
        );
        return {
          token: addr,
          quoteAsset: getAddress(res[0]),
          rewardAsset: getAddress(res[1]),
          eligibleSupply: res[3],
          pendingQuote: res[4],
          lastConvertAt: Number(res[7]),
          firstPendingSince: Number(res[8]),
          registered: res[9],
        };
      });
    },
    getQuoteAssetConfig,
    getPairRoute,
    async getFillerQuoteState(quoteAsset: Address, rewardAsset: Address): Promise<FillerPairQuoteState | null> {
      if (contracts.hardAssetFiller === zeroAddress || rewardAsset === zeroAddress) return null;
      const q = getAddress(quoteAsset);
      const r = getAddress(rewardAsset);
      return memoizeTick(`fillerQuote:${q.toLowerCase()}:${r.toLowerCase()}`, async () => {
        const [rate, bounds, inventoryBalance] = await Promise.all([
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.hardAssetFiller,
              abi: HARD_ASSET_FILLER_ABI,
              functionName: 'rates',
              args: [q, r],
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.hardAssetFiller,
              abi: HARD_ASSET_FILLER_ABI,
              functionName: 'effectiveRateBounds',
              args: [q, r],
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: r,
              abi: ERC20_ABI,
              functionName: 'balanceOf',
              args: [contracts.hardAssetFiller],
            }),
          ),
        ]);
        return {
          rewardPerQuoteE18: rate[0],
          updatedAt: Number(rate[1]),
          maxAge: Number(rate[2]),
          spreadBps: Number(rate[3]),
          minRateE18: bounds[0],
          maxRateE18: bounds[1],
          inventoryBalance,
        };
      });
    },
    quoteDexSwap: (params) => resolvedQuoteProvider.quoteDexSwap(params),
    sendConvertAndDistribute: (params) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.dividendVault,
            abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
            functionName: 'convertAndDistribute',
            args: [
              getAddress(params.token),
              params.clipAmount,
              params.minRewardOut,
              params.deadline,
            ],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'routine',
        'convertAndDistribute',
      ),
    sendEmergencyConvertWithTwap: (token) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.dividendVault,
            abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
            functionName: 'emergencyConvertWithTwap',
            args: [getAddress(token)],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'routine',
        'emergencyConvertWithTwap',
      ),
  };

  const sendFlushArenaPot = (epoch: bigint): Promise<Hex> =>
    sendTx(
      async (client, tx) => {
        const { request } = await sendPublicClient.simulateContract({
          account: account!,
          address: contracts.launchHook,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'flushArenaPot',
          args: [epoch],
          nonce: tx.nonce,
          gasPrice: tx.gasPrice,
        });
        return client.writeContract(request);
      },
      'arena',
      `flushArenaPot:${epoch.toString()}`,
    );

  const hookGateway: HookLoopGateway = {
    async getPendingProtocolFees(quoteAsset: Address) {
      const addr = getAddress(quoteAsset);
      const [pour, treasury] = await Promise.all([
        boundedRead(() =>
          publicClient.readContract({
            address: contracts.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'pendingPourFees',
            args: [addr],
          }),
        ),
        boundedRead(() =>
          publicClient.readContract({
            address: contracts.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'pendingTreasuryFees',
            args: [addr],
          }),
        ),
      ]);
      return { pour, treasury };
    },
    getPendingArenaPot: (epoch) =>
      boundedRead(() =>
        publicClient.readContract({
          address: contracts.launchHook,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'pendingArenaPot',
          args: [epoch],
        }),
      ),
    getPendingPoolCreatorFees: (poolId) =>
      boundedRead(() =>
        publicClient.readContract({
          address: contracts.launchHook,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'pendingPoolCreatorFees',
          args: [poolId],
        }),
      ),
    getPendingReferralFees: (referrer, quoteAsset) =>
      boundedRead(() =>
        publicClient.readContract({
          address: contracts.launchHook,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'pendingReferralFees',
          args: [getAddress(referrer), getAddress(quoteAsset)],
        }),
      ),
    async getTokenBuybackState(token, quoteAsset) {
      const [pending, lastBuybackAt] = await Promise.all([
        boundedRead(() =>
          publicClient.readContract({
            address: contracts.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'tokenBuybackPending',
            args: [getAddress(token), getAddress(quoteAsset)],
          }),
        ),
        boundedRead(() =>
          publicClient.readContract({
            address: contracts.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'lastTokenBuybackAt',
            args: [getAddress(token)],
          }),
        ),
      ]);
      return { pending, lastBuybackAt: Number(lastBuybackAt) };
    },
    getQuoteAssetConfig,
    quoteTokenBuybackOut: (params) => resolvedQuoteProvider.quoteTokenBuybackOut(params),
    sendFlushProtocolFees: (quoteAsset) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'flushProtocolFees',
            args: [getAddress(quoteAsset)],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'routine',
        'flushProtocolFees',
      ),
    sendFlushArenaPot,
    sendFlushPoolCreatorFees: (poolId) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'flushPoolCreatorFees',
            args: [poolId],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'routine',
        'flushPoolCreatorFees',
      ),
    sendFlushReferralFees: (referrer, quoteAsset) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'flushReferralFees',
            args: [getAddress(referrer), getAddress(quoteAsset)],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'routine',
        'flushReferralFees',
      ),
    sendExecuteTokenBuybackBurn: (params) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'executeTokenBuybackBurn',
            args: [getAddress(params.token), params.clipAmount, params.minTokenOut, params.deadline],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'routine',
        'executeTokenBuybackBurn',
      ),
    async getTeamFeePushTargets(splitPools, quoteAssets) {
      if (contracts.launchHook === zeroAddress) return [];
      const targets: TeamFeePushTarget[] = [];
      const protocolTreasury = await boundedRead(() =>
        publicClient.readContract({
          address: contracts.launchHook,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'treasury',
        }),
      );
      if (protocolTreasury !== zeroAddress) {
        const treasuryAddr = getAddress(protocolTreasury);
        for (const asset of quoteAssets) {
          targets.push({ account: treasuryAddr, asset: getAddress(asset) });
        }
      }
      for (const pool of splitPools) {
        try {
          const recipients = await boundedRead(() =>
            publicClient.readContract({
              address: contracts.launchHook,
              abi: LAUNCH_HOOK_ABI,
              functionName: 'getTeamSplits',
              args: [pool.poolId],
            }),
          );
          const quoteAddr = getAddress(pool.quoteAsset);
          for (const recipient of recipients) {
            const addr = getAddress(recipient.account);
            if (addr !== zeroAddress) {
              targets.push({ account: addr, asset: quoteAddr });
            }
          }
        } catch {
          // Ignore single pool split read error so other targets still process
        }
      }
      return targets;
    },
    getTeamClaimable: (accountAddr, asset) =>
      contracts.launchHook !== zeroAddress
        ? boundedRead(() =>
            publicClient.readContract({
              address: contracts.launchHook,
              abi: LAUNCH_HOOK_ABI,
              functionName: 'teamClaimable',
              args: [getAddress(accountAddr), getAddress(asset)],
            }),
          )
        : Promise.resolve(0n),
    async quoteSafeAssetValueHype(asset, amount) {
      if (amount <= 0n) return 0n;
      const addr = getAddress(asset);
      if (addr === zeroAddress || addr === getAddress(ELYSIUM_ADDRESSES.WHYPE)) {
        return amount;
      }
      if (contracts.dailyArena === zeroAddress) return 0n;
      try {
        const res = await boundedRead(() =>
          publicClient.readContract({
            address: contracts.dailyArena,
            abi: DAILY_ARENA_ABI,
            functionName: 'quoteSafeAssetToHypeMinOut',
            args: [addr, amount],
          }),
        );
        return res[0];
      } catch {
        return 0n;
      }
    },
    getGasPrice: () => boundedRead(() => publicClient.getGasPrice()),
    estimatePushTeamFeesGas: (accountAddr, asset) =>
      boundedRead(() =>
        publicClient.estimateContractGas({
          account: account?.address ?? config.keeperAddress ?? undefined,
          address: contracts.launchHook,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'pushTeamFees',
          args: [getAddress(accountAddr), getAddress(asset)],
        }),
      ),
    sendPushTeamFees: (accountAddr, asset) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'pushTeamFees',
            args: [getAddress(accountAddr), getAddress(asset)],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'routine',
        `pushTeamFees:${getAddress(accountAddr)}:${getAddress(asset)}`,
      ),
  };

  const arenaGateway: ArenaLoopGateway = {
    async getEpochState(epoch: bigint): Promise<ArenaEpochOnChainState> {
      const [finalized, potHype, leadingToken, leadingTokenScore, topReferrers, pendingHookArenaPot] =
        await Promise.all([
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.dailyArena,
              abi: DAILY_ARENA_ABI,
              functionName: 'epochFinalized',
              args: [epoch],
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.dailyArena,
              abi: DAILY_ARENA_ABI,
              functionName: 'epochPot',
              args: [epoch],
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.dailyArena,
              abi: DAILY_ARENA_ABI,
              functionName: 'leadingToken',
              args: [epoch],
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.dailyArena,
              abi: DAILY_ARENA_ABI,
              functionName: 'leadingTokenScore',
              args: [epoch],
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.dailyArena,
              abi: DAILY_ARENA_ABI,
              functionName: 'getTopReferrers',
              args: [epoch],
            }),
          ),
          contracts.launchHook !== zeroAddress
            ? boundedRead(() =>
                publicClient.readContract({
                  address: contracts.launchHook,
                  abi: LAUNCH_HOOK_ABI,
                  functionName: 'pendingArenaPot',
                  args: [epoch],
                }),
              )
            : Promise.resolve(0n),
        ]);
      return {
        epoch,
        finalized,
        potHype,
        leadingToken: getAddress(leadingToken),
        leadingTokenScore,
        topReferrers: topReferrers.map((addr) => getAddress(addr)),
        pendingHookArenaPot,
      };
    },
    getTokenScore: (epoch, token) =>
      boundedRead(() =>
        publicClient.readContract({
          address: contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'tokenScore',
          args: [epoch, getAddress(token)],
        }),
      ),
    getReferrerScore: (epoch, referrer) =>
      boundedRead(() =>
        publicClient.readContract({
          address: contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'referrerScore',
          args: [epoch, getAddress(referrer)],
        }),
      ),
    sendFlushArenaPot,
    sendProposeTokenWinner: (epoch, token) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.dailyArena,
            abi: DAILY_ARENA_ABI,
            functionName: 'proposeTokenWinner',
            args: [epoch, getAddress(token)],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'arena',
        `proposeTokenWinner:${epoch.toString()}`,
      ),
    sendProposeTopReferrer: (epoch, referrer) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.dailyArena,
            abi: DAILY_ARENA_ABI,
            functionName: 'proposeTopReferrer',
            args: [epoch, getAddress(referrer)],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'arena',
        `proposeTopReferrer:${epoch.toString()}`,
      ),
    sendFinalizeEpoch: (epoch) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.dailyArena,
            abi: DAILY_ARENA_ABI,
            functionName: 'finalizeEpoch',
            args: [epoch],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'arena',
        `finalizeEpoch:${epoch.toString()}`,
      ),
  };

  const arenaAssetGateway: ArenaAssetLoopGateway = {
    getPendingHookArenaAssetPot: (asset) =>
      contracts.launchHook !== zeroAddress
        ? boundedRead(() =>
            publicClient.readContract({
              address: contracts.launchHook,
              abi: LAUNCH_HOOK_ABI,
              functionName: 'pendingArenaAssetPot',
              args: [getAddress(asset)],
            }),
          )
        : Promise.resolve(0n),
    getPendingArenaAssetPot: (asset) =>
      contracts.dailyArena !== zeroAddress
        ? boundedRead(() =>
            publicClient.readContract({
              address: contracts.dailyArena,
              abi: DAILY_ARENA_ABI,
              functionName: 'pendingAssetPot',
              args: [getAddress(asset)],
            }),
          )
        : Promise.resolve(0n),
    async getArenaAssetConfig(asset) {
      const cfg = await boundedRead(() =>
        publicClient.readContract({
          address: contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'getArenaAssetConfig',
          args: [getAddress(asset)],
        }),
      );
      return {
        minBatchHype: cfg.minBatchHype,
        maxGasShareBps: Number(cfg.maxGasShareBps),
        maxImpactBps: Number(cfg.maxImpactBps),
      };
    },
    getQuoteAssetConfig,
    getPairRoute,
    async quoteSafeAssetToHypeMinOut(asset, clipAmount) {
      const res = await boundedRead(() =>
        publicClient.readContract({
          address: contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'quoteSafeAssetToHypeMinOut',
          args: [getAddress(asset), clipAmount],
        }),
      );
      return { safeMinHypeOut: res[0], spotHypeOut: res[1] };
    },
    async quoteSafeHypeToAssetMinOut(asset, clipAmount) {
      const res = await boundedRead(() =>
        publicClient.readContract({
          address: contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'quoteSafeHypeToAssetMinOut',
          args: [getAddress(asset), clipAmount],
        }),
      );
      return { safeMinAssetOut: res[0], spotAssetOut: res[1] };
    },
    async getCollarBounds(asset) {
      if (contracts.assetRegistry === zeroAddress) return null;
      const res = await boundedRead(() =>
        publicClient.readContract({
          address: contracts.assetRegistry,
          abi: ASSET_REGISTRY_ABI,
          functionName: 'getCollarBounds',
          args: [zeroAddress, getAddress(asset)],
        }),
      );
      if (res[0] === 0n && res[1] === 0n) return null;
      return { minRateE18: res[0], maxRateE18: res[1] };
    },
    quoteErc20ToHypeOut: (asset, clipAmount) => resolvedQuoteProvider.quoteErc20ToHypeOut(asset, clipAmount),
    getGasPrice: () => boundedRead(() => publicClient.getGasPrice()),
    estimateConvertAssetGas: (params) =>
      boundedRead(() =>
        publicClient.estimateContractGas({
          account: account?.address ?? config.keeperAddress ?? undefined,
          address: contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'convertAssetToHype',
          args: [getAddress(params.asset), params.clipAmount, params.minHypeOut, params.deadline],
        }),
      ),
    async simulateConvertAssetToHype(params) {
      await boundedRead(() =>
        sendPublicClient.simulateContract({
          account: account ?? config.keeperAddress ?? undefined,
          address: contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'convertAssetToHype',
          args: [getAddress(params.asset), params.clipAmount, params.minHypeOut, params.deadline],
        }),
      );
    },
    sendFlushArenaAssetPot: (asset) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'flushArenaAssetPot',
            args: [getAddress(asset)],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'arena',
        `flushArenaAssetPot:${getAddress(asset)}`,
      ),
    async sendConvertAssetToHype(params) {
      const potBefore = await boundedRead(() =>
        publicClient.readContract({
          address: contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'currentEpoch',
        }),
      ).then((epoch) =>
        boundedRead(() =>
          publicClient.readContract({
            address: contracts.dailyArena,
            abi: DAILY_ARENA_ABI,
            functionName: 'epochPot',
            args: [epoch],
          }),
        ),
      );
      const txHash = await sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.dailyArena,
            abi: DAILY_ARENA_ABI,
            functionName: 'convertAssetToHype',
            args: [getAddress(params.asset), params.clipAmount, params.minHypeOut, params.deadline],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'arena',
        `convertArenaAsset:${getAddress(params.asset)}`,
      );
      let gasUsed = 0n;
      let hypeOut = params.minHypeOut;
      try {
        const receipt = await publicClient.getTransactionReceipt({ hash: txHash });
        gasUsed = receipt.gasUsed;
        const epochNow = await boundedRead(() =>
          publicClient.readContract({
            address: contracts.dailyArena,
            abi: DAILY_ARENA_ABI,
            functionName: 'currentEpoch',
          }),
        );
        const potAfter = await boundedRead(() =>
          publicClient.readContract({
            address: contracts.dailyArena,
            abi: DAILY_ARENA_ABI,
            functionName: 'epochPot',
            args: [epochNow],
          }),
        );
        if (potAfter > potBefore) {
          hypeOut = potAfter - potBefore;
        }
      } catch {
        // Fallback to minHypeOut when receipt/pot delta read transiently fails
      }
      return { txHash, hypeOut, gasUsed };
    },
    getPendingWinnerBuybackHype: (winner) =>
      boundedRead(() =>
        publicClient.readContract({
          address: contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'pendingWinnerBuybackHype',
          args: [getAddress(winner)],
        }),
      ),
    getTokenQuoteAsset: (winner) =>
      boundedRead(() =>
        publicClient.readContract({
          address: contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'tokenQuoteAsset',
          args: [getAddress(winner)],
        }),
      ).then((addr) => getAddress(addr)),
    quoteHypeToErc20Out: (asset, clipAmount) =>
      resolvedQuoteProvider.quoteHypeToErc20Out
        ? resolvedQuoteProvider.quoteHypeToErc20Out(asset, clipAmount)
        : Promise.resolve(0n),
    async simulateDispatchWinnerBuyback(params) {
      await boundedRead(() =>
        sendPublicClient.simulateContract({
          account: account ?? config.keeperAddress ?? undefined,
          address: contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'dispatchWinnerBuyback',
          args: [getAddress(params.winner), params.clipAmount, params.minQuoteOut, params.deadline],
        }),
      );
    },
    sendDispatchWinnerBuyback: (params) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.dailyArena,
            abi: DAILY_ARENA_ABI,
            functionName: 'dispatchWinnerBuyback',
            args: [getAddress(params.winner), params.clipAmount, params.minQuoteOut, params.deadline],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'arena',
        `dispatchWinnerBuyback:${getAddress(params.winner)}`,
      ),
  };

  const buybackGateway: BuybackLoopGateway = {
    async getVaultState(): Promise<PourBuybackOnChainState> {
      if (contracts.pourBuybackVault === zeroAddress) {
        return {
          configLocked: false,
          pourToken: zeroAddress,
          pourPoolId: zeroHash,
          pourQuoteAsset: zeroAddress,
          pendingHype: 0n,
          maxClipHype: 0n,
          cooldownSeconds: 0,
          lastBurnAt: 0,
          whype: zeroAddress,
        };
      }
      if (lockedBuybackStaticCache) {
        const [pendingHype, maxClipHype, cooldownSeconds, lastBurnAt] = await Promise.all([
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'pendingHype',
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'maxClipHype',
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'cooldownSeconds',
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'lastBurnAt',
            }),
          ),
        ]);
        return {
          configLocked: true,
          pourToken: lockedBuybackStaticCache.pourToken,
          pourPoolId: lockedBuybackStaticCache.pourPoolId,
          pourQuoteAsset: lockedBuybackStaticCache.pourQuoteAsset,
          pendingHype,
          maxClipHype,
          cooldownSeconds: Number(cooldownSeconds),
          lastBurnAt: Number(lastBurnAt),
          whype: lockedBuybackStaticCache.whype,
        };
      }
      const [
        configLocked,
        pourToken,
        pourPoolId,
        pourQuoteAsset,
        pendingHype,
        maxClipHype,
        cooldownSeconds,
        lastBurnAt,
        whype,
      ] = await Promise.all([
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'configLocked',
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'pourToken',
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'pourPoolId',
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'pourQuoteAsset',
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'pendingHype',
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'maxClipHype',
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'cooldownSeconds',
            }),
          ),
          boundedRead(() =>
            publicClient.readContract({
              address: contracts.pourBuybackVault,
              abi: POUR_BUYBACK_VAULT_ABI,
              functionName: 'lastBurnAt',
            }),
          ),
          buybackWhypeCache !== null
            ? Promise.resolve(buybackWhypeCache)
            : boundedRead(() =>
                publicClient.readContract({
                  address: contracts.pourBuybackVault,
                  abi: POUR_BUYBACK_VAULT_ABI,
                  functionName: 'whype',
                }),
              ),
        ]);
      const normalizedWhype = getAddress(whype);
      buybackWhypeCache = normalizedWhype;
      const normalizedPourToken = getAddress(pourToken);
      const normalizedPourQuote = getAddress(pourQuoteAsset);
      if (configLocked) {
        lockedBuybackStaticCache = {
          pourToken: normalizedPourToken,
          pourPoolId,
          pourQuoteAsset: normalizedPourQuote,
          whype: normalizedWhype,
        };
      }
      return {
        configLocked,
        pourToken: normalizedPourToken,
        pourPoolId,
        pourQuoteAsset: normalizedPourQuote,
        pendingHype,
        maxClipHype,
        cooldownSeconds: Number(cooldownSeconds),
        lastBurnAt: Number(lastBurnAt),
        whype: normalizedWhype,
      };
    },
    async getPendingErc20State(asset: Address) {
      if (contracts.pourBuybackVault === zeroAddress) {
        return { pending: 0n, lastConvertAt: 0 };
      }
      const addr = getAddress(asset);
      const [pending, lastConvertAt] = await Promise.all([
        boundedRead(() =>
          publicClient.readContract({
            address: contracts.pourBuybackVault,
            abi: POUR_BUYBACK_VAULT_ABI,
            functionName: 'pendingErc20',
            args: [addr],
          }),
        ),
        boundedRead(() =>
          publicClient.readContract({
            address: contracts.pourBuybackVault,
            abi: POUR_BUYBACK_VAULT_ABI,
            functionName: 'lastConvertAt',
            args: [addr],
          }),
        ),
      ]);
      return { pending, lastConvertAt: Number(lastConvertAt) };
    },
    getQuoteAssetConfig,
    getPairRoute,
    quoteErc20ToHypeOut: (asset, clipAmount) => resolvedQuoteProvider.quoteErc20ToHypeOut(asset, clipAmount),
    quoteHypeToErc20Out: (asset, clipAmount) =>
      resolvedQuoteProvider.quoteHypeToErc20Out
        ? resolvedQuoteProvider.quoteHypeToErc20Out(asset, clipAmount)
        : Promise.resolve(0n),
    quoteHypeToPourOut: (pourToken, clipAmount) =>
      resolvedQuoteProvider.quoteHypeToPourOut(pourToken, clipAmount),
    quoteQuoteToPourOut: (pourToken, quoteAsset, clipAmount) =>
      resolvedQuoteProvider.quoteQuoteToPourOut
        ? resolvedQuoteProvider.quoteQuoteToPourOut(pourToken, quoteAsset, clipAmount)
        : resolvedQuoteProvider.quoteHypeToPourOut(pourToken, clipAmount),
    sendConvertErc20ToHype: (params) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.pourBuybackVault,
            abi: POUR_BUYBACK_VAULT_ABI,
            functionName: 'convertErc20ToHype',
            args: [getAddress(params.asset), params.clipAmount, params.minHypeOut, params.deadline],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'routine',
        'convertErc20ToHype',
      ),
    sendConvertHypeToPourQuote: (params) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.pourBuybackVault,
            abi: POUR_BUYBACK_VAULT_ABI,
            functionName: 'convertHypeToPourQuote',
            args: [params.clipAmount, params.minQuoteOut, params.deadline],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'routine',
        'convertHypeToPourQuote',
      ),
    sendExecuteBuybackBurn: (params) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.pourBuybackVault,
            abi: POUR_BUYBACK_VAULT_ABI,
            functionName: 'executeBuybackBurn',
            args: [params.clipAmount, params.minPourOut, params.deadline],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'routine',
        'executeBuybackBurn',
      ),
  };

  const fillerGateway: FillerLoopGateway = {
    async getV4SqrtPriceX96(poolId: Hex): Promise<bigint> {
      const slot0Word = await boundedRead(() =>
        publicClient.readContract({
          address: ELYSIUM_ADDRESSES.PoolManager,
          abi: POOL_MANAGER_ABI,
          functionName: 'extsload',
          args: [computeV4PoolStateSlot(poolId)],
        }),
      );
      return decodeV4SqrtPriceX96(slot0Word);
    },
    async getInventoryBalance(rewardAsset: Address): Promise<bigint> {
      if (contracts.hardAssetFiller === zeroAddress || rewardAsset === zeroAddress) return 0n;
      return boundedRead(() =>
        publicClient.readContract({
          address: getAddress(rewardAsset),
          abi: ERC20_ABI,
          functionName: 'balanceOf',
          args: [contracts.hardAssetFiller],
        }),
      );
    },
    async getRateBounds(quoteAsset: Address, rewardAsset: Address) {
      if (contracts.hardAssetFiller === zeroAddress) {
        return { minRateE18: 0n, maxRateE18: 0n };
      }
      const res = await boundedRead(() =>
        publicClient.readContract({
          address: contracts.hardAssetFiller,
          abi: HARD_ASSET_FILLER_ABI,
          functionName: 'effectiveRateBounds',
          args: [getAddress(quoteAsset), getAddress(rewardAsset)],
        }),
      );
      return { minRateE18: res[0], maxRateE18: res[1] };
    },
    async getRate(quoteAsset: Address, rewardAsset: Address) {
      if (contracts.hardAssetFiller === zeroAddress) {
        return { rewardPerQuoteE18: 0n, updatedAt: 0, maxAge: 0, spreadBps: 0 };
      }
      const res = await boundedRead(() =>
        publicClient.readContract({
          address: contracts.hardAssetFiller,
          abi: HARD_ASSET_FILLER_ABI,
          functionName: 'rates',
          args: [getAddress(quoteAsset), getAddress(rewardAsset)],
        }),
      );
      return {
        rewardPerQuoteE18: res[0],
        updatedAt: Number(res[1]),
        maxAge: Number(res[2]),
        spreadBps: Number(res[3]),
      };
    },
    async getPairRoute(quoteAsset: Address, rewardAsset: Address) {
      if (contracts.assetRegistry === zeroAddress) return null;
      const route = await boundedRead(() =>
        publicClient.readContract({
          address: contracts.assetRegistry,
          abi: ASSET_REGISTRY_ABI,
          functionName: 'getPairRoute',
          args: [getAddress(quoteAsset), getAddress(rewardAsset)],
        }),
      );
      return { venue: Number(route.venue) };
    },
    async getRecentFillsSummary(windowStartTimestamp: number) {
      if (!getRecentFillsSummary) return new Map();
      return getRecentFillsSummary(windowStartTimestamp);
    },
    sendSetRate: (params) =>
      sendTx(
        async (client, tx) => {
          const { request } = await sendPublicClient.simulateContract({
            account: account!,
            address: contracts.hardAssetFiller,
            abi: HARD_ASSET_FILLER_ABI,
            functionName: 'setRate',
            args: [
              getAddress(params.quoteAsset),
              getAddress(params.rewardAsset),
              params.rewardPerQuoteE18,
              params.maxAge,
              params.spreadBps,
            ],
            nonce: tx.nonce,
            gasPrice: tx.gasPrice,
          });
          return client.writeContract(request);
        },
        'routine',
        'setRate',
      ),
  };

  const pourPredictAddr =
    contracts.pourPredict && getAddress(contracts.pourPredict) !== zeroAddress
      ? getAddress(contracts.pourPredict)
      : null;

  const predictGateway: PredictLoopGateway | null = pourPredictAddr
    ? {
        async getMarket(marketId: bigint): Promise<PredictMarketOnChainState> {
          return memoizeTick(`predictMarket:${marketId.toString()}`, async () => {
            const raw = await boundedRead(() =>
              publicClient.readContract({
                address: pourPredictAddr,
                abi: POUR_PREDICT_ABI,
                functionName: 'getMarket',
                args: [marketId],
              }),
            );
            return {
              marketId,
              kind: Number(raw.kind),
              outcome: Number(raw.outcome),
              isToken0A: raw.isToken0A,
              isToken0B: raw.isToken0B,
              milestoneHit: raw.milestoneHit,
              startLocked: raw.startLocked,
              endLocked: raw.endLocked,
              hitCount: Number(raw.hitCount),
              startSampleCount: Number(raw.startSampleCount),
              endSampleCount: Number(raw.endSampleCount),
              feeBps: Number(raw.feeBps),
              createdAt: Number(raw.createdAt),
              betCloseAt: Number(raw.betCloseAt),
              resolveAt: Number(raw.resolveAt),
              lastHitAt: Number(raw.lastHitAt),
              lastStartSampleAt: Number(raw.lastStartSampleAt),
              lastEndSampleAt: Number(raw.lastEndSampleAt),
              targetTick: Number(raw.targetTick),
              startTickA: Number(raw.startTickA),
              startTickB: Number(raw.startTickB),
              endTickA: Number(raw.endTickA),
              endTickB: Number(raw.endTickB),
              tokenA: getAddress(raw.tokenA),
              tokenB: getAddress(raw.tokenB),
              partnerRecipient: getAddress(raw.partnerRecipient),
              poolIdA: raw.poolIdA,
              poolIdB: raw.poolIdB,
              maxTotalPotKntq: raw.maxTotalPotKntq,
              yesPool: raw.yesPool,
              noPool: raw.noPool,
              distributablePot: raw.distributablePot,
            };
          });
        },
        async getPoolTick(poolId: Hex): Promise<number> {
          return memoizeTick(`v4Tick:${poolId.toLowerCase()}`, async () => {
            const slot0Word = await boundedRead(() =>
              publicClient.readContract({
                address: ELYSIUM_ADDRESSES.PoolManager,
                abi: POOL_MANAGER_ABI,
                functionName: 'extsload',
                args: [computeV4PoolStateSlot(poolId)],
              }),
            );
            return decodeV4Slot0Tick(slot0Word);
          });
        },
        isCreationPaused: () =>
          memoizeTick('predictCreationPaused', () =>
            boundedRead(() =>
              publicClient.readContract({
                address: pourPredictAddr,
                abi: POUR_PREDICT_ABI,
                functionName: 'creationPaused',
              }),
            ),
          ),
        getActiveMilestoneMarket: (token: Address) => {
          const normalized = getAddress(token);
          return memoizeTick(`predictActiveMilestone:${normalized.toLowerCase()}`, () =>
            boundedRead(() =>
              publicClient.readContract({
                address: pourPredictAddr,
                abi: POUR_PREDICT_ABI,
                functionName: 'activeMilestoneMarket',
                args: [normalized],
              }),
            ),
          );
        },
        getActiveDeathmatches: () =>
          memoizeTick('predictActiveDeathmatches', () =>
            boundedRead(() =>
              publicClient.readContract({
                address: pourPredictAddr,
                abi: POUR_PREDICT_ABI,
                functionName: 'activeDeathmatches',
              }),
            ),
          ),
        sendCheckpoint: (marketId: bigint) =>
          sendTx(
            async (client, tx) => {
              const { request } = await sendPublicClient.simulateContract({
                account: account!,
                address: pourPredictAddr,
                abi: POUR_PREDICT_ABI,
                functionName: 'checkpoint',
                args: [marketId],
                nonce: tx.nonce,
                gasPrice: tx.gasPrice,
              });
              return client.writeContract(request);
            },
            'routine',
            `predict:checkpoint:${marketId.toString()}`,
          ),
        sendChallengeCheckpoint: (marketId: bigint) =>
          sendTx(
            async (client, tx) => {
              const { request } = await sendPublicClient.simulateContract({
                account: account!,
                address: pourPredictAddr,
                abi: POUR_PREDICT_ABI,
                functionName: 'challengeCheckpoint',
                args: [marketId],
                nonce: tx.nonce,
                gasPrice: tx.gasPrice,
              });
              return client.writeContract(request);
            },
            'routine',
            `predict:challengeCheckpoint:${marketId.toString()}`,
          ),
        sendCheckpointStart: (marketId: bigint) =>
          sendTx(
            async (client, tx) => {
              const { request } = await sendPublicClient.simulateContract({
                account: account!,
                address: pourPredictAddr,
                abi: POUR_PREDICT_ABI,
                functionName: 'checkpointStart',
                args: [marketId],
                nonce: tx.nonce,
                gasPrice: tx.gasPrice,
              });
              return client.writeContract(request);
            },
            'routine',
            `predict:checkpointStart:${marketId.toString()}`,
          ),
        sendCheckpointEnd: (marketId: bigint) =>
          sendTx(
            async (client, tx) => {
              const { request } = await sendPublicClient.simulateContract({
                account: account!,
                address: pourPredictAddr,
                abi: POUR_PREDICT_ABI,
                functionName: 'checkpointEnd',
                args: [marketId],
                nonce: tx.nonce,
                gasPrice: tx.gasPrice,
              });
              return client.writeContract(request);
            },
            'routine',
            `predict:checkpointEnd:${marketId.toString()}`,
          ),
        sendResolve: (marketId: bigint) =>
          sendTx(
            async (client, tx) => {
              const { request } = await sendPublicClient.simulateContract({
                account: account!,
                address: pourPredictAddr,
                abi: POUR_PREDICT_ABI,
                functionName: 'resolve',
                args: [marketId],
                nonce: tx.nonce,
                gasPrice: tx.gasPrice,
              });
              return client.writeContract(request);
            },
            'routine',
            `predict:resolve:${marketId.toString()}`,
          ),
        sendCreateMilestoneMarket: (params) =>
          sendTx(
            async (client, tx) => {
              const { request } = await sendPublicClient.simulateContract({
                account: account!,
                address: pourPredictAddr,
                abi: POUR_PREDICT_ABI,
                functionName: 'createMilestoneMarket',
                args: [
                  getAddress(params.token),
                  params.targetTickOffset,
                  params.betWindow,
                  params.raceDuration,
                ],
                nonce: tx.nonce,
                gasPrice: tx.gasPrice,
              });
              return client.writeContract(request);
            },
            'routine',
            `predict:createMilestone:${getAddress(params.token)}`,
          ),
        sendCreateDeathmatchMarket: (params) =>
          sendTx(
            async (client, tx) => {
              const { request } = await sendPublicClient.simulateContract({
                account: account!,
                address: pourPredictAddr,
                abi: POUR_PREDICT_ABI,
                functionName: 'createDeathmatchMarket',
                args: [
                  getAddress(params.tokenA),
                  getAddress(params.tokenB),
                  params.betWindow,
                  params.raceDuration,
                ],
                nonce: tx.nonce,
                gasPrice: tx.gasPrice,
              });
              return client.writeContract(request);
            },
            'routine',
            `predict:createDeathmatch:${getAddress(params.tokenA)}:${getAddress(params.tokenB)}`,
          ),
      }
    : null;

  const pourAlphaVaultFactoryAddr =
    contracts.pourAlphaVaultFactory && getAddress(contracts.pourAlphaVaultFactory) !== zeroAddress
      ? getAddress(contracts.pourAlphaVaultFactory)
      : null;

  let vaultFactoryKntqCache: Address | null = null;
  const staticVaultDividendTokenCache = new Map<
    string,
    { readonly registered: boolean; readonly rewardAsset: Address }
  >();
  const VAULT_DISCOVERY_CHUNK_SIZE = 50;
  const VAULT_SNAPSHOT_CHUNK_SIZE = 12;
  const VAULT_DIVIDEND_CHUNK_SIZE = 50;

  const vaultGateway: VaultLoopGateway | null = pourAlphaVaultFactoryAddr
    ? {
        async getVaultCount(): Promise<number> {
          return memoizeTick('alphaVaultCount', async () => {
            const count = await boundedRead(() =>
              publicClient.readContract({
                address: pourAlphaVaultFactoryAddr,
                abi: POUR_ALPHA_VAULT_FACTORY_ABI,
                functionName: 'vaultCount',
              }),
            );
            return Number(count);
          });
        },
        async getVaultsAt(indices: readonly number[]): Promise<readonly Address[]> {
          if (indices.length === 0) return [];
          const out: Address[] = [];
          for (let i = 0; i < indices.length; i += VAULT_DISCOVERY_CHUNK_SIZE) {
            const chunk = indices.slice(i, i + VAULT_DISCOVERY_CHUNK_SIZE);
            const results = await boundedRead(() =>
              publicClient.multicall({
                allowFailure: false,
                contracts: chunk.map((index) => ({
                  address: pourAlphaVaultFactoryAddr,
                  abi: POUR_ALPHA_VAULT_FACTORY_ABI,
                  functionName: 'vaultAt' as const,
                  args: [BigInt(index)] as const,
                })),
              }),
            );
            for (const addr of results) {
              out.push(getAddress(addr));
            }
          }
          return out;
        },
        async getVaultSnapshots(
          vaults: readonly Address[],
        ): Promise<ReadonlyMap<Address, VaultOnChainSnapshot>> {
          const out = new Map<Address, VaultOnChainSnapshot>();
          if (vaults.length === 0) return out;
          for (let i = 0; i < vaults.length; i += VAULT_SNAPSHOT_CHUNK_SIZE) {
            const chunk = vaults.slice(i, i + VAULT_SNAPSHOT_CHUNK_SIZE).map((v) => getAddress(v));
            const calls = chunk.flatMap((vault) => [
              { address: vault, abi: POUR_ALPHA_VAULT_ABI, functionName: 'getOpenPositions' as const },
              { address: vault, abi: POUR_ALPHA_VAULT_ABI, functionName: 'canSettleEpoch' as const },
              { address: vault, abi: POUR_ALPHA_VAULT_ABI, functionName: 'totalShares' as const },
              { address: vault, abi: POUR_ALPHA_VAULT_ABI, functionName: 'tradingKntq' as const },
              {
                address: vault,
                abi: POUR_ALPHA_VAULT_ABI,
                functionName: 'highWaterMarkNavPerShare' as const,
              },
              {
                address: vault,
                abi: POUR_ALPHA_VAULT_ABI,
                functionName: 'totalPendingDepositsKntq' as const,
              },
              {
                address: vault,
                abi: POUR_ALPHA_VAULT_ABI,
                functionName: 'pendingQueueLengths' as const,
              },
              { address: vault, abi: POUR_ALPHA_VAULT_ABI, functionName: 'navPerShare' as const },
            ]);
            const results = await boundedRead(() =>
              publicClient.multicall({
                allowFailure: true,
                contracts: calls,
              }),
            );
            for (let j = 0; j < chunk.length; j += 1) {
              const base = j * 8;
              const openPosRes = results[base];
              const canSettleRes = results[base + 1];
              const totalSharesRes = results[base + 2];
              const tradingKntqRes = results[base + 3];
              const hwmRes = results[base + 4];
              const pendingDepRes = results[base + 5];
              const queueLenRes = results[base + 6];
              const navRes = results[base + 7];
              if (
                !openPosRes ||
                !canSettleRes ||
                !totalSharesRes ||
                !tradingKntqRes ||
                !hwmRes ||
                !pendingDepRes ||
                !queueLenRes ||
                !navRes ||
                openPosRes.status !== 'success' ||
                canSettleRes.status !== 'success' ||
                totalSharesRes.status !== 'success' ||
                tradingKntqRes.status !== 'success' ||
                hwmRes.status !== 'success' ||
                pendingDepRes.status !== 'success' ||
                queueLenRes.status !== 'success' ||
                navRes.status !== 'success'
              ) {
                continue;
              }
              const vault = chunk[j]!;
              const queueTuple = queueLenRes.result as readonly [bigint, bigint];
              out.set(vault, {
                vault,
                openPositions: (openPosRes.result as readonly Address[]).map((t) => getAddress(t)),
                canSettleEpoch: canSettleRes.result as boolean,
                totalShares: totalSharesRes.result as bigint,
                tradingKntq: tradingKntqRes.result as bigint,
                highWaterMarkNavPerShare: hwmRes.result as bigint,
                totalPendingDepositsKntq: pendingDepRes.result as bigint,
                pendingDepositQueueLength: queueTuple[0],
                pendingRedeemQueueLength: queueTuple[1],
                navPerShare: navRes.result as bigint,
              });
            }
          }
          return out;
        },
        async getPendingDividends(
          pairs: readonly VaultDividendPair[],
        ): Promise<ReadonlyMap<string, bigint>> {
          const out = new Map<string, bigint>();
          if (contracts.dividendVault === zeroAddress || pairs.length === 0) {
            return out;
          }

          let kntqAddress = vaultFactoryKntqCache;
          if (!kntqAddress) {
            try {
              const factoryKntq = await boundedRead(() =>
                publicClient.readContract({
                  address: pourAlphaVaultFactoryAddr,
                  abi: POUR_ALPHA_VAULT_FACTORY_ABI,
                  functionName: 'kntq',
                }),
              );
              kntqAddress = getAddress(factoryKntq);
              vaultFactoryKntqCache = kntqAddress;
            } catch {
              kntqAddress = getAddress(ELYSIUM_ADDRESSES.KNTQ);
            }
          }
          const kntqLower = kntqAddress.toLowerCase();

          // Cache per-token dividend rewardAsset once so non-KNTQ or non-dividend tokens are skipped cleanly
          const uncachedTokens: Address[] = [];
          const seenUncached = new Set<string>();
          for (const pair of pairs) {
            const tokenAddr = getAddress(pair.token);
            const key = tokenAddr.toLowerCase();
            if (!staticVaultDividendTokenCache.has(key) && !seenUncached.has(key)) {
              seenUncached.add(key);
              uncachedTokens.push(tokenAddr);
            }
          }

          for (let i = 0; i < uncachedTokens.length; i += VAULT_DIVIDEND_CHUNK_SIZE) {
            const chunk = uncachedTokens.slice(i, i + VAULT_DIVIDEND_CHUNK_SIZE);
            const stateResults = await boundedRead(() =>
              publicClient.multicall({
                allowFailure: true,
                contracts: chunk.map((token) => ({
                  address: contracts.dividendVault,
                  abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
                  functionName: 'tokenStates' as const,
                  args: [token] as const,
                })),
              }),
            );
            for (let j = 0; j < chunk.length; j += 1) {
              const res = stateResults[j];
              if (!res || res.status !== 'success') continue;
              const tuple = res.result as readonly [
                Address,
                Address,
                bigint,
                bigint,
                bigint,
                bigint,
                bigint,
                number,
                number,
                boolean,
              ];
              staticVaultDividendTokenCache.set(chunk[j]!.toLowerCase(), {
                registered: tuple[9],
                rewardAsset: getAddress(tuple[1]),
              });
            }
          }

          const eligiblePairs = pairs.filter((pair) => {
            const meta = staticVaultDividendTokenCache.get(pair.token.toLowerCase());
            return Boolean(meta && meta.registered && meta.rewardAsset.toLowerCase() === kntqLower);
          });

          for (let i = 0; i < eligiblePairs.length; i += VAULT_DIVIDEND_CHUNK_SIZE) {
            const chunk = eligiblePairs.slice(i, i + VAULT_DIVIDEND_CHUNK_SIZE);
            const pendingResults = await boundedRead(() =>
              publicClient.multicall({
                allowFailure: true,
                contracts: chunk.map((pair) => ({
                  address: contracts.dividendVault,
                  abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
                  functionName: 'pendingReward' as const,
                  args: [getAddress(pair.token), getAddress(pair.vault)] as const,
                })),
              }),
            );
            for (let j = 0; j < chunk.length; j += 1) {
              const res = pendingResults[j];
              if (!res || res.status !== 'success') continue;
              const pair = chunk[j]!;
              out.set(vaultDividendPairKey(pair.vault, pair.token), res.result as bigint);
            }
          }

          return out;
        },
        sendHarvestDividends: (vault: Address, token: Address) =>
          sendTx(
            async (client, tx) => {
              const vaultAddr = getAddress(vault);
              const tokenAddr = getAddress(token);
              const { request } = await sendPublicClient.simulateContract({
                account: account!,
                address: vaultAddr,
                abi: POUR_ALPHA_VAULT_ABI,
                functionName: 'harvestDividends',
                args: [tokenAddr],
                nonce: tx.nonce,
                gasPrice: tx.gasPrice,
              });
              return client.writeContract(request);
            },
            'routine',
            `vault:harvestDividends:${getAddress(vault)}:${getAddress(token)}`,
          ),
        sendSettleEpoch: (vault: Address) =>
          sendTx(
            async (client, tx) => {
              const vaultAddr = getAddress(vault);
              const { request } = await sendPublicClient.simulateContract({
                account: account!,
                address: vaultAddr,
                abi: POUR_ALPHA_VAULT_ABI,
                functionName: 'settleEpoch',
                nonce: tx.nonce,
                gasPrice: tx.gasPrice,
              });
              return client.writeContract(request);
            },
            'routine',
            `vault:settleEpoch:${getAddress(vault)}`,
          ),
      }
    : null;

  return {
    beginTick,
    getKeeperBalance: (address) => {
      const normalized = getAddress(address);
      return memoizeTick(`bal:${normalized.toLowerCase()}`, () =>
        limitedRpcRead(() => publicClient.getBalance({ address: normalized })),
      );
    },
    getChainTimestamp: () =>
      memoizeTick('chainTs', () =>
        limitedRpcRead(async () => {
          const block = await publicClient.getBlock({ blockTag: 'latest' });
          return Number(block.timestamp);
        }),
      ),
    dividendGateway,
    hookGateway,
    arenaGateway,
    arenaAssetGateway,
    buybackGateway,
    fillerGateway,
    predictGateway,
    vaultGateway,
  };
}

/** Aggregates recent indexed `HardAssetFiller.Filled` rows per reward asset for a deployment from Postgres. */
export async function queryRecentFillerFillsSummary<
  TQueryResult extends PgQueryResultHKT = PostgresJsQueryResultHKT,
>(
  db: PgDatabase<TQueryResult, typeof schema>,
  windowStartTimestamp: number,
  deploymentId: string = DEFAULT_DEPLOYMENT_ID,
): Promise<Map<Address, FillerRecentFillsStats>> {
  const rows = await db
    .select({
      rewardAsset: fillerFills.rewardAsset,
      rewardOut: fillerFills.rewardOut,
    })
    .from(fillerFills)
    .where(
      and(
        eq(fillerFills.deployment, deploymentId),
        gte(fillerFills.blockTimestamp, windowStartTimestamp),
      ),
    );

  const summary = new Map<Address, { count: number; totalRewardOut: bigint }>();
  for (const row of rows) {
    const addr = getAddress(row.rewardAsset);
    const prev = summary.get(addr) ?? { count: 0, totalRewardOut: 0n };
    summary.set(addr, {
      count: prev.count + 1,
      totalRewardOut: prev.totalRewardOut + BigInt(row.rewardOut),
    });
  }
  return summary;
}

export const MAX_KEEPER_TARGET_TOKENS = 5_000;
export const MAX_KEEPER_REFERRAL_TARGETS = 1_000;
export const MAX_KEEPER_MISSED_ARENA_EPOCHS = 365;
export const MAX_KEEPER_ARENA_CANDIDATES_PER_TYPE = 50;
export const MAX_KEEPER_PREDICT_MARKETS = 500;
const MAX_PREDICT_CANDIDATE_TOKENS = 20;

/** Reads active pools, tokens, referrers, and unfinalized arena epochs for a deployment from PostgreSQL. */
export class PostgresKeeperTargetsProvider<TQueryResult extends PgQueryResultHKT = PostgresJsQueryResultHKT>
  implements KeeperTargetsProvider
{
  constructor(
    private readonly db: PgDatabase<TQueryResult, typeof schema>,
    private readonly deploymentId: string = DEFAULT_DEPLOYMENT_ID,
    private readonly includePredictMarkets: boolean = false,
  ) {}

  async getTargets(nowSeconds: number): Promise<KeeperTargetsSnapshot> {
    // shortcut: capped at 5,000 tokens per tick, switch to event-driven dirty tracking if total launches exceed 5,000
    const tokenRows = await this.db
      .select({
        address: tokens.address,
        poolId: tokens.poolId,
        quoteAsset: tokens.quoteAsset,
        vaultMode: tokens.vaultMode,
      })
      .from(tokens)
      .where(eq(tokens.deployment, this.deploymentId))
      .orderBy(desc(tokens.volume24hUsd), desc(tokens.launchedAt))
      .limit(MAX_KEEPER_TARGET_TOKENS);

    const quoteSet = new Set<Address>([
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
    ]);
    const poolIds: PoolCreatorTarget[] = [];
    const splitPools: SplitPoolTarget[] = [];
    const dividendTokens: Address[] = [];
    const buybackCandidates: TokenBuybackCandidate[] = [];

    for (const row of tokenRows) {
      const tokenAddr = getAddress(row.address);
      const quoteAddr = getAddress(row.quoteAsset);
      const poolIdHex = row.poolId.toLowerCase() as Hex;
      quoteSet.add(quoteAddr);
      poolIds.push({ poolId: poolIdHex, quoteAsset: quoteAddr });
      if (row.vaultMode === 4 || row.vaultMode === 5) {
        splitPools.push({ poolId: poolIdHex, quoteAsset: quoteAddr });
      }
      if (row.vaultMode === 0 || row.vaultMode === 2 || row.vaultMode === 5) {
        dividendTokens.push(tokenAddr);
      }
      // Include Mode 1/2 (expired SocialFeeVault sweeps), Mode 3 (buyback-burn), and any Arena winner (all quote assets)
      buybackCandidates.push({ token: tokenAddr, quoteAsset: quoteAddr });
    }

    const recentRefSwaps = await this.db
      .select({
        referrer: swaps.referrer,
        quoteAsset: swaps.quoteAsset,
      })
      .from(swaps)
      .where(and(eq(swaps.deployment, this.deploymentId), isNotNull(swaps.referrer)))
      .groupBy(swaps.referrer, swaps.quoteAsset)
      .orderBy(desc(max(swaps.blockNumber)))
      .limit(MAX_KEEPER_REFERRAL_TARGETS);

    const refKeys = new Set<string>();
    const referralTargets: ReferralBucketTarget[] = [];
    for (const row of recentRefSwaps) {
      if (!row.referrer) continue;
      const referrer = getAddress(row.referrer);
      const quoteAsset = getAddress(row.quoteAsset);
      const key = `${referrer}:${quoteAsset}`;
      if (!refKeys.has(key)) {
        refKeys.add(key);
        referralTargets.push({ referrer, quoteAsset });
      }
    }

    const currentEpoch = BigInt(Math.floor(nowSeconds / Number(EPOCH_DURATION)));
    const epochSet = new Set<bigint>([currentEpoch]);
    if (currentEpoch > 0n) {
      epochSet.add(currentEpoch - 1n);
    }

    // Catch up every missed unfinalized past Arena epoch with a non-zero pot in ascending order
    const unfinalizedEpochs = await this.db
      .select({ epoch: dailyArenaEpochs.epoch })
      .from(dailyArenaEpochs)
      .where(
        and(
          eq(dailyArenaEpochs.deployment, this.deploymentId),
          eq(dailyArenaEpochs.finalized, false),
          lt(dailyArenaEpochs.epoch, currentEpoch.toString()),
          gt(dailyArenaEpochs.potHype, '0'),
        ),
      )
      .orderBy(asc(dailyArenaEpochs.epoch))
      .limit(MAX_KEEPER_MISSED_ARENA_EPOCHS);
    for (const row of unfinalizedEpochs) {
      try {
        const ep = BigInt(row.epoch);
        if (ep < currentEpoch) {
          epochSet.add(ep);
        }
      } catch {
        // Ignore malformed epoch rows
      }
    }

    const arenaEpochs = [...epochSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const prevEpochStr = (currentEpoch > 0n ? currentEpoch - 1n : 0n).toString();
    const [arenaTokenEntries, arenaReferrerEntries] = await Promise.all([
      this.db
        .select({
          address: dailyArenaEntries.address,
        })
        .from(dailyArenaEntries)
        .where(
          and(
            eq(dailyArenaEntries.deployment, this.deploymentId),
            eq(dailyArenaEntries.epoch, prevEpochStr),
            eq(dailyArenaEntries.entryType, 'token'),
          ),
        )
        .orderBy(desc(dailyArenaEntries.score))
        .limit(MAX_KEEPER_ARENA_CANDIDATES_PER_TYPE),
      this.db
        .select({
          address: dailyArenaEntries.address,
        })
        .from(dailyArenaEntries)
        .where(
          and(
            eq(dailyArenaEntries.deployment, this.deploymentId),
            eq(dailyArenaEntries.epoch, prevEpochStr),
            eq(dailyArenaEntries.entryType, 'referrer'),
          ),
        )
        .orderBy(desc(dailyArenaEntries.score))
        .limit(MAX_KEEPER_ARENA_CANDIDATES_PER_TYPE),
    ]);

    const arenaCandidateTokens: Address[] = arenaTokenEntries.map((entry) => getAddress(entry.address));
    const arenaCandidateReferrers: Address[] = arenaReferrerEntries.map((entry) => getAddress(entry.address));

    const quoteAssets = [...quoteSet];
    const erc20QuoteAssets = quoteAssets.filter((addr) => addr !== zeroAddress);

    let activePredictMarketIds: bigint[] = [];
    let predictCandidateTokens: Address[] = [];
    if (this.includePredictMarkets) {
      const unresolvedMarkets = await this.db
        .select({ marketId: predictMarkets.marketId })
        .from(predictMarkets)
        .where(
          and(
            eq(predictMarkets.deployment, this.deploymentId),
            eq(predictMarkets.outcome, PREDICT_OUTCOME.UNRESOLVED),
          ),
        )
        .orderBy(asc(predictMarkets.resolveAt), asc(predictMarkets.marketId))
        .limit(MAX_KEEPER_PREDICT_MARKETS);
      activePredictMarketIds = unresolvedMarkets.map((row) => BigInt(row.marketId));
      predictCandidateTokens = tokenRows
        .slice(0, MAX_PREDICT_CANDIDATE_TOKENS)
        .map((row) => getAddress(row.address));
    }

    return {
      quoteAssets,
      erc20QuoteAssets,
      arenaEpochs,
      poolIds,
      splitPools,
      referralTargets,
      dividendTokens,
      buybackCandidates,
      arenaCandidateTokens,
      arenaCandidateReferrers,
      activePredictMarketIds,
      predictCandidateTokens,
    };
  }
}

export function createKeeperDbHandle(databaseUrl: string): IndexerDbHandle {
  return createIndexerDb(databaseUrl);
}
