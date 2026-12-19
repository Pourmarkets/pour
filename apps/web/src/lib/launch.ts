import {
  ALLOWED_FEE_TIERS,
  BPS_DENOMINATOR,
  DEAD_ADDRESS,
  DEFAULT_VANITY_MASK,
  DEFAULT_VANITY_SUFFIX,
  ELYSIUM_ADDRESSES,
  FILLER_ONLY_ASSET_ADDRESSES,
  HARD_ASSET_CATALOG,
  POUR_SPLIT_BURN_BPS,
  POUR_SPLIT_DIVIDEND_BPS,
  POUR_SPLIT_MARKETING_BPS,
  POUR_SPLIT_TREASURY_BPS,
  PROTOCOL_FEE_BPS,
  V4_DIVIDEND_POOLS,
  computeFeeSplits,
  hashXHandle,
  mineVanitySalt,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  encodeAbiParameters,
  formatUnits,
  getAddress,
  isAddress,
  keccak256,
  zeroAddress,
  zeroHash,
} from 'viem';

export const MAX_TOKEN_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_TEAM_SPLITS = 5;

export type VaultModeId = 0 | 1 | 2 | 3 | 4 | 5;
export type LaunchFeeTier = 100 | 200 | 300 | 500;
export type AllowedImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp';

export const LAUNCH_FEE_TIERS: readonly LaunchFeeTier[] = ALLOWED_FEE_TIERS.map(
  (tier) => Number(tier) as LaunchFeeTier,
);

export const PREVIEW_LAUNCH_FACTORY: Address = getAddress(
  '0x4444000000000000000000000000000000000001',
);
export const PREVIEW_MEME_TOKEN_IMPL: Address = getAddress(
  '0x3333000000000000000000000000000000000001',
);
export const PREVIEW_CREATOR_ADDRESS: Address = getAddress(
  '0x8888000000000000000000000000000000000001',
);

export interface HardAssetOption {
  readonly symbol: string;
  readonly name: string;
  readonly address: Address;
  readonly decimals: number;
  readonly category: 'native' | 'crypto' | 'metal' | 'preipo' | 'equity';
  readonly accentColor: `#${string}`;
}

export const REWARD_UNAVAILABLE_MESSAGE =
  "This asset can't pay holders right now. Pick another.";

export const GOLD_ASSET_ADDRESSES: readonly Address[] = HARD_ASSET_CATALOG.filter(
  (asset) => asset.category === 'metal' && /gold|xaut|gld/i.test(asset.symbol),
).map((asset) => getAddress(asset.address));

const GOLD_ASSET_LOWER_SET = new Set<string>(
  GOLD_ASSET_ADDRESSES.map((addr) => addr.toLowerCase()),
);

/** Returns true when `address` belongs to a gold asset in the catalog. */
export function isGoldAssetAddress(address: Address): boolean {
  return GOLD_ASSET_LOWER_SET.has(getAddress(address).toLowerCase());
}

export interface FillerRateSnapshot {
  readonly rewardPerQuoteE18: bigint;
  readonly updatedAt: number;
  readonly maxAge: number;
}

export interface FillerRateDetail extends FillerRateSnapshot {
  readonly spreadBps: number;
}

/** Parses a `HardAssetFiller.rates(quote, reward)` tuple or struct result into a typed detail object. */
export function parseFillerRateConfig(raw: unknown): FillerRateDetail | null {
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw)) {
    const rewardPerQuoteE18 = typeof raw[0] === 'bigint' ? raw[0] : 0n;
    const updatedAt = Number(raw[1] ?? 0);
    const maxAge = Number(raw[2] ?? 0);
    const spreadBps = Number(raw[3] ?? 0);
    if (
      !Number.isFinite(updatedAt) ||
      !Number.isFinite(maxAge) ||
      !Number.isFinite(spreadBps)
    ) {
      return null;
    }
    return { rewardPerQuoteE18, updatedAt, maxAge, spreadBps };
  }
  const obj = raw as {
    rewardPerQuoteE18?: unknown;
    updatedAt?: unknown;
    maxAge?: unknown;
    spreadBps?: unknown;
  };
  if (typeof obj.rewardPerQuoteE18 !== 'bigint') return null;
  const updatedAt = Number(obj.updatedAt ?? 0);
  const maxAge = Number(obj.maxAge ?? 0);
  const spreadBps = Number(obj.spreadBps ?? 0);
  if (!Number.isFinite(updatedAt) || !Number.isFinite(maxAge) || !Number.isFinite(spreadBps)) {
    return null;
  }
  return { rewardPerQuoteE18: obj.rewardPerQuoteE18, updatedAt, maxAge, spreadBps };
}

/**
 * Returns true when an `AssetRegistry.getPairRoute` result contains a live on-chain swap route:
 * either `venue === 2` (Uniswap V4 initialized & liquid PoolKey validated by AssetRegistry)
 * or `venue === 1` (Uniswap V3 pool with non-zero `twapPool`), or a legacy `[twapPool, feeTier]` tuple.
 */
export function hasNonZeroPairRoute(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  if (Array.isArray(raw)) {
    const twapPool = raw[0];
    return typeof twapPool === 'string' && isAddress(twapPool) && getAddress(twapPool) !== zeroAddress;
  }
  const route = raw as { venue?: unknown; twapPool?: unknown };
  const venue = Number(route.venue ?? 0);
  if (venue === 2) return true;
  if (venue === 1) {
    return (
      typeof route.twapPool === 'string' &&
      isAddress(route.twapPool) &&
      getAddress(route.twapPool) !== zeroAddress
    );
  }
  return false;
}

export interface ParsedPairRouteInfo {
  readonly venue: 0 | 1 | 2;
  readonly hasHop2: boolean;
  readonly hop1Fee: number;
  readonly hop2Fee: number;
  readonly hop1PoolId?: Hex;
  readonly hop2PoolId?: Hex;
}

function tryComputeV4HopPoolId(hop: unknown): Hex | undefined {
  if (!hop || typeof hop !== 'object') return undefined;
  const k = hop as {
    currency0?: unknown;
    currency1?: unknown;
    fee?: unknown;
    tickSpacing?: unknown;
    hooks?: unknown;
  };
  if (
    typeof k.currency0 !== 'string' ||
    typeof k.currency1 !== 'string' ||
    typeof k.hooks !== 'string' ||
    !isAddress(k.currency0) ||
    !isAddress(k.currency1) ||
    !isAddress(k.hooks)
  ) {
    return undefined;
  }
  const fee = Number(k.fee ?? 0);
  const tickSpacing = Number(k.tickSpacing ?? 0);
  if (!Number.isInteger(fee) || !Number.isInteger(tickSpacing) || tickSpacing <= 0) {
    return undefined;
  }
  return keccak256(
    encodeAbiParameters(
      [
        { type: 'address' },
        { type: 'address' },
        { type: 'uint24' },
        { type: 'int24' },
        { type: 'address' },
      ],
      [getAddress(k.currency0), getAddress(k.currency1), fee, tickSpacing, getAddress(k.hooks)],
    ),
  );
}

/** Parses an `AssetRegistry.getPairRoute` struct into its venue, V4 hop fee tiers, and optional hop pool IDs. */
export function parsePairRouteInfo(raw: unknown): ParsedPairRouteInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const route = raw as {
    venue?: unknown;
    hasHop2?: unknown;
    hop1?: { fee?: unknown };
    hop2?: { fee?: unknown };
  };
  const venueNum = Number(route.venue ?? 0);
  if (venueNum !== 0 && venueNum !== 1 && venueNum !== 2) return null;
  const hasHop2 = Boolean(route.hasHop2);
  const hop1PoolId = venueNum === 2 ? tryComputeV4HopPoolId(route.hop1) : undefined;
  const hop2PoolId = venueNum === 2 && hasHop2 ? tryComputeV4HopPoolId(route.hop2) : undefined;
  return {
    venue: venueNum,
    hasHop2,
    hop1Fee: Number(route.hop1?.fee ?? 0),
    hop2Fee: Number(route.hop2?.fee ?? 0),
    ...(hop1PoolId ? { hop1PoolId } : {}),
    ...(hop2PoolId ? { hop2PoolId } : {}),
  };
}

const V4_DIVIDEND_POOL_BY_LOWER_ADDR = new Map(
  V4_DIVIDEND_POOLS.map((pool) => [getAddress(pool.address).toLowerCase(), pool] as const),
);

function formatV4FeePercent(fee: number): string {
  return `${(fee / 10_000).toFixed(2)}%`;
}

/**
 * Formats the plain-language Uniswap V4 route label shown on token pages for V4-routed dividends,
 * e.g. `"Converted on Uniswap V4, HYPE/UBTC 0.30%"` or `"Converted on Uniswap V4, USDC/HYPE 0.30% -> HYPE/wSPYx 0.30%"`.
 * Returns `null` when the pair is not V4-routed.
 */
export function formatV4RouteSummary(params: {
  readonly quoteAsset: Address;
  readonly rewardAsset: Address;
  readonly quoteSymbol: string;
  readonly rewardSymbol: string;
  readonly onChainRoute?: ParsedPairRouteInfo | null;
}): string | null {
  const quote = getAddress(params.quoteAsset);
  const reward = getAddress(params.rewardAsset);
  if (quote === reward) return null;

  if (params.onChainRoute) {
    if (params.onChainRoute.venue !== 2) return null;
    const hop1Fee = formatV4FeePercent(params.onChainRoute.hop1Fee);
    if (params.onChainRoute.hasHop2) {
      const hop2Fee = formatV4FeePercent(params.onChainRoute.hop2Fee);
      return `Converted on Uniswap V4, ${params.quoteSymbol}/HYPE ${hop1Fee} -> HYPE/${params.rewardSymbol} ${hop2Fee}`;
    }
    return `Converted on Uniswap V4, ${params.quoteSymbol}/${params.rewardSymbol} ${hop1Fee}`;
  }

  // Fallback to canonical Elysium V4 route registry before contracts are live or while loading.
  const usdcAddr = getAddress(ELYSIUM_ADDRESSES.USDC);
  const usdcPool = V4_DIVIDEND_POOL_BY_LOWER_ADDR.get(usdcAddr.toLowerCase());

  if (quote === zeroAddress) {
    const rewardPool = V4_DIVIDEND_POOL_BY_LOWER_ADDR.get(reward.toLowerCase());
    if (!rewardPool) return null;
    return `Converted on Uniswap V4, HYPE/${params.rewardSymbol} ${formatV4FeePercent(rewardPool.fee)}`;
  }

  if (quote === usdcAddr && usdcPool) {
    if (reward === zeroAddress) {
      return `Converted on Uniswap V4, USDC/HYPE ${formatV4FeePercent(usdcPool.fee)}`;
    }
    const rewardPool = V4_DIVIDEND_POOL_BY_LOWER_ADDR.get(reward.toLowerCase());
    if (!rewardPool) return null;
    return `Converted on Uniswap V4, USDC/HYPE ${formatV4FeePercent(usdcPool.fee)} -> HYPE/${params.rewardSymbol} ${formatV4FeePercent(rewardPool.fee)}`;
  }

  return null;
}

export interface FillerOnlyAssetInfo {
  readonly address: Address;
  readonly symbol: string;
  readonly label: string;
}

/**
 * Returns true when `rewardAsset` converts only through `HardAssetFiller` (no live V4 or V3 pool route).
 * Uses live `dexRoutableAddresses` from `AssetRegistry.getPairRoute` when available, otherwise falls
 * back to `FILLER_ONLY_ASSET_ADDRESSES` (UETH, XAUt0, and Tier-3 equities without hookless V4 HYPE pools).
 */
export function isFillerOnlyDividendAsset(
  rewardAsset: Address,
  dexRoutableAddresses?: ReadonlySet<string> | null,
): boolean {
  const normalized = getAddress(rewardAsset);
  if (normalized === zeroAddress) return false;
  const lower = normalized.toLowerCase();
  if (dexRoutableAddresses) {
    return !dexRoutableAddresses.has(lower);
  }
  return FILLER_ONLY_ASSET_ADDRESSES.has(lower);
}

/**
 * Returns every dividend asset that converts only through `HardAssetFiller` (no live V4/V3 route),
 * derived from `DIVIDEND_REWARD_OPTIONS` using the same route-availability check the launch UI uses.
 */
export function getFillerOnlyDividendAssets(
  dexRoutableAddresses?: ReadonlySet<string> | null,
): readonly FillerOnlyAssetInfo[] {
  const seen = new Set<string>();
  const out: FillerOnlyAssetInfo[] = [];
  for (const asset of DIVIDEND_REWARD_OPTIONS) {
    const addr = getAddress(asset.address);
    const lower = addr.toLowerCase();
    if (seen.has(lower)) continue;
    if (!isFillerOnlyDividendAsset(addr, dexRoutableAddresses)) continue;
    seen.add(lower);
    const display = resolveLaunchAssetDisplay(addr);
    out.push({
      address: addr,
      symbol: display.symbol,
      label: display.label,
    });
  }
  return out;
}

export interface FillerConversionSample {
  readonly quoteSpent: string;
  readonly rewardReceived: string;
  readonly blockTimestamp: number;
  readonly viaFiller: boolean;
}

export interface FillerConversionSummary {
  readonly text: string;
  readonly isStale: boolean;
}

function formatExchangeRateValue(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  if (value >= 100) {
    return Math.round(value).toLocaleString('en-US');
  }
  if (value >= 1) {
    return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  return value.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

function formatAgePlain(ageSeconds: number): string {
  const safe = Math.max(0, Math.floor(ageSeconds));
  if (safe < 60) return `${safe}s ago`;
  if (safe < 3_600) return `${Math.floor(safe / 60)} min ago`;
  if (safe < 86_400) return `${Math.floor(safe / 3_600)}h ago`;
  return `${Math.floor(safe / 86_400)}d ago`;
}

function computeQuotePerRewardFromConversion(
  sample: FillerConversionSample,
  quoteDecimals: number,
  rewardDecimals: number,
): number | null {
  try {
    const qSpent = BigInt(sample.quoteSpent);
    const rReceived = BigInt(sample.rewardReceived);
    if (qSpent <= 0n || rReceived <= 0n) return null;
    const quoteHuman = Number.parseFloat(formatUnits(qSpent, quoteDecimals));
    const rewardHuman = Number.parseFloat(formatUnits(rReceived, rewardDecimals));
    if (!Number.isFinite(quoteHuman) || !Number.isFinite(rewardHuman) || rewardHuman <= 0) {
      return null;
    }
    return quoteHuman / rewardHuman;
  } catch {
    return null;
  }
}

function computeQuotePerRewardFromFillerRate(
  rate: FillerRateDetail,
  quoteDecimals: number,
  rewardDecimals: number,
): number | null {
  if (rate.rewardPerQuoteE18 <= 0n) return null;
  const grossRewardPerQuote =
    (Number(rate.rewardPerQuoteE18) / 1e18) * 10 ** (quoteDecimals - rewardDecimals);
  const netFactor = Math.max(0, 1 - rate.spreadBps / 10_000);
  const netRewardPerQuote = grossRewardPerQuote * netFactor;
  if (!Number.isFinite(netRewardPerQuote) || netRewardPerQuote <= 0) return null;
  return 1 / netRewardPerQuote;
}

/**
 * Formats the plain-language filler rate, age, and spread/delta summary shown next to dividend
 * stats for tokens whose rewards convert through `HardAssetFiller`.
 */
export function formatFillerConversionSummary(params: {
  readonly quoteSymbol: string;
  readonly quoteDecimals: number;
  readonly rewardSymbol: string;
  readonly rewardDecimals: number;
  readonly fillerRate: FillerRateDetail | null;
  readonly recentConversions: readonly FillerConversionSample[];
  readonly nowSeconds: number;
}): FillerConversionSummary {
  const {
    quoteSymbol,
    quoteDecimals,
    rewardSymbol,
    rewardDecimals,
    fillerRate,
    recentConversions,
    nowSeconds,
  } = params;

  const fillerConversions = recentConversions.filter((item) => item.viaFiller);
  const latestConv = fillerConversions[0];
  const prevConv = fillerConversions[1];

  const latestRate = latestConv
    ? computeQuotePerRewardFromConversion(latestConv, quoteDecimals, rewardDecimals)
    : null;
  const prevRate = prevConv
    ? computeQuotePerRewardFromConversion(prevConv, quoteDecimals, rewardDecimals)
    : null;
  const publishedNetRate = fillerRate
    ? computeQuotePerRewardFromFillerRate(fillerRate, quoteDecimals, rewardDecimals)
    : null;

  const hasRateUpdatedAt = fillerRate !== null && fillerRate.updatedAt > 0 && nowSeconds > 0;
  const rateAgeSec = hasRateUpdatedAt ? Math.max(0, nowSeconds - fillerRate.updatedAt) : null;
  const isStale =
    fillerRate !== null &&
    fillerRate.rewardPerQuoteE18 > 0n &&
    hasRateUpdatedAt &&
    fillerRate.maxAge > 0 &&
    rateAgeSec !== null &&
    rateAgeSec > fillerRate.maxAge;

  const spreadParts: string[] = [];
  if (fillerRate && fillerRate.rewardPerQuoteE18 > 0n) {
    spreadParts.push(`${(fillerRate.spreadBps / 100).toFixed(2)}% spread`);
  }

  if (latestRate !== null) {
    const formattedLatest = formatExchangeRateValue(latestRate);
    if (formattedLatest !== null) {
      let lead = `Converted at 1 ${rewardSymbol} = ${formattedLatest} ${quoteSymbol}`;
      if (rateAgeSec !== null) {
        lead += `, rate updated ${formatAgePlain(rateAgeSec)}${isStale ? ' (stale)' : ''}`;
      } else if (latestConv && latestConv.blockTimestamp > 0 && nowSeconds > 0) {
        lead += `, filled ${formatAgePlain(nowSeconds - latestConv.blockTimestamp)}`;
      }

      if (prevRate !== null && prevRate > 0) {
        const deltaPct = ((latestRate - prevRate) / prevRate) * 100;
        const sign = deltaPct >= 0 ? '+' : '';
        spreadParts.push(`${sign}${deltaPct.toFixed(2)}% vs last rate`);
      } else if (publishedNetRate !== null && publishedNetRate > 0) {
        const deltaPct = ((latestRate - publishedNetRate) / publishedNetRate) * 100;
        const sign = deltaPct >= 0 ? '+' : '';
        spreadParts.push(`${sign}${deltaPct.toFixed(2)}% vs current rate`);
      }

      return {
        text: spreadParts.length > 0 ? `${lead} · ${spreadParts.join(' · ')}` : lead,
        isStale,
      };
    }
  }

  if (publishedNetRate !== null) {
    const formattedPublished = formatExchangeRateValue(publishedNetRate);
    if (formattedPublished !== null) {
      let lead = `Filler rate 1 ${rewardSymbol} = ${formattedPublished} ${quoteSymbol}`;
      if (rateAgeSec !== null) {
        lead += `, rate updated ${formatAgePlain(rateAgeSec)}${isStale ? ' (stale)' : ''}`;
      }
      return {
        text: spreadParts.length > 0 ? `${lead} · ${spreadParts.join(' · ')}` : lead,
        isStale,
      };
    }
  }

  return {
    text: 'Converted via HardAssetFiller · filler rate not published yet',
    isStale: false,
  };
}

/** Returns true when a HardAssetFiller rate is non-zero and fresh against `blockTimestamp`. */
export function isFillerRateFresh(
  rate: FillerRateSnapshot | null | undefined,
  blockTimestamp: number,
): boolean {
  if (!rate) return false;
  if (
    rate.rewardPerQuoteE18 <= 0n ||
    rate.maxAge <= 0 ||
    rate.updatedAt <= 0 ||
    blockTimestamp <= 0
  ) {
    return false;
  }
  return rate.updatedAt + rate.maxAge >= blockTimestamp;
}

export interface DividendPayabilitySnapshot {
  readonly isSameAsPair: boolean;
  readonly hasPairRoute: boolean;
  readonly fillerBalance: bigint;
  readonly fillerRate: FillerRateSnapshot | null;
  readonly totalSupply?: bigint;
}

/**
 * Unified payability rule for every dividend option (pair P, candidate A):
 * offer A only when (if gold, totalSupply > 0) AND at least one holds:
 * 1. A == P (pair asset pays directly without conversion)
 * 2. AssetRegistry.getPairRoute(P, A).twapPool != 0 (live V3 swap route)
 * 3. HardAssetFiller holds balanceOf(A) > 0 AND rates(P, A) is non-zero and fresh
 *    against the latest chain block timestamp.
 */
export function isDividendAssetPayable(
  snapshot: DividendPayabilitySnapshot | null | undefined,
  blockTimestamp: number,
): boolean {
  if (!snapshot) return false;
  if (snapshot.totalSupply !== undefined && snapshot.totalSupply <= 0n) {
    return false;
  }
  if (snapshot.isSameAsPair) return true;
  if (snapshot.hasPairRoute) return true;
  return (
    snapshot.fillerBalance > 0n && isFillerRateFresh(snapshot.fillerRate, blockTimestamp)
  );
}

export const HARD_ASSET_LAUNCH_OPTIONS: readonly HardAssetOption[] = HARD_ASSET_CATALOG.filter(
  (asset) => asset.dividendDefault,
).map((asset) => ({
  symbol: asset.symbol,
  name: asset.name,
  address: getAddress(asset.address),
  decimals: asset.decimals,
  category: asset.category,
  accentColor: asset.accentColor,
}));

export const PAIR_UNAVAILABLE_REASON = 'No Elysium market yet';
export const PAIR_CHECKING_REASON = 'Checking live markets…';
export const DIVIDEND_CHECKING_MESSAGE = 'Checking which assets can pay out…';

/**
 * Evaluates whether a launch pair asset is selectable. Fails closed when availability
 * sets are missing or partial so creators cannot launch an untradable pool.
 */
export function isLaunchPairOptionAvailable(params: {
  readonly address: Address;
  readonly enabledQuoteSet: ReadonlySet<string> | null | undefined;
  readonly livePairRouteSet: ReadonlySet<string> | null | undefined;
  readonly liveGoldPairSet: ReadonlySet<string>;
}): boolean {
  if (!params.enabledQuoteSet || !params.livePairRouteSet) {
    return false;
  }
  const addr = getAddress(params.address);
  const lower = addr.toLowerCase();
  if (!params.enabledQuoteSet.has(lower)) return false;
  if (!params.livePairRouteSet.has(lower)) return false;
  if (isGoldAssetAddress(addr) && !params.liveGoldPairSet.has(lower)) return false;
  return true;
}

export const LAUNCH_PAIR_GROUPS = [
  { label: 'Crypto', symbols: ['HYPE', 'USDC', 'kHYPE', 'KNTQ', 'UBTC'] },
  { label: 'Stocks', symbols: ['wNVDAx', 'EQSPCX', 'wSPYx', 'EQTSLA', 'wQQQx'] },
] as const;

export const LAUNCH_PAIR_DISPLAY: Readonly<
  Record<string, { readonly label: string; readonly dot: `#${string}` }>
> = {
  HYPE: { label: 'HYPE', dot: '#5FD6B5' },
  kHYPE: { label: 'kHYPE', dot: '#3FB89A' },
  KNTQ: { label: 'KNTQ', dot: '#7C6CF0' },
  USDC: { label: 'USDC', dot: '#2775CA' },
  UBTC: { label: 'Bitcoin', dot: '#EE8A1B' },
  UETH: { label: 'Ether', dot: '#8A93D8' },
  XAUt0: { label: 'Gold', dot: '#E9B10C' },
  wNVDAx: { label: 'NVIDIA', dot: '#76B82A' },
  EQSPCX: { label: 'SpaceX', dot: '#574E42' },
  wSPYx: { label: 'S&P 500', dot: '#3B78E0' },
  EQTSLA: { label: 'Tesla', dot: '#C81E1E' },
  wQQQx: { label: 'Nasdaq 100', dot: '#0E8F8F' },
  EQAAPL: { label: 'Apple', dot: '#475569' },
  EQAMZN: { label: 'Amazon', dot: '#EA580C' },
  EQGOOG: { label: 'Google', dot: '#0284C7' },
  EQMETA: { label: 'Meta', dot: '#1D4ED8' },
  EQMSFT: { label: 'Microsoft', dot: '#0D9488' },
  EQMU: { label: 'Micron', dot: '#4F46E5' },
  EQNVDA: { label: 'NVIDIA', dot: '#76B82A' },
  EQANT: { label: 'EQANT', dot: '#C2410C' },
  EQSPY: { label: 'S&P 500', dot: '#3B78E0' },
  EQQQQ: { label: 'Nasdaq 100', dot: '#0E8F8F' },
};

const ORDERED_DIRECT_QUOTE_SYMBOLS: readonly string[] = LAUNCH_PAIR_GROUPS.flatMap(
  (group) => group.symbols,
);

export const DIRECT_QUOTE_OPTIONS = ORDERED_DIRECT_QUOTE_SYMBOLS.map((sym) => {
  const entry = HARD_ASSET_CATALOG.find((asset) => asset.symbol === sym);
  if (!entry) {
    throw new Error(`Missing catalog entry for direct quote symbol ${sym}`);
  }
  return entry;
});

const REWARD_PRIORITY_SYMBOLS = ['HYPE', 'KNTQ', 'XAUt0', 'UBTC', 'UETH'] as const;

/**
 * Canonical order of all dividend reward candidates after the pair asset:
 * HYPE, KNTQ, Gold, Bitcoin, Ether, remaining crypto, then stocks in registry order.
 */
export const DIVIDEND_REWARD_OPTIONS = (() => {
  const prioritySet = new Set<string>(REWARD_PRIORITY_SYMBOLS);
  const priorityEntries = REWARD_PRIORITY_SYMBOLS.map((sym) => {
    const entry = HARD_ASSET_CATALOG.find((asset) => asset.symbol === sym);
    if (!entry) {
      throw new Error(`Missing catalog entry for reward priority symbol ${sym}`);
    }
    return entry;
  });
  const otherCryptoEntries = HARD_ASSET_CATALOG.filter(
    (asset) =>
      !prioritySet.has(asset.symbol) &&
      asset.category !== 'equity' &&
      asset.category !== 'preipo',
  );
  const stockEntries = HARD_ASSET_CATALOG.filter(
    (asset) =>
      !prioritySet.has(asset.symbol) &&
      (asset.category === 'equity' || asset.category === 'preipo'),
  );
  return [...priorityEntries, ...otherCryptoEntries, ...stockEntries];
})();

export type LaunchRewardGroupLabel = 'Same as pair' | 'Crypto' | 'Gold' | 'Stocks';

export const LAUNCH_REWARD_GROUP_ORDER: readonly LaunchRewardGroupLabel[] = [
  'Same as pair',
  'Crypto',
  'Gold',
  'Stocks',
];

export interface LaunchDividendRewardOption {
  readonly address: Address;
  readonly symbol: string;
  readonly label: string;
  readonly dot: `#${string}`;
  readonly isSameAsPair: boolean;
  readonly sublabel: string;
  readonly group: LaunchRewardGroupLabel;
}

export interface LaunchDividendRewardGroup {
  readonly label: LaunchRewardGroupLabel;
  readonly items: readonly LaunchDividendRewardOption[];
}

function resolveRewardGroup(
  address: Address,
  isSameAsPair: boolean,
): LaunchRewardGroupLabel {
  if (isSameAsPair) return 'Same as pair';
  const normalized = getAddress(address);
  const entry = HARD_ASSET_CATALOG.find(
    (item) => getAddress(item.address) === normalized,
  );
  if (entry?.category === 'metal') return 'Gold';
  if (entry?.category === 'equity' || entry?.category === 'preipo') return 'Stocks';
  return 'Crypto';
}

function isBlockedHypeWhypeCombo(pairAddress: Address, rewardAddress: Address): boolean {
  const whype = getAddress(ELYSIUM_ADDRESSES.WHYPE);
  return (
    (pairAddress === zeroAddress && rewardAddress === whype) ||
    (pairAddress === whype && rewardAddress === zeroAddress)
  );
}

/**
 * Returns non-pair reward candidates whose conversion from `pairAddress` must be verified
 * via `AssetRegistry.getPairRoute` or `HardAssetFiller.rateBounds`.
 */
export function getLaunchRewardRouteCandidates(
  pairAddress: Address,
): readonly (typeof DIVIDEND_REWARD_OPTIONS)[number][] {
  const normalizedPair = getAddress(pairAddress);
  return DIVIDEND_REWARD_OPTIONS.filter((asset) => {
    const addr = getAddress(asset.address);
    if (addr === normalizedPair) return false;
    if (isBlockedHypeWhypeCombo(normalizedPair, addr)) return false;
    return true;
  });
}

/** Groups flat dividend reward options under Same as pair, Crypto, Gold, and Stocks, omitting empty groups. */
export function groupLaunchDividendRewardOptions(
  options: readonly LaunchDividendRewardOption[],
): readonly LaunchDividendRewardGroup[] {
  return LAUNCH_REWARD_GROUP_ORDER.map((label) => ({
    label,
    items: options.filter((option) => option.group === label),
  })).filter((group) => group.items.length > 0);
}

/** Resolves human-facing display metadata for a launch pair or reward asset address. */
export function resolveLaunchAssetDisplay(address: Address): {
  readonly symbol: string;
  readonly label: string;
  readonly dot: `#${string}`;
} {
  const normalized = getAddress(address);
  const entry = HARD_ASSET_CATALOG.find(
    (item) => getAddress(item.address) === normalized,
  );
  const symbol = entry?.symbol ?? (normalized === zeroAddress ? 'HYPE' : 'ASSET');
  const display = LAUNCH_PAIR_DISPLAY[symbol];
  return {
    symbol,
    label: display?.label ?? entry?.name ?? symbol,
    dot: display?.dot ?? entry?.accentColor ?? '#E9B10C',
  };
}

/** Formats reward asset names in preview sentences (e.g. "gold", "bitcoin", "HYPE", "NVIDIA"). */
export function formatLaunchRewardPhrase(label: string): string {
  return /^(Gold|Bitcoin|Ether)$/.test(label) ? label.toLowerCase() : label;
}

/**
 * Returns the deduplicated dividend reward options for the given pair asset:
 * first the pair asset itself ("same as pair", when reward-enabled), followed by every
 * active reward asset in canonical order (HYPE, KNTQ, Gold, Bitcoin, Ether, remaining crypto,
 * then stocks in registry order) that is both reward-enabled and payable today
 * (A == P, live V3 route, or stocked HardAssetFiller with a fresh chain-time rate;
 * gold additionally requires non-zero totalSupply).
 * Fails closed (`[]`) whenever either availability set is missing or null.
 * Native HYPE is always represented as `zeroAddress` (never WHYPE).
 */
export function getLaunchDividendRewardOptions(
  pairAddress: Address,
  enabledRewardAddresses?: ReadonlySet<string> | null,
  payableRewardAddresses?: ReadonlySet<string> | null,
): readonly LaunchDividendRewardOption[] {
  if (!enabledRewardAddresses || !payableRewardAddresses) {
    return [];
  }
  const normalizedPair = getAddress(pairAddress);
  const rawCandidates: Address[] = [
    normalizedPair,
    ...DIVIDEND_REWARD_OPTIONS.map((asset) => getAddress(asset.address)),
  ];

  const seen = new Set<string>();
  const out: LaunchDividendRewardOption[] = [];

  for (const candidate of rawCandidates) {
    const addr = getAddress(candidate);
    const lower = addr.toLowerCase();
    if (seen.has(lower)) continue;
    if (isBlockedHypeWhypeCombo(normalizedPair, addr)) continue;
    if (!enabledRewardAddresses.has(lower)) continue;
    const isSameAsPair = addr === normalizedPair;
    if (isGoldAssetAddress(addr) && !payableRewardAddresses.has(lower)) continue;
    if (!isSameAsPair && !payableRewardAddresses.has(lower)) continue;
    seen.add(lower);
    const display = resolveLaunchAssetDisplay(addr);
    out.push({
      address: addr,
      symbol: display.symbol,
      label: display.label,
      dot: display.dot,
      isSameAsPair,
      sublabel: isSameAsPair ? 'same as pair' : display.symbol,
      group: resolveRewardGroup(addr, isSameAsPair),
    });
  }

  return out;
}

/** Parses newline-delimited `0x... <percent>` lines into `TeamSplitRowInput[]` (100% === 10,000 bps). */
export function parseTeamSplitsTextarea(raw: string): readonly TeamSplitRowInput[] {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  return lines.map((line) => {
    const parts = line
      .replace(/,/g, ' ')
      .replace(/:/g, ' ')
      .split(/\s+/)
      .filter((part) => part.length > 0);
    const account = parts[0] ?? '';
    const rawPct = (parts[1] ?? '').replace(/%$/, '');
    if (rawPct.length === 0) {
      return { account, bps: '' };
    }
    const pct = Number(rawPct);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
      return { account, bps: rawPct };
    }
    return { account, bps: String(Math.round(pct * 100)) };
  });
}

/** Formats `TeamSplitRowInput[]` back to human-readable `0x... <percent>` lines for textarea editing. */
export function formatTeamSplitsTextarea(rows: readonly TeamSplitRowInput[]): string {
  return rows
    .filter((row) => row.account.trim().length > 0 || row.bps.trim().length > 0)
    .map((row) => {
      const bpsNum = Number(row.bps.trim());
      const pct = Number.isFinite(bpsNum) && bpsNum > 0 ? formatSplitPercent(bpsNum) : row.bps.trim();
      return `${row.account.trim()} ${pct}`.trim();
    })
    .join('\n');
}

export interface LaunchFeeBreakdown {
  readonly totalFeeBps: number;
  readonly protocolBps: number;
  readonly creatorBps: number;
  readonly pourBuybackBps: number;
  readonly referralBps: number;
  readonly treasuryBps: number;
  readonly arenaBps: number;
}

/** Computes exact Solidity-parity fee split breakdown in basis points via `@pour/shared` `computeFeeSplits`. */
export function computeLaunchFeeBreakdown(
  totalFeeBps: number,
  isNativeHype: boolean,
): LaunchFeeBreakdown {
  const safeBase = BigInt(Math.max(Number(PROTOCOL_FEE_BPS), Math.round(totalFeeBps)));
  const splits = computeFeeSplits({
    totalFee: safeBase,
    effectiveFeeBps: safeBase,
    baseFeeBps: safeBase,
    isNativeHype,
    hasReferrer: true,
  });

  return {
    totalFeeBps: Number(safeBase),
    protocolBps: Number(splits.protocolFee),
    creatorBps: Number(splits.creatorFee),
    pourBuybackBps: Number(splits.pourCut),
    referralBps: Number(splits.actualRefCut),
    treasuryBps: Number(splits.treasuryCut),
    arenaBps: Number(splits.arenaTotal),
  };
}

export interface TeamSplitRowInput {
  readonly account: string;
  readonly bps: string;
}

export interface NormalizedTeamSplit {
  readonly account: Address;
  readonly bps: number;
}

export interface TeamSplitValidationResult {
  readonly valid: boolean;
  readonly totalBps: number;
  readonly error: string | null;
  readonly normalizedSplits: readonly NormalizedTeamSplit[];
}

function formatSplitPercent(bps: number): string {
  return (bps / 100).toFixed(2).replace(/\.?0+$/, '');
}

/** Validates 1..5 team/CTO split rows against Solidity `LaunchFactory` (`sum === 10,000 bps` / 100%, non-zero accounts). */
export function validateTeamSplits(
  rows: readonly TeamSplitRowInput[],
): TeamSplitValidationResult {
  if (rows.length === 0 || rows.length > MAX_TEAM_SPLITS) {
    return {
      valid: false,
      totalBps: 0,
      error: `Provide between 1 and ${MAX_TEAM_SPLITS} recipient wallets.`,
      normalizedSplits: [],
    };
  }

  let totalBps = 0;
  const normalizedSplits: NormalizedTeamSplit[] = [];
  const seenAccounts = new Set<string>();

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const rawAccount = row.account.trim();
    if (!isAddress(rawAccount)) {
      return {
        valid: false,
        totalBps,
        error: `Recipient #${i + 1} needs a valid 0x wallet address.`,
        normalizedSplits: [],
      };
    }
    const account = getAddress(rawAccount);
    if (account === zeroAddress) {
      return {
        valid: false,
        totalBps,
        error: `Recipient #${i + 1} cannot be the zero address.`,
        normalizedSplits: [],
      };
    }
    const lower = account.toLowerCase();
    if (seenAccounts.has(lower)) {
      return {
        valid: false,
        totalBps,
        error: `Recipient #${i + 1} duplicates an earlier wallet address.`,
        normalizedSplits: [],
      };
    }
    seenAccounts.add(lower);

    const parsedBps = Number(row.bps.trim());
    if (!Number.isInteger(parsedBps) || parsedBps <= 0 || parsedBps > Number(BPS_DENOMINATOR)) {
      return {
        valid: false,
        totalBps,
        error: `Recipient #${i + 1} share must be between 0.01% and 100%.`,
        normalizedSplits: [],
      };
    }

    totalBps += parsedBps;
    normalizedSplits.push({ account, bps: parsedBps });
  }

  if (totalBps !== Number(BPS_DENOMINATOR)) {
    return {
      valid: false,
      totalBps,
      error: `Team shares must total 100% (currently ${formatSplitPercent(totalBps)}%).`,
      normalizedSplits: [],
    };
  }

  return {
    valid: true,
    totalBps,
    error: null,
    normalizedSplits,
  };
}

/** Validates the two immutable Marketing (15%) and Treasury (15%) wallets for `VaultMode.POUR_SPLIT` (50/20/15/15). */
export function validatePourSplitWallets(
  marketingWallet: string,
  treasuryWallet: string,
): TeamSplitValidationResult {
  const fixedTotalBps = Number(
    POUR_SPLIT_BURN_BPS +
      POUR_SPLIT_DIVIDEND_BPS +
      POUR_SPLIT_MARKETING_BPS +
      POUR_SPLIT_TREASURY_BPS,
  );
  const rawMarketing = marketingWallet.trim();
  const rawTreasury = treasuryWallet.trim();

  if (!isAddress(rawMarketing)) {
    return {
      valid: false,
      totalBps: fixedTotalBps,
      error: 'Marketing wallet needs a valid 0x address.',
      normalizedSplits: [],
    };
  }
  const marketing = getAddress(rawMarketing);
  if (marketing === zeroAddress) {
    return {
      valid: false,
      totalBps: fixedTotalBps,
      error: 'Marketing wallet cannot be the zero address.',
      normalizedSplits: [],
    };
  }

  if (!isAddress(rawTreasury)) {
    return {
      valid: false,
      totalBps: fixedTotalBps,
      error: 'Treasury wallet needs a valid 0x address.',
      normalizedSplits: [],
    };
  }
  const treasury = getAddress(rawTreasury);
  if (treasury === zeroAddress) {
    return {
      valid: false,
      totalBps: fixedTotalBps,
      error: 'Treasury wallet cannot be the zero address.',
      normalizedSplits: [],
    };
  }
  if (marketing === treasury) {
    return {
      valid: false,
      totalBps: fixedTotalBps,
      error: 'Marketing and Treasury wallets must be different addresses.',
      normalizedSplits: [],
    };
  }

  return {
    valid: fixedTotalBps === Number(BPS_DENOMINATOR),
    totalBps: fixedTotalBps,
    error: null,
    normalizedSplits: [
      { account: marketing, bps: Number(POUR_SPLIT_MARKETING_BPS) },
      { account: treasury, bps: Number(POUR_SPLIT_TREASURY_BPS) },
    ],
  };
}

export interface SaltPreviewInput {
  readonly creator?: Address | string | null;
  readonly launchFactory?: Address | null;
  readonly memeTokenImpl?: Address | null;
  readonly startNonce?: bigint;
}

export interface SaltPreviewResult {
  readonly userSalt: Hex;
  readonly effectiveSalt: Hex;
  readonly predictedAddress: Address;
  readonly iterations: number;
  readonly isPreview: boolean;
}

const DEFAULT_PREVIEW_SALT: SaltPreviewResult = {
  userSalt: '0x0000000000000000000000000000000000000000000000000000000000010c2c',
  effectiveSalt: '0xb2871117a1eea794576e1a57cef1d88381b6c035dd84af9d70252164edd7f8f9',
  predictedAddress: getAddress('0xca698246De27dD1e96B90Ac39768f2721853901D'),
  iterations: 68_653,
  isPreview: true,
};

/** Deterministically mines a local creator-bound `0x...901d` EIP-1167 salt via `@pour/shared` `mineVanitySalt`. */
export function createSaltPreview(input: SaltPreviewInput = {}): SaltPreviewResult {
  const hasLiveFactory =
    Boolean(input.launchFactory) &&
    input.launchFactory !== zeroAddress &&
    Boolean(input.memeTokenImpl) &&
    input.memeTokenImpl !== zeroAddress;

  const deployer = hasLiveFactory ? getAddress(input.launchFactory!) : PREVIEW_LAUNCH_FACTORY;
  const implementation = hasLiveFactory
    ? getAddress(input.memeTokenImpl!)
    : PREVIEW_MEME_TOKEN_IMPL;

  const rawCreator = input.creator && isAddress(input.creator) ? getAddress(input.creator) : zeroAddress;
  const creator = rawCreator === zeroAddress ? PREVIEW_CREATOR_ADDRESS : rawCreator;
  const startNonce = input.startNonce ?? 0n;

  if (!hasLiveFactory && creator === PREVIEW_CREATOR_ADDRESS && startNonce === 0n) {
    return DEFAULT_PREVIEW_SALT;
  }

  const mined = mineVanitySalt({
    implementation,
    deployer,
    creator,
    suffix: DEFAULT_VANITY_SUFFIX,
    mask: DEFAULT_VANITY_MASK,
    startNonce,
  });

  return {
    ...mined,
    isPreview: !hasLiveFactory || rawCreator === zeroAddress,
  };
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const XSS_POLYGLOT_PATTERN =
  /<(?:svg|script|html|iframe|object|embed|foreignobject)\b|<!doctype\b|<\?xml\b/i;

function readUint32BE(buf: Uint8Array, offset: number): number {
  return (
    (((buf[offset] ?? 0) << 24) |
      ((buf[offset + 1] ?? 0) << 16) |
      ((buf[offset + 2] ?? 0) << 8) |
      (buf[offset + 3] ?? 0)) >>>
    0
  );
}

function readUint32LE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] ?? 0) |
      ((buf[offset + 1] ?? 0) << 8) |
      ((buf[offset + 2] ?? 0) << 16) |
      ((buf[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function readAscii(buf: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i += 1) {
    out += String.fromCharCode(buf[i] ?? 0);
  }
  return out;
}

function isPngBytes(buf: Uint8Array): boolean {
  if (buf.length < 33) return false;
  for (let i = 0; i < PNG_MAGIC.length; i += 1) {
    if (buf[i] !== PNG_MAGIC[i]) return false;
  }
  if (readUint32BE(buf, 8) !== 13) return false;
  if (readAscii(buf, 12, 16) !== 'IHDR') return false;
  return readUint32BE(buf, 16) > 0 && readUint32BE(buf, 20) > 0;
}

function isJpegBytes(buf: Uint8Array): boolean {
  if (buf.length < 16) return false;
  if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff || (buf[3] ?? 0) < 0xc0) {
    return false;
  }
  return buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9;
}

function isWebpBytes(buf: Uint8Array): boolean {
  if (buf.length < 20) return false;
  if (readAscii(buf, 0, 4) !== 'RIFF') return false;
  const riffSize = readUint32LE(buf, 4);
  if (riffSize < 12 || riffSize > buf.length - 8) return false;
  if (readAscii(buf, 8, 12) !== 'WEBP') return false;
  const chunk = readAscii(buf, 12, 16);
  return chunk === 'VP8 ' || chunk === 'VP8L' || chunk === 'VP8X';
}

export interface ImageValidationResult {
  readonly valid: boolean;
  readonly mimeType: AllowedImageMimeType | null;
  readonly byteSize: number;
  readonly error: string | null;
}

/** Validates raw token icon bytes as PNG, JPEG, or WebP (`<= 2 MB`), rejecting polyglot markup. */
export function validateTokenImageBuffer(
  bytes: Uint8Array,
  declaredMimeType?: string,
): ImageValidationResult {
  if (bytes.length === 0) {
    return {
      valid: false,
      mimeType: null,
      byteSize: 0,
      error: 'Selected image file is empty.',
    };
  }
  if (bytes.length > MAX_TOKEN_IMAGE_BYTES) {
    return {
      valid: false,
      mimeType: null,
      byteSize: bytes.length,
      error: 'Token image must be 2 MB or smaller.',
    };
  }

  let detected: AllowedImageMimeType | null = null;
  if (isPngBytes(bytes)) {
    detected = 'image/png';
  } else if (isJpegBytes(bytes)) {
    detected = 'image/jpeg';
  } else if (isWebpBytes(bytes)) {
    detected = 'image/webp';
  }

  if (detected === null) {
    if (
      declaredMimeType &&
      !['image/png', 'image/jpeg', 'image/webp'].includes(declaredMimeType)
    ) {
      return {
        valid: false,
        mimeType: null,
        byteSize: bytes.length,
        error: 'Only PNG, JPEG, and WebP images are supported.',
      };
    }
    return {
      valid: false,
      mimeType: null,
      byteSize: bytes.length,
      error: 'File content is not a valid PNG, JPEG, or WebP image.',
    };
  }

  const latin1 =
    typeof TextDecoder !== 'undefined'
      ? new TextDecoder('latin1').decode(bytes)
      : Array.from(bytes, (b) => String.fromCharCode(b)).join('');
  if (XSS_POLYGLOT_PATTERN.test(latin1)) {
    return {
      valid: false,
      mimeType: null,
      byteSize: bytes.length,
      error: 'Image contains unsupported embedded script or markup tags.',
    };
  }

  return {
    valid: true,
    mimeType: detected,
    byteSize: bytes.length,
    error: null,
  };
}

/** Computes lowercase hex SHA-256 digest of binary token image bytes using Web Crypto. */
export async function computeImageSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** Builds canonical EIP-191 image upload message matching `services/api/src/images.ts` verbatim. */
export function buildImageUploadMessage(input: {
  readonly chainId: number;
  readonly tokenAddress: Address;
  readonly sha256: string;
  readonly timestamp: number;
}): string {
  const tokenLower = getAddress(input.tokenAddress).toLowerCase();
  return `POUR:IMAGE_UPLOAD:${input.chainId}:${tokenLower}:${input.sha256.toLowerCase()}:${input.timestamp}`;
}

export interface BuildLaunchArgsInput {
  readonly name: string;
  readonly symbol: string;
  readonly quoteAsset: Address;
  readonly totalFeeBps: LaunchFeeTier;
  readonly antiSniperEnabled: boolean;
  readonly vaultMode: VaultModeId;
  readonly dividendRewardAsset: Address;
  readonly xHandle: string;
  readonly teamSplits: readonly NormalizedTeamSplit[];
  readonly ctoOriginAddress: Address | null;
  readonly userSalt: Hex;
  readonly saltSig: Hex;
  readonly saltDeadline: bigint;
  readonly devBuyQuoteWei: bigint;
  readonly minDevTokensOut: bigint;
}

export interface BuiltLaunchContractCall {
  readonly params: {
    readonly name: string;
    readonly symbol: string;
    readonly quoteAsset: Address;
    readonly totalFeeBps: number;
    readonly antiSniperEnabled: boolean;
    readonly vaultMode: number;
    readonly dividendRewardAsset: Address;
    readonly xHandleHash: Hex;
    readonly teamSplits: readonly NormalizedTeamSplit[];
    readonly ctoOriginAddress: Address;
    readonly userSalt: Hex;
    readonly saltSig: Hex;
    readonly saltDeadline: bigint;
    readonly devBuyQuote: bigint;
    readonly minDevTokensOut: bigint;
  };
  readonly value: bigint;
}

/** Builds exact `LaunchFactory.launch(p)` arguments and `msg.value` matching Solidity 1:1. */
export function buildLaunchContractArgs(input: BuildLaunchArgsInput): BuiltLaunchContractCall {
  const name = input.name.trim();
  const symbol = input.symbol.trim().toUpperCase();
  if (name.length === 0 || name.length > 64) {
    throw new RangeError('Token name must be 1 to 64 characters');
  }
  if (symbol.length === 0 || symbol.length > 16) {
    throw new RangeError('Token symbol must be 1 to 16 characters');
  }
  if (!LAUNCH_FEE_TIERS.includes(input.totalFeeBps)) {
    throw new RangeError('Swap fee tier must be 100, 200, 300, or 500 bps');
  }
  if (input.devBuyQuoteWei < 0n) {
    throw new RangeError('Launch buy amount cannot be negative');
  }

  const quoteAsset = getAddress(input.quoteAsset);
  const usesDividends = input.vaultMode === 0 || input.vaultMode === 2 || input.vaultMode === 5;
  const usesXEscrow = input.vaultMode === 1 || input.vaultMode === 2;
  const usesTeamSplits = input.vaultMode === 4 || input.vaultMode === 5;

  const dividendRewardAsset =
    input.vaultMode === 5
      ? zeroAddress
      : usesDividends
        ? getAddress(input.dividendRewardAsset)
        : zeroAddress;
  if (
    usesDividends &&
    ((quoteAsset === zeroAddress && dividendRewardAsset === getAddress(ELYSIUM_ADDRESSES.WHYPE)) ||
      (quoteAsset === getAddress(ELYSIUM_ADDRESSES.WHYPE) && dividendRewardAsset === zeroAddress))
  ) {
    throw new RangeError('Wrapped HYPE cannot pair with native HYPE as dividend asset');
  }

  if (input.vaultMode === 4) {
    const splitCheck = validateTeamSplits(
      input.teamSplits.map((row) => ({ account: row.account, bps: String(row.bps) })),
    );
    if (!splitCheck.valid) {
      throw new RangeError(splitCheck.error ?? 'Invalid team split configuration');
    }
  }

  if (input.vaultMode === 5) {
    const [marketing, treasury] = input.teamSplits;
    if (
      input.teamSplits.length !== 2 ||
      !marketing ||
      !treasury ||
      marketing.account === zeroAddress ||
      treasury.account === zeroAddress ||
      getAddress(marketing.account) === getAddress(treasury.account) ||
      marketing.bps !== Number(POUR_SPLIT_MARKETING_BPS) ||
      treasury.bps !== Number(POUR_SPLIT_TREASURY_BPS)
    ) {
      throw new RangeError('POUR Split requires distinct valid Marketing (15%) and Treasury (15%) wallets');
    }
  }

  const xHandleHash = usesXEscrow ? hashXHandle(input.xHandle) : zeroHash;
  const teamSplits = usesTeamSplits ? input.teamSplits : [];
  const ctoOriginAddress = input.ctoOriginAddress ? getAddress(input.ctoOriginAddress) : zeroAddress;

  const devBuyQuote = input.devBuyQuoteWei > 0n ? input.devBuyQuoteWei : 0n;
  const minDevTokensOut =
    devBuyQuote > 0n ? (input.minDevTokensOut > 0n ? input.minDevTokensOut : 1n) : 0n;
  const value = quoteAsset === zeroAddress ? devBuyQuote : 0n;

  return {
    params: {
      name,
      symbol,
      quoteAsset,
      totalFeeBps: input.totalFeeBps,
      antiSniperEnabled: input.antiSniperEnabled,
      vaultMode: input.vaultMode,
      dividendRewardAsset,
      xHandleHash,
      teamSplits,
      ctoOriginAddress,
      userSalt: input.userSalt,
      saltSig: input.saltSig,
      saltDeadline: input.saltSig !== '0x' && input.saltSig.length > 2 ? input.saltDeadline : 0n,
      devBuyQuote,
      minDevTokensOut,
    },
    value,
  };
}

export const BURN_VAULT_ADDRESS = DEAD_ADDRESS;
