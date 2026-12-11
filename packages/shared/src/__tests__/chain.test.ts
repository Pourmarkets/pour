import { describe, expect, it } from 'vitest';
import { getAddress, zeroAddress } from 'viem';
import {
  DEAD_ADDRESS,
  ELYSIUM_108MS_DEFAULTS,
  ELYSIUM_ADDRESSES,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  HARD_ASSET_CATALOG,
} from '../chain.js';

describe('Elysium chain configuration & canonical addresses', () => {
  it('defines Elysium Mainnet (99901) and Testnet (99801) viem chains', () => {
    expect(ELYSIUM_MAINNET.id).toBe(99_901);
    expect(ELYSIUM_MAINNET.nativeCurrency).toEqual({
      name: 'HYPE',
      symbol: 'HYPE',
      decimals: 18,
    });
    expect(ELYSIUM_MAINNET.contracts?.multicall3?.address).toBe(ELYSIUM_ADDRESSES.Multicall3);

    expect(ELYSIUM_TESTNET.id).toBe(99_801);
    expect(ELYSIUM_TESTNET.nativeCurrency).toEqual({
      name: 'HYPE',
      symbol: 'HYPE',
      decimals: 18,
    });
    expect(ELYSIUM_TESTNET.testnet).toBe(true);
  });

  it('stores EIP-55 checksummed addresses matching DeployPour.s.sol and ElysiumFork.t.sol verbatim', () => {
    for (const [key, addr] of Object.entries(ELYSIUM_ADDRESSES)) {
      expect(getAddress(addr), `checksum mismatch for ${key}`).toBe(addr);
    }

    expect(DEAD_ADDRESS).toBe('0x000000000000000000000000000000000000dEaD');
    expect(ELYSIUM_ADDRESSES.PoolManager).toBe('0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1');
    expect(ELYSIUM_ADDRESSES.UniswapV3Factory).toBe('0x1707327F626496A7b5b3872e7E4d2879Df7d7a9f');
    expect(ELYSIUM_ADDRESSES.SwapRouter02).toBe('0x2d01411773c8C24805306E89A41F7855C3c4Fe65');
    expect(ELYSIUM_ADDRESSES.Multicall3).toBe('0xcA11bde05977b3631167028862bE2a173976CA11');
    expect(ELYSIUM_ADDRESSES.Permit2).toBe('0x000000000022D473030F116dDEE9F6B43aC78BA3');
    expect(ELYSIUM_ADDRESSES.SafeL2).toBe('0x29fcB43b46531BcA003ddC8FCB67FFE91900C762');
    expect(ELYSIUM_ADDRESSES.ArachnidCreate2).toBe('0x4e59b44847b379578588920cA78FbF26c0B4956C');
    expect(ELYSIUM_ADDRESSES.WHYPE).toBe('0xbA876237B0F021A6c6D852d6c26E107997cC5E81');
    expect(ELYSIUM_ADDRESSES.HYPE).toBe(zeroAddress);
  });

  it('exposes the 22 canonical hard-asset catalog entries matching on-chain decimals and tiers', () => {
    expect(HARD_ASSET_CATALOG.length).toBe(22);

    const symbols = new Set(HARD_ASSET_CATALOG.map((item) => item.symbol));
    const addresses = new Set(HARD_ASSET_CATALOG.map((item) => item.address));
    expect(symbols.size).toBe(22);
    expect(addresses.size).toBe(22);

    const decimalsBySymbol: Record<string, number> = {
      HYPE: 18,
      KNTQ: 18,
      USDC: 6,
      kHYPE: 18,
      UBTC: 8,
      wNVDAx: 18,
      EQSPCX: 8,
      wSPYx: 18,
      EQTSLA: 8,
      wQQQx: 18,
      XAUt0: 6,
      EQAAPL: 8,
      EQAMZN: 8,
      EQGOOG: 8,
      EQMETA: 8,
      EQMSFT: 8,
      EQMU: 8,
      UETH: 18,
      EQNVDA: 8,
      EQANT: 8,
      EQSPY: 8,
      EQQQQ: 8,
    };

    for (const asset of HARD_ASSET_CATALOG) {
      expect(getAddress(asset.address)).toBe(asset.address);
      expect(asset.decimals).toBe(decimalsBySymbol[asset.symbol]);
      expect(asset.dividendDefault).toBe(true);
      expect(asset.directQuoteDefault).toBe(asset.tier !== 3);
      expect(asset.accentColor).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
  });

  it('defines calibrated 108ms Elysium indexing and freshness thresholds', () => {
    expect(ELYSIUM_108MS_DEFAULTS).toEqual({
      blockTimeMs: 108,
      batchSize: 500n,
      maxLogsPerQuery: 10_000,
      pollIntervalMs: 1_500,
      reorgDepth: 1_024,
      confirmations: 50,
      freshness: {
        syncingAbove: 30,
        delayedAbove: 150,
        staleAbove: 600,
      },
    });
  });
});
