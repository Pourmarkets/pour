import { describe, expect, it } from 'vitest';
import {
  ANTI_WASH_CAP_BPS,
  ARENA_BPS,
  BPS_DENOMINATOR,
  MIN_BUYER_THRESHOLD,
  MIN_UNIQUE_BUYERS_TOKEN,
  MIN_UNIQUE_USERS_REFERRER,
  PROTOCOL_FEE_BPS,
  POUR_BUYBACK_BPS,
  POUR_SPLIT_BURN_BPS,
  POUR_SPLIT_DIVIDEND_BPS,
  POUR_SPLIT_MARKETING_BPS,
  POUR_SPLIT_TREASURY_BPS,
  REFERRAL_BPS,
  REF_ANTI_WASH_CAP_BPS,
  SNIPER_DECAY_DURATION,
  SNIPER_START_FEE_BPS,
  TREASURY_BPS,
  computeArenaPayouts,
  computeEffectiveFeeBps,
  computeFeeSplits,
  computePourCreatorSplit,
  computeReferrerScore,
  computeTokenScore,
  isqrt,
} from '../economics.js';

describe('POUR protocol economics & DailyArena math', () => {
  it('verifies exact protocol fee sub-splits and -EV dual-dipping bound (95% < 100%)', () => {
    expect(PROTOCOL_FEE_BPS).toBe(40n);
    expect(REFERRAL_BPS + ARENA_BPS + POUR_BUYBACK_BPS + TREASURY_BPS).toBe(PROTOCOL_FEE_BPS);
    expect(SNIPER_START_FEE_BPS).toBe(9_900n);
    expect(SNIPER_DECAY_DURATION).toBe(900n);
    expect(MIN_BUYER_THRESHOLD).toBe(250_000_000_000_000_000n);
    expect(MIN_UNIQUE_BUYERS_TOKEN).toBe(15n);
    expect(MIN_UNIQUE_USERS_REFERRER).toBe(5n);

    // 25% instant referral + 50% winning token wash cap + 20% referrer wash cap = 95% < 100%
    const instantRefShareBps = (REFERRAL_BPS * BPS_DENOMINATOR) / PROTOCOL_FEE_BPS;
    expect(instantRefShareBps).toBe(2_500n);
    expect(ANTI_WASH_CAP_BPS).toBe(5_000n);
    expect(REF_ANTI_WASH_CAP_BPS).toBe(2_000n);
    expect(instantRefShareBps + ANTI_WASH_CAP_BPS + REF_ANTI_WASH_CAP_BPS).toBe(9_500n);
    expect(instantRefShareBps + ANTI_WASH_CAP_BPS + REF_ANTI_WASH_CAP_BPS).toBeLessThan(BPS_DENOMINATOR);
  });

  it('computes floor integer square root matching OpenZeppelin Math.sqrt', () => {
    expect(isqrt(0n)).toBe(0n);
    expect(isqrt(1n)).toBe(1n);
    expect(isqrt(2n)).toBe(1n);
    expect(isqrt(3n)).toBe(1n);
    expect(isqrt(4n)).toBe(2n);
    expect(isqrt(14n)).toBe(3n);
    expect(isqrt(15n)).toBe(3n);
    expect(isqrt(16n)).toBe(4n);
    expect(isqrt(99n)).toBe(9n);
    expect(isqrt(100n)).toBe(10n);

    const largeRoot = (1n << 127n) - 1n;
    expect(isqrt(largeRoot * largeRoot)).toBe(largeRoot);
    expect(isqrt(largeRoot * largeRoot + 2n * largeRoot)).toBe(largeRoot);
    expect(isqrt((largeRoot + 1n) * (largeRoot + 1n) - 1n)).toBe(largeRoot);

    expect(() => isqrt(-1n)).toThrow(RangeError);
  });

  it('computes exact sniper fee decay at t=0, t=450, t=900, sells, and devBuyBypass', () => {
    const launchedAt = 1_700_000_000n;
    const baseFeeBps = 200n;

    expect(
      computeEffectiveFeeBps({
        baseFeeBps,
        antiSniperEnabled: true,
        isBuyingMeme: true,
        launchedAt,
        timestamp: launchedAt,
      }),
    ).toBe(9_900n);

    expect(
      computeEffectiveFeeBps({
        baseFeeBps,
        antiSniperEnabled: true,
        isBuyingMeme: true,
        launchedAt,
        timestamp: launchedAt + 450n,
      }),
    ).toBe(5_050n);

    expect(
      computeEffectiveFeeBps({
        baseFeeBps,
        antiSniperEnabled: true,
        isBuyingMeme: true,
        launchedAt,
        timestamp: launchedAt + 900n,
      }),
    ).toBe(200n);

    expect(
      computeEffectiveFeeBps({
        baseFeeBps,
        antiSniperEnabled: true,
        isBuyingMeme: false,
        launchedAt,
        timestamp: launchedAt,
      }),
    ).toBe(200n);

    expect(
      computeEffectiveFeeBps({
        baseFeeBps,
        antiSniperEnabled: true,
        isBuyingMeme: true,
        launchedAt,
        timestamp: launchedAt,
        devBuyBypass: true,
      }),
    ).toBe(200n);
  });

  it('conserves every single wei across fee splits with/without referrer, HYPE vs ERC20, and sniper excess', () => {
    const cases = [
      { totalFee: 20_000_000_000_000_000n, effectiveFeeBps: 200n, baseFeeBps: 200n, isNativeHype: true, hasReferrer: true },
      { totalFee: 20_000_000_000_000_000n, effectiveFeeBps: 200n, baseFeeBps: 200n, isNativeHype: true, hasReferrer: false },
      { totalFee: 20_000_000_000_000_000n, effectiveFeeBps: 200n, baseFeeBps: 200n, isNativeHype: false, hasReferrer: false },
      { totalFee: 1_000_000_000_000_000_003n, effectiveFeeBps: 5_050n, baseFeeBps: 200n, isNativeHype: true, hasReferrer: true },
      { totalFee: 999_999_999_999_999_999n, effectiveFeeBps: 9_900n, baseFeeBps: 100n, isNativeHype: false, hasReferrer: false },
      { totalFee: 777n, effectiveFeeBps: 300n, baseFeeBps: 300n, isNativeHype: true, hasReferrer: false },
      { totalFee: 100_000n, effectiveFeeBps: 40n, baseFeeBps: 40n, isNativeHype: true, hasReferrer: true },
    ];

    for (const c of cases) {
      const split = computeFeeSplits(c);
      const sum =
        split.treasuryCut +
        split.actualRefCut +
        split.arenaTotal +
        split.pourCut +
        split.creatorFee;
      expect(sum).toBe(c.totalFee);
      expect(split.protocolFee + split.creatorFee + split.sniperExcess).toBe(c.totalFee);

      if (!c.hasReferrer) {
        expect(split.actualRefCut).toBe(0n);
      }
      // Both HYPE and non-HYPE pairs route the Arena share (6 bps + unreferred 5 bps) to arenaTotal,
      // while sniperExcess routes 50/50 on HYPE and 100% to $POUR burn on non-HYPE pairs.
      expect(split.arenaTotal).toBeGreaterThan(0n);
    }

    // Exact 2% non-HYPE swap (e.g. KNTQ/USDC) without referrer: 6 + 5 bps Arena, 14 + 5 bps burn, 100% sniper excess -> burn
    const nonHypeWithSniper = computeFeeSplits({
      totalFee: 990_000_000_000_000_000n,
      effectiveFeeBps: 9_900n,
      baseFeeBps: 100n,
      isNativeHype: false,
      hasReferrer: false,
    });
    expect(nonHypeWithSniper.sniperExcess).toBe(980_000_000_000_000_000n);
    expect(nonHypeWithSniper.arenaTotal).toBe(1_100_000_000_000_000n); // 6 + 5 bps only (0% sniper excess)
    expect(nonHypeWithSniper.pourCut).toBe(981_900_000_000_000_000n); // 14 + 5 bps + 100% sniper excess

    // Exact 2% HYPE swap (1 HYPE gross -> 0.02 HYPE total fee) with referrer
    const exactWithRef = computeFeeSplits({
      totalFee: 20_000_000_000_000_000n,
      effectiveFeeBps: 200n,
      baseFeeBps: 200n,
      isNativeHype: true,
      hasReferrer: true,
    });
    expect(exactWithRef.protocolFee).toBe(4_000_000_000_000_000n); // 40 bps
    expect(exactWithRef.creatorFee).toBe(16_000_000_000_000_000n); // 160 bps
    expect(exactWithRef.actualRefCut).toBe(1_000_000_000_000_000n); // 10 bps
    expect(exactWithRef.arenaTotal).toBe(600_000_000_000_000n); // 6 bps
    expect(exactWithRef.pourCut).toBe(1_400_000_000_000_000n); // 14 bps
    expect(exactWithRef.treasuryCut).toBe(1_000_000_000_000_000n); // 10 bps
    expect(exactWithRef.sniperExcess).toBe(0n);

    // Unreferred native HYPE splits the 10 bps referral share 50/50 between arena & pour
    const exactNoRef = computeFeeSplits({
      totalFee: 20_000_000_000_000_000n,
      effectiveFeeBps: 200n,
      baseFeeBps: 200n,
      isNativeHype: true,
      hasReferrer: false,
    });
    expect(exactNoRef.actualRefCut).toBe(0n);
    expect(exactNoRef.arenaTotal).toBe(1_100_000_000_000_000n); // 6 + 5 bps
    expect(exactNoRef.pourCut).toBe(1_900_000_000_000_000n); // 14 + 5 bps
  });

  it('computes DailyArena token & referrer scores with strict minimum buyer gates and 1.2x CTO boost', () => {
    expect(
      computeTokenScore({
        epochTokenFees: 10n * 10n ** 18n,
        uniqueBuyers: 14n,
        isCtoDayOne: true,
      }),
    ).toBe(0n);

    const organicScore = computeTokenScore({
      epochTokenFees: 10n * 10n ** 18n,
      uniqueBuyers: 16n, // isqrt(16) = 4
      isCtoDayOne: false,
    });
    expect(organicScore).toBe(40n * 10n ** 18n);

    const ctoScore = computeTokenScore({
      epochTokenFees: 10n * 10n ** 18n,
      uniqueBuyers: 16n,
      isCtoDayOne: true,
    });
    expect(ctoScore).toBe(48n * 10n ** 18n); // exact 1.2x ranking boost

    expect(
      computeReferrerScore({
        epochRefFees: 5n * 10n ** 18n,
        uniqueUsers: 4n,
      }),
    ).toBe(0n);

    expect(
      computeReferrerScore({
        epochRefFees: 5n * 10n ** 18n,
        uniqueUsers: 9n, // isqrt(9) = 3
      }),
    ).toBe(15n * 10n ** 18n);
  });

  it('enforces 50% token and 20% referrer wash-trade caps in computeArenaPayouts and rolls over surplus', () => {
    const pot = 100n * 10n ** 18n;
    const refAddrs = [
      '0x0000000000000000000000000000000000000001',
      '0x0000000000000000000000000000000000000002',
      '0x0000000000000000000000000000000000000003',
    ] as const;

    // Pot = 100 HYPE => maxBuyback = 70 HYPE, refPool = 30 HYPE
    // Winning token generated only 40 HYPE fees => capped at 50% * 40 = 20 HYPE (not 70, even if CTO!)
    // Referrer #0 (40% of 30 = 12 HYPE) generated only 25 HYPE ref fees => capped at 20% * 25 = 5 HYPE
    // Referrer #1 (25% of 30 = 7.5 HYPE) generated 100 HYPE ref fees => receives full 7.5 HYPE
    // Referrer #2 (15% of 30 = 4.5 HYPE) generated 10 HYPE ref fees => capped at 20% * 10 = 2 HYPE
    const result = computeArenaPayouts({
      epochPot: pot,
      winningTokenFees: 40n * 10n ** 18n,
      topReferrers: [
        { referrer: refAddrs[0], epochRefFees: 25n * 10n ** 18n },
        { referrer: refAddrs[1], epochRefFees: 100n * 10n ** 18n },
        { referrer: refAddrs[2], epochRefFees: 10n * 10n ** 18n },
      ],
    });

    expect(result.buybackAmount).toBe(20n * 10n ** 18n);
    expect(result.referrerAwards.map((r) => r.award)).toEqual([
      5n * 10n ** 18n,
      7_500_000_000_000_000_000n,
      2n * 10n ** 18n,
    ]);
    expect(result.referrerTotalAwarded).toBe(14_500_000_000_000_000_000n);
    expect(result.surplusRolledOver).toBe(pot - 20n * 10n ** 18n - 14_500_000_000_000_000_000n);
    expect(result.buybackAmount + result.referrerTotalAwarded + result.surplusRolledOver).toBe(pot);

    // Full 5-slot referrer pool distribution when fees exceed wash caps (40/25/15/10/10 of 30% = 30 HYPE)
    const fiveSlot = computeArenaPayouts({
      epochPot: pot,
      winningTokenFees: 200n * 10n ** 18n, // cap 100 HYPE > 70 HYPE maxBuyback
      topReferrers: [
        { referrer: refAddrs[0], epochRefFees: 200n * 10n ** 18n },
        { referrer: refAddrs[1], epochRefFees: 200n * 10n ** 18n },
        { referrer: refAddrs[2], epochRefFees: 200n * 10n ** 18n },
        { referrer: '0x0000000000000000000000000000000000000004', epochRefFees: 200n * 10n ** 18n },
        { referrer: '0x0000000000000000000000000000000000000005', epochRefFees: 200n * 10n ** 18n },
      ],
    });
    expect(fiveSlot.buybackAmount).toBe(70n * 10n ** 18n);
    expect(fiveSlot.referrerTotalAwarded).toBe(30n * 10n ** 18n);
    expect(fiveSlot.surplusRolledOver).toBe(0n);

    // Null winning token rolls entire unspent 70% pot forward
    const noWinner = computeArenaPayouts({
      epochPot: pot,
      winningTokenFees: null,
      topReferrers: [],
    });
    expect(noWinner.buybackAmount).toBe(0n);
    expect(noWinner.referrerTotalAwarded).toBe(0n);
    expect(noWinner.surplusRolledOver).toBe(pot);

    // Zero-address referrer sentinel stops leaderboard traversal matching DailyArena.sol
    const withZeroRef = computeArenaPayouts({
      epochPot: pot,
      winningTokenFees: 0n,
      topReferrers: [
        { referrer: refAddrs[0], epochRefFees: 200n * 10n ** 18n },
        { referrer: '0x0000000000000000000000000000000000000000', epochRefFees: 200n * 10n ** 18n },
        { referrer: refAddrs[1], epochRefFees: 200n * 10n ** 18n },
      ],
    });
    expect(withZeroRef.referrerAwards).toHaveLength(1);
    expect(withZeroRef.referrerAwards[0]?.referrer).toBe(refAddrs[0]);
    expect(withZeroRef.referrerTotalAwarded).toBe(12n * 10n ** 18n);
  });

  it('rejects baseFeeBps above SNIPER_START_FEE_BPS to prevent negative decay deltas', () => {
    expect(() =>
      computeEffectiveFeeBps({
        baseFeeBps: SNIPER_START_FEE_BPS + 1n,
        antiSniperEnabled: true,
        isBuyingMeme: true,
        launchedAt: 1_700_000_000n,
        timestamp: 1_700_000_100n,
      }),
    ).toThrow(RangeError);
  });

  it('computes VaultMode.POUR_SPLIT 50/20/15/15 creator split with exact wei conservation and rounding dust to burnCut', () => {
    expect(POUR_SPLIT_BURN_BPS).toBe(5_000n);
    expect(POUR_SPLIT_DIVIDEND_BPS).toBe(2_000n);
    expect(POUR_SPLIT_MARKETING_BPS).toBe(1_500n);
    expect(POUR_SPLIT_TREASURY_BPS).toBe(1_500n);
    expect(
      POUR_SPLIT_BURN_BPS + POUR_SPLIT_DIVIDEND_BPS + POUR_SPLIT_MARKETING_BPS + POUR_SPLIT_TREASURY_BPS,
    ).toBe(BPS_DENOMINATOR);

    // Clean divisible creator fee (0.16 HYPE from a 10 HYPE swap at 200 bps)
    const exact = computePourCreatorSplit(160_000_000_000_000_000n);
    expect(exact).toEqual({
      burnCut: 80_000_000_000_000_000n,
      dividendCut: 32_000_000_000_000_000n,
      marketingCut: 24_000_000_000_000_000n,
      treasuryCut: 24_000_000_000_000_000n,
    });

    // Odd-wei creator fee (16_003 wei): floor(50%) = 8_001, +2 wei rounding remainder goes to burnCut
    const odd = computePourCreatorSplit(16_003n);
    expect(odd).toEqual({
      burnCut: 8_003n,
      dividendCut: 3_200n,
      marketingCut: 2_400n,
      treasuryCut: 2_400n,
    });
    expect(odd.burnCut + odd.dividendCut + odd.marketingCut + odd.treasuryCut).toBe(16_003n);

    // Wei conservation across boundary and arbitrary odd values
    const samples = [0n, 1n, 3n, 7n, 9_999n, 10_001n, 16_001n, 999_999_999_999_999_999n];
    for (const amount of samples) {
      const s = computePourCreatorSplit(amount);
      expect(s.burnCut + s.dividendCut + s.marketingCut + s.treasuryCut).toBe(amount);
      expect(s.burnCut).toBeGreaterThanOrEqual((amount * POUR_SPLIT_BURN_BPS) / BPS_DENOMINATOR);
    }

    expect(() => computePourCreatorSplit(-1n)).toThrow(RangeError);
  });
});
