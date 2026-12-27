import {
  PREDICT_END_GRACE_SEC,
  PREDICT_MARKET_KIND,
  PREDICT_MIN_CHECKPOINT_GAP_SEC,
  PREDICT_OUTCOME,
  PREDICT_REQUIRED_HITS,
  PREDICT_START_GRACE_SEC,
} from '@pour/shared';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { decodePourRevertError, formatKeeperError } from './errors.js';

export const DEFAULT_PREDICT_MILESTONE_TARGET_TICK_OFFSET = 6_931;
export const DEFAULT_PREDICT_MILESTONE_BET_WINDOW_SEC = 1_200;
export const DEFAULT_PREDICT_MILESTONE_RACE_DURATION_SEC = 3_600;
export const DEFAULT_PREDICT_DEATHMATCH_BET_WINDOW_SEC = 900;
export const DEFAULT_PREDICT_DEATHMATCH_RACE_DURATION_SEC = 3_600;
export const DEFAULT_PREDICT_MAX_CONCURRENT_DEATHMATCHES = 2;

const READ_CHUNK_SIZE = 25;
const MAX_CURATED_MILESTONE_CANDIDATES = 5;

const INELIGIBLE_CREATION_ERRORS: ReadonlySet<string> = new Set([
  'InsufficientLiquidity',
  'InsufficientPoolDepth',
  'PoolNotAuthorized',
  'CollarNotConfigured',
  'ActiveMilestoneExists',
  'MaxActiveDeathmatchesReached',
  'CreationPaused',
  'SameToken',
]);

export interface PredictMarketOnChainState {
  readonly marketId: bigint;
  readonly kind: number;
  readonly outcome: number;
  readonly isToken0A: boolean;
  readonly isToken0B: boolean;
  readonly milestoneHit: boolean;
  readonly startLocked: boolean;
  readonly endLocked: boolean;
  readonly hitCount: number;
  readonly startSampleCount: number;
  readonly endSampleCount: number;
  readonly feeBps: number;
  readonly createdAt: number;
  readonly betCloseAt: number;
  readonly resolveAt: number;
  readonly lastHitAt: number;
  readonly lastStartSampleAt: number;
  readonly lastEndSampleAt: number;
  readonly targetTick: number;
  readonly startTickA: number;
  readonly startTickB: number;
  readonly endTickA: number;
  readonly endTickB: number;
  readonly tokenA: Address;
  readonly tokenB: Address;
  readonly partnerRecipient: Address;
  readonly poolIdA: Hex;
  readonly poolIdB: Hex;
  readonly maxTotalPotKntq: bigint;
  readonly yesPool: bigint;
  readonly noPool: bigint;
  readonly distributablePot: bigint;
}

export interface PredictLoopGateway {
  getMarket(marketId: bigint): Promise<PredictMarketOnChainState>;
  getPoolTick(poolId: Hex): Promise<number>;
  isCreationPaused(): Promise<boolean>;
  getActiveMilestoneMarket(token: Address): Promise<bigint>;
  getActiveDeathmatches(): Promise<bigint>;
  sendCheckpoint(marketId: bigint): Promise<Hex>;
  sendChallengeCheckpoint(marketId: bigint): Promise<Hex>;
  sendCheckpointStart(marketId: bigint): Promise<Hex>;
  sendCheckpointEnd(marketId: bigint): Promise<Hex>;
  sendResolve(marketId: bigint): Promise<Hex>;
  sendCreateMilestoneMarket(params: {
    readonly token: Address;
    readonly targetTickOffset: number;
    readonly betWindow: number;
    readonly raceDuration: number;
  }): Promise<Hex>;
  sendCreateDeathmatchMarket(params: {
    readonly tokenA: Address;
    readonly tokenB: Address;
    readonly betWindow: number;
    readonly raceDuration: number;
  }): Promise<Hex>;
}

export interface PredictLoopOptions {
  readonly pourPredict: Address | null | undefined;
  readonly gateway: PredictLoopGateway | null | undefined;
  readonly activeMarketIds: readonly bigint[];
  readonly pourToken?: Address | null;
  readonly candidateTokens?: readonly Address[];
  readonly autoCreateEnabled?: boolean;
  readonly milestoneTargetTickOffset?: number;
  readonly milestoneBetWindowSec?: number;
  readonly milestoneRaceDurationSec?: number;
  readonly deathmatchBetWindowSec?: number;
  readonly deathmatchRaceDurationSec?: number;
  readonly maxConcurrentDeathmatches?: number;
  readonly dryRun: boolean;
  readonly now?: () => number;
}

export type PredictActionKind =
  | 'checkpointed'
  | 'dry_run_checkpoint'
  | 'challenged'
  | 'dry_run_challenge'
  | 'checkpointed_start'
  | 'dry_run_checkpoint_start'
  | 'checkpointed_end'
  | 'dry_run_checkpoint_end'
  | 'resolved'
  | 'dry_run_resolve'
  | 'created_milestone'
  | 'dry_run_create_milestone'
  | 'created_deathmatch'
  | 'dry_run_create_deathmatch'
  | 'skipped_already_resolved'
  | 'skipped_betting_open'
  | 'skipped_cooldown'
  | 'skipped_target_not_met'
  | 'skipped_race_in_progress'
  | 'skipped_ineligible'
  | 'skipped_invalid_config'
  | 'failed';

export interface PredictActionReport {
  readonly marketId?: bigint;
  readonly token?: Address;
  readonly tokenB?: Address;
  readonly kind?: number;
  readonly action: PredictActionKind;
  readonly txHash?: Hex;
  readonly error?: string;
}

export interface PredictLoopResult {
  readonly status: 'disabled' | 'ok';
  readonly actions: readonly PredictActionReport[];
}

function isSwallowableCreationError(error: unknown): boolean {
  const decoded = decodePourRevertError(error);
  if (decoded && INELIGIBLE_CREATION_ERRORS.has(decoded)) {
    return true;
  }
  const formatted = formatKeeperError(error);
  for (const name of INELIGIBLE_CREATION_ERRORS) {
    if (formatted.includes(name)) {
      return true;
    }
  }
  return false;
}

function dedupeMarketIds(ids: readonly bigint[]): bigint[] {
  const seen = new Set<bigint>();
  const out: bigint[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function buildCuratedCandidates(
  pourToken: Address | null | undefined,
  candidateTokens: readonly Address[] | undefined,
): Address[] {
  const seen = new Set<string>();
  const out: Address[] = [];
  const push = (raw: Address | null | undefined): void => {
    if (!raw) return;
    const normalized = getAddress(raw);
    if (normalized === zeroAddress) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(normalized);
  };
  push(pourToken);
  if (candidateTokens) {
    for (const token of candidateTokens) {
      if (out.length >= MAX_CURATED_MILESTONE_CANDIDATES) break;
      push(token);
    }
  }
  return out;
}

/**
 * Executes Multicall3-batched PourPredict market reads, sequential checkpoint/challenge/resolution writes,
 * and optional curated Milestone/Deathmatch market auto-creation.
 */
export async function runPredictLoop(options: PredictLoopOptions): Promise<PredictLoopResult> {
  if (!options.pourPredict || getAddress(options.pourPredict) === zeroAddress || !options.gateway) {
    return { status: 'disabled', actions: [] };
  }

  const gateway = options.gateway;
  const nowSeconds = (options.now ?? (() => Math.floor(Date.now() / 1000)))();
  const actions: PredictActionReport[] = [];
  const marketIds = dedupeMarketIds(options.activeMarketIds);

  for (let i = 0; i < marketIds.length; i += READ_CHUNK_SIZE) {
    const chunk = marketIds.slice(i, i + READ_CHUNK_SIZE);

    // 1. Batched read phase: getMarket for the chunk (collapsed into 1 Multicall3 call by Viem)
    const marketResults = await Promise.allSettled(
      chunk.map((marketId) => gateway.getMarket(marketId)),
    );

    // Batch pool tick reads for unresolved Milestone markets actively in their race window
    const tickPoolIds: Hex[] = [];
    const seenPools = new Set<string>();
    for (const res of marketResults) {
      if (res.status !== 'fulfilled') continue;
      const m = res.value;
      if (
        m.outcome === PREDICT_OUTCOME.UNRESOLVED &&
        m.kind === PREDICT_MARKET_KIND.MILESTONE &&
        !m.milestoneHit &&
        nowSeconds >= m.betCloseAt &&
        nowSeconds < m.resolveAt
      ) {
        const key = m.poolIdA.toLowerCase();
        if (!seenPools.has(key)) {
          seenPools.add(key);
          tickPoolIds.push(m.poolIdA);
        }
      }
    }

    const tickResults =
      tickPoolIds.length > 0
        ? await Promise.allSettled(tickPoolIds.map((poolId) => gateway.getPoolTick(poolId)))
        : [];
    const tickByPool = new Map<string, PromiseSettledResult<number>>();
    for (let k = 0; k < tickPoolIds.length; k += 1) {
      tickByPool.set(tickPoolIds[k]!.toLowerCase(), tickResults[k]!);
    }

    // 2. Sequential per-market action phase with isolated try/catch
    for (let j = 0; j < chunk.length; j += 1) {
      const marketId = chunk[j]!;
      const marketRes = marketResults[j]!;
      if (marketRes.status === 'rejected') {
        actions.push({
          marketId,
          action: 'failed',
          error: formatKeeperError(marketRes.reason),
        });
        continue;
      }

      const market = marketRes.value;
      if (market.outcome !== PREDICT_OUTCOME.UNRESOLVED) {
        actions.push({ marketId, kind: market.kind, action: 'skipped_already_resolved' });
        continue;
      }

      try {
        if (market.kind === PREDICT_MARKET_KIND.MILESTONE) {
          if (market.milestoneHit || nowSeconds >= market.resolveAt) {
            if (options.dryRun) {
              actions.push({ marketId, kind: market.kind, action: 'dry_run_resolve' });
            } else {
              const txHash = await gateway.sendResolve(marketId);
              actions.push({ marketId, kind: market.kind, action: 'resolved', txHash });
            }
            continue;
          }

          if (nowSeconds < market.betCloseAt) {
            actions.push({ marketId, kind: market.kind, action: 'skipped_betting_open' });
            continue;
          }

          const tickRes = tickByPool.get(market.poolIdA.toLowerCase());
          if (!tickRes || tickRes.status === 'rejected') {
            throw tickRes ? tickRes.reason : new Error('Missing live tick for milestone market');
          }
          const liveTickA = tickRes.value;
          const meetsTarget = market.isToken0A
            ? liveTickA >= market.targetTick
            : liveTickA <= market.targetTick;

          if (meetsTarget) {
            if (
              market.hitCount === 0 ||
              nowSeconds >= market.lastHitAt + PREDICT_MIN_CHECKPOINT_GAP_SEC
            ) {
              if (options.dryRun) {
                actions.push({ marketId, kind: market.kind, action: 'dry_run_checkpoint' });
              } else {
                const txHash = await gateway.sendCheckpoint(marketId);
                actions.push({ marketId, kind: market.kind, action: 'checkpointed', txHash });
              }
            } else {
              actions.push({ marketId, kind: market.kind, action: 'skipped_cooldown' });
            }
            continue;
          }

          if (market.hitCount > 0 && market.hitCount < PREDICT_REQUIRED_HITS) {
            if (options.dryRun) {
              actions.push({ marketId, kind: market.kind, action: 'dry_run_challenge' });
            } else {
              const txHash = await gateway.sendChallengeCheckpoint(marketId);
              actions.push({ marketId, kind: market.kind, action: 'challenged', txHash });
            }
          } else {
            actions.push({ marketId, kind: market.kind, action: 'skipped_target_not_met' });
          }
          continue;
        }

        if (market.kind === PREDICT_MARKET_KIND.DEATHMATCH) {
          if (nowSeconds < market.betCloseAt) {
            actions.push({ marketId, kind: market.kind, action: 'skipped_betting_open' });
            continue;
          }

          const singleSided = market.yesPool === 0n || market.noPool === 0n;
          const missedStartGrace =
            !market.startLocked && nowSeconds > market.betCloseAt + PREDICT_START_GRACE_SEC;
          const missedEndGrace =
            market.startLocked &&
            !market.endLocked &&
            nowSeconds > market.resolveAt + PREDICT_END_GRACE_SEC;
          const bothLocked = market.startLocked && market.endLocked;

          if (singleSided || missedStartGrace || missedEndGrace || bothLocked) {
            if (options.dryRun) {
              actions.push({ marketId, kind: market.kind, action: 'dry_run_resolve' });
            } else {
              const txHash = await gateway.sendResolve(marketId);
              actions.push({ marketId, kind: market.kind, action: 'resolved', txHash });
            }
            continue;
          }

          if (!market.startLocked) {
            if (
              market.startSampleCount === 0 ||
              nowSeconds >= market.lastStartSampleAt + PREDICT_MIN_CHECKPOINT_GAP_SEC
            ) {
              if (options.dryRun) {
                actions.push({ marketId, kind: market.kind, action: 'dry_run_checkpoint_start' });
              } else {
                const txHash = await gateway.sendCheckpointStart(marketId);
                actions.push({
                  marketId,
                  kind: market.kind,
                  action: 'checkpointed_start',
                  txHash,
                });
              }
            } else {
              actions.push({ marketId, kind: market.kind, action: 'skipped_cooldown' });
            }
            continue;
          }

          if (nowSeconds < market.resolveAt) {
            actions.push({ marketId, kind: market.kind, action: 'skipped_race_in_progress' });
            continue;
          }

          if (
            market.endSampleCount === 0 ||
            nowSeconds >= market.lastEndSampleAt + PREDICT_MIN_CHECKPOINT_GAP_SEC
          ) {
            if (options.dryRun) {
              actions.push({ marketId, kind: market.kind, action: 'dry_run_checkpoint_end' });
            } else {
              const txHash = await gateway.sendCheckpointEnd(marketId);
              actions.push({ marketId, kind: market.kind, action: 'checkpointed_end', txHash });
            }
          } else {
            actions.push({ marketId, kind: market.kind, action: 'skipped_cooldown' });
          }
        }
      } catch (error: unknown) {
        actions.push({
          marketId,
          kind: market.kind,
          action: 'failed',
          error: formatKeeperError(error),
        });
      }
    }
  }

  // 3. Optional curated auto-creation phase
  if (options.autoCreateEnabled === true) {
    let paused = true;
    try {
      paused = await gateway.isCreationPaused();
    } catch (error: unknown) {
      actions.push({ action: 'failed', error: formatKeeperError(error) });
      return { status: 'ok', actions };
    }

    if (!paused) {
      const candidates = buildCuratedCandidates(options.pourToken, options.candidateTokens);
      if (candidates.length > 0) {
        const targetTickOffset =
          options.milestoneTargetTickOffset ?? DEFAULT_PREDICT_MILESTONE_TARGET_TICK_OFFSET;
        const milestoneBetWindow =
          options.milestoneBetWindowSec ?? DEFAULT_PREDICT_MILESTONE_BET_WINDOW_SEC;
        const milestoneRaceDuration =
          options.milestoneRaceDurationSec ?? DEFAULT_PREDICT_MILESTONE_RACE_DURATION_SEC;
        const dmBetWindow =
          options.deathmatchBetWindowSec ?? DEFAULT_PREDICT_DEATHMATCH_BET_WINDOW_SEC;
        const dmRaceDuration =
          options.deathmatchRaceDurationSec ?? DEFAULT_PREDICT_DEATHMATCH_RACE_DURATION_SEC;
        const maxConcurrentDeathmatches =
          options.maxConcurrentDeathmatches ?? DEFAULT_PREDICT_MAX_CONCURRENT_DEATHMATCHES;

        const [milestoneActiveResults, activeDmResult] = await Promise.all([
          Promise.allSettled(
            candidates.map((token) => gateway.getActiveMilestoneMarket(token)),
          ),
          gateway
            .getActiveDeathmatches()
            .then((value) => ({ status: 'fulfilled' as const, value }))
            .catch((reason: unknown) => ({ status: 'rejected' as const, reason })),
        ]);

        const ineligibleTokens = new Set<string>();

        for (let idx = 0; idx < candidates.length; idx += 1) {
          const token = candidates[idx]!;
          const activeRes = milestoneActiveResults[idx]!;
          if (activeRes.status === 'rejected') {
            actions.push({
              token,
              kind: PREDICT_MARKET_KIND.MILESTONE,
              action: 'failed',
              error: formatKeeperError(activeRes.reason),
            });
            continue;
          }
          if (activeRes.value !== 0n) {
            continue;
          }

          if (options.dryRun) {
            actions.push({
              token,
              kind: PREDICT_MARKET_KIND.MILESTONE,
              action: 'dry_run_create_milestone',
            });
            continue;
          }

          try {
            const txHash = await gateway.sendCreateMilestoneMarket({
              token,
              targetTickOffset,
              betWindow: milestoneBetWindow,
              raceDuration: milestoneRaceDuration,
            });
            actions.push({
              token,
              kind: PREDICT_MARKET_KIND.MILESTONE,
              action: 'created_milestone',
              txHash,
            });
          } catch (error: unknown) {
            if (isSwallowableCreationError(error)) {
              ineligibleTokens.add(token.toLowerCase());
              actions.push({
                token,
                kind: PREDICT_MARKET_KIND.MILESTONE,
                action: 'skipped_ineligible',
                error: formatKeeperError(error),
              });
            } else {
              actions.push({
                token,
                kind: PREDICT_MARKET_KIND.MILESTONE,
                action: 'failed',
                error: formatKeeperError(error),
              });
            }
          }
        }

        if (activeDmResult.status === 'rejected') {
          actions.push({
            kind: PREDICT_MARKET_KIND.DEATHMATCH,
            action: 'failed',
            error: formatKeeperError(activeDmResult.reason),
          });
        } else if (activeDmResult.value < BigInt(maxConcurrentDeathmatches)) {
          if (dmRaceDuration <= PREDICT_START_GRACE_SEC) {
            actions.push({
              kind: PREDICT_MARKET_KIND.DEATHMATCH,
              action: 'skipped_invalid_config',
              error: `deathmatchRaceDurationSec (${dmRaceDuration}) must exceed START_GRACE (${PREDICT_START_GRACE_SEC})`,
            });
          } else {
            const eligibleForDm = candidates.filter(
              (token) => !ineligibleTokens.has(token.toLowerCase()),
            );
            if (eligibleForDm.length >= 2) {
              const tokenA = eligibleForDm[0]!;
              const tokenB = eligibleForDm[1]!;
              if (options.dryRun) {
                actions.push({
                  token: tokenA,
                  tokenB,
                  kind: PREDICT_MARKET_KIND.DEATHMATCH,
                  action: 'dry_run_create_deathmatch',
                });
              } else {
                try {
                  const txHash = await gateway.sendCreateDeathmatchMarket({
                    tokenA,
                    tokenB,
                    betWindow: dmBetWindow,
                    raceDuration: dmRaceDuration,
                  });
                  actions.push({
                    token: tokenA,
                    tokenB,
                    kind: PREDICT_MARKET_KIND.DEATHMATCH,
                    action: 'created_deathmatch',
                    txHash,
                  });
                } catch (error: unknown) {
                  if (isSwallowableCreationError(error)) {
                    actions.push({
                      token: tokenA,
                      tokenB,
                      kind: PREDICT_MARKET_KIND.DEATHMATCH,
                      action: 'skipped_ineligible',
                      error: formatKeeperError(error),
                    });
                  } else {
                    actions.push({
                      token: tokenA,
                      tokenB,
                      kind: PREDICT_MARKET_KIND.DEATHMATCH,
                      action: 'failed',
                      error: formatKeeperError(error),
                    });
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  return { status: 'ok', actions };
}
