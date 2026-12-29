import {
  ELYSIUM_ADDRESSES,
  UNIVERSAL_ROUTER_ABI,
  V4_QUOTER_ABI,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  type PublicClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  maxUint128,
  parseAbiParameters,
  zeroAddress,
} from 'viem';

export interface ElysiumSwapAsset {
  readonly symbol: string;
  readonly name: string;
  readonly address: Address;
  readonly decimals: number;
  readonly category: 'crypto' | 'stock';
  readonly accentColor: `#${string}`;
  /** Direct Uniswap V4 hookless pool fee tier against native HYPE (`null` for native HYPE itself). */
  readonly v4Fee: number | null;
  readonly v4TickSpacing: number | null;
}

/** The 10 live liquid Uniswap V4 assets on Kinetiq Elysium (99901). */
export const ELYSIUM_SWAP_ASSETS: readonly ElysiumSwapAsset[] = [
  {
    symbol: 'HYPE',
    name: 'Hyperliquid HYPE',
    address: ELYSIUM_ADDRESSES.HYPE,
    decimals: 18,
    category: 'crypto',
    accentColor: '#10B981',
    v4Fee: null,
    v4TickSpacing: null,
  },
  {
    symbol: 'KNTQ',
    name: 'Kinetiq KNTQ',
    address: ELYSIUM_ADDRESSES.KNTQ,
    decimals: 18,
    category: 'crypto',
    accentColor: '#7C6CF0',
    v4Fee: 3000,
    v4TickSpacing: 60,
  },
  {
    symbol: 'USDC',
    name: 'USD Coin',
    address: ELYSIUM_ADDRESSES.USDC,
    decimals: 6,
    category: 'crypto',
    accentColor: '#2775CA',
    v4Fee: 3000,
    v4TickSpacing: 60,
  },
  {
    symbol: 'kHYPE',
    name: 'Kinetiq Staked HYPE',
    address: ELYSIUM_ADDRESSES.KHYPE,
    decimals: 18,
    category: 'crypto',
    accentColor: '#0EA5E9',
    v4Fee: 100,
    v4TickSpacing: 1,
  },
  {
    symbol: 'UBTC',
    name: 'Bitcoin (UBTC)',
    address: ELYSIUM_ADDRESSES.UBTC,
    decimals: 8,
    category: 'crypto',
    accentColor: '#F7931A',
    v4Fee: 3000,
    v4TickSpacing: 60,
  },
  {
    symbol: 'wNVDAx',
    name: 'NVIDIA (wNVDAx)',
    address: ELYSIUM_ADDRESSES.WNVDAX,
    decimals: 18,
    category: 'stock',
    accentColor: '#76B900',
    v4Fee: 3000,
    v4TickSpacing: 60,
  },
  {
    symbol: 'EQSPCX',
    name: 'SpaceX (EQSPCX)',
    address: ELYSIUM_ADDRESSES.EQSPCX,
    decimals: 8,
    category: 'stock',
    accentColor: '#64748B',
    v4Fee: 3000,
    v4TickSpacing: 60,
  },
  {
    symbol: 'wSPYx',
    name: 'S&P 500 (wSPYx)',
    address: ELYSIUM_ADDRESSES.WSPYX,
    decimals: 18,
    category: 'stock',
    accentColor: '#2563EB',
    v4Fee: 3000,
    v4TickSpacing: 60,
  },
  {
    symbol: 'EQTSLA',
    name: 'Tesla (EQTSLA)',
    address: ELYSIUM_ADDRESSES.EQTSLA,
    decimals: 8,
    category: 'stock',
    accentColor: '#DC2626',
    v4Fee: 3000,
    v4TickSpacing: 60,
  },
  {
    symbol: 'wQQQx',
    name: 'Nasdaq 100 (wQQQx)',
    address: ELYSIUM_ADDRESSES.WQQQX,
    decimals: 18,
    category: 'stock',
    accentColor: '#9333EA',
    v4Fee: 3000,
    v4TickSpacing: 60,
  },
] as const;

const SWAP_ASSET_BY_ADDR = new Map<string, ElysiumSwapAsset>(
  ELYSIUM_SWAP_ASSETS.map((asset) => [asset.address.toLowerCase(), asset]),
);

const SWAP_ASSET_BY_SYMBOL = new Map<string, ElysiumSwapAsset>(
  ELYSIUM_SWAP_ASSETS.map((asset) => [asset.symbol.toLowerCase(), asset]),
);

export function getElysiumSwapAssetByAddress(address: string): ElysiumSwapAsset | null {
  return SWAP_ASSET_BY_ADDR.get(address.toLowerCase()) ?? null;
}

export function getElysiumSwapAssetBySymbol(symbol: string): ElysiumSwapAsset | null {
  return SWAP_ASSET_BY_SYMBOL.get(symbol.trim().toLowerCase()) ?? null;
}

export interface SwapPathHop {
  readonly intermediateCurrency: Address;
  readonly fee: number;
  readonly tickSpacing: number;
  readonly hooks: Address;
  readonly hookData: Hex;
}

export interface ElysiumSwapRoute {
  readonly tokenIn: ElysiumSwapAsset;
  readonly tokenOut: ElysiumSwapAsset;
  readonly hopCount: 1 | 2;
  readonly routeSymbols: readonly string[];
  /** Populated for 1-hop swaps (`HYPE <-> Asset`). */
  readonly singlePool?: {
    readonly currency0: Address;
    readonly currency1: Address;
    readonly fee: number;
    readonly tickSpacing: number;
    readonly hooks: Address;
    readonly zeroForOne: boolean;
  };
  /** Populated for 2-hop swaps (`Asset A -> HYPE -> Asset B`). */
  readonly multiHopPath?: readonly SwapPathHop[];
}

/** Resolves the live Uniswap V4 1-hop or 2-hop route across Elysium's 10 liquid assets. */
export function buildElysiumSwapRoute(
  tokenInAddress: Address,
  tokenOutAddress: Address,
): ElysiumSwapRoute | null {
  const tokenIn = getElysiumSwapAssetByAddress(tokenInAddress);
  const tokenOut = getElysiumSwapAssetByAddress(tokenOutAddress);
  if (!tokenIn || !tokenOut) return null;
  if (tokenIn.address.toLowerCase() === tokenOut.address.toLowerCase()) return null;

  if (tokenIn.address === zeroAddress) {
    if (tokenOut.v4Fee === null || tokenOut.v4TickSpacing === null) return null;
    return {
      tokenIn,
      tokenOut,
      hopCount: 1,
      routeSymbols: [tokenIn.symbol, tokenOut.symbol],
      singlePool: {
        currency0: zeroAddress,
        currency1: getAddress(tokenOut.address),
        fee: tokenOut.v4Fee,
        tickSpacing: tokenOut.v4TickSpacing,
        hooks: zeroAddress,
        zeroForOne: true,
      },
    };
  }

  if (tokenOut.address === zeroAddress) {
    if (tokenIn.v4Fee === null || tokenIn.v4TickSpacing === null) return null;
    return {
      tokenIn,
      tokenOut,
      hopCount: 1,
      routeSymbols: [tokenIn.symbol, tokenOut.symbol],
      singlePool: {
        currency0: zeroAddress,
        currency1: getAddress(tokenIn.address),
        fee: tokenIn.v4Fee,
        tickSpacing: tokenIn.v4TickSpacing,
        hooks: zeroAddress,
        zeroForOne: false,
      },
    };
  }

  if (
    tokenIn.v4Fee === null ||
    tokenIn.v4TickSpacing === null ||
    tokenOut.v4Fee === null ||
    tokenOut.v4TickSpacing === null
  ) {
    return null;
  }

  return {
    tokenIn,
    tokenOut,
    hopCount: 2,
    routeSymbols: [tokenIn.symbol, 'HYPE', tokenOut.symbol],
    multiHopPath: [
      {
        intermediateCurrency: zeroAddress,
        fee: tokenIn.v4Fee,
        tickSpacing: tokenIn.v4TickSpacing,
        hooks: zeroAddress,
        hookData: '0x',
      },
      {
        intermediateCurrency: getAddress(tokenOut.address),
        fee: tokenOut.v4Fee,
        tickSpacing: tokenOut.v4TickSpacing,
        hooks: zeroAddress,
        hookData: '0x',
      },
    ],
  };
}

export interface ElysiumSwapQuote {
  readonly route: ElysiumSwapRoute;
  readonly amountIn: bigint;
  readonly amountOut: bigint;
  readonly gasEstimate: bigint;
}

/** Runs a single on-chain `V4Quoter` eth_call for a 1-hop or 2-hop Elysium V4 swap. */
export async function quoteElysiumV4Swap(params: {
  readonly client: PublicClient;
  readonly tokenIn: Address;
  readonly tokenOut: Address;
  readonly amountIn: bigint;
}): Promise<ElysiumSwapQuote> {
  if (params.amountIn <= 0n) {
    throw new Error('Swap amount must be greater than zero.');
  }
  if (params.amountIn > maxUint128) {
    throw new Error('Swap amount exceeds Uniswap V4 uint128 limit.');
  }
  const route = buildElysiumSwapRoute(params.tokenIn, params.tokenOut);
  if (!route) {
    throw new Error('No live Uniswap V4 route exists for this token pair.');
  }

  if (route.hopCount === 1 && route.singlePool) {
    const sim = await params.client.simulateContract({
      address: ELYSIUM_ADDRESSES.V4Quoter,
      abi: V4_QUOTER_ABI,
      functionName: 'quoteExactInputSingle',
      args: [
        {
          poolKey: {
            currency0: route.singlePool.currency0,
            currency1: route.singlePool.currency1,
            fee: route.singlePool.fee,
            tickSpacing: route.singlePool.tickSpacing,
            hooks: route.singlePool.hooks,
          },
          zeroForOne: route.singlePool.zeroForOne,
          exactAmount: params.amountIn,
          hookData: '0x',
        },
      ],
    });
    const [amountOut, gasEstimate] = sim.result;
    return { route, amountIn: params.amountIn, amountOut, gasEstimate };
  }

  if (!route.multiHopPath) {
    throw new Error('Multi-hop path is missing for this route.');
  }

  const sim = await params.client.simulateContract({
    address: ELYSIUM_ADDRESSES.V4Quoter,
    abi: V4_QUOTER_ABI,
    functionName: 'quoteExactInput',
    args: [
      {
        exactCurrency: getAddress(route.tokenIn.address),
        path: route.multiHopPath.map((hop) => ({
          intermediateCurrency: hop.intermediateCurrency,
          fee: hop.fee,
          tickSpacing: hop.tickSpacing,
          hooks: hop.hooks,
          hookData: hop.hookData,
        })),
        exactAmount: params.amountIn,
      },
    ],
  });
  const [amountOut, gasEstimate] = sim.result;
  return { route, amountIn: params.amountIn, amountOut, gasEstimate };
}

/** Computes `amountOut * (10_000 - slippageBps) / 10_000`, floored to at least `1n` when `amountOut > 0n`. */
export function computeMinAmountOut(amountOut: bigint, slippageBps: number): bigint {
  if (amountOut <= 0n) return 0n;
  const safeBps = Number.isFinite(slippageBps) ? slippageBps : 100;
  const clampedBps = Math.max(10, Math.min(2_000, Math.trunc(safeBps)));
  const minOut = (amountOut * BigInt(10_000 - clampedBps)) / 10_000n;
  return minOut > 0n ? minOut : 1n;
}

/** Returns total Uniswap V4 LP fee in basis points for a 1-hop or 2-hop route (e.g. 3000 -> 30 bps, 2x3000 -> 60 bps). */
export function computeRouteLpFeeBps(route: ElysiumSwapRoute): number {
  if (route.hopCount === 1 && route.singlePool) {
    return route.singlePool.fee / 100;
  }
  if (route.multiHopPath) {
    return route.multiHopPath.reduce((sum, hop) => sum + hop.fee / 100, 0);
  }
  return 0;
}

/** Estimates execution price impact (%) net of V4 LP fees from USD input vs output values. */
export function computeSwapPriceImpactPct(params: {
  readonly usdIn: number | null;
  readonly usdOut: number | null;
  readonly lpFeeBps: number;
}): number | null {
  const { usdIn, usdOut, lpFeeBps } = params;
  if (
    usdIn === null ||
    usdOut === null ||
    !Number.isFinite(usdIn) ||
    !Number.isFinite(usdOut) ||
    usdIn <= 0 ||
    usdOut <= 0
  ) {
    return null;
  }
  const grossLossPct = ((usdIn - usdOut) / usdIn) * 100;
  const lpFeePct = lpFeeBps / 100;
  return Math.max(0, grossLossPct - lpFeePct);
}

export interface EncodedUniversalRouterSwap {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
  readonly commands: Hex;
  readonly inputs: readonly Hex[];
  readonly deadline: bigint;
}

const V4_SWAP_COMMAND: Hex = '0x10';
const ACTIONS_SINGLE_EXACT_IN: Hex = '0x060c0f'; // SWAP_EXACT_IN_SINGLE + SETTLE_ALL + TAKE_ALL
const ACTIONS_MULTI_EXACT_IN: Hex = '0x070c0f'; // SWAP_EXACT_IN + SETTLE_ALL + TAKE_ALL

/**
 * Encodes a 1-hop or 2-hop Uniswap V4 exact-input swap for canonical Elysium UniversalRouter v2.2.0.
 * Multi-hop (`0x07`) includes `uint256[] minHopPriceX36` matching Elysium's deployed v2.2.0 router.
 */
export function encodeUniversalRouterV4Swap(params: {
  readonly route: ElysiumSwapRoute;
  readonly amountIn: bigint;
  readonly minAmountOut: bigint;
  readonly deadline: bigint;
}): EncodedUniversalRouterSwap {
  if (params.amountIn <= 0n || params.minAmountOut <= 0n) {
    throw new Error('Swap input and minimum output must be positive.');
  }
  if (params.amountIn > maxUint128 || params.minAmountOut > maxUint128) {
    throw new Error('Swap amount exceeds Uniswap V4 uint128 limit.');
  }

  const inCurrency = getAddress(params.route.tokenIn.address);
  const outCurrency = getAddress(params.route.tokenOut.address);
  const settleParam = encodeAbiParameters(parseAbiParameters('address,uint256'), [
    inCurrency,
    params.amountIn,
  ]);
  const takeParam = encodeAbiParameters(parseAbiParameters('address,uint256'), [
    outCurrency,
    params.minAmountOut,
  ]);

  let v4Input: Hex;
  if (params.route.hopCount === 1 && params.route.singlePool) {
    const p = params.route.singlePool;
    const swapParam = encodeAbiParameters(
      parseAbiParameters('((address,address,uint24,int24,address),bool,uint128,uint128,bytes)'),
      [
        [
          [p.currency0, p.currency1, p.fee, p.tickSpacing, p.hooks],
          p.zeroForOne,
          params.amountIn,
          params.minAmountOut,
          '0x',
        ],
      ],
    );
    v4Input = encodeAbiParameters(parseAbiParameters('bytes,bytes[]'), [
      ACTIONS_SINGLE_EXACT_IN,
      [swapParam, settleParam, takeParam],
    ]);
  } else if (params.route.multiHopPath && params.route.multiHopPath.length > 0) {
    const pathTuples = params.route.multiHopPath.map(
      (hop) =>
        [hop.intermediateCurrency, hop.fee, hop.tickSpacing, hop.hooks, hop.hookData] as const,
    );
    const minHopPriceX36 = params.route.multiHopPath.map(() => 0n);
    const swapParam = encodeAbiParameters(
      parseAbiParameters('(address,(address,uint24,int24,address,bytes)[],uint256[],uint128,uint128)'),
      [[inCurrency, pathTuples, minHopPriceX36, params.amountIn, params.minAmountOut]],
    );
    v4Input = encodeAbiParameters(parseAbiParameters('bytes,bytes[]'), [
      ACTIONS_MULTI_EXACT_IN,
      [swapParam, settleParam, takeParam],
    ]);
  } else {
    throw new Error('Invalid swap route definition.');
  }

  const inputs: readonly Hex[] = [v4Input];
  const data = encodeFunctionData({
    abi: UNIVERSAL_ROUTER_ABI,
    functionName: 'execute',
    args: [V4_SWAP_COMMAND, inputs, params.deadline],
  });

  return {
    to: ELYSIUM_ADDRESSES.UniversalRouter,
    data,
    value: inCurrency === zeroAddress ? params.amountIn : 0n,
    commands: V4_SWAP_COMMAND,
    inputs,
    deadline: params.deadline,
  };
}

/** Max uint160 for one-time Permit2 approvals. */
export const MAX_UINT160 = (1n << 160n) - 1n;
/** 30-day Permit2 expiration window from `nowSeconds`. */
export function buildPermit2Expiration(nowSeconds: number = Math.floor(Date.now() / 1000)): number {
  return nowSeconds + 30 * 24 * 3600;
}
