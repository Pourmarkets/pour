import { ELYSIUM_MAINNET, ELYSIUM_TESTNET } from '@pour/shared';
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
}

export interface WebEnvInput {
  readonly NEXT_PUBLIC_APP_LIVE?: string;
  readonly NEXT_PUBLIC_API_URL?: string;
  readonly NEXT_PUBLIC_WS_URL?: string;
  readonly NEXT_PUBLIC_CHAIN_ID?: string;
  readonly NEXT_PUBLIC_RPC_URL?: string;
  readonly NEXT_PUBLIC_SITE_URL?: string;
  readonly NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS?: string;
  readonly NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS?: string;
  readonly NEXT_PUBLIC_ZAP_ROUTER_ADDRESS?: string;
  readonly NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS?: string;
  readonly NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS?: string;
  readonly NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS?: string;
  readonly NEXT_PUBLIC_DAILY_ARENA_ADDRESS?: string;
  readonly NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS?: string;
  readonly NEXT_PUBLIC_POUR_LENS_ADDRESS?: string;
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
    NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS: process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS,
    NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS: process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS,
    NEXT_PUBLIC_ZAP_ROUTER_ADDRESS: process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS,
    NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS: process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS,
    NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS: process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS,
    NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS: process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS,
    NEXT_PUBLIC_DAILY_ARENA_ADDRESS: process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS,
    NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS: process.env.NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS,
    NEXT_PUBLIC_POUR_LENS_ADDRESS: process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS,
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

/** Returns true when all core POUR on-chain protocol contracts are configured to non-zero addresses. */
export function isContractsConfigured(contracts: WebContractAddresses): boolean {
  return (
    contracts.launchFactory !== zeroAddress &&
    contracts.launchHook !== zeroAddress &&
    contracts.zapRouter !== zeroAddress &&
    contracts.dividendVault !== zeroAddress &&
    contracts.socialFeeVault !== zeroAddress &&
    contracts.referralVault !== zeroAddress &&
    contracts.dailyArena !== zeroAddress &&
    contracts.pourLens !== zeroAddress
  );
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

  const contracts: WebContractAddresses = {
    launchFactory: parseOptionalAddress(source.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS),
    launchHook: parseOptionalAddress(source.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS),
    zapRouter: parseOptionalAddress(source.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS),
    dividendVault: parseOptionalAddress(source.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS),
    socialFeeVault: parseOptionalAddress(source.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS),
    referralVault: parseOptionalAddress(source.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS),
    dailyArena: parseOptionalAddress(source.NEXT_PUBLIC_DAILY_ARENA_ADDRESS),
    montraRegistry: parseOptionalAddress(source.NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS),
    pourLens: parseOptionalAddress(source.NEXT_PUBLIC_POUR_LENS_ADDRESS),
  };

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
  };
}
