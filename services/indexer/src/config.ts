import { type Address, getAddress, zeroAddress } from 'viem';
import { z } from 'zod';
import {
  AddressSchema,
  DEFAULT_DEPLOYMENT_ID,
  DecimalStringSchema,
  ELYSIUM_INDEXER_DEFAULTS,
  ELYSIUM_ADDRESSES,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  getDefaultDeployment,
  parsePourDeploymentsJson,
} from '@pour/shared';

export const PUBLIC_ELYSIUM_RPC_HOSTS: ReadonlySet<string> = new Set([
  'rpc.elysium.kinetiq.xyz',
  'testnet-rpc.elysium.kinetiq.xyz',
  new URL(ELYSIUM_MAINNET.rpcUrls.default.http[0]!).hostname.toLowerCase(),
  new URL(ELYSIUM_TESTNET.rpcUrls.default.http[0]!).hostname.toLowerCase(),
]);

const PLACEHOLDER_RPC_MARKERS = ['replace_with_', '.example/'];

const RawEnvSchema = z.object({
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
    }),
  START_BLOCK: z.coerce
    .bigint()
    .refine((v) => v >= 0n, 'START_BLOCK must be non-negative')
    .default(0n),
  INDEXER_BATCH_SIZE: z.coerce
    .bigint()
    .refine((v) => v >= 1n, 'INDEXER_BATCH_SIZE must be >= 1')
    .default(ELYSIUM_INDEXER_DEFAULTS.batchSize),
  INDEXER_POLL_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(ELYSIUM_INDEXER_DEFAULTS.pollIntervalMs),
  INDEXER_REORG_DEPTH: z.coerce
    .number()
    .int()
    .min(1)
    .default(ELYSIUM_INDEXER_DEFAULTS.reorgDepth),
  INDEXER_CONFIRMATIONS: z.coerce
    .number()
    .int()
    .min(0)
    .default(ELYSIUM_INDEXER_DEFAULTS.confirmations),
  // Test-only bootstrap override; ignored outside NODE_ENV=test so production always uses live on-chain pool prices.
  HYPE_USD_PRICE: DecimalStringSchema.optional(),
  POUR_DEPLOYMENTS_JSON: z.string().optional(),
  LAUNCH_FACTORY_ADDRESS: AddressSchema.optional(),
  LAUNCH_HOOK_ADDRESS: AddressSchema.optional(),
  HARD_ASSET_DIVIDEND_VAULT_ADDRESS: AddressSchema.optional(),
  SOCIAL_FEE_VAULT_ADDRESS: AddressSchema.optional(),
  REFERRAL_VAULT_ADDRESS: AddressSchema.optional(),
  DAILY_ARENA_ADDRESS: AddressSchema.optional(),
  POUR_BUYBACK_VAULT_ADDRESS: AddressSchema.optional(),
  POOL_MANAGER_ADDRESS: AddressSchema.default(ELYSIUM_ADDRESSES.PoolManager),
  ZAP_ROUTER_ADDRESS: AddressSchema.optional(),
  ASSET_REGISTRY_ADDRESS: AddressSchema.optional(),
  HARD_ASSET_FILLER_ADDRESS: AddressSchema.optional(),
  POUR_TOKEN_ADDRESS: AddressSchema.optional(),
  POUR_PREDICT_ADDRESS: AddressSchema.optional(),
  POUR_ALPHA_VAULT_FACTORY_ADDRESS: AddressSchema.optional(),
});

export interface IndexerContractsConfig {
  readonly launchFactory: Address;
  readonly launchHook: Address;
  readonly dividendVault: Address;
  readonly socialFeeVault: Address;
  readonly referralVault: Address;
  readonly dailyArena: Address;
  readonly pourBuybackVault: Address | null;
  readonly poolManager: Address;
  readonly zapRouter: Address | null;
  readonly assetRegistry: Address | null;
  readonly hardAssetFiller: Address | null;
  readonly pourToken: Address | null;
  readonly pourPredict: Address | null;
  readonly pourAlphaVaultFactory: Address | null;
}

export interface IndexerDeploymentConfig {
  readonly id: string;
  readonly startBlock: bigint;
  readonly isDefault: boolean;
  readonly supportsCto: boolean;
  readonly supportsMultiAssetArena: boolean;
  readonly contracts: IndexerContractsConfig;
}

export interface IndexerConfig {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly chainId: 99901 | 99801;
  readonly rpcUrl: string;
  readonly databaseUrl: string;
  readonly startBlock: bigint;
  readonly batchSize: bigint;
  readonly pollIntervalMs: number;
  readonly reorgDepth: number;
  readonly confirmations: number;
  readonly freshness: typeof ELYSIUM_INDEXER_DEFAULTS.freshness;
  /** Test-only bootstrap price (always `null` outside `NODE_ENV=test`). */
  readonly hypeUsdPrice: string | null;
  readonly contracts: IndexerContractsConfig;
  readonly deployments: readonly IndexerDeploymentConfig[];
}

function parseHttpRpcUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`RPC URL must use http:// or https:// protocol, got "${parsed.protocol}"`);
  }
  return parsed;
}

/** Validates indexer environment configuration and enforces production keyed-RPC safety. */
export function loadIndexerConfig(env: NodeJS.ProcessEnv = process.env): IndexerConfig {
  const parsed = RawEnvSchema.parse(env);

  const selectedRpc =
    parsed.RPC_URL ??
    (parsed.CHAIN_ID === 99801
      ? (parsed.ELYSIUM_TESTNET_RPC_URL ?? parsed.ELYSIUM_RPC_URL)
      : parsed.ELYSIUM_RPC_URL);

  if (!selectedRpc) {
    const keyName = parsed.CHAIN_ID === 99801 ? 'RPC_URL / ELYSIUM_TESTNET_RPC_URL' : 'RPC_URL / ELYSIUM_RPC_URL';
    throw new Error(`Missing required RPC URL (${keyName}) for chainId ${parsed.CHAIN_ID}`);
  }

  const parsedRpcUrl = parseHttpRpcUrl(selectedRpc);
  const normalizedRpc = selectedRpc.trim().toLowerCase();
  const rpcHostname = parsedRpcUrl.hostname.toLowerCase();

  if (parsed.NODE_ENV === 'production') {
    if (PLACEHOLDER_RPC_MARKERS.some((marker) => normalizedRpc.includes(marker))) {
      throw new Error('Production RPC URL must be a real keyed endpoint, not a placeholder URL');
    }
    if (PUBLIC_ELYSIUM_RPC_HOSTS.has(rpcHostname) && parsed.ALLOW_PUBLIC_RPC !== 'true') {
      throw new Error(
        `Refusing public Elysium RPC host (${rpcHostname}) in NODE_ENV=production; configure a keyed RPC or set ALLOW_PUBLIC_RPC=true`,
      );
    }
  }

  const rawDeploymentsJson = parsed.POUR_DEPLOYMENTS_JSON?.trim();
  let deployments: readonly IndexerDeploymentConfig[];

  if (rawDeploymentsJson && rawDeploymentsJson.length > 0) {
    const parsedDeployments = parsePourDeploymentsJson(rawDeploymentsJson, 'POUR_DEPLOYMENTS_JSON');
    const fallbackPoolManager = getAddress(parsed.POOL_MANAGER_ADDRESS);
    const fallbackPourToken =
      parsed.POUR_TOKEN_ADDRESS && getAddress(parsed.POUR_TOKEN_ADDRESS) !== zeroAddress
        ? getAddress(parsed.POUR_TOKEN_ADDRESS)
        : null;
    deployments = parsedDeployments.map((entry) => ({
      id: entry.id,
      startBlock: entry.startBlock,
      isDefault: entry.isDefault,
      supportsCto: entry.supportsCto,
      supportsMultiAssetArena: entry.supportsMultiAssetArena,
      contracts: {
        launchFactory: entry.contracts.launchFactory,
        launchHook: entry.contracts.launchHook,
        dividendVault: entry.contracts.dividendVault,
        socialFeeVault: entry.contracts.socialFeeVault,
        referralVault: entry.contracts.referralVault,
        dailyArena: entry.contracts.dailyArena,
        pourBuybackVault: entry.contracts.pourBuybackVault,
        poolManager: entry.contracts.poolManager ?? fallbackPoolManager,
        zapRouter: entry.contracts.zapRouter,
        assetRegistry: entry.contracts.assetRegistry,
        hardAssetFiller: entry.contracts.hardAssetFiller,
        pourToken: entry.contracts.pourToken ?? (entry.isDefault ? fallbackPourToken : null),
        pourPredict: entry.contracts.pourPredict,
        pourAlphaVaultFactory: entry.contracts.pourAlphaVaultFactory ?? null,
      },
    }));

    if (parsed.NODE_ENV === 'production') {
      for (const dep of deployments) {
        if (dep.contracts.poolManager === zeroAddress) {
          throw new Error(`Deployment "${dep.id}" poolManager cannot be the zero address in production`);
        }
      }
    }
  } else {
    const requireFlatAddress = (name: string, value: string | undefined): Address => {
      if (!value) {
        throw new Error(`Missing required environment variable ${name} (or configure POUR_DEPLOYMENTS_JSON)`);
      }
      return getAddress(value);
    };

    const flatContracts: IndexerContractsConfig = {
      launchFactory: requireFlatAddress('LAUNCH_FACTORY_ADDRESS', parsed.LAUNCH_FACTORY_ADDRESS),
      launchHook: requireFlatAddress('LAUNCH_HOOK_ADDRESS', parsed.LAUNCH_HOOK_ADDRESS),
      dividendVault: requireFlatAddress('HARD_ASSET_DIVIDEND_VAULT_ADDRESS', parsed.HARD_ASSET_DIVIDEND_VAULT_ADDRESS),
      socialFeeVault: requireFlatAddress('SOCIAL_FEE_VAULT_ADDRESS', parsed.SOCIAL_FEE_VAULT_ADDRESS),
      referralVault: requireFlatAddress('REFERRAL_VAULT_ADDRESS', parsed.REFERRAL_VAULT_ADDRESS),
      dailyArena: requireFlatAddress('DAILY_ARENA_ADDRESS', parsed.DAILY_ARENA_ADDRESS),
      pourBuybackVault: requireFlatAddress('POUR_BUYBACK_VAULT_ADDRESS', parsed.POUR_BUYBACK_VAULT_ADDRESS),
      poolManager: getAddress(parsed.POOL_MANAGER_ADDRESS),
      zapRouter: parsed.ZAP_ROUTER_ADDRESS ? getAddress(parsed.ZAP_ROUTER_ADDRESS) : null,
      assetRegistry: parsed.ASSET_REGISTRY_ADDRESS ? getAddress(parsed.ASSET_REGISTRY_ADDRESS) : null,
      hardAssetFiller: parsed.HARD_ASSET_FILLER_ADDRESS ? getAddress(parsed.HARD_ASSET_FILLER_ADDRESS) : null,
      pourToken: parsed.POUR_TOKEN_ADDRESS ? getAddress(parsed.POUR_TOKEN_ADDRESS) : null,
      pourPredict:
        parsed.POUR_PREDICT_ADDRESS && getAddress(parsed.POUR_PREDICT_ADDRESS) !== zeroAddress
          ? getAddress(parsed.POUR_PREDICT_ADDRESS)
          : null,
      pourAlphaVaultFactory:
        parsed.POUR_ALPHA_VAULT_FACTORY_ADDRESS &&
        getAddress(parsed.POUR_ALPHA_VAULT_FACTORY_ADDRESS) !== zeroAddress
          ? getAddress(parsed.POUR_ALPHA_VAULT_FACTORY_ADDRESS)
          : null,
    };

    if (parsed.NODE_ENV === 'production') {
      const requiredCore: Array<[string, Address | null]> = [
        ['LAUNCH_FACTORY_ADDRESS', flatContracts.launchFactory],
        ['LAUNCH_HOOK_ADDRESS', flatContracts.launchHook],
        ['HARD_ASSET_DIVIDEND_VAULT_ADDRESS', flatContracts.dividendVault],
        ['SOCIAL_FEE_VAULT_ADDRESS', flatContracts.socialFeeVault],
        ['REFERRAL_VAULT_ADDRESS', flatContracts.referralVault],
        ['DAILY_ARENA_ADDRESS', flatContracts.dailyArena],
        ['POUR_BUYBACK_VAULT_ADDRESS', flatContracts.pourBuybackVault],
        ['POOL_MANAGER_ADDRESS', flatContracts.poolManager],
      ];
      for (const [name, addr] of requiredCore) {
        if (!addr || addr === zeroAddress) {
          throw new Error(`${name} cannot be the zero address in production`);
        }
      }
    }

    deployments = [
      {
        id: DEFAULT_DEPLOYMENT_ID,
        startBlock: parsed.START_BLOCK,
        isDefault: true,
        supportsCto: true,
        supportsMultiAssetArena: true,
        contracts: flatContracts,
      },
    ];
  }

  const defaultDeployment = getDefaultDeployment(deployments);

  return {
    nodeEnv: parsed.NODE_ENV,
    chainId: parsed.CHAIN_ID,
    rpcUrl: selectedRpc,
    databaseUrl: parsed.DATABASE_URL,
    startBlock: defaultDeployment.startBlock,
    batchSize: parsed.INDEXER_BATCH_SIZE,
    pollIntervalMs: parsed.INDEXER_POLL_INTERVAL_MS,
    reorgDepth: parsed.INDEXER_REORG_DEPTH,
    confirmations: parsed.INDEXER_CONFIRMATIONS,
    freshness: ELYSIUM_INDEXER_DEFAULTS.freshness,
    hypeUsdPrice: parsed.NODE_ENV === 'test' ? (parsed.HYPE_USD_PRICE ?? null) : null,
    contracts: defaultDeployment.contracts,
    deployments,
  };
}
