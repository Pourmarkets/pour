import { ELYSIUM_ADDRESSES, ELYSIUM_V3_WHYPE_USDC_500 } from '@pour/shared';
import { encodeAbiParameters, getAddress } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { deriveHypeUsdFromV3SqrtPriceX96, readLiveHypeUsdPrice } from '../price.js';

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
});
