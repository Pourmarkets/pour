import {
  ASSET_REGISTRY_ABI,
  ELYSIUM_ADDRESSES,
  LAUNCH_HOOK_ABI,
  POOL_MANAGER_ABI,
  createConcurrencyLimiter,
  withRetry,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  type PublicClient,
  encodeAbiParameters,
  getAddress,
  keccak256,
  zeroAddress,
} from 'viem';
import type { KeeperQuoteProvider } from './gateway.js';

const Q96 = 1n << 96n;
const Q192 = 1n << 192n;
const POOLS_MAPPING_SLOT = 6n; // Canonical Uniswap v4 PoolManager `mapping(PoolId => Pool.State) _pools`

const UNISWAP_V3_POOL_MIN_ABI = [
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
] as const;

/** Computes exact BigInt swap output from `sqrtPriceX96` (token1/token0 * 2^96) with zero float drift. */
export function quoteFromSqrtPriceX96(params: {
  readonly amountIn: bigint;
  readonly sqrtPriceX96: bigint;
  readonly zeroForOne: boolean;
  readonly feePips?: bigint;
}): bigint {
  if (params.amountIn <= 0n || params.sqrtPriceX96 <= 0n) return 0n;
  const feePips = params.feePips ?? 3_000n;
  if (feePips < 0n || feePips >= 1_000_000n) return 0n;

  const netIn = (params.amountIn * (1_000_000n - feePips)) / 1_000_000n;
  if (netIn <= 0n) return 0n;

  const priceX192 = params.sqrtPriceX96 * params.sqrtPriceX96;
  if (priceX192 === 0n) return 0n;

  if (params.zeroForOne) {
    return (netIn * priceX192) / Q192;
  }
  return (netIn * Q192) / priceX192;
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

/** Extracts `sqrtPriceX96` (lower 160 bits) from a packed Uniswap V4 `slot0` storage word. */
export function decodeV4SqrtPriceX96(slot0Word: Hex): bigint {
  const mask160 = (1n << 160n) - 1n;
  return BigInt(slot0Word) & mask160;
}

export interface OnChainQuoterOptions {
  readonly publicClient: PublicClient;
  readonly assetRegistry: Address;
  readonly launchHook: Address;
  readonly poolManager: Address;
  readonly whype?: Address;
}

/** On-chain Uniswap V3 (`AssetRegistry.getPairRoute` `slot0`) and V4 (`PoolManager.extsload`) spot quoter. */
export function createOnChainQuoteProvider(options: OnChainQuoterOptions): KeeperQuoteProvider {
  const readLimiter = createConcurrencyLimiter(3);
  const boundedRead = <T>(fn: () => Promise<T>): Promise<T> => readLimiter(() => withRetry(fn));
  const whype = getAddress(options.whype ?? ELYSIUM_ADDRESSES.WHYPE);

  async function quoteV3Pair(tokenInRaw: Address, tokenOutRaw: Address, amountIn: bigint): Promise<bigint> {
    if (amountIn <= 0n || options.assetRegistry === zeroAddress) return 0n;
    const rawIn = getAddress(tokenInRaw);
    const rawOut = getAddress(tokenOutRaw);
    const poolTokenIn = rawIn === zeroAddress ? whype : rawIn;
    const poolTokenOut = rawOut === zeroAddress ? whype : rawOut;
    if (poolTokenIn === poolTokenOut) return amountIn;

    try {
      // AssetRegistry keys native HYPE routes under address(0) (not WHYPE)
      const [twapPool, feeTier] = await boundedRead(() =>
        options.publicClient.readContract({
          address: options.assetRegistry,
          abi: ASSET_REGISTRY_ABI,
          functionName: 'getPairRoute',
          args: [rawIn, rawOut],
        }),
      );
      if (getAddress(twapPool) === zeroAddress || Number(feeTier) === 0) return 0n;

      const [token0, slot0] = await Promise.all([
        boundedRead(() =>
          options.publicClient.readContract({
            address: getAddress(twapPool),
            abi: UNISWAP_V3_POOL_MIN_ABI,
            functionName: 'token0',
          }),
        ),
        boundedRead(() =>
          options.publicClient.readContract({
            address: getAddress(twapPool),
            abi: UNISWAP_V3_POOL_MIN_ABI,
            functionName: 'slot0',
          }),
        ),
      ]);

      const sqrtPriceX96 = slot0[0];
      if (sqrtPriceX96 === 0n) return 0n;
      const zeroForOne = getAddress(token0) === poolTokenIn;
      return quoteFromSqrtPriceX96({
        amountIn,
        sqrtPriceX96,
        zeroForOne,
        feePips: BigInt(feeTier),
      });
    } catch {
      return 0n;
    }
  }

  async function quoteV4PoolBuy(tokenRaw: Address, clipAmount: bigint): Promise<bigint> {
    if (
      clipAmount <= 0n ||
      options.launchHook === zeroAddress ||
      options.poolManager === zeroAddress
    ) {
      return 0n;
    }

    const token = getAddress(tokenRaw);
    try {
      const poolId = await boundedRead(() =>
        options.publicClient.readContract({
          address: options.launchHook,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'tokenToPoolId',
          args: [token],
        }),
      );
      if (poolId === `0x${'00'.repeat(32)}`) return 0n;

      const [cfg, slot0Word] = await Promise.all([
        boundedRead(() =>
          options.publicClient.readContract({
            address: options.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'poolConfigs',
            args: [poolId],
          }),
        ),
        boundedRead(() =>
          options.publicClient.readContract({
            address: options.poolManager,
            abi: POOL_MANAGER_ABI,
            functionName: 'extsload',
            args: [computeV4PoolStateSlot(poolId)],
          }),
        ),
      ]);

      const sqrtPriceX96 = decodeV4SqrtPriceX96(slot0Word);
      if (sqrtPriceX96 === 0n) return 0n;
      const tokenIsCurrency0 = cfg[8];
      const totalFeeBps = BigInt(cfg[4]);
      // Buying meme token with quote asset: if token is currency0, we sell currency1 (zeroForOne = false)
      return quoteFromSqrtPriceX96({
        amountIn: clipAmount,
        sqrtPriceX96,
        zeroForOne: !tokenIsCurrency0,
        feePips: totalFeeBps * 100n,
      });
    } catch {
      return 0n;
    }
  }

  return {
    quoteDexSwap: ({ quoteAsset, rewardAsset, clipAmount }) =>
      quoteV3Pair(quoteAsset, rewardAsset, clipAmount),
    quoteTokenBuybackOut: ({ token, clipAmount }) => quoteV4PoolBuy(token, clipAmount),
    quoteErc20ToHypeOut: (asset, clipAmount) => quoteV3Pair(asset, zeroAddress, clipAmount),
    quoteHypeToProtoOut: (protoToken, clipAmount) => quoteV4PoolBuy(protoToken, clipAmount),
  };
}

export { Q96, Q192 };
