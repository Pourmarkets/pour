import { ELYSIUM_MAINNET, ELYSIUM_TESTNET } from '@pour/shared';
import { cookieStorage, createConfig, createStorage, http, injected } from 'wagmi';
import { type WebConfig, getWebConfig } from './config';

/** Creates the Wagmi config with EIP-6963 multi-wallet discovery, MetaMask & injected fallbacks, and Elysium transports. */
export function createWagmiConfig(webConfig: WebConfig = getWebConfig()) {
  const mainnetTransport =
    webConfig.chainId === ELYSIUM_MAINNET.id ? http(webConfig.rpcUrl) : http();
  const testnetTransport =
    webConfig.chainId === ELYSIUM_TESTNET.id ? http(webConfig.rpcUrl) : http();

  return createConfig({
    chains: [ELYSIUM_MAINNET, ELYSIUM_TESTNET],
    connectors: [
      injected({
        target: 'metaMask',
        shimDisconnect: false,
        unstable_shimAsyncInject: 2_000,
      }),
      injected({
        shimDisconnect: false,
        unstable_shimAsyncInject: 2_000,
      }),
    ],
    multiInjectedProviderDiscovery: true,
    ssr: true,
    storage: createStorage({ storage: cookieStorage }),
    transports: {
      [ELYSIUM_MAINNET.id]: mainnetTransport,
      [ELYSIUM_TESTNET.id]: testnetTransport,
    },
  });
}

export const wagmiConfig = createWagmiConfig();
