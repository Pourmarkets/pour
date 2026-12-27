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
const READ_CHUNK_SIZE = 25;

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
  const [fillsRes, hypeUsdcRes] = await Promise.allSettled([
    options.gateway.getRecentFillsSummary(windowStart),
    options.gateway.getV4SqrtPriceX96(hypeUsdcPoolId),
  ]);
  let recentFillsByAsset: ReadonlyMap<Address, FillerRecentFillsStats> = new Map();
  if (fillsRes.status === 'fulfilled') {
    recentFillsByAsset = fillsRes.value;
  } else {
    logger.warn(`[keeper][filler] failed to read recent filler fills: ${sanitizeErrorMessage(fillsRes.reason)}`);
  }

  let hypeUsdcSqrtPriceX96 = 0n;
  if (hypeUsdcRes.status === 'fulfilled') {
    hypeUsdcSqrtPriceX96 = hypeUsdcRes.value;
  } else {
    logger.warn(`[keeper][filler] failed to read V4 HYPE/USDC slot0: ${sanitizeErrorMessage(hypeUsdcRes.reason)}`);
  }

  const quoteEntries: readonly { readonly label: 'HYPE' | 'USDC'; readonly address: Address }[] = [
    { label: 'HYPE', address: zeroAddress },
    { label: 'USDC', address: ELYSIUM_ADDRESSES.USDC },
  ];

  for (let i = 0; i < assets.length; i += READ_CHUNK_SIZE) {
    const chunk = assets.slice(i, i + READ_CHUNK_SIZE).map((spec) => ({
      spec,
      rewardAsset: getAddress(spec.address),
    }));

    // Stage 1: Batch inventory balances and primary pair routes across the chunk
    const [balanceResults, routeResults] = await Promise.all([
      Promise.allSettled(chunk.map(({ rewardAsset }) => options.gateway.getInventoryBalance(rewardAsset))),
      Promise.allSettled(
        chunk.map(({ rewardAsset }) =>
          options.gateway.getPairRoute
            ? options.gateway.getPairRoute(zeroAddress, rewardAsset).catch(() => null)
            : Promise.resolve(null),
        ),
      ),
    ]);

    // Stage 2: Batch governance bounds for all stocked assets in the chunk
    const boundsResults = await Promise.allSettled(
      chunk.map(({ rewardAsset }, idx) => {
        const balRes = balanceResults[idx]!;
        if (balRes.status !== 'fulfilled' || balRes.value === 0n) {
          return Promise.resolve(null);
        }
        return Promise.all([
          options.gateway.getRateBounds(zeroAddress, rewardAsset),
          options.gateway.getRateBounds(ELYSIUM_ADDRESSES.USDC, rewardAsset),
        ]);
      }),
    );

    // Stage 3: Batch V4 pool slot0 reads for stocked assets with at least one bound set
    const sqrtPriceResults = await Promise.allSettled(
      chunk.map(({ spec }, idx) => {
        const bRes = boundsResults[idx]!;
        if (bRes.status !== 'fulfilled' || !bRes.value) {
          return Promise.resolve(0n);
        }
        const [hypeBounds, usdcBounds] = bRes.value;
        if (hypeBounds.minRateE18 === 0n && usdcBounds.minRateE18 === 0n) {
          return Promise.resolve(0n);
        }
        return options.gateway.getV4SqrtPriceX96(spec.v4PoolId);
      }),
    );

    // Stage 4: Pre-compute spot rates and batch stored getRate reads for in-bounds pairs
    const spotRatesByIdx = chunk.map(({ spec, rewardAsset }, idx) => {
      const bRes = boundsResults[idx]!;
      if (bRes.status !== 'fulfilled' || !bRes.value) return null;
      const [hypeBounds, usdcBounds] = bRes.value;
      if (hypeBounds.minRateE18 === 0n && usdcBounds.minRateE18 === 0n) return null;
      const spRes = sqrtPriceResults[idx]!;
      const assetSqrtPriceX96 = spRes.status === 'fulfilled' ? spRes.value : 0n;
      return computeFillerSpotRatesFromV4({
        asset: rewardAsset,
        v4Quote: spec.v4Quote,
        assetSqrtPriceX96,
        hypeUsdcSqrtPriceX96,
      });
    });

    const storedRateResults = await Promise.all(
      chunk.map(async ({ rewardAsset }, idx) => {
        const bRes = boundsResults[idx]!;
        const spotRates = spotRatesByIdx[idx];
        if (bRes.status !== 'fulfilled' || !bRes.value || !spotRates) {
          return [null, null] as const;
        }
        const [hypeBounds, usdcBounds] = bRes.value;
        const hypeInBounds =
          hypeBounds.minRateE18 !== 0n &&
          spotRates.hypeRateE18 >= hypeBounds.minRateE18 &&
          spotRates.hypeRateE18 <= hypeBounds.maxRateE18;
        const usdcInBounds =
          usdcBounds.minRateE18 !== 0n &&
          spotRates.usdcRateE18 >= usdcBounds.minRateE18 &&
          spotRates.usdcRateE18 <= usdcBounds.maxRateE18;

        const [hypeRateRes, usdcRateRes] = await Promise.allSettled([
          hypeInBounds ? options.gateway.getRate(zeroAddress, rewardAsset) : Promise.resolve(null),
          usdcInBounds ? options.gateway.getRate(ELYSIUM_ADDRESSES.USDC, rewardAsset) : Promise.resolve(null),
        ]);
        return [hypeRateRes, usdcRateRes] as const;
      }),
    );

    // Stage 5: Process stock warnings, rate decisions, and strictly sequential sendSetRate writes
    for (let j = 0; j < chunk.length; j += 1) {
      const { spec, rewardAsset } = chunk[j]!;
      const balRes = balanceResults[j]!;
      if (balRes.status === 'rejected') {
        const msg = sanitizeErrorMessage(balRes.reason);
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

      const balance = balRes.value;
      const routeRes = routeResults[j]!;
      const hasV4PrimaryRoute = routeRes.status === 'fulfilled' && routeRes.value?.venue === 2;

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

      const bRes = boundsResults[j]!;
      if (bRes.status === 'rejected' || !bRes.value) {
        const msg = sanitizeErrorMessage(bRes.status === 'rejected' ? bRes.reason : new Error('missing bounds'));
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

      const [hypeBounds, usdcBounds] = bRes.value;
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

      const spRes = sqrtPriceResults[j]!;
      if (spRes.status === 'rejected') {
        logger.warn(
          `[keeper][filler] failed to read V4 pool for ${spec.symbol} (${spec.v4PoolId}): ${sanitizeErrorMessage(spRes.reason)}`,
        );
      }

      const spotRates = spotRatesByIdx[j];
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

      const [hypeRateRes, usdcRateRes] = storedRateResults[j]!;
      const quoteWork: readonly {
        readonly label: 'HYPE' | 'USDC';
        readonly quoteAsset: Address;
        readonly bounds: FillerRateBoundsOnChain;
        readonly liveRateE18: bigint;
        readonly storedRes: PromiseSettledResult<FillerRateOnChain | null> | null;
      }[] = [
        {
          label: 'HYPE',
          quoteAsset: zeroAddress,
          bounds: hypeBounds,
          liveRateE18: spotRates.hypeRateE18,
          storedRes: hypeRateRes,
        },
        {
          label: 'USDC',
          quoteAsset: ELYSIUM_ADDRESSES.USDC,
          bounds: usdcBounds,
          liveRateE18: spotRates.usdcRateE18,
          storedRes: usdcRateRes,
        },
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

        if (!item.storedRes || item.storedRes.status === 'rejected' || !item.storedRes.value) {
          const err =
            item.storedRes && item.storedRes.status === 'rejected'
              ? item.storedRes.reason
              : new Error('missing stored rate');
          rateActions.push({
            symbol: spec.symbol,
            quoteAsset: item.quoteAsset,
            rewardAsset,
            action: 'error',
            rateE18: item.liveRateE18,
            reason: `rate_read_failed: ${sanitizeErrorMessage(err)}`,
          });
          continue;
        }
        const stored = item.storedRes.value;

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
  }

  return { rateActions, lowStockWarnings };
}
