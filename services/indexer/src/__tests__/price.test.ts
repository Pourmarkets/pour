import {
  ELYSIUM_ADDRESSES,
  ELYSIUM_V3_WHYPE_USDC_500,
  computeV4PoolLiquiditySlot,
  computeV4PoolStateSlot,
} from '@pour/shared';
import { encodeAbiParameters, getAddress, keccak256, toHex, zeroAddress } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import {
  deriveHypeUsdFromV3SqrtPriceX96,
  deriveQuoteUsdFromV4HypeSqrtPriceX96,
  readLiveHypeUsdPrice,
  readLiveQuoteUsdPrices,
} from '../price.js';

describe('WHYPE/USDC V3 pool live price service', () => {
  it('converts a known Elysium WHYPE/USDC sqrtPriceX96 (token0=USDC, token1=WHYPE) to exact HYPE/USD', () => {
    // Live Elysium WHYPE/USDC fee-500 pool snapshot: sqrtPriceX96 = 10090385124232359887436640046363162
    const liveSqrtPrice = 10090385124232359887436640046363162n;
    const usd = deriveHypeUsdFromV3SqrtPriceX96({
      sqrtPriceX96: liveSqrtPrice,
      token0: ELYSIUM_ADDRESSES.USDC,
      token1: ELYSIUM_ADDRESSES.WHYPE,
    });
    expect(usd).toBe('61.651504');

    // Audit-era snapshot (~63.985378 USDC per WHYPE): sqrtPriceX96 ≈ 9904642117235771300462332620400000
    const auditSqrtPrice = 9904642117235771300462332620400000n;
    const auditUsd = Number(
      deriveHypeUsdFromV3SqrtPriceX96({
        sqrtPriceX96: auditSqrtPrice,
        token0: ELYSIUM_ADDRESSES.USDC,
        token1: ELYSIUM_ADDRESSES.WHYPE,
      }),
    );
    expect(auditUsd).toBeGreaterThan(63.98);
    expect(auditUsd).toBeLessThan(63.99);
  });

  it('handles reversed token0=WHYPE, token1=USDC ordering accurately', () => {
    // When token0 = WHYPE (18) and token1 = USDC (6), price_raw = 64 * 10^6 / 10^18 = 64 * 10^-12
    // sqrtPriceX96 = sqrt(64 * 10^-12) * 2^96 = 8 * 10^-6 * 2^96
    const sqrtPriceX96 = (8n * (1n << 96n)) / 1_000_000n;
    const usd = deriveHypeUsdFromV3SqrtPriceX96({
      sqrtPriceX96,
      token0: ELYSIUM_ADDRESSES.WHYPE,
      token1: ELYSIUM_ADDRESSES.USDC,
    });
    expect(Number(usd)).toBeCloseTo(64, 4);
  });

  it('reads slot0 and liquidity from WHYPE/USDC V3 pool and returns null on zero liquidity or RPC failure', async () => {
    const slot0Data = encodeAbiParameters(
      [
        { type: 'uint160' },
        { type: 'int24' },
        { type: 'uint16' },
        { type: 'uint16' },
        { type: 'uint16' },
        { type: 'uint8' },
        { type: 'bool' },
      ],
      [10090385124232359887436640046363162n, 235106, 2296, 3600, 3600, 0, true],
    );
    const liqData = encodeAbiParameters([{ type: 'uint128' }], [9_510_731_107_615_880n]);
    const zeroLiqData = encodeAbiParameters([{ type: 'uint128' }], [0n]);

    const call = vi.fn(({ to, data }: { to: `0x${string}`; data: `0x${string}` }) => {
      expect(getAddress(to)).toBe(ELYSIUM_V3_WHYPE_USDC_500);
      if (data.startsWith('0x3850c7bd')) return Promise.resolve({ data: slot0Data });
      if (data.startsWith('0x1a686502')) return Promise.resolve({ data: liqData });
      return Promise.resolve({ data: '0x' as const });
    });

    const quote = await readLiveHypeUsdPrice({ call }, { nowSeconds: () => 1_797_420_000 });
    expect(quote).not.toBeNull();
    expect(quote?.priceUsd).toBe('61.651504');
    expect(quote?.asOf).toBe(1_797_420_000);
    expect(quote?.liquidity).toBe(9_510_731_107_615_880n);

    // Zero liquidity pool -> null (unknown)
    const emptyCall = vi.fn(({ data }: { data: `0x${string}` }) =>
      Promise.resolve(data.startsWith('0x3850c7bd') ? { data: slot0Data } : { data: zeroLiqData }),
    );
    await expect(readLiveHypeUsdPrice({ call: emptyCall })).resolves.toBeNull();

    // Unreachable RPC -> null (never falls back to 25)
    const failingCall = vi.fn(() => {
      return Promise.reject(new Error('RPC timeout'));
    });
    await expect(readLiveHypeUsdPrice({ call: failingCall })).resolves.toBeNull();
  });

  it('derives exact USD prices from hookless V4 HYPE/<asset> sqrtPriceX96 across 18-dec and 8-dec quotes', () => {
    // kHYPE (18 dec): 1 HYPE = 1 kHYPE -> sqrtPriceX96 = 2^96 -> kHYPE USD == HYPE USD
    const q96 = 1n << 96n;
    expect(
      deriveQuoteUsdFromV4HypeSqrtPriceX96({
        sqrtPriceX96: q96,
        hypeUsdPrice: '66.3181',
        assetDecimals: 18,
      }),
    ).toBe('66.3181');

    // UBTC (8 dec): 1 HYPE = 0.001 BTC -> raw(UBTC)/raw(HYPE) = 1e-13 -> sqrtPriceX96 = sqrt(1e-13) * 2^96
    // Choose exact ratio: raw = 10^-14 -> 1 HYPE = 0.0001 BTC -> sqrt = 10^-7 -> BTC USD = HYPE/USD * 10,000
    const ubtcSqrt = q96 / 10_000_000n;
    const ubtcUsd = Number(
      deriveQuoteUsdFromV4HypeSqrtPriceX96({
        sqrtPriceX96: ubtcSqrt,
        hypeUsdPrice: '60',
        assetDecimals: 8,
      }),
    );
    expect(ubtcUsd).toBeGreaterThan(599_999);
    expect(ubtcUsd).toBeLessThan(600_001);
  });

  it('reads live multi-quote USD prices from V3 WHYPE/USDC + V4 PoolManager extsload and omits zero-liquidity pools', async () => {
    const slot0Data = encodeAbiParameters(
      [
        { type: 'uint160' },
        { type: 'int24' },
        { type: 'uint16' },
        { type: 'uint16' },
        { type: 'uint16' },
        { type: 'uint8' },
        { type: 'bool' },
      ],
      [10090385124232359887436640046363162n, 235106, 2296, 3600, 3600, 0, true],
    );
    const liqData = encodeAbiParameters([{ type: 'uint128' }], [9_510_731_107_615_880n]);
    const khypePoolId = keccak256(
      encodeAbiParameters(
        [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }],
        [zeroAddress, ELYSIUM_ADDRESSES.KHYPE, 100, 1, zeroAddress],
      ),
    );
    const khypeStateSlot = computeV4PoolStateSlot(khypePoolId);
    const khypeLiqSlot = computeV4PoolLiquiditySlot(khypePoolId);
    const q96 = 1n << 96n;

    const call = vi.fn(({ to, data }: { to: `0x${string}`; data: `0x${string}` }) => {
      const target = getAddress(to);
      if (target === ELYSIUM_V3_WHYPE_USDC_500) {
        if (data.startsWith('0x3850c7bd')) return Promise.resolve({ data: slot0Data });
        if (data.startsWith('0x1a686502')) return Promise.resolve({ data: liqData });
      }
      if (target === ELYSIUM_ADDRESSES.PoolManager) {
        const slotArg = `0x${data.slice(-64)}`.toLowerCase();
        if (slotArg === khypeStateSlot.toLowerCase()) {
          return Promise.resolve({ data: toHex(q96, { size: 32 }) });
        }
        if (slotArg === khypeLiqSlot.toLowerCase()) {
          return Promise.resolve({ data: toHex(500_000n, { size: 32 }) });
        }
        return Promise.resolve({ data: toHex(0n, { size: 32 }) });
      }
      return Promise.resolve({ data: '0x' as const });
    });

    const snapshot = await readLiveQuoteUsdPrices({ call }, { nowSeconds: () => 1_797_420_000 });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.hypeUsdPrice).toBe('61.651504');
    expect(snapshot?.quoteUsdPrices[zeroAddress]).toBe('61.651504');
    expect(snapshot?.quoteUsdPrices[ELYSIUM_ADDRESSES.USDC]).toBe('1');
    expect(snapshot?.quoteUsdPrices[ELYSIUM_ADDRESSES.KHYPE]).toBe('61.651504');
    // Unpopulated V4 pools with zero liquidity must be omitted, never guessed.
    expect(snapshot?.quoteUsdPrices[ELYSIUM_ADDRESSES.UBTC]).toBeUndefined();
  });
});
