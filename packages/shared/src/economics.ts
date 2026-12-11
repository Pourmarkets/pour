import { type Address, getAddress, zeroAddress } from 'viem';

export const BPS_DENOMINATOR = 10_000n;

export const PROTOCOL_FEE_BPS = 40n;
export const REFERRAL_BPS = 10n;
export const ARENA_BPS = 6n;
export const POUR_BUYBACK_BPS = 14n;
export const TREASURY_BPS = 10n;

export const POUR_SPLIT_BURN_BPS = 5_000n;
export const POUR_SPLIT_DIVIDEND_BPS = 2_000n;
export const POUR_SPLIT_MARKETING_BPS = 1_500n;
export const POUR_SPLIT_TREASURY_BPS = 1_500n;

export const SNIPER_START_FEE_BPS = 9_900n;
export const SNIPER_DECAY_DURATION = 900n;
export const CTO_BOOST_DURATION = 86_400n;

export const EPOCH_DURATION = 86_400n;
export const CHALLENGE_WINDOW = 900n;
export const MIN_BUYER_THRESHOLD = 250_000_000_000_000_000n;
export const MIN_UNIQUE_BUYERS_TOKEN = 15n;
export const MIN_UNIQUE_USERS_REFERRER = 5n;

export const WINNER_POT_BPS = 7_000n;
export const REFERRER_POT_BPS = 3_000n;
export const ANTI_WASH_CAP_BPS = 5_000n;
export const REF_ANTI_WASH_CAP_BPS = 2_000n;

export const ALLOWED_FEE_TIERS = [100n, 200n, 300n, 500n] as const;
export const FIXED_SUPPLY = 1_000_000_000n * 10n ** 18n;
export const MAX_DEV_BUY_TOKENS = 100_000_000n * 10n ** 18n;
export const REFERRER_WEIGHT_BPS = [4_000n, 2_500n, 1_500n, 1_000n, 1_000n] as const;

export interface EffectiveFeeInput {
  readonly baseFeeBps: bigint;
  readonly antiSniperEnabled: boolean;
  readonly isBuyingMeme: boolean;
  readonly launchedAt: bigint;
  readonly timestamp: bigint;
  readonly devBuyBypass?: boolean;
}

export interface FeeSplitsInput {
  readonly totalFee: bigint;
  readonly effectiveFeeBps: bigint;
  readonly baseFeeBps: bigint;
  readonly isNativeHype: boolean;
  readonly hasReferrer: boolean;
}

export interface FeeSplits {
  readonly protocolFee: bigint;
  readonly sniperExcess: bigint;
  readonly creatorFee: bigint;
  readonly treasuryCut: bigint;
  readonly actualRefCut: bigint;
  readonly arenaTotal: bigint;
  readonly pourCut: bigint;
}

export interface PourCreatorSplit {
  readonly burnCut: bigint;
  readonly dividendCut: bigint;
  readonly marketingCut: bigint;
  readonly treasuryCut: bigint;
}

export interface TokenScoreInput {
  readonly epochTokenFees: bigint;
  readonly uniqueBuyers: bigint;
  readonly isCtoDayOne: boolean;
}

export interface ReferrerScoreInput {
  readonly epochRefFees: bigint;
  readonly uniqueUsers: bigint;
}

export interface ArenaReferrerCandidate {
  readonly referrer: Address;
  readonly epochRefFees: bigint;
}

export interface ArenaPayoutInput {
  readonly epochPot: bigint;
  readonly winningTokenFees: bigint | null;
  readonly topReferrers: readonly ArenaReferrerCandidate[];
}

export interface ArenaReferrerAward {
  readonly rank: number;
  readonly referrer: Address;
  readonly slotShare: bigint;
  readonly washCap: bigint;
  readonly award: bigint;
}

export interface ArenaPayoutResult {
  readonly buybackAmount: bigint;
  readonly referrerAwards: readonly ArenaReferrerAward[];
  readonly referrerTotalAwarded: bigint;
  readonly surplusRolledOver: bigint;
}

/** Floor integer square root matching OpenZeppelin `Math.sqrt(uint256)`. */
export function isqrt(value: bigint): bigint {
  if (value < 0n) {
    throw new RangeError('isqrt requires a non-negative bigint');
  }
  if (value <= 1n) {
    return value;
  }

  let x0 = 1n << BigInt((value.toString(2).length + 1) >> 1);
  let x1 = (x0 + value / x0) >> 1n;
  while (x1 < x0) {
    x0 = x1;
    x1 = (x0 + value / x0) >> 1n;
  }
  return x0;
}

/** Matches `LaunchHook._effectiveFeeBps` linear 15-minute anti-sniper decay. */
export function computeEffectiveFeeBps(input: EffectiveFeeInput): bigint {
  const { baseFeeBps, antiSniperEnabled, isBuyingMeme, launchedAt, timestamp, devBuyBypass = false } = input;
  if (baseFeeBps < PROTOCOL_FEE_BPS || baseFeeBps > SNIPER_START_FEE_BPS) {
    throw new RangeError('baseFeeBps out of valid range');
  }
  if (!isBuyingMeme || !antiSniperEnabled || devBuyBypass) {
    return baseFeeBps;
  }

  const decayEnd = launchedAt + SNIPER_DECAY_DURATION;
  if (timestamp >= decayEnd) {
    return baseFeeBps;
  }

  const remaining = timestamp <= launchedAt ? SNIPER_DECAY_DURATION : decayEnd - timestamp;
  const excessBps = ((SNIPER_START_FEE_BPS - baseFeeBps) * remaining) / SNIPER_DECAY_DURATION;
  return baseFeeBps + excessBps;
}

/** Matches `LaunchHook._computeSplits` exact wei conservation across protocol, sniper excess, and creator shares. */
export function computeFeeSplits(input: FeeSplitsInput): FeeSplits {
  const { totalFee, effectiveFeeBps, baseFeeBps, isNativeHype, hasReferrer } = input;
  if (totalFee < 0n) {
    throw new RangeError('totalFee must be non-negative');
  }
  if (baseFeeBps < PROTOCOL_FEE_BPS || effectiveFeeBps < baseFeeBps) {
    throw new RangeError('invalid fee tier relationship');
  }

  const baseFee = effectiveFeeBps > baseFeeBps ? (totalFee * baseFeeBps) / effectiveFeeBps : totalFee;
  const sniperExcess = totalFee - baseFee;
  const protocolFee = (baseFee * PROTOCOL_FEE_BPS) / baseFeeBps;
  const creatorFee = baseFee - protocolFee;

  const treasuryCut = (protocolFee * TREASURY_BPS) / PROTOCOL_FEE_BPS;
  const refShare = (protocolFee * REFERRAL_BPS) / PROTOCOL_FEE_BPS;
  const arenaShare = (protocolFee * ARENA_BPS) / PROTOCOL_FEE_BPS;
  let pourCut = protocolFee - treasuryCut - refShare - arenaShare;

  let actualRefCut = 0n;
  let arenaTotal = 0n;

  if (hasReferrer) {
    actualRefCut = refShare;
  } else if (isNativeHype) {
    const unrefArena = refShare / 2n;
    arenaTotal += unrefArena;
    pourCut += refShare - unrefArena;
  } else {
    pourCut += refShare;
  }

  if (isNativeHype) {
    arenaTotal += arenaShare;
  } else {
    pourCut += arenaShare;
  }

  if (sniperExcess > 0n) {
    if (isNativeHype) {
      const sniperArena = sniperExcess / 2n;
      arenaTotal += sniperArena;
      pourCut += sniperExcess - sniperArena;
    } else {
      pourCut += sniperExcess;
    }
  }

  return {
    protocolFee,
    sniperExcess,
    creatorFee,
    treasuryCut,
    actualRefCut,
    arenaTotal,
    pourCut,
  };
}

/** Matches `LaunchHook._routeCreatorFee` (`VaultMode.POUR_SPLIT`) 50/20/15/15 split with rounding dust to `burnCut`. */
export function computePourCreatorSplit(creatorFee: bigint): PourCreatorSplit {
  if (creatorFee < 0n) {
    throw new RangeError('creatorFee must be non-negative');
  }

  const dividendCut = (creatorFee * POUR_SPLIT_DIVIDEND_BPS) / BPS_DENOMINATOR;
  const marketingCut = (creatorFee * POUR_SPLIT_MARKETING_BPS) / BPS_DENOMINATOR;
  const treasuryCut = (creatorFee * POUR_SPLIT_TREASURY_BPS) / BPS_DENOMINATOR;
  const burnCut = creatorFee - dividendCut - marketingCut - treasuryCut;

  return {
    burnCut,
    dividendCut,
    marketingCut,
    treasuryCut,
  };
}

/** Matches `DailyArena.tokenScore` including the 15-buyer minimum and 1.2x day-one CTO ranking boost. */
export function computeTokenScore(input: TokenScoreInput): bigint {
  const { epochTokenFees, uniqueBuyers, isCtoDayOne } = input;
  if (epochTokenFees < 0n || uniqueBuyers < 0n) {
    throw new RangeError('token score inputs must be non-negative');
  }
  if (uniqueBuyers < MIN_UNIQUE_BUYERS_TOKEN) {
    return 0n;
  }

  const base = epochTokenFees * isqrt(uniqueBuyers);
  return isCtoDayOne ? (base * 12n) / 10n : base;
}

/** Matches `DailyArena.referrerScore` with the 5-user minimum threshold. */
export function computeReferrerScore(input: ReferrerScoreInput): bigint {
  const { epochRefFees, uniqueUsers } = input;
  if (epochRefFees < 0n || uniqueUsers < 0n) {
    throw new RangeError('referrer score inputs must be non-negative');
  }
  if (uniqueUsers < MIN_UNIQUE_USERS_REFERRER) {
    return 0n;
  }

  return epochRefFees * isqrt(uniqueUsers);
}

/** Matches `DailyArena.finalizeEpoch` payouts, 50%/20% anti-wash caps, and rollover surplus. */
export function computeArenaPayouts(input: ArenaPayoutInput): ArenaPayoutResult {
  const { epochPot, winningTokenFees, topReferrers } = input;
  if (epochPot < 0n || (winningTokenFees !== null && winningTokenFees < 0n)) {
    throw new RangeError('arena payout amounts must be non-negative');
  }

  let buybackAmount = 0n;
  if (winningTokenFees !== null && winningTokenFees > 0n && epochPot > 0n) {
    const maxBuyback = (epochPot * WINNER_POT_BPS) / BPS_DENOMINATOR;
    const washCap = (winningTokenFees * ANTI_WASH_CAP_BPS) / BPS_DENOMINATOR;
    buybackAmount = maxBuyback < washCap ? maxBuyback : washCap;
  }

  const referrerAwards: ArenaReferrerAward[] = [];
  let referrerTotalAwarded = 0n;

  if (epochPot > 0n) {
    const refPool = (epochPot * REFERRER_POT_BPS) / BPS_DENOMINATOR;
    const slotCount = Math.min(topReferrers.length, REFERRER_WEIGHT_BPS.length);

    for (let rank = 0; rank < slotCount; rank += 1) {
      const candidate = topReferrers[rank];
      const weight = REFERRER_WEIGHT_BPS[rank];
      if (!candidate || weight === undefined) {
        continue;
      }
      if (getAddress(candidate.referrer) === zeroAddress) {
        break;
      }
      if (candidate.epochRefFees < 0n) {
        throw new RangeError('referrer fees must be non-negative');
      }

      const slotShare = (refPool * weight) / BPS_DENOMINATOR;
      const washCap = (candidate.epochRefFees * REF_ANTI_WASH_CAP_BPS) / BPS_DENOMINATOR;
      const award = slotShare < washCap ? slotShare : washCap;

      referrerAwards.push({
        rank,
        referrer: candidate.referrer,
        slotShare,
        washCap,
        award,
      });
      referrerTotalAwarded += award;
    }
  }

  const surplusRolledOver = epochPot - buybackAmount - referrerTotalAwarded;

  return {
    buybackAmount,
    referrerAwards,
    referrerTotalAwarded,
    surplusRolledOver,
  };
}
