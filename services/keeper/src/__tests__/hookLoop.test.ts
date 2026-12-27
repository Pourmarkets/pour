import { ELYSIUM_ADDRESSES, V4_HYPE_USDC_POOL_ID } from '@pour/shared';
import { describe, expect, it, vi } from 'vitest';
import { type Hex, getAddress, parseEther, zeroAddress } from 'viem';
import { runArenaAssetLoop } from '../arenaAssetLoop.js';
import { runDividendLoop } from '../dividendLoop.js';
import { runFillerRateLoop } from '../fillerLoop.js';
import { type HookLoopGateway, runHookLoop, scaleMinFlushForAsset } from '../hookLoop.js';

const TOK_A = getAddress('0x100000000000000000000000000000000000901d');
const REF_A = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const POOL_A = `0x${'11'.repeat(32)}` as Hex;
const TX_HASH = `0x${'cc'.repeat(32)}` as Hex;

function makeHookGateway(overrides: Partial<HookLoopGateway> = {}): HookLoopGateway {
  return {
    getPendingProtocolFees: vi.fn(() => Promise.resolve({ pour: parseEther('0.2'), treasury: parseEther('0.1') })),
    getPendingArenaPot: vi.fn(() => Promise.resolve(parseEther('0.5'))),
    getPendingPoolCreatorFees: vi.fn(() => Promise.resolve(parseEther('0.3'))),
    getPendingReferralFees: vi.fn(() => Promise.resolve(parseEther('0.0001'))), // below 0.001 threshold -> skipped
    getTokenBuybackState: vi.fn(() => Promise.resolve({ pending: parseEther('15'), lastBuybackAt: 1_700_000_000 })),
    getQuoteAssetConfig: vi.fn(() => Promise.resolve({
      minConvertAmount: parseEther('1'),
      maxClipQuote: parseEther('10'),
      cooldownSeconds: 300,
      maxImpactBps: 300,
    })),
    quoteTokenBuybackOut: vi.fn(() => Promise.resolve(parseEther('100000'))),
    sendFlushProtocolFees: vi.fn(() => Promise.resolve(TX_HASH)),
    sendFlushArenaPot: vi.fn(() => Promise.resolve(TX_HASH)),
    sendFlushPoolCreatorFees: vi.fn(() => Promise.resolve(TX_HASH)),
    sendFlushReferralFees: vi.fn(() => Promise.resolve(TX_HASH)),
    sendExecuteTokenBuybackBurn: vi.fn(() => Promise.resolve(TX_HASH)),
    ...overrides,
  };
}

describe('runHookLoop', () => {
  it('flushes all O(1) ERC-6909 buckets above dust threshold and executes clipped Mode D buyback-burn', async () => {
    const now = 1_700_000_500;
    const gw = makeHookGateway();

    const reports = await runHookLoop({
      gateway: gw,
      quoteAssets: [zeroAddress],
      arenaEpochs: [19_675n],
      poolIds: [POOL_A],
      referralTargets: [{ referrer: REF_A, quoteAsset: zeroAddress }],
      buybackCandidates: [{ token: TOK_A, quoteAsset: zeroAddress }],
      minFlushWei: parseEther('0.001'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });

    expect(reports.find((r) => r.kind === 'flush_protocol')?.status).toBe('executed');
    expect(reports.find((r) => r.kind === 'flush_arena')?.status).toBe('executed');
    expect(reports.find((r) => r.kind === 'flush_creator')?.status).toBe('executed');
    expect(reports.find((r) => r.kind === 'flush_referral')?.status).toBe('skipped');
    expect(reports.find((r) => r.kind === 'token_buyback')?.status).toBe('executed');

    expect(gw.sendExecuteTokenBuybackBurn).toHaveBeenCalledWith({
      token: TOK_A,
      clipAmount: parseEther('10'),
      minTokenOut: parseEther('99000'),
      deadline: BigInt(now + 120),
    });
  });

  it('never executes token buyback when minTokenOut=0 or cooldown is active', async () => {
    const now = 1_700_000_500;
    const gwZero = makeHookGateway({ quoteTokenBuybackOut: vi.fn(() => Promise.resolve(0n)) });
    const resZero = await runHookLoop({
      gateway: gwZero,
      quoteAssets: [],
      arenaEpochs: [],
      poolIds: [],
      referralTargets: [],
      buybackCandidates: [{ token: TOK_A, quoteAsset: zeroAddress }],
      minFlushWei: parseEther('0.001'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });
    expect(resZero[0]).toMatchObject({ kind: 'token_buyback', status: 'skipped', reason: 'zero_min_out' });
    expect(gwZero.sendExecuteTokenBuybackBurn).not.toHaveBeenCalled();

    const gwCool = makeHookGateway({
      getTokenBuybackState: vi.fn(() => Promise.resolve({ pending: parseEther('15'), lastBuybackAt: now - 60 })),
    });
    const resCool = await runHookLoop({
      gateway: gwCool,
      quoteAssets: [],
      arenaEpochs: [],
      poolIds: [],
      referralTargets: [],
      buybackCandidates: [{ token: TOK_A, quoteAsset: zeroAddress }],
      minFlushWei: parseEther('0.001'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });
    expect(resCool[0]).toMatchObject({ kind: 'token_buyback', status: 'skipped', reason: 'cooldown_active' });
  });

  it('scales flush thresholds by asset decimals so small USDC (6d) and UBTC (8d) balances flush cleanly (BK-C1)', async () => {
    const minFlush18 = parseEther('0.001'); // 10^15
    expect(scaleMinFlushForAsset(minFlush18, zeroAddress)).toBe(10n ** 15n);
    expect(scaleMinFlushForAsset(minFlush18, ELYSIUM_ADDRESSES.USDC)).toBe(1_000n);
    expect(scaleMinFlushForAsset(minFlush18, ELYSIUM_ADDRESSES.UBTC)).toBe(100_000n);
    expect(scaleMinFlushForAsset(minFlush18, ELYSIUM_ADDRESSES.EQSPCX)).toBe(100_000n);
    expect(scaleMinFlushForAsset(minFlush18, ELYSIUM_ADDRESSES.EQTSLA)).toBe(100_000n);
    // Clamps sub-unit thresholds to >= 1n
    expect(scaleMinFlushForAsset(1n, ELYSIUM_ADDRESSES.USDC)).toBe(1n);

    const POOL_USDC = `0x${'22'.repeat(32)}` as Hex;
    const POOL_UBTC = `0x${'33'.repeat(32)}` as Hex;
    const gw = makeHookGateway({
      getPendingProtocolFees: vi.fn((asset) => {
        if (asset === ELYSIUM_ADDRESSES.USDC) return Promise.resolve({ pour: 600n, treasury: 400n }); // 1000 raw = 0.001 USDC
        if (asset === ELYSIUM_ADDRESSES.UBTC) return Promise.resolve({ pour: 100_000n, treasury: 0n }); // 0.001 UBTC
        return Promise.resolve({ pour: 0n, treasury: 0n });
      }),
      getPendingPoolCreatorFees: vi.fn((poolId) => {
        if (poolId === POOL_USDC) return Promise.resolve(1_000n); // exact 0.001 USDC threshold -> flushes
        if (poolId === POOL_UBTC) return Promise.resolve(100_000n); // exact 0.001 UBTC threshold -> flushes
        return Promise.resolve(0n);
      }),
      getPendingReferralFees: vi.fn((_ref, quoteAsset) => {
        if (quoteAsset === ELYSIUM_ADDRESSES.USDC) return Promise.resolve(1_000n); // flushes
        if (quoteAsset === ELYSIUM_ADDRESSES.UBTC) return Promise.resolve(99_999n); // 1 sat below -> skipped
        return Promise.resolve(0n);
      }),
    });

    const reports = await runHookLoop({
      gateway: gw,
      quoteAssets: [ELYSIUM_ADDRESSES.USDC, ELYSIUM_ADDRESSES.UBTC],
      arenaEpochs: [],
      poolIds: [
        { poolId: POOL_USDC, quoteAsset: ELYSIUM_ADDRESSES.USDC },
        { poolId: POOL_UBTC, quoteAsset: ELYSIUM_ADDRESSES.UBTC },
      ],
      referralTargets: [
        { referrer: REF_A, quoteAsset: ELYSIUM_ADDRESSES.USDC },
        { referrer: REF_A, quoteAsset: ELYSIUM_ADDRESSES.UBTC },
      ],
      buybackCandidates: [],
      minFlushWei: minFlush18,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => 1_700_000_500,
    });

    expect(reports.filter((r) => r.kind === 'flush_protocol').map((r) => r.status)).toEqual([
      'executed',
      'executed',
    ]);
    expect(reports.filter((r) => r.kind === 'flush_creator').map((r) => r.status)).toEqual([
      'executed',
      'executed',
    ]);
    expect(reports.filter((r) => r.kind === 'flush_referral').map((r) => r.status)).toEqual([
      'executed',
      'skipped',
    ]);
    expect(gw.sendFlushProtocolFees).toHaveBeenCalledWith(ELYSIUM_ADDRESSES.USDC);
    expect(gw.sendFlushProtocolFees).toHaveBeenCalledWith(ELYSIUM_ADDRESSES.UBTC);
    expect(gw.sendFlushPoolCreatorFees).toHaveBeenCalledWith(POOL_USDC);
    expect(gw.sendFlushPoolCreatorFees).toHaveBeenCalledWith(POOL_UBTC);
    expect(gw.sendFlushReferralFees).toHaveBeenCalledWith(REF_A, ELYSIUM_ADDRESSES.USDC);
    expect(gw.sendFlushReferralFees).not.toHaveBeenCalledWith(REF_A, ELYSIUM_ADDRESSES.UBTC);
  });

  it('auto-pushes team fees on v5 above 0.05 HYPE with gas <= 5%, isolates reverts, and skips when unsupported', async () => {
    const TREASURY = getAddress('0x2222222222222222222222222222222222222222');
    const MARKETING = getAddress('0x3333333333333333333333333333333333333333');
    const REJECTING = getAddress('0x4444444444444444444444444444444444444444');
    const BELOW_MIN = getAddress('0x5555555555555555555555555555555555555555');
    const KNTQ = ELYSIUM_ADDRESSES.KNTQ;
    const minPush = parseEther('0.05');

    const getTeamClaimable = vi.fn((account: string, asset: string) => {
      if (account === TREASURY && asset === zeroAddress) return Promise.resolve(parseEther('0.05')); // exact min HYPE -> push
      if (account === MARKETING && asset === KNTQ) return Promise.resolve(parseEther('20')); // worth 0.08 HYPE -> push
      if (account === REJECTING && asset === zeroAddress) return Promise.resolve(parseEther('1')); // reverts -> isolated
      if (account === BELOW_MIN && asset === zeroAddress) return Promise.resolve(parseEther('0.049')); // below 0.05 -> skip
      return Promise.resolve(0n);
    });
    const sendPushTeamFees = vi.fn((account: string) => {
      if (account === REJECTING) return Promise.reject(new Error('NativeTransferFailed'));
      return Promise.resolve(TX_HASH);
    });

    const gw = makeHookGateway({
      getTeamClaimable,
      quoteSafeAssetValueHype: vi.fn((asset: string) =>
        Promise.resolve(asset === KNTQ ? parseEther('0.08') : 0n),
      ),
      getGasPrice: vi.fn(() => Promise.resolve(1_000_000_000n)), // 1 gwei -> 90k gas = 0.00009 HYPE << 5%
      estimatePushTeamFeesGas: vi.fn(() => Promise.resolve(90_000n)),
      sendPushTeamFees,
    });

    // 1. Unsupported deployment (gen-a / gen-b): zero calls to teamClaimable or pushTeamFees
    const legacyReports = await runHookLoop({
      gateway: gw,
      quoteAssets: [],
      arenaEpochs: [],
      poolIds: [],
      referralTargets: [],
      buybackCandidates: [],
      teamFeePushTargets: [
        { account: TREASURY, asset: zeroAddress },
        { account: MARKETING, asset: KNTQ },
      ],
      supportsAutoPushTeamFees: false,
      minPushHypeWei: minPush,
      minFlushWei: parseEther('0.001'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
    });
    expect(legacyReports).toEqual([]);
    expect(getTeamClaimable).not.toHaveBeenCalled();
    expect(sendPushTeamFees).not.toHaveBeenCalled();

    // 2. v5 deployment: pushes eligible HYPE + KNTQ, skips below threshold, isolates rejecting recipient
    const v5Reports = await runHookLoop({
      gateway: gw,
      quoteAssets: [],
      arenaEpochs: [],
      poolIds: [],
      referralTargets: [],
      buybackCandidates: [],
      teamFeePushTargets: [
        { account: REJECTING, asset: zeroAddress },
        { account: BELOW_MIN, asset: zeroAddress },
        { account: TREASURY, asset: zeroAddress },
        { account: MARKETING, asset: KNTQ },
      ],
      supportsAutoPushTeamFees: true,
      minPushHypeWei: minPush,
      minFlushWei: parseEther('0.001'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
    });
    const pushReports = v5Reports.filter((r) => r.kind === 'push_team_fees');
    expect(pushReports.map((r) => `${r.target}:${r.status}:${r.reason ?? ''}`)).toEqual([
      `${REJECTING}:${zeroAddress}:failed:NativeTransferFailed`,
      `${BELOW_MIN}:${zeroAddress}:skipped:below_threshold`,
      `${TREASURY}:${zeroAddress}:executed:`,
      `${MARKETING}:${KNTQ}:executed:`,
    ]);
    expect(sendPushTeamFees).toHaveBeenCalledWith(TREASURY, zeroAddress);
    expect(sendPushTeamFees).toHaveBeenCalledWith(MARKETING, KNTQ);
    expect(sendPushTeamFees).not.toHaveBeenCalledWith(BELOW_MIN, zeroAddress);

    // 3. Skips when estimated gas exceeds 5% of balance value
    const highGasGw = makeHookGateway({
      getTeamClaimable: vi.fn(() => Promise.resolve(parseEther('0.05'))),
      // 0.05 HYPE * 5% = 0.0025 HYPE; 100_000 gas * 30_000 gwei = 0.003 HYPE > 5%
      getGasPrice: vi.fn(() => Promise.resolve(30_000_000_000n)),
      estimatePushTeamFeesGas: vi.fn(() => Promise.resolve(100_000n)),
      sendPushTeamFees: vi.fn(() => Promise.resolve(TX_HASH)),
    });
    const highGasReports = await runHookLoop({
      gateway: highGasGw,
      quoteAssets: [],
      arenaEpochs: [],
      poolIds: [],
      referralTargets: [],
      buybackCandidates: [],
      teamFeePushTargets: [{ account: TREASURY, asset: zeroAddress }],
      supportsAutoPushTeamFees: true,
      minPushHypeWei: minPush,
      minFlushWei: parseEther('0.001'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
    });
    expect(highGasReports).toEqual([
      {
        kind: 'push_team_fees',
        target: `${TREASURY}:${zeroAddress}`,
        status: 'skipped',
        amount: parseEther('0.05'),
        reason: 'gas_too_high',
      },
    ]);
    expect(highGasGw.sendPushTeamFees).not.toHaveBeenCalled();
  });

  it('batches read-only pre-checks concurrently in chunks across hook, dividend, arenaAsset, and filler loops while isolating errors and keeping writes sequential', async () => {
    const now = 1_700_000_500;
    const delayTick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

    // 1. hookLoop: parallel creator reads across pools, one failing read isolated, writes strictly sequential
    let hookInFlightReads = 0;
    let hookMaxParallelReads = 0;
    let hookInFlightWrites = 0;
    let hookMaxParallelWrites = 0;
    const pools = [`0x${'01'.repeat(32)}` as Hex, `0x${'02'.repeat(32)}` as Hex, `0x${'03'.repeat(32)}` as Hex];
    const hookGw = makeHookGateway({
      getPendingPoolCreatorFees: vi.fn(async (poolId: Hex) => {
        hookInFlightReads += 1;
        hookMaxParallelReads = Math.max(hookMaxParallelReads, hookInFlightReads);
        await delayTick();
        hookInFlightReads -= 1;
        if (poolId === pools[1]) throw new Error('rpc glitch');
        return parseEther('0.5');
      }),
      sendFlushPoolCreatorFees: vi.fn(async () => {
        hookInFlightWrites += 1;
        hookMaxParallelWrites = Math.max(hookMaxParallelWrites, hookInFlightWrites);
        await delayTick();
        hookInFlightWrites -= 1;
        return TX_HASH;
      }),
    });

    const hookReports = await runHookLoop({
      gateway: hookGw,
      quoteAssets: [],
      arenaEpochs: [],
      poolIds: pools,
      referralTargets: [],
      buybackCandidates: [],
      minFlushWei: parseEther('0.001'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });

    expect(hookMaxParallelReads).toBe(3);
    expect(hookMaxParallelWrites).toBe(1);
    expect(hookReports.map((r) => r.status)).toEqual(['executed', 'failed', 'executed']);

    // 2. dividendLoop: parallel getTokenState reads across candidate tokens
    let divInFlight = 0;
    let divMaxParallel = 0;
    const tokB = getAddress('0x200000000000000000000000000000000000901d');
    const tokC = getAddress('0x300000000000000000000000000000000000901d');
    const divReports = await runDividendLoop({
      gateway: {
        getTokenState: vi.fn(async (token) => {
          divInFlight += 1;
          divMaxParallel = Math.max(divMaxParallel, divInFlight);
          await delayTick();
          divInFlight -= 1;
          if (token === tokB) throw new Error('state read failed');
          return null;
        }),
        getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
        getFillerQuoteState: vi.fn(() => Promise.resolve(null)),
        quoteDexSwap: vi.fn(() => Promise.resolve(0n)),
        sendConvertAndDistribute: vi.fn(() => Promise.resolve(TX_HASH)),
        sendEmergencyConvertWithTwap: vi.fn(() => Promise.resolve(TX_HASH)),
      },
      candidateTokens: [TOK_A, tokB, tokC],
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: true,
      now: () => now,
    });
    expect(divMaxParallel).toBe(3);
    expect(divReports.map((r) => r.action)).toEqual(['skipped_unregistered', 'failed', 'skipped_unregistered']);

    // 3. arenaAssetLoop: parallel getPendingWinnerBuybackHype reads across candidates
    let winnerInFlight = 0;
    let winnerMaxParallel = 0;
    await runArenaAssetLoop({
      gateway: {
        getPendingHookArenaAssetPot: vi.fn(() => Promise.resolve(0n)),
        getPendingArenaAssetPot: vi.fn(() => Promise.resolve(0n)),
        getArenaAssetConfig: vi.fn(() => Promise.resolve({ minBatchHype: 1n, maxGasShareBps: 500, maxImpactBps: 100 })),
        getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
        quoteSafeAssetToHypeMinOut: vi.fn(() => Promise.resolve({ safeMinHypeOut: 0n, spotHypeOut: 0n })),
        quoteErc20ToHypeOut: vi.fn(() => Promise.resolve(0n)),
        getGasPrice: vi.fn(() => Promise.resolve(1n)),
        simulateConvertAssetToHype: vi.fn(() => Promise.resolve(undefined)),
        sendFlushArenaAssetPot: vi.fn(() => Promise.resolve(TX_HASH)),
        sendConvertAssetToHype: vi.fn(() => Promise.resolve({ txHash: TX_HASH, hypeOut: 0n, gasUsed: 0n })),
        getPendingWinnerBuybackHype: vi.fn(async () => {
          winnerInFlight += 1;
          winnerMaxParallel = Math.max(winnerMaxParallel, winnerInFlight);
          await delayTick();
          winnerInFlight -= 1;
          return 0n;
        }),
        getTokenQuoteAsset: vi.fn(() => Promise.resolve(zeroAddress)),
        quoteHypeToErc20Out: vi.fn(() => Promise.resolve(0n)),
        sendDispatchWinnerBuyback: vi.fn(() => Promise.resolve(TX_HASH)),
      },
      erc20QuoteAssets: [],
      winnerCandidates: [TOK_A, tokB, tokC],
      txDeadlineSeconds: 120,
      dryRun: true,
      now: () => now,
    });
    expect(winnerMaxParallel).toBe(3);

    // 4. fillerLoop: parallel getInventoryBalance reads across filler assets
    let fillerInFlight = 0;
    let fillerMaxParallel = 0;
    await runFillerRateLoop({
      gateway: {
        getV4SqrtPriceX96: vi.fn(() => Promise.resolve(0n)),
        getInventoryBalance: vi.fn(async () => {
          fillerInFlight += 1;
          fillerMaxParallel = Math.max(fillerMaxParallel, fillerInFlight);
          await delayTick();
          fillerInFlight -= 1;
          return 0n;
        }),
        getRateBounds: vi.fn(() => Promise.resolve({ minRateE18: 0n, maxRateE18: 0n })),
        getRate: vi.fn(() => Promise.resolve({ rewardPerQuoteE18: 0n, updatedAt: 0, maxAge: 0, spreadBps: 0 })),
        getRecentFillsSummary: vi.fn(() => Promise.resolve(new Map())),
        sendSetRate: vi.fn(() => Promise.resolve(TX_HASH)),
      },
      assets: [
        {
          symbol: 'UBTC',
          address: ELYSIUM_ADDRESSES.UBTC,
          decimals: 8,
          isMainAsset: false,
          v4Quote: ELYSIUM_ADDRESSES.USDC,
          v4PoolId: V4_HYPE_USDC_POOL_ID,
        },
        {
          symbol: 'kHYPE',
          address: ELYSIUM_ADDRESSES.KHYPE,
          decimals: 18,
          isMainAsset: false,
          v4Quote: ELYSIUM_ADDRESSES.WHYPE,
          v4PoolId: V4_HYPE_USDC_POOL_ID,
        },
      ],
      dryRun: true,
      now: () => now,
      logger: { warn: vi.fn(), info: vi.fn() },
    });
    expect(fillerMaxParallel).toBe(2);
  });
});
