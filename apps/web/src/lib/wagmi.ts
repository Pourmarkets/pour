import { ELYSIUM_MAINNET, ELYSIUM_TESTNET } from '@pour/shared';
import { createConfig, createStorage, http, injected, noopStorage } from 'wagmi';
import { type WebConfig, getWebConfig } from './config';

/** Creates the Wagmi config with EIP-6963 multi-wallet discovery, browser localStorage (no wallet cookies), and Elysium transports. */
export function createWagmiConfig(webConfig: WebConfig = getWebConfig()) {
  const rpcBatch = { batchSize: 10, wait: 25 } as const;
  const mainnetTransport =
    webConfig.chainId === ELYSIUM_MAINNET.id
      ? http(webConfig.rpcUrl, { batch: rpcBatch })
      : http(undefined, { batch: rpcBatch });
  const testnetTransport =
    webConfig.chainId === ELYSIUM_TESTNET.id
      ? http(webConfig.rpcUrl, { batch: rpcBatch })
      : http(undefined, { batch: rpcBatch });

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
    pollingInterval: 2_000,
    ssr: true,
    storage: createStorage({
      storage: typeof window !== 'undefined' ? window.localStorage : noopStorage,
    }),
    transports: {
      [ELYSIUM_MAINNET.id]: mainnetTransport,
      [ELYSIUM_TESTNET.id]: testnetTransport,
    },
  });
}

export const wagmiConfig = createWagmiConfig();
