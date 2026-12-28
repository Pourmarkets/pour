import { CHALLENGE_WINDOW, DEFAULT_DEPLOYMENT_ID, EPOCH_DURATION } from '@pour/shared';
import { type Address, getAddress, zeroAddress } from 'viem';
import { type GasCheckResult, LowGasAlerter } from './alerts.js';
import { DEFAULT_KEEPER_STALL_ALERT_SECONDS } from './config.js';
import { formatKeeperError } from './errors.js';

export const CONVERSION_STALL_ALERT_KEY = 'keeper:conversion_stall';
const STALL_LOG_COOLDOWN_SECONDS = 900;
const MAX_NON_HYPE_WINNER_CANDIDATES = 500;

/** Returns the deployment-scoped ops alert key for keeper 6-hour liveness stall alerts. */
export function keeperStallAlertKey(deploymentId: string): string {
  return `keeper:stall:${deploymentId}`;
}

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
  type SplitPoolTarget,
  type TokenBuybackCandidate,
  runHookLoop,
} from './hookLoop.js';
import {
  type PredictActionReport,
  type PredictLoopGateway,
  runPredictLoop,
} from './predictLoop.js';
import {
  type VaultActionReport,
  type VaultLoopGateway,
  createVaultLoopState,
  runVaultCycle,
} from './vaultLoop.js';

export interface KeeperTargetsSnapshot {
  readonly quoteAssets: readonly Address[];
  readonly erc20QuoteAssets: readonly Address[];
  readonly arenaEpochs: readonly bigint[];
  readonly poolIds: readonly PoolCreatorTarget[];
  readonly splitPools?: readonly SplitPoolTarget[];
  readonly referralTargets: readonly ReferralBucketTarget[];
  readonly dividendTokens: readonly Address[];
  readonly buybackCandidates: readonly TokenBuybackCandidate[];
  readonly arenaCandidateTokens: readonly Address[];
  readonly arenaCandidateReferrers: readonly Address[];
  readonly activePredictMarketIds?: readonly bigint[];
  readonly predictCandidateTokens?: readonly Address[];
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
  readonly predictActions: readonly PredictActionReport[];
  readonly vaultActions: readonly VaultActionReport[];
  readonly errors: readonly string[];
}

export interface KeeperRunnerOptions {
  readonly deploymentId?: string;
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
  readonly pourPredict?: Address | null;
  readonly pourToken?: Address | null;
  readonly predictGateway?: PredictLoopGateway | null;
  readonly predictAutoCreateEnabled?: boolean;
  readonly predictMilestoneTargetTickOffset?: number;
  readonly predictMilestoneBetWindowSec?: number;
  readonly predictMilestoneRaceDurationSec?: number;
  readonly predictDeathmatchBetWindowSec?: number;
  readonly predictDeathmatchRaceDurationSec?: number;
  readonly predictMaxConcurrentDeathmatches?: number;
  readonly pourAlphaVaultFactory?: Address | null;
  readonly vaultGateway?: VaultLoopGateway | null;
  readonly vaultHarvestMinKntqWei?: bigint;
  readonly vaultSettleMinProfitKntqWei?: bigint;
  readonly loopIntervalMs: number;
  readonly minFlushWei: bigint;
  readonly minBurnHypeWei: bigint;
  readonly minPushHypeWei?: bigint;
  readonly supportsAutoPushTeamFees?: boolean;
  readonly slippageBps: number;
  readonly txDeadlineSeconds: number;
  readonly dryRun: boolean;
  readonly enableEmergencyFallback?: boolean;
  readonly stallAlertSeconds?: number;
  readonly logger?: { warn(message: string): void };
  readonly now?: () => number;
  readonly getChainTimestamp?: () => Promise<number>;
  readonly onBeginTick?: () => void;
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

/** Coordinates all keeper settlement loops and low-gas/stall ops alerts with strict non-overlapping execution. */
export class KeeperRunner {
  readonly deploymentId: string;
  private readonly logger: { warn(message: string): void };
  private timer: ReturnType<typeof setInterval> | null = null;
  private runningTick = false;
  private activeTickPromise: Promise<KeeperTickReport> | null = null;
  private lastTxSentAtSeconds: number | null = null;
  private stallAlertActive = false;
  private lastStallLogAtSeconds: number | null = null;
  private readonly arenaAssetSkipTracker = new Map<Address, ArenaAssetSkipTrackerEntry>();
  private readonly winnerBuybackSkipTracker = new Map<Address, ArenaAssetSkipTrackerEntry>();
  private readonly collarEdgeAlertActive = new Set<Address>();
  private readonly vaultLoopState = createVaultLoopState();

  constructor(private readonly options: KeeperRunnerOptions) {
    this.deploymentId = options.deploymentId ?? DEFAULT_DEPLOYMENT_ID;
    this.logger = options.logger ?? console;
  }

  private scopeAlertKey(key?: string): string | undefined {
    return key ? `${this.deploymentId}:${key}` : undefined;
  }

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
    this.options.onBeginTick?.();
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
    let predictActions: readonly PredictActionReport[] = [];
    let vaultActions: readonly VaultActionReport[] = [];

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
        predictActions,
        vaultActions,
        errors,
      };
      this.notifyTickComplete(report);
      return report;
    }

    const runArenaAssets = async (): Promise<void> => {
      if (!this.options.arenaAssetGateway) return;
      // Merge previous-epoch Arena candidates with all non-HYPE launched tokens so delayed or multi-clip
      // non-HYPE Arena winners continue dispatching cleanly past UTC midnight.
      const winnerCandidateSet = new Set<Address>();
      for (const addr of targets.arenaCandidateTokens) {
        const normalized = getAddress(addr);
        if (normalized !== zeroAddress) winnerCandidateSet.add(normalized);
      }
      let nonHypeAdded = 0;
      for (const candidate of targets.buybackCandidates) {
        if (nonHypeAdded >= MAX_NON_HYPE_WINNER_CANDIDATES) break;
        if (getAddress(candidate.quoteAsset) === zeroAddress) continue;
        const normalized = getAddress(candidate.token);
        if (normalized !== zeroAddress && !winnerCandidateSet.has(normalized)) {
          winnerCandidateSet.add(normalized);
          nonHypeAdded += 1;
        }
      }
      try {
        arenaAssetActions = await runArenaAssetLoop({
          gateway: this.options.arenaAssetGateway,
          erc20QuoteAssets: targets.erc20QuoteAssets,
          winnerCandidates: [...winnerCandidateSet],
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
            await this.options.lowGasAlerter.sendOpsAlert(message, this.scopeAlertKey(key));
          },
          onResolveAlert: async (key, message) => {
            await this.options.lowGasAlerter.resolveOpsAlert(this.scopeAlertKey(key) ?? key, message);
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
          await this.options.lowGasAlerter.sendOpsAlert(message, this.scopeAlertKey(key));
        },
        onResolveAlert: async (key, message) => {
          await this.options.lowGasAlerter.resolveOpsAlert(this.scopeAlertKey(key) ?? key, message);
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
          splitPools: targets.splitPools,
          supportsAutoPushTeamFees: this.options.supportsAutoPushTeamFees,
          minPushHypeWei: this.options.minPushHypeWei,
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
              await this.options.lowGasAlerter.sendOpsAlert(message, this.scopeAlertKey(key));
            },
            onResolveAlert: async (key, message) => {
              await this.options.lowGasAlerter.resolveOpsAlert(this.scopeAlertKey(key) ?? key, message);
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
          supportsErc20PourQuote: this.options.supportsAutoPushTeamFees,
          now: tickNow,
        });
      } catch (error: unknown) {
        errors.push(`buyback_loop: ${formatKeeperError(error)}`);
      }
    }

    if (this.options.pourPredict && this.options.predictGateway) {
      try {
        const predictRes = await runPredictLoop({
          pourPredict: this.options.pourPredict,
          gateway: this.options.predictGateway,
          activeMarketIds: targets.activePredictMarketIds ?? [],
          pourToken: this.options.pourToken,
          candidateTokens: targets.predictCandidateTokens ?? [],
          autoCreateEnabled: this.options.predictAutoCreateEnabled,
          milestoneTargetTickOffset: this.options.predictMilestoneTargetTickOffset,
          milestoneBetWindowSec: this.options.predictMilestoneBetWindowSec,
          milestoneRaceDurationSec: this.options.predictMilestoneRaceDurationSec,
          deathmatchBetWindowSec: this.options.predictDeathmatchBetWindowSec,
          deathmatchRaceDurationSec: this.options.predictDeathmatchRaceDurationSec,
          maxConcurrentDeathmatches: this.options.predictMaxConcurrentDeathmatches,
          dryRun: this.options.dryRun,
          now: tickNow,
        });
        predictActions = predictRes.actions;
      } catch (error: unknown) {
        errors.push(`predict_loop: ${formatKeeperError(error)}`);
      }
    }

    if (this.options.pourAlphaVaultFactory && this.options.vaultGateway) {
      try {
        const vaultRes = await runVaultCycle({
          pourAlphaVaultFactory: this.options.pourAlphaVaultFactory,
          gateway: this.options.vaultGateway,
          state: this.vaultLoopState,
          vaultHarvestMinKntqWei: this.options.vaultHarvestMinKntqWei,
          vaultSettleMinProfitKntqWei: this.options.vaultSettleMinProfitKntqWei,
          dryRun: this.options.dryRun,
        });
        vaultActions = vaultRes.actions;
      } catch (error: unknown) {
        errors.push(`vault_loop: ${formatKeeperError(error)}`);
      }
    }

    await this.evaluateStallAlert({
      stallCheckNow: tickNow(),
      hookActions,
      dividendActions,
      arenaActions,
      arenaAssetActions,
      buybackActions,
      fillerActions,
      predictActions,
      vaultActions,
      hasLoopErrors: errors.length > 0,
    });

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
      predictActions,
      vaultActions,
      errors,
    };
    this.notifyTickComplete(report);
    return report;
  }

  private async evaluateStallAlert(params: {
    readonly stallCheckNow: number;
    readonly hookActions: readonly HookActionReport[];
    readonly dividendActions: readonly DividendActionReport[];
    readonly arenaActions: readonly ArenaActionReport[];
    readonly arenaAssetActions: readonly ArenaAssetActionReport[];
    readonly buybackActions: readonly BuybackActionReport[];
    readonly fillerActions: readonly FillerRateActionReport[];
    readonly predictActions: readonly PredictActionReport[];
    readonly vaultActions: readonly VaultActionReport[];
    readonly hasLoopErrors: boolean;
  }): Promise<void> {
    const sentTxThisTick =
      params.hookActions.some((a) => Boolean(a.txHash)) ||
      params.dividendActions.some((a) => Boolean(a.txHash)) ||
      params.arenaActions.some((a) => Boolean(a.txHash)) ||
      params.arenaAssetActions.some((a) => Boolean(a.txHash)) ||
      params.buybackActions.some((a) => Boolean(a.txHash)) ||
      params.fillerActions.some((a) => Boolean(a.txHash)) ||
      params.predictActions.some((a) => Boolean(a.txHash)) ||
      params.vaultActions.some((a) => Boolean(a.txHash));

    const stallKey = keeperStallAlertKey(this.deploymentId);

    if (sentTxThisTick) {
      this.lastTxSentAtSeconds = params.stallCheckNow;
      this.stallAlertActive = false;
      this.lastStallLogAtSeconds = null;
      try {
        await this.options.lowGasAlerter.resolveOpsAlert(
          stallKey,
          `deployment=${this.deploymentId} keeper transaction landed`,
        );
      } catch {
        // Ops alerting must never abort keeper tick scheduling
      }
      return;
    }

    const pendingConversionCount = params.dividendActions.filter(
      (a) =>
        a.action === 'dry_run_convert' ||
        a.action === 'dry_run_emergency' ||
        a.action === 'skipped_cooldown' ||
        a.action === 'skipped_zero_min_out' ||
        (a.action === 'failed' && a.clipAmount !== undefined && a.clipAmount > 0n),
    ).length;

    const pendingArenaEpochs = new Set<bigint>();
    for (const a of params.arenaActions) {
      if (
        a.action === 'dry_run_flush' ||
        a.action === 'dry_run_propose_token' ||
        a.action === 'dry_run_propose_referrer' ||
        a.action === 'dry_run_finalize' ||
        a.action === 'missed_window_alert' ||
        a.action === 'failed'
      ) {
        pendingArenaEpochs.add(a.epoch);
      }
    }
    const pendingArenaEpochCount = pendingArenaEpochs.size;

    const pendingHookCount = params.hookActions.filter(
      (a) =>
        a.status === 'dry_run' ||
        a.status === 'failed' ||
        (a.status === 'skipped' && (a.reason === 'cooldown_active' || a.reason === 'zero_min_out')),
    ).length;

    const pendingArenaAssetCount = params.arenaAssetActions.filter(
      (a) =>
        a.status === 'dry_run' ||
        a.status === 'skipped_no_safe_price' ||
        a.status === 'skipped_gas_too_high' ||
        a.status === 'skipped_impact_too_high' ||
        a.status === 'skipped_simulation_failed' ||
        a.status === 'failed',
    ).length;

    const pendingBuybackCount = params.buybackActions.filter(
      (a) =>
        a.status === 'dry_run' ||
        a.status === 'skipped_zero_min_out' ||
        a.status === 'skipped_invalid_clip_config' ||
        a.status === 'failed',
    ).length;

    const totalPending =
      pendingConversionCount +
      pendingArenaEpochCount +
      pendingHookCount +
      pendingArenaAssetCount +
      pendingBuybackCount;

    if (totalPending > 0) {
      const stallAlertSeconds = this.options.stallAlertSeconds ?? DEFAULT_KEEPER_STALL_ALERT_SECONDS;
      const lastTxAt = this.lastTxSentAtSeconds ?? params.stallCheckNow;
      const stalledSeconds = params.stallCheckNow - lastTxAt;
      if (stalledSeconds >= stallAlertSeconds) {
        const pendingParts: string[] = [];
        if (pendingConversionCount > 0) {
          pendingParts.push(`${pendingConversionCount} dividend conversion(s)`);
        }
        if (pendingArenaEpochCount > 0) {
          pendingParts.push(`${pendingArenaEpochCount} unfinalized arena epoch(s)`);
        }
        if (pendingHookCount > 0) {
          pendingParts.push(`${pendingHookCount} hook flush/buyback(s)`);
        }
        if (pendingArenaAssetCount > 0) {
          pendingParts.push(`${pendingArenaAssetCount} arena asset conversion(s)`);
        }
        if (pendingBuybackCount > 0) {
          pendingParts.push(`${pendingBuybackCount} $POUR buyback action(s)`);
        }
        const alertMessage = `[ALERT][keeper] deployment=${this.deploymentId} No keeper transaction sent for ${stalledSeconds}s while ${pendingParts.join(', ')} are pending`;
        if (
          !this.stallAlertActive ||
          this.lastStallLogAtSeconds === null ||
          params.stallCheckNow - this.lastStallLogAtSeconds >= STALL_LOG_COOLDOWN_SECONDS
        ) {
          this.logger.warn(alertMessage);
          this.stallAlertActive = true;
          this.lastStallLogAtSeconds = params.stallCheckNow;
        }
        try {
          await this.options.lowGasAlerter.sendOpsAlert(alertMessage, stallKey);
        } catch {
          // Ops alerting must never abort keeper tick scheduling
        }
      }
      return;
    }

    if (!params.hasLoopErrors) {
      this.stallAlertActive = false;
      this.lastStallLogAtSeconds = null;
      try {
        await this.options.lowGasAlerter.resolveOpsAlert(
          stallKey,
          `deployment=${this.deploymentId} pending work cleared`,
        );
      } catch {
        // Ops alerting must never abort keeper tick scheduling
      }
    }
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
    const runSafely = (): void => {
      void this.runOnce().catch((error: unknown) => {
        this.logger.warn(
          `[keeper][runner] deployment=${this.deploymentId} unhandled tick error: ${formatKeeperError(error)}`,
        );
      });
    };
    runSafely();
    this.timer = setInterval(() => {
      if (!this.runningTick) {
        runSafely();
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
