import {
  type CanonicalStats,
  DEAD_ADDRESS,
  ELYSIUM_ADDRESSES,
  HARD_ASSET_CATALOG,
  POOL_MANAGER_ABI,
  ZAP_ROUTER_ABI,
  computeV4PoolLiquiditySlot,
  computeV4PoolStateSlot,
  decodeV4Liquidity,
  decodeV4SqrtPriceX96,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  getAddress,
  keccak256,
  toHex,
  zeroAddress,
} from 'viem';
import { formatCompactUsd, formatUsd } from '@/lib/format';

export const POOL_TICK_SPACING = 200;
export const POOL_SWAP_FEE = 0;

export const UNISWAP_V3_POOL_INIT_CODE_HASH =
  '0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54' as const;

export const UNISWAP_V3_POOL_ROUTE_ABI = [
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
] as const;

export const PAIR_ROUTE_CALLS_PER_ASSET = 4;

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
  [ELYSIUM_ADDRESSES.USDC.toLowerCase(), 3_000],
  [ELYSIUM_ADDRESSES.KHYPE.toLowerCase(), 100],
  [ELYSIUM_ADDRESSES.UBTC.toLowerCase(), 3_000],
  [ELYSIUM_ADDRESSES.WNVDAX.toLowerCase(), 3_000],
  [ELYSIUM_ADDRESSES.EQSPCX.toLowerCase(), 3_000],
  [ELYSIUM_ADDRESSES.WSPYX.toLowerCase(), 3_000],
  [ELYSIUM_ADDRESSES.EQTSLA.toLowerCase(), 3_000],
  [ELYSIUM_ADDRESSES.WQQQX.toLowerCase(), 3_000],
]);

const V3_FALLBACK_FEE_TIER_BY_ASSET = new Map<string, number>([
  [ELYSIUM_ADDRESSES.USDC.toLowerCase(), 500],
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

/** Maximum age (in seconds) before a live on-chain USD price is treated as stale (`—`). */
export const MAX_LIVE_PRICE_AGE_SECONDS = 120;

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

export interface LiveHypeUsdStatus {
  readonly priceUsd: number | null;
  readonly asOf: number | null;
  readonly ageSeconds: number | null;
  readonly isFresh: boolean;
  readonly quoteUsdPrices?: Readonly<Record<string, string>> | null;
}

/**
 * Resolves live on-chain HYPE/USD and multi-quote V4 USD prices from `/v1/stats`
 * (`hypeUsdPrice`, `hypeUsdAsOf`, `quoteUsdPrices`).
 * Returns `isFresh: false` and `priceUsd: null` whenever the price is missing or older than 2 minutes.
 */
export function resolveLiveHypeUsdPrice(
  stats: Pick<CanonicalStats, 'hypeUsdPrice' | 'hypeUsdAsOf' | 'quoteUsdPrices'> | null | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): LiveHypeUsdStatus {
  const rawPrice = stats?.hypeUsdPrice;
  const rawAsOf = stats?.hypeUsdAsOf;
  const parsedPrice =
    typeof rawPrice === 'string' && rawPrice.trim().length > 0 ? Number(rawPrice) : Number.NaN;
  const validPrice = Number.isFinite(parsedPrice) && parsedPrice > 0 ? parsedPrice : null;
  const validAsOf =
    typeof rawAsOf === 'number' && Number.isFinite(rawAsOf) && rawAsOf > 0 ? Math.floor(rawAsOf) : null;

  if (validPrice === null || validAsOf === null) {
    return { priceUsd: null, asOf: validAsOf, ageSeconds: null, isFresh: false, quoteUsdPrices: null };
  }

  const ageSeconds = Math.max(0, Math.floor(nowSeconds) - validAsOf);
  const isFresh = ageSeconds <= MAX_LIVE_PRICE_AGE_SECONDS;
  let normalizedQuotes: Record<string, string> | null = null;
  if (isFresh && stats?.quoteUsdPrices) {
    normalizedQuotes = {};
    for (const [addr, usd] of Object.entries(stats.quoteUsdPrices)) {
      const num = Number(usd);
      if (Number.isFinite(num) && num > 0) {
        normalizedQuotes[addr.trim().toLowerCase()] = usd;
      }
    }
  }
  return {
    priceUsd: isFresh ? validPrice : null,
    asOf: validAsOf,
    ageSeconds,
    isFresh,
    quoteUsdPrices: normalizedQuotes,
  };
}

/** Formats price freshness age as a concise human-readable label (e.g. `"updated 12s ago"`). */
export function formatPriceAge(ageSeconds: number | null): string | null {
  if (ageSeconds === null || !Number.isFinite(ageSeconds) || ageSeconds < 0) {
    return null;
  }
  const rounded = Math.floor(ageSeconds);
  if (rounded < 60) {
    return `updated ${rounded}s ago`;
  }
  if (rounded < 3_600) {
    return `updated ${Math.floor(rounded / 60)}m ago`;
  }
  return `updated ${Math.floor(rounded / 3_600)}h ago`;
}

/** Returns true only when the quote asset has a live, fresh on-chain USD price source. */
export function isQuoteUsdKnown(quoteAsset: Address | string, livePrice: LiveHypeUsdStatus): boolean {
  const normalized = getAddress(quoteAsset).toLowerCase();
  if (normalized === ELYSIUM_ADDRESSES.USDC.toLowerCase()) {
    return true;
  }
  if (!livePrice.isFresh) {
    return false;
  }
  if (normalized === zeroAddress || normalized === ELYSIUM_ADDRESSES.WHYPE.toLowerCase()) {
    return true;
  }
  const derived = livePrice.quoteUsdPrices?.[normalized];
  return typeof derived === 'string' && Number.isFinite(Number(derived)) && Number(derived) > 0;
}

/** Formats a USD value backed by `quoteAsset`, returning `"—"` whenever the price is unknown or stale. */
export function formatUsdForAsset(
  value: string | number | null | undefined,
  quoteAsset: Address | string,
  livePrice: LiveHypeUsdStatus,
  options?: { readonly compact?: boolean; readonly decimals?: number },
): string {
  if (value === null || value === undefined || !isQuoteUsdKnown(quoteAsset, livePrice)) {
    return '—';
  }
  return options?.compact ? formatCompactUsd(value) : formatUsd(value, options?.decimals);
}

/** Resolves the Uniswap V3 routing fee tier matching `DeployPour.s.sol` canonical Elysium asset configs. */
export function resolveV3FeeTier(quoteAsset: Address | string): number {
  const normalized = getAddress(quoteAsset).toLowerCase();
  if (normalized === zeroAddress) {
    return 0;
  }
  return V3_FEE_TIER_BY_ASSET.get(normalized) ?? 3_000;
}

/** Maps standard Uniswap V4 fee tiers to canonical hookless tick spacing (matches `ZapRouter._v4TickSpacing`). */
export function resolveHooklessV4TickSpacing(fee: number): number {
  if (fee === 100) return 1;
  if (fee === 500) return 10;
  if (fee === 3_000) return 60;
  if (fee === 10_000) return 200;
  return 0;
}

/** Computes the deterministic Uniswap V3 `CREATE2` pool address for `(tokenA, tokenB, fee)`. */
export function computeUniswapV3PoolAddress(
  tokenA: Address,
  tokenB: Address,
  fee: number,
  factory: Address = ELYSIUM_ADDRESSES.UniswapV3Factory,
): Address {
  const a = getAddress(tokenA);
  const b = getAddress(tokenB);
  const [token0, token1] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
  const salt = keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }],
      [token0, token1, fee],
    ),
  );
  const hash = keccak256(
    encodePacked(
      ['bytes1', 'address', 'bytes32', 'bytes32'],
      ['0xff', getAddress(factory), salt, UNISWAP_V3_POOL_INIT_CODE_HASH],
    ),
  );
  return getAddress(`0x${hash.slice(-40)}`);
}

/** Computes `PoolManager` state (`slot0`) and `liquidity` slots for a hookless native `HYPE / quoteAsset` V4 pool. */
export function computeHooklessV4HypePoolSlots(
  quoteAsset: Address,
  fee: number,
): { readonly stateSlot: Hex; readonly liquiditySlot: Hex } | null {
  const tickSpacing = resolveHooklessV4TickSpacing(fee);
  const normalized = getAddress(quoteAsset);
  if (
    tickSpacing === 0 ||
    normalized === zeroAddress ||
    normalized === getAddress(ELYSIUM_ADDRESSES.WHYPE)
  ) {
    return null;
  }
  const poolId = computePoolId({
    currency0: zeroAddress,
    currency1: normalized,
    fee,
    tickSpacing,
    hooks: zeroAddress,
  });
  const stateSlot = computeV4PoolStateSlot(poolId);
  const liquiditySlot = computeV4PoolLiquiditySlot(poolId);
  return { stateSlot, liquiditySlot };
}

export interface PairRouteMulticallContract {
  readonly address: Address;
  readonly abi: typeof POOL_MANAGER_ABI | typeof UNISWAP_V3_POOL_ROUTE_ABI;
  readonly functionName: 'extsload' | 'slot0' | 'liquidity';
  readonly args: readonly Hex[] | readonly [];
  readonly chainId: number;
}

/**
 * Builds the 4 static multicall reads verifying whether a non-HYPE pair asset has an active Elysium route:
 * 1-2) hookless V4 native `HYPE / quoteAsset` pool `slot0` + `liquidity` via `PoolManager.extsload`,
 * 3-4) Uniswap V3 `WHYPE / quoteAsset` pool `slot0` + `liquidity` at its deterministic CREATE2 pool address.
 */
export function buildPairRouteMulticallContracts(
  quoteAsset: Address,
  chainId: number,
): readonly PairRouteMulticallContract[] {
  const normalized = getAddress(quoteAsset);
  if (normalized === zeroAddress || normalized === getAddress(ELYSIUM_ADDRESSES.WHYPE)) {
    return [];
  }
  const feeTier = resolveV3FeeTier(normalized);
  const v4Slots = computeHooklessV4HypePoolSlots(normalized, feeTier);
  if (feeTier === 0 || !v4Slots) {
    return [];
  }
  const v3FallbackFee = V3_FALLBACK_FEE_TIER_BY_ASSET.get(normalized.toLowerCase()) ?? feeTier;
  const v3Pool = computeUniswapV3PoolAddress(ELYSIUM_ADDRESSES.WHYPE, normalized, v3FallbackFee);
  return [
    {
      address: ELYSIUM_ADDRESSES.PoolManager,
      abi: POOL_MANAGER_ABI,
      functionName: 'extsload',
      args: [v4Slots.stateSlot],
      chainId,
    },
    {
      address: ELYSIUM_ADDRESSES.PoolManager,
      abi: POOL_MANAGER_ABI,
      functionName: 'extsload',
      args: [v4Slots.liquiditySlot],
      chainId,
    },
    {
      address: v3Pool,
      abi: UNISWAP_V3_POOL_ROUTE_ABI,
      functionName: 'slot0',
      args: [],
      chainId,
    },
    {
      address: v3Pool,
      abi: UNISWAP_V3_POOL_ROUTE_ABI,
      functionName: 'liquidity',
      args: [],
      chainId,
    },
  ];
}

export interface MulticallEntryResult {
  readonly status?: string;
  readonly result?: unknown;
}

/** Evaluates the 4 multicall results from `buildPairRouteMulticallContracts` to check if a live trade route exists. */
export function evaluatePairRouteMulticallResults(
  quoteAsset: Address,
  results: readonly (MulticallEntryResult | undefined)[],
): boolean {
  const normalized = getAddress(quoteAsset);
  if (normalized === zeroAddress || normalized === getAddress(ELYSIUM_ADDRESSES.WHYPE)) {
    return true;
  }
  if (results.length < PAIR_ROUTE_CALLS_PER_ASSET) {
    return false;
  }
  const [v4Slot0Res, v4LiqRes, v3Slot0Res, v3LiqRes] = results;

  // Check initialized hookless V4 HYPE pool with active liquidity
  if (
    v4Slot0Res?.status === 'success' &&
    typeof v4Slot0Res.result === 'string' &&
    v4Slot0Res.result.startsWith('0x') &&
    v4LiqRes?.status === 'success' &&
    typeof v4LiqRes.result === 'string' &&
    v4LiqRes.result.startsWith('0x')
  ) {
    const v4SqrtPrice = decodeV4SqrtPriceX96(v4Slot0Res.result as Hex);
    const v4Liq = decodeV4Liquidity(v4LiqRes.result as Hex);
    if (v4SqrtPrice > 0n && v4Liq > 0n) {
      return true;
    }
  }

  // Check initialized Uniswap V3 WHYPE / quoteAsset pool with active in-range liquidity (quotes non-zero)
  if (
    v3Slot0Res?.status === 'success' &&
    Array.isArray(v3Slot0Res.result) &&
    typeof v3Slot0Res.result[0] === 'bigint' &&
    v3Slot0Res.result[0] > 0n &&
    v3LiqRes?.status === 'success' &&
    typeof v3LiqRes.result === 'bigint' &&
    v3LiqRes.result > 0n
  ) {
    return true;
  }

  return false;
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

function parsePositiveNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'number' ? value : Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Computes off-chain buy price impact (%) from a single quoter `amountOut` and off-chain USD spot prices,
 * eliminating the extra spot-probe `eth_call`.
 */
export function computeOffChainBuyPriceImpactPct(params: {
  readonly hypeInWei: bigint;
  readonly amountOut: bigint;
  readonly tokenPriceUsd?: string | number | null;
  readonly hypeUsdPrice?: string | number | null;
  readonly effectiveFeeBps?: number;
}): number | null {
  if (params.hypeInWei <= 0n || params.amountOut <= 0n) {
    return null;
  }
  const tokenUsd = parsePositiveNumber(params.tokenPriceUsd);
  const hypeUsd = parsePositiveNumber(params.hypeUsdPrice);
  if (tokenUsd === null || hypeUsd === null) {
    return null;
  }
  const inHype = Number(params.hypeInWei) / 1e18;
  const outTokens = Number(params.amountOut) / 1e18;
  if (!Number.isFinite(inHype) || !Number.isFinite(outTokens) || inHype <= 0 || outTokens <= 0) {
    return null;
  }
  const feeBps = Math.min(9_900, Math.max(0, params.effectiveFeeBps ?? 100));
  const netUsdIn = inHype * hypeUsd * (1 - feeBps / 10_000);
  const expectedOutAtSpot = netUsdIn / tokenUsd;
  if (!Number.isFinite(expectedOutAtSpot) || expectedOutAtSpot <= 0) {
    return null;
  }
  if (outTokens >= expectedOutAtSpot) {
    return 0;
  }
  const pct = ((expectedOutAtSpot - outTokens) / expectedOutAtSpot) * 100;
  return Math.min(100, Math.max(0, pct));
}

/**
 * Computes off-chain sell price impact (%) from a single quoter `amountOut` and off-chain USD spot prices,
 * eliminating the extra spot-probe `eth_call`.
 */
export function computeOffChainSellPriceImpactPct(params: {
  readonly memeInWei: bigint;
  readonly amountOut: bigint;
  readonly outputDecimals?: number;
  readonly tokenPriceUsd?: string | number | null;
  readonly outputAssetUsdPrice?: string | number | null;
  readonly effectiveFeeBps?: number;
}): number | null {
  if (params.memeInWei <= 0n || params.amountOut < 1_000n) {
    return null;
  }
  const tokenUsd = parsePositiveNumber(params.tokenPriceUsd);
  const outUsd = parsePositiveNumber(params.outputAssetUsdPrice);
  if (tokenUsd === null || outUsd === null) {
    return null;
  }
  const decimals = params.outputDecimals ?? 18;
  const inTokens = Number(params.memeInWei) / 1e18;
  const outUnits = Number(params.amountOut) / 10 ** decimals;
  if (!Number.isFinite(inTokens) || !Number.isFinite(outUnits) || inTokens <= 0 || outUnits <= 0) {
    return null;
  }
  const feeBps = Math.min(9_900, Math.max(0, params.effectiveFeeBps ?? 100));
  const netUsdIn = inTokens * tokenUsd * (1 - feeBps / 10_000);
  const expectedOutAtSpot = netUsdIn / outUsd;
  if (!Number.isFinite(expectedOutAtSpot) || expectedOutAtSpot <= 0) {
    return null;
  }
  if (outUnits >= expectedOutAtSpot) {
    return 0;
  }
  const pct = ((expectedOutAtSpot - outUnits) / expectedOutAtSpot) * 100;
  return Math.min(100, Math.max(0, pct));
}

/** Simulates `ZapRouter.buyExactHype` via a single `eth_call` with native balance override and off-chain price impact. */
export async function simulateZapBuy(params: {
  readonly publicClient: EthCallClient;
  readonly zapRouter: Address;
  readonly poolKey: V4PoolKey;
  readonly hypeInWei: bigint;
  readonly referrer: Address;
  readonly v3FeeTier: number;
  readonly account?: Address;
  readonly tokenPriceUsd?: string | number | null;
  readonly hypeUsdPrice?: string | number | null;
  readonly effectiveFeeBps?: number;
}): Promise<ZapQuoteResult> {
  if (params.hypeInWei <= 0n || params.zapRouter === zeroAddress) {
    return { amountOut: 0n, priceImpactPct: null };
  }

  const zapRouter = getAddress(params.zapRouter);
  const buyer =
    params.account && params.account !== zeroAddress ? getAddress(params.account) : SIMULATION_BUYER;
  const referrer =
    params.referrer.toLowerCase() === buyer.toLowerCase() ? zeroAddress : getAddress(params.referrer);

  const data = encodeFunctionData({
    abi: ZAP_ROUTER_ABI,
    functionName: 'buyExactHype',
    args: [params.poolKey, 1n, referrer, params.v3FeeTier, SIMULATION_DEADLINE],
  });

  const res = await params.publicClient.call({
    account: buyer,
    to: zapRouter,
    data,
    value: params.hypeInWei,
    stateOverride: [
      {
        address: buyer,
        balance: params.hypeInWei + SIMULATION_GAS_BUFFER_WEI,
      },
    ],
  });

  if (!res.data || res.data === '0x') {
    throw new Error('Buy quote returned zero output.');
  }

  const amountOut = decodeFunctionResult({
    abi: ZAP_ROUTER_ABI,
    functionName: 'buyExactHype',
    data: res.data,
  });

  if (amountOut <= 0n) {
    throw new Error('Buy quote returned zero output.');
  }

  const priceImpactPct = computeOffChainBuyPriceImpactPct({
    hypeInWei: params.hypeInWei,
    amountOut,
    tokenPriceUsd: params.tokenPriceUsd,
    hypeUsdPrice: params.hypeUsdPrice,
    effectiveFeeBps: params.effectiveFeeBps,
  });

  return { amountOut, priceImpactPct };
}

/** Simulates `ZapRouter.sellExactMeme` via a single `eth_call` with ERC-20 state override and off-chain price impact. */
export async function simulateZapSell(params: {
  readonly publicClient: EthCallClient;
  readonly zapRouter: Address;
  readonly tokenAddress: Address;
  readonly poolKey: V4PoolKey;
  readonly memeInWei: bigint;
  readonly referrer: Address;
  readonly keepQuote: boolean;
  readonly v3FeeTier: number;
  readonly outputDecimals?: number;
  readonly tokenPriceUsd?: string | number | null;
  readonly outputAssetUsdPrice?: string | number | null;
  readonly effectiveFeeBps?: number;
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

  const data = encodeFunctionData({
    abi: ZAP_ROUTER_ABI,
    functionName: 'sellExactMeme',
    args: [
      params.poolKey,
      params.memeInWei,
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
      amountWei: params.memeInWei,
    }),
  });

  if (!res.data || res.data === '0x') {
    throw new Error('Sell quote returned zero output.');
  }

  const amountOut = decodeFunctionResult({
    abi: ZAP_ROUTER_ABI,
    functionName: 'sellExactMeme',
    data: res.data,
  });

  if (amountOut <= 0n) {
    throw new Error('Sell quote returned zero output.');
  }

  const priceImpactPct = computeOffChainSellPriceImpactPct({
    memeInWei: params.memeInWei,
    amountOut,
    outputDecimals: params.outputDecimals,
    tokenPriceUsd: params.tokenPriceUsd,
    outputAssetUsdPrice: params.outputAssetUsdPrice,
    effectiveFeeBps: params.effectiveFeeBps,
  });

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
