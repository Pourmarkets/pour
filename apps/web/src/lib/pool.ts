import {
  type CanonicalStats,
  DEAD_ADDRESS,
  ELYSIUM_ADDRESSES,
  HARD_ASSET_CATALOG,
  ZAP_ROUTER_ABI,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  getAddress,
  keccak256,
  toHex,
  zeroAddress,
} from 'viem';

export const POOL_TICK_SPACING = 200;
export const POOL_SWAP_FEE = 0;

const POOLS_MAPPING_SLOT = 6n;
const MASK_160 = (1n << 160n) - 1n;

// OpenZeppelin v5 ERC20 storage layout verified via `forge inspect MemeToken storageLayout`.
const MEME_TOKEN_BALANCES_SLOT = 0n;
const MEME_TOKEN_ALLOWANCES_SLOT = 1n;

/** Dedicated EOA address used as `from` during `buyExactHype` `eth_call` simulations when disconnected. */
export const SIMULATION_BUYER: Address = getAddress('0x000000000000000000000000000000000000cAfE');

/**
 * Guaranteed-excluded EOA (`DEAD_ADDRESS`) used as `from` during `sellExactMeme` `eth_call` simulations.
 * `HardAssetDividendVault` permanently excludes `DEAD_ADDRESS` for every registered `MemeToken`, so
 * overriding `_balances` and `_allowances` never underflows `holderBalance` during `onTokenTransfer`.
 */
export const SIMULATION_SELLER: Address = getAddress(DEAD_ADDRESS);

const SIMULATION_DEADLINE = (1n << 64n) - 1n;
const SIMULATION_GAS_BUFFER_WEI = 10n * 10n ** 18n;
const MIN_BUY_REF_HYPE_WEI = 10n ** 15n; // 0.001 HYPE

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

export interface ZapQuoteResult {
  readonly amountOut: bigint;
  readonly priceImpactPct: number | null;
}

export type EthCallClient = Pick<PublicClient, 'call'>;

const V3_FEE_TIER_BY_ASSET = new Map<string, number>([
  [ELYSIUM_ADDRESSES.HYPE.toLowerCase(), 0],
  [ELYSIUM_ADDRESSES.WHYPE.toLowerCase(), 0],
  [ELYSIUM_ADDRESSES.KNTQ.toLowerCase(), 3_000],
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

/** Extracts `sqrtPriceX96` (lower 160 bits) from a packed Uniswap V4 `slot0` storage word. */
export function decodeV4SqrtPriceX96(slot0Word: Hex): bigint {
  return BigInt(slot0Word) & MASK_160;
}

/** Builds a `MemeToken` storage override granting `seller` both balance and `ZapRouter` allowance for sell simulation. */
export function buildMemeTokenSellStateOverride(params: {
  readonly tokenAddress: Address;
  readonly seller: Address;
  readonly zapRouter: Address;
  readonly amountWei: bigint;
}): StateOverride {
  const token = getAddress(params.tokenAddress);
  const seller = getAddress(params.seller);
  const router = getAddress(params.zapRouter);

  const balanceSlot = keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }],
      [seller, MEME_TOKEN_BALANCES_SLOT],
    ),
  );
  const allowanceInner = keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }],
      [seller, MEME_TOKEN_ALLOWANCES_SLOT],
    ),
  );
  const allowanceSlot = keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'bytes32' }],
      [router, allowanceInner],
    ),
  );
  const encodedAmount = toHex(params.amountWei, { size: 32 });

  return [
    {
      address: token,
      stateDiff: [
        { slot: balanceSlot, value: encodedAmount },
        { slot: allowanceSlot, value: encodedAmount },
      ],
    },
  ];
}

/**
 * Computes percentage price impact (`0..100`) by comparing a simulated trade's execution rate
 * against a small reference trade on the same router path (fee percentage cancels out).
 */
export function computePriceImpactPct(params: {
  readonly amountIn: bigint;
  readonly actualOut: bigint;
  readonly refAmountIn: bigint;
  readonly refOut: bigint;
}): number | null {
  if (
    params.amountIn <= 0n ||
    params.actualOut <= 0n ||
    params.refAmountIn <= 0n ||
    params.refOut <= 0n ||
    params.amountIn <= params.refAmountIn
  ) {
    return null;
  }
  const expectedAtSpot = (params.refOut * params.amountIn) / params.refAmountIn;
  if (expectedAtSpot <= 0n) {
    return null;
  }
  if (params.actualOut >= expectedAtSpot) {
    return 0;
  }
  const impactBps = ((expectedAtSpot - params.actualOut) * 10_000n) / expectedAtSpot;
  return Math.min(100, Number(impactBps) / 100);
}

/** Formats a price impact percentage (`"0.42%"`, `"<0.01%"`, or `"—"` when unavailable). */
export function formatPriceImpact(priceImpactPct: number | null): string {
  if (priceImpactPct === null || !Number.isFinite(priceImpactPct)) {
    return '—';
  }
  if (priceImpactPct < 0.01) {
    return '<0.01%';
  }
  return `${priceImpactPct.toFixed(2)}%`;
}

/** Simulates `ZapRouter.buyExactHype` via `eth_call` with a native balance override, returning exact output and price impact. */
export async function simulateZapBuy(params: {
  readonly publicClient: EthCallClient;
  readonly zapRouter: Address;
  readonly poolKey: V4PoolKey;
  readonly hypeInWei: bigint;
  readonly referrer: Address;
  readonly v3FeeTier: number;
  readonly account?: Address;
}): Promise<ZapQuoteResult> {
  if (params.hypeInWei <= 0n || params.zapRouter === zeroAddress) {
    return { amountOut: 0n, priceImpactPct: null };
  }

  const zapRouter = getAddress(params.zapRouter);
  const buyer =
    params.account && params.account !== zeroAddress ? getAddress(params.account) : SIMULATION_BUYER;
  const referrer =
    params.referrer.toLowerCase() === buyer.toLowerCase() ? zeroAddress : getAddress(params.referrer);

  const runBuyCall = async (amountInWei: bigint): Promise<bigint> => {
    const data = encodeFunctionData({
      abi: ZAP_ROUTER_ABI,
      functionName: 'buyExactHype',
      args: [params.poolKey, 1n, referrer, params.v3FeeTier, SIMULATION_DEADLINE],
    });
    const res = await params.publicClient.call({
      account: buyer,
      to: zapRouter,
      data,
      value: amountInWei,
      stateOverride: [
        {
          address: buyer,
          balance: amountInWei + SIMULATION_GAS_BUFFER_WEI,
        },
      ],
    });
    if (!res.data || res.data === '0x') {
      return 0n;
    }
    return decodeFunctionResult({
      abi: ZAP_ROUTER_ABI,
      functionName: 'buyExactHype',
      data: res.data,
    });
  };

  const scaledRef = params.hypeInWei / 1_000n;
  const refIn =
    params.hypeInWei > MIN_BUY_REF_HYPE_WEI
      ? scaledRef > MIN_BUY_REF_HYPE_WEI
        ? scaledRef
        : MIN_BUY_REF_HYPE_WEI
      : 0n;

  const [amountOut, refOut] = await Promise.all([
    runBuyCall(params.hypeInWei),
    refIn > 0n && refIn < params.hypeInWei ? runBuyCall(refIn).catch(() => 0n) : Promise.resolve(0n),
  ]);

  if (amountOut <= 0n) {
    return { amountOut: 0n, priceImpactPct: null };
  }

  const priceImpactPct =
    refIn > 0n && refOut > 0n
      ? computePriceImpactPct({
          amountIn: params.hypeInWei,
          actualOut: amountOut,
          refAmountIn: refIn,
          refOut,
        })
      : 0;

  return { amountOut, priceImpactPct };
}

/** Simulates `ZapRouter.sellExactMeme` via `eth_call` using a `MemeToken` balance/allowance state override, returning exact proceeds and price impact. */
export async function simulateZapSell(params: {
  readonly publicClient: EthCallClient;
  readonly zapRouter: Address;
  readonly tokenAddress: Address;
  readonly poolKey: V4PoolKey;
  readonly memeInWei: bigint;
  readonly referrer: Address;
  readonly keepQuote: boolean;
  readonly v3FeeTier: number;
}): Promise<ZapQuoteResult> {
  if (params.memeInWei <= 0n || params.zapRouter === zeroAddress) {
    return { amountOut: 0n, priceImpactPct: null };
  }

  const zapRouter = getAddress(params.zapRouter);
  const tokenAddress = getAddress(params.tokenAddress);
  const seller = SIMULATION_SELLER;
  const referrer =
    params.referrer.toLowerCase() === seller.toLowerCase()
      ? zeroAddress
      : getAddress(params.referrer);

  const runSellCall = async (amountInWei: bigint): Promise<bigint> => {
    const data = encodeFunctionData({
      abi: ZAP_ROUTER_ABI,
      functionName: 'sellExactMeme',
      args: [
        params.poolKey,
        amountInWei,
        1n,
        referrer,
        params.keepQuote,
        params.v3FeeTier,
        SIMULATION_DEADLINE,
      ],
    });
    const res = await params.publicClient.call({
      account: seller,
      to: zapRouter,
      data,
      stateOverride: buildMemeTokenSellStateOverride({
        tokenAddress,
        seller,
        zapRouter,
        amountWei: amountInWei,
      }),
    });
    if (!res.data || res.data === '0x') {
      return 0n;
    }
    return decodeFunctionResult({
      abi: ZAP_ROUTER_ABI,
      functionName: 'sellExactMeme',
      data: res.data,
    });
  };

  const refIn = params.memeInWei >= 200n ? params.memeInWei / 200n : 0n;

  const [amountOut, refOut] = await Promise.all([
    runSellCall(params.memeInWei),
    refIn > 0n && refIn < params.memeInWei ? runSellCall(refIn).catch(() => 0n) : Promise.resolve(0n),
  ]);

  if (amountOut <= 0n) {
    return { amountOut: 0n, priceImpactPct: null };
  }

  const priceImpactPct =
    refIn > 0n && refOut > 0n
      ? computePriceImpactPct({
          amountIn: params.memeInWei,
          actualOut: amountOut,
          refAmountIn: refIn,
          refOut,
        })
      : null;

  return { amountOut, priceImpactPct };
}

/** Applies slippage tolerance to a positive estimate; returns `0n` for unquoted (`<= 0n`) trades so callers block execution. */
export function applySlippageMinOut(estimatedOut: bigint, slippageBps: number): bigint {
  if (estimatedOut <= 0n) {
    return 0n;
  }
  if (estimatedOut === 1n) {
    return 1n;
  }
  const clampedSlippage = Math.min(5_000, Math.max(0, Math.round(slippageBps)));
  const minOut = (estimatedOut * BigInt(10_000 - clampedSlippage)) / 10_000n;
  return minOut > 0n ? minOut : 1n;
}
