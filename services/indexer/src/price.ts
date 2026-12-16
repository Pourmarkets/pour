import { ELYSIUM_ADDRESSES, ELYSIUM_V3_WHYPE_USDC_500 } from '@pour/shared';
import { type Address, type Hex, decodeFunctionResult, encodeFunctionData, getAddress } from 'viem';
import { formatDecimalFromBigInt, normalizeDecimalString } from './candles.js';
import type { MulticallClient } from './multicall.js';

const Q192 = 1n << 192n;
const WHYPE_USDC_DECIMAL_SHIFT = 10n ** 12n; // WHYPE (18 dec) - USDC (6 dec) = 12
const DEFAULT_USD_PRECISION = 6;

export const WHYPE_USDC_V3_POOL = ELYSIUM_V3_WHYPE_USDC_500;

const UNISWAP_V3_POOL_PRICE_ABI = [
  {
    type: 'function',
    name: 'slot0',
    inputs: [],
    outputs: [
      { name: 'sqrtPriceX96', type: 'uint160' },
      { name: 'tick', type: 'int24' },
      { name: 'observationIndex', type: 'uint16' },
      { name: 'observationCardinality', type: 'uint16' },
      { name: 'observationCardinalityNext', type: 'uint16' },
      { name: 'feeProtocol', type: 'uint8' },
      { name: 'unlocked', type: 'bool' },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'liquidity',
    inputs: [],
    outputs: [{ name: '', type: 'uint128' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'token0',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'token1',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
    stateMutability: 'view',
  },
] as const;

export interface LiveHypeUsdQuote {
  readonly priceUsd: string;
  readonly asOf: number;
  readonly sqrtPriceX96: bigint;
  readonly liquidity: bigint;
}

/**
 * Converts a Uniswap V3 WHYPE/USDC `sqrtPriceX96` into exact human-unit HYPE/USD decimal string.
 * Handles either token ordering (`token0 = USDC, token1 = WHYPE` or `token0 = WHYPE, token1 = USDC`).
 */
export function deriveHypeUsdFromV3SqrtPriceX96(params: {
  readonly sqrtPriceX96: bigint;
  readonly token0?: Address;
  readonly token1?: Address;
  readonly whype?: Address;
  readonly usdc?: Address;
  readonly precision?: number;
}): string | null {
  if (params.sqrtPriceX96 <= 0n) {
    return null;
  }

  const whype = getAddress(params.whype ?? ELYSIUM_ADDRESSES.WHYPE);
  const usdc = getAddress(params.usdc ?? ELYSIUM_ADDRESSES.USDC);
  const [defaultToken0, defaultToken1] =
    BigInt(usdc) < BigInt(whype) ? [usdc, whype] : [whype, usdc];
  const token0 = getAddress(params.token0 ?? defaultToken0);
  const token1 = getAddress(params.token1 ?? defaultToken1);

  const precision = params.precision ?? DEFAULT_USD_PRECISION;
  const scale = 10n ** BigInt(precision);
  const spSq = params.sqrtPriceX96 * params.sqrtPriceX96;
  if (spSq <= 0n) {
    return null;
  }

  let scaledPrice: bigint;
  if (token0 === usdc && token1 === whype) {
    // raw(WHYPE)/raw(USDC) = spSq / 2^192 -> human USDC per WHYPE = (2^192 * 10^12) / spSq
    scaledPrice = (Q192 * WHYPE_USDC_DECIMAL_SHIFT * scale) / spSq;
  } else if (token0 === whype && token1 === usdc) {
    // raw(USDC)/raw(WHYPE) = spSq / 2^192 -> human USDC per WHYPE = (spSq * 10^12) / 2^192
    scaledPrice = (spSq * WHYPE_USDC_DECIMAL_SHIFT * scale) / Q192;
  } else {
    return null;
  }

  if (scaledPrice <= 0n) {
    return null;
  }

  return normalizeDecimalString(formatDecimalFromBigInt(scaledPrice, precision, precision));
}

export interface ReadLiveHypeUsdOptions {
  readonly pool?: Address;
  readonly whype?: Address;
  readonly usdc?: Address;
  readonly nowSeconds?: () => number;
}

const SLOT0_CALLDATA = encodeFunctionData({
  abi: UNISWAP_V3_POOL_PRICE_ABI,
  functionName: 'slot0',
});
const LIQUIDITY_CALLDATA = encodeFunctionData({
  abi: UNISWAP_V3_POOL_PRICE_ABI,
  functionName: 'liquidity',
});

/**
 * Reads live `slot0()` and `liquidity()` from the Elysium WHYPE/USDC V3 pool (fee 500)
 * and derives HYPE/USD with an observation timestamp. Returns `null` when the pool is
 * unreachable, uninitialized, or holds zero liquidity.
 */
export async function readLiveHypeUsdPrice(
  rpc: { call?: MulticallClient['call'] },
  options: ReadLiveHypeUsdOptions = {},
): Promise<LiveHypeUsdQuote | null> {
  if (!rpc.call) {
    return null;
  }

  const pool = getAddress(options.pool ?? WHYPE_USDC_V3_POOL);
  const whype = getAddress(options.whype ?? ELYSIUM_ADDRESSES.WHYPE);
  const usdc = getAddress(options.usdc ?? ELYSIUM_ADDRESSES.USDC);

  try {
    const [slot0Res, liqRes] = await Promise.all([
      rpc.call({ to: pool, data: SLOT0_CALLDATA }),
      rpc.call({ to: pool, data: LIQUIDITY_CALLDATA }),
    ]);

    if (!slot0Res.data || slot0Res.data === '0x' || !liqRes.data || liqRes.data === '0x') {
      return null;
    }

    const slot0 = decodeFunctionResult({
      abi: UNISWAP_V3_POOL_PRICE_ABI,
      functionName: 'slot0',
      data: slot0Res.data as Hex,
    });
    const liquidity = decodeFunctionResult({
      abi: UNISWAP_V3_POOL_PRICE_ABI,
      functionName: 'liquidity',
      data: liqRes.data as Hex,
    });

    const sqrtPriceX96 = slot0[0];
    if (sqrtPriceX96 <= 0n || liquidity <= 0n) {
      return null;
    }

    const priceUsd = deriveHypeUsdFromV3SqrtPriceX96({
      sqrtPriceX96,
      whype,
      usdc,
    });
    if (!priceUsd) {
      return null;
    }

    const asOf = Math.floor((options.nowSeconds ?? (() => Date.now() / 1000))());
    return { priceUsd, asOf, sqrtPriceX96, liquidity };
  } catch {
    return null;
  }
}
