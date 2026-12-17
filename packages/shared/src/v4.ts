import { type Hex, encodeAbiParameters, keccak256, toHex } from 'viem';

/**
 * Exact `contracts/lib/v4-core` commit whose `PoolManager` / `StateLibrary` storage layout
 * matches the slot constants below (`StateLibrary.POOLS_SLOT` and `StateLibrary.LIQUIDITY_OFFSET`).
 */
export const V4_CORE_COMMIT = 'e50237c43811bd9b526eff40f26772152a42daba' as const;

/** Storage slot of `mapping(PoolId => Pool.State) internal _pools` in Uniswap V4 `PoolManager`. */
export const V4_POOLS_MAPPING_SLOT = 6n;

/** Word offset of `uint128 liquidity` inside `Pool.State` (`StateLibrary.LIQUIDITY_OFFSET`). */
export const V4_POOL_LIQUIDITY_OFFSET = 3n;

const MASK_160 = (1n << 160n) - 1n;
const MASK_128 = (1n << 128n) - 1n;

/** Computes the Uniswap V4 `PoolManager._pools[poolId].slot0` storage slot for `extsload`. */
export function computeV4PoolStateSlot(poolId: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'uint256' }],
      [poolId, V4_POOLS_MAPPING_SLOT],
    ),
  );
}

/** Computes the Uniswap V4 `PoolManager._pools[poolId].liquidity` storage slot for `extsload`. */
export function computeV4PoolLiquiditySlot(poolId: Hex): Hex {
  const stateSlot = computeV4PoolStateSlot(poolId);
  return toHex(BigInt(stateSlot) + V4_POOL_LIQUIDITY_OFFSET, { size: 32 });
}

/** Extracts `sqrtPriceX96` (lower 160 bits) from a packed Uniswap V4 `slot0` storage word. */
export function decodeV4SqrtPriceX96(slot0Word: Hex): bigint {
  return BigInt(slot0Word) & MASK_160;
}

/** Extracts `liquidity` (lower 128 bits) from a Uniswap V4 `Pool.State` liquidity storage word. */
export function decodeV4Liquidity(liquidityWord: Hex): bigint {
  return BigInt(liquidityWord) & MASK_128;
}
