import { CHALLENGE_WINDOW, EPOCH_DURATION } from '@pour/shared';
import { type Address } from 'viem';
import { type GasCheckResult, LowGasAlerter } from './alerts.js';
import { DEFAULT_KEEPER_STALL_ALERT_SECONDS } from './config.js';
import { formatKeeperError } from './errors.js';

export const CONVERSION_STALL_ALERT_KEY = 'keeper:conversion_stall';
/** Run non-HYPE Arena conversion sweep in the final 5 minutes before UTC midnight so fees score in the closing epoch. */
export const PRE_EPOCH_END_SWEEP_WINDOW_SECONDS = 300;
import { type ArenaActionReport, type ArenaLoopGateway, runArenaLoop } from './arenaLoop.js';
import {
  type ArenaAssetActionReport,
  type ArenaAssetLoopGateway,
  type ArenaAssetSkipTrackerEntry,
  DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS,
  runArenaAssetLoop,
} from './arenaAssetLoop.js';
import { type BuybackActionReport, type BuybackLoopGateway, runBuybackLoop } from './buybackLoop.js';
import { type DividendActionReport, type DividendLoopGateway, runDividendLoop } from './dividendLoop.js';
import {
  type FillerLoopGateway,
  type FillerLowStockWarning,
  type FillerRateActionReport,
  runFillerRateLoop,
} from './fillerLoop.js';
import {
  type HookActionReport,
  type HookLoopGateway,
  type PoolCreatorTarget,
  type ReferralBucketTarget,
  type TokenBuybackCandidate,
  runHookLoop,
} from './hookLoop.js';

export interface KeeperTargetsSnapshot {
  readonly quoteAssets: readonly Address[];
  readonly erc20QuoteAssets: readonly Address[];
  readonly arenaEpochs: readonly bigint[];
  readonly poolIds: readonly PoolCreatorTarget[];
  readonly referralTargets: readonly ReferralBucketTarget[];
  readonly dividendTokens: readonly Address[];
  readonly buybackCandidates: readonly TokenBuybackCandidate[];
  readonly arenaCandidateTokens: readonly Address[];
  readonly arenaCandidateReferrers: readonly Address[];
}

export interface KeeperTargetsProvider {
  getTargets(nowSeconds: number): Promise<KeeperTargetsSnapshot>;
}

export interface KeeperTickReport {
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly gasCheck: GasCheckResult | null;
  readonly hookActions: readonly HookActionReport[];
  readonly dividendActions: readonly DividendActionReport[];
  readonly arenaActions: readonly ArenaActionReport[];
  readonly arenaAssetActions: readonly ArenaAssetActionReport[];
  readonly buybackActions: readonly BuybackActionReport[];
  readonly fillerActions: readonly FillerRateActionReport[];
  readonly fillerLowStockWarnings: readonly FillerLowStockWarning[];
  readonly errors: readonly string[];
}

export interface KeeperRunnerOptions {
  readonly keeperAddress: Address | null;
  readonly getKeeperBalance: (address: Address) => Promise<bigint>;
  readonly lowGasAlerter: LowGasAlerter;
  readonly targetsProvider: KeeperTargetsProvider;
  readonly hookGateway: HookLoopGateway;
  readonly dividendGateway: DividendLoopGateway;
  readonly arenaGateway: ArenaLoopGateway;
  readonly arenaAssetGateway?: ArenaAssetLoopGateway | null;
  readonly arenaAssetStallAlertSeconds?: number;
  readonly buybackGateway: BuybackLoopGateway;
  readonly fillerGateway?: FillerLoopGateway | null;
  readonly fillerRateMaxAge?: number;
  readonly fillerSpreadBps?: number;
  readonly fillerRateMoveBps?: number;
  readonly fillerLowStockDays?: number;
  readonly loopIntervalMs: number;
  readonly minFlushWei: bigint;
  readonly minBurnHypeWei: bigint;
  readonly slippageBps: number;
  readonly txDeadlineSeconds: number;
  readonly dryRun: boolean;
  readonly enableEmergencyFallback?: boolean;
  readonly stallAlertSeconds?: number;
  readonly now?: () => number;
  readonly getChainTimestamp?: () => Promise<number>;
  readonly onTickComplete?: (report: KeeperTickReport) => void;
}

/** Returns true shortly before a UTC epoch closes (before the 15-minute challenge window begins). */
export function isPreEpochEndSweepWindow(
  nowSeconds: number,
  windowSeconds: number = PRE_EPOCH_END_SWEEP_WINDOW_SECONDS,
): boolean {
  const epochDuration = Number(EPOCH_DURATION);
  const currentEpochEnd = (Math.floor(nowSeconds / epochDuration) + 1) * epochDuration;
  const secondsRemaining = currentEpochEnd - nowSeconds;
  return secondsRemaining > 0 && secondsRemaining <= windowSeconds;
}

/** Returns true when any non-finalized target epoch is inside its 15-minute challenge window. */
function hasActiveArenaChallengeWindow(
  epochs: readonly bigint[],
  nowSeconds: number,
  arenaActions: readonly ArenaActionReport[],
): boolean {
  const nowBig = BigInt(nowSeconds);
  const finalizedEpochs = new Set(
    arenaActions.filter((a) => a.action === 'skipped_finalized').map((a) => a.epoch),
  );
  for (const epoch of epochs) {
    if (finalizedEpochs.has(epoch)) continue;
    const epochEnd = (epoch + 1n) * EPOCH_DURATION;
    if (nowBig >= epochEnd && nowBig < epochEnd + CHALLENGE_WINDOW) {
      return true;
    }
  }
  return false;
}

/** Coordinates all 4 keeper settlement loops and low-gas ops alerts with strict non-overlapping execution. */
export class KeeperRunner {
  private timer: ReturnType<typeof setInterval> | null = null;
  private runningTick = false;
  private activeTickPromise: Promise<KeeperTickReport> | null = null;
  private lastTxSentAtSeconds: number | null = null;
  private readonly arenaAssetSkipTracker = new Map<Address, ArenaAssetSkipTrackerEntry>();
  private readonly winnerBuybackSkipTracker = new Map<Address, ArenaAssetSkipTrackerEntry>();
  private readonly collarEdgeAlertActive = new Set<Address>();

  constructor(private readonly options: KeeperRunnerOptions) {}

  private nowSeconds(): number {
    return (this.options.now ?? (() => Math.floor(Date.now() / 1000)))();
  }

  /** Executes one isolated tick across gas check -> arena -> hook flush -> dividends -> $POUR buyback. */
  async runOnce(): Promise<KeeperTickReport> {
    if (this.activeTickPromise) {
      return this.activeTickPromise;
    }
    this.runningTick = true;
    const promise = this.executeTick().finally(() => {
      this.runningTick = false;
      this.activeTickPromise = null;
    });
    this.activeTickPromise = promise;
    return promise;
  }

  private async resolveTickNowSeconds(): Promise<number> {
    if (this.options.getChainTimestamp) {
      try {
        const ts = await this.options.getChainTimestamp();
        if (Number.isSafeInteger(ts) && ts > 0) {
          return ts;
        }
      } catch {
        // Fall back to local clock if latest block read transiently fails
      }
    }
    return this.nowSeconds();
  }

  private async executeTick(): Promise<KeeperTickReport> {
    const startedAt = await this.resolveTickNowSeconds();
    if (this.lastTxSentAtSeconds === null) {
      this.lastTxSentAtSeconds = startedAt;
    }
    const chainOffset = startedAt - Math.floor(Date.now() / 1000);
    const tickNow = (): number => Math.floor(Date.now() / 1000) + chainOffset;
    const errors: string[] = [];
    let gasCheck: GasCheckResult | null = null;
    let hookActions: readonly HookActionReport[] = [];
    let dividendActions: readonly DividendActionReport[] = [];
    let arenaActions: readonly ArenaActionReport[] = [];
    let arenaAssetActions: readonly ArenaAssetActionReport[] = [];
    let buybackActions: readonly BuybackActionReport[] = [];
    let fillerActions: readonly FillerRateActionReport[] = [];
    let fillerLowStockWarnings: readonly FillerLowStockWarning[] = [];

    if (this.options.keeperAddress) {
      try {
        const balanceWei = await this.options.getKeeperBalance(this.options.keeperAddress);
        gasCheck = await this.options.lowGasAlerter.checkBalance(this.options.keeperAddress, balanceWei);
      } catch (error: unknown) {
        errors.push(`gas_check: ${formatKeeperError(error)}`);
      }
    }

    let targets: KeeperTargetsSnapshot;
    try {
      targets = await this.options.targetsProvider.getTargets(startedAt);
    } catch (error: unknown) {
      errors.push(`targets: ${formatKeeperError(error)}`);
      const sentTxThisTick =
      hookActions.some((a) => Boolean(a.txHash)) ||
      dividendActions.some((a) => Boolean(a.txHash)) ||
      arenaActions.some((a) => Boolean(a.txHash)) ||
      arenaAssetActions.some((a) => Boolean(a.txHash)) ||
      buybackActions.some((a) => Boolean(a.txHash)) ||
      fillerActions.some((a) => Boolean(a.txHash));
    const pendingConversionCount = dividendActions.filter(
      (a) =>
        a.action === 'dry_run_convert' ||
        a.action === 'dry_run_emergency' ||
        a.action === 'skipped_cooldown' ||
        a.action === 'skipped_zero_min_out' ||
        (a.action === 'failed' && a.clipAmount !== undefined && a.clipAmount > 0n),
    ).length;
    const stallCheckNow = tickNow();
    if (sentTxThisTick) {
      this.lastTxSentAtSeconds = stallCheckNow;
      try {
        await this.options.lowGasAlerter.resolveOpsAlert(
          CONVERSION_STALL_ALERT_KEY,
          'keeper transaction landed',
        );
      } catch {
        // Ops alerting must never abort keeper tick scheduling
      }
    } else if (pendingConversionCount > 0) {
      const stallAlertSeconds = this.options.stallAlertSeconds ?? DEFAULT_KEEPER_STALL_ALERT_SECONDS;
      const stalledSeconds = stallCheckNow - this.lastTxSentAtSeconds;
      if (stalledSeconds >= stallAlertSeconds) {
        try {
          await this.options.lowGasAlerter.sendOpsAlert(
            `[ALERT][keeper] No keeper transaction sent for ${stalledSeconds}s while ${pendingConversionCount} dividend conversion(s) are pending`,
            CONVERSION_STALL_ALERT_KEY,
          );
        } catch {
          // Ops alerting must never abort keeper tick scheduling
        }
      }
    }

    const finishedAt = this.nowSeconds();
      const report: KeeperTickReport = {
        startedAt,
        finishedAt,
        gasCheck,
        hookActions,
        dividendActions,
        arenaActions,
        arenaAssetActions,
        buybackActions,
        fillerActions,
        fillerLowStockWarnings,
        errors,
      };
      this.notifyTickComplete(report);
      return report;
    }

    const runArenaAssets = async (): Promise<void> => {
      if (!this.options.arenaAssetGateway) return;
      try {
        arenaAssetActions = await runArenaAssetLoop({
          gateway: this.options.arenaAssetGateway,
          erc20QuoteAssets: targets.erc20QuoteAssets,
          winnerCandidates: targets.arenaCandidateTokens,
          txDeadlineSeconds: this.options.txDeadlineSeconds,
          slippageBps: this.options.slippageBps,
          dryRun: this.options.dryRun,
          stallAlertSeconds:
            this.options.arenaAssetStallAlertSeconds ?? DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS,
          skipTracker: this.arenaAssetSkipTracker,
          winnerSkipTracker: this.winnerBuybackSkipTracker,
          collarEdgeAlertActive: this.collarEdgeAlertActive,
          now: tickNow,
          onAlert: async (message, key) => {
            await this.options.lowGasAlerter.sendOpsAlert(message, key);
          },
          onResolveAlert: async (key, message) => {
            await this.options.lowGasAlerter.resolveOpsAlert(key, message);
          },
        });
      } catch (error: unknown) {
        errors.push(`arena_asset_loop: ${formatKeeperError(error)}`);
      }
    };

    // Shortly before each UTC epoch ends (before the 15-minute challenge window begins), sweep eligible non-HYPE
    // Arena balances into HYPE so fees earned during the closing epoch credit that epoch rather than the next day.
    const preEpochEndSweep = isPreEpochEndSweepWindow(startedAt);
    if (preEpochEndSweep) {
      await runArenaAssets();
    }

    // Sequential loop execution guarantees zero nonce contention; Arena proposals/finalization always run ahead of routine work.
    try {
      arenaActions = await runArenaLoop({
        gateway: this.options.arenaGateway,
        targetEpochs: targets.arenaEpochs,
        candidateTokens: targets.arenaCandidateTokens,
        candidateReferrers: targets.arenaCandidateReferrers,
        dryRun: this.options.dryRun,
        now: tickNow,
        onAlert: async (message, key) => {
          await this.options.lowGasAlerter.sendOpsAlert(message, key);
        },
        onResolveAlert: async (key, message) => {
          await this.options.lowGasAlerter.resolveOpsAlert(key, message);
        },
      });
    } catch (error: unknown) {
      errors.push(`arena_loop: ${formatKeeperError(error)}`);
    }

    // Defer routine conversions and non-HYPE asset sweeps during an active 15-minute challenge window so proposals
    // are never delayed and post-midnight conversions cleanly credit the new active epoch once the window closes.
    const arenaWindowActive = hasActiveArenaChallengeWindow(
      targets.arenaEpochs,
      tickNow(),
      arenaActions,
    );

    if (!arenaWindowActive) {
      if (!preEpochEndSweep) {
        await runArenaAssets();
      }
      try {
        hookActions = await runHookLoop({
          gateway: this.options.hookGateway,
          quoteAssets: targets.quoteAssets,
          arenaEpochs: targets.arenaEpochs,
          poolIds: targets.poolIds,
          referralTargets: targets.referralTargets,
          buybackCandidates: targets.buybackCandidates,
          minFlushWei: this.options.minFlushWei,
          slippageBps: this.options.slippageBps,
          txDeadlineSeconds: this.options.txDeadlineSeconds,
          dryRun: this.options.dryRun,
          now: tickNow,
        });
      } catch (error: unknown) {
        errors.push(`hook_loop: ${formatKeeperError(error)}`);
      }

      if (this.options.fillerGateway) {
        try {
          const fillerRes = await runFillerRateLoop({
            gateway: this.options.fillerGateway,
            maxAgeSeconds: this.options.fillerRateMaxAge,
            spreadBps: this.options.fillerSpreadBps,
            moveThresholdBps: this.options.fillerRateMoveBps,
            lowStockDays: this.options.fillerLowStockDays,
            dryRun: this.options.dryRun,
            now: tickNow,
            onAlert: async (message, key) => {
              await this.options.lowGasAlerter.sendOpsAlert(message, key);
            },
            onResolveAlert: async (key, message) => {
              await this.options.lowGasAlerter.resolveOpsAlert(key, message);
            },
          });
          fillerActions = fillerRes.rateActions;
          fillerLowStockWarnings = fillerRes.lowStockWarnings;
        } catch (error: unknown) {
          errors.push(`filler_loop: ${formatKeeperError(error)}`);
        }
      }

      try {
        dividendActions = await runDividendLoop({
          gateway: this.options.dividendGateway,
          candidateTokens: targets.dividendTokens,
          slippageBps: this.options.slippageBps,
          txDeadlineSeconds: this.options.txDeadlineSeconds,
          dryRun: this.options.dryRun,
          enableEmergencyFallback: this.options.enableEmergencyFallback,
          now: tickNow,
        });
      } catch (error: unknown) {
        errors.push(`dividend_loop: ${formatKeeperError(error)}`);
      }

      try {
        buybackActions = await runBuybackLoop({
          gateway: this.options.buybackGateway,
          erc20QuoteAssets: targets.erc20QuoteAssets,
          minBurnHypeWei: this.options.minBurnHypeWei,
          slippageBps: this.options.slippageBps,
          txDeadlineSeconds: this.options.txDeadlineSeconds,
          dryRun: this.options.dryRun,
          now: tickNow,
        });
      } catch (error: unknown) {
        errors.push(`buyback_loop: ${formatKeeperError(error)}`);
      }
    }

    const sentTxThisTick =
      hookActions.some((a) => Boolean(a.txHash)) ||
      dividendActions.some((a) => Boolean(a.txHash)) ||
      arenaActions.some((a) => Boolean(a.txHash)) ||
      arenaAssetActions.some((a) => Boolean(a.txHash)) ||
      buybackActions.some((a) => Boolean(a.txHash)) ||
      fillerActions.some((a) => Boolean(a.txHash));
    const pendingConversionCount = dividendActions.filter(
      (a) =>
        a.action === 'dry_run_convert' ||
        a.action === 'dry_run_emergency' ||
        a.action === 'skipped_cooldown' ||
        a.action === 'skipped_zero_min_out' ||
        (a.action === 'failed' && a.clipAmount !== undefined && a.clipAmount > 0n),
    ).length;
    const stallCheckNow = tickNow();
    if (sentTxThisTick) {
      this.lastTxSentAtSeconds = stallCheckNow;
      try {
        await this.options.lowGasAlerter.resolveOpsAlert(
          CONVERSION_STALL_ALERT_KEY,
          'keeper transaction landed',
        );
      } catch {
        // Ops alerting must never abort keeper tick scheduling
      }
    } else if (pendingConversionCount > 0) {
      const stallAlertSeconds = this.options.stallAlertSeconds ?? DEFAULT_KEEPER_STALL_ALERT_SECONDS;
      const stalledSeconds = stallCheckNow - this.lastTxSentAtSeconds;
      if (stalledSeconds >= stallAlertSeconds) {
        try {
          await this.options.lowGasAlerter.sendOpsAlert(
            `[ALERT][keeper] No keeper transaction sent for ${stalledSeconds}s while ${pendingConversionCount} dividend conversion(s) are pending`,
            CONVERSION_STALL_ALERT_KEY,
          );
        } catch {
          // Ops alerting must never abort keeper tick scheduling
        }
      }
    }

    const finishedAt = this.nowSeconds();
    const report: KeeperTickReport = {
      startedAt,
      finishedAt,
      gasCheck,
      hookActions,
      dividendActions,
      arenaActions,
      arenaAssetActions,
      buybackActions,
      fillerActions,
      fillerLowStockWarnings,
      errors,
    };
    this.notifyTickComplete(report);
    return report;
  }

  private notifyTickComplete(report: KeeperTickReport): void {
    try {
      this.options.onTickComplete?.(report);
    } catch {
      // Telemetry callbacks must never abort keeper tick scheduling
    }
  }

  start(): void {
    if (this.timer !== null) return;
    void this.runOnce();
    this.timer = setInterval(() => {
      if (!this.runningTick) {
        void this.runOnce();
      }
    }, this.options.loopIntervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeTickPromise) {
      await this.activeTickPromise;
    }
  }
}
