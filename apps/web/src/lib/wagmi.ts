import { ELYSIUM_MAINNET, ELYSIUM_TESTNET } from '@pour/shared';
import { cookieStorage, createConfig, createStorage, http } from 'wagmi';
import { injected } from 'wagmi/connectors';
import { type WebConfig, getWebConfig } from './config';

/** Creates the minimal injected-only Wagmi config with cookie SSR persistence and Elysium transports. */
export function createWagmiConfig(webConfig: WebConfig = getWebConfig()) {
  const mainnetTransport =
    webConfig.chainId === ELYSIUM_MAINNET.id ? http(webConfig.rpcUrl) : http();
  const testnetTransport =
    webConfig.chainId === ELYSIUM_TESTNET.id ? http(webConfig.rpcUrl) : http();

  return createConfig({
    chains: [ELYSIUM_MAINNET, ELYSIUM_TESTNET],
    connectors: [injected()],
    ssr: true,
    storage: createStorage({ storage: cookieStorage }),
    transports: {
      [ELYSIUM_MAINNET.id]: mainnetTransport,
      [ELYSIUM_TESTNET.id]: testnetTransport,
    },
  });
}

export const wagmiConfig = createWagmiConfig();
