import { ELYSIUM_MAINNET, ELYSIUM_TESTNET } from '@pour/shared';
import { connect, disconnect, reconnect } from 'wagmi/actions';
import { getAddress, zeroAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveWsUrl, getWebConfig, isContractsConfigured, normalizeWsUrl } from '@/lib/config';
import { createWagmiConfig } from '@/lib/wagmi';

describe('getWebConfig and contract helpers', () => {
  it('defaults safely to mainnet, appLive=false, https://pourmarkets.xyz, null API/WS, and zeroAddress contracts', () => {
    const cfg = getWebConfig({});

    expect(cfg.appLive).toBe(false);
    expect(cfg.chainId).toBe(99901);
    expect(cfg.chain.id).toBe(ELYSIUM_MAINNET.id);
    expect(cfg.rpcUrl).toBe(ELYSIUM_MAINNET.rpcUrls.default.http[0]);
    expect(cfg.siteUrl).toBe('https://pourmarkets.xyz');
    expect(cfg.apiUrl).toBeNull();
    expect(cfg.wsUrl).toBeNull();
    expect(cfg.contractsConfigured).toBe(false);
    expect(cfg.contracts).toEqual({
      launchFactory: zeroAddress,
      launchHook: zeroAddress,
      zapRouter: zeroAddress,
      dividendVault: zeroAddress,
      socialFeeVault: zeroAddress,
      referralVault: zeroAddress,
      dailyArena: zeroAddress,
      montraRegistry: zeroAddress,
      pourLens: zeroAddress,
      pourPredict: zeroAddress,
      pourAlphaVaultFactory: zeroAddress,
    });
  });

  it('derives ws/wss URLs automatically from NEXT_PUBLIC_API_URL when NEXT_PUBLIC_WS_URL is omitted', () => {
    expect(deriveWsUrl('https://api.pourmarkets.xyz')).toBe('wss://api.pourmarkets.xyz/ws');
    expect(deriveWsUrl('http://localhost:4000/')).toBe('ws://localhost:4000/ws');
    expect(deriveWsUrl('https://pourmarkets.xyz/api/')).toBe('wss://pourmarkets.xyz/api/ws');

    const prod = getWebConfig({ NEXT_PUBLIC_API_URL: 'https://api.pourmarkets.xyz/' });
    expect(prod.apiUrl).toBe('https://api.pourmarkets.xyz');
    expect(prod.wsUrl).toBe('wss://api.pourmarkets.xyz/ws');

    const customWs = getWebConfig({
      NEXT_PUBLIC_API_URL: 'https://api.pourmarkets.xyz',
      NEXT_PUBLIC_WS_URL: 'wss://stream.pourmarkets.xyz/ws',
    });
    expect(customWs.wsUrl).toBe('wss://stream.pourmarkets.xyz/ws');

    expect(normalizeWsUrl('wss://backend.example.com')).toBe('wss://backend.example.com/ws');
    expect(normalizeWsUrl('wss://backend.example.com/')).toBe('wss://backend.example.com/ws');
    expect(normalizeWsUrl('wss://backend.example.com/ws')).toBe('wss://backend.example.com/ws');

    const bareExplicitWs = getWebConfig({
      NEXT_PUBLIC_WS_URL: 'wss://backend-prod.example.com',
    });
    expect(bareExplicitWs.wsUrl).toBe('wss://backend-prod.example.com/ws');
  });

  it('supports testnet 99801, checksums valid contract addresses, and reports isContractsConfigured', () => {
    const lowerAddrs = {
      NEXT_PUBLIC_CHAIN_ID: '99801',
      NEXT_PUBLIC_RPC_URL: 'https://custom-testnet-rpc.kinetiq.xyz/',
      NEXT_PUBLIC_SITE_URL: 'https://testnet.pourmarkets.xyz/',
      NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS: '0x1111111111111111111111111111111111111111',
      NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS: '0x22222222222222222222222222222222222220cc',
      NEXT_PUBLIC_ZAP_ROUTER_ADDRESS: '0x3333333333333333333333333333333333333333',
      NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS: '0x4444444444444444444444444444444444444444',
      NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS: '0x5555555555555555555555555555555555555555',
      NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS: '0x6666666666666666666666666666666666666666',
      NEXT_PUBLIC_DAILY_ARENA_ADDRESS: '0x7777777777777777777777777777777777777777',
      NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS: '0xf1e2fa75422f889e565f3142bdbf60b28dce2aa7',
      NEXT_PUBLIC_POUR_LENS_ADDRESS: '0x9999999999999999999999999999999999999999',
    };

    const cfg = getWebConfig(lowerAddrs);
    expect(cfg.chainId).toBe(99801);
    expect(cfg.chain.id).toBe(ELYSIUM_TESTNET.id);
    expect(cfg.rpcUrl).toBe('https://custom-testnet-rpc.kinetiq.xyz');
    expect(cfg.siteUrl).toBe('https://testnet.pourmarkets.xyz');
    expect(cfg.contractsConfigured).toBe(true);
    expect(isContractsConfigured(cfg.contracts)).toBe(true);
    expect(cfg.contracts.montraRegistry).toBe(
      getAddress('0xf1e2fa75422f889e565f3142bdbf60b28dce2aa7'),
    );

    expect(
      isContractsConfigured({
        ...cfg.contracts,
        zapRouter: zeroAddress,
      }),
    ).toBe(false);
    expect(
      isContractsConfigured({
        ...cfg.contracts,
        pourLens: zeroAddress,
      }),
    ).toBe(false);
  });

  it('rejects non-http API/RPC URLs and invalid addresses by falling back safely', () => {
    const cfg = getWebConfig({
      NEXT_PUBLIC_API_URL: 'javascript:alert(1)',
      NEXT_PUBLIC_WS_URL: 'http://not-ws.example',
      NEXT_PUBLIC_RPC_URL: 'ftp://invalid.rpc',
      NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS: 'not-an-address',
    });

    expect(cfg.apiUrl).toBeNull();
    expect(cfg.wsUrl).toBeNull();
    expect(cfg.rpcUrl).toBe(ELYSIUM_MAINNET.rpcUrls.default.http[0]);
    expect(cfg.contracts.launchFactory).toBe(zeroAddress);
  });

  it('parses NEXT_PUBLIC_APP_LIVE strictly (only "true" enables live mode)', () => {
    expect(getWebConfig({ NEXT_PUBLIC_APP_LIVE: undefined }).appLive).toBe(false);
    expect(getWebConfig({ NEXT_PUBLIC_APP_LIVE: 'false' }).appLive).toBe(false);
    expect(getWebConfig({ NEXT_PUBLIC_APP_LIVE: '1' }).appLive).toBe(false);
    expect(getWebConfig({ NEXT_PUBLIC_APP_LIVE: 'true' }).appLive).toBe(true);
    expect(getWebConfig({ NEXT_PUBLIC_APP_LIVE: ' TRUE ' }).appLive).toBe(true);
  });
});

describe('createWagmiConfig', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    delete (window as Window & { ethereum?: unknown }).ethereum;
  });

  it('configures MetaMask + injected connectors with EIP-6963 discovery, Elysium chains, and browser localStorage (no wallet cookies)', () => {
    const config = createWagmiConfig(getWebConfig({}));

    expect(config.chains.map((c) => c.id)).toEqual([
      ELYSIUM_MAINNET.id,
      ELYSIUM_TESTNET.id,
      8453,
      42161,
      1,
      999,
      10,
      56,
      137,
    ]);
    expect(config.connectors.map((c) => c.id)).toEqual(['metaMask', 'injected']);
    expect(config.storage).not.toBeNull();
    expect(document.cookie).toBe('');
  });

  it('keeps wallet disconnected across reload after disconnect, and reconnects on reload when still connected (shimDisconnect: true)', async () => {
    const account = '0x111111111111111111111111111111111111901d';
    const provider = {
      isMetaMask: true,
      request: vi.fn(({ method }: { method: string }) => { return new Promise((resolve) => { resolve((() => {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
        if (method === 'eth_chainId') return '0x1863d'; // 99901
        return null;
      })()); }); }),
      on: vi.fn(),
      removeListener: vi.fn(),
    };
    (window as Window & { ethereum?: unknown }).ethereum = provider;

    // 1. Connect via MetaMask connector, then simulate reload -> stays connected
    const cfg1 = createWagmiConfig(getWebConfig({}));
    const mmConnector1 = cfg1.connectors.find((c) => c.id === 'metaMask')!;
    await connect(cfg1, { connector: mmConnector1 });
    expect(cfg1.state.status).toBe('connected');

    const cfgAfterReloadConnected = createWagmiConfig(getWebConfig({}));
    const reconnected1 = await reconnect(cfgAfterReloadConnected);
    expect(reconnected1.length).toBe(1);
    expect(cfgAfterReloadConnected.state.status).toBe('connected');

    // 2. Disconnect, then simulate reload -> must stay disconnected
    await disconnect(cfgAfterReloadConnected);
    expect(cfgAfterReloadConnected.state.status).toBe('disconnected');

    const cfgAfterReloadDisconnected = createWagmiConfig(getWebConfig({}));
    const reconnected2 = await reconnect(cfgAfterReloadDisconnected);
    expect(reconnected2.length).toBe(0);
    expect(cfgAfterReloadDisconnected.state.status).toBe('disconnected');

    // 3. Reconnect explicitly, then simulate reload -> stays connected again
    const mmConnector3 = cfgAfterReloadDisconnected.connectors.find((c) => c.id === 'metaMask')!;
    await connect(cfgAfterReloadDisconnected, { connector: mmConnector3 });
    expect(cfgAfterReloadDisconnected.state.status).toBe('connected');

    const cfgFinalReload = createWagmiConfig(getWebConfig({}));
    const reconnected3 = await reconnect(cfgFinalReload);
    expect(reconnected3.length).toBe(1);
    expect(cfgFinalReload.state.status).toBe('connected');
  });
});
