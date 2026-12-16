import { type Address, type Hex, encodeAbiParameters, getAddress, keccak256, zeroAddress } from 'viem';
import { ELYSIUM_ADDRESSES, V4_DIVIDEND_ROUTED_ADDRESS_SET } from './chain.js';

/** Canonical live Uniswap V4 `HYPE/USDC` pool on Elysium `PoolManager` (`currency0 = address(0)`, `currency1 = USDC`). */
export const V4_HYPE_USDC_POOL_ID: Hex =
  '0xb3032695ffb0a66e6342876dd2386835471466cb2bb70f341947d98a69e265cc';

/** Canonical zero-hook `XAUt0/USDC` (`fee=3000`, `tickSpacing=60`) Uniswap V4 pool ID on Elysium `PoolManager`. */
export const V4_XAUT0_USDC_POOL_ID: Hex = keccak256(
  encodeAbiParameters(
    [
      { type: 'address' },
      { type: 'address' },
      { type: 'uint24' },
      { type: 'int24' },
      { type: 'address' },
    ],
    [ELYSIUM_ADDRESSES.XAUT0, ELYSIUM_ADDRESSES.USDC, 3000, 60, zeroAddress],
  ),
);

/** First-wave main dividend assets stocked in `HardAssetFiller` from day one. */
export const FILLER_MAIN_ASSET_SYMBOLS = [
  'UBTC',
  'XAUt0',
  'EQTSLA',
  'EQSPCX',
  'wNVDAx',
  'wSPYx',
  'wQQQx',
] as const;

export type FillerMainAssetSymbol = (typeof FILLER_MAIN_ASSET_SYMBOLS)[number];

/** Quote currencies supported for `HardAssetFiller` rate publication (`HYPE` and `USDC`). */
export const FILLER_QUOTE_ASSETS: readonly Address[] = [
  ELYSIUM_ADDRESSES.HYPE,
  ELYSIUM_ADDRESSES.USDC,
] as const;

export const DEFAULT_FILLER_LOW_STOCK_DAYS = 3;
export const DEFAULT_FILLER_FILL_WINDOW_DAYS = 7;

export interface FillerAssetPoolSpec {
  readonly symbol: string;
  readonly address: Address;
  readonly decimals: number;
  readonly isMainAsset: boolean;
  /** Quote side of the Uniswap V4 price-source pool (`USDC` or `WHYPE`). */
  readonly v4Quote: Address;
  /** Canonical Uniswap V4 `PoolId` on Elysium `PoolManager` (`0xE2e1...23F1`). */
  readonly v4PoolId: Hex;
}

/**
 * All 20 `HardAssetFiller`-routed dividend assets paired with their verified Elysium Uniswap V4 price pools.
 * Main wave assets are flagged with `isMainAsset = true`; the remaining 13 keep governance bounds and stay unstocked until funded.
 */
export const FILLER_ASSET_SPECS: readonly FillerAssetPoolSpec[] = [
  // First-wave main assets (7)
  {
    symbol: 'UBTC',
    address: ELYSIUM_ADDRESSES.UBTC,
    decimals: 8,
    isMainAsset: true,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0xbad870841fd23f46b4bf4dd61104de6421a3361eb917a944b46799814c6eaf6c',
  },
  {
    symbol: 'XAUt0',
    address: ELYSIUM_ADDRESSES.XAUT0,
    decimals: 6,
    isMainAsset: true,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: V4_XAUT0_USDC_POOL_ID,
  },
  {
    symbol: 'EQTSLA',
    address: ELYSIUM_ADDRESSES.EQTSLA,
    decimals: 8,
    isMainAsset: true,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0xef31eb055aa2690e926370e4c924fca526bc6659883f8758fa0a84057d3485cb',
  },
  {
    symbol: 'EQSPCX',
    address: ELYSIUM_ADDRESSES.EQSPCX,
    decimals: 8,
    isMainAsset: true,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0x8933f608cfc472951e481dd4011e00e65506e51c627bfd119de0ac147b795eea',
  },
  {
    symbol: 'wNVDAx',
    address: ELYSIUM_ADDRESSES.WNVDAX,
    decimals: 18,
    isMainAsset: true,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0x6547eea17cc285cac8310de7e87f41e0b172b8609c17e38fbfd81cd30c81f7bc',
  },
  {
    symbol: 'wSPYx',
    address: ELYSIUM_ADDRESSES.WSPYX,
    decimals: 18,
    isMainAsset: true,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0x2bd3c32637912a6fa1186cf3e15b205da139dbe3dda0f260a4fc0bfa50cb7d43',
  },
  {
    symbol: 'wQQQx',
    address: ELYSIUM_ADDRESSES.WQQQX,
    decimals: 18,
    isMainAsset: true,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0xa5b516e939c386139a3abca4ad8abf18b063d20d4339062825f0a4ec7fe0880b',
  },
  // Extended assets (13, unstocked by default; become active automatically once funded)
  {
    symbol: 'KNTQ',
    address: ELYSIUM_ADDRESSES.KNTQ,
    decimals: 18,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0xc22f862224bc03d2f8c98ab0521571526b9ea5fc2203641faf2301ba9fadfd59',
  },
  {
    symbol: 'kHYPE',
    address: ELYSIUM_ADDRESSES.KHYPE,
    decimals: 18,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.WHYPE,
    v4PoolId: '0x890fc38d3b7ce4482eaab02250be48f596aec0b60c10f29fa2d1ccf356c3740c',
  },
  {
    symbol: 'UETH',
    address: ELYSIUM_ADDRESSES.UETH,
    decimals: 18,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0xb265a59bfb53b9e6813bff1264eb6c1d98b57ed8e48b10b3458bdf4511f3e576',
  },
  {
    symbol: 'EQNVDA',
    address: ELYSIUM_ADDRESSES.EQNVDA,
    decimals: 8,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0xf07e9062c064d8631f8e2eb89a5070b0775e13a4ad859f6692c77ccecc1fb082',
  },
  {
    symbol: 'EQANT',
    address: ELYSIUM_ADDRESSES.EQANT,
    decimals: 8,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0xca649062a508eee68b5ddd7719ddbcb331cf74013c29e4ada5b0dcef43dc0228',
  },
  {
    symbol: 'EQSPY',
    address: ELYSIUM_ADDRESSES.EQSPY,
    decimals: 8,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0x27576f28e206d5d4df94ad64acf57fdaeea5e4353b35766f0b73bc54c7220517',
  },
  {
    symbol: 'EQQQQ',
    address: ELYSIUM_ADDRESSES.EQQQQ,
    decimals: 8,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0x4231a7abbd74ac27469c60e639b3e3487bf735c2f25af51ca5f0ca7d55a0c150',
  },
  {
    symbol: 'EQAAPL',
    address: ELYSIUM_ADDRESSES.EQAAPL,
    decimals: 8,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0x4fbad8735628d7cc0017f1bc0c7ab465af51499722bcfa7adddc653f7a088a99',
  },
  {
    symbol: 'EQAMZN',
    address: ELYSIUM_ADDRESSES.EQAMZN,
    decimals: 8,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0x14b3a25db305ec7ee98f6c490fbd8dd29eedc6b409a9876b18cd583ce3be2b5d',
  },
  {
    symbol: 'EQGOOG',
    address: ELYSIUM_ADDRESSES.EQGOOG,
    decimals: 8,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0xc006097cf1406da793492ef72792bef23ae9dca18ba780025856d288c4db7d49',
  },
  {
    symbol: 'EQMETA',
    address: ELYSIUM_ADDRESSES.EQMETA,
    decimals: 8,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0x2b9e6ba3ea34d047e4ea82c864270b652f81c2ce34d57e11788a3da6d8333f0d',
  },
  {
    symbol: 'EQMSFT',
    address: ELYSIUM_ADDRESSES.EQMSFT,
    decimals: 8,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0x6c518f264432a41de9280b5d6efb4185d1fc00df302f07b8ff5e0def5d3d9938',
  },
  {
    symbol: 'EQMU',
    address: ELYSIUM_ADDRESSES.EQMU,
    decimals: 8,
    isMainAsset: false,
    v4Quote: ELYSIUM_ADDRESSES.USDC,
    v4PoolId: '0xf695bb4c78e9b6bff477e9cb8330abb9de8b82c10fff479c4e80de4c8ad2e9e5',
  },
] as const;

export const FILLER_MAIN_ASSET_ADDRESSES: ReadonlySet<Address> = new Set(
  FILLER_ASSET_SPECS.filter((spec) => spec.isMainAsset).map((spec) => getAddress(spec.address)),
);

/** Dividend assets without a live Uniswap V4/V3 pool that convert exclusively via `HardAssetFiller`. */
export const FILLER_ONLY_ASSET_ADDRESSES: ReadonlySet<string> = new Set(
  FILLER_ASSET_SPECS.filter((spec) => !V4_DIVIDEND_ROUTED_ADDRESS_SET.has(spec.address.toLowerCase())).map((spec) =>
    getAddress(spec.address).toLowerCase(),
  ),
);

export interface FillerStockEvaluationInput {
  readonly balance: bigint;
  readonly recentRewardOut: bigint;
  readonly recentFillsCount: number;
  readonly windowDays: number;
  readonly lowStockDays: number;
  readonly isMainAsset: boolean;
}

export interface FillerStockEvaluation {
  readonly avgDailyOut: bigint;
  readonly daysRemaining: number | null;
  readonly lowStock: boolean;
  readonly reason: 'ok' | 'low_coverage' | 'zero_main_stock';
}

/**
 * Shared deterministic stock-health evaluation used by both `services/keeper` and `services/api`.
 * - With recent fills (`recentFillsCount > 0 && recentRewardOut > 0n`): warns when balance covers fewer than `lowStockDays` of average daily fills.
 * - With no recent fills: warns only when balance is zero for a first-wave main asset.
 */
export function evaluateFillerAssetStock(input: FillerStockEvaluationInput): FillerStockEvaluation {
  const windowDays = Math.max(1, Math.floor(input.windowDays));
  const lowStockDays = Math.max(1, Math.floor(input.lowStockDays));
  const balance = input.balance < 0n ? 0n : input.balance;
  const recentRewardOut = input.recentRewardOut < 0n ? 0n : input.recentRewardOut;

  if (input.recentFillsCount > 0 && recentRewardOut > 0n) {
    const windowBig = BigInt(windowDays);
    const lowDaysBig = BigInt(lowStockDays);
    const avgDailyOut = recentRewardOut / windowBig;
    // Scale by 100 before dividing to retain 2-decimal precision without floating-point overflow on 18-dec wei balances.
    const scaledDays = (balance * windowBig * 100n) / recentRewardOut;
    const daysRemaining =
      scaledDays > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER / 100 : Number(scaledDays) / 100;
    const lowStock = balance * windowBig < recentRewardOut * lowDaysBig;
    return {
      avgDailyOut,
      daysRemaining,
      lowStock,
      reason: lowStock ? 'low_coverage' : 'ok',
    };
  }

  if (input.isMainAsset && balance === 0n) {
    return {
      avgDailyOut: 0n,
      daysRemaining: 0,
      lowStock: true,
      reason: 'zero_main_stock',
    };
  }

  return {
    avgDailyOut: 0n,
    daysRemaining: null,
    lowStock: false,
    reason: 'ok',
  };
}
