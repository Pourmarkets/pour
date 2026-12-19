import { describe, expect, it, vi } from 'vitest';
import { zeroAddress } from 'viem';
import { LowGasAlerter } from '../alerts.js';
import { KeeperRunner } from '../runner.js';

function createEmptyGateways() {
  return {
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
      getFillerQuoteState: vi.fn(),
      quoteDexSwap: vi.fn(),
      sendConvertAndDistribute: vi.fn(),
      sendEmergencyConvertWithTwap: vi.fn(),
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
    buybackGateway: {
      getVaultState: vi.fn().mockResolvedValue({
        configLocked: false,
        pourToken: zeroAddress,
        pourPoolId: '0x0000000000000000000000000000000000000000000000000000000000000000',
        pendingHype: 0n,
        maxClipHype: 10n ** 18n,
        cooldownSeconds: 300,
        lastBurnAt: 0,
        whype: zeroAddress,
      }),
      getPendingErc20State: vi.fn(),
      getQuoteAssetConfig: vi.fn(),
      quoteErc20ToHypeOut: vi.fn(),
      quoteHypeToPourOut: vi.fn(),
      sendConvertErc20ToHype: vi.fn(),
      sendExecuteBuybackBurn: vi.fn(),
    },
  };
}

describe('KeeperRunner chain timestamp resolution', () => {
  it('uses getChainTimestamp when provided so warped fork blocks align deadlines and epochs', async () => {
    const warpedTs = 1_900_000_000;
    const seenTargetsTs: number[] = [];
    const gateways = createEmptyGateways();

    const runner = new KeeperRunner({
      keeperAddress: null,
      getKeeperBalance: () => Promise.resolve(10n ** 18n),
      getChainTimestamp: () => Promise.resolve(warpedTs),
      now: () => 1_700_000_000,
      lowGasAlerter: new LowGasAlerter({
        chainId: 99901,
        thresholdWei: 10n ** 17n,
        cooldownMs: 60_000,
        telegramBotToken: null,
        telegramChatId: null,
        dryRun: true,
      }),
      targetsProvider: {
        getTargets(ts: number) { return new Promise((resolve) => { resolve((() => {
          seenTargetsTs.push(ts);
          return {
            quoteAssets: [],
            erc20QuoteAssets: [],
            arenaEpochs: [],
            poolIds: [],
            referralTargets: [],
            dividendTokens: [],
            buybackCandidates: [],
            arenaCandidateTokens: [],
            arenaCandidateReferrers: [],
          };
        })()); }); },
      },
      ...gateways,
      loopIntervalMs: 10_000,
      minFlushWei: 1n,
      minBurnHypeWei: 1n,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: true,
    });

    const report = await runner.runOnce();
    expect(report.startedAt).toBe(warpedTs);
    expect(seenTargetsTs).toEqual([warpedTs]);
  });

  it('falls back to local clock if getChainTimestamp rejects', async () => {
    const localTs = 1_700_000_123;
    const seenTargetsTs: number[] = [];
    const gateways = createEmptyGateways();

    const runner = new KeeperRunner({
      keeperAddress: null,
      getKeeperBalance: () => Promise.resolve(10n ** 18n),
      getChainTimestamp: () => Promise.reject(new Error('rpc timeout')),
      now: () => localTs,
      lowGasAlerter: new LowGasAlerter({
        chainId: 99901,
        thresholdWei: 10n ** 17n,
        cooldownMs: 60_000,
        telegramBotToken: null,
        telegramChatId: null,
        dryRun: true,
      }),
      targetsProvider: {
        getTargets(ts: number) { return new Promise((resolve) => { resolve((() => {
          seenTargetsTs.push(ts);
          return {
            quoteAssets: [],
            erc20QuoteAssets: [],
            arenaEpochs: [],
            poolIds: [],
            referralTargets: [],
            dividendTokens: [],
            buybackCandidates: [],
            arenaCandidateTokens: [],
            arenaCandidateReferrers: [],
          };
        })()); }); },
      },
      ...gateways,
      loopIntervalMs: 10_000,
      minFlushWei: 1n,
      minBurnHypeWei: 1n,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: true,
    });

    const report = await runner.runOnce();
    expect(report.startedAt).toBe(localTs);
    expect(seenTargetsTs).toEqual([localTs]);
  });

  it('advances dynamic tick clock using chainOffset instead of freezing loop deadlines at startedAt (BK-M1)', async () => {
    vi.useFakeTimers();
    try {
      const baseWallMs = 1_700_000_000_000;
      vi.setSystemTime(baseWallMs);
      const warpedChainTs = 1_900_000_000; // +200,000,000s offset
      const gateways = createEmptyGateways();

      const seenBuybackDeadlines: bigint[] = [];
      gateways.hookGateway.getPendingProtocolFees.mockImplementation(() => {
        // Simulate 45 seconds of tx work elapsing before buybackLoop executes
        vi.advanceTimersByTime(45_000);
        return Promise.resolve({ pour: 0n, treasury: 0n });
      });
      gateways.buybackGateway.getVaultState.mockResolvedValue({
        configLocked: true,
        pourToken: '0x900000000000000000000000000000000000901d',
        pourPoolId: `0x${'11'.repeat(32)}`,
        pendingHype: 2n * 10n ** 18n,
        maxClipHype: 10n ** 18n,
        cooldownSeconds: 60,
        lastBurnAt: 0,
        whype: zeroAddress,
      });
      gateways.buybackGateway.quoteHypeToPourOut.mockResolvedValue(10n ** 18n);
      gateways.buybackGateway.sendExecuteBuybackBurn.mockImplementation((params: { deadline: bigint }) => {
        seenBuybackDeadlines.push(params.deadline);
        return Promise.resolve(`0x${'ab'.repeat(32)}`);
      });

      const runner = new KeeperRunner({
        keeperAddress: null,
        getKeeperBalance: () => Promise.resolve(10n ** 18n),
        getChainTimestamp: () => Promise.resolve(warpedChainTs),
        lowGasAlerter: new LowGasAlerter({ chainId: 99901, dryRun: true }),
        targetsProvider: {
          getTargets: () =>
            Promise.resolve({
              quoteAssets: [zeroAddress],
              erc20QuoteAssets: [],
              arenaEpochs: [],
              poolIds: [],
              referralTargets: [],
              dividendTokens: [],
              buybackCandidates: [],
              arenaCandidateTokens: [],
              arenaCandidateReferrers: [],
            }),
        },
        ...gateways,
        loopIntervalMs: 10_000,
        minFlushWei: 1n,
        minBurnHypeWei: 1n,
        slippageBps: 100,
        txDeadlineSeconds: 120,
        dryRun: false,
      });

      await runner.runOnce();
      // Deadline reflects warpedChainTs + 45s elapsed + 120s deadline (NOT frozen at warpedChainTs + 120)
      expect(seenBuybackDeadlines).toEqual([BigInt(warpedChainTs + 45 + 120)]);
    } finally {
      vi.useRealTimers();
    }
  });
});
