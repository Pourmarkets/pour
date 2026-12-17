import { type Address, getAddress, zeroAddress } from 'viem';
import { z } from 'zod';
import {
  AddressSchema,
  DecimalStringSchema,
  ELYSIUM_INDEXER_DEFAULTS,
  ELYSIUM_ADDRESSES,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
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
  LAUNCH_FACTORY_ADDRESS: AddressSchema,
  LAUNCH_HOOK_ADDRESS: AddressSchema,
  HARD_ASSET_DIVIDEND_VAULT_ADDRESS: AddressSchema,
  SOCIAL_FEE_VAULT_ADDRESS: AddressSchema,
  REFERRAL_VAULT_ADDRESS: AddressSchema,
  DAILY_ARENA_ADDRESS: AddressSchema,
  POUR_BUYBACK_VAULT_ADDRESS: AddressSchema,
  POOL_MANAGER_ADDRESS: AddressSchema.default(ELYSIUM_ADDRESSES.PoolManager),
  ZAP_ROUTER_ADDRESS: AddressSchema.optional(),
  ASSET_REGISTRY_ADDRESS: AddressSchema.optional(),
  HARD_ASSET_FILLER_ADDRESS: AddressSchema.optional(),
  POUR_TOKEN_ADDRESS: AddressSchema.optional(),
});

export interface IndexerContractsConfig {
  readonly launchFactory: Address;
  readonly launchHook: Address;
  readonly dividendVault: Address;
  readonly socialFeeVault: Address;
  readonly referralVault: Address;
  readonly dailyArena: Address;
  readonly pourBuybackVault: Address;
  readonly poolManager: Address;
  readonly zapRouter: Address | null;
  readonly assetRegistry: Address | null;
  readonly hardAssetFiller: Address | null;
  readonly pourToken: Address | null;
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
    parsed.CHAIN_ID === 99801
      ? (parsed.ELYSIUM_TESTNET_RPC_URL ?? parsed.ELYSIUM_RPC_URL)
      : parsed.ELYSIUM_RPC_URL;

  if (!selectedRpc) {
    const keyName = parsed.CHAIN_ID === 99801 ? 'ELYSIUM_TESTNET_RPC_URL' : 'ELYSIUM_RPC_URL';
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

  const contracts: IndexerContractsConfig = {
    launchFactory: getAddress(parsed.LAUNCH_FACTORY_ADDRESS),
    launchHook: getAddress(parsed.LAUNCH_HOOK_ADDRESS),
    dividendVault: getAddress(parsed.HARD_ASSET_DIVIDEND_VAULT_ADDRESS),
    socialFeeVault: getAddress(parsed.SOCIAL_FEE_VAULT_ADDRESS),
    referralVault: getAddress(parsed.REFERRAL_VAULT_ADDRESS),
    dailyArena: getAddress(parsed.DAILY_ARENA_ADDRESS),
    pourBuybackVault: getAddress(parsed.POUR_BUYBACK_VAULT_ADDRESS),
    poolManager: getAddress(parsed.POOL_MANAGER_ADDRESS),
    zapRouter: parsed.ZAP_ROUTER_ADDRESS ? getAddress(parsed.ZAP_ROUTER_ADDRESS) : null,
    assetRegistry: parsed.ASSET_REGISTRY_ADDRESS ? getAddress(parsed.ASSET_REGISTRY_ADDRESS) : null,
    hardAssetFiller: parsed.HARD_ASSET_FILLER_ADDRESS ? getAddress(parsed.HARD_ASSET_FILLER_ADDRESS) : null,
    pourToken: parsed.POUR_TOKEN_ADDRESS ? getAddress(parsed.POUR_TOKEN_ADDRESS) : null,
  };

  if (parsed.NODE_ENV === 'production') {
    const requiredCore: Array<[string, Address]> = [
      ['LAUNCH_FACTORY_ADDRESS', contracts.launchFactory],
      ['LAUNCH_HOOK_ADDRESS', contracts.launchHook],
      ['HARD_ASSET_DIVIDEND_VAULT_ADDRESS', contracts.dividendVault],
      ['SOCIAL_FEE_VAULT_ADDRESS', contracts.socialFeeVault],
      ['REFERRAL_VAULT_ADDRESS', contracts.referralVault],
      ['DAILY_ARENA_ADDRESS', contracts.dailyArena],
      ['POUR_BUYBACK_VAULT_ADDRESS', contracts.pourBuybackVault],
      ['POOL_MANAGER_ADDRESS', contracts.poolManager],
    ];
    for (const [name, addr] of requiredCore) {
      if (addr === zeroAddress) {
        throw new Error(`${name} cannot be the zero address in production`);
      }
    }
  }

  return {
    nodeEnv: parsed.NODE_ENV,
    chainId: parsed.CHAIN_ID,
    rpcUrl: selectedRpc,
    databaseUrl: parsed.DATABASE_URL,
    startBlock: parsed.START_BLOCK,
    batchSize: parsed.INDEXER_BATCH_SIZE,
    pollIntervalMs: parsed.INDEXER_POLL_INTERVAL_MS,
    reorgDepth: parsed.INDEXER_REORG_DEPTH,
    confirmations: parsed.INDEXER_CONFIRMATIONS,
    freshness: ELYSIUM_INDEXER_DEFAULTS.freshness,
    hypeUsdPrice: parsed.NODE_ENV === 'test' ? (parsed.HYPE_USD_PRICE ?? null) : null,
    contracts,
  };
}
