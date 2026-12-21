import { ELYSIUM_MAINNET, ELYSIUM_TESTNET } from '@pour/shared';
import { type PublicClient, createPublicClient } from 'viem';
import { createConfig, createStorage, http, injected, noopStorage } from 'wagmi';
import { type WebConfig, getWebConfig } from './config';

/** Multicall3 batching window for browser reads (parallel readContract calls inside 32 ms become one eth_call). */
export const WEB_MULTICALL_BATCH = {
  batchSize: 1024,
  wait: 32,
} as const;

/** Plain HTTP transport retry settings (no JSON-RPC HTTP batching). */
export const WEB_HTTP_RETRY = {
  retryCount: 2,
  retryDelay: 400,
} as const;

/** Minimum wagmi polling interval (used only while watching active pending transactions). */
export const WEB_POLLING_INTERVAL_MS = 6_000 as const;

const sharedPublicClients = new Map<string, PublicClient>();

function resolveChainAndRpcUrl(
  chainId: number,
  webConfig: WebConfig,
): { readonly chain: typeof ELYSIUM_MAINNET | typeof ELYSIUM_TESTNET; readonly rpcUrl: string } {
  const chain = chainId === ELYSIUM_TESTNET.id ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const rpcUrl =
    webConfig.chainId === chain.id ? webConfig.rpcUrl : chain.rpcUrls.default.http[0]!;
  return { chain, rpcUrl };
}

/**
 * Returns one shared viem `PublicClient` per `(chainId, rpcUrl)` configured with Multicall3 batching
 * (`batchSize: 1024`, `wait: 32`) and plain non-batched HTTP transport (`retryCount: 2`, `retryDelay: 400`).
 */
export function getSharedPublicClient(
  chainId: number = ELYSIUM_MAINNET.id,
  webConfig: WebConfig = getWebConfig(),
): PublicClient {
  const { chain, rpcUrl } = resolveChainAndRpcUrl(chainId, webConfig);
  const key = `${chain.id}:${rpcUrl}`;
  const existing = sharedPublicClients.get(key);
  if (existing) {
    return existing;
  }
  const client = createPublicClient({
    chain,
    batch: { multicall: WEB_MULTICALL_BATCH },
    pollingInterval: WEB_POLLING_INTERVAL_MS,
    transport: http(rpcUrl, WEB_HTTP_RETRY),
  });
  sharedPublicClients.set(key, client);
  return client;
}

/** Clears cached shared browser `PublicClient` instances (test helper). */
export function resetSharedPublicClientsForTests(): void {
  sharedPublicClients.clear();
}

/** Creates the Wagmi config with EIP-6963 discovery, Multicall3 batching (no JSON-RPC HTTP batch), and 6s+ polling. */
export function createWagmiConfig(webConfig: WebConfig = getWebConfig()) {
  const mainnetUrl =
    webConfig.chainId === ELYSIUM_MAINNET.id
      ? webConfig.rpcUrl
      : ELYSIUM_MAINNET.rpcUrls.default.http[0]!;
  const testnetUrl =
    webConfig.chainId === ELYSIUM_TESTNET.id
      ? webConfig.rpcUrl
      : ELYSIUM_TESTNET.rpcUrls.default.http[0]!;

  return createConfig({
    chains: [ELYSIUM_MAINNET, ELYSIUM_TESTNET],
    connectors: [
      injected({
        target: 'metaMask',
        shimDisconnect: true,
        unstable_shimAsyncInject: 2_000,
      }),
      injected({
        shimDisconnect: true,
        unstable_shimAsyncInject: 2_000,
      }),
    ],
    multiInjectedProviderDiscovery: true,
    batch: {
      multicall: WEB_MULTICALL_BATCH,
    },
    pollingInterval: WEB_POLLING_INTERVAL_MS,
    ssr: true,
    storage: createStorage({
      storage: typeof window !== 'undefined' ? window.localStorage : noopStorage,
    }),
    transports: {
      [ELYSIUM_MAINNET.id]: http(mainnetUrl, WEB_HTTP_RETRY),
      [ELYSIUM_TESTNET.id]: http(testnetUrl, WEB_HTTP_RETRY),
    },
  });
}

export const wagmiConfig = createWagmiConfig();
