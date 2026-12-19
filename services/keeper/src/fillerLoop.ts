import {
  DEFAULT_FILLER_FILL_WINDOW_DAYS,
  DEFAULT_FILLER_LOW_STOCK_DAYS,
  ELYSIUM_ADDRESSES,
  FILLER_ASSET_SPECS,
  type FillerAssetPoolSpec,
  type FillerStockEvaluation,
  V4_HYPE_USDC_POOL_ID,
  evaluateFillerAssetStock,
  sanitizeErrorMessage,
} from '@pour/shared';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';

const E18 = 10n ** 18n;
const Q192 = 1n << 192n;
const BPS_DENOMINATOR = 10_000n;

export const DEFAULT_FILLER_RATE_MAX_AGE = 3_600;
export const DEFAULT_FILLER_SPREAD_BPS = 50;
export const DEFAULT_FILLER_RATE_MOVE_BPS = 100;

export interface FillerRateBoundsOnChain {
  readonly minRateE18: bigint;
  readonly maxRateE18: bigint;
}

export interface FillerRateOnChain {
  readonly rewardPerQuoteE18: bigint;
  readonly updatedAt: number;
  readonly maxAge: number;
  readonly spreadBps: number;
}

export interface FillerRecentFillsStats {
  readonly count: number;
  readonly totalRewardOut: bigint;
}

export interface FillerLoopGateway {
  getV4SqrtPriceX96(poolId: Hex): Promise<bigint>;
  getInventoryBalance(rewardAsset: Address): Promise<bigint>;
  getRateBounds(quoteAsset: Address, rewardAsset: Address): Promise<FillerRateBoundsOnChain>;
  getRate(quoteAsset: Address, rewardAsset: Address): Promise<FillerRateOnChain>;
  getPairRoute?(quoteAsset: Address, rewardAsset: Address): Promise<{ readonly venue: number } | null>;
  getRecentFillsSummary(windowStartTimestamp: number): Promise<ReadonlyMap<Address, FillerRecentFillsStats>>;
  sendSetRate(params: {
    readonly quoteAsset: Address;
    readonly rewardAsset: Address;
    readonly rewardPerQuoteE18: bigint;
    readonly maxAge: number;
    readonly spreadBps: number;
  }): Promise<Hex>;
}

export interface FillerLogger {
  warn(message: string): void;
  info?(message: string): void;
}

export type FillerRateActionType =
  | 'set_rate'
  | 'dry_run_set_rate'
  | 'skipped_zero_inventory'
  | 'skipped_no_bounds'
  | 'skipped_no_price'
  | 'skipped_out_of_bounds'
  | 'skipped_unchanged'
  | 'error';

export interface FillerRateActionReport {
  readonly symbol: string;
  readonly quoteAsset: Address;
  readonly rewardAsset: Address;
  readonly action: FillerRateActionType;
  readonly rateE18?: bigint;
  readonly txHash?: Hex;
  readonly reason: string;
}

export interface FillerLowStockWarning {
  readonly symbol: string;
  readonly rewardAsset: Address;
  readonly isMainAsset: boolean;
  readonly balance: bigint;
  readonly recentFillsCount: number;
  readonly recentRewardOut: bigint;
  readonly avgDailyOut: bigint;
  readonly daysRemaining: number | null;
  readonly reason: FillerStockEvaluation['reason'];
}

export interface FillerLoopResult {
  readonly rateActions: readonly FillerRateActionReport[];
  readonly lowStockWarnings: readonly FillerLowStockWarning[];
}

export interface FillerLoopOptions {
  readonly gateway: FillerLoopGateway;
  readonly assets?: readonly FillerAssetPoolSpec[];
  readonly hypeUsdcPoolId?: Hex;
  readonly maxAgeSeconds?: number;
  readonly spreadBps?: number;
  readonly moveThresholdBps?: number;
  readonly lowStockDays?: number;
  readonly fillWindowDays?: number;
  readonly dryRun: boolean;
  readonly now?: () => number;
  readonly logger?: FillerLogger;
  readonly onAlert?: (message: string, key?: string) => void | Promise<void>;
  readonly onResolveAlert?: (key: string, message?: string) => void | Promise<void>;
}

/**
 * Computes exact `HardAssetFiller` `rewardPerQuoteE18` rates for both native `HYPE` and `USDC` quotes
 * directly from Uniswap V4 `PoolManager` `slot0.sqrtPriceX96` values with pure BigInt arithmetic.
 */
export function computeFillerSpotRatesFromV4(params: {
  readonly asset: Address;
  readonly v4Quote: Address;
  readonly assetSqrtPriceX96: bigint;
  readonly hypeUsdcSqrtPriceX96: bigint;
  readonly usdcAddress?: Address;
  readonly whypeAddress?: Address;
}): { readonly hypeRateE18: bigint; readonly usdcRateE18: bigint } | null {
  if (params.assetSqrtPriceX96 <= 0n || params.hypeUsdcSqrtPriceX96 <= 0n) {
    return null;
  }

  const assetAddr = getAddress(params.asset);
  const v4QuoteAddr = getAddress(params.v4Quote);
  const whypeAddr = getAddress(params.whypeAddress ?? ELYSIUM_ADDRESSES.WHYPE);
  const spSq = params.assetSqrtPriceX96 * params.assetSqrtPriceX96;
  const hypeSpSq = params.hypeUsdcSqrtPriceX96 * params.hypeUsdcSqrtPriceX96;
  if (spSq === 0n || hypeSpSq === 0n) {
    return null;
  }

  const assetIsCurrency0 = BigInt(assetAddr) < BigInt(v4QuoteAddr);

  if (v4QuoteAddr === whypeAddr) {
    // HYPE/USDC has currency0 = address(0), currency1 = USDC, so raw_usdc / raw_hype = hypeSpSq / Q192.
    const hypeRateE18 = assetIsCurrency0 ? (E18 * Q192) / spSq : (E18 * spSq) / Q192;
    const usdcRateE18 = (hypeRateE18 * Q192) / hypeSpSq;
    return hypeRateE18 > 0n && usdcRateE18 > 0n ? { hypeRateE18, usdcRateE18 } : null;
  }

  const usdcRateE18 = assetIsCurrency0 ? (E18 * Q192) / spSq : (E18 * spSq) / Q192;
  const hypeRateE18 = (usdcRateE18 * hypeSpSq) / Q192;
  return hypeRateE18 > 0n && usdcRateE18 > 0n ? { hypeRateE18, usdcRateE18 } : null;
}

/**
 * Decides whether a stored `HardAssetFiller` rate should be refreshed based on half-`maxAge` staleness,
 * configured parameter changes, or relative price movement `>= moveThresholdBps`.
 */
export function evaluateRateRefreshNeed(params: {
  readonly stored: FillerRateOnChain;
  readonly liveRateE18: bigint;
  readonly nowSeconds: number;
  readonly maxAgeSeconds: number;
  readonly spreadBps: number;
  readonly moveThresholdBps: number;
}): { readonly shouldPublish: boolean; readonly reason: string } {
  const { stored, liveRateE18, nowSeconds, maxAgeSeconds, spreadBps, moveThresholdBps } = params;

  if (stored.rewardPerQuoteE18 === 0n || stored.updatedAt === 0) {
    return { shouldPublish: true, reason: 'initial_rate' };
  }

  const effectiveMaxAge = stored.maxAge > 0 ? Math.min(stored.maxAge, maxAgeSeconds) : maxAgeSeconds;
  const halfMaxAge = Math.max(1, Math.floor(effectiveMaxAge / 2));
  const ageSeconds = Math.max(0, nowSeconds - stored.updatedAt);
  if (ageSeconds >= halfMaxAge) {
    return { shouldPublish: true, reason: `stale_${ageSeconds}s` };
  }

  if (stored.maxAge !== maxAgeSeconds || stored.spreadBps !== spreadBps) {
    return { shouldPublish: true, reason: 'config_changed' };
  }

  const diff =
    liveRateE18 >= stored.rewardPerQuoteE18
      ? liveRateE18 - stored.rewardPerQuoteE18
      : stored.rewardPerQuoteE18 - liveRateE18;

  if (diff * BPS_DENOMINATOR >= stored.rewardPerQuoteE18 * BigInt(moveThresholdBps)) {
    const movedBps = Number((diff * BPS_DENOMINATOR) / stored.rewardPerQuoteE18);
    return { shouldPublish: true, reason: `moved_${movedBps}bps` };
  }

  return { shouldPublish: false, reason: 'within_threshold_and_fresh' };
}

/**
 * Publishes live Uniswap V4 spot rates to `HardAssetFiller` for stocked, bounded `(HYPE/USDC, reward)` pairs
 * and emits low-stock warnings computed from indexed `HardAssetFiller.Filled` history.
 */
export async function runFillerRateLoop(options: FillerLoopOptions): Promise<FillerLoopResult> {
  const assets = options.assets ?? FILLER_ASSET_SPECS;
  const hypeUsdcPoolId = options.hypeUsdcPoolId ?? V4_HYPE_USDC_POOL_ID;
  const maxAgeSeconds = options.maxAgeSeconds ?? DEFAULT_FILLER_RATE_MAX_AGE;
  const spreadBps = options.spreadBps ?? DEFAULT_FILLER_SPREAD_BPS;
  const moveThresholdBps = options.moveThresholdBps ?? DEFAULT_FILLER_RATE_MOVE_BPS;
  const lowStockDays = options.lowStockDays ?? DEFAULT_FILLER_LOW_STOCK_DAYS;
  const fillWindowDays = options.fillWindowDays ?? DEFAULT_FILLER_FILL_WINDOW_DAYS;
  const nowSeconds = (options.now ?? (() => Math.floor(Date.now() / 1000)))();
  const logger: FillerLogger = options.logger ?? console;

  const rateActions: FillerRateActionReport[] = [];
  const lowStockWarnings: FillerLowStockWarning[] = [];

  const windowStart = Math.max(0, nowSeconds - fillWindowDays * 86_400);
  let recentFillsByAsset: ReadonlyMap<Address, FillerRecentFillsStats> = new Map();
  try {
    recentFillsByAsset = await options.gateway.getRecentFillsSummary(windowStart);
  } catch (error: unknown) {
    logger.warn(`[keeper][filler] failed to read recent filler fills: ${sanitizeErrorMessage(error)}`);
  }

  let hypeUsdcSqrtPriceX96 = 0n;
  try {
    hypeUsdcSqrtPriceX96 = await options.gateway.getV4SqrtPriceX96(hypeUsdcPoolId);
  } catch (error: unknown) {
    logger.warn(`[keeper][filler] failed to read V4 HYPE/USDC slot0: ${sanitizeErrorMessage(error)}`);
  }

  const quoteEntries: readonly { readonly label: 'HYPE' | 'USDC'; readonly address: Address }[] = [
    { label: 'HYPE', address: zeroAddress },
    { label: 'USDC', address: ELYSIUM_ADDRESSES.USDC },
  ];

  for (const spec of assets) {
    const rewardAsset = getAddress(spec.address);
    let balance: bigint;
    try {
      balance = await options.gateway.getInventoryBalance(rewardAsset);
    } catch (error: unknown) {
      const msg = sanitizeErrorMessage(error);
      for (const q of quoteEntries) {
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: q.address,
          rewardAsset,
          action: 'error',
          reason: `balance_read_failed: ${msg}`,
        });
      }
      continue;
    }

    let hasV4PrimaryRoute = false;
    if (options.gateway.getPairRoute) {
      try {
        const route = await options.gateway.getPairRoute(zeroAddress, rewardAsset);
        hasV4PrimaryRoute = route?.venue === 2;
      } catch {
        hasV4PrimaryRoute = false;
      }
    }

    const fills = recentFillsByAsset.get(rewardAsset) ?? { count: 0, totalRewardOut: 0n };
    const stockEval = evaluateFillerAssetStock({
      balance,
      recentRewardOut: fills.totalRewardOut,
      recentFillsCount: fills.count,
      windowDays: fillWindowDays,
      lowStockDays,
      isMainAsset: spec.isMainAsset,
    });

    // V4-routed assets swap directly on Uniswap V4 without filler inventory; do not spam false-alarm
    // "main asset inventory is 0 with no fills yet" alerts unless actual filler fills deplete reserve coverage.
    const suppressZeroMainForV4 = hasV4PrimaryRoute && stockEval.reason === 'zero_main_stock';
    const alertKey = `filler-low-stock:${spec.symbol}`;

    if (stockEval.lowStock && !suppressZeroMainForV4) {
      const warning: FillerLowStockWarning = {
        symbol: spec.symbol,
        rewardAsset,
        isMainAsset: spec.isMainAsset,
        balance,
        recentFillsCount: fills.count,
        recentRewardOut: fills.totalRewardOut,
        avgDailyOut: stockEval.avgDailyOut,
        daysRemaining: stockEval.daysRemaining,
        reason: stockEval.reason,
      };
      lowStockWarnings.push(warning);
      const alertMsg =
        stockEval.reason === 'zero_main_stock'
          ? `[keeper][filler] LOW STOCK (${spec.symbol} ${rewardAsset}): main asset inventory is 0 with no fills yet`
          : `[keeper][filler] LOW STOCK (${spec.symbol} ${rewardAsset}): balance=${balance.toString()} covers ${stockEval.daysRemaining ?? 0}d (< ${lowStockDays}d threshold, avgDailyOut=${stockEval.avgDailyOut.toString()} over ${fills.count} recent fills)`;
      if (!options.dryRun && options.onAlert) {
        try {
          await options.onAlert(alertMsg, alertKey);
        } catch {
          // Never fail filler loop on ops alert error
        }
      } else {
        logger.warn(alertMsg);
      }
    } else if ((!stockEval.lowStock || suppressZeroMainForV4) && options.onResolveAlert) {
      const resolveDetail = suppressZeroMainForV4
        ? `${spec.symbol} routed via V4 primary pool`
        : `${spec.symbol} filler stock healthy (balance=${balance.toString()})`;
      try {
        await options.onResolveAlert(alertKey, resolveDetail);
      } catch {
        // Ignore alert resolution errors
      }
    }

    if (balance === 0n) {
      for (const q of quoteEntries) {
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: q.address,
          rewardAsset,
          action: 'skipped_zero_inventory',
          reason: 'zero_inventory',
        });
      }
      continue;
    }

    // Read governance bounds for both quotes before querying V4 price pool.
    let hypeBounds: FillerRateBoundsOnChain;
    let usdcBounds: FillerRateBoundsOnChain;
    try {
      [hypeBounds, usdcBounds] = await Promise.all([
        options.gateway.getRateBounds(zeroAddress, rewardAsset),
        options.gateway.getRateBounds(ELYSIUM_ADDRESSES.USDC, rewardAsset),
      ]);
    } catch (error: unknown) {
      const msg = sanitizeErrorMessage(error);
      for (const q of quoteEntries) {
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: q.address,
          rewardAsset,
          action: 'error',
          reason: `bounds_read_failed: ${msg}`,
        });
      }
      continue;
    }

    if (hypeBounds.minRateE18 === 0n && usdcBounds.minRateE18 === 0n) {
      for (const q of quoteEntries) {
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: q.address,
          rewardAsset,
          action: 'skipped_no_bounds',
          reason: 'rate_bounds_unset',
        });
      }
      continue;
    }

    let assetSqrtPriceX96 = 0n;
    try {
      assetSqrtPriceX96 = await options.gateway.getV4SqrtPriceX96(spec.v4PoolId);
    } catch (error: unknown) {
      logger.warn(
        `[keeper][filler] failed to read V4 pool for ${spec.symbol} (${spec.v4PoolId}): ${sanitizeErrorMessage(error)}`,
      );
    }

    const spotRates = computeFillerSpotRatesFromV4({
      asset: rewardAsset,
      v4Quote: spec.v4Quote,
      assetSqrtPriceX96,
      hypeUsdcSqrtPriceX96,
    });

    if (!spotRates) {
      logger.warn(
        `[keeper][filler] skipping ${spec.symbol}: live V4 pool price unavailable (pool=${spec.v4PoolId})`,
      );
      for (const q of quoteEntries) {
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: q.address,
          rewardAsset,
          action: 'skipped_no_price',
          reason: 'v4_price_unavailable',
        });
      }
      continue;
    }

    const quoteWork: readonly {
      readonly label: 'HYPE' | 'USDC';
      readonly quoteAsset: Address;
      readonly bounds: FillerRateBoundsOnChain;
      readonly liveRateE18: bigint;
    }[] = [
      { label: 'HYPE', quoteAsset: zeroAddress, bounds: hypeBounds, liveRateE18: spotRates.hypeRateE18 },
      { label: 'USDC', quoteAsset: ELYSIUM_ADDRESSES.USDC, bounds: usdcBounds, liveRateE18: spotRates.usdcRateE18 },
    ];

    for (const item of quoteWork) {
      if (item.bounds.minRateE18 === 0n) {
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: item.quoteAsset,
          rewardAsset,
          action: 'skipped_no_bounds',
          reason: 'rate_bounds_unset',
        });
        continue;
      }

      if (item.liveRateE18 < item.bounds.minRateE18 || item.liveRateE18 > item.bounds.maxRateE18) {
        logger.warn(
          `[keeper][filler] skipping ${item.label}->${spec.symbol}: live rate ${item.liveRateE18.toString()} outside governance bounds [${item.bounds.minRateE18.toString()}, ${item.bounds.maxRateE18.toString()}]`,
        );
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: item.quoteAsset,
          rewardAsset,
          action: 'skipped_out_of_bounds',
          rateE18: item.liveRateE18,
          reason: 'out_of_bounds',
        });
        continue;
      }

      let stored: FillerRateOnChain;
      try {
        stored = await options.gateway.getRate(item.quoteAsset, rewardAsset);
      } catch (error: unknown) {
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: item.quoteAsset,
          rewardAsset,
          action: 'error',
          rateE18: item.liveRateE18,
          reason: `rate_read_failed: ${sanitizeErrorMessage(error)}`,
        });
        continue;
      }

      const decision = evaluateRateRefreshNeed({
        stored,
        liveRateE18: item.liveRateE18,
        nowSeconds,
        maxAgeSeconds,
        spreadBps,
        moveThresholdBps,
      });

      if (!decision.shouldPublish) {
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: item.quoteAsset,
          rewardAsset,
          action: 'skipped_unchanged',
          rateE18: item.liveRateE18,
          reason: decision.reason,
        });
        continue;
      }

      if (options.dryRun) {
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: item.quoteAsset,
          rewardAsset,
          action: 'dry_run_set_rate',
          rateE18: item.liveRateE18,
          reason: decision.reason,
        });
        continue;
      }

      try {
        const txHash = await options.gateway.sendSetRate({
          quoteAsset: item.quoteAsset,
          rewardAsset,
          rewardPerQuoteE18: item.liveRateE18,
          maxAge: maxAgeSeconds,
          spreadBps,
        });
        logger.info?.(
          `[keeper][filler] published ${item.label}->${spec.symbol} rate=${item.liveRateE18.toString()} maxAge=${maxAgeSeconds} spreadBps=${spreadBps} (${decision.reason}) tx=${txHash}`,
        );
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: item.quoteAsset,
          rewardAsset,
          action: 'set_rate',
          rateE18: item.liveRateE18,
          txHash,
          reason: decision.reason,
        });
      } catch (error: unknown) {
        const msg = sanitizeErrorMessage(error);
        logger.warn(`[keeper][filler] setRate failed for ${item.label}->${spec.symbol}: ${msg}`);
        rateActions.push({
          symbol: spec.symbol,
          quoteAsset: item.quoteAsset,
          rewardAsset,
          action: 'error',
          rateE18: item.liveRateE18,
          reason: msg,
        });
      }
    }
  }

  return { rateActions, lowStockWarnings };
}
