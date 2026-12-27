import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { type Address, type Hex, getAddress, parseEther } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import {
  type ArenaAssetLoopGateway,
  type ArenaAssetSkipTrackerEntry,
  DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS,
  checkCollarEdgeProximity,
  runArenaAssetLoop,
} from '../arenaAssetLoop.js';
import {
  KeeperRunner,
  PRE_EPOCH_END_SWEEP_WINDOW_SECONDS,
  isPreEpochEndSweepWindow,
} from '../runner.js';
import { type BuybackLoopGateway, runBuybackLoop } from '../buybackLoop.js';
import { LowGasAlerter } from '../alerts.js';
import { runKeeperStartupSelfCheck } from '../index.js';

const KNTQ = ELYSIUM_ADDRESSES.KNTQ;
const USDC = ELYSIUM_ADDRESSES.USDC;
const POUR_TOKEN: Address = '0x111111111111111111111111111111111111901D';
const TX_HASH: Hex = `0x${'ab'.repeat(32)}`;
const TX_HASH_2: Hex = `0x${'cd'.repeat(32)}`;

function createArenaAssetGateway(overrides: Partial<ArenaAssetLoopGateway> = {}): ArenaAssetLoopGateway {
  return {
    getPendingHookArenaAssetPot: vi.fn().mockResolvedValue(0n),
    getPendingArenaAssetPot: vi.fn().mockResolvedValue(parseEther('50')),
    getArenaAssetConfig: vi.fn().mockResolvedValue({
      minBatchHype: parseEther('0.05'),
      maxGasShareBps: 500,
      maxImpactBps: 100,
    }),
    getQuoteAssetConfig: vi.fn().mockResolvedValue({
      minConvertAmount: parseEther('30'),
      maxClipQuote: parseEther('10000'),
      cooldownSeconds: 300,
      maxImpactBps: 100,
    }),
    getPairRoute: vi.fn().mockResolvedValue({ venue: 2, maxClipQuote: parseEther('10000') }),
    quoteSafeAssetToHypeMinOut: vi.fn().mockResolvedValue({
      safeMinHypeOut: parseEther('0.14'),
      spotHypeOut: parseEther('0.16'),
    }),
    quoteErc20ToHypeOut: vi.fn().mockResolvedValue(parseEther('0.159')),
    getGasPrice: vi.fn().mockResolvedValue(500_000_000n), // 0.5 gwei
    estimateConvertAssetGas: vi.fn().mockResolvedValue(220_000n),
    simulateConvertAssetToHype: vi.fn().mockResolvedValue(undefined),
    sendFlushArenaAssetPot: vi.fn().mockResolvedValue(TX_HASH_2),
    sendConvertAssetToHype: vi.fn().mockResolvedValue({
      txHash: TX_HASH,
      hypeOut: parseEther('0.1592'),
      gasUsed: 210_000n,
    }),
    ...overrides,
  };
}

describe('runArenaAssetLoop (non-HYPE Arena batch conversion)', () => {
  it('flushes deferred LaunchHook Arena asset pots, simulates via eth_call, converts, and logs details', async () => {
    const gateway = createArenaAssetGateway({
      getPendingHookArenaAssetPot: vi.fn().mockResolvedValue(parseEther('10')),
    });
    const infoLogs: string[] = [];
    const logger = { info: (m: string) => infoLogs.push(m), warn: vi.fn() };

    const reports = await runArenaAssetLoop({
      gateway,
      erc20QuoteAssets: [KNTQ],
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => 1_700_000_000,
      logger,
    });

    expect(reports).toHaveLength(2);
    expect(reports[0]?.kind).toBe('flush_arena_asset');
    expect(reports[0]?.status).toBe('executed');
    expect(reports[1]?.kind).toBe('convert_arena_asset');
    expect(reports[1]?.status).toBe('executed');
    expect(reports[1]?.txHash).toBe(TX_HASH);
    expect(gateway.simulateConvertAssetToHype).toHaveBeenCalledTimes(1);
    expect(gateway.sendConvertAssetToHype).toHaveBeenCalledTimes(1);
    expect(infoLogs.some((line) => line.includes('[keeper][arena] converted') && line.includes('minOut='))).toBe(
      true,
    );
  });

  it('skips below minBatchHype without sending any transaction or firing stall alerts', async () => {
    const gateway = createArenaAssetGateway({
      quoteSafeAssetToHypeMinOut: vi.fn().mockResolvedValue({
        safeMinHypeOut: parseEther('0.035'),
        spotHypeOut: parseEther('0.04'), // < 0.05 HYPE
      }),
    });
    const onAlert = vi.fn();

    const reports = await runArenaAssetLoop({
      gateway,
      erc20QuoteAssets: [KNTQ],
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => 1_700_000_000,
      onAlert,
    });

    expect(reports).toHaveLength(1);
    expect(reports[0]?.status).toBe('skipped_below_minimum');
    expect(gateway.sendConvertAssetToHype).not.toHaveBeenCalled();
    expect(onAlert).not.toHaveBeenCalled();
  });

  it('skips when estimated gas exceeds 5% of batch value and sends zero tx', async () => {
    const gateway = createArenaAssetGateway({
      // 250,000 gas * 50 gwei = 0.0125 HYPE > 5% of 0.16 HYPE (0.008 HYPE)
      getGasPrice: vi.fn().mockResolvedValue(50_000_000_000n),
      estimateConvertAssetGas: vi.fn().mockResolvedValue(250_000n),
    });

    const reports = await runArenaAssetLoop({
      gateway,
      erc20QuoteAssets: [KNTQ],
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => 1_700_000_000,
    });

    expect(reports[0]?.status).toBe('skipped_gas_too_high');
    expect(gateway.simulateConvertAssetToHype).not.toHaveBeenCalled();
    expect(gateway.sendConvertAssetToHype).not.toHaveBeenCalled();
  });

  it('skips when no safe price exists and sends zero tx', async () => {
    const gateway = createArenaAssetGateway({
      quoteSafeAssetToHypeMinOut: vi.fn().mockRejectedValue(new Error('EmergencyFallbackUnavailable')),
    });

    const reports = await runArenaAssetLoop({
      gateway,
      erc20QuoteAssets: [USDC],
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => 1_700_000_000,
    });

    expect(reports[0]?.status).toBe('skipped_no_safe_price');
    expect(gateway.sendConvertAssetToHype).not.toHaveBeenCalled();
  });

  it('skips when eth_call simulation fails and costs zero gas', async () => {
    const gateway = createArenaAssetGateway({
      simulateConvertAssetToHype: vi.fn().mockRejectedValue(new Error('SlippageExceeded')),
    });

    const reports = await runArenaAssetLoop({
      gateway,
      erc20QuoteAssets: [KNTQ],
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => 1_700_000_000,
    });

    expect(reports[0]?.status).toBe('skipped_simulation_failed');
    expect(gateway.sendConvertAssetToHype).not.toHaveBeenCalled();
  });

  it('logs [ALERT][arena] and calls onAlert after 48h continuous skip above min, then resolves once converted', async () => {
    const skipTracker = new Map<Address, ArenaAssetSkipTrackerEntry>();
    const warnLogs: string[] = [];
    const logger = { info: vi.fn(), warn: (m: string) => warnLogs.push(m) };
    const onAlert = vi.fn().mockResolvedValue(undefined);
    const onResolveAlert = vi.fn().mockResolvedValue(undefined);

    const highGasGateway = createArenaAssetGateway({
      getGasPrice: vi.fn().mockResolvedValue(80_000_000_000n),
      estimateConvertAssetGas: vi.fn().mockResolvedValue(250_000n),
    });

    // Tick 1 at t = 1000: records skip start, does not alert yet
    await runArenaAssetLoop({
      gateway: highGasGateway,
      erc20QuoteAssets: [KNTQ],
      txDeadlineSeconds: 120,
      dryRun: false,
      skipTracker,
      now: () => 1_000,
      logger,
      onAlert,
      onResolveAlert,
    });
    expect(onAlert).not.toHaveBeenCalled();

    // Tick 2 at t = 1000 + 48h: fires [ALERT][arena] with exact reason "gas too high"
    await runArenaAssetLoop({
      gateway: highGasGateway,
      erc20QuoteAssets: [KNTQ],
      txDeadlineSeconds: 120,
      dryRun: false,
      skipTracker,
      now: () => 1_000 + DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS,
      logger,
      onAlert,
      onResolveAlert,
    });
    expect(onAlert).toHaveBeenCalledTimes(1);
    expect(warnLogs.some((m) => m.includes('[ALERT][arena]') && m.includes('gas too high'))).toBe(true);

    // Tick 3: gas normalizes -> converts and resolves stall alert once
    const okGateway = createArenaAssetGateway();
    const res = await runArenaAssetLoop({
      gateway: okGateway,
      erc20QuoteAssets: [KNTQ],
      txDeadlineSeconds: 120,
      dryRun: false,
      skipTracker,
      now: () => 1_000 + DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS + 60,
      logger,
      onAlert,
      onResolveAlert,
    });
    expect(res[0]?.status).toBe('executed');
    expect(onResolveAlert).toHaveBeenCalledTimes(1);
  });

  it('fires 48h [ALERT][arena] when winner buyback dispatch stalls and resolves once dispatched (M-1)', async () => {
    const winnerSkipTracker = new Map<Address, ArenaAssetSkipTrackerEntry>();
    const onAlert = vi.fn().mockResolvedValue(undefined);
    const onResolveAlert = vi.fn().mockResolvedValue(undefined);
    const warnLogs: string[] = [];
    const logger = { info: vi.fn(), warn: (m: string) => warnLogs.push(m) };

    const stalledGateway = createArenaAssetGateway({
      getPendingArenaAssetPot: vi.fn().mockResolvedValue(0n),
      getPendingWinnerBuybackHype: vi.fn().mockResolvedValue(parseEther('1')),
      getTokenQuoteAsset: vi.fn().mockResolvedValue(KNTQ),
      quoteSafeHypeToAssetMinOut: vi.fn().mockRejectedValue(new Error('EmergencyFallbackUnavailable')),
      quoteHypeToErc20Out: vi.fn().mockResolvedValue(parseEther('300')),
      sendDispatchWinnerBuyback: vi.fn().mockResolvedValue(TX_HASH),
    });

    await runArenaAssetLoop({
      gateway: stalledGateway,
      erc20QuoteAssets: [KNTQ],
      winnerCandidates: [POUR_TOKEN],
      txDeadlineSeconds: 120,
      dryRun: false,
      winnerSkipTracker,
      now: () => 2_000,
      logger,
      onAlert,
      onResolveAlert,
    });
    expect(onAlert).not.toHaveBeenCalled();

    await runArenaAssetLoop({
      gateway: stalledGateway,
      erc20QuoteAssets: [KNTQ],
      winnerCandidates: [POUR_TOKEN],
      txDeadlineSeconds: 120,
      dryRun: false,
      winnerSkipTracker,
      now: () => 2_000 + DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS,
      logger,
      onAlert,
      onResolveAlert,
    });
    expect(onAlert).toHaveBeenCalledTimes(1);
    expect(warnLogs.some((m) => m.includes('[ALERT][arena]') && m.includes('winner buyback'))).toBe(true);

    const healthyGateway = createArenaAssetGateway({
      getPendingArenaAssetPot: vi.fn().mockResolvedValue(0n),
      getPendingWinnerBuybackHype: vi.fn().mockResolvedValue(parseEther('1')),
      getTokenQuoteAsset: vi.fn().mockResolvedValue(KNTQ),
      quoteSafeHypeToAssetMinOut: vi.fn().mockResolvedValue({
        safeMinAssetOut: parseEther('295'),
        spotAssetOut: parseEther('300'),
      }),
      quoteHypeToErc20Out: vi.fn().mockResolvedValue(parseEther('300')),
      simulateDispatchWinnerBuyback: vi.fn().mockResolvedValue(undefined),
      sendDispatchWinnerBuyback: vi.fn().mockResolvedValue(TX_HASH),
    });

    const okRes = await runArenaAssetLoop({
      gateway: healthyGateway,
      erc20QuoteAssets: [KNTQ],
      winnerCandidates: [POUR_TOKEN],
      txDeadlineSeconds: 120,
      dryRun: false,
      winnerSkipTracker,
      now: () => 2_000 + DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS + 60,
      logger,
      onAlert,
      onResolveAlert,
    });
    expect(okRes.some((r) => r.kind === 'dispatch_winner_buyback' && r.status === 'executed')).toBe(true);
    expect(onResolveAlert).toHaveBeenCalledTimes(1);
  });

  it('alerts [ALERT][price] when spot is within 5% of collar edge and resolves once centered (M-4)', async () => {
    const activeAlerts = new Set<Address>();
    const onAlert = vi.fn().mockResolvedValue(undefined);
    const onResolveAlert = vi.fn().mockResolvedValue(undefined);
    const warnLogs: string[] = [];
    const logger = { info: vi.fn(), warn: (m: string) => warnLogs.push(m) };

    const nearEdgeGateway = createArenaAssetGateway({
      getCollarBounds: vi.fn().mockResolvedValue({
        minRateE18: parseEther('200'),
        maxRateE18: parseEther('400'),
      }),
      // 208 <= 200 * 1.05 (210) -> within 5% of lower edge!
      quoteSafeHypeToAssetMinOut: vi.fn().mockResolvedValue({
        safeMinAssetOut: parseEther('205'),
        spotAssetOut: parseEther('208'),
      }),
    });

    await checkCollarEdgeProximity({
      gateway: nearEdgeGateway,
      assets: [KNTQ],
      activeAlerts,
      dryRun: false,
      logger,
      onAlert,
      onResolveAlert,
    });
    expect(onAlert).toHaveBeenCalledTimes(1);
    expect(warnLogs.some((m) => m.includes('[ALERT][price]') && m.includes('lower collar edge'))).toBe(true);
    expect(activeAlerts.has(KNTQ)).toBe(true);

    const centeredGateway = createArenaAssetGateway({
      getCollarBounds: vi.fn().mockResolvedValue({
        minRateE18: parseEther('200'),
        maxRateE18: parseEther('400'),
      }),
      // 300 is safely inside (210, 380)
      quoteSafeHypeToAssetMinOut: vi.fn().mockResolvedValue({
        safeMinAssetOut: parseEther('297'),
        spotAssetOut: parseEther('300'),
      }),
    });

    await checkCollarEdgeProximity({
      gateway: centeredGateway,
      assets: [KNTQ],
      activeAlerts,
      dryRun: false,
      logger,
      onAlert,
      onResolveAlert,
    });
    expect(onResolveAlert).toHaveBeenCalledTimes(1);
    expect(activeAlerts.has(KNTQ)).toBe(false);
  });

  it('runs pre-epoch-end Arena asset sweep before UTC midnight and defers it during challenge window (M-3)', async () => {
    const epochDay = 20_000;
    const epochEnd = (epochDay + 1) * 86_400;
    expect(isPreEpochEndSweepWindow(epochEnd - PRE_EPOCH_END_SWEEP_WINDOW_SECONDS)).toBe(true);
    expect(isPreEpochEndSweepWindow(epochEnd - 60)).toBe(true);
    expect(isPreEpochEndSweepWindow(epochEnd - 600)).toBe(false);
    expect(isPreEpochEndSweepWindow(epochEnd + 10)).toBe(false);

    const callOrder: string[] = [];
    const alerter = new LowGasAlerter({
      chainId: 99901,
      thresholdWei: parseEther('0.25'),
      cooldownMs: 60_000,
      telegramBotToken: null,
      telegramChatId: null,
      dryRun: true,
    });

    const mkRunner = (nowSec: number) =>
      new KeeperRunner({
        keeperAddress: null,
        getKeeperBalance: vi.fn().mockResolvedValue(parseEther('1')),
        lowGasAlerter: alerter,
        targetsProvider: {
          getTargets: vi.fn().mockResolvedValue({
            quoteAssets: [],
            erc20QuoteAssets: [KNTQ],
            arenaEpochs: [BigInt(epochDay)],
            poolIds: [],
            referralTargets: [],
            dividendTokens: [],
            buybackCandidates: [],
            arenaCandidateTokens: [],
            arenaCandidateReferrers: [],
          }),
        },
        hookGateway: {
          getPendingProtocolFees: vi.fn(),
          getPendingArenaPot: vi.fn(),
          getPendingPoolCreatorFees: vi.fn(),
          getPendingReferralFees: vi.fn(),
          getTokenBuybackState: vi.fn(),
          getQuoteAssetConfig: vi.fn(),
          quoteTokenBuybackOut: vi.fn(),
          sendFlushProtocolFees: vi.fn(),
          sendFlushArenaPot: vi.fn(),
          sendFlushPoolCreatorFees: vi.fn(),
          sendFlushReferralFees: vi.fn(),
          sendExecuteTokenBuybackBurn: vi.fn(),
        },
        dividendGateway: {
          getTokenState: vi.fn(),
          getQuoteAssetConfig: vi.fn(),
          getPairRoute: vi.fn(),
          getFillerQuoteState: vi.fn(),
          quoteDexSwap: vi.fn(),
          sendConvertAndDistribute: vi.fn(),
          sendEmergencyConvertWithTwap: vi.fn(),
        },
        arenaGateway: {
          getEpochState: vi.fn().mockImplementation(() => {
            callOrder.push('arenaLoop');
            return Promise.resolve({
              finalized: false,
              potHype: parseEther('1'),
              leadingToken: '0x0000000000000000000000000000000000000000',
              leadingTokenScore: 0n,
              topReferrers: [
                '0x0000000000000000000000000000000000000000',
                '0x0000000000000000000000000000000000000000',
                '0x0000000000000000000000000000000000000000',
                '0x0000000000000000000000000000000000000000',
                '0x0000000000000000000000000000000000000000',
              ] as const,
              pendingHookArenaPot: 0n,
            });
          }),
          getTokenScore: vi.fn().mockResolvedValue(0n),
          getReferrerScore: vi.fn().mockResolvedValue(0n),
          sendFlushArenaPot: vi.fn(),
          sendProposeTokenWinner: vi.fn(),
          sendProposeTopReferrer: vi.fn(),
          sendFinalizeEpoch: vi.fn(),
        },
        arenaAssetGateway: createArenaAssetGateway({
          getPendingHookArenaAssetPot: vi.fn().mockImplementation(() => {
            callOrder.push('arenaAssetLoop');
            return Promise.resolve(0n);
          }),
          getPendingArenaAssetPot: vi.fn().mockResolvedValue(0n),
        }),
        buybackGateway: {
          getVaultState: vi.fn().mockResolvedValue({
            configLocked: false,
            pourToken: '0x0000000000000000000000000000000000000000',
            pourPoolId: `0x${'00'.repeat(32)}` as Hex,
            pendingHype: 0n,
            maxClipHype: 0n,
            cooldownSeconds: 300,
            lastBurnAt: 0,
            whype: ELYSIUM_ADDRESSES.WHYPE,
          }),
          getPendingErc20State: vi.fn().mockResolvedValue({ pending: 0n, lastConvertAt: 0 }),
          getQuoteAssetConfig: vi.fn().mockResolvedValue(null),
          quoteErc20ToHypeOut: vi.fn().mockResolvedValue(0n),
          quoteHypeToPourOut: vi.fn().mockResolvedValue(0n),
          sendConvertErc20ToHype: vi.fn(),
          sendExecuteBuybackBurn: vi.fn(),
        },
        loopIntervalMs: 15_000,
        minFlushWei: 1n,
        minBurnHypeWei: parseEther('1'),
        slippageBps: 100,
        txDeadlineSeconds: 120,
        dryRun: true,
        now: () => nowSec,
      });

    // 1. Pre-epoch-end window (120s before UTC midnight): arenaAssetLoop runs BEFORE arenaLoop
    callOrder.length = 0;
    await mkRunner(epochEnd - 120).runOnce();
    expect(callOrder[0]).toBe('arenaAssetLoop');

    // 2. Active 15-minute challenge window (120s after UTC midnight): arenaLoop runs, arenaAssetLoop deferred
    callOrder.length = 0;
    await mkRunner(epochEnd + 120).runOnce();
    expect(callOrder).toEqual(['arenaLoop']);
  });

  it('checks non-HYPE winner buybacks past UTC midnight even when winner is no longer in previous-epoch arenaCandidateTokens', async () => {
    const epochDay = 20_005;
    const afterChallengeWindow = (epochDay + 1) * 86_400 + 3_600; // 1h past UTC midnight
    const DELAYED_WINNER = getAddress('0x222222222222222222222222222222222222901d');
    const HYPE_ONLY_TOKEN = getAddress('0x333333333333333333333333333333333333901d');

    const checkedWinners: Address[] = [];
    const sendDispatchWinnerBuyback = vi.fn().mockResolvedValue(TX_HASH);
    const alerter = new LowGasAlerter({
      chainId: 99901,
      dryRun: true,
    });

    const runner = new KeeperRunner({
      keeperAddress: null,
      getKeeperBalance: vi.fn().mockResolvedValue(parseEther('1')),
      lowGasAlerter: alerter,
      targetsProvider: {
        getTargets: vi.fn().mockResolvedValue({
          quoteAssets: [],
          erc20QuoteAssets: [KNTQ],
          arenaEpochs: [BigInt(epochDay)],
          poolIds: [],
          referralTargets: [],
          dividendTokens: [],
          // Winner dropped out of currentEpoch-1 daily_arena_entries, but remains in launched non-HYPE tokens
          buybackCandidates: [
            { token: HYPE_ONLY_TOKEN, quoteAsset: '0x0000000000000000000000000000000000000000' },
            { token: DELAYED_WINNER, quoteAsset: KNTQ },
          ],
          arenaCandidateTokens: [],
          arenaCandidateReferrers: [],
        }),
      },
      hookGateway: {
        getPendingProtocolFees: vi.fn().mockResolvedValue({ pour: 0n, treasury: 0n }),
        getPendingArenaPot: vi.fn().mockResolvedValue(0n),
        getPendingPoolCreatorFees: vi.fn().mockResolvedValue(0n),
        getPendingReferralFees: vi.fn().mockResolvedValue(0n),
        getTokenBuybackState: vi.fn().mockResolvedValue({ pending: 0n, lastBuybackAt: 0 }),
        getQuoteAssetConfig: vi.fn().mockResolvedValue(null),
        quoteTokenBuybackOut: vi.fn().mockResolvedValue(0n),
        sendFlushProtocolFees: vi.fn(),
        sendFlushArenaPot: vi.fn(),
        sendFlushPoolCreatorFees: vi.fn(),
        sendFlushReferralFees: vi.fn(),
        sendExecuteTokenBuybackBurn: vi.fn(),
      },
      dividendGateway: {
        getTokenState: vi.fn().mockResolvedValue(null),
        getQuoteAssetConfig: vi.fn().mockResolvedValue(null),
        getPairRoute: vi.fn().mockResolvedValue(null),
        getFillerQuoteState: vi.fn().mockResolvedValue(null),
        quoteDexSwap: vi.fn().mockResolvedValue(0n),
        sendConvertAndDistribute: vi.fn(),
        sendEmergencyConvertWithTwap: vi.fn(),
      },
      arenaGateway: {
        getEpochState: vi.fn().mockResolvedValue({
          epoch: BigInt(epochDay),
          finalized: true,
          potHype: 0n,
          leadingToken: '0x0000000000000000000000000000000000000000',
          leadingTokenScore: 0n,
          topReferrers: [],
          pendingHookArenaPot: 0n,
        }),
        getTokenScore: vi.fn().mockResolvedValue(0n),
        getReferrerScore: vi.fn().mockResolvedValue(0n),
        sendFlushArenaPot: vi.fn(),
        sendProposeTokenWinner: vi.fn(),
        sendProposeTopReferrer: vi.fn(),
        sendFinalizeEpoch: vi.fn(),
      },
      arenaAssetGateway: createArenaAssetGateway({
        getPendingArenaAssetPot: vi.fn().mockResolvedValue(0n),
        getPendingWinnerBuybackHype: vi.fn().mockImplementation((winner: Address) => {
          checkedWinners.push(winner);
          return Promise.resolve(winner.toLowerCase() === DELAYED_WINNER.toLowerCase() ? parseEther('1') : 0n);
        }),
        getTokenQuoteAsset: vi.fn().mockResolvedValue(KNTQ),
        quoteSafeHypeToAssetMinOut: vi.fn().mockResolvedValue({
          safeMinAssetOut: parseEther('295'),
          spotAssetOut: parseEther('300'),
        }),
        quoteHypeToErc20Out: vi.fn().mockResolvedValue(parseEther('300')),
        simulateDispatchWinnerBuyback: vi.fn().mockResolvedValue(undefined),
        sendDispatchWinnerBuyback,
      }),
      buybackGateway: {
        getVaultState: vi.fn().mockResolvedValue({
          configLocked: false,
          pourToken: '0x0000000000000000000000000000000000000000',
          pourPoolId: `0x${'00'.repeat(32)}` as Hex,
          pendingHype: 0n,
          maxClipHype: 0n,
          cooldownSeconds: 300,
          lastBurnAt: 0,
          whype: ELYSIUM_ADDRESSES.WHYPE,
        }),
        getPendingErc20State: vi.fn().mockResolvedValue({ pending: 0n, lastConvertAt: 0 }),
        getQuoteAssetConfig: vi.fn().mockResolvedValue(null),
        quoteErc20ToHypeOut: vi.fn().mockResolvedValue(0n),
        quoteHypeToPourOut: vi.fn().mockResolvedValue(0n),
        sendConvertErc20ToHype: vi.fn(),
        sendExecuteBuybackBurn: vi.fn(),
      },
      loopIntervalMs: 15_000,
      minFlushWei: 1n,
      minBurnHypeWei: parseEther('1'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => afterChallengeWindow,
    });

    const report = await runner.runOnce();
    expect(checkedWinners).toEqual([DELAYED_WINNER]);
    expect(sendDispatchWinnerBuyback).toHaveBeenCalledTimes(1);
    expect(sendDispatchWinnerBuyback).toHaveBeenCalledWith(expect.objectContaining({ winner: DELAYED_WINNER }));
    expect(
      report.arenaAssetActions.some((a) => a.kind === 'dispatch_winner_buyback' && a.status === 'executed'),
    ).toBe(true);
  });
});

describe('runBuybackLoop with KNTQ-quoted $POUR pool', () => {
  it('keeps KNTQ out of convertErc20ToHype, converts HYPE -> KNTQ, and burns $POUR directly with KNTQ', async () => {
    const sendConvertErc20ToHype = vi.fn().mockResolvedValue(TX_HASH);
    const sendConvertHypeToPourQuote = vi.fn().mockResolvedValue(TX_HASH_2);
    const sendExecuteBuybackBurn = vi.fn().mockResolvedValue(TX_HASH);

    const gateway: BuybackLoopGateway = {
      getVaultState: vi.fn().mockResolvedValue({
        configLocked: true,
        pourToken: POUR_TOKEN,
        pourPoolId: `0x${'11'.repeat(32)}` as Hex,
        pourQuoteAsset: KNTQ,
        pendingHype: parseEther('1'),
        maxClipHype: parseEther('50'),
        cooldownSeconds: 300,
        lastBurnAt: 0,
        whype: ELYSIUM_ADDRESSES.WHYPE,
      }),
      getPendingErc20State: vi.fn().mockImplementation((asset: Address) => {
        if (asset.toLowerCase() === KNTQ.toLowerCase()) {
          return Promise.resolve({ pending: parseEther('500'), lastConvertAt: 0 });
        }
        return Promise.resolve({ pending: 0n, lastConvertAt: 0 });
      }),
      getQuoteAssetConfig: vi.fn().mockResolvedValue({
        minConvertAmount: parseEther('30'),
        maxClipQuote: parseEther('10000'),
        cooldownSeconds: 300,
        maxImpactBps: 100,
      }),
      getPairRoute: vi.fn().mockResolvedValue({ venue: 2, maxClipQuote: parseEther('50') }),
      quoteErc20ToHypeOut: vi.fn().mockResolvedValue(parseEther('1')),
      quoteHypeToErc20Out: vi.fn().mockResolvedValue(parseEther('305')),
      quoteHypeToPourOut: vi.fn().mockResolvedValue(0n),
      quoteQuoteToPourOut: vi.fn().mockResolvedValue(parseEther('50000')),
      sendConvertErc20ToHype,
      sendConvertHypeToPourQuote,
      sendExecuteBuybackBurn,
    };

    const reports = await runBuybackLoop({
      gateway,
      erc20QuoteAssets: [KNTQ, USDC],
      minBurnHypeWei: parseEther('0.1'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => 1_700_000_000,
    });

    // KNTQ must NOT be round-tripped to HYPE
    expect(sendConvertErc20ToHype).not.toHaveBeenCalled();
    // Accrued HYPE converts to KNTQ
    expect(sendConvertHypeToPourQuote).toHaveBeenCalledTimes(1);
    // $POUR burns directly using KNTQ balance
    expect(sendExecuteBuybackBurn).toHaveBeenCalledTimes(1);
    expect(reports.some((r) => r.kind === 'convert_hype_to_pour_quote' && r.status === 'executed')).toBe(true);
    expect(reports.some((r) => r.kind === 'burn_pour' && r.status === 'executed')).toBe(true);
  });
});

describe('runKeeperStartupSelfCheck with pending non-HYPE Arena balances', () => {
  it('logs pendingArenaAssets in startup self-check summary', async () => {
    const infos: string[] = [];
    const alerter = new LowGasAlerter({
      chainId: 99901,
      thresholdWei: parseEther('0.25'),
      cooldownMs: 60_000,
      telegramBotToken: null,
      telegramChatId: null,
      dryRun: true,
    });

    const result = await runKeeperStartupSelfCheck({
      keeperAddress: '0x2222222222222222222222222222222222222222',
      dryRun: true,
      getKeeperBalance: () => Promise.resolve(parseEther('1')),
      lowGasAlerter: alerter,
      getLastProcessedBlock: () => Promise.resolve(28_086_546n),
      getPendingConversionsCount: () => Promise.resolve(2),
      getPendingArenaAssets: () => Promise.resolve([{ asset: KNTQ, pending: parseEther('42') }]),
      logger: { info: (m) => infos.push(m), warn: vi.fn() },
    });

    expect(result.pendingArenaAssets).toHaveLength(1);
    expect(infos[0]).toContain(`pendingArenaAssets=${KNTQ}:42000000000000000000`);
  });
});
