import { CHALLENGE_WINDOW, EPOCH_DURATION } from '@pour/shared';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { formatKeeperError } from './errors.js';

export interface ArenaEpochOnChainState {
  readonly epoch: bigint;
  readonly finalized: boolean;
  readonly potHype: bigint;
  readonly leadingToken: Address;
  readonly leadingTokenScore: bigint;
  readonly topReferrers: readonly Address[];
  readonly pendingHookArenaPot: bigint;
}

export interface ArenaLoopGateway {
  getEpochState(epoch: bigint): Promise<ArenaEpochOnChainState>;
  getTokenScore(epoch: bigint, token: Address): Promise<bigint>;
  getReferrerScore(epoch: bigint, referrer: Address): Promise<bigint>;
  sendFlushArenaPot(epoch: bigint): Promise<Hex>;
  sendProposeTokenWinner(epoch: bigint, token: Address): Promise<Hex>;
  sendProposeTopReferrer(epoch: bigint, referrer: Address): Promise<Hex>;
  sendFinalizeEpoch(epoch: bigint): Promise<Hex>;
}

export interface ArenaLoopOptions {
  readonly gateway: ArenaLoopGateway;
  readonly targetEpochs: readonly bigint[];
  readonly candidateTokens: readonly Address[];
  readonly candidateReferrers: readonly Address[];
  readonly dryRun: boolean;
  readonly now?: () => number;
}

export interface ArenaActionReport {
  readonly epoch: bigint;
  readonly action:
    | 'flushed_pot'
    | 'proposed_token'
    | 'proposed_referrer'
    | 'finalized'
    | 'dry_run_flush'
    | 'dry_run_propose_token'
    | 'dry_run_propose_referrer'
    | 'dry_run_finalize'
    | 'skipped_finalized'
    | 'skipped_epoch_active'
    | 'skipped_empty_pot'
    | 'failed';
  readonly target?: Address;
  readonly score?: bigint;
  readonly txHash?: Hex;
  readonly error?: string;
}

/** Manages the Daily Arena 15-minute challenge proposals and trustless post-window `finalizeEpoch` settlement. */
export async function runArenaLoop(options: ArenaLoopOptions): Promise<readonly ArenaActionReport[]> {
  const nowSeconds = BigInt((options.now ?? (() => Math.floor(Date.now() / 1000)))());
  const reports: ArenaActionReport[] = [];

  for (const epoch of options.targetEpochs) {
    try {
      const epochEnd = (epoch + 1n) * EPOCH_DURATION;
      const challengeWindowEnd = epochEnd + CHALLENGE_WINDOW;

      if (nowSeconds < epochEnd) {
        reports.push({ epoch, action: 'skipped_epoch_active' });
        continue;
      }

      const state = await options.gateway.getEpochState(epoch);
      if (state.finalized) {
        reports.push({ epoch, action: 'skipped_finalized' });
        continue;
      }

      // Always flush any pending LaunchHook ERC-6909 arena pot before finalizing or proposing
      if (state.pendingHookArenaPot > 0n) {
        if (options.dryRun) {
          reports.push({ epoch, action: 'dry_run_flush' });
        } else {
          const txHash = await options.gateway.sendFlushArenaPot(epoch);
          reports.push({ epoch, action: 'flushed_pot', txHash });
        }
      }

      // 1. Inside 15-minute challenge window: submit strictly improving winner & top-5 referrer proposals
      if (nowSeconds < challengeWindowEnd) {
        let bestToken: Address | null = null;
        let bestTokenScore = state.leadingTokenScore;

        for (const rawToken of options.candidateTokens) {
          const token = getAddress(rawToken);
          const score = await options.gateway.getTokenScore(epoch, token);
          if (score > bestTokenScore) {
            bestToken = token;
            bestTokenScore = score;
          }
        }

        if (bestToken !== null && bestTokenScore > state.leadingTokenScore) {
          if (options.dryRun) {
            reports.push({
              epoch,
              action: 'dry_run_propose_token',
              target: bestToken,
              score: bestTokenScore,
            });
          } else {
            const txHash = await options.gateway.sendProposeTokenWinner(epoch, bestToken);
            reports.push({
              epoch,
              action: 'proposed_token',
              target: bestToken,
              score: bestTokenScore,
              txHash,
            });
          }
        }

        const currentBoard = state.topReferrers.map((addr) => getAddress(addr));
        const boardSet = new Set<Address>(currentBoard.filter((addr) => addr !== zeroAddress));
        const boardScores = new Map<Address, bigint>();
        for (const existingRef of boardSet) {
          boardScores.set(existingRef, await options.gateway.getReferrerScore(epoch, existingRef));
        }

        const scoredCandidates: Array<{ readonly referrer: Address; readonly score: bigint }> = [];
        const seenCandidates = new Set<Address>();
        for (const rawRef of options.candidateReferrers) {
          const ref = getAddress(rawRef);
          if (ref === zeroAddress || boardSet.has(ref) || seenCandidates.has(ref)) continue;
          seenCandidates.add(ref);
          const score = await options.gateway.getReferrerScore(epoch, ref);
          if (score > 0n) {
            scoredCandidates.push({ referrer: ref, score });
          }
        }
        scoredCandidates.sort((a, b) => (b.score > a.score ? 1 : b.score < a.score ? -1 : 0));

        // Maintain simulated 5-slot board so we only propose referrers that genuinely enter/improve top 5
        const simBoard: Array<{ readonly referrer: Address; readonly score: bigint }> = [...boardSet]
          .map((referrer) => ({ referrer, score: boardScores.get(referrer) ?? 0n }))
          .sort((a, b) => (b.score > a.score ? 1 : b.score < a.score ? -1 : 0))
          .slice(0, 5);

        for (const candidate of scoredCandidates) {
          const lowestScore = simBoard.length < 5 ? 0n : (simBoard[4]?.score ?? 0n);
          if (simBoard.length < 5 || candidate.score > lowestScore) {
            if (options.dryRun) {
              reports.push({
                epoch,
                action: 'dry_run_propose_referrer',
                target: candidate.referrer,
                score: candidate.score,
              });
            } else {
              const txHash = await options.gateway.sendProposeTopReferrer(epoch, candidate.referrer);
              reports.push({
                epoch,
                action: 'proposed_referrer',
                target: candidate.referrer,
                score: candidate.score,
                txHash,
              });
            }
            simBoard.push(candidate);
            simBoard.sort((a, b) => (b.score > a.score ? 1 : b.score < a.score ? -1 : 0));
            if (simBoard.length > 5) simBoard.length = 5;
          }
        }

        continue;
      }

      // 2. Challenge window closed: finalize epoch cleanly
      const totalPot = state.potHype + state.pendingHookArenaPot;
      if (totalPot <= 0n) {
        reports.push({ epoch, action: 'skipped_empty_pot' });
        continue;
      }

      if (options.dryRun) {
        reports.push({ epoch, action: 'dry_run_finalize' });
        continue;
      }

      const txHash = await options.gateway.sendFinalizeEpoch(epoch);
      reports.push({ epoch, action: 'finalized', txHash });
    } catch (error: unknown) {
      reports.push({
        epoch,
        action: 'failed',
        error: formatKeeperError(error),
      });
    }
  }

  return reports;
}
