import {
  ELYSIUM_ADDRESSES,
  ELYSIUM_V3_WHYPE_USDC_500,
  POOL_MANAGER_ABI,
  computeV4PoolLiquiditySlot,
  computeV4PoolStateSlot,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  keccak256,
  zeroAddress,
} from 'viem';
import { formatDecimalFromBigInt, normalizeDecimalString } from './candles.js';
import type { MulticallClient } from './multicall.js';

const Q192 = 1n << 192n;
const WHYPE_USDC_DECIMAL_SHIFT = 10n ** 12n; // WHYPE (18 dec) - USDC (6 dec) = 12
const DEFAULT_USD_PRECISION = 6;
const HYPE_USD_PARSE_SCALE = 12;
const HYPE_USD_PARSE_FACTOR = 10n ** BigInt(HYPE_USD_PARSE_SCALE);
const MASK_160 = (1n << 160n) - 1n;
const MASK_128 = (1n << 128n) - 1n;

export interface V4QuotePricePoolSpec {
  readonly asset: Address;
  readonly decimals: number;
  readonly fee: number;
  readonly tickSpacing: number;
}

/** Live hookless native `HYPE / quoteAsset` Uniswap V4 pools on Elysium 99901 used to derive USD prices. */
export const LIVE_V4_QUOTE_PRICE_POOLS: readonly V4QuotePricePoolSpec[] = [
  { asset: ELYSIUM_ADDRESSES.KHYPE, decimals: 18, fee: 100, tickSpacing: 1 },
  { asset: ELYSIUM_ADDRESSES.KNTQ, decimals: 18, fee: 3_000, tickSpacing: 60 },
  { asset: ELYSIUM_ADDRESSES.UBTC, decimals: 8, fee: 3_000, tickSpacing: 60 },
  { asset: ELYSIUM_ADDRESSES.WNVDAX, decimals: 18, fee: 3_000, tickSpacing: 60 },
  { asset: ELYSIUM_ADDRESSES.EQSPCX, decimals: 8, fee: 3_000, tickSpacing: 60 },
  { asset: ELYSIUM_ADDRESSES.WSPYX, decimals: 18, fee: 3_000, tickSpacing: 60 },
  { asset: ELYSIUM_ADDRESSES.EQTSLA, decimals: 8, fee: 3_000, tickSpacing: 60 },
  { asset: ELYSIUM_ADDRESSES.WQQQX, decimals: 18, fee: 3_000, tickSpacing: 60 },
] as const;

export interface LiveQuoteUsdSnapshot {
  readonly hypeUsdPrice: string;
  readonly asOf: number;
  readonly quoteUsdPrices: Readonly<Record<Address, string>>;
}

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

function parsePositiveDecimalToScaled(value: string, scaleDecimals: number): bigint | null {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const [intPart = '0', fracPart = ''] = trimmed.split('.');
  const paddedFrac = fracPart.slice(0, scaleDecimals).padEnd(scaleDecimals, '0');
  const combined = BigInt(intPart) * 10n ** BigInt(scaleDecimals) + BigInt(paddedFrac || '0');
  return combined > 0n ? combined : null;
}

/**
 * Derives exact `<asset>/USD` from a hookless native `HYPE / <asset>` Uniswap V4 pool `sqrtPriceX96`
 * (`currency0 = address(0)` 18-dec HYPE, `currency1 = asset`) multiplied by live `HYPE/USD`.
 */
export function deriveQuoteUsdFromV4HypeSqrtPriceX96(params: {
  readonly sqrtPriceX96: bigint;
  readonly hypeUsdPrice: string;
  readonly assetDecimals: number;
  readonly precision?: number;
}): string | null {
  if (params.sqrtPriceX96 <= 0n || params.assetDecimals < 0 || params.assetDecimals > 18) {
    return null;
  }
  const hypeUsdScaled = parsePositiveDecimalToScaled(params.hypeUsdPrice, HYPE_USD_PARSE_SCALE);
  if (hypeUsdScaled === null) {
    return null;
  }
  const spSq = params.sqrtPriceX96 * params.sqrtPriceX96;
  if (spSq <= 0n) {
    return null;
  }

  const precision = params.precision ?? DEFAULT_USD_PRECISION;
  const scale = 10n ** BigInt(precision);
  const decShift = 10n ** BigInt(18 - params.assetDecimals);
  const numerator = hypeUsdScaled * Q192 * scale;
  const denominator = spSq * decShift * HYPE_USD_PARSE_FACTOR;
  if (denominator <= 0n) {
    return null;
  }

  const scaledUsd = numerator / denominator;
  if (scaledUsd <= 0n) {
    return null;
  }
  return normalizeDecimalString(formatDecimalFromBigInt(scaledUsd, precision, precision));
}

export interface ReadLiveQuoteUsdOptions extends ReadLiveHypeUsdOptions {
  readonly poolManager?: Address;
  readonly v4Pools?: readonly V4QuotePricePoolSpec[];
}

/**
 * Reads live `HYPE/USD` from WHYPE/USDC V3 and derives live USD prices for every liquid hookless
 * `HYPE / <asset>` Uniswap V4 quote pool via `PoolManager.extsload`. Zero-liquidity or unreachable
 * pools are omitted rather than guessed.
 */
export async function readLiveQuoteUsdPrices(
  rpc: { call?: MulticallClient['call'] },
  options: ReadLiveQuoteUsdOptions = {},
): Promise<LiveQuoteUsdSnapshot | null> {
  if (!rpc.call) {
    return null;
  }
  const hypeQuote = await readLiveHypeUsdPrice(rpc, options);
  if (!hypeQuote) {
    return null;
  }

  const whype = getAddress(options.whype ?? ELYSIUM_ADDRESSES.WHYPE);
  const usdc = getAddress(options.usdc ?? ELYSIUM_ADDRESSES.USDC);
  const poolManager = getAddress(options.poolManager ?? ELYSIUM_ADDRESSES.PoolManager);
  const v4Pools = options.v4Pools ?? LIVE_V4_QUOTE_PRICE_POOLS;

  const quoteUsdPrices: Record<Address, string> = {
    [zeroAddress]: hypeQuote.priceUsd,
    [whype]: hypeQuote.priceUsd,
    [usdc]: '1',
  };

  await Promise.all(
    v4Pools.map(async (spec) => {
      try {
        const asset = getAddress(spec.asset);
        const poolId = keccak256(
          encodeAbiParameters(
            [
              { type: 'address' },
              { type: 'address' },
              { type: 'uint24' },
              { type: 'int24' },
              { type: 'address' },
            ],
            [zeroAddress, asset, spec.fee, spec.tickSpacing, zeroAddress],
          ),
        );
        const stateSlot = computeV4PoolStateSlot(poolId);
        const liqSlot = computeV4PoolLiquiditySlot(poolId);

        const [s0Res, liqRes] = await Promise.all([
          rpc.call!({
            to: poolManager,
            data: encodeFunctionData({
              abi: POOL_MANAGER_ABI,
              functionName: 'extsload',
              args: [stateSlot],
            }),
          }),
          rpc.call!({
            to: poolManager,
            data: encodeFunctionData({
              abi: POOL_MANAGER_ABI,
              functionName: 'extsload',
              args: [liqSlot],
            }),
          }),
        ]);

        if (!s0Res.data || s0Res.data === '0x' || !liqRes.data || liqRes.data === '0x') {
          return;
        }

        const slot0Word = BigInt(s0Res.data);
        const liqWord = BigInt(liqRes.data);
        const sqrtPriceX96 = slot0Word & MASK_160;
        const liquidity = liqWord & MASK_128;
        if (sqrtPriceX96 <= 0n || liquidity <= 0n) {
          return;
        }

        const assetUsd = deriveQuoteUsdFromV4HypeSqrtPriceX96({
          sqrtPriceX96,
          hypeUsdPrice: hypeQuote.priceUsd,
          assetDecimals: spec.decimals,
        });
        if (assetUsd) {
          quoteUsdPrices[asset] = assetUsd;
        }
      } catch {
        // Omit unreachable pool; never fabricate a fallback price.
      }
    }),
  );

  return {
    hypeUsdPrice: hypeQuote.priceUsd,
    asOf: hypeQuote.asOf,
    quoteUsdPrices,
  };
}
