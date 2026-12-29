import { isIP } from 'node:net';
import { normalizeDecimalString } from '@pour/indexer/candles';
import {
  AddressSchema,
  DEFAULT_DEPLOYMENT_ID,
  DEFAULT_FILLER_LOW_STOCK_DAYS,
  DecimalStringSchema,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  HARD_ASSET_CATALOG,
  type PourDeploymentConfig,
  getDefaultDeployment,
  parsePourDeploymentsJson,
} from '@pour/shared';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';

const PUBLIC_ELYSIUM_RPC_HOSTS: ReadonlySet<string> = new Set([
  'rpc.elysium.kinetiq.xyz',
  'testnet-rpc.elysium.kinetiq.xyz',
  new URL(ELYSIUM_MAINNET.rpcUrls.default.http[0]!).hostname.toLowerCase(),
  new URL(ELYSIUM_TESTNET.rpcUrls.default.http[0]!).hostname.toLowerCase(),
]);

const PLACEHOLDER_RPC_MARKERS = ['replace_with_', '.example/'];
const PRIVATE_KEY_PATTERN = /^0x[0-9a-fA-F]{64}$/;

function optionalNonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parsePrivateKey(raw: string | undefined, name: string): Hex | null {
  const trimmed = optionalNonEmpty(raw);
  if (!trimmed) return null;
  if (!PRIVATE_KEY_PATTERN.test(trimmed)) {
    throw new Error(`${name} must be a 32-byte 0x-prefixed hex private key`);
  }
  const key = trimmed.toLowerCase() as Hex;
  // Validates scalar is strictly within [1, secp256k1.n - 1]
  privateKeyToAccount(key);
  return key;
}

function parseHttpUrl(raw: string, label: string): URL {
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} must use http:// or https:// protocol, got "${parsed.protocol}"`);
  }
  return parsed;
}

function parseCorsOrigins(raw: string | undefined, nodeEnv: 'development' | 'test' | 'production'): readonly string[] {
  const trimmed = optionalNonEmpty(raw);
  if (!trimmed) {
    if (nodeEnv === 'production') {
      throw new Error('CORS_ORIGINS must be explicitly configured as a non-empty allowlist in production');
    }
    return ['http://localhost:3000'];
  }

  const parts = trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  if (parts.length === 0) {
    throw new Error('CORS_ORIGINS cannot be empty');
  }

  const origins: string[] = [];
  for (const part of parts) {
    if (part.includes('*')) {
      if (nodeEnv === 'production') {
        throw new Error('CORS_ORIGINS must not contain wildcard "*" in production');
      }
      if (part !== '*') {
        throw new Error(`Invalid wildcard CORS origin pattern: "${part}"`);
      }
      origins.push('*');
      continue;
    }

    const parsed = parseHttpUrl(part, 'CORS origin');
    origins.push(parsed.origin);
  }

  return origins;
}

const TRUST_PROXY_KEYWORDS = new Set(['loopback', 'linklocal', 'uniquelocal']);

export type TrustProxyConfig = boolean | number | string | readonly string[];

function isValidIpOrCidr(entry: string): boolean {
  if (TRUST_PROXY_KEYWORDS.has(entry.toLowerCase())) {
    return true;
  }
  const slashIdx = entry.indexOf('/');
  if (slashIdx === -1) {
    return isIP(entry) !== 0;
  }
  const ip = entry.slice(0, slashIdx);
  const prefixRaw = entry.slice(slashIdx + 1);
  if (!/^\d+$/.test(prefixRaw)) return false;
  const ipVersion = isIP(ip);
  const prefix = Number(prefixRaw);
  if (ipVersion === 4) return prefix >= 0 && prefix <= 32;
  if (ipVersion === 6) return prefix >= 0 && prefix <= 128;
  return false;
}

function parseTrustProxy(
  raw: string | undefined,
  nodeEnv: 'development' | 'test' | 'production',
): TrustProxyConfig {
  const trimmed = optionalNonEmpty(raw);
  if (!trimmed) return nodeEnv === 'production' ? 1 : false;

  const lower = trimmed.toLowerCase();
  if (lower === 'false') return false;
  if (lower === 'true') return true;
  if (TRUST_PROXY_KEYWORDS.has(lower)) return lower;

  if (/^\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    if (!Number.isSafeInteger(hops) || hops < 1 || hops > 32) {
      throw new Error('TRUST_PROXY hop count must be an integer between 1 and 32');
    }
    return hops;
  }

  const entries = trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) {
    throw new Error('TRUST_PROXY cannot be empty');
  }

  for (const entry of entries) {
    if (!isValidIpOrCidr(entry)) {
      throw new Error(`Invalid TRUST_PROXY entry: "${entry}"`);
    }
  }

  return entries.length === 1 ? entries[0]! : entries;
}

function parseOptionalAddressList(raw: string | undefined): readonly Address[] {
  const trimmed = optionalNonEmpty(raw);
  if (!trimmed) return [];
  return trimmed
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => getAddress(AddressSchema.parse(part)));
}

const DEFAULT_GOLD_ASSET_ADDRESSES: readonly Address[] = HARD_ASSET_CATALOG.filter(
  (asset) => asset.category === 'metal',
).map((asset) => getAddress(asset.address));

const OptionalAddressEnvSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  AddressSchema.default(zeroAddress),
);

const OptionalAddressOrUndefinedEnvSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  AddressSchema.optional(),
);

const RawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).optional(),
  API_HOST: z.string().min(1).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).optional(),
  API_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  APP_VERSION: z.string().min(1).default('0.1.0'),
  GIT_SHA: z.string().min(1).default('dev'),
  DATABASE_URL: z
    .string()
    .url()
    .refine((url) => url.startsWith('postgres://') || url.startsWith('postgresql://'), {
      message: 'DATABASE_URL must use postgres:// or postgresql://',
    }),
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
  ALLOW_UNCONFIGURED_CONTRACTS: z.enum(['true', 'false']).optional(),
  CORS_ORIGINS: z.string().optional(),
  CORS_ORIGIN: z.string().optional(),
  POUR_DEPLOYMENTS_JSON: z.string().optional(),
  LAUNCH_FACTORY_ADDRESS: OptionalAddressEnvSchema,
  LAUNCH_HOOK_ADDRESS: OptionalAddressEnvSchema,
  SOCIAL_FEE_VAULT_ADDRESS: OptionalAddressEnvSchema,
  HARD_ASSET_FILLER_ADDRESS: OptionalAddressEnvSchema,
  POUR_PREDICT_ADDRESS: OptionalAddressOrUndefinedEnvSchema,
  POUR_ALPHA_VAULT_FACTORY_ADDRESS: OptionalAddressOrUndefinedEnvSchema,
  MEME_TOKEN_IMPLEMENTATION_ADDRESS: OptionalAddressOrUndefinedEnvSchema,
  MEME_TOKEN_IMPL_ADDRESS: OptionalAddressOrUndefinedEnvSchema,
  FILLER_LOW_STOCK_DAYS: z.coerce.number().int().min(1).max(365).default(DEFAULT_FILLER_LOW_STOCK_DAYS),
  GOLD_ASSET_ADDRESSES: z.string().optional(),
  GOLD_ASSET_ADDRESS: z.string().optional(),
  SILVER_ASSET_ADDRESSES: z.string().optional(),
  SILVER_ASSET_ADDRESS: z.string().optional(),
  ATTESTOR_PRIVATE_KEY: z.string().optional(),
  OAUTH_ATTESTOR_PRIVATE_KEY: z.string().optional(),
  SALT_SIGNER_PRIVATE_KEY: z.string().optional(),
  DISABLE_ONDEMAND_SALT_MINING: z.enum(['true', 'false']).optional(),
  X_CLIENT_ID: z.string().optional(),
  X_CLIENT_SECRET: z.string().optional(),
  X_REDIRECT_URI: z.string().optional(),
  RELAY_API_KEY: z.string().optional(),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(100_000).default(120),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(60_000),
  TRUST_PROXY: z.string().optional(),
  // Test-only bootstrap override; ignored outside NODE_ENV=test so production uses live on-chain prices from indexer_state.
  HYPE_USD_PRICE: DecimalStringSchema.optional(),
});

export interface ApiContractAddresses {
  readonly launchFactory: Address;
  readonly launchHook: Address;
  readonly socialFeeVault: Address;
  readonly memeTokenImplementation: Address;
  readonly hardAssetFiller: Address;
  readonly pourPredict: Address | null;
  readonly pourAlphaVaultFactory: Address | null;
}

export interface ApiAssetFilterConfig {
  readonly gold: readonly Address[];
  readonly silver: readonly Address[];
}

export interface ApiConfig {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly host: string;
  readonly port: number;
  readonly appVersion: string;
  readonly gitSha: string;
  readonly databaseUrl: string;
  readonly chainId: 99901 | 99801;
  readonly rpcUrl: string;
  readonly corsOrigins: readonly string[];
  readonly contracts: ApiContractAddresses;
  readonly deployments: readonly PourDeploymentConfig[];
  readonly assetFilters: ApiAssetFilterConfig;
  readonly attestorPrivateKey: Hex | null;
  readonly saltSignerPrivateKey: Hex | null;
  readonly disableOndemandSaltMining: boolean;
  readonly xClientId: string | null;
  readonly xClientSecret: string | null;
  readonly xRedirectUri: string | null;
  readonly relayApiKey?: string | null;
  readonly rateLimitMax: number;
  readonly rateLimitWindowMs: number;
  readonly trustProxy: TrustProxyConfig;
  /** Test-only bootstrap HYPE/USD override (always `null` outside `NODE_ENV=test`). */
  readonly hypeUsdPrice: string | null;
  readonly fillerLowStockDays: number;
}

/** Validates API environment configuration and enforces fail-closed production CORS, RPC, and signer checks. */
export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = RawEnvSchema.parse(env);

  const host = optionalNonEmpty(parsed.HOST) ?? optionalNonEmpty(parsed.API_HOST) ?? '0.0.0.0';
  const port = parsed.PORT ?? parsed.API_PORT ?? 4000;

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

  const corsRaw = parsed.CORS_ORIGINS ?? parsed.CORS_ORIGIN;
  const corsOrigins = parseCorsOrigins(corsRaw, parsed.NODE_ENV);

  const rawDeploymentsJson = optionalNonEmpty(parsed.POUR_DEPLOYMENTS_JSON);
  let deployments: readonly PourDeploymentConfig[];
  let launchFactory: Address;
  let launchHook: Address;
  let socialFeeVault: Address;
  let hardAssetFiller: Address;
  let memeTokenImplementation: Address;
  let pourPredict: Address | null;
  let pourAlphaVaultFactory: Address | null;

  const fallbackPourPredict =
    parsed.POUR_PREDICT_ADDRESS && getAddress(parsed.POUR_PREDICT_ADDRESS) !== zeroAddress
      ? getAddress(parsed.POUR_PREDICT_ADDRESS)
      : null;

  const fallbackPourAlphaVaultFactory =
    parsed.POUR_ALPHA_VAULT_FACTORY_ADDRESS &&
    getAddress(parsed.POUR_ALPHA_VAULT_FACTORY_ADDRESS) !== zeroAddress
      ? getAddress(parsed.POUR_ALPHA_VAULT_FACTORY_ADDRESS)
      : null;

  if (rawDeploymentsJson) {
    deployments = parsePourDeploymentsJson(rawDeploymentsJson, 'POUR_DEPLOYMENTS_JSON');
    const defaultDeployment = getDefaultDeployment(deployments);
    launchFactory = defaultDeployment.contracts.launchFactory;
    launchHook = defaultDeployment.contracts.launchHook;
    socialFeeVault = defaultDeployment.contracts.socialFeeVault;
    hardAssetFiller = defaultDeployment.contracts.hardAssetFiller ?? getAddress(parsed.HARD_ASSET_FILLER_ADDRESS);
    memeTokenImplementation =
      defaultDeployment.contracts.memeTokenImpl ??
      getAddress(parsed.MEME_TOKEN_IMPLEMENTATION_ADDRESS ?? parsed.MEME_TOKEN_IMPL_ADDRESS ?? zeroAddress);
    pourPredict = defaultDeployment.contracts.pourPredict ?? fallbackPourPredict;
    pourAlphaVaultFactory =
      defaultDeployment.contracts.pourAlphaVaultFactory ?? fallbackPourAlphaVaultFactory;
  } else {
    launchFactory = getAddress(parsed.LAUNCH_FACTORY_ADDRESS);
    launchHook = getAddress(parsed.LAUNCH_HOOK_ADDRESS);
    socialFeeVault = getAddress(parsed.SOCIAL_FEE_VAULT_ADDRESS);
    hardAssetFiller = getAddress(parsed.HARD_ASSET_FILLER_ADDRESS);
    memeTokenImplementation = getAddress(
      parsed.MEME_TOKEN_IMPLEMENTATION_ADDRESS ?? parsed.MEME_TOKEN_IMPL_ADDRESS ?? zeroAddress,
    );
    pourPredict = fallbackPourPredict;
    pourAlphaVaultFactory = fallbackPourAlphaVaultFactory;
    deployments = [
      {
        id: DEFAULT_DEPLOYMENT_ID,
        startBlock: 0n,
        isDefault: true,
        supportsCto: true,
        supportsMultiAssetArena: true,
        supportsAutoPushTeamFees: true,
        contracts: {
          launchFactory,
          launchHook,
          zapRouter: zeroAddress,
          dividendVault: zeroAddress,
          socialFeeVault,
          referralVault: zeroAddress,
          dailyArena: zeroAddress,
          pourBuybackVault: null,
          assetRegistry: null,
          hardAssetFiller: hardAssetFiller === zeroAddress ? null : hardAssetFiller,
          memeTokenImpl: memeTokenImplementation === zeroAddress ? null : memeTokenImplementation,
          montraRegistry: null,
          pourLens: null,
          poolManager: null,
          pourToken: null,
          pourPredict,
          pourAlphaVaultFactory,
        },
      },
    ];
  }

  if (parsed.NODE_ENV === 'production' && parsed.ALLOW_UNCONFIGURED_CONTRACTS !== 'true') {
    const requiredContracts: Array<[string, Address]> = [
      ['LAUNCH_FACTORY_ADDRESS', launchFactory],
      ['LAUNCH_HOOK_ADDRESS', launchHook],
      ['SOCIAL_FEE_VAULT_ADDRESS', socialFeeVault],
      ['MEME_TOKEN_IMPLEMENTATION_ADDRESS', memeTokenImplementation],
    ];
    for (const [name, addr] of requiredContracts) {
      if (addr === zeroAddress) {
        throw new Error(`${name} cannot be the zero address in production`);
      }
    }
  }

  const attestorPrivateKey = parsePrivateKey(
    parsed.ATTESTOR_PRIVATE_KEY ?? parsed.OAUTH_ATTESTOR_PRIVATE_KEY,
    'ATTESTOR_PRIVATE_KEY',
  );
  const saltSignerPrivateKey = parsePrivateKey(parsed.SALT_SIGNER_PRIVATE_KEY, 'SALT_SIGNER_PRIVATE_KEY');

  const xClientId = optionalNonEmpty(parsed.X_CLIENT_ID) ?? null;
  const xClientSecret = optionalNonEmpty(parsed.X_CLIENT_SECRET) ?? null;
  const rawRedirect = optionalNonEmpty(parsed.X_REDIRECT_URI);
  const xRedirectUri = rawRedirect ? parseHttpUrl(rawRedirect, 'X_REDIRECT_URI').toString() : null;

  const trustProxy = parseTrustProxy(parsed.TRUST_PROXY, parsed.NODE_ENV);
  const hypeUsdPrice =
    parsed.NODE_ENV === 'test' && parsed.HYPE_USD_PRICE
      ? normalizeDecimalString(parsed.HYPE_USD_PRICE)
      : null;

  const parsedGold = parseOptionalAddressList(parsed.GOLD_ASSET_ADDRESSES ?? parsed.GOLD_ASSET_ADDRESS);
  const parsedSilver = parseOptionalAddressList(parsed.SILVER_ASSET_ADDRESSES ?? parsed.SILVER_ASSET_ADDRESS);

  return {
    nodeEnv: parsed.NODE_ENV,
    host,
    port,
    appVersion: parsed.APP_VERSION,
    gitSha: parsed.GIT_SHA,
    databaseUrl: parsed.DATABASE_URL,
    chainId: parsed.CHAIN_ID,
    rpcUrl,
    corsOrigins,
    contracts: {
      launchFactory,
      launchHook,
      socialFeeVault,
      memeTokenImplementation,
      hardAssetFiller,
      pourPredict,
      pourAlphaVaultFactory,
    },
    deployments,
    assetFilters: {
      gold: parsedGold.length > 0 ? parsedGold : DEFAULT_GOLD_ASSET_ADDRESSES,
      silver: parsedSilver,
    },
    attestorPrivateKey,
    saltSignerPrivateKey,
    disableOndemandSaltMining: parsed.DISABLE_ONDEMAND_SALT_MINING === 'true',
    xClientId,
    xClientSecret,
    xRedirectUri,
    relayApiKey: optionalNonEmpty(parsed.RELAY_API_KEY) ?? null,
    rateLimitMax: parsed.RATE_LIMIT_MAX,
    rateLimitWindowMs: parsed.RATE_LIMIT_WINDOW_MS,
    trustProxy,
    hypeUsdPrice,
    fillerLowStockDays: parsed.FILLER_LOW_STOCK_DAYS,
  };
}
