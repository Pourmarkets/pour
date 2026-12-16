import { ELYSIUM_MAINNET, ELYSIUM_TESTNET } from '@pour/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildAddElysiumChainParams,
  getMobileWalletDeepLinks,
  hasInjectedEthereum,
  hasMetaMaskEthereum,
  isMobileUserAgent,
} from '@/lib/mobileWallet';

describe('mobileWallet helpers', () => {
  afterEach(() => {
    delete (window as Window & { ethereum?: unknown }).ethereum;
  });

  it('detects mobile and tablet user agents accurately', () => {
    expect(isMobileUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe(true);
    expect(isMobileUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36')).toBe(true);
    expect(isMobileUserAgent('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe(true);
    expect(isMobileUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0')).toBe(false);
    expect(isMobileUserAgent('')).toBe(false);
    expect(isMobileUserAgent(undefined)).toBe(false);
  });

  it('checks for injected window.ethereum provider safely', () => {
    expect(hasInjectedEthereum()).toBe(false);
    (window as Window & { ethereum?: unknown }).ethereum = { isMetaMask: true };
    expect(hasInjectedEthereum()).toBe(true);
  });

  it('detects genuine MetaMask across single provider and multi-wallet providers arrays', () => {
    expect(hasMetaMaskEthereum()).toBe(false);
    (window as Window & { ethereum?: unknown }).ethereum = { isMetaMask: true, isRabby: true };
    expect(hasMetaMaskEthereum()).toBe(false);
    (window as Window & { ethereum?: unknown }).ethereum = {
      isOkxWallet: true,
      providers: [{ isCoinbaseWallet: true }, { isMetaMask: true }],
    };
    expect(hasMetaMaskEthereum()).toBe(true);
  });

  it('generates 1-tap deep-links for MetaMask, Rabby, OKX Wallet, and Coinbase Wallet', () => {
    const targetUrl = 'https://pourmarkets.xyz/token/0x100000000000000000000000000000000000901d?ref=0x2222222222222222222222222222222222222222';
    const links = getMobileWalletDeepLinks(targetUrl);

    expect(links.map((l) => l.id)).toEqual(['metamask', 'rabby', 'okx', 'coinbase']);
    expect(links.map((l) => l.name)).toEqual([
      'MetaMask',
      'Rabby',
      'OKX Wallet',
      'Coinbase Wallet',
    ]);

    const encoded = encodeURIComponent(targetUrl);
    expect(links[0]?.href).toBe(
      'https://metamask.app.link/dapp/pourmarkets.xyz/token/0x100000000000000000000000000000000000901d?ref=0x2222222222222222222222222222222222222222',
    );
    expect(links[1]?.href).toBe(`https://mobile.rabby.io/dapp?url=${encoded}`);
    expect(links[2]?.href).toBe(
      `https://www.okx.com/download?deeplink=${encodeURIComponent(`okx://wallet/dapp/url?dappUrl=${encoded}`)}`,
    );
    expect(links[3]?.href).toBe(`https://go.cb-w.com/dapp?cb_url=${encoded}`);
  });

  it('strips sensitive OAuth code and state query params before building mobile deep-links while preserving ref and hash', () => {
    const oauthUrl =
      'https://pourmarkets.xyz/claim?code=secret_oauth_code&state=csrf_state_123&ref=0x2222222222222222222222222222222222222222#vaults';
    const links = getMobileWalletDeepLinks(oauthUrl);

    expect(links).toHaveLength(4);
    for (const link of links) {
      expect(link.href).not.toContain('secret_oauth_code');
      expect(link.href).not.toContain('csrf_state_123');
      expect(link.href).not.toMatch(/[?&](code|state)=/i);
      expect(link.href).toContain('0x2222222222222222222222222222222222222222');
    }
  });

  it('rejects javascript:, data:, file:, credentials, and malformed URLs', () => {
    expect(getMobileWalletDeepLinks('javascript:alert(1)')).toEqual([]);
    expect(getMobileWalletDeepLinks('data:text/html,<script>alert(1)</script>')).toEqual([]);
    expect(getMobileWalletDeepLinks('file:///etc/passwd')).toEqual([]);
    expect(getMobileWalletDeepLinks('https://user:pass@pourmarkets.xyz')).toEqual([]);
    expect(getMobileWalletDeepLinks('not a url')).toEqual([]);
    expect(getMobileWalletDeepLinks('')).toEqual([]);
  });

  it('builds EIP-3085 wallet_addEthereumChain params for Elysium 99901 and 99801', () => {
    const mainnet = buildAddElysiumChainParams(99901);
    expect(mainnet).toEqual({
      chainId: '0x1863d',
      chainName: ELYSIUM_MAINNET.name,
      nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
      rpcUrls: ['https://rpc.elysium.kinetiq.xyz'],
      blockExplorerUrls: ['https://elysium.kinetiq.xyz'],
    });

    const testnetDefault = buildAddElysiumChainParams(99801);
    expect(testnetDefault).toEqual({
      chainId: '0x185d9',
      chainName: ELYSIUM_TESTNET.name,
      nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
      rpcUrls: ['https://testnet-rpc.elysium.kinetiq.xyz'],
      blockExplorerUrls: ['https://testnet.elysium.kinetiq.xyz'],
    });

    const testnetOverride = buildAddElysiumChainParams(99801, 'https://custom-testnet-rpc.kinetiq.xyz');
    expect(testnetOverride).toEqual({
      chainId: '0x185d9',
      chainName: ELYSIUM_TESTNET.name,
      nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
      rpcUrls: ['https://custom-testnet-rpc.kinetiq.xyz'],
      blockExplorerUrls: ['https://testnet.elysium.kinetiq.xyz'],
    });
  });
});
