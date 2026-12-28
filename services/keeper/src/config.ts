import {
  AddressSchema,
  DEFAULT_DEPLOYMENT_ID,
  DEFAULT_FILLER_LOW_STOCK_DAYS,
  DecimalStringSchema,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  PREDICT_START_GRACE_SEC,
  getDefaultDeployment,
  parsePourDeploymentsJson,
} from '@pour/shared';
import { type Address, type Hex, getAddress, parseEther, parseGwei, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';
import { DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS } from './arenaAssetLoop.js';
import {
  DEFAULT_FILLER_RATE_MAX_AGE,
  DEFAULT_FILLER_RATE_MOVE_BPS,
  DEFAULT_FILLER_SPREAD_BPS,
} from './fillerLoop.js';
import {
  DEFAULT_PREDICT_DEATHMATCH_BET_WINDOW_SEC,
  DEFAULT_PREDICT_DEATHMATCH_RACE_DURATION_SEC,
  DEFAULT_PREDICT_MAX_CONCURRENT_DEATHMATCHES,
  DEFAULT_PREDICT_MILESTONE_BET_WINDOW_SEC,
  DEFAULT_PREDICT_MILESTONE_RACE_DURATION_SEC,
  DEFAULT_PREDICT_MILESTONE_TARGET_TICK_OFFSET,
} from './predictLoop.js';
import {
  DEFAULT_VAULT_HARVEST_MIN_KNTQ_WEI,
  DEFAULT_VAULT_SETTLE_MIN_PROFIT_KNTQ_WEI,
} from './vaultLoop.js';

const PUBLIC_ELYSIUM_RPC_HOSTS: ReadonlySet<string> = new Set([
  'rpc.elysium.kinetiq.xyz',
  'testnet-rpc.elysium.kinetiq.xyz',
  new URL(ELYSIUM_MAINNET.rpcUrls.default.http[0]!).hostname.toLowerCase(),
  new URL(ELYSIUM_TESTNET.rpcUrls.default.http[0]!).hostname.toLowerCase(),
]);

const PLACEHOLDER_RPC_MARKERS = ['replace_with_', '.example/'];
const PRIVATE_KEY_PATTERN = /^0x[0-9a-fA-F]{64}$/;

export const DEFAULT_LOW_GAS_THRESHOLD_HYPE = '0.25';
export const DEFAULT_LOW_GAS_THRESHOLD_WEI = parseEther(DEFAULT_LOW_GAS_THRESHOLD_HYPE);
export const DEFAULT_LOW_GAS_ALERT_COOLDOWN_MS = 30 * 60 * 1_000;
export const DEFAULT_MAX_FEE_PER_GAS_GWEI = '50';
export const DEFAULT_MAX_FEE_PER_GAS_WEI = parseGwei(DEFAULT_MAX_FEE_PER_GAS_GWEI);
export const DEFAULT_KEEPER_STALL_ALERT_SECONDS = 21_600; // 6 hours

function optionalNonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseHttpUrl(raw: string, label: string): URL {
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} must use http:// or https:// protocol, got "${parsed.protocol}"`);
  }
  return parsed;
}

function parsePrivateKey(raw: string | undefined): Hex | null {
  const trimmed = optionalNonEmpty(raw);
  if (!trimmed) return null;
  if (!PRIVATE_KEY_PATTERN.test(trimmed)) {
    throw new Error('KEEPER_PRIVATE_KEY must be a 32-byte 0x-prefixed hex private key');
  }
  const key = trimmed.toLowerCase() as Hex;
  // Validates scalar lies strictly in [1, secp256k1.n - 1]
  privateKeyToAccount(key);
  return key;
}

const RawKeeperEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  CHAIN_ID: z.coerce
    .number()
    .int()
    .refine((id): id is 99901 | 99801 => id === 99901 || id === 99801, {
      message: 'CHAIN_ID must be 99901 (mainnet) or 99801 (testnet)',
    })
    .default(ELYSIUM_MAINNET.id as 99901),
  RPC_URL: z.string().url().optional(),
  ELYSIUM_RPC_URL: z.string().url().optional(),
  ELYSIUM_TESTNET_RPC_URL: z.string().url().optional(),
  ALLOW_PUBLIC_RPC: z.enum(['true', 'false']).optional(),
  DATABASE_URL: z
    .string()
    .url()
    .refine((url) => url.startsWith('postgres://') || url.startsWith('postgresql://'), {
      message: 'DATABASE_URL must use postgres:// or postgresql://',
    })
    .optional(),
  KEEPER_PRIVATE_KEY: z.string().optional(),
  KEEPER_ADDRESS: AddressSchema.optional(),
  DRY_RUN: z.enum(['true', 'false']).optional(),
  ENABLE_EMERGENCY_FALLBACK: z.enum(['true', 'false']).optional(),
  KEEPER_LOOP_INTERVAL_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(10_000),
  KEEPER_TX_DEADLINE_SECONDS: z.coerce.number().int().min(30).max(600).default(120),
  KEEPER_SLIPPAGE_BPS: z.coerce.number().int().min(1).max(500).default(100),
  KEEPER_MIN_FLUSH_WEI: z
    .string()
    .regex(/^\d+$/)
    .default('1000000000000000'), // 0.001 native/18-dec units
  KEEPER_MIN_BURN_HYPE_WEI: z
    .string()
    .regex(/^\d+$/)
    .default('75000000000000000'), // 0.075 HYPE
  KEEPER_MIN_PUSH_HYPE_WEI: z
    .string()
    .regex(/^\d+$/)
    .default('50000000000000000'), // 0.05 HYPE
  KEEPER_MAX_FEE_PER_GAS_GWEI: DecimalStringSchema.default(DEFAULT_MAX_FEE_PER_GAS_GWEI),
  LOW_GAS_THRESHOLD_HYPE: DecimalStringSchema.default(DEFAULT_LOW_GAS_THRESHOLD_HYPE),
  LOW_GAS_ALERT_COOLDOWN_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .max(86_400_000)
    .default(DEFAULT_LOW_GAS_ALERT_COOLDOWN_MS),
  FILLER_RATE_MAX_AGE: z.coerce.number().int().min(60).max(86_400).default(DEFAULT_FILLER_RATE_MAX_AGE),
  FILLER_SPREAD_BPS: z.coerce.number().int().min(0).max(300).default(DEFAULT_FILLER_SPREAD_BPS),
  FILLER_RATE_MOVE_BPS: z.coerce.number().int().min(1).max(5_000).default(DEFAULT_FILLER_RATE_MOVE_BPS),
  FILLER_LOW_STOCK_DAYS: z.coerce.number().int().min(1).max(365).default(DEFAULT_FILLER_LOW_STOCK_DAYS),
  KEEPER_STALL_ALERT_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(604_800)
    .default(DEFAULT_KEEPER_STALL_ALERT_SECONDS),
  ARENA_ASSET_STALL_ALERT_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(604_800)
    .default(DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS),
  TELEGRAM_OPS_BOT_TOKEN: z.string().optional(),
  TELEGRAM_OPS_CHAT_ID: z.string().optional(),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
  POUR_DEPLOYMENTS_JSON: z.string().optional(),
  LAUNCH_HOOK_ADDRESS: AddressSchema.default(zeroAddress),
  ASSET_REGISTRY_ADDRESS: AddressSchema.default(zeroAddress),
  HARD_ASSET_DIVIDEND_VAULT_ADDRESS: AddressSchema.optional(),
  DIVIDEND_VAULT_ADDRESS: AddressSchema.optional(),
  HARD_ASSET_FILLER_ADDRESS: AddressSchema.default(zeroAddress),
  DAILY_ARENA_ADDRESS: AddressSchema.default(zeroAddress),
  POUR_BUYBACK_VAULT_ADDRESS: AddressSchema.default(zeroAddress),
  ZAP_ROUTER_ADDRESS: AddressSchema.default(zeroAddress),
  POUR_PREDICT_ADDRESS: z.union([AddressSchema, z.literal('')]).optional(),
  POUR_TOKEN_ADDRESS: z.union([AddressSchema, z.literal('')]).optional(),
  POUR_ALPHA_VAULT_FACTORY_ADDRESS: z.union([AddressSchema, z.literal('')]).optional(),
  KEEPER_VAULT_HARVEST_MIN_KNTQ_WEI: z
    .string()
    .regex(/^\d+$/)
    .default(DEFAULT_VAULT_HARVEST_MIN_KNTQ_WEI.toString()),
  KEEPER_VAULT_SETTLE_MIN_PROFIT_KNTQ_WEI: z
    .string()
    .regex(/^\d+$/)
    .default(DEFAULT_VAULT_SETTLE_MIN_PROFIT_KNTQ_WEI.toString()),
  PREDICT_AUTO_CREATE_ENABLED: z.enum(['true', 'false']).default('false'),
  PREDICT_MILESTONE_TARGET_TICK_OFFSET: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(50_000)
    .default(DEFAULT_PREDICT_MILESTONE_TARGET_TICK_OFFSET),
  PREDICT_MILESTONE_BET_WINDOW_SEC: z.coerce
    .number()
    .int()
    .min(60)
    .max(86_400)
    .default(DEFAULT_PREDICT_MILESTONE_BET_WINDOW_SEC),
  PREDICT_MILESTONE_RACE_DURATION_SEC: z.coerce
    .number()
    .int()
    .min(300)
    .max(86_400)
    .default(DEFAULT_PREDICT_MILESTONE_RACE_DURATION_SEC),
  PREDICT_DEATHMATCH_BET_WINDOW_SEC: z.coerce
    .number()
    .int()
    .min(60)
    .max(86_400)
    .default(DEFAULT_PREDICT_DEATHMATCH_BET_WINDOW_SEC),
  PREDICT_DEATHMATCH_RACE_DURATION_SEC: z.coerce
    .number()
    .int()
    .min(PREDICT_START_GRACE_SEC + 1)
    .max(86_400)
    .default(DEFAULT_PREDICT_DEATHMATCH_RACE_DURATION_SEC),
  PREDICT_MAX_CONCURRENT_DEATHMATCHES: z.coerce
    .number()
    .int()
    .min(0)
    .max(20)
    .default(DEFAULT_PREDICT_MAX_CONCURRENT_DEATHMATCHES),
});

export interface KeeperContractAddresses {
  readonly launchHook: Address;
  readonly assetRegistry: Address;
  readonly dividendVault: Address;
  readonly hardAssetFiller: Address;
  readonly dailyArena: Address;
  readonly pourBuybackVault: Address;
  readonly zapRouter: Address;
  readonly pourPredict: Address | null;
  readonly pourToken: Address | null;
  readonly pourAlphaVaultFactory: Address | null;
}

export interface KeeperDeploymentConfig {
  readonly id: string;
  readonly startBlock: bigint;
  readonly isDefault: boolean;
  readonly supportsCto: boolean;
  readonly supportsMultiAssetArena: boolean;
  readonly supportsAutoPushTeamFees: boolean;
  readonly contracts: KeeperContractAddresses;
}

export interface KeeperConfig {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly chainId: 99901 | 99801;
  readonly rpcUrl: string;
  readonly databaseUrl: string | null;
  readonly privateKey: Hex | null;
  readonly keeperAddress: Address | null;
  readonly dryRun: boolean;
  readonly enableEmergencyFallback: boolean;
  readonly loopIntervalMs: number;
  readonly txDeadlineSeconds: number;
  readonly slippageBps: number;
  readonly minFlushWei: bigint;
  readonly minBurnHypeWei: bigint;
  readonly minPushHypeWei: bigint;
  readonly maxFeePerGasWei: bigint;
  readonly lowGasThresholdWei: bigint;
  readonly lowGasAlertCooldownMs: number;
  readonly fillerRateMaxAge: number;
  readonly fillerSpreadBps: number;
  readonly fillerRateMoveBps: number;
  readonly fillerLowStockDays: number;
  readonly predictAutoCreateEnabled: boolean;
  readonly predictMilestoneTargetTickOffset: number;
  readonly predictMilestoneBetWindowSec: number;
  readonly predictMilestoneRaceDurationSec: number;
  readonly predictDeathmatchBetWindowSec: number;
  readonly predictDeathmatchRaceDurationSec: number;
  readonly predictMaxConcurrentDeathmatches: number;
  readonly vaultHarvestMinKntqWei: bigint;
  readonly vaultSettleMinProfitKntqWei: bigint;
  readonly stallAlertSeconds: number;
  readonly arenaAssetStallAlertSeconds: number;
  readonly telegramBotToken: string | null;
  readonly telegramChatId: string | null;
  readonly contracts: KeeperContractAddresses;
  readonly deployments: readonly KeeperDeploymentConfig[];
}

/** Validates keeper configuration and enforces fail-closed production RPC, signer, and contract checks. */
export function loadKeeperConfig(env: NodeJS.ProcessEnv = process.env): KeeperConfig {
  const parsed = RawKeeperEnvSchema.parse(env);

  const fallbackRpc =
    parsed.CHAIN_ID === 99801
      ? (parsed.ELYSIUM_TESTNET_RPC_URL ?? parsed.ELYSIUM_RPC_URL ?? ELYSIUM_TESTNET.rpcUrls.default.http[0]!)
      : (parsed.ELYSIUM_RPC_URL ?? ELYSIUM_MAINNET.rpcUrls.default.http[0]!);
  const selectedRpc =
    parsed.RPC_URL ??
    (parsed.CHAIN_ID === 99801
      ? (parsed.ELYSIUM_TESTNET_RPC_URL ?? parsed.ELYSIUM_RPC_URL)
      : parsed.ELYSIUM_RPC_URL);

  if (parsed.NODE_ENV === 'production' && !selectedRpc) {
    throw new Error('RPC_URL (or ELYSIUM_RPC_URL) is required in NODE_ENV=production');
  }

  const rpcUrl = (selectedRpc ?? fallbackRpc).trim();
  const parsedRpcUrl = parseHttpUrl(rpcUrl, 'RPC_URL');
  const rpcHostname = parsedRpcUrl.hostname.toLowerCase();

  if (parsed.NODE_ENV === 'production') {
    const lowerRpc = rpcUrl.toLowerCase();
    if (PLACEHOLDER_RPC_MARKERS.some((marker) => lowerRpc.includes(marker))) {
      throw new Error('Production RPC URL must be a real keyed endpoint, not a placeholder URL');
    }
    if (PUBLIC_ELYSIUM_RPC_HOSTS.has(rpcHostname) && parsed.ALLOW_PUBLIC_RPC !== 'true') {
      throw new Error(
        `Refusing public Elysium RPC host (${rpcHostname}) in NODE_ENV=production; configure a keyed RPC or set ALLOW_PUBLIC_RPC=true`,
      );
    }
  }

  const dryRun = parsed.DRY_RUN ? parsed.DRY_RUN === 'true' : parsed.NODE_ENV !== 'production';
  const enableEmergencyFallback = parsed.ENABLE_EMERGENCY_FALLBACK
    ? parsed.ENABLE_EMERGENCY_FALLBACK === 'true'
    : parsed.NODE_ENV === 'production';
  const privateKey = parsePrivateKey(parsed.KEEPER_PRIVATE_KEY);
  const derivedAddress = privateKey ? privateKeyToAccount(privateKey).address : null;
  const keeperAddress = derivedAddress ?? (parsed.KEEPER_ADDRESS ? getAddress(parsed.KEEPER_ADDRESS) : null);

  if (!dryRun && !privateKey) {
    throw new Error('KEEPER_PRIVATE_KEY is required when DRY_RUN=false');
  }

  const rawDeploymentsJson = optionalNonEmpty(parsed.POUR_DEPLOYMENTS_JSON);
  let deployments: readonly KeeperDeploymentConfig[];

  const rawPourTokenFallback = optionalNonEmpty(parsed.POUR_TOKEN_ADDRESS);
  const fallbackPourToken =
    rawPourTokenFallback && getAddress(rawPourTokenFallback) !== zeroAddress
      ? getAddress(rawPourTokenFallback)
      : null;

  if (rawDeploymentsJson) {
    const parsedDeployments = parsePourDeploymentsJson(rawDeploymentsJson, 'POUR_DEPLOYMENTS_JSON');
    deployments = parsedDeployments.map((entry) => ({
      id: entry.id,
      startBlock: entry.startBlock,
      isDefault: entry.isDefault,
      supportsCto: entry.supportsCto,
      supportsMultiAssetArena: entry.supportsMultiAssetArena,
      supportsAutoPushTeamFees: entry.supportsAutoPushTeamFees,
      contracts: {
        launchHook: entry.contracts.launchHook,
        assetRegistry: entry.contracts.assetRegistry ?? zeroAddress,
        dividendVault: entry.contracts.dividendVault,
        hardAssetFiller: entry.contracts.hardAssetFiller ?? zeroAddress,
        dailyArena: entry.contracts.dailyArena,
        pourBuybackVault: entry.contracts.pourBuybackVault ?? zeroAddress,
        zapRouter: entry.contracts.zapRouter ?? zeroAddress,
        pourPredict: entry.contracts.pourPredict,
        pourToken: entry.contracts.pourToken ?? (entry.isDefault ? fallbackPourToken : null),
        pourAlphaVaultFactory: entry.contracts.pourAlphaVaultFactory ?? null,
      },
    }));
  } else {
    const rawPredict = optionalNonEmpty(parsed.POUR_PREDICT_ADDRESS);
    const normalizedPredict = rawPredict ? getAddress(rawPredict) : null;
    const rawPourToken = optionalNonEmpty(parsed.POUR_TOKEN_ADDRESS);
    const normalizedPourToken = rawPourToken ? getAddress(rawPourToken) : null;
    const rawAlphaVaultFactory = optionalNonEmpty(parsed.POUR_ALPHA_VAULT_FACTORY_ADDRESS);
    const normalizedAlphaVaultFactory = rawAlphaVaultFactory ? getAddress(rawAlphaVaultFactory) : null;
    const flatContracts: KeeperContractAddresses = {
      launchHook: getAddress(parsed.LAUNCH_HOOK_ADDRESS),
      assetRegistry: getAddress(parsed.ASSET_REGISTRY_ADDRESS),
      dividendVault: getAddress(
        parsed.HARD_ASSET_DIVIDEND_VAULT_ADDRESS ?? parsed.DIVIDEND_VAULT_ADDRESS ?? zeroAddress,
      ),
      hardAssetFiller: getAddress(parsed.HARD_ASSET_FILLER_ADDRESS),
      dailyArena: getAddress(parsed.DAILY_ARENA_ADDRESS),
      pourBuybackVault: getAddress(parsed.POUR_BUYBACK_VAULT_ADDRESS),
      zapRouter: getAddress(parsed.ZAP_ROUTER_ADDRESS),
      pourPredict: normalizedPredict && normalizedPredict !== zeroAddress ? normalizedPredict : null,
      pourToken: normalizedPourToken && normalizedPourToken !== zeroAddress ? normalizedPourToken : null,
      pourAlphaVaultFactory:
        normalizedAlphaVaultFactory && normalizedAlphaVaultFactory !== zeroAddress
          ? normalizedAlphaVaultFactory
          : null,
    };

    if (parsed.NODE_ENV === 'production') {
      const required: Array<[string, Address]> = [
        ['LAUNCH_HOOK_ADDRESS', flatContracts.launchHook],
        ['ASSET_REGISTRY_ADDRESS', flatContracts.assetRegistry],
        ['HARD_ASSET_DIVIDEND_VAULT_ADDRESS', flatContracts.dividendVault],
        ['DAILY_ARENA_ADDRESS', flatContracts.dailyArena],
        ['POUR_BUYBACK_VAULT_ADDRESS', flatContracts.pourBuybackVault],
      ];
      for (const [name, addr] of required) {
        if (addr === zeroAddress) {
          throw new Error(`${name} cannot be the zero address in production`);
        }
      }
    }

    deployments = [
      {
        id: DEFAULT_DEPLOYMENT_ID,
        startBlock: 0n,
        isDefault: true,
        supportsCto: true,
        supportsMultiAssetArena: true,
        supportsAutoPushTeamFees: true,
        contracts: flatContracts,
      },
    ];
  }

  const contracts = getDefaultDeployment(deployments).contracts;

  const maxFeePerGasWei = parseGwei(parsed.KEEPER_MAX_FEE_PER_GAS_GWEI);
  if (maxFeePerGasWei <= 0n) {
    throw new Error('KEEPER_MAX_FEE_PER_GAS_GWEI must be greater than 0');
  }

  const lowGasThresholdWei = parseEther(parsed.LOW_GAS_THRESHOLD_HYPE);
  if (lowGasThresholdWei <= 0n) {
    throw new Error('LOW_GAS_THRESHOLD_HYPE must be greater than 0');
  }

  const telegramBotToken =
    optionalNonEmpty(parsed.TELEGRAM_OPS_BOT_TOKEN) ??
    optionalNonEmpty(parsed.TELEGRAM_BOT_TOKEN) ??
    null;
  const telegramChatId =
    optionalNonEmpty(parsed.TELEGRAM_OPS_CHAT_ID) ??
    optionalNonEmpty(parsed.TELEGRAM_CHAT_ID) ??
    null;

  return {
    nodeEnv: parsed.NODE_ENV,
    chainId: parsed.CHAIN_ID,
    rpcUrl,
    databaseUrl: optionalNonEmpty(parsed.DATABASE_URL) ?? null,
    privateKey,
    keeperAddress,
    dryRun,
    enableEmergencyFallback,
    loopIntervalMs: parsed.KEEPER_LOOP_INTERVAL_MS,
    txDeadlineSeconds: parsed.KEEPER_TX_DEADLINE_SECONDS,
    slippageBps: parsed.KEEPER_SLIPPAGE_BPS,
    minFlushWei: BigInt(parsed.KEEPER_MIN_FLUSH_WEI),
    minBurnHypeWei: BigInt(parsed.KEEPER_MIN_BURN_HYPE_WEI),
    minPushHypeWei: BigInt(parsed.KEEPER_MIN_PUSH_HYPE_WEI),
    maxFeePerGasWei,
    lowGasThresholdWei,
    lowGasAlertCooldownMs: parsed.LOW_GAS_ALERT_COOLDOWN_MS,
    fillerRateMaxAge: parsed.FILLER_RATE_MAX_AGE,
    fillerSpreadBps: parsed.FILLER_SPREAD_BPS,
    fillerRateMoveBps: parsed.FILLER_RATE_MOVE_BPS,
    fillerLowStockDays: parsed.FILLER_LOW_STOCK_DAYS,
    predictAutoCreateEnabled: parsed.PREDICT_AUTO_CREATE_ENABLED === 'true',
    predictMilestoneTargetTickOffset: parsed.PREDICT_MILESTONE_TARGET_TICK_OFFSET,
    predictMilestoneBetWindowSec: parsed.PREDICT_MILESTONE_BET_WINDOW_SEC,
    predictMilestoneRaceDurationSec: parsed.PREDICT_MILESTONE_RACE_DURATION_SEC,
    predictDeathmatchBetWindowSec: parsed.PREDICT_DEATHMATCH_BET_WINDOW_SEC,
    predictDeathmatchRaceDurationSec: parsed.PREDICT_DEATHMATCH_RACE_DURATION_SEC,
    predictMaxConcurrentDeathmatches: parsed.PREDICT_MAX_CONCURRENT_DEATHMATCHES,
    vaultHarvestMinKntqWei: BigInt(parsed.KEEPER_VAULT_HARVEST_MIN_KNTQ_WEI),
    vaultSettleMinProfitKntqWei: BigInt(parsed.KEEPER_VAULT_SETTLE_MIN_PROFIT_KNTQ_WEI),
    stallAlertSeconds: parsed.KEEPER_STALL_ALERT_SECONDS,
    arenaAssetStallAlertSeconds: parsed.ARENA_ASSET_STALL_ALERT_SECONDS,
    telegramBotToken,
    telegramChatId,
    contracts,
    deployments,
  };
}
