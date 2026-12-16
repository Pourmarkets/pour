import {
  ASSET_REGISTRY_ABI,
  ELYSIUM_ADDRESSES,
  LAUNCH_HOOK_ABI,
  V4_QUOTER_ABI,
  ZAP_ROUTER_ABI,
  createConcurrencyLimiter,
  withRetry,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  keccak256,
  toHex,
  zeroAddress,
} from 'viem';
import type { KeeperQuoteProvider } from './gateway.js';

const Q96 = 1n << 96n;
const Q192 = 1n << 192n;
const POOLS_MAPPING_SLOT = 6n; // Canonical Uniswap v4 PoolManager `mapping(PoolId => Pool.State) _pools`

const SIM_CALLER: Address = getAddress('0x000000000000000000000000000000000000cAfE');
const SIM_GAS_BUFFER_WEI = 10n * 10n ** 18n;
const SIM_DEADLINE = (1n << 64n) - 1n;

// Standard ERC-20 (balanceOfSlot, allowanceSlot) pairs: OZ v5 (0/1), WETH9/Solmate (3/4), FiatTokenV2 (9/10), OZ v4 Upgradeable (51/52), ERC-7201
const ERC7201_ERC20_BALANCES_SLOT =
  0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n;
const STANDARD_ERC20_SLOT_PAIRS: readonly (readonly [bigint, bigint])[] = [
  [0n, 1n],
  [3n, 4n],
  [9n, 10n],
  [51n, 52n],
  [ERC7201_ERC20_BALANCES_SLOT, ERC7201_ERC20_BALANCES_SLOT + 1n],
];

const SWAP_ROUTER_02_EXACT_INPUT_SINGLE_ABI = [
  {
    type: 'function',
    name: 'exactInputSingle',
    inputs: [
      {
        name: 'params',
        type: 'tuple',
        components: [
          { name: 'tokenIn', type: 'address' },
          { name: 'tokenOut', type: 'address' },
          { name: 'fee', type: 'uint24' },
          { name: 'recipient', type: 'address' },
          { name: 'amountIn', type: 'uint256' },
          { name: 'amountOutMinimum', type: 'uint256' },
          { name: 'sqrtPriceLimitX96', type: 'uint160' },
        ],
      },
    ],
    outputs: [{ name: 'amountOut', type: 'uint256' }],
    stateMutability: 'payable',
  },
] as const;

/** Builds a multi-layout ERC-20 balance and allowance stateDiff for `eth_call` router simulation. */
export function buildErc20SimulationStateOverride(params: {
  readonly token: Address;
  readonly owner: Address;
  readonly spender: Address;
  readonly amount: bigint;
}): StateOverride {
  const token = getAddress(params.token);
  const owner = getAddress(params.owner);
  const spender = getAddress(params.spender);
  const encodedValue = toHex(params.amount, { size: 32 });

  const stateDiff: Array<{ slot: Hex; value: Hex }> = [];
  for (const [balSlot, allowSlot] of STANDARD_ERC20_SLOT_PAIRS) {
    const balKey = keccak256(
      encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [owner, balSlot]),
    );
    const allowInner = keccak256(
      encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [owner, allowSlot]),
    );
    const allowKey = keccak256(
      encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [spender, allowInner]),
    );
    stateDiff.push({ slot: balKey, value: encodedValue });
    stateDiff.push({ slot: allowKey, value: encodedValue });
  }

  return [{ address: token, stateDiff }];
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
  readonly v4Quoter?: Address;
  readonly swapRouter?: Address;
  readonly zapRouter?: Address;
  readonly pourBuybackVault?: Address;
  readonly whype?: Address;
}

interface V4PoolKeyLike {
  readonly currency0: Address;
  readonly currency1: Address;
  readonly fee: number;
  readonly tickSpacing: number;
  readonly hooks: Address;
}

interface PairRouteStructLike {
  readonly venue: number;
  readonly hop1: V4PoolKeyLike;
  readonly hasHop2: boolean;
  readonly hop2: V4PoolKeyLike;
  readonly twapPool: Address;
  readonly v3FeeTier: number;
}

const MAX_UINT128 = (1n << 128n) - 1n;

/**
 * On-chain swap quoter that executes real Uniswap V4 Quoter and router calls via `eth_call`
 * (`V4Quoter.quoteExactInputSingle` / `quoteExactInput`, `SwapRouter02.exactInputSingle`,
 * `LaunchHook.executePourBuybackBurn`, `ZapRouter.buyExactHype`) so quotes reflect exact curve
 * price impact and hook fees.
 */
export function createOnChainQuoteProvider(options: OnChainQuoterOptions): KeeperQuoteProvider {
  const readLimiter = createConcurrencyLimiter(3);
  const boundedRead = <T>(fn: () => Promise<T>): Promise<T> => readLimiter(() => withRetry(fn));
  const whype = getAddress(options.whype ?? ELYSIUM_ADDRESSES.WHYPE);
  const v4Quoter = getAddress(options.v4Quoter ?? ELYSIUM_ADDRESSES.V4Quoter);
  const swapRouter = getAddress(options.swapRouter ?? ELYSIUM_ADDRESSES.SwapRouter02);
  const zapRouter = options.zapRouter ? getAddress(options.zapRouter) : zeroAddress;
  const pourBuybackVault = options.pourBuybackVault ? getAddress(options.pourBuybackVault) : zeroAddress;

  async function quoteV4Route(
    quoteAsset: Address,
    rewardAsset: Address,
    route: PairRouteStructLike,
    amountIn: bigint,
  ): Promise<bigint> {
    if (amountIn <= 0n || amountIn > MAX_UINT128 || v4Quoter === zeroAddress) {
      return 0n;
    }

    const hop1 = {
      currency0: getAddress(route.hop1.currency0),
      currency1: getAddress(route.hop1.currency1),
      fee: Number(route.hop1.fee),
      tickSpacing: Number(route.hop1.tickSpacing),
      hooks: getAddress(route.hop1.hooks),
    };

    if (!route.hasHop2) {
      let zeroForOne: boolean;
      if (quoteAsset === hop1.currency0 && rewardAsset === hop1.currency1) {
        zeroForOne = true;
      } else if (quoteAsset === hop1.currency1 && rewardAsset === hop1.currency0) {
        zeroForOne = false;
      } else {
        return 0n;
      }

      const callData = encodeFunctionData({
        abi: V4_QUOTER_ABI,
        functionName: 'quoteExactInputSingle',
        args: [
          {
            poolKey: hop1,
            zeroForOne,
            exactAmount: amountIn,
            hookData: '0x',
          },
        ],
      });
      const res = await boundedRead(() =>
        options.publicClient.call({
          to: v4Quoter,
          data: callData,
        }),
      );
      if (!res.data || res.data === '0x') return 0n;
      const [amountOut] = decodeFunctionResult({
        abi: V4_QUOTER_ABI,
        functionName: 'quoteExactInputSingle',
        data: res.data,
      });
      return amountOut;
    }

    const hop2 = {
      currency0: getAddress(route.hop2.currency0),
      currency1: getAddress(route.hop2.currency1),
      fee: Number(route.hop2.fee),
      tickSpacing: Number(route.hop2.tickSpacing),
      hooks: getAddress(route.hop2.hooks),
    };

    let midAsset: Address;
    if (quoteAsset === hop1.currency0) {
      midAsset = hop1.currency1;
    } else if (quoteAsset === hop1.currency1) {
      midAsset = hop1.currency0;
    } else {
      return 0n;
    }

    let finalAsset: Address;
    if (midAsset === hop2.currency0) {
      finalAsset = hop2.currency1;
    } else if (midAsset === hop2.currency1) {
      finalAsset = hop2.currency0;
    } else {
      return 0n;
    }
    if (finalAsset !== rewardAsset) return 0n;

    const callData = encodeFunctionData({
      abi: V4_QUOTER_ABI,
      functionName: 'quoteExactInput',
      args: [
        {
          exactCurrency: quoteAsset,
          path: [
            {
              intermediateCurrency: midAsset,
              fee: hop1.fee,
              tickSpacing: hop1.tickSpacing,
              hooks: hop1.hooks,
              hookData: '0x',
            },
            {
              intermediateCurrency: finalAsset,
              fee: hop2.fee,
              tickSpacing: hop2.tickSpacing,
              hooks: hop2.hooks,
              hookData: '0x',
            },
          ],
          exactAmount: amountIn,
        },
      ],
    });
    const res = await boundedRead(() =>
      options.publicClient.call({
        to: v4Quoter,
        data: callData,
      }),
    );
    if (!res.data || res.data === '0x') return 0n;
    const [amountOut] = decodeFunctionResult({
      abi: V4_QUOTER_ABI,
      functionName: 'quoteExactInput',
      data: res.data,
    });
    return amountOut;
  }

  async function quoteV3Swap(
    rawIn: Address,
    rawOut: Address,
    feeTier: number,
    amountIn: bigint,
  ): Promise<bigint> {
    if (amountIn <= 0n || swapRouter === zeroAddress || feeTier === 0) {
      return 0n;
    }
    const poolTokenIn = rawIn === zeroAddress ? whype : rawIn;
    const poolTokenOut = rawOut === zeroAddress ? whype : rawOut;
    if (poolTokenIn === poolTokenOut) return amountIn;

    const callData = encodeFunctionData({
      abi: SWAP_ROUTER_02_EXACT_INPUT_SINGLE_ABI,
      functionName: 'exactInputSingle',
      args: [
        {
          tokenIn: poolTokenIn,
          tokenOut: poolTokenOut,
          fee: feeTier,
          recipient: SIM_CALLER,
          amountIn,
          amountOutMinimum: 1n,
          sqrtPriceLimitX96: 0n,
        },
      ],
    });

    const isNativeIn = rawIn === zeroAddress;
    const stateOverride: StateOverride = isNativeIn
      ? [{ address: SIM_CALLER, balance: amountIn + SIM_GAS_BUFFER_WEI }]
      : buildErc20SimulationStateOverride({
          token: poolTokenIn,
          owner: SIM_CALLER,
          spender: swapRouter,
          amount: amountIn,
        });

    const res = await boundedRead(() =>
      options.publicClient.call({
        account: SIM_CALLER,
        to: swapRouter,
        data: callData,
        value: isNativeIn ? amountIn : 0n,
        stateOverride,
      }),
    );

    if (!res.data || res.data === '0x') return 0n;
    return decodeFunctionResult({
      abi: SWAP_ROUTER_02_EXACT_INPUT_SINGLE_ABI,
      functionName: 'exactInputSingle',
      data: res.data,
    });
  }

  async function quoteDexPair(tokenInRaw: Address, tokenOutRaw: Address, amountIn: bigint): Promise<bigint> {
    if (amountIn <= 0n || options.assetRegistry === zeroAddress) {
      return 0n;
    }
    const rawIn = getAddress(tokenInRaw);
    const rawOut = getAddress(tokenOutRaw);
    if (rawIn === rawOut) return amountIn;

    try {
      const route = (await boundedRead(() =>
        options.publicClient.readContract({
          address: options.assetRegistry,
          abi: ASSET_REGISTRY_ABI,
          functionName: 'getPairRoute',
          args: [rawIn, rawOut],
        }),
      )) as unknown as PairRouteStructLike;

      const venue = Number(route.venue);
      if (venue === 2) {
        return await quoteV4Route(rawIn, rawOut, route, amountIn);
      }
      if (venue === 1) {
        const v3Pool = getAddress(route.twapPool);
        const feeTier = Number(route.v3FeeTier);
        if (v3Pool === zeroAddress || feeTier === 0) return 0n;
        return await quoteV3Swap(rawIn, rawOut, feeTier, amountIn);
      }
      return 0n;
    } catch {
      return 0n;
    }
  }

  async function quoteV3Pair(tokenInRaw: Address, tokenOutRaw: Address, amountIn: bigint): Promise<bigint> {
    if (amountIn <= 0n || options.assetRegistry === zeroAddress || swapRouter === zeroAddress) {
      return 0n;
    }
    const rawIn = getAddress(tokenInRaw);
    const rawOut = getAddress(tokenOutRaw);
    const poolTokenIn = rawIn === zeroAddress ? whype : rawIn;
    const poolTokenOut = rawOut === zeroAddress ? whype : rawOut;
    if (poolTokenIn === poolTokenOut) return amountIn;

    try {
      // Matches PourBuybackVault.convertErc20ToHype: prefers V3 pair route feeTier, falling back to assetCfg.v3FeeTier.
      const route = await boundedRead(() =>
        options.publicClient.readContract({
          address: options.assetRegistry,
          abi: ASSET_REGISTRY_ABI,
          functionName: 'getPairRoute',
          args: [rawIn, rawOut],
        }),
      );
      let feeTier = Number(route.venue) === 1 ? Number(route.v3FeeTier) : 0;
      if (feeTier === 0 && Number(route.venue) !== 1) {
        const lookupAsset = rawIn !== zeroAddress ? rawIn : rawOut;
        const assetCfg = await boundedRead(() =>
          options.publicClient.readContract({
            address: options.assetRegistry,
            abi: ASSET_REGISTRY_ABI,
            functionName: 'getAssetConfig',
            args: [lookupAsset],
          }),
        );
        feeTier = Number(assetCfg.v3FeeTier);
      }
      if (feeTier === 0) return 0n;
      return await quoteV3Swap(rawIn, rawOut, feeTier, amountIn);
    } catch {
      return 0n;
    }
  }

  async function simulateNativeHookBuyback(
    poolId: Hex,
    token: Address,
    clipAmount: bigint,
  ): Promise<bigint> {
    if (pourBuybackVault !== zeroAddress && options.launchHook !== zeroAddress) {
      const data = encodeFunctionData({
        abi: LAUNCH_HOOK_ABI,
        functionName: 'executePourBuybackBurn',
        args: [poolId, token, 1n],
      });
      const res = await boundedRead(() =>
        options.publicClient.call({
          account: pourBuybackVault,
          to: options.launchHook,
          data,
          value: clipAmount,
          stateOverride: [{ address: pourBuybackVault, balance: clipAmount + SIM_GAS_BUFFER_WEI }],
        }),
      );
      if (res.data && res.data !== '0x') {
        return decodeFunctionResult({
          abi: LAUNCH_HOOK_ABI,
          functionName: 'executePourBuybackBurn',
          data: res.data,
        });
      }
    }

    if (zapRouter !== zeroAddress) {
      const data = encodeFunctionData({
        abi: ZAP_ROUTER_ABI,
        functionName: 'buyExactHypeToDead',
        args: [poolId, token, 1n],
      });
      const res = await boundedRead(() =>
        options.publicClient.call({
          account: SIM_CALLER,
          to: zapRouter,
          data,
          value: clipAmount,
          stateOverride: [{ address: SIM_CALLER, balance: clipAmount + SIM_GAS_BUFFER_WEI }],
        }),
      );
      if (res.data && res.data !== '0x') {
        return decodeFunctionResult({
          abi: ZAP_ROUTER_ABI,
          functionName: 'buyExactHypeToDead',
          data: res.data,
        });
      }
    }

    return 0n;
  }

  async function quoteTokenBuyback(params: {
    readonly token: Address;
    readonly quoteAsset: Address;
    readonly clipAmount: bigint;
  }): Promise<bigint> {
    if (params.clipAmount <= 0n || options.launchHook === zeroAddress) {
      return 0n;
    }
    const token = getAddress(params.token);
    const quoteAsset = getAddress(params.quoteAsset);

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

      if (quoteAsset === zeroAddress) {
        return await simulateNativeHookBuyback(poolId, token, params.clipAmount);
      }

      if (zapRouter === zeroAddress) return 0n;

      const [poolKeyRaw, hypeEquiv, routeRaw] = await Promise.all([
        boundedRead(() =>
          options.publicClient.readContract({
            address: options.launchHook,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'poolKeys',
            args: [poolId],
          }),
        ),
        quoteV3Pair(quoteAsset, zeroAddress, params.clipAmount),
        options.assetRegistry !== zeroAddress
          ? boundedRead(() =>
              options.publicClient.readContract({
                address: options.assetRegistry,
                abi: ASSET_REGISTRY_ABI,
                functionName: 'getPairRoute',
                args: [zeroAddress, quoteAsset],
              }),
            )
          : Promise.resolve({ venue: 0, v3FeeTier: 0 }),
      ]);

      let v3FeeTier = Number(routeRaw.venue) === 1 ? Number(routeRaw.v3FeeTier) : 0;
      if (v3FeeTier === 0 && options.assetRegistry !== zeroAddress) {
        const cfg = await boundedRead(() =>
          options.publicClient.readContract({
            address: options.assetRegistry,
            abi: ASSET_REGISTRY_ABI,
            functionName: 'getAssetConfig',
            args: [quoteAsset],
          }),
        );
        v3FeeTier = Number(cfg.v3FeeTier);
      }
      if (hypeEquiv <= 0n || v3FeeTier === 0) return 0n;

      const poolKey = {
        currency0: getAddress(poolKeyRaw[0]),
        currency1: getAddress(poolKeyRaw[1]),
        fee: Number(poolKeyRaw[2]),
        tickSpacing: Number(poolKeyRaw[3]),
        hooks: getAddress(poolKeyRaw[4]),
      };
      const data = encodeFunctionData({
        abi: ZAP_ROUTER_ABI,
        functionName: 'buyExactHype',
        args: [poolKey, 1n, zeroAddress, v3FeeTier, SIM_DEADLINE],
      });
      const res = await boundedRead(() =>
        options.publicClient.call({
          account: SIM_CALLER,
          to: zapRouter,
          data,
          value: hypeEquiv,
          stateOverride: [{ address: SIM_CALLER, balance: hypeEquiv + SIM_GAS_BUFFER_WEI }],
        }),
      );
      if (!res.data || res.data === '0x') return 0n;
      return decodeFunctionResult({
        abi: ZAP_ROUTER_ABI,
        functionName: 'buyExactHype',
        data: res.data,
      });
    } catch {
      return 0n;
    }
  }

  return {
    quoteDexSwap: ({ quoteAsset, rewardAsset, clipAmount }) =>
      quoteDexPair(quoteAsset, rewardAsset, clipAmount),
    quoteTokenBuybackOut: (params) => quoteTokenBuyback(params),
    quoteErc20ToHypeOut: (asset, clipAmount) => quoteV3Pair(asset, zeroAddress, clipAmount),
    quoteHypeToPourOut: (pourToken, clipAmount) =>
      quoteTokenBuyback({ token: pourToken, quoteAsset: zeroAddress, clipAmount }),
  };
}

export { Q96, Q192 };
