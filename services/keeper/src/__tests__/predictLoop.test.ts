import {
  POUR_PREDICT_ABI,
  PREDICT_END_GRACE_SEC,
  PREDICT_MARKET_KIND,
  PREDICT_MIN_CHECKPOINT_GAP_SEC,
  PREDICT_OUTCOME,
  PREDICT_START_GRACE_SEC,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  type PublicClient,
  encodeErrorResult,
  getAddress,
  parseEther,
  zeroAddress,
  zeroHash,
} from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { LowGasAlerter } from '../alerts.js';
import { loadKeeperConfig } from '../config.js';
import {
  PostgresKeeperTargetsProvider,
  createViemKeeperGateway,
  createZeroQuoteProvider,
  decodeV4Slot0Tick,
} from '../gateway.js';
import {
  type PredictLoopGateway,
  type PredictMarketOnChainState,
  runPredictLoop,
} from '../predictLoop.js';
import { KeeperRunner } from '../runner.js';

const PREDICT_ADDR = getAddress('0x9999000000000000000000000000000000000001');
const POUR_TOKEN = getAddress('0x888800000000000000000000000000000000901d');
const TOKEN_A = getAddress('0x111100000000000000000000000000000000901d');
const TOKEN_B = getAddress('0x222200000000000000000000000000000000901d');
const TOKEN_C = getAddress('0x333300000000000000000000000000000000901d');
const PARTNER = getAddress('0x4444000000000000000000000000000000000001');
const POOL_A = `0x${'aa'.repeat(32)}` as Hex;
const POOL_B = `0x${'bb'.repeat(32)}` as Hex;

function txHash(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}`;
}

function makeMarket(
  overrides: Partial<PredictMarketOnChainState> = {},
): PredictMarketOnChainState {
  return {
    marketId: 1n,
    kind: PREDICT_MARKET_KIND.MILESTONE,
    outcome: PREDICT_OUTCOME.UNRESOLVED,
    isToken0A: true,
    isToken0B: false,
    milestoneHit: false,
    startLocked: false,
    endLocked: false,
    hitCount: 0,
    startSampleCount: 0,
    endSampleCount: 0,
    feeBps: 300,
    createdAt: 1_700_000_000,
    betCloseAt: 1_700_001_200,
    resolveAt: 1_700_004_800,
    lastHitAt: 0,
    lastStartSampleAt: 0,
    lastEndSampleAt: 0,
    targetTick: 10_000,
    startTickA: 3_069,
    startTickB: 0,
    endTickA: 0,
    endTickB: 0,
    tokenA: TOKEN_A,
    tokenB: zeroAddress,
    partnerRecipient: PARTNER,
    poolIdA: POOL_A,
    poolIdB: zeroHash,
    maxTotalPotKntq: parseEther('1000'),
    yesPool: parseEther('100'),
    noPool: parseEther('100'),
    distributablePot: 0n,
    ...overrides,
  };
}

function makeGateway(overrides: Partial<PredictLoopGateway> = {}): PredictLoopGateway {
  return {
    getMarket: vi.fn((id: bigint) => Promise.resolve(makeMarket({ marketId: id }))),
    getPoolTick: vi.fn(() => Promise.resolve(10_500)),
    isCreationPaused: vi.fn(() => Promise.resolve(false)),
    getActiveMilestoneMarket: vi.fn(() => Promise.resolve(0n)),
    getActiveDeathmatches: vi.fn(() => Promise.resolve(0n)),
    sendCheckpoint: vi.fn((id: bigint) => Promise.resolve(txHash(Number(id) + 100))),
    sendChallengeCheckpoint: vi.fn((id: bigint) => Promise.resolve(txHash(Number(id) + 200))),
    sendCheckpointStart: vi.fn((id: bigint) => Promise.resolve(txHash(Number(id) + 300))),
    sendCheckpointEnd: vi.fn((id: bigint) => Promise.resolve(txHash(Number(id) + 400))),
    sendResolve: vi.fn((id: bigint) => Promise.resolve(txHash(Number(id) + 500))),
    sendCreateMilestoneMarket: vi.fn(() => Promise.resolve(txHash(601))),
    sendCreateDeathmatchMarket: vi.fn(() => Promise.resolve(txHash(701))),
    ...overrides,
  };
}

describe('runPredictLoop', () => {
  it('returns disabled with zero RPC calls when pourPredict is null or zeroAddress', async () => {
    const gateway = makeGateway();

    const resNull = await runPredictLoop({
      pourPredict: null,
      gateway,
      activeMarketIds: [1n, 2n],
      candidateTokens: [TOKEN_A, TOKEN_B],
      autoCreateEnabled: true,
      dryRun: false,
      now: () => 1_700_002_000,
    });

    expect(resNull).toEqual({ status: 'disabled', actions: [] });

    const resZero = await runPredictLoop({
      pourPredict: zeroAddress,
      gateway,
      activeMarketIds: [1n],
      candidateTokens: [TOKEN_A],
      autoCreateEnabled: true,
      dryRun: false,
      now: () => 1_700_002_000,
    });

    expect(resZero).toEqual({ status: 'disabled', actions: [] });
    expect(gateway.getMarket).not.toHaveBeenCalled();
    expect(gateway.getPoolTick).not.toHaveBeenCalled();
    expect(gateway.isCreationPaused).not.toHaveBeenCalled();
    expect(gateway.getActiveMilestoneMarket).not.toHaveBeenCalled();
    expect(gateway.getActiveDeathmatches).not.toHaveBeenCalled();
  });

  describe('Milestone markets', () => {
    it('skips before betCloseAt without reading pool tick or sending transactions', async () => {
      const market = makeMarket({
        marketId: 1n,
        betCloseAt: 1_700_001_200,
        resolveAt: 1_700_004_800,
      });
      const gateway = makeGateway({
        getMarket: vi.fn(() => Promise.resolve(market)),
      });

      const res = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway,
        activeMarketIds: [1n],
        dryRun: false,
        now: () => 1_700_001_199,
      });

      expect(res.status).toBe('ok');
      expect(res.actions).toHaveLength(1);
      expect(res.actions[0]).toMatchObject({
        marketId: 1n,
        action: 'skipped_betting_open',
      });
      expect(gateway.getPoolTick).not.toHaveBeenCalled();
      expect(gateway.sendCheckpoint).not.toHaveBeenCalled();
      expect(gateway.sendResolve).not.toHaveBeenCalled();
    });

    it('calls checkpoint on target hit for both isToken0A=true and isToken0A=false', async () => {
      const marketToken0 = makeMarket({
        marketId: 10n,
        isToken0A: true,
        targetTick: 5_000,
        poolIdA: POOL_A,
      });
      const marketToken1 = makeMarket({
        marketId: 11n,
        isToken0A: false,
        targetTick: -5_000,
        poolIdA: POOL_B,
      });
      const gateway = makeGateway({
        getMarket: vi.fn((id: bigint) =>
          Promise.resolve(id === 10n ? marketToken0 : marketToken1),
        ),
        getPoolTick: vi.fn((poolId: Hex) =>
          // Exact boundary hits: 5_000 >= 5_000 (token0) and -5_000 <= -5_000 (token1)
          Promise.resolve(poolId === POOL_A ? 5_000 : -5_000),
        ),
      });

      const res = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway,
        activeMarketIds: [10n, 11n],
        dryRun: false,
        now: () => 1_700_002_000,
      });

      expect(gateway.sendCheckpoint).toHaveBeenCalledTimes(2);
      expect(gateway.sendCheckpoint).toHaveBeenNthCalledWith(1, 10n);
      expect(gateway.sendCheckpoint).toHaveBeenNthCalledWith(2, 11n);
      expect(res.actions.map((a) => `${a.marketId}:${a.action}`)).toEqual([
        '10:checkpointed',
        '11:checkpointed',
      ]);
    });

    it('calls challengeCheckpoint on sub-target dip when hitCount is 1 (both isToken0A=true and false)', async () => {
      const marketToken0 = makeMarket({
        marketId: 20n,
        isToken0A: true,
        targetTick: 5_000,
        hitCount: 1,
        lastHitAt: 1_700_001_990, // even within 60s gap, challenge has no cooldown
        poolIdA: POOL_A,
      });
      const marketToken1 = makeMarket({
        marketId: 21n,
        isToken0A: false,
        targetTick: -5_000,
        hitCount: 1,
        lastHitAt: 1_700_001_990,
        poolIdA: POOL_B,
      });
      const gateway = makeGateway({
        getMarket: vi.fn((id: bigint) =>
          Promise.resolve(id === 20n ? marketToken0 : marketToken1),
        ),
        getPoolTick: vi.fn((poolId: Hex) =>
          // Below target for token0 (4_999 < 5_000) and above target for token1 (-4_999 > -5_000)
          Promise.resolve(poolId === POOL_A ? 4_999 : -4_999),
        ),
      });

      const res = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway,
        activeMarketIds: [20n, 21n],
        dryRun: false,
        now: () => 1_700_002_000,
      });

      expect(gateway.sendChallengeCheckpoint).toHaveBeenCalledTimes(2);
      expect(gateway.sendChallengeCheckpoint).toHaveBeenNthCalledWith(1, 20n);
      expect(gateway.sendChallengeCheckpoint).toHaveBeenNthCalledWith(2, 21n);
      expect(res.actions.map((a) => `${a.marketId}:${a.action}`)).toEqual([
        '20:challenged',
        '21:challenged',
      ]);
    });

    it('skips checkpoint within 60s gap and resumes at exact 60s boundary', async () => {
      const market = makeMarket({
        marketId: 30n,
        isToken0A: true,
        targetTick: 5_000,
        hitCount: 1,
        lastHitAt: 1_700_002_000,
      });
      const gateway = makeGateway({
        getMarket: vi.fn(() => Promise.resolve(market)),
        getPoolTick: vi.fn(() => Promise.resolve(5_500)),
      });

      const tooSoon = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway,
        activeMarketIds: [30n],
        dryRun: false,
        now: () => 1_700_002_000 + PREDICT_MIN_CHECKPOINT_GAP_SEC - 1,
      });

      expect(tooSoon.actions[0]?.action).toBe('skipped_cooldown');
      expect(gateway.sendCheckpoint).not.toHaveBeenCalled();

      const ready = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway,
        activeMarketIds: [30n],
        dryRun: false,
        now: () => 1_700_002_000 + PREDICT_MIN_CHECKPOINT_GAP_SEC,
      });

      expect(ready.actions[0]?.action).toBe('checkpointed');
      expect(gateway.sendCheckpoint).toHaveBeenCalledWith(30n);
    });

    it('calls resolve when milestoneHit is true OR when now >= resolveAt', async () => {
      const hitMarket = makeMarket({
        marketId: 40n,
        milestoneHit: true,
        hitCount: 3,
        resolveAt: 1_700_004_800,
      });
      const expiredMarket = makeMarket({
        marketId: 41n,
        milestoneHit: false,
        hitCount: 0,
        resolveAt: 1_700_002_000,
      });
      const gateway = makeGateway({
        getMarket: vi.fn((id: bigint) =>
          Promise.resolve(id === 40n ? hitMarket : expiredMarket),
        ),
      });

      const res = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway,
        activeMarketIds: [40n, 41n],
        dryRun: false,
        now: () => 1_700_002_000,
      });

      expect(gateway.getPoolTick).not.toHaveBeenCalled();
      expect(gateway.sendResolve).toHaveBeenCalledTimes(2);
      expect(gateway.sendResolve).toHaveBeenNthCalledWith(1, 40n);
      expect(gateway.sendResolve).toHaveBeenNthCalledWith(2, 41n);
      expect(res.actions.map((a) => `${a.marketId}:${a.action}`)).toEqual([
        '40:resolved',
        '41:resolved',
      ]);
    });
  });

  describe('Deathmatch markets', () => {
    const baseDeathmatch = (
      overrides: Partial<PredictMarketOnChainState> = {},
    ): PredictMarketOnChainState =>
      makeMarket({
        marketId: 100n,
        kind: PREDICT_MARKET_KIND.DEATHMATCH,
        tokenA: TOKEN_A,
        tokenB: TOKEN_B,
        poolIdA: POOL_A,
        poolIdB: POOL_B,
        betCloseAt: 1_700_001_000,
        resolveAt: 1_700_004_600,
        yesPool: parseEther('50'),
        noPool: parseEther('50'),
        ...overrides,
      });

    it('progresses through checkpointStart -> active race skip -> checkpointEnd -> resolve', async () => {
      // 1. Start sampling (sample 0)
      const gw1 = makeGateway({
        getMarket: vi.fn(() =>
          Promise.resolve(baseDeathmatch({ startLocked: false, startSampleCount: 0 })),
        ),
      });
      const r1 = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway: gw1,
        activeMarketIds: [100n],
        dryRun: false,
        now: () => 1_700_001_000,
      });
      expect(r1.actions[0]?.action).toBe('checkpointed_start');
      expect(gw1.sendCheckpointStart).toHaveBeenCalledWith(100n);

      // 1b. Start sampling cooldown skip
      const gw1b = makeGateway({
        getMarket: vi.fn(() =>
          Promise.resolve(
            baseDeathmatch({
              startLocked: false,
              startSampleCount: 1,
              lastStartSampleAt: 1_700_001_000,
            }),
          ),
        ),
      });
      const r1b = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway: gw1b,
        activeMarketIds: [100n],
        dryRun: false,
        now: () => 1_700_001_059,
      });
      expect(r1b.actions[0]?.action).toBe('skipped_cooldown');
      expect(gw1b.sendCheckpointStart).not.toHaveBeenCalled();

      // 2. Race in progress (startLocked, before resolveAt)
      const gw2 = makeGateway({
        getMarket: vi.fn(() =>
          Promise.resolve(baseDeathmatch({ startLocked: true, endLocked: false })),
        ),
      });
      const r2 = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway: gw2,
        activeMarketIds: [100n],
        dryRun: false,
        now: () => 1_700_002_000,
      });
      expect(r2.actions[0]?.action).toBe('skipped_race_in_progress');
      expect(gw2.sendCheckpointEnd).not.toHaveBeenCalled();
      expect(gw2.sendResolve).not.toHaveBeenCalled();

      // 3. End sampling (sample 0 at resolveAt)
      const gw3 = makeGateway({
        getMarket: vi.fn(() =>
          Promise.resolve(
            baseDeathmatch({ startLocked: true, endLocked: false, endSampleCount: 0 }),
          ),
        ),
      });
      const r3 = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway: gw3,
        activeMarketIds: [100n],
        dryRun: false,
        now: () => 1_700_004_600,
      });
      expect(r3.actions[0]?.action).toBe('checkpointed_end');
      expect(gw3.sendCheckpointEnd).toHaveBeenCalledWith(100n);

      // 4. Both locked -> resolve
      const gw4 = makeGateway({
        getMarket: vi.fn(() =>
          Promise.resolve(baseDeathmatch({ startLocked: true, endLocked: true })),
        ),
      });
      const r4 = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway: gw4,
        activeMarketIds: [100n],
        dryRun: false,
        now: () => 1_700_004_750,
      });
      expect(r4.actions[0]?.action).toBe('resolved');
      expect(gw4.sendResolve).toHaveBeenCalledWith(100n);
    });

    it('calls resolve immediately on single-sided pot post-betCloseAt and on missed START_GRACE / END_GRACE', async () => {
      const singleSidedYes = baseDeathmatch({ marketId: 101n, yesPool: 0n, noPool: parseEther('20') });
      const singleSidedNo = baseDeathmatch({ marketId: 102n, yesPool: parseEther('20'), noPool: 0n });
      const missedStartGrace = baseDeathmatch({
        marketId: 103n,
        betCloseAt: 1_700_000_000,
        resolveAt: 1_700_003_600,
        startLocked: false,
      });
      const missedEndGrace = baseDeathmatch({
        marketId: 104n,
        betCloseAt: 1_700_000_000,
        resolveAt: 1_700_001_000,
        startLocked: true,
        endLocked: false,
      });

      const markets = new Map<bigint, PredictMarketOnChainState>([
        [101n, singleSidedYes],
        [102n, singleSidedNo],
        [103n, missedStartGrace],
        [104n, missedEndGrace],
      ]);
      const gateway = makeGateway({
        getMarket: vi.fn((id: bigint) => Promise.resolve(markets.get(id)!)),
      });

      const res = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway,
        activeMarketIds: [101n, 102n, 103n, 104n],
        dryRun: false,
        now: () => 1_700_001_000 + PREDICT_END_GRACE_SEC + 1,
      });

      expect(gateway.sendResolve).toHaveBeenCalledTimes(4);
      expect(res.actions.map((a) => `${a.marketId}:${a.action}`)).toEqual([
        '101:resolved',
        '102:resolved',
        '103:resolved',
        '104:resolved',
      ]);

      // Exact boundary: betCloseAt + START_GRACE still calls checkpointStart, +1 calls resolve
      const boundaryGw = makeGateway({
        getMarket: vi.fn(() => Promise.resolve(missedStartGrace)),
      });
      const atExactStartGrace = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway: boundaryGw,
        activeMarketIds: [103n],
        dryRun: false,
        now: () => missedStartGrace.betCloseAt + PREDICT_START_GRACE_SEC,
      });
      expect(atExactStartGrace.actions[0]?.action).toBe('checkpointed_start');
      expect(boundaryGw.sendCheckpointStart).toHaveBeenCalledWith(103n);
    });
  });

  describe('Batched reads, sequential writes, and error isolation', () => {
    it('batches getMarket reads concurrently via Promise.allSettled while submitting writes sequentially and isolating failures', async () => {
      let inFlightReads = 0;
      let maxInFlightReads = 0;
      let inFlightWrites = 0;
      let maxInFlightWrites = 0;
      const writeOrder: bigint[] = [];

      const gateway = makeGateway({
        getMarket: vi.fn(async (id: bigint) => {
          inFlightReads += 1;
          maxInFlightReads = Math.max(maxInFlightReads, inFlightReads);
          await new Promise((r) => setTimeout(r, 10));
          inFlightReads -= 1;
          if (id === 2n) {
            throw new Error('RPC read failed for market 2');
          }
          return makeMarket({
            marketId: id,
            milestoneHit: true,
            hitCount: 3,
          });
        }),
        sendResolve: vi.fn(async (id: bigint) => {
          inFlightWrites += 1;
          maxInFlightWrites = Math.max(maxInFlightWrites, inFlightWrites);
          writeOrder.push(id);
          await new Promise((r) => setTimeout(r, 10));
          inFlightWrites -= 1;
          if (id === 3n) {
            throw new Error('MarketNotReadyToResolve');
          }
          return txHash(Number(id));
        }),
      });

      const res = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway,
        activeMarketIds: [1n, 2n, 3n, 4n],
        dryRun: false,
        now: () => 1_700_002_000,
      });

      expect(maxInFlightReads).toBe(4);
      expect(maxInFlightWrites).toBe(1);
      expect(writeOrder).toEqual([1n, 3n, 4n]);
      expect(res.actions.map((a) => `${a.marketId}:${a.action}`)).toEqual([
        '1:resolved',
        '2:failed',
        '3:failed',
        '4:resolved',
      ]);
    });
  });

  describe('Curated auto-creation', () => {
    it('does nothing when autoCreateEnabled=false or when creationPaused=true', async () => {
      const gwDisabled = makeGateway();
      const resDisabled = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway: gwDisabled,
        activeMarketIds: [],
        pourToken: POUR_TOKEN,
        candidateTokens: [TOKEN_A, TOKEN_B],
        autoCreateEnabled: false,
        dryRun: false,
        now: () => 1_700_002_000,
      });
      expect(resDisabled.actions).toEqual([]);
      expect(gwDisabled.isCreationPaused).not.toHaveBeenCalled();

      const gwPaused = makeGateway({
        isCreationPaused: vi.fn(() => Promise.resolve(true)),
      });
      const resPaused = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway: gwPaused,
        activeMarketIds: [],
        pourToken: POUR_TOKEN,
        candidateTokens: [TOKEN_A, TOKEN_B],
        autoCreateEnabled: true,
        dryRun: false,
        now: () => 1_700_002_000,
      });
      expect(gwPaused.isCreationPaused).toHaveBeenCalledTimes(1);
      expect(gwPaused.getActiveMilestoneMarket).not.toHaveBeenCalled();
      expect(gwPaused.sendCreateMilestoneMarket).not.toHaveBeenCalled();
      expect(gwPaused.sendCreateDeathmatchMarket).not.toHaveBeenCalled();
      expect(resPaused.actions).toEqual([]);
    });

    it('prioritizes pourToken, swallows InsufficientPoolDepth/InsufficientLiquidity/PoolNotAuthorized cleanly, and enforces dmRaceDuration > 900', async () => {
      const insufficientDepthData = encodeErrorResult({
        abi: POUR_PREDICT_ABI,
        errorName: 'InsufficientPoolDepth',
      });
      const poolNotAuthorizedData = encodeErrorResult({
        abi: POUR_PREDICT_ABI,
        errorName: 'PoolNotAuthorized',
      });

      const createdMilestones: Address[] = [];
      const gateway = makeGateway({
        getActiveMilestoneMarket: vi.fn((token: Address) =>
          // TOKEN_C already has an active milestone
          Promise.resolve(token === TOKEN_C ? 99n : 0n),
        ),
        getActiveDeathmatches: vi.fn(() => Promise.resolve(1n)),
        sendCreateMilestoneMarket: vi.fn(({ token }) => {
          if (token === TOKEN_A) {
            return Promise.reject(Object.assign(new Error('reverted'), { data: insufficientDepthData }));
          }
          if (token === TOKEN_B) {
            return Promise.reject(Object.assign(new Error('reverted'), { data: poolNotAuthorizedData }));
          }
          createdMilestones.push(token);
          return Promise.resolve(txHash(610));
        }),
      });

      // First test invalid deathmatchRaceDurationSec <= 900 -> deathmatch skipped safely
      const resInvalidDm = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway,
        activeMarketIds: [],
        pourToken: POUR_TOKEN,
        candidateTokens: [TOKEN_A, TOKEN_B, TOKEN_C],
        autoCreateEnabled: true,
        milestoneTargetTickOffset: 6931,
        milestoneBetWindowSec: 1200,
        milestoneRaceDurationSec: 3600,
        deathmatchBetWindowSec: 900,
        deathmatchRaceDurationSec: 900, // INVALID: must be strictly > 900
        maxConcurrentDeathmatches: 2,
        dryRun: false,
        now: () => 1_700_002_000,
      });

      expect(createdMilestones).toEqual([POUR_TOKEN]);
      // TOKEN_A and TOKEN_B eligibility reverts are swallowed as skipped_ineligible (never 'failed')
      expect(resInvalidDm.actions.filter((a) => a.action === 'failed')).toEqual([]);
      expect(resInvalidDm.actions.filter((a) => a.action === 'skipped_ineligible')).toHaveLength(2);
      expect(gateway.sendCreateDeathmatchMarket).not.toHaveBeenCalled();

      // Now test valid deathmatchRaceDurationSec > 900 -> pairs POUR_TOKEN and TOKEN_C (top 2 eligible!)
      const gwValid = makeGateway({
        getActiveMilestoneMarket: vi.fn(() => Promise.resolve(50n)), // all already have active milestones
        getActiveDeathmatches: vi.fn(() => Promise.resolve(1n)),
      });

      const resValid = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway: gwValid,
        activeMarketIds: [],
        pourToken: POUR_TOKEN,
        candidateTokens: [TOKEN_A, TOKEN_B],
        autoCreateEnabled: true,
        deathmatchBetWindowSec: 900,
        deathmatchRaceDurationSec: 3600,
        maxConcurrentDeathmatches: 2,
        dryRun: false,
        now: () => 1_700_002_000,
      });

      expect(gwValid.sendCreateDeathmatchMarket).toHaveBeenCalledWith({
        tokenA: POUR_TOKEN,
        tokenB: TOKEN_A,
        betWindow: 900,
        raceDuration: 3600,
      });
      expect(resValid.actions.some((a) => a.action === 'created_deathmatch')).toBe(true);

      // Also verify InsufficientLiquidity string error is swallowed cleanly
      const gwLiq = makeGateway({
        getActiveMilestoneMarket: vi.fn(() => Promise.resolve(0n)),
        getActiveDeathmatches: vi.fn(() => Promise.resolve(2n)), // at cap
        sendCreateMilestoneMarket: vi.fn(() =>
          Promise.reject(new Error('execution reverted: InsufficientLiquidity()')),
        ),
      });
      const resLiq = await runPredictLoop({
        pourPredict: PREDICT_ADDR,
        gateway: gwLiq,
        activeMarketIds: [],
        candidateTokens: [TOKEN_A],
        autoCreateEnabled: true,
        maxConcurrentDeathmatches: 2,
        dryRun: false,
        now: () => 1_700_002_000,
      });
      expect(resLiq.actions).toHaveLength(1);
      expect(resLiq.actions[0]?.action).toBe('skipped_ineligible');
    });
  });

  describe('Config, slot0 tick decoding, gateway, targets provider, and runner wiring', () => {
    it('loads POUR_PREDICT_ADDRESS and PREDICT_* env defaults/overrides and rejects dmRaceDuration <= 900', () => {
      const defaults = loadKeeperConfig({ NODE_ENV: 'development' });
      expect(defaults.contracts.pourPredict).toBeNull();
      expect(defaults.predictAutoCreateEnabled).toBe(false);
      expect(defaults.predictMilestoneTargetTickOffset).toBe(6931);
      expect(defaults.predictMilestoneBetWindowSec).toBe(1200);
      expect(defaults.predictMilestoneRaceDurationSec).toBe(3600);
      expect(defaults.predictDeathmatchBetWindowSec).toBe(900);
      expect(defaults.predictDeathmatchRaceDurationSec).toBe(3600);
      expect(defaults.predictMaxConcurrentDeathmatches).toBe(2);

      const custom = loadKeeperConfig({
        NODE_ENV: 'development',
        POUR_PREDICT_ADDRESS: PREDICT_ADDR,
        PREDICT_AUTO_CREATE_ENABLED: 'true',
        PREDICT_MILESTONE_TARGET_TICK_OFFSET: '4055',
        PREDICT_MILESTONE_BET_WINDOW_SEC: '600',
        PREDICT_MILESTONE_RACE_DURATION_SEC: '1800',
        PREDICT_DEATHMATCH_BET_WINDOW_SEC: '600',
        PREDICT_DEATHMATCH_RACE_DURATION_SEC: '1800',
        PREDICT_MAX_CONCURRENT_DEATHMATCHES: '3',
      });
      expect(custom.contracts.pourPredict).toBe(PREDICT_ADDR);
      expect(custom.predictAutoCreateEnabled).toBe(true);
      expect(custom.predictMilestoneTargetTickOffset).toBe(4055);
      expect(custom.predictMaxConcurrentDeathmatches).toBe(3);

      expect(() =>
        loadKeeperConfig({
          NODE_ENV: 'development',
          PREDICT_DEATHMATCH_RACE_DURATION_SEC: '900',
        }),
      ).toThrow();
    });

    it('decodes positive, zero, and negative int24 ticks from packed Uniswap V4 slot0 words', () => {
      // Exact example from Uniswap V4 StateLibrary.sol: tick = 0xffff75 = -139
      const negWord =
        '0x000000000bb8000000ffff750000000000000000fe3aa841ba359daa0ea9eff7' as Hex;
      expect(decodeV4Slot0Tick(negWord)).toBe(-139);

      const zeroWord = `0x${'0'.repeat(64)}` as Hex;
      expect(decodeV4Slot0Tick(zeroWord)).toBe(0);

      // tick = +6931 = 0x001b13 placed at bits 160..183
      const posTick = 6931n << 160n;
      const posWord = `0x${posTick.toString(16).padStart(64, '0')}` as Hex;
      expect(decodeV4Slot0Tick(posWord)).toBe(6931);
    });

    it('queries unresolved predictMarkets and top volume tokens in PostgresKeeperTargetsProvider when enabled', async () => {
      let idx = 0;
      const makeChain = (rows: unknown[]) => ({
        from: () => ({
          where: () => ({
            groupBy: () => ({
              orderBy: () => ({ limit: () => Promise.resolve(rows) }),
            }),
            orderBy: () => ({ limit: () => Promise.resolve(rows) }),
            limit: () => Promise.resolve(rows),
          }),
        }),
      });
      const mockDb = {
        select: () => {
          const i = idx++;
          if (i === 0) {
            return makeChain([
              { address: TOKEN_A, poolId: POOL_A, quoteAsset: zeroAddress, vaultMode: 0 },
              { address: TOKEN_B, poolId: POOL_B, quoteAsset: zeroAddress, vaultMode: 3 },
            ]);
          }
          if (i === 5) {
            return makeChain([{ marketId: 7n }, { marketId: 12n }]);
          }
          return makeChain([]);
        },
      };

      const provider = new PostgresKeeperTargetsProvider(mockDb as never, 'v4', true);
      const snapshot = await provider.getTargets(1_700_002_000);
      expect(snapshot.activePredictMarketIds).toEqual([7n, 12n]);
      expect(snapshot.predictCandidateTokens).toEqual([TOKEN_A, TOKEN_B]);
    });

    it('creates predictGateway only when pourPredict is configured and isolates predictLoop in KeeperRunner', async () => {
      const cfgOff = loadKeeperConfig({ NODE_ENV: 'test' });
      const readClient = {
        readContract: vi.fn(),
        getBalance: vi.fn(() => Promise.resolve(parseEther('1'))),
        getBlock: vi.fn(() => Promise.resolve({ timestamp: 1_700_002_000n })),
        simulateContract: vi.fn(),
      } as unknown as PublicClient;

      const bundleOff = createViemKeeperGateway(cfgOff, createZeroQuoteProvider(), undefined, readClient);
      expect(bundleOff.predictGateway).toBeNull();

      const cfgOn = loadKeeperConfig({ NODE_ENV: 'test', POUR_PREDICT_ADDRESS: PREDICT_ADDR });
      const bundleOn = createViemKeeperGateway(cfgOn, createZeroQuoteProvider(), undefined, readClient);
      expect(bundleOn.predictGateway).not.toBeNull();

      const failingPredictGw = makeGateway({
        getMarket: vi.fn(() => Promise.reject(new Error('predict RPC down'))),
      });
      const buybackCalled = vi.fn(() =>
        Promise.resolve({
          configLocked: false,
          pourToken: zeroAddress,
          pourPoolId: zeroHash,
          pendingHype: 0n,
          maxClipHype: 0n,
          cooldownSeconds: 0,
          lastBurnAt: 0,
          whype: zeroAddress,
        }),
      );

      const runner = new KeeperRunner({
        keeperAddress: null,
        getKeeperBalance: () => Promise.resolve(parseEther('1')),
        lowGasAlerter: new LowGasAlerter({ chainId: 99901, dryRun: true }),
        targetsProvider: {
          getTargets: () =>
            Promise.resolve({
              quoteAssets: [],
              erc20QuoteAssets: [],
              arenaEpochs: [],
              poolIds: [],
              referralTargets: [],
              dividendTokens: [],
              buybackCandidates: [],
              arenaCandidateTokens: [],
              arenaCandidateReferrers: [],
              activePredictMarketIds: [1n],
              predictCandidateTokens: [],
            }),
        },
        arenaGateway: {
          getEpochState: vi.fn(),
          getTokenScore: vi.fn(),
          getReferrerScore: vi.fn(),
          sendFlushArenaPot: vi.fn(),
          sendProposeTokenWinner: vi.fn(),
          sendProposeTopReferrer: vi.fn(),
          sendFinalizeEpoch: vi.fn(),
        },
        hookGateway: {
          getPendingProtocolFees: vi.fn(() => Promise.resolve({ pour: 0n, treasury: 0n })),
          getPendingArenaPot: vi.fn(() => Promise.resolve(0n)),
          getPendingPoolCreatorFees: vi.fn(() => Promise.resolve(0n)),
          getPendingReferralFees: vi.fn(() => Promise.resolve(0n)),
          getTokenBuybackState: vi.fn(() => Promise.resolve({ pending: 0n, lastBuybackAt: 0 })),
          getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
          quoteTokenBuybackOut: vi.fn(() => Promise.resolve(0n)),
          sendFlushProtocolFees: vi.fn(),
          sendFlushArenaPot: vi.fn(),
          sendFlushPoolCreatorFees: vi.fn(),
          sendFlushReferralFees: vi.fn(),
          sendExecuteTokenBuybackBurn: vi.fn(),
        },
        dividendGateway: {
          getTokenState: vi.fn(() => Promise.resolve(null)),
          getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
          getFillerQuoteState: vi.fn(() => Promise.resolve(null)),
          quoteDexSwap: vi.fn(() => Promise.resolve(0n)),
          sendConvertAndDistribute: vi.fn(),
          sendEmergencyConvertWithTwap: vi.fn(),
        },
        buybackGateway: {
          getVaultState: buybackCalled,
          getPendingErc20State: vi.fn(() => Promise.resolve({ pending: 0n, lastConvertAt: 0 })),
          getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
          quoteErc20ToHypeOut: vi.fn(() => Promise.resolve(0n)),
          quoteHypeToPourOut: vi.fn(() => Promise.resolve(0n)),
          sendConvertErc20ToHype: vi.fn(),
          sendExecuteBuybackBurn: vi.fn(),
        },
        pourPredict: PREDICT_ADDR,
        predictGateway: failingPredictGw,
        loopIntervalMs: 10_000,
        minFlushWei: 1n,
        minBurnHypeWei: 1n,
        slippageBps: 100,
        txDeadlineSeconds: 120,
        dryRun: false,
        now: () => 1_700_002_000,
      });

      const report = await runner.runOnce();
      expect(buybackCalled).toHaveBeenCalledTimes(1);
      expect(report.predictActions).toHaveLength(1);
      expect(report.predictActions[0]?.action).toBe('failed');
    });
  });
});
