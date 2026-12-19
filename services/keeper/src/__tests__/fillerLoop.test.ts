import {
  ELYSIUM_ADDRESSES,
  type FillerAssetPoolSpec,
  V4_HYPE_USDC_POOL_ID,
} from '@pour/shared';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import {
  type FillerLoopGateway,
  type FillerRateBoundsOnChain,
  type FillerRateOnChain,
  type FillerRecentFillsStats,
  computeFillerSpotRatesFromV4,
  runFillerRateLoop,
} from '../fillerLoop.js';

// Verified live Elysium V4 slot0 prices from Task 18 fork snapshot:
// HYPE/USDC (~$62.29/HYPE), UBTC/USDC (~$44,811.85/BTC), kHYPE/WHYPE (~0.9724 kHYPE/HYPE).
const HYPE_USDC_SQRT_X96 = 625_200_000_000_000_000_000_000n;
const UBTC_USDC_SQRT_X96 = 3_742_683_737_801_520_050_950_047_406n;
const KHYPE_WHYPE_SQRT_X96 = 80_345_000_000_000_000_000_000_000_000n;

const UBTC_SPEC: FillerAssetPoolSpec = {
  symbol: 'UBTC',
  address: ELYSIUM_ADDRESSES.UBTC,
  decimals: 8,
  isMainAsset: true,
  v4Quote: ELYSIUM_ADDRESSES.USDC,
  v4PoolId: '0xbad870841fd23f46b4bf4dd61104de6421a3361eb917a944b46799814c6eaf6c',
};

const KHYPE_SPEC: FillerAssetPoolSpec = {
  symbol: 'kHYPE',
  address: ELYSIUM_ADDRESSES.KHYPE,
  decimals: 18,
  isMainAsset: false,
  v4Quote: ELYSIUM_ADDRESSES.WHYPE,
  v4PoolId: '0x890fc38d3b7ce4482eaab02250be48f596aec0b60c10f29fa2d1ccf356c3740c',
};

const TX_HASH: Hex = `0x${'ab'.repeat(32)}`;
const pairKey = (q: Address, r: Address) => `${getAddress(q)}:${getAddress(r)}`;

function createMockGateway(overrides: {
  sqrtPrices?: Record<string, bigint>;
  balances?: Record<string, bigint>;
  bounds?: Record<string, FillerRateBoundsOnChain>;
  rates?: Record<string, FillerRateOnChain>;
  fills?: ReadonlyMap<Address, FillerRecentFillsStats>;
}) {
  const sendSetRate = vi.fn().mockResolvedValue(TX_HASH);

  const gateway: FillerLoopGateway = {
    getV4SqrtPriceX96: vi.fn((poolId: Hex) => Promise.resolve(overrides.sqrtPrices?.[poolId.toLowerCase()] ?? 0n)),
    getInventoryBalance: vi.fn((rewardAsset: Address) => Promise.resolve(overrides.balances?.[getAddress(rewardAsset)] ?? 0n)),
    getRateBounds: vi.fn(
      (q: Address, r: Address) =>
        Promise.resolve(overrides.bounds?.[pairKey(q, r)] ?? { minRateE18: 0n, maxRateE18: 0n }),
    ),
    getRate: vi.fn(
      (q: Address, r: Address) =>
        Promise.resolve(overrides.rates?.[pairKey(q, r)] ?? {
          rewardPerQuoteE18: 0n,
          updatedAt: 0,
          maxAge: 0,
          spreadBps: 0,
        }),
    ),
    getRecentFillsSummary: vi.fn(() => Promise.resolve(overrides.fills ?? new Map())),
    sendSetRate,
  };

  return { gateway, sendSetRate };
}

describe('computeFillerSpotRatesFromV4', () => {
  it('computes exact HYPE and USDC rates for USDC-quoted (UBTC) and WHYPE-quoted (kHYPE) pools', () => {
    const ubtcRates = computeFillerSpotRatesFromV4({
      asset: UBTC_SPEC.address,
      v4Quote: UBTC_SPEC.v4Quote,
      assetSqrtPriceX96: UBTC_USDC_SQRT_X96,
      hypeUsdcSqrtPriceX96: HYPE_USDC_SQRT_X96,
    });
    expect(ubtcRates).not.toBeNull();
    // USDC -> UBTC ~= 2.2316e15 (inside [4e14, 1e16]); HYPE -> UBTC ~= 138,993 (inside [10_000, 2_000_000])
    expect(ubtcRates!.usdcRateE18).toBeGreaterThan(2_200_000_000_000_000n);
    expect(ubtcRates!.usdcRateE18).toBeLessThan(2_300_000_000_000_000n);
    expect(ubtcRates!.hypeRateE18).toBeGreaterThan(100_000n);
    expect(ubtcRates!.hypeRateE18).toBeLessThan(200_000n);

    const khypeRates = computeFillerSpotRatesFromV4({
      asset: KHYPE_SPEC.address,
      v4Quote: KHYPE_SPEC.v4Quote,
      assetSqrtPriceX96: KHYPE_WHYPE_SQRT_X96,
      hypeUsdcSqrtPriceX96: HYPE_USDC_SQRT_X96,
    });
    expect(khypeRates).not.toBeNull();
    // HYPE -> kHYPE ~= 0.9724e18 (inside [0.5e18, 1.5e18])
    expect(khypeRates!.hypeRateE18).toBeGreaterThan(900_000_000_000_000_000n);
    expect(khypeRates!.hypeRateE18).toBeLessThan(1_000_000_000_000_000_000n);
  });
});

describe('runFillerRateLoop', () => {
  const spot = computeFillerSpotRatesFromV4({
    asset: UBTC_SPEC.address,
    v4Quote: UBTC_SPEC.v4Quote,
    assetSqrtPriceX96: UBTC_USDC_SQRT_X96,
    hypeUsdcSqrtPriceX96: HYPE_USDC_SQRT_X96,
  })!;

  const ubtcBounds = {
    [`${zeroAddress}:${getAddress(UBTC_SPEC.address)}`]: { minRateE18: 10_000n, maxRateE18: 2_000_000n },
    [`${getAddress(ELYSIUM_ADDRESSES.USDC)}:${getAddress(UBTC_SPEC.address)}`]: {
      minRateE18: 400_000_000_000_000n,
      maxRateE18: 10_000_000_000_000_000n,
    },
  };

  it('refreshes stale rate when older than half of maxAge', async () => {
    const now = 1_750_005_000;
    const { gateway, sendSetRate } = createMockGateway({
      sqrtPrices: {
        [V4_HYPE_USDC_POOL_ID]: HYPE_USDC_SQRT_X96,
        [UBTC_SPEC.v4PoolId]: UBTC_USDC_SQRT_X96,
      },
      balances: { [getAddress(UBTC_SPEC.address)]: 5_000_000n },
      bounds: ubtcBounds,
      rates: {
        // Stale: updated 1800s ago (== maxAge / 2 for maxAge=3600)
        [pairKey(zeroAddress, UBTC_SPEC.address)]: {
          rewardPerQuoteE18: spot.hypeRateE18,
          updatedAt: now - 1_800,
          maxAge: 3_600,
          spreadBps: 50,
        },
        // Fresh: updated 100s ago with exact same rate
        [pairKey(ELYSIUM_ADDRESSES.USDC, UBTC_SPEC.address)]: {
          rewardPerQuoteE18: spot.usdcRateE18,
          updatedAt: now - 100,
          maxAge: 3_600,
          spreadBps: 50,
        },
      },
    });

    const result = await runFillerRateLoop({
      gateway,
      assets: [UBTC_SPEC],
      maxAgeSeconds: 3_600,
      spreadBps: 50,
      moveThresholdBps: 100,
      dryRun: false,
      now: () => now,
      logger: { warn: vi.fn(), info: vi.fn() },
    });

    expect(sendSetRate).toHaveBeenCalledTimes(1);
    expect(sendSetRate).toHaveBeenCalledWith({
      quoteAsset: zeroAddress,
      rewardAsset: getAddress(UBTC_SPEC.address),
      rewardPerQuoteE18: spot.hypeRateE18,
      maxAge: 3_600,
      spreadBps: 50,
    });
    expect(result.rateActions[0]?.action).toBe('set_rate');
    expect(result.rateActions[1]?.action).toBe('skipped_unchanged');
  });

  it('skips small price moves below threshold and refreshes moves at or above threshold', async () => {
    const now = 1_750_005_000;
    const smallMoveStored = (spot.hypeRateE18 * 10_050n) / 10_000n; // +50 bps (< 100 bps)
    const largeMoveStored = (spot.usdcRateE18 * 9_850n) / 10_000n; // -150 bps (>= 100 bps)

    const { gateway, sendSetRate } = createMockGateway({
      sqrtPrices: {
        [V4_HYPE_USDC_POOL_ID]: HYPE_USDC_SQRT_X96,
        [UBTC_SPEC.v4PoolId]: UBTC_USDC_SQRT_X96,
      },
      balances: { [getAddress(UBTC_SPEC.address)]: 5_000_000n },
      bounds: ubtcBounds,
      rates: {
        [pairKey(zeroAddress, UBTC_SPEC.address)]: {
          rewardPerQuoteE18: smallMoveStored,
          updatedAt: now - 60,
          maxAge: 3_600,
          spreadBps: 50,
        },
        [pairKey(ELYSIUM_ADDRESSES.USDC, UBTC_SPEC.address)]: {
          rewardPerQuoteE18: largeMoveStored,
          updatedAt: now - 60,
          maxAge: 3_600,
          spreadBps: 50,
        },
      },
    });

    const result = await runFillerRateLoop({
      gateway,
      assets: [UBTC_SPEC],
      maxAgeSeconds: 3_600,
      spreadBps: 50,
      moveThresholdBps: 100,
      dryRun: false,
      now: () => now,
      logger: { warn: vi.fn(), info: vi.fn() },
    });

    expect(sendSetRate).toHaveBeenCalledTimes(1);
    expect(result.rateActions[0]?.action).toBe('skipped_unchanged');
    expect(result.rateActions[1]?.action).toBe('set_rate');
    expect(result.rateActions[1]?.quoteAsset).toBe(getAddress(ELYSIUM_ADDRESSES.USDC));
  });

  it('skips and logs warning without sending tx when live price falls outside governance bounds', async () => {
    const now = 1_750_005_000;
    const warn = vi.fn();
    const { gateway, sendSetRate } = createMockGateway({
      sqrtPrices: {
        [V4_HYPE_USDC_POOL_ID]: HYPE_USDC_SQRT_X96,
        [UBTC_SPEC.v4PoolId]: UBTC_USDC_SQRT_X96,
      },
      balances: { [getAddress(UBTC_SPEC.address)]: 5_000_000n },
      bounds: {
        // Tight bounds that exclude the live spot price
        [pairKey(zeroAddress, UBTC_SPEC.address)]: { minRateE18: 1n, maxRateE18: 10n },
        [pairKey(ELYSIUM_ADDRESSES.USDC, UBTC_SPEC.address)]: { minRateE18: 1n, maxRateE18: 10n },
      },
    });

    const result = await runFillerRateLoop({
      gateway,
      assets: [UBTC_SPEC],
      dryRun: false,
      now: () => now,
      logger: { warn, info: vi.fn() },
    });

    expect(sendSetRate).not.toHaveBeenCalled();
    expect(result.rateActions.map((a) => a.action)).toEqual([
      'skipped_out_of_bounds',
      'skipped_out_of_bounds',
    ]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('skips assets with zero inventory and emits zero-stock warning only for main assets when no fills exist', async () => {
    const now = 1_750_005_000;
    const warn = vi.fn();
    const { gateway, sendSetRate } = createMockGateway({
      sqrtPrices: {
        [V4_HYPE_USDC_POOL_ID]: HYPE_USDC_SQRT_X96,
        [UBTC_SPEC.v4PoolId]: UBTC_USDC_SQRT_X96,
        [KHYPE_SPEC.v4PoolId]: KHYPE_WHYPE_SQRT_X96,
      },
      balances: {
        [getAddress(UBTC_SPEC.address)]: 0n,
        [getAddress(KHYPE_SPEC.address)]: 0n,
      },
      bounds: ubtcBounds,
    });

    const result = await runFillerRateLoop({
      gateway,
      assets: [UBTC_SPEC, KHYPE_SPEC],
      dryRun: false,
      now: () => now,
      logger: { warn, info: vi.fn() },
    });

    expect(sendSetRate).not.toHaveBeenCalled();
    expect(result.rateActions.every((a) => a.action === 'skipped_zero_inventory')).toBe(true);
    // Main asset UBTC with zero inventory triggers a warning; non-main kHYPE with zero inventory and no fills does not
    expect(result.lowStockWarnings).toHaveLength(1);
    expect(result.lowStockWarnings[0]?.symbol).toBe('UBTC');
    expect(result.lowStockWarnings[0]?.reason).toBe('zero_main_stock');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('emits low-stock warning when inventory covers fewer than FILLER_LOW_STOCK_DAYS of recent fills', async () => {
    const now = 1_750_005_000;
    const warn = vi.fn();
    // 700_000 satoshis filled over 7-day window => avgDailyOut = 100_000/day; balance 200_000 => 2.0 days (< 3 days)
    const { gateway } = createMockGateway({
      sqrtPrices: {
        [V4_HYPE_USDC_POOL_ID]: HYPE_USDC_SQRT_X96,
        [UBTC_SPEC.v4PoolId]: UBTC_USDC_SQRT_X96,
      },
      balances: { [getAddress(UBTC_SPEC.address)]: 200_000n },
      bounds: ubtcBounds,
      fills: new Map([
        [getAddress(UBTC_SPEC.address), { count: 4, totalRewardOut: 700_000n }],
      ]),
    });

    const result = await runFillerRateLoop({
      gateway,
      assets: [UBTC_SPEC],
      lowStockDays: 3,
      fillWindowDays: 7,
      dryRun: true,
      now: () => now,
      logger: { warn, info: vi.fn() },
    });

    expect(result.lowStockWarnings).toHaveLength(1);
    expect(result.lowStockWarnings[0]?.reason).toBe('low_coverage');
    expect(result.lowStockWarnings[0]?.daysRemaining).toBe(2);
    expect(result.lowStockWarnings[0]?.avgDailyOut).toBe(100_000n);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('suppresses zero-inventory main-asset false alarms for V4-routed assets and resolves keyed alerts on restock', async () => {
    const now = 1_750_005_000;
    const warn = vi.fn();
    const onAlert = vi.fn();
    const onResolveAlert = vi.fn();
    const { gateway } = createMockGateway({
      sqrtPrices: {
        [V4_HYPE_USDC_POOL_ID]: HYPE_USDC_SQRT_X96,
        [UBTC_SPEC.v4PoolId]: UBTC_USDC_SQRT_X96,
      },
      balances: { [getAddress(UBTC_SPEC.address)]: 0n },
      bounds: ubtcBounds,
    });

    const v4Gateway: FillerLoopGateway = {
      ...gateway,
      getPairRoute: vi.fn(() => Promise.resolve({ venue: 2 })),
    };

    const v4Res = await runFillerRateLoop({
      gateway: v4Gateway,
      assets: [UBTC_SPEC],
      dryRun: false,
      now: () => now,
      logger: { warn, info: vi.fn() },
      onAlert,
      onResolveAlert,
    });

    expect(v4Res.lowStockWarnings).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
    expect(onAlert).not.toHaveBeenCalled();
    // V4 primary route clears any previously active filler low-stock alert (BK-M10)
    expect(onResolveAlert).toHaveBeenCalledWith(
      'filler-low-stock:UBTC',
      expect.stringContaining('routed via V4'),
    );

    // Filler-only asset (venue 0) with zero stock triggers keyed alert without spamming raw logger.warn (BK-M10)
    const fillerOnlyGateway: FillerLoopGateway = {
      ...gateway,
      getPairRoute: vi.fn(() => Promise.resolve({ venue: 0 })),
    };
    const fillerRes = await runFillerRateLoop({
      gateway: fillerOnlyGateway,
      assets: [UBTC_SPEC],
      dryRun: false,
      now: () => now,
      logger: { warn, info: vi.fn() },
      onAlert,
      onResolveAlert,
    });
    expect(fillerRes.lowStockWarnings).toHaveLength(1);
    expect(onAlert).toHaveBeenCalledWith(expect.stringContaining('LOW STOCK (UBTC'), 'filler-low-stock:UBTC');
    expect(warn).not.toHaveBeenCalled();

    // Once restocked, resolveOpsAlert fires for the same key
    const restockedGateway: FillerLoopGateway = {
      ...fillerOnlyGateway,
      getInventoryBalance: vi.fn(() => Promise.resolve(5_000_000n)),
    };
    await runFillerRateLoop({
      gateway: restockedGateway,
      assets: [UBTC_SPEC],
      dryRun: false,
      now: () => now,
      logger: { warn, info: vi.fn() },
      onAlert,
      onResolveAlert,
    });
    expect(onResolveAlert).toHaveBeenCalledWith(
      'filler-low-stock:UBTC',
      expect.stringContaining('UBTC filler stock healthy'),
    );
  });
});
