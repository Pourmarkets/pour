import { encodeAbiParameters, keccak256, toHex } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  V4_CORE_COMMIT,
  V4_POOLS_MAPPING_SLOT,
  V4_POOL_LIQUIDITY_OFFSET,
  computeV4PoolLiquiditySlot,
  computeV4PoolStateSlot,
  decodeV4Liquidity,
  decodeV4SqrtPriceX96,
} from '../v4.js';

describe('Uniswap V4 PoolManager storage helpers', () => {
  it('matches StateLibrary.POOLS_SLOT (slot 6) and LIQUIDITY_OFFSET (+3) for pinned v4-core commit', () => {
    expect(V4_CORE_COMMIT).toMatch(/^[0-9a-f]{40}$/);
    expect(V4_POOLS_MAPPING_SLOT).toBe(6n);
    expect(V4_POOL_LIQUIDITY_OFFSET).toBe(3n);

    const poolId = '0xb3032695ffb0a66e6342876dd2386835471466cb2bb70f341947d98a69e265cc' as const;
    const expectedStateSlot = keccak256(
      encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [poolId, 6n]),
    );
    const expectedLiquiditySlot = toHex(BigInt(expectedStateSlot) + 3n, { size: 32 });

    expect(computeV4PoolStateSlot(poolId)).toBe(expectedStateSlot);
    expect(computeV4PoolLiquiditySlot(poolId)).toBe(expectedLiquiditySlot);
  });

  it('decodes packed sqrtPriceX96 (lower 160 bits) and liquidity (lower 128 bits)', () => {
    const sqrtPriceX96 = (1n << 96n) * 3n + 42n;
    const packedSlot0 = toHex((0xdeadbeefn << 160n) | sqrtPriceX96, { size: 32 });
    expect(decodeV4SqrtPriceX96(packedSlot0)).toBe(sqrtPriceX96);

    const liquidity = 123_456_789_012_345_678_901n;
    const packedLiq = toHex((0xcafebaben << 128n) | liquidity, { size: 32 });
    expect(decodeV4Liquidity(packedLiq)).toBe(liquidity);
  });
});
