import { ELYSIUM_MAINNET, ELYSIUM_TESTNET } from '@pour/shared';
import type { SupportedChainId } from './config';

export interface MobileWalletDeepLink {
  readonly id: 'metamask' | 'rabby' | 'okx' | 'coinbase';
  readonly name: string;
  readonly href: string;
}

export interface AddEthereumChainParams {
  readonly chainId: `0x${string}`;
  readonly chainName: string;
  readonly nativeCurrency: {
    readonly name: string;
    readonly symbol: string;
    readonly decimals: number;
  };
  readonly rpcUrls: readonly [string];
  readonly blockExplorerUrls: readonly [string];
}

const MOBILE_UA_PATTERN = /android|iphone|ipad|ipod|iemobile|opera mini|mobile/i;

/** Returns true when the user-agent string represents a mobile or tablet device. */
export function isMobileUserAgent(ua: string | null | undefined): boolean {
  if (!ua) return false;
  return MOBILE_UA_PATTERN.test(ua);
}

/** Returns true when an EIP-1193 injected provider (`window.ethereum`) is present in the browser. */
export function hasInjectedEthereum(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as Window & { ethereum?: unknown };
  return typeof win.ethereum !== 'undefined' && win.ethereum !== null;
}

const NON_METAMASK_PROVIDER_FLAGS = [
  'isApexWallet',
  'isAvalanche',
  'isBitKeep',
  'isBlockWallet',
  'isBraveWallet',
  'isCoinbaseWallet',
  'isKuCoinWallet',
  'isMathWallet',
  'isOkxWallet',
  'isOKExWallet',
  'isOpera',
  'isPhantom',
  'isPortal',
  'isRabby',
  'isTokenPocket',
  'isTokenary',
  'isUniswapWallet',
  'isZerion',
] as const;

function isGenuineMetaMaskProvider(candidate: unknown): boolean {
  if (typeof candidate !== 'object' || candidate === null) return false;
  const record = candidate as Record<string, unknown>;
  if (record.isMetaMask !== true) return false;
  for (const flag of NON_METAMASK_PROVIDER_FLAGS) {
    if (record[flag]) return false;
  }
  return true;
}

/** Returns true when genuine MetaMask is injected on `window.ethereum` or `window.ethereum.providers`. */
export function hasMetaMaskEthereum(): boolean {
  if (typeof window === 'undefined') return false;
  const ethereum = (window as Window & { ethereum?: { providers?: unknown[] } }).ethereum;
  if (!ethereum || typeof ethereum !== 'object') return false;
  if (Array.isArray(ethereum.providers)) {
    return ethereum.providers.some((provider) => isGenuineMetaMaskProvider(provider));
  }
  return isGenuineMetaMaskProvider(ethereum);
}

function parseSafeHttpUrl(rawUrl: string): URL | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Generates validated 1-tap mobile wallet dApp deep-links for MetaMask, Rabby, OKX, and Coinbase Wallet. */
export function getMobileWalletDeepLinks(currentUrl: string): readonly MobileWalletDeepLink[] {
  const parsed = parseSafeHttpUrl(currentUrl);
  if (!parsed) {
    return [];
  }

  // Strip sensitive OAuth callback params before embedding the URL into third-party deep-links.
  parsed.searchParams.delete('code');
  parsed.searchParams.delete('state');

  const normalizedUrl = parsed.toString();
  const encodedUrl = encodeURIComponent(normalizedUrl);
  const hostAndPath = `${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`;

  return [
    {
      id: 'metamask',
      name: 'MetaMask',
      href: `https://metamask.app.link/dapp/${hostAndPath}`,
    },
    {
      id: 'rabby',
      name: 'Rabby',
      href: `https://mobile.rabby.io/dapp?url=${encodedUrl}`,
    },
    {
      id: 'okx',
      name: 'OKX Wallet',
      href: `https://www.okx.com/download?deeplink=${encodeURIComponent(`okx://wallet/dapp/url?dappUrl=${encodedUrl}`)}`,
    },
    {
      id: 'coinbase',
      name: 'Coinbase Wallet',
      href: `https://go.cb-w.com/dapp?cb_url=${encodedUrl}`,
    },
  ];
}

/** Builds EIP-3085 `wallet_addEthereumChain` parameters for Kinetiq Elysium (`99901` / `99801`). */
export function buildAddElysiumChainParams(
  chainId: SupportedChainId = 99901,
  rpcUrlOverride?: string,
): AddEthereumChainParams {
  const chain = chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const rpcUrl = rpcUrlOverride ?? chain.rpcUrls.default.http[0] ?? 'https://rpc.elysium.kinetiq.xyz';
  const explorerUrl = chain.blockExplorers?.default.url ?? 'https://elysium.kinetiq.xyz';

  return {
    chainId: `0x${chain.id.toString(16)}`,
    chainName: chain.name,
    nativeCurrency: {
      name: chain.nativeCurrency.name,
      symbol: chain.nativeCurrency.symbol,
      decimals: chain.nativeCurrency.decimals,
    },
    rpcUrls: [rpcUrl],
    blockExplorerUrls: [explorerUrl],
  };
}
