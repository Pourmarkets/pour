import { type Address, type Hex, formatEther, getAddress, zeroAddress } from 'viem';
import { type QuoteAssetClipConfig, applySlippageBps } from './dividendLoop.js';
import { formatKeeperError } from './errors.js';

export const DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS = 48 * 3600;
export const DEFAULT_ESTIMATED_ARENA_CONVERT_GAS = 250_000n;
const BPS_DENOMINATOR = 10_000n;

export interface ArenaAssetConfigOnChain {
  readonly minBatchHype: bigint;
  readonly maxGasShareBps: number;
  readonly maxImpactBps: number;
}

export interface ArenaAssetSafeQuote {
  readonly safeMinHypeOut: bigint;
  readonly spotHypeOut: bigint;
}

export interface ArenaAssetConvertResult {
  readonly txHash: Hex;
  readonly hypeOut: bigint;
  readonly gasUsed: bigint;
}

export interface ArenaAssetLoopGateway {
  getPendingHookArenaAssetPot(asset: Address): Promise<bigint>;
  getPendingArenaAssetPot(asset: Address): Promise<bigint>;
  getArenaAssetConfig(asset: Address): Promise<ArenaAssetConfigOnChain>;
  getQuoteAssetConfig(asset: Address): Promise<QuoteAssetClipConfig | null>;
  getPairRoute?(
    quoteAsset: Address,
    rewardAsset: Address,
  ): Promise<{ readonly venue: number; readonly maxClipQuote: bigint } | null>;
  quoteSafeAssetToHypeMinOut(asset: Address, clipAmount: bigint): Promise<ArenaAssetSafeQuote>;
  quoteErc20ToHypeOut(asset: Address, clipAmount: bigint): Promise<bigint>;
  getGasPrice(): Promise<bigint>;
  estimateConvertAssetGas?(params: {
    readonly asset: Address;
    readonly clipAmount: bigint;
    readonly minHypeOut: bigint;
    readonly deadline: bigint;
  }): Promise<bigint>;
  simulateConvertAssetToHype(params: {
    readonly asset: Address;
    readonly clipAmount: bigint;
    readonly minHypeOut: bigint;
    readonly deadline: bigint;
  }): Promise<void>;
  sendFlushArenaAssetPot(asset: Address): Promise<Hex>;
  sendConvertAssetToHype(params: {
    readonly asset: Address;
    readonly clipAmount: bigint;
    readonly minHypeOut: bigint;
    readonly deadline: bigint;
  }): Promise<ArenaAssetConvertResult>;
  getPendingWinnerBuybackHype?(winner: Address): Promise<bigint>;
  getTokenQuoteAsset?(winner: Address): Promise<Address>;
  quoteHypeToErc20Out?(asset: Address, clipAmount: bigint): Promise<bigint>;
  simulateDispatchWinnerBuyback?(params: {
    readonly winner: Address;
    readonly clipAmount: bigint;
    readonly minQuoteOut: bigint;
    readonly deadline: bigint;
  }): Promise<void>;
  sendDispatchWinnerBuyback?(params: {
    readonly winner: Address;
    readonly clipAmount: bigint;
    readonly minQuoteOut: bigint;
    readonly deadline: bigint;
  }): Promise<Hex>;
}

export interface ArenaAssetSkipTrackerEntry {
  readonly firstSkippedAtSeconds: number;
  readonly reason: string;
}

export interface ArenaAssetLoopLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface ArenaAssetLoopOptions {
  readonly gateway: ArenaAssetLoopGateway;
  readonly erc20QuoteAssets: readonly Address[];
  readonly winnerCandidates?: readonly Address[];
  readonly txDeadlineSeconds: number;
  readonly slippageBps?: number;
  readonly dryRun: boolean;
  readonly stallAlertSeconds?: number;
  readonly skipTracker?: Map<Address, ArenaAssetSkipTrackerEntry>;
  readonly now?: () => number;
  readonly logger?: ArenaAssetLoopLogger;
  readonly onAlert?: (message: string, key?: string) => void | Promise<void>;
  readonly onResolveAlert?: (key: string, message?: string) => void | Promise<void>;
}

export interface ArenaAssetActionReport {
  readonly kind: 'flush_arena_asset' | 'convert_arena_asset' | 'dispatch_winner_buyback';
  readonly asset: Address;
  readonly status:
    | 'executed'
    | 'dry_run'
    | 'skipped_below_minimum'
    | 'skipped_no_safe_price'
    | 'skipped_gas_too_high'
    | 'skipped_impact_too_high'
    | 'skipped_simulation_failed'
    | 'failed';
  readonly amountIn?: bigint;
  readonly hypeOut?: bigint;
  readonly minOut?: bigint;
  readonly gasUsed?: bigint;
  readonly txHash?: Hex;
  readonly reason?: string;
}

async function trackSkipAndMaybeAlert(params: {
  readonly asset: Address;
  readonly reason: string;
  readonly pendingAmount: bigint;
  readonly nowSeconds: number;
  readonly stallAlertSeconds: number;
  readonly skipTracker?: Map<Address, ArenaAssetSkipTrackerEntry>;
  readonly dryRun: boolean;
  readonly logger: ArenaAssetLoopLogger;
  readonly onAlert?: (message: string, key?: string) => void | Promise<void>;
}): Promise<void> {
  if (!params.skipTracker) return;
  const existing = params.skipTracker.get(params.asset);
  const firstSkippedAtSeconds = existing?.firstSkippedAtSeconds ?? params.nowSeconds;
  params.skipTracker.set(params.asset, { firstSkippedAtSeconds, reason: params.reason });

  const stalledSeconds = params.nowSeconds - firstSkippedAtSeconds;
  if (stalledSeconds >= params.stallAlertSeconds) {
    const alertKey = `arena:asset_convert_stall:${params.asset.toLowerCase()}`;
    const alertMessage = `[ALERT][arena] Non-HYPE Arena conversion for ${params.asset} skipped for ${stalledSeconds}s while pending=${params.pendingAmount.toString()} (reason: ${params.reason})`;
    params.logger.warn(alertMessage);
    if (!params.dryRun && params.onAlert) {
      try {
        await params.onAlert(alertMessage, alertKey);
      } catch {
        // Ops alerting must never abort keeper tick execution
      }
    }
  }
}

async function clearSkipAndResolveAlert(params: {
  readonly asset: Address;
  readonly skipTracker?: Map<Address, ArenaAssetSkipTrackerEntry>;
  readonly onResolveAlert?: (key: string, message?: string) => void | Promise<void>;
  readonly message: string;
}): Promise<void> {
  if (!params.skipTracker?.has(params.asset)) return;
  params.skipTracker.delete(params.asset);
  if (params.onResolveAlert) {
    try {
      await params.onResolveAlert(`arena:asset_convert_stall:${params.asset.toLowerCase()}`, params.message);
    } catch {
      // Ignore alert resolution errors
    }
  }
}

/**
 * Flushes deferred non-HYPE Arena ERC-6909 buckets from `LaunchHook` and converts accrued
 * per-asset balances on `DailyArena` into native `HYPE` under batch-size, gas-share (`<= 5%`),
 * safe-price/impact, and mandatory `eth_call` simulation guards.
 */
export async function runArenaAssetLoop(
  options: ArenaAssetLoopOptions,
): Promise<readonly ArenaAssetActionReport[]> {
  const nowSeconds = (options.now ?? (() => Math.floor(Date.now() / 1000)))();
  const stallAlertSeconds = options.stallAlertSeconds ?? DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS;
  const logger = options.logger ?? console;
  const reports: ArenaAssetActionReport[] = [];

  for (const rawAsset of options.erc20QuoteAssets) {
    const asset = getAddress(rawAsset);
    if (asset === zeroAddress) continue;

    // 1. Flush any deferred ERC-6909 non-HYPE Arena fees sitting on LaunchHook
    try {
      const pendingHook = await options.gateway.getPendingHookArenaAssetPot(asset);
      if (pendingHook > 0n) {
        if (options.dryRun) {
          reports.push({
            kind: 'flush_arena_asset',
            asset,
            status: 'dry_run',
            amountIn: pendingHook,
          });
        } else {
          const txHash = await options.gateway.sendFlushArenaAssetPot(asset);
          reports.push({
            kind: 'flush_arena_asset',
            asset,
            status: 'executed',
            amountIn: pendingHook,
            txHash,
          });
        }
      }
    } catch (error: unknown) {
      reports.push({
        kind: 'flush_arena_asset',
        asset,
        status: 'failed',
        reason: formatKeeperError(error),
      });
    }

    // 2. Evaluate and safely convert accrued per-asset Arena balance on DailyArena -> HYPE
    try {
      const pending = await options.gateway.getPendingArenaAssetPot(asset);
      if (pending <= 0n) {
        await clearSkipAndResolveAlert({
          asset,
          skipTracker: options.skipTracker,
          onResolveAlert: options.onResolveAlert,
          message: `pending Arena balance cleared for ${asset}`,
        });
        continue;
      }

      const [arenaCfg, quoteCfg, pairRoute] = await Promise.all([
        options.gateway.getArenaAssetConfig(asset),
        options.gateway.getQuoteAssetConfig(asset),
        options.gateway.getPairRoute
          ? options.gateway.getPairRoute(asset, zeroAddress)
          : Promise.resolve(null),
      ]);

      const baseMaxClip = quoteCfg?.maxClipQuote ?? 0n;
      const routeMaxClip = pairRoute?.maxClipQuote ?? 0n;
      const effectiveMaxClip =
        routeMaxClip > 0n && (baseMaxClip === 0n || routeMaxClip < baseMaxClip)
          ? routeMaxClip
          : baseMaxClip;
      const clipAmount = effectiveMaxClip > 0n && pending > effectiveMaxClip ? effectiveMaxClip : pending;

      let safeQuote: ArenaAssetSafeQuote;
      try {
        safeQuote = await options.gateway.quoteSafeAssetToHypeMinOut(asset, clipAmount);
      } catch (error: unknown) {
        const reason = `no safe price (${formatKeeperError(error)})`;
        await trackSkipAndMaybeAlert({
          asset,
          reason: 'no safe price',
          pendingAmount: pending,
          nowSeconds,
          stallAlertSeconds,
          skipTracker: options.skipTracker,
          dryRun: options.dryRun,
          logger,
          onAlert: options.onAlert,
        });
        reports.push({
          kind: 'convert_arena_asset',
          asset,
          status: 'skipped_no_safe_price',
          amountIn: clipAmount,
          reason,
        });
        continue;
      }

      if (safeQuote.safeMinHypeOut <= 0n || safeQuote.spotHypeOut <= 0n) {
        await trackSkipAndMaybeAlert({
          asset,
          reason: 'no safe price',
          pendingAmount: pending,
          nowSeconds,
          stallAlertSeconds,
          skipTracker: options.skipTracker,
          dryRun: options.dryRun,
          logger,
          onAlert: options.onAlert,
        });
        reports.push({
          kind: 'convert_arena_asset',
          asset,
          status: 'skipped_no_safe_price',
          amountIn: clipAmount,
          reason: 'no safe price',
        });
        continue;
      }

      if (safeQuote.spotHypeOut < arenaCfg.minBatchHype) {
        // Below minimum batch rolls cleanly into the next day without triggering a stall alert.
        options.skipTracker?.delete(asset);
        reports.push({
          kind: 'convert_arena_asset',
          asset,
          status: 'skipped_below_minimum',
          amountIn: clipAmount,
          hypeOut: safeQuote.spotHypeOut,
          reason: `batch ${formatEther(safeQuote.spotHypeOut)} HYPE < min ${formatEther(arenaCfg.minBatchHype)} HYPE`,
        });
        continue;
      }

      const quotedOut = await options.gateway.quoteErc20ToHypeOut(asset, clipAmount);
      const maxImpactBps = BigInt(arenaCfg.maxImpactBps);
      const impactTooHigh =
        quotedOut <= 0n ||
        quotedOut < safeQuote.safeMinHypeOut ||
        (safeQuote.spotHypeOut > quotedOut &&
          (safeQuote.spotHypeOut - quotedOut) * BPS_DENOMINATOR > safeQuote.spotHypeOut * maxImpactBps);

      if (impactTooHigh) {
        await trackSkipAndMaybeAlert({
          asset,
          reason: 'impact too high',
          pendingAmount: pending,
          nowSeconds,
          stallAlertSeconds,
          skipTracker: options.skipTracker,
          dryRun: options.dryRun,
          logger,
          onAlert: options.onAlert,
        });
        reports.push({
          kind: 'convert_arena_asset',
          asset,
          status: 'skipped_impact_too_high',
          amountIn: clipAmount,
          hypeOut: quotedOut,
          minOut: safeQuote.safeMinHypeOut,
          reason: 'impact too high',
        });
        continue;
      }

      const quotedMinOut = applySlippageBps(quotedOut, arenaCfg.maxImpactBps);
      const minHypeOut =
        quotedMinOut > safeQuote.safeMinHypeOut ? quotedMinOut : safeQuote.safeMinHypeOut;
      const deadline = BigInt(nowSeconds + options.txDeadlineSeconds);

      const gasPrice = await options.gateway.getGasPrice();
      let estimatedGas = DEFAULT_ESTIMATED_ARENA_CONVERT_GAS;
      if (options.gateway.estimateConvertAssetGas) {
        try {
          estimatedGas = await options.gateway.estimateConvertAssetGas({
            asset,
            clipAmount,
            minHypeOut,
            deadline,
          });
        } catch {
          estimatedGas = DEFAULT_ESTIMATED_ARENA_CONVERT_GAS;
        }
      }

      const estimatedGasCostWei = estimatedGas * gasPrice;
      if (estimatedGasCostWei * BPS_DENOMINATOR > safeQuote.spotHypeOut * BigInt(arenaCfg.maxGasShareBps)) {
        await trackSkipAndMaybeAlert({
          asset,
          reason: 'gas too high',
          pendingAmount: pending,
          nowSeconds,
          stallAlertSeconds,
          skipTracker: options.skipTracker,
          dryRun: options.dryRun,
          logger,
          onAlert: options.onAlert,
        });
        reports.push({
          kind: 'convert_arena_asset',
          asset,
          status: 'skipped_gas_too_high',
          amountIn: clipAmount,
          hypeOut: quotedOut,
          minOut: minHypeOut,
          gasUsed: estimatedGas,
          reason: 'gas too high',
        });
        continue;
      }

      // Mandatory eth_call simulation before broadcasting: a failed simulation costs zero gas.
      try {
        await options.gateway.simulateConvertAssetToHype({
          asset,
          clipAmount,
          minHypeOut,
          deadline,
        });
      } catch (error: unknown) {
        const reason = `simulation failed (${formatKeeperError(error)})`;
        await trackSkipAndMaybeAlert({
          asset,
          reason: 'simulation failed',
          pendingAmount: pending,
          nowSeconds,
          stallAlertSeconds,
          skipTracker: options.skipTracker,
          dryRun: options.dryRun,
          logger,
          onAlert: options.onAlert,
        });
        reports.push({
          kind: 'convert_arena_asset',
          asset,
          status: 'skipped_simulation_failed',
          amountIn: clipAmount,
          hypeOut: quotedOut,
          minOut: minHypeOut,
          reason,
        });
        continue;
      }

      if (options.dryRun) {
        reports.push({
          kind: 'convert_arena_asset',
          asset,
          status: 'dry_run',
          amountIn: clipAmount,
          hypeOut: quotedOut,
          minOut: minHypeOut,
          gasUsed: estimatedGas,
        });
        continue;
      }

      const res = await options.gateway.sendConvertAssetToHype({
        asset,
        clipAmount,
        minHypeOut,
        deadline,
      });
      logger.info(
        `[keeper][arena] converted asset=${asset} amountIn=${clipAmount.toString()} hypeOut=${res.hypeOut.toString()} gas=${res.gasUsed.toString()} minOut=${minHypeOut.toString()} tx=${res.txHash}`,
      );
      await clearSkipAndResolveAlert({
        asset,
        skipTracker: options.skipTracker,
        onResolveAlert: options.onResolveAlert,
        message: `converted ${clipAmount.toString()} of ${asset} into ${formatEther(res.hypeOut)} HYPE in tx ${res.txHash}`,
      });
      reports.push({
        kind: 'convert_arena_asset',
        asset,
        status: 'executed',
        amountIn: clipAmount,
        hypeOut: res.hypeOut,
        minOut: minHypeOut,
        gasUsed: res.gasUsed,
        txHash: res.txHash,
      });
    } catch (error: unknown) {
      reports.push({
        kind: 'convert_arena_asset',
        asset,
        status: 'failed',
        reason: formatKeeperError(error),
      });
    }
  }

  // 3. Dispatch any queued non-HYPE Arena winner buybacks (HYPE -> winnerQuoteAsset -> LaunchHook)
  if (
    options.winnerCandidates &&
    options.gateway.getPendingWinnerBuybackHype &&
    options.gateway.getTokenQuoteAsset &&
    options.gateway.quoteHypeToErc20Out &&
    options.gateway.sendDispatchWinnerBuyback
  ) {
    const slippageBps = options.slippageBps ?? 100;
    for (const rawWinner of options.winnerCandidates) {
      const winner = getAddress(rawWinner);
      if (winner === zeroAddress) continue;
      try {
        const pendingHype = await options.gateway.getPendingWinnerBuybackHype(winner);
        if (pendingHype <= 0n) continue;
        const quoteAsset = getAddress(await options.gateway.getTokenQuoteAsset(winner));
        if (quoteAsset === zeroAddress) continue;

        const [hypeCfg, pairRoute] = await Promise.all([
          options.gateway.getQuoteAssetConfig(zeroAddress),
          options.gateway.getPairRoute
            ? options.gateway.getPairRoute(zeroAddress, quoteAsset)
            : Promise.resolve(null),
        ]);
        const baseMax = hypeCfg?.maxClipQuote ?? 0n;
        const routeMax = pairRoute?.maxClipQuote ?? 0n;
        const effectiveMax = routeMax > 0n && (baseMax === 0n || routeMax < baseMax) ? routeMax : baseMax;
        const clipAmount = effectiveMax > 0n && pendingHype > effectiveMax ? effectiveMax : pendingHype;

        const expectedQuote = await options.gateway.quoteHypeToErc20Out(quoteAsset, clipAmount);
        const minQuoteOut = applySlippageBps(expectedQuote, slippageBps);
        if (minQuoteOut <= 0n) {
          reports.push({
            kind: 'dispatch_winner_buyback',
            asset: winner,
            status: 'skipped_no_safe_price',
            amountIn: clipAmount,
            reason: 'zero quote',
          });
          continue;
        }
        const deadline = BigInt(nowSeconds + options.txDeadlineSeconds);

        if (options.gateway.simulateDispatchWinnerBuyback) {
          try {
            await options.gateway.simulateDispatchWinnerBuyback({
              winner,
              clipAmount,
              minQuoteOut,
              deadline,
            });
          } catch (error: unknown) {
            reports.push({
              kind: 'dispatch_winner_buyback',
              asset: winner,
              status: 'skipped_simulation_failed',
              amountIn: clipAmount,
              minOut: minQuoteOut,
              reason: formatKeeperError(error),
            });
            continue;
          }
        }

        if (options.dryRun) {
          reports.push({
            kind: 'dispatch_winner_buyback',
            asset: winner,
            status: 'dry_run',
            amountIn: clipAmount,
            minOut: minQuoteOut,
          });
          continue;
        }

        const txHash = await options.gateway.sendDispatchWinnerBuyback({
          winner,
          clipAmount,
          minQuoteOut,
          deadline,
        });
        reports.push({
          kind: 'dispatch_winner_buyback',
          asset: winner,
          status: 'executed',
          amountIn: clipAmount,
          minOut: minQuoteOut,
          txHash,
        });
      } catch (error: unknown) {
        reports.push({
          kind: 'dispatch_winner_buyback',
          asset: winner,
          status: 'failed',
          reason: formatKeeperError(error),
        });
      }
    }
  }

  return reports;
}
