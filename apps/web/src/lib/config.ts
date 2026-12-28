import {
  DEFAULT_DEPLOYMENT_ID,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  getDefaultDeployment,
  parsePourDeploymentsJson,
  resolveDeployment,
} from '@pour/shared';
import { type Address, type Chain, getAddress, isAddress, zeroAddress } from 'viem';

export type SupportedChainId = 99901 | 99801;

export interface WebContractAddresses {
  readonly launchFactory: Address;
  readonly launchHook: Address;
  readonly zapRouter: Address;
  readonly dividendVault: Address;
  readonly socialFeeVault: Address;
  readonly referralVault: Address;
  readonly dailyArena: Address;
  readonly montraRegistry: Address;
  readonly pourLens: Address;
  readonly pourPredict: Address;
  readonly pourAlphaVaultFactory: Address;
}

export interface WebDeploymentConfig {
  readonly id: string;
  readonly isDefault: boolean;
  readonly supportsCto: boolean;
  readonly supportsMultiAssetArena: boolean;
  readonly contracts: WebContractAddresses;
}

export interface WebConfig {
  readonly appLive: boolean;
  readonly apiUrl: string | null;
  readonly wsUrl: string | null;
  readonly chainId: SupportedChainId;
  readonly chain: Chain;
  readonly rpcUrl: string;
  readonly siteUrl: string;
  readonly contracts: WebContractAddresses;
  readonly contractsConfigured: boolean;
  readonly deployments: readonly WebDeploymentConfig[];
}

export interface WebEnvInput {
  readonly NEXT_PUBLIC_APP_LIVE?: string;
  readonly NEXT_PUBLIC_API_URL?: string;
  readonly NEXT_PUBLIC_WS_URL?: string;
  readonly NEXT_PUBLIC_CHAIN_ID?: string;
  readonly NEXT_PUBLIC_RPC_URL?: string;
  readonly NEXT_PUBLIC_SITE_URL?: string;
  readonly NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON?: string;
  readonly NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS?: string;
  readonly NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS?: string;
  readonly NEXT_PUBLIC_ZAP_ROUTER_ADDRESS?: string;
  readonly NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS?: string;
  readonly NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS?: string;
  readonly NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS?: string;
  readonly NEXT_PUBLIC_DAILY_ARENA_ADDRESS?: string;
  readonly NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS?: string;
  readonly NEXT_PUBLIC_POUR_LENS_ADDRESS?: string;
  readonly NEXT_PUBLIC_POUR_PREDICT_ADDRESS?: string;
  readonly NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS?: string;
}

const DEFAULT_SITE_URL = 'https://pourmarkets.xyz';

function readProcessWebEnv(): WebEnvInput {
  // Literal member accesses allow Next.js to inline NEXT_PUBLIC_* variables into client bundles.
  return {
    NEXT_PUBLIC_APP_LIVE: process.env.NEXT_PUBLIC_APP_LIVE,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_WS_URL: process.env.NEXT_PUBLIC_WS_URL,
    NEXT_PUBLIC_CHAIN_ID: process.env.NEXT_PUBLIC_CHAIN_ID,
    NEXT_PUBLIC_RPC_URL: process.env.NEXT_PUBLIC_RPC_URL,
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON: process.env.NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON,
    NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS: process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS,
    NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS: process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS,
    NEXT_PUBLIC_ZAP_ROUTER_ADDRESS: process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS,
    NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS: process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS,
    NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS: process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS,
    NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS: process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS,
    NEXT_PUBLIC_DAILY_ARENA_ADDRESS: process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS,
    NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS: process.env.NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS,
    NEXT_PUBLIC_POUR_LENS_ADDRESS: process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS,
    NEXT_PUBLIC_POUR_PREDICT_ADDRESS: process.env.NEXT_PUBLIC_POUR_PREDICT_ADDRESS,
    NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS:
      process.env.NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS,
  };
}

function parseOptionalUrl(raw: string | undefined, protocols: readonly string[]): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (!protocols.includes(parsed.protocol)) {
      return null;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function parseOptionalAddress(raw: string | undefined): Address {
  if (!raw) return zeroAddress;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !isAddress(trimmed)) {
    return zeroAddress;
  }
  return getAddress(trimmed);
}

/** Normalizes an explicit WebSocket URL (`ws:` / `wss:`) and ensures the `/ws` endpoint path. */
export function normalizeWsUrl(rawWsUrl: string): string {
  const parsed = new URL(rawWsUrl.trim());
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new RangeError('wsUrl must use ws: or wss:');
  }
  const basePath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = basePath.endsWith('/ws') ? basePath : `${basePath}/ws`;
  parsed.hash = '';
  return parsed.toString();
}

/** Derives a WebSocket endpoint URL (`ws:` / `wss:` + `/ws`) from an HTTP(S) API URL. */
export function deriveWsUrl(apiUrl: string): string {
  const parsed = new URL(apiUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RangeError('apiUrl must use http: or https:');
  }
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const basePath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = basePath.endsWith('/ws') ? basePath : `${basePath}/ws`;
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

/** Returns true when all core protocol execution contracts (excluding optional PourLens) are non-zero. */
export function hasCoreContracts(contracts: WebContractAddresses): boolean {
  return (
    contracts.launchFactory !== zeroAddress &&
    contracts.launchHook !== zeroAddress &&
    contracts.zapRouter !== zeroAddress &&
    contracts.dividendVault !== zeroAddress &&
    contracts.socialFeeVault !== zeroAddress &&
    contracts.referralVault !== zeroAddress &&
    contracts.dailyArena !== zeroAddress
  );
}

/** Returns true when all core POUR on-chain protocol contracts are configured to non-zero addresses. */
export function isContractsConfigured(contracts: WebContractAddresses): boolean {
  return hasCoreContracts(contracts) && contracts.pourLens !== zeroAddress;
}

/**
 * Resolves the Alpha Vault factory address for a deployment, falling back to the default
 * deployment's factory and then the first deployment with a non-zero factory when omitted.
 */
export function getAlphaVaultsFactoryAddress(
  config: WebConfig = getWebConfig(),
  deploymentId?: string | null,
): Address {
  if (deploymentId && deploymentId.trim().length > 0) {
    return resolveWebDeployment(config, deploymentId).contracts.pourAlphaVaultFactory;
  }
  if (config.contracts.pourAlphaVaultFactory !== zeroAddress) {
    return config.contracts.pourAlphaVaultFactory;
  }
  return (
    config.deployments.find((entry) => entry.contracts.pourAlphaVaultFactory !== zeroAddress)
      ?.contracts.pourAlphaVaultFactory ?? zeroAddress
  );
}

/** Returns true when a deployment configures a non-zero Alpha Vault factory address. */
export function hasAlphaVaultsFactory(config: WebConfig = getWebConfig()): boolean {
  return getAlphaVaultsFactoryAddress(config) !== zeroAddress;
}

/** Resolves a deployment config by internal id, falling back to the default deployment when absent or unknown. */
export function resolveWebDeployment(
  config: WebConfig,
  deploymentId?: string | null,
): WebDeploymentConfig {
  return resolveDeployment(config.deployments, deploymentId);
}

/** Returns true when the resolved deployment supports native Community Takeovers. */
export function isDeploymentCtoSupported(
  config: WebConfig,
  deploymentId?: string | null,
): boolean {
  return resolveWebDeployment(config, deploymentId).supportsCto;
}

function buildFallbackEnvContracts(source: WebEnvInput): WebContractAddresses {
  return {
    launchFactory: parseOptionalAddress(source.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS),
    launchHook: parseOptionalAddress(source.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS),
    zapRouter: parseOptionalAddress(source.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS),
    dividendVault: parseOptionalAddress(source.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS),
    socialFeeVault: parseOptionalAddress(source.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS),
    referralVault: parseOptionalAddress(source.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS),
    dailyArena: parseOptionalAddress(source.NEXT_PUBLIC_DAILY_ARENA_ADDRESS),
    montraRegistry: parseOptionalAddress(source.NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS),
    pourLens: parseOptionalAddress(source.NEXT_PUBLIC_POUR_LENS_ADDRESS),
    pourPredict: parseOptionalAddress(source.NEXT_PUBLIC_POUR_PREDICT_ADDRESS),
    pourAlphaVaultFactory: parseOptionalAddress(
      source.NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS,
    ),
  };
}

function resolveDeployments(source: WebEnvInput): readonly WebDeploymentConfig[] {
  const rawJson = source.NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON?.trim();
  if (rawJson && rawJson.length > 0) {
    try {
      const parsed = parsePourDeploymentsJson(rawJson, 'NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON');
      return parsed.map((entry) => ({
        id: entry.id,
        isDefault: entry.isDefault,
        supportsCto: entry.supportsCto,
        supportsMultiAssetArena: entry.supportsMultiAssetArena,
        contracts: {
          launchFactory: entry.contracts.launchFactory,
          launchHook: entry.contracts.launchHook,
          zapRouter: entry.contracts.zapRouter,
          dividendVault: entry.contracts.dividendVault,
          socialFeeVault: entry.contracts.socialFeeVault,
          referralVault: entry.contracts.referralVault,
          dailyArena: entry.contracts.dailyArena,
          montraRegistry: entry.contracts.montraRegistry ?? zeroAddress,
          pourLens: entry.contracts.pourLens ?? zeroAddress,
          pourPredict:
            entry.contracts.pourPredict ??
            (entry.isDefault
              ? parseOptionalAddress(source.NEXT_PUBLIC_POUR_PREDICT_ADDRESS)
              : zeroAddress),
          pourAlphaVaultFactory:
            entry.contracts.pourAlphaVaultFactory ??
            (entry.isDefault
              ? parseOptionalAddress(source.NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS)
              : zeroAddress),
        },
      }));
    } catch {
      // Invalid JSON falls back safely to legacy single-deployment NEXT_PUBLIC_*_ADDRESS env vars.
    }
  }

  return [
    {
      id: DEFAULT_DEPLOYMENT_ID,
      isDefault: true,
      supportsCto: true,
      supportsMultiAssetArena: true,
      contracts: buildFallbackEnvContracts(source),
    },
  ];
}

/** Reads and normalizes typed `@pour/web` runtime configuration from `NEXT_PUBLIC_*` environment variables. */
export function getWebConfig(env?: WebEnvInput): WebConfig {
  const source = env ?? readProcessWebEnv();
  const appLive = source.NEXT_PUBLIC_APP_LIVE?.trim().toLowerCase() === 'true';
  const chainId: SupportedChainId = source.NEXT_PUBLIC_CHAIN_ID?.trim() === '99801' ? 99801 : 99901;
  const chain = chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const defaultRpc = chain.rpcUrls.default.http[0] ?? 'https://rpc.elysium.kinetiq.xyz';

  const apiUrl = parseOptionalUrl(source.NEXT_PUBLIC_API_URL, ['http:', 'https:']);
  const rawExplicitWsUrl = parseOptionalUrl(source.NEXT_PUBLIC_WS_URL, ['ws:', 'wss:']);
  const explicitWsUrl = rawExplicitWsUrl ? normalizeWsUrl(rawExplicitWsUrl) : null;
  const wsUrl = explicitWsUrl ?? (apiUrl ? deriveWsUrl(apiUrl) : null);

  const rpcUrl = parseOptionalUrl(source.NEXT_PUBLIC_RPC_URL, ['http:', 'https:']) ?? defaultRpc;
  const siteUrl = parseOptionalUrl(source.NEXT_PUBLIC_SITE_URL, ['http:', 'https:']) ?? DEFAULT_SITE_URL;

  const deployments = resolveDeployments(source);
  const contracts = getDefaultDeployment(deployments).contracts;

  return {
    appLive,
    apiUrl,
    wsUrl,
    chainId,
    chain,
    rpcUrl,
    siteUrl,
    contracts,
    contractsConfigured: isContractsConfigured(contracts),
    deployments,
  };
}
