import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { getAddress, keccak256, parseEther, encodeAbiParameters, zeroAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  POOL_TICK_SPACING,
  applySlippageMinOut,
  computePoolId,
  computeV4PoolStateSlot,
  decodeV4SqrtPriceX96,
  derivePoolKey,
  estimateBuyMemeOut,
  estimateSellQuoteOut,
  quoteFromSqrtPriceX96,
  resolveV3FeeTier,
} from '@/lib/pool';

describe('Solidity-parity PoolKey & quoting helpers', () => {
  const launchHook = getAddress('0x5555000000000000000000000000000000000088');
  const lowToken = getAddress('0x100000000000000000000000000000000000901d');
  const highToken = getAddress('0xf00000000000000000000000000000000000901d');

  it('derives native-HYPE PoolKey matching LaunchFactory.sol (currency0 = zeroAddress)', () => {
    const derived = derivePoolKey({
      tokenAddress: lowToken,
      quoteAsset: zeroAddress,
      launchHook,
    });

    expect(derived.tokenIsCurrency0).toBe(false);
    expect(derived.poolKey).toEqual({
      currency0: zeroAddress,
      currency1: lowToken,
      fee: 0,
      tickSpacing: POOL_TICK_SPACING,
      hooks: launchHook,
    });

    const expectedPoolId = keccak256(
      encodeAbiParameters(
        [
          { type: 'address' },
          { type: 'address' },
          { type: 'uint24' },
          { type: 'int24' },
          { type: 'address' },
        ],
        [zeroAddress, lowToken, 0, 200, launchHook],
      ),
    );
    expect(derived.poolId).toBe(expectedPoolId);
    expect(computePoolId(derived.poolKey)).toBe(expectedPoolId);
  });

  it('sorts ERC-20 quote PoolKey identically to Solidity uint160 comparison (token < quoteAsset)', () => {
    const usdc = getAddress(ELYSIUM_ADDRESSES.USDC); // 0xb47c...
    const lowDerived = derivePoolKey({
      tokenAddress: lowToken,
      quoteAsset: usdc,
      launchHook,
    });
    expect(lowDerived.tokenIsCurrency0).toBe(true);
    expect(lowDerived.poolKey.currency0).toBe(lowToken);
    expect(lowDerived.poolKey.currency1).toBe(usdc);

    const highDerived = derivePoolKey({
      tokenAddress: highToken,
      quoteAsset: usdc,
      launchHook,
    });
    expect(highDerived.tokenIsCurrency0).toBe(false);
    expect(highDerived.poolKey.currency0).toBe(usdc);
    expect(highDerived.poolKey.currency1).toBe(highToken);
  });

  it('resolves exact V3 fee tiers from DeployPour.s.sol canonical Elysium config', () => {
    expect(resolveV3FeeTier(zeroAddress)).toBe(0);
    expect(resolveV3FeeTier(ELYSIUM_ADDRESSES.WHYPE)).toBe(0);
    expect(resolveV3FeeTier(ELYSIUM_ADDRESSES.USDC)).toBe(500);
    expect(resolveV3FeeTier(ELYSIUM_ADDRESSES.KHYPE)).toBe(500);
    expect(resolveV3FeeTier(ELYSIUM_ADDRESSES.UBTC)).toBe(3000);
    expect(resolveV3FeeTier(ELYSIUM_ADDRESSES.EQSPCX)).toBe(3000);
  });

  it('computes V4 slot0 storage key, decodes sqrtPriceX96, and applies >= 1n slippage floor', () => {
    const poolId = `0x${'11'.repeat(32)}` as const;
    const slot = computeV4PoolStateSlot(poolId);
    expect(slot).toMatch(/^0x[0-9a-f]{64}$/);

    const sqrtPriceX96 = 1n << 96n;
    const packed = `0x${'ff'.repeat(24)}${sqrtPriceX96.toString(16).padStart(40, '0')}` as const;
    expect(decodeV4SqrtPriceX96(packed)).toBe(sqrtPriceX96);

    const out = quoteFromSqrtPriceX96({
      amountIn: parseEther('1'),
      sqrtPriceX96,
      zeroForOne: true,
      feeBps: 200n,
    });
    expect(out).toBe(parseEther('0.98'));

    expect(applySlippageMinOut(1_000n, 100)).toBe(990n);
    expect(applySlippageMinOut(1n, 500)).toBe(1n);
    expect(applySlippageMinOut(0n, 100)).toBe(1n);

    expect(
      estimateBuyMemeOut({
        hypeInWei: parseEther('1'),
        priceUsd: '0.005',
        hypeUsd: 25,
        feeBps: 200,
      }),
    ).toBe(parseEther('4900'));

    expect(
      estimateSellQuoteOut({
        memeInWei: parseEther('5000'),
        priceUsd: '0.005',
        quoteUsd: 25,
        quoteDecimals: 18,
        feeBps: 200,
      }),
    ).toBe(parseEther('0.98'));
  });
});
