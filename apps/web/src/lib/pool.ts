import { type CanonicalStats, ELYSIUM_ADDRESSES, HARD_ASSET_CATALOG } from '@pour/shared';
import {
  type Address,
  type Hex,
  encodeAbiParameters,
  formatUnits,
  getAddress,
  keccak256,
  zeroAddress,
} from 'viem';

export const POOL_TICK_SPACING = 200;
export const POOL_SWAP_FEE = 0;

const Q192 = 1n << 192n;
const POOLS_MAPPING_SLOT = 6n;
const MASK_160 = (1n << 160n) - 1n;

export const MONTRA_REGISTRY_ABI = [
  {
    type: 'function',
    name: 'isRegistered',
    inputs: [{ name: 'token', type: 'address' }],
    outputs: [{ name: '', type: 'bool' }],
    stateMutability: 'view',
  },
] as const;

export interface V4PoolKey {
  readonly currency0: Address;
  readonly currency1: Address;
  readonly fee: number;
  readonly tickSpacing: number;
  readonly hooks: Address;
}

export interface DerivedPoolInfo {
  readonly poolKey: V4PoolKey;
  readonly poolId: Hex;
  readonly tokenIsCurrency0: boolean;
}

const V3_FEE_TIER_BY_ASSET = new Map<string, number>([
  [ELYSIUM_ADDRESSES.HYPE.toLowerCase(), 0],
  [ELYSIUM_ADDRESSES.WHYPE.toLowerCase(), 0],
  [ELYSIUM_ADDRESSES.USDC.toLowerCase(), 500],
  [ELYSIUM_ADDRESSES.KHYPE.toLowerCase(), 500],
  [ELYSIUM_ADDRESSES.UBTC.toLowerCase(), 3_000],
  [ELYSIUM_ADDRESSES.WNVDAX.toLowerCase(), 3_000],
  [ELYSIUM_ADDRESSES.EQSPCX.toLowerCase(), 3_000],
  [ELYSIUM_ADDRESSES.WSPYX.toLowerCase(), 3_000],
  [ELYSIUM_ADDRESSES.EQTSLA.toLowerCase(), 3_000],
  [ELYSIUM_ADDRESSES.WQQQX.toLowerCase(), 3_000],
]);

/** Computes `PoolIdLibrary.toId(PoolKey)` = `keccak256(abi.encode(poolKey))`. */
export function computePoolId(poolKey: V4PoolKey): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: 'address' },
        { type: 'address' },
        { type: 'uint24' },
        { type: 'int24' },
        { type: 'address' },
      ],
      [
        getAddress(poolKey.currency0),
        getAddress(poolKey.currency1),
        poolKey.fee,
        poolKey.tickSpacing,
        getAddress(poolKey.hooks),
      ],
    ),
  );
}

/** Derives canonical Uniswap V4 `PoolKey` and `PoolId` matching `LaunchFactory.launch` verbatim. */
export function derivePoolKey(params: {
  readonly tokenAddress: Address;
  readonly quoteAsset: Address;
  readonly launchHook: Address;
}): DerivedPoolInfo {
  const token = getAddress(params.tokenAddress);
  const quote = getAddress(params.quoteAsset);
  const hooks = getAddress(params.launchHook);
  const tokenIsCurrency0 = BigInt(token) < BigInt(quote);

  const poolKey: V4PoolKey = {
    currency0: tokenIsCurrency0 ? token : quote,
    currency1: tokenIsCurrency0 ? quote : token,
    fee: POOL_SWAP_FEE,
    tickSpacing: POOL_TICK_SPACING,
    hooks,
  };

  return {
    poolKey,
    poolId: computePoolId(poolKey),
    tokenIsCurrency0,
  };
}

export const DEFAULT_HYPE_USD_FALLBACK = 25;

const ASSET_DECIMALS_BY_ADDRESS = new Map<string, number>(
  HARD_ASSET_CATALOG.map((asset) => [asset.address.toLowerCase(), asset.decimals]),
);

/** Resolves asset decimals (`6` for USDC, `8` for UBTC/EQSPCX/EQTSLA, `18` default) from `HARD_ASSET_CATALOG`. */
export function getAssetDecimals(assetAddress: string): number {
  const normalized = assetAddress.trim().toLowerCase();
  if (normalized === zeroAddress) {
    return 18;
  }
  return ASSET_DECIMALS_BY_ADDRESS.get(normalized) ?? 18;
}

/** Derives spot HYPE USD price from canonical `/v1/stats` (`dailyPotUsd / dailyPotHype`), falling back to `25`. */
export function deriveHypeUsdPrice(
  stats: Pick<CanonicalStats, 'dailyPotUsd' | 'dailyPotHype'> | null | undefined,
): number {
  if (!stats) {
    return DEFAULT_HYPE_USD_FALLBACK;
  }
  const potUsd = Number(stats.dailyPotUsd);
  if (!Number.isFinite(potUsd) || potUsd <= 0) {
    return DEFAULT_HYPE_USD_FALLBACK;
  }
  try {
    const potHypeWei = BigInt(stats.dailyPotHype.trim());
    if (potHypeWei <= 0n) {
      return DEFAULT_HYPE_USD_FALLBACK;
    }
    const potHype = Number(formatUnits(potHypeWei, 18));
    if (!Number.isFinite(potHype) || potHype <= 0) {
      return DEFAULT_HYPE_USD_FALLBACK;
    }
    const derived = potUsd / potHype;
    return Number.isFinite(derived) && derived > 0 ? derived : DEFAULT_HYPE_USD_FALLBACK;
  } catch {
    return DEFAULT_HYPE_USD_FALLBACK;
  }
}

/** Resolves the Uniswap V3 routing fee tier matching `DeployPour.s.sol` canonical Elysium asset configs. */
export function resolveV3FeeTier(quoteAsset: Address | string): number {
  const normalized = getAddress(quoteAsset).toLowerCase();
  if (normalized === zeroAddress) {
    return 0;
  }
  return V3_FEE_TIER_BY_ASSET.get(normalized) ?? 3_000;
}

/** Computes the Uniswap V4 `PoolManager._pools[poolId].slot0` storage slot for `extsload`. */
export function computeV4PoolStateSlot(poolId: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'uint256' }],
      [poolId, POOLS_MAPPING_SLOT],
    ),
  );
}

/** Extracts `sqrtPriceX96` (lower 160 bits) from a packed Uniswap V4 `slot0` word. */
export function decodeV4SqrtPriceX96(slot0Word: Hex): bigint {
  return BigInt(slot0Word) & MASK_160;
}

/** Quotes exact output from Uniswap V4 `sqrtPriceX96` after POUR swap fee deduction. */
export function quoteFromSqrtPriceX96(params: {
  readonly amountIn: bigint;
  readonly sqrtPriceX96: bigint;
  readonly zeroForOne: boolean;
  readonly feeBps: bigint;
}): bigint {
  if (params.amountIn <= 0n || params.sqrtPriceX96 <= 0n) return 0n;
  if (params.feeBps < 0n || params.feeBps >= 10_000n) return 0n;

  const netIn = (params.amountIn * (10_000n - params.feeBps)) / 10_000n;
  if (netIn <= 0n) return 0n;

  const priceX192 = params.sqrtPriceX96 * params.sqrtPriceX96;
  if (priceX192 === 0n) return 0n;

  if (params.zeroForOne) {
    return (netIn * priceX192) / Q192;
  }
  return (netIn * Q192) / priceX192;
}

/** Estimates token output from native HYPE input using spot USD pricing (18-dec meme output). */
export function estimateBuyMemeOut(params: {
  readonly hypeInWei: bigint;
  readonly priceUsd: string;
  readonly hypeUsd: number;
  readonly feeBps: number;
}): bigint {
  if (params.hypeInWei <= 0n || params.hypeUsd <= 0) return 0n;
  const price = Number(params.priceUsd);
  if (!Number.isFinite(price) || price <= 0) return 0n;

  const netBps = BigInt(Math.max(0, 10_000 - params.feeBps));
  const netHypeWei = (params.hypeInWei * netBps) / 10_000n;
  const scale = 1_000_000n;
  const rateScaled = BigInt(Math.max(1, Math.round((params.hypeUsd / price) * Number(scale))));
  return (netHypeWei * rateScaled) / scale;
}

/** Estimates quote/HYPE output from meme token input using spot USD pricing. */
export function estimateSellQuoteOut(params: {
  readonly memeInWei: bigint;
  readonly priceUsd: string;
  readonly quoteUsd: number;
  readonly quoteDecimals: number;
  readonly feeBps: number;
}): bigint {
  if (params.memeInWei <= 0n || params.quoteUsd <= 0) return 0n;
  const price = Number(params.priceUsd);
  if (!Number.isFinite(price) || price <= 0) return 0n;

  const netBps = BigInt(Math.max(0, 10_000 - params.feeBps));
  const netMemeWei = (params.memeInWei * netBps) / 10_000n;
  const scale = 1_000_000_000_000n;
  const rateScaled = BigInt(Math.max(1, Math.round((price / params.quoteUsd) * Number(scale))));
  const out18 = (netMemeWei * rateScaled) / scale;

  if (params.quoteDecimals === 18) {
    return out18;
  }
  if (params.quoteDecimals < 18) {
    return out18 / 10n ** BigInt(18 - params.quoteDecimals);
  }
  return out18 * 10n ** BigInt(params.quoteDecimals - 18);
}

/** Applies slippage tolerance and enforces `ZapRouter` strictly non-zero `minOut >= 1n` requirement. */
export function applySlippageMinOut(estimatedOut: bigint, slippageBps: number): bigint {
  if (estimatedOut <= 1n) {
    return 1n;
  }
  const clampedSlippage = Math.min(5_000, Math.max(0, Math.round(slippageBps)));
  const minOut = (estimatedOut * BigInt(10_000 - clampedSlippage)) / 10_000n;
  return minOut > 0n ? minOut : 1n;
}
