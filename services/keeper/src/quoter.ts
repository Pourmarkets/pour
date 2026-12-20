import {
  ASSET_REGISTRY_ABI,
  ELYSIUM_ADDRESSES,
  LAUNCH_HOOK_ABI,
  V4_QUOTER_ABI,
  createConcurrencyLimiter,
  withRetry,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
  decodeAbiParameters,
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

const SIM_CALLER: Address = getAddress('0x000000000000000000000000000000000000cAfE');
const SIM_GAS_BUFFER_WEI = 10n * 10n ** 18n;
const SIM_DEADLINE = (1n << 64n) - 1n;

// Stateless pre-Shanghai EVM runtime shim mounted at `keeperAddress` via `eth_call` `stateOverride`.
// `LaunchHook.executeTokenBuybackBurn(address,uint256,uint256,uint256)` is `onlyKeeper` and returns void,
// so this shim reads `totalTokenBurned(token)` before and after executing it as `keeperAddress` and returns the delta.
// Input calldata: abi.encode(address launchHook, address token, uint256 clipAmount, uint256 deadline).
export const BUYBACK_QUOTE_SHIM_CODE: Hex = (`0x` +
  // 00..2a: mem[0x00..0x23] = totalTokenBurned(address) (0x18dfcdbd) || token
  `7f18dfcdbd00000000000000000000000000000000000000000000000000000000` +
  `60005260206020600437` +
  // 2b..3b: staticcall(gas, launchHook, 0x00, 0x24, 0xc0, 0x20); revert@0xd1 on failure
  `602060c0602460006000355afa1560d157` +
  // 3c..72: mem[0x00..0x83] = executeTokenBuybackBurn(0x47456699) || token || clipAmount || 1 || deadline
  `7f4745669900000000000000000000000000000000000000000000000000000000` +
  `60005260406020600437600160445260206060606437` +
  // 73..85: call(gas, launchHook, 0, 0x00, 0x84, 0x00, 0x00); revert@0xd1 on failure
  `600060006084600060006000355af11560d157` +
  // 86..b0: mem[0x00..0x23] = totalTokenBurned(address) (0x18dfcdbd) || token
  `7f18dfcdbd00000000000000000000000000000000000000000000000000000000` +
  `60005260206020600437` +
  // b1..c1: staticcall(gas, launchHook, 0x00, 0x24, 0xe0, 0x20); revert@0xd1 on failure
  `602060e0602460006000355afa1560d157` +
  // c2..d0: return abi.encode(mload(0xe0) - mload(0xc0))
  `60c05160e0510360005260206000f3` +
  // d1..db: JUMPDEST; bubble revert data
  `5b3d600060003e3d6000fd`) as Hex;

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

export interface OnChainQuoterOptions {
  readonly publicClient: PublicClient;
  readonly assetRegistry: Address;
  readonly launchHook: Address;
  readonly poolManager: Address;
  readonly v4Quoter?: Address;
  readonly swapRouter?: Address;
  readonly zapRouter?: Address;
  readonly pourBuybackVault?: Address;
  readonly keeperAddress?: Address;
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
 * On-chain swap quoter that executes real Uniswap V4 Quoter and hook simulations via `eth_call`
 * (`V4Quoter.quoteExactInputSingle` / `quoteExactInput`, `SwapRouter02.exactInputSingle`,
 * `LaunchHook.executeTokenBuybackBurn`, `LaunchHook.executePourBuybackBurn`) so quotes reflect
 * exact curve price impact and hook fees.
 */
export function createOnChainQuoteProvider(options: OnChainQuoterOptions): KeeperQuoteProvider {
  const readLimiter = createConcurrencyLimiter(3);
  const boundedRead = <T>(fn: () => Promise<T>): Promise<T> => readLimiter(() => withRetry(fn));
  const whype = getAddress(options.whype ?? ELYSIUM_ADDRESSES.WHYPE);
  const v4Quoter = getAddress(options.v4Quoter ?? ELYSIUM_ADDRESSES.V4Quoter);
  const swapRouter = getAddress(options.swapRouter ?? ELYSIUM_ADDRESSES.SwapRouter02);
  const pourBuybackVault = options.pourBuybackVault ? getAddress(options.pourBuybackVault) : zeroAddress;
  const keeperAddress = options.keeperAddress ? getAddress(options.keeperAddress) : zeroAddress;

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

  async function quoteErc20ToHype(assetRaw: Address, amountIn: bigint): Promise<bigint> {
    if (amountIn <= 0n || options.assetRegistry === zeroAddress) {
      return 0n;
    }
    const asset = getAddress(assetRaw);
    if (asset === zeroAddress || asset === whype) return amountIn;

    try {
      // Matches PourBuybackVault.convertErc20ToHype: prefers RouteVenue.V4, falling back to V3 route or assetCfg.v3FeeTier.
      const route = (await boundedRead(() =>
        options.publicClient.readContract({
          address: options.assetRegistry,
          abi: ASSET_REGISTRY_ABI,
          functionName: 'getPairRoute',
          args: [asset, zeroAddress],
        }),
      )) as unknown as PairRouteStructLike;

      const venue = Number(route.venue);
      if (venue === 2) {
        return await quoteV4Route(asset, zeroAddress, route, amountIn);
      }
      let feeTier = venue === 1 ? Number(route.v3FeeTier) : 0;
      if (feeTier === 0 && venue !== 1) {
        const assetCfg = await boundedRead(() =>
          options.publicClient.readContract({
            address: options.assetRegistry,
            abi: ASSET_REGISTRY_ABI,
            functionName: 'getAssetConfig',
            args: [asset],
          }),
        );
        feeTier = Number(assetCfg.v3FeeTier);
      }
      if (feeTier === 0) return 0n;
      return await quoteV3Swap(asset, zeroAddress, feeTier, amountIn);
    } catch {
      return 0n;
    }
  }

  async function simulatePourHookBuyback(
    poolId: Hex,
    token: Address,
    quoteAsset: Address,
    clipAmount: bigint,
  ): Promise<bigint> {
    if (pourBuybackVault !== zeroAddress && options.launchHook !== zeroAddress) {
      const data = encodeFunctionData({
        abi: LAUNCH_HOOK_ABI,
        functionName: 'executePourBuybackBurn',
        args: [poolId, token, clipAmount, 1n],
      });
      const isNative = quoteAsset === zeroAddress;
      const stateOverride: StateOverride = isNative
        ? [{ address: pourBuybackVault, balance: clipAmount + SIM_GAS_BUFFER_WEI }]
        : [
            { address: pourBuybackVault, balance: SIM_GAS_BUFFER_WEI },
            ...buildErc20SimulationStateOverride({
              token: quoteAsset,
              owner: pourBuybackVault,
              spender: options.launchHook,
              amount: clipAmount,
            }),
          ];
      const res = await boundedRead(() =>
        options.publicClient.call({
          account: pourBuybackVault,
          to: options.launchHook,
          data,
          value: isNative ? clipAmount : 0n,
          stateOverride,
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

    return 0n;
  }

  async function simulateDirectTokenBuybackBurn(
    token: Address,
    clipAmount: bigint,
  ): Promise<bigint> {
    if (keeperAddress === zeroAddress || options.launchHook === zeroAddress) {
      return 0n;
    }
    const shimData = encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }],
      [getAddress(options.launchHook), token, clipAmount, SIM_DEADLINE],
    );
    const res = await boundedRead(() =>
      options.publicClient.call({
        to: keeperAddress,
        data: shimData,
        stateOverride: [{ address: keeperAddress, code: BUYBACK_QUOTE_SHIM_CODE }],
      }),
    );
    if (!res.data || res.data === '0x') return 0n;
    const [tokensBurned] = decodeAbiParameters([{ type: 'uint256' }], res.data);
    return tokensBurned;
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

    if (keeperAddress !== zeroAddress) {
      try {
        const directBurned = await simulateDirectTokenBuybackBurn(token, params.clipAmount);
        if (directBurned > 0n) {
          return directBurned;
        }
      } catch {
        // Fall through to native HYPE fallback below when applicable
      }
    }

    if (quoteAsset !== zeroAddress) {
      return 0n;
    }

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
      return await simulatePourHookBuyback(poolId, token, zeroAddress, params.clipAmount);
    } catch {
      return 0n;
    }
  }

  async function quoteQuoteToPour(
    pourToken: Address,
    quoteAssetRaw: Address,
    clipAmount: bigint,
  ): Promise<bigint> {
    if (clipAmount <= 0n || options.launchHook === zeroAddress) {
      return 0n;
    }
    const token = getAddress(pourToken);
    const quoteAsset = getAddress(quoteAssetRaw);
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
      return await simulatePourHookBuyback(poolId, token, quoteAsset, clipAmount);
    } catch {
      return 0n;
    }
  }

  return {
    quoteDexSwap: ({ quoteAsset, rewardAsset, clipAmount }) =>
      quoteDexPair(quoteAsset, rewardAsset, clipAmount),
    quoteTokenBuybackOut: (params) => quoteTokenBuyback(params),
    quoteErc20ToHypeOut: (asset, clipAmount) => quoteErc20ToHype(asset, clipAmount),
    quoteHypeToErc20Out: (asset, clipAmount) => quoteDexPair(zeroAddress, asset, clipAmount),
    quoteHypeToPourOut: (pourToken, clipAmount) => quoteQuoteToPour(pourToken, zeroAddress, clipAmount),
    quoteQuoteToPourOut: (pourToken, quoteAsset, clipAmount) =>
      quoteQuoteToPour(pourToken, quoteAsset, clipAmount),
  };
}

export { Q96, Q192 };
