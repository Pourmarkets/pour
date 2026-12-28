import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  type Abi,
  decodeErrorResult,
  decodeEventLog,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionData,
  getAddress,
  keccak256,
  toBytes,
  toEventSelector,
  toFunctionSelector,
  zeroAddress,
  zeroHash,
} from 'viem';
import { POUR_PREDICT_ABI } from '../abis.js';
import { parsePourDeploymentsJson } from '../deployments.js';
import {
  PREDICT_DEFAULT_FEE_BPS,
  PREDICT_END_GRACE_SEC,
  PREDICT_MARKET_KIND,
  PREDICT_MILESTONE_PRESETS,
  PREDICT_MIN_CHECKPOINT_GAP_SEC,
  PREDICT_OUTCOME,
  PREDICT_REQUIRED_HITS,
  PREDICT_SIDE,
  PREDICT_START_GRACE_SEC,
  PredictBetRowSchema,
  PredictCheckpointRowSchema,
  PredictMarketDetailSchema,
  PredictMarketKindSchema,
  PredictMarketSummarySchema,
  PredictOutcomeSchema,
  PredictSideSchema,
  PredictUserPositionSchema,
  computeParimutuelQuote,
  tickOffsetToMultiplier,
} from '../predict.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../../..');

interface ForgeArtifact {
  readonly abi: Abi;
}

function loadCompiledPourPredictAbi(): Abi | null {
  const artifactPath = resolve(REPO_ROOT, 'contracts/out/PourPredict.sol/PourPredict.json');
  if (!existsSync(artifactPath)) {
    return null;
  }
  const raw = JSON.parse(readFileSync(artifactPath, 'utf8')) as ForgeArtifact;
  return raw.abi;
}

function readSoliditySource(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, 'contracts/src', relPath), 'utf8');
}

function makeBaseDeploymentContracts(prefix: string) {
  return {
    launchFactory: `0x${prefix}00000000000000000000000000000000000001`,
    launchHook: `0x${prefix}00000000000000000000000000000000000002`,
    zapRouter: `0x${prefix}00000000000000000000000000000000000003`,
    dividendVault: `0x${prefix}00000000000000000000000000000000000004`,
    socialFeeVault: `0x${prefix}00000000000000000000000000000000000005`,
    referralVault: `0x${prefix}00000000000000000000000000000000000006`,
    dailyArena: `0x${prefix}00000000000000000000000000000000000007`,
  };
}

describe('POUR_PREDICT_ABI parity with compiled PourPredict.sol artifact', () => {
  it('matches every function, event, error selector, and Market struct tuple component', () => {
    const sharedFunctions = POUR_PREDICT_ABI.filter((item) => item.type === 'function');
    const sharedEvents = POUR_PREDICT_ABI.filter((item) => item.type === 'event');
    const sharedErrors = POUR_PREDICT_ABI.filter((item) => item.type === 'error');
    const sharedGetMarket = sharedFunctions.find((item) => item.name === 'getMarket')!;
    const sharedTuple = sharedGetMarket.outputs[0] as { components: ReadonlyArray<{ name: string; type: string }> };

    // Always verify against tracked Solidity interface source (runs on JS-only CI without contracts/out/)
    const ifaceSrc = readSoliditySource('interfaces/IPourPredict.sol');
    for (const evName of [
      'MilestoneMarketCreated',
      'DeathmatchMarketCreated',
      'BetPlaced',
      'MilestoneCheckpointed',
      'CheckpointReset',
      'DeathmatchStartSampled',
      'DeathmatchEndSampled',
      'MarketResolved',
      'WinningsClaimed',
      'PartnerFeesClaimed',
    ]) {
      expect(ifaceSrc).toContain(`event ${evName}(`);
      expect(sharedEvents.some((item) => item.name === evName)).toBe(true);
    }
    expect(ifaceSrc).toContain('uint16 feeBps;');
    expect(sharedTuple.components.some((c) => c.name === 'feeBps' && c.type === 'uint16')).toBe(true);

    const compiledAbi = loadCompiledPourPredictAbi();
    if (!compiledAbi) {
      return;
    }

    const compiledNonCtor = compiledAbi.filter((item) => item.type !== 'constructor');
    expect(POUR_PREDICT_ABI.length).toBe(compiledNonCtor.length);

    const compiledFunctions = compiledNonCtor.filter((item) => item.type === 'function');
    expect(sharedFunctions.length).toBe(compiledFunctions.length);

    for (const fn of compiledFunctions) {
      const match = sharedFunctions.find((item) => item.name === fn.name);
      expect(match, `missing function ${fn.name}`).toBeDefined();
      expect(toFunctionSelector(match!)).toBe(toFunctionSelector(fn));
      expect(match!.stateMutability).toBe(fn.stateMutability);
    }

    const compiledEvents = compiledNonCtor.filter((item) => item.type === 'event');
    expect(sharedEvents.length).toBe(compiledEvents.length);

    for (const ev of compiledEvents) {
      const match = sharedEvents.find((item) => item.name === ev.name);
      expect(match, `missing event ${ev.name}`).toBeDefined();
      expect(toEventSelector(match!)).toBe(toEventSelector(ev));
      expect(match!.inputs.map((inp) => ({ name: inp.name, type: inp.type, indexed: Boolean(inp.indexed) }))).toEqual(
        ev.inputs.map((inp) => ({ name: inp.name, type: inp.type, indexed: Boolean(inp.indexed) })),
      );
    }

    const compiledErrors = compiledNonCtor.filter((item) => item.type === 'error');
    expect(sharedErrors.length).toBe(compiledErrors.length);

    for (const err of compiledErrors) {
      const match = sharedErrors.find((item) => item.name === err.name);
      expect(match, `missing error ${err.name}`).toBeDefined();
      const compiledSig = `${err.name}(${err.inputs.map((inp) => inp.type).join(',')})`;
      const sharedSig = `${match!.name}(${match!.inputs.map((inp) => inp.type).join(',')})`;
      expect(sharedSig).toBe(compiledSig);
      expect(keccak256(toBytes(sharedSig)).slice(0, 10)).toBe(keccak256(toBytes(compiledSig)).slice(0, 10));
    }

    // Verify getMarket Market tuple struct components verbatim (including feeBps)
    const compiledGetMarket = compiledFunctions.find((item) => item.name === 'getMarket')!;
    const compiledTuple = compiledGetMarket.outputs[0] as { components: ReadonlyArray<{ name: string; type: string }> };

    expect(sharedTuple.components.map((c) => ({ name: c.name, type: c.type }))).toEqual(
      compiledTuple.components.map((c) => ({ name: c.name, type: c.type })),
    );
  });

  it('encodes core calls and decodes BetPlaced, MarketResolved, and custom errors cleanly', () => {
    const betCalldata = encodeFunctionData({
      abi: POUR_PREDICT_ABI,
      functionName: 'bet',
      args: [1n, PREDICT_SIDE.YES, 250n * 10n ** 18n],
    });
    expect(betCalldata.startsWith('0x')).toBe(true);

    const betEv = POUR_PREDICT_ABI.find((item) => item.type === 'event' && item.name === 'BetPlaced')!;
    const bettor = getAddress('0x1111111111111111111111111111111111111111');
    const betData = encodeAbiParameters(
      [{ type: 'uint8' }, { type: 'uint256' }],
      [PREDICT_SIDE.YES, 250n * 10n ** 18n],
    );
    const decodedBet = decodeEventLog({
      abi: POUR_PREDICT_ABI,
      eventName: 'BetPlaced',
      data: betData,
      topics: [
        toEventSelector(betEv),
        `0x${(1n).toString(16).padStart(64, '0')}`,
        `0x000000000000000000000000${bettor.slice(2).toLowerCase()}`,
      ],
    });
    expect(decodedBet.args.marketId).toBe(1n);
    expect(decodedBet.args.side).toBe(PREDICT_SIDE.YES);
    expect(decodedBet.args.amountKntq).toBe(250n * 10n ** 18n);

    const potCapErr = encodeErrorResult({
      abi: POUR_PREDICT_ABI,
      errorName: 'PotCapExceeded',
    });
    expect(decodeErrorResult({ abi: POUR_PREDICT_ABI, data: potCapErr }).errorName).toBe('PotCapExceeded');

    const safeErc20Err = encodeErrorResult({
      abi: POUR_PREDICT_ABI,
      errorName: 'SafeERC20FailedOperation',
      args: [bettor],
    });
    const decodedSafe = decodeErrorResult({ abi: POUR_PREDICT_ABI, data: safeErc20Err });
    expect(decodedSafe.errorName).toBe('SafeERC20FailedOperation');
    expect(decodedSafe.args).toEqual([bettor]);
  });

  it('matches Solidity enum and protocol timing/fee constants verbatim', () => {
    const src = readSoliditySource('PourPredict.sol');
    expect(src).toContain(`uint16 private constant DEFAULT_FEE_BPS = ${PREDICT_DEFAULT_FEE_BPS};`);
    expect(src).toContain(`uint256 public constant MIN_CHECKPOINT_GAP = ${PREDICT_MIN_CHECKPOINT_GAP_SEC};`);
    expect(src).toContain(`uint8 public constant REQUIRED_SAMPLES = ${PREDICT_REQUIRED_HITS};`);
    expect(src).toContain('uint256 public constant START_GRACE = 15 minutes;');
    expect(PREDICT_START_GRACE_SEC).toBe(900);
    expect(src).toContain('uint256 public constant END_GRACE = 30 minutes;');
    expect(PREDICT_END_GRACE_SEC).toBe(1800);

    expect(PREDICT_MARKET_KIND).toEqual({ MILESTONE: 0, DEATHMATCH: 1 });
    expect(PREDICT_SIDE).toEqual({ NONE: 0, YES: 1, NO: 2 });
    expect(PREDICT_OUTCOME).toEqual({ UNRESOLVED: 0, YES: 1, NO: 2, REFUND: 3 });
    expect(PREDICT_MILESTONE_PRESETS.map((p) => p.tickOffset)).toEqual([4055, 6931, 10986, 16094]);
  });
});

describe('PourDeploymentContracts pourPredict config field', () => {
  it('defaults pourPredict to null when omitted, empty, or zeroAddress and checksums valid addresses', () => {
    const predictRaw = '0xabcdef0123456789abcdef0123456789abcdef01';
    const raw = JSON.stringify([
      {
        id: 'legacy',
        startBlock: 100,
        isDefault: false,
        contracts: makeBaseDeploymentContracts('11'),
      },
      {
        id: 'zero-predict',
        startBlock: 200,
        isDefault: false,
        contracts: {
          ...makeBaseDeploymentContracts('22'),
          pourPredict: zeroAddress,
        },
      },
      {
        id: 'v5',
        startBlock: 300,
        isDefault: true,
        contracts: {
          ...makeBaseDeploymentContracts('33'),
          pourPredict: predictRaw,
        },
      },
    ]);

    const deployments = parsePourDeploymentsJson(raw);
    expect(deployments[0]!.contracts.pourPredict).toBeNull();
    expect(deployments[1]!.contracts.pourPredict).toBeNull();
    expect(deployments[2]!.contracts.pourPredict).toBe(getAddress(predictRaw));
  });
});

describe('computeParimutuelQuote and tickOffsetToMultiplier', () => {
  const E18 = 10n ** 18n;

  it('matches exact Solidity floor math on 4000e18 YES / 6000e18 NO / 250e18 YES / 300 bps', () => {
    const quote = computeParimutuelQuote({
      yesPoolWei: 4_000n * E18,
      noPoolWei: 6_000n * E18,
      side: 'yes',
      stakeWei: 250n * E18,
      feeBps: 300,
    });

    const expectedTotal = 10_250n * E18;
    const expectedFee = (expectedTotal * 300n) / 10_000n;
    const expectedDistributable = expectedTotal - expectedFee;
    const expectedPayout = (250n * E18 * expectedDistributable) / (4_250n * E18);

    expect(quote.totalPotAfterWei).toBe(expectedTotal);
    expect(quote.distributablePotWei).toBe(expectedDistributable);
    expect(quote.estPayoutWei).toBe(expectedPayout);
    expect(quote.estPayoutWei).toBe(584_852_941_176_470_588_235n);
    expect(quote.estProfitWei).toBe(expectedPayout - 250n * E18);
    expect(quote.impliedMultiplierBps).toBe(23_394);
    expect(quote.yesPctBps).toBe(4_146);
    expect(quote.noPctBps).toBe(5_854);
    expect(quote.yesPctBps + quote.noPctBps).toBe(10_000);
  });

  it('computes NO side bets and defaults feeBps to 300', () => {
    const quote = computeParimutuelQuote({
      yesPoolWei: 6_000n * E18,
      noPoolWei: 4_000n * E18,
      side: 'no',
      stakeWei: 250n * E18,
    });

    expect(quote.estPayoutWei).toBe(584_852_941_176_470_588_235n);
    expect(quote.impliedMultiplierBps).toBe(23_394);
    expect(quote.yesPctBps).toBe(5_853);
    expect(quote.noPctBps).toBe(4_147);
    expect(quote.yesPctBps + quote.noPctBps).toBe(10_000);
  });

  it('handles zero stake and empty pools without division by zero', () => {
    const zeroStakeWithPools = computeParimutuelQuote({
      yesPoolWei: 4_000n * E18,
      noPoolWei: 6_000n * E18,
      side: 'yes',
      stakeWei: 0n,
    });
    expect(zeroStakeWithPools.totalPotAfterWei).toBe(10_000n * E18);
    expect(zeroStakeWithPools.distributablePotWei).toBe(9_700n * E18);
    expect(zeroStakeWithPools.estPayoutWei).toBe(0n);
    expect(zeroStakeWithPools.estProfitWei).toBe(0n);
    expect(zeroStakeWithPools.impliedMultiplierBps).toBe(0);
    expect(zeroStakeWithPools.yesPctBps).toBe(4_000);
    expect(zeroStakeWithPools.noPctBps).toBe(6_000);

    const allEmpty = computeParimutuelQuote({
      yesPoolWei: 0n,
      noPoolWei: 0n,
      side: 'yes',
      stakeWei: 0n,
    });
    expect(allEmpty.totalPotAfterWei).toBe(0n);
    expect(allEmpty.distributablePotWei).toBe(0n);
    expect(allEmpty.estPayoutWei).toBe(0n);
    expect(allEmpty.estProfitWei).toBe(0n);
    expect(allEmpty.impliedMultiplierBps).toBe(0);
    expect(allEmpty.yesPctBps).toBe(0);
    expect(allEmpty.noPctBps).toBe(0);
  });

  it('handles single-sided zero opposing pool as 1.00x refund-equivalent safely', () => {
    const singleSided = computeParimutuelQuote({
      yesPoolWei: 500n * E18,
      noPoolWei: 0n,
      side: 'yes',
      stakeWei: 100n * E18,
      feeBps: 300,
    });
    expect(singleSided.totalPotAfterWei).toBe(600n * E18);
    expect(singleSided.distributablePotWei).toBe(600n * E18);
    expect(singleSided.estPayoutWei).toBe(100n * E18);
    expect(singleSided.estProfitWei).toBe(0n);
    expect(singleSided.impliedMultiplierBps).toBe(10_000);
    expect(singleSided.yesPctBps).toBe(10_000);
    expect(singleSided.noPctBps).toBe(0);
  });

  it('handles huge 100_000_000e18 pools accurately without Number overflow', () => {
    const huge = 100_000_000n * E18;
    const stake = 10_000_000n * E18;
    const quote = computeParimutuelQuote({
      yesPoolWei: huge,
      noPoolWei: huge,
      side: 'yes',
      stakeWei: stake,
      feeBps: 300,
    });

    const totalPot = 210_000_000n * E18;
    const distributable = totalPot - (totalPot * 300n) / 10_000n;
    const expectedPayout = (stake * distributable) / (110_000_000n * E18);

    expect(quote.totalPotAfterWei).toBe(totalPot);
    expect(quote.distributablePotWei).toBe(distributable);
    expect(quote.estPayoutWei).toBe(expectedPayout);
    expect(quote.estProfitWei).toBe(expectedPayout - stake);
    expect(quote.impliedMultiplierBps).toBe(18_518);
    expect(quote.yesPctBps).toBe(5_238);
    expect(quote.noPctBps).toBe(4_762);
  });

  it('rejects negative inputs and out-of-range feeBps', () => {
    expect(() =>
      computeParimutuelQuote({ yesPoolWei: -1n, noPoolWei: 0n, side: 'yes', stakeWei: 1n }),
    ).toThrow(RangeError);
    expect(() =>
      computeParimutuelQuote({ yesPoolWei: 0n, noPoolWei: 0n, side: 'yes', stakeWei: -1n }),
    ).toThrow(RangeError);
    expect(() =>
      computeParimutuelQuote({ yesPoolWei: 0n, noPoolWei: 0n, side: 'yes', stakeWei: 1n, feeBps: 10_001 }),
    ).toThrow(RangeError);
  });

  it('converts tick offsets to price multipliers accurately', () => {
    expect(tickOffsetToMultiplier(0)).toBe(1);
    expect(tickOffsetToMultiplier(4055)).toBeCloseTo(1.5, 3);
    expect(tickOffsetToMultiplier(6931)).toBeCloseTo(2.0, 3);
    expect(tickOffsetToMultiplier(10986)).toBeCloseTo(3.0, 3);
    expect(tickOffsetToMultiplier(16094)).toBeCloseTo(5.0, 2);
    expect(tickOffsetToMultiplier(-6931)).toBeCloseTo(0.5, 3);
    expect(() => tickOffsetToMultiplier(Number.NaN)).toThrow(RangeError);
  });
});

describe('PourPredict Zod schemas', () => {
  const tokenA = '0x1111111111111111111111111111111111111111';
  const tokenB = '0x2222222222222222222222222222222222222222';
  const partner = '0x3333333333333333333333333333333333333333';
  const user = '0x4444444444444444444444444444444444444444';

  const validSummary = {
    marketId: '1',
    deployment: 'v5',
    kind: 'milestone' as const,
    outcome: 'unresolved' as const,
    tokenA,
    tokenASymbol: 'GOLD',
    tokenAName: 'Gold Bullion',
    tokenAImageUrl: null,
    tokenB: null,
    tokenBSymbol: null,
    tokenBName: null,
    tokenBImageUrl: null,
    poolIdA: zeroHash,
    poolIdB: null,
    isToken0A: true,
    isToken0B: false,
    partnerRecipient: partner,
    feeBps: 300,
    createdAt: 1_750_000_000,
    betCloseAt: 1_750_003_600,
    resolveAt: 1_750_018_000,
    targetTick: 6931,
    startTickA: 0,
    startTickB: null,
    endTickA: null,
    endTickB: null,
    milestoneHit: false,
    hitCount: 1,
    lastHitAt: 1_750_004_000,
    startLocked: false,
    startSampleCount: 0,
    lastStartSampleAt: 0,
    endLocked: false,
    endSampleCount: 0,
    lastEndSampleAt: 0,
    maxTotalPotKntq: '50000000000000000000000',
    yesPoolKntq: '4000000000000000000000',
    noPoolKntq: '6000000000000000000000',
    distributablePotKntq: '0',
    burnFeeKntq: '0',
    partnerFeeKntq: '0',
    bettorCount: 12,
  };

  const validBet = {
    id: '1:0xabc:0',
    marketId: '1',
    bettor: user,
    side: 'yes' as const,
    amountKntq: '250000000000000000000',
    blockNumber: 123456,
    blockTimestamp: 1_750_001_000,
    txHash: zeroHash,
    logIndex: 0,
  };

  const validCheckpoint = {
    id: '1:cp:0',
    marketId: '1',
    kind: 'milestone_hit' as const,
    sampleCount: 1,
    tickA: 7000,
    tickB: null,
    locked: false,
    actor: null,
    blockNumber: 123500,
    blockTimestamp: 1_750_004_000,
    txHash: zeroHash,
    logIndex: 2,
  };

  const validPosition = {
    marketId: '1',
    user,
    yesStakeKntq: '250000000000000000000',
    noStakeKntq: '0',
    claimedKntq: '0',
    claimableKntq: '584852941176470588235',
    claimed: false,
    outcome: 'yes' as const,
  };

  it('parses valid enums, market summaries, bets, checkpoints, details, and user positions', () => {
    expect(PredictMarketKindSchema.parse('milestone')).toBe('milestone');
    expect(PredictMarketKindSchema.parse('deathmatch')).toBe('deathmatch');
    expect(PredictSideSchema.parse('yes')).toBe('yes');
    expect(PredictSideSchema.parse('no')).toBe('no');
    expect(PredictOutcomeSchema.parse('refund')).toBe('refund');

    expect(PredictMarketSummarySchema.parse(validSummary).marketId).toBe('1');
    expect(
      PredictMarketSummarySchema.parse({
        ...validSummary,
        kind: 'deathmatch',
        tokenB,
        poolIdB: zeroHash,
        targetTick: null,
        startTickB: -120,
      }).kind,
    ).toBe('deathmatch');

    expect(PredictBetRowSchema.parse(validBet).side).toBe('yes');
    expect(PredictCheckpointRowSchema.parse(validCheckpoint).kind).toBe('milestone_hit');
    expect(
      PredictMarketDetailSchema.parse({
        ...validSummary,
        recentBets: [validBet],
        checkpoints: [validCheckpoint],
      }).recentBets,
    ).toHaveLength(1);
    expect(PredictUserPositionSchema.parse(validPosition).claimableKntq).toBe('584852941176470588235');
  });

  it('rejects malformed addresses, negative wei strings, invalid enums, and out-of-range counts', () => {
    expect(() => PredictMarketKindSchema.parse('binary')).toThrow();
    expect(() => PredictSideSchema.parse('none')).toThrow();
    expect(() => PredictOutcomeSchema.parse('cancelled')).toThrow();
    expect(() => PredictMarketSummarySchema.parse({ ...validSummary, tokenA: 'not-an-address' })).toThrow();
    expect(() => PredictMarketSummarySchema.parse({ ...validSummary, yesPoolKntq: '-10' })).toThrow();
    expect(() => PredictMarketSummarySchema.parse({ ...validSummary, hitCount: 4 })).toThrow();
    expect(() => PredictMarketSummarySchema.parse({ ...validSummary, feeBps: 501 })).toThrow();
    expect(() => PredictBetRowSchema.parse({ ...validBet, txHash: '0x1234' })).toThrow();
    expect(() => PredictCheckpointRowSchema.parse({ ...validCheckpoint, kind: 'unknown' })).toThrow();
    expect(() => PredictUserPositionSchema.parse({ ...validPosition, claimedKntq: '12.5' })).toThrow();
  });
});
