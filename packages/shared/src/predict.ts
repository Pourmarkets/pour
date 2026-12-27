import { z } from 'zod';
import { AddressSchema, Bytes32Schema, UintStringSchema } from './schemas.js';

export const PREDICT_MARKET_KIND = {
  MILESTONE: 0,
  DEATHMATCH: 1,
} as const;

export const PREDICT_SIDE = {
  NONE: 0,
  YES: 1,
  NO: 2,
} as const;

export const PREDICT_OUTCOME = {
  UNRESOLVED: 0,
  YES: 1,
  NO: 2,
  REFUND: 3,
} as const;

export const PREDICT_MILESTONE_PRESETS = [
  { label: '+50%', tickOffset: 4055, targetMultiplier: 1.5 },
  { label: '2x', tickOffset: 6931, targetMultiplier: 2 },
  { label: '3x', tickOffset: 10986, targetMultiplier: 3 },
  { label: '5x', tickOffset: 16094, targetMultiplier: 5 },
] as const;

export const PREDICT_BPS_DENOMINATOR = 10_000;
export const PREDICT_DEFAULT_FEE_BPS = 300;
export const PREDICT_MAX_FEE_BPS = 500;
export const PREDICT_MIN_CHECKPOINT_GAP_SEC = 60;
export const PREDICT_REQUIRED_HITS = 3;
export const PREDICT_START_GRACE_SEC = 900;
export const PREDICT_END_GRACE_SEC = 1800;

export const PredictMarketKindSchema = z.enum(['milestone', 'deathmatch']);
export const PredictSideSchema = z.enum(['yes', 'no']);
export const PredictOutcomeSchema = z.enum(['unresolved', 'yes', 'no', 'refund']);
export const PredictCheckpointKindSchema = z.enum([
  'milestone_hit',
  'milestone_reset',
  'deathmatch_start',
  'deathmatch_end',
]);

export const PredictMarketSummarySchema = z.object({
  marketId: UintStringSchema,
  deployment: z.string().min(1).max(32).optional(),
  kind: PredictMarketKindSchema,
  outcome: PredictOutcomeSchema,
  tokenA: AddressSchema,
  tokenASymbol: z.string().min(1).max(16).nullable().optional(),
  tokenAName: z.string().min(1).max(64).nullable().optional(),
  tokenAImageUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  tokenB: AddressSchema.nullable(),
  tokenBSymbol: z.string().min(1).max(16).nullable().optional(),
  tokenBName: z.string().min(1).max(64).nullable().optional(),
  tokenBImageUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  poolIdA: Bytes32Schema,
  poolIdB: Bytes32Schema.nullable(),
  isToken0A: z.boolean(),
  isToken0B: z.boolean(),
  partnerRecipient: AddressSchema,
  feeBps: z.number().int().min(0).max(PREDICT_MAX_FEE_BPS),
  createdAt: z.number().int().nonnegative(),
  betCloseAt: z.number().int().nonnegative(),
  resolveAt: z.number().int().nonnegative(),
  targetTick: z.number().int().nullable(),
  startTickA: z.number().int().nullable(),
  startTickB: z.number().int().nullable(),
  endTickA: z.number().int().nullable(),
  endTickB: z.number().int().nullable(),
  milestoneHit: z.boolean(),
  hitCount: z.number().int().min(0).max(PREDICT_REQUIRED_HITS),
  lastHitAt: z.number().int().nonnegative(),
  startLocked: z.boolean(),
  startSampleCount: z.number().int().min(0).max(PREDICT_REQUIRED_HITS),
  lastStartSampleAt: z.number().int().nonnegative(),
  endLocked: z.boolean(),
  endSampleCount: z.number().int().min(0).max(PREDICT_REQUIRED_HITS),
  lastEndSampleAt: z.number().int().nonnegative(),
  maxTotalPotKntq: UintStringSchema,
  yesPoolKntq: UintStringSchema,
  noPoolKntq: UintStringSchema,
  distributablePotKntq: UintStringSchema,
  burnFeeKntq: UintStringSchema,
  partnerFeeKntq: UintStringSchema,
  bettorCount: z.number().int().nonnegative().optional(),
});

export const PredictBetRowSchema = z.object({
  id: z.string().min(1),
  marketId: UintStringSchema,
  bettor: AddressSchema,
  side: PredictSideSchema,
  amountKntq: UintStringSchema,
  blockNumber: z.number().int().nonnegative(),
  blockTimestamp: z.number().int().nonnegative(),
  txHash: Bytes32Schema,
  logIndex: z.number().int().nonnegative(),
});

export const PredictCheckpointRowSchema = z.object({
  id: z.string().min(1),
  marketId: UintStringSchema,
  kind: PredictCheckpointKindSchema,
  sampleCount: z.number().int().min(0).max(PREDICT_REQUIRED_HITS),
  tickA: z.number().int(),
  tickB: z.number().int().nullable(),
  locked: z.boolean(),
  actor: AddressSchema.nullable(),
  blockNumber: z.number().int().nonnegative(),
  blockTimestamp: z.number().int().nonnegative(),
  txHash: Bytes32Schema,
  logIndex: z.number().int().nonnegative(),
});

export const PredictMarketDetailSchema = PredictMarketSummarySchema.extend({
  recentBets: z.array(PredictBetRowSchema),
  checkpoints: z.array(PredictCheckpointRowSchema),
});

export const PredictUserPositionSchema = z.object({
  marketId: UintStringSchema,
  user: AddressSchema,
  yesStakeKntq: UintStringSchema,
  noStakeKntq: UintStringSchema,
  claimedKntq: UintStringSchema,
  claimableKntq: UintStringSchema,
  claimed: z.boolean(),
  outcome: PredictOutcomeSchema,
});

export type PredictMarketKind = z.infer<typeof PredictMarketKindSchema>;
export type PredictSide = z.infer<typeof PredictSideSchema>;
export type PredictOutcome = z.infer<typeof PredictOutcomeSchema>;
export type PredictCheckpointKind = z.infer<typeof PredictCheckpointKindSchema>;
export type PredictMarketSummary = z.infer<typeof PredictMarketSummarySchema>;
export type PredictBetRow = z.infer<typeof PredictBetRowSchema>;
export type PredictCheckpointRow = z.infer<typeof PredictCheckpointRowSchema>;
export type PredictMarketDetail = z.infer<typeof PredictMarketDetailSchema>;
export type PredictUserPosition = z.infer<typeof PredictUserPositionSchema>;

export interface ParimutuelQuoteInput {
  readonly yesPoolWei: bigint;
  readonly noPoolWei: bigint;
  readonly side: 'yes' | 'no';
  readonly stakeWei: bigint;
  readonly feeBps?: number;
}

export interface ParimutuelQuoteResult {
  readonly totalPotAfterWei: bigint;
  readonly distributablePotWei: bigint;
  readonly estPayoutWei: bigint;
  readonly estProfitWei: bigint;
  readonly impliedMultiplierBps: number;
  readonly yesPctBps: number;
  readonly noPctBps: number;
}

const BPS_DENOM_BIG = BigInt(PREDICT_BPS_DENOMINATOR);
const MAX_SAFE_INT_BIG = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Computes an exact floor-division parimutuel payout quote matching `PourPredict.resolve` and `PourPredict.claim`.
 * Single-sided markets (`yesPool == 0` or `noPool == 0`) resolve as zero-fee refunds (`1.00x`) on-chain.
 */
export function computeParimutuelQuote(input: ParimutuelQuoteInput): ParimutuelQuoteResult {
  const { yesPoolWei, noPoolWei, side, stakeWei } = input;
  const feeBps = input.feeBps ?? PREDICT_DEFAULT_FEE_BPS;

  if (yesPoolWei < 0n || noPoolWei < 0n || stakeWei < 0n) {
    throw new RangeError('Pool sizes and stake must be non-negative bigints');
  }
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > PREDICT_BPS_DENOMINATOR) {
    throw new RangeError(`feeBps must be an integer between 0 and ${PREDICT_BPS_DENOMINATOR}`);
  }

  const yesAfterWei = side === 'yes' ? yesPoolWei + stakeWei : yesPoolWei;
  const noAfterWei = side === 'no' ? noPoolWei + stakeWei : noPoolWei;
  const totalPotAfterWei = yesAfterWei + noAfterWei;

  let yesPctBps = 0;
  let noPctBps = 0;
  if (totalPotAfterWei > 0n) {
    yesPctBps = Number((yesAfterWei * BPS_DENOM_BIG) / totalPotAfterWei);
    noPctBps = PREDICT_BPS_DENOMINATOR - yesPctBps;
  }

  const isSingleSided = yesAfterWei === 0n || noAfterWei === 0n;
  const totalFeeWei = isSingleSided ? 0n : (totalPotAfterWei * BigInt(feeBps)) / BPS_DENOM_BIG;
  const distributablePotWei = totalPotAfterWei - totalFeeWei;

  if (stakeWei === 0n) {
    return {
      totalPotAfterWei,
      distributablePotWei,
      estPayoutWei: 0n,
      estProfitWei: 0n,
      impliedMultiplierBps: 0,
      yesPctBps,
      noPctBps,
    };
  }

  const winningPoolAfterWei = side === 'yes' ? yesAfterWei : noAfterWei;
  const estPayoutWei = isSingleSided
    ? stakeWei
    : (stakeWei * distributablePotWei) / winningPoolAfterWei;
  const estProfitWei = estPayoutWei - stakeWei;

  const rawMultiplierBps = (estPayoutWei * BPS_DENOM_BIG) / stakeWei;
  const impliedMultiplierBps =
    rawMultiplierBps > MAX_SAFE_INT_BIG ? Number.MAX_SAFE_INTEGER : Number(rawMultiplierBps);

  return {
    totalPotAfterWei,
    distributablePotWei,
    estPayoutWei,
    estProfitWei,
    impliedMultiplierBps,
    yesPctBps,
    noPctBps,
  };
}

/** Converts a Uniswap V4 tick offset into its decimal price multiplier (`1.0001 ** tickOffset`). */
export function tickOffsetToMultiplier(tickOffset: number): number {
  if (!Number.isFinite(tickOffset)) {
    throw new RangeError('tickOffset must be a finite number');
  }
  return Math.pow(1.0001, tickOffset);
}
