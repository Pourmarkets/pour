import { describe, expect, it, vi } from 'vitest';
import { getAddress, parseEther, zeroAddress } from 'viem';
import { LowGasAlerter } from '../alerts.js';
import { loadKeeperConfig } from '../config.js';
import { runKeeperStartupSelfCheck } from '../index.js';
import { KeeperRunner } from '../runner.js';

const KEEPER_ADDR = getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
const TOKEN_A = getAddress('0x111111111111111111111111111111111111901d');
const REWARD_A = getAddress('0x2222222222222222222222222222222222222222');
const TX_HASH = `0x${'ab'.repeat(32)}` as const;

function createRunnerGateways(options: {
  pendingQuote?: bigint;
  dexQuoteOut?: bigint;
  sendConvert?: () => Promise<`0x${string}`>;
}) {
  return {
    arenaGateway: {
      getEpochState: vi.fn(() =>
        Promise.resolve({
          epoch: 1n,
          finalized: true,
          potHype: 0n,
          leadingToken: zeroAddress,
          leadingTokenScore: 0n,
          topReferrers: [],
          pendingHookArenaPot: 0n,
        }),
      ),
      getTokenScore: vi.fn(() => Promise.resolve(0n)),
      getReferrerScore: vi.fn(() => Promise.resolve(0n)),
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
      getTokenState: vi.fn(() =>
        Promise.resolve({
          token: TOKEN_A,
          quoteAsset: zeroAddress,
          rewardAsset: REWARD_A,
          eligibleSupply: parseEther('1000'),
          pendingQuote: options.pendingQuote ?? 0n,
          lastConvertAt: 0,
          firstPendingSince: 1_000,
          registered: true,
        }),
      ),
      getQuoteAssetConfig: vi.fn(() =>
        Promise.resolve({
          minConvertAmount: parseEther('0.1'),
          maxClipQuote: parseEther('10'),
          cooldownSeconds: 300,
          maxImpactBps: 300,
        }),
      ),
      getFillerQuoteState: vi.fn(() => Promise.resolve(null)),
      quoteDexSwap: vi.fn(() => Promise.resolve(options.dexQuoteOut ?? 0n)),
      sendConvertAndDistribute: vi.fn(options.sendConvert ?? (() => Promise.resolve(TX_HASH))),
      sendEmergencyConvertWithTwap: vi.fn(() => Promise.resolve(TX_HASH)),
    },
    buybackGateway: {
      getVaultState: vi.fn(() =>
        Promise.resolve({
          configLocked: false,
          pourToken: zeroAddress,
          pourPoolId: `0x${'00'.repeat(32)}` as const,
          pendingHype: 0n,
          maxClipHype: 0n,
          cooldownSeconds: 0,
          lastBurnAt: 0,
          whype: zeroAddress,
        }),
      ),
      getPendingErc20State: vi.fn(() => Promise.resolve({ pending: 0n, lastConvertAt: 0 })),
      getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
      quoteErc20ToHypeOut: vi.fn(() => Promise.resolve(0n)),
      quoteHypeToPourOut: vi.fn(() => Promise.resolve(0n)),
      sendConvertErc20ToHype: vi.fn(),
      sendExecuteBuybackBurn: vi.fn(),
    },
  };
}

describe('keeper startup self-check and 6-hour pending-conversion stall alert', () => {
  it('logs wallet balance, last processed block, and pending conversions at startup and fires low-gas Telegram alert from env', async () => {
    const infoLogs: string[] = [];
    const warnLogs: string[] = [];
    const sentTexts: string[] = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
      sentTexts.push(body.text ?? '');
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    const cfg = loadKeeperConfig({
      NODE_ENV: 'development',
      DRY_RUN: 'true',
      TELEGRAM_BOT_TOKEN: 'env-bot',
      TELEGRAM_CHAT_ID: '-100555',
      LOW_GAS_THRESHOLD_HYPE: '0.5',
    });
    const alerter = new LowGasAlerter({
      chainId: cfg.chainId,
      thresholdWei: cfg.lowGasThresholdWei,
      telegramBotToken: cfg.telegramBotToken,
      telegramChatId: cfg.telegramChatId,
      dryRun: false,
      fetchImpl: fetchMock as unknown as typeof fetch,
      logger: { warn: (msg) => warnLogs.push(msg) },
    });

    const result = await runKeeperStartupSelfCheck({
      keeperAddress: KEEPER_ADDR,
      dryRun: false,
      getKeeperBalance: () => Promise.resolve(parseEther('0.2')),
      lowGasAlerter: alerter,
      getLastProcessedBlock: () => Promise.resolve(26_031_073n),
      getPendingConversionsCount: () => Promise.resolve(3),
      logger: {
        info: (msg) => infoLogs.push(msg),
        warn: (msg) => warnLogs.push(msg),
      },
    });

    expect(result).toEqual({
      deploymentId: 'v4',
      balanceWei: parseEther('0.2'),
      lastProcessedBlock: 26_031_073n,
      pendingConversions: 3,
      pendingArenaEpochs: 0,
      pendingArenaAssets: [],
    });
    expect(infoLogs).toHaveLength(1);
    expect(infoLogs[0]).toContain(`[keeper][startup] deployment=v4 address=${KEEPER_ADDR}`);
    expect(infoLogs[0]).toContain('balance=0.2 HYPE');
    expect(infoLogs[0]).toContain('lastProcessedBlock=26031073');
    expect(infoLogs[0]).toContain('pendingConversions=3');
    expect(infoLogs[0]).toContain('pendingArenaEpochs=0');
    expect(infoLogs[0]).toContain('dryRun=false');
    expect(sentTexts).toHaveLength(1);
    expect(sentTexts[0]).toContain('LOW GAS WARNING');
  });

  it('triggers stall Telegram alert after 6h with pending conversions, stays silent when none pending, and sends single RESOLVED when a tx lands', async () => {
    let chainNow = 1_800_000_000;
    const sentTexts: string[] = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
      sentTexts.push(body.text ?? '');
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    const alerter = new LowGasAlerter({
      chainId: 99901,
      telegramBotToken: 'bot-token',
      telegramChatId: '-100123',
      dryRun: false,
      nowMs: () => chainNow * 1_000,
      fetchImpl: fetchMock as unknown as typeof fetch,
      logger: { warn: vi.fn() },
    });

    // Case 1: Zero pending conversions -> no alert even after > 6h without any tx
    const idleGateways = createRunnerGateways({ pendingQuote: 0n, dexQuoteOut: 0n });
    const idleRunner = new KeeperRunner({
      keeperAddress: null,
      getKeeperBalance: () => Promise.resolve(parseEther('1')),
      getChainTimestamp: () => Promise.resolve(chainNow),
      lowGasAlerter: alerter,
      targetsProvider: {
        getTargets: () =>
          Promise.resolve({
            quoteAssets: [],
            erc20QuoteAssets: [],
            arenaEpochs: [],
            poolIds: [],
            referralTargets: [],
            dividendTokens: [TOKEN_A],
            buybackCandidates: [],
            arenaCandidateTokens: [],
            arenaCandidateReferrers: [],
          }),
      },
      ...idleGateways,
      loopIntervalMs: 15_000,
      minFlushWei: 1n,
      minBurnHypeWei: 1n,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      stallAlertSeconds: 21_600,
    });

    await idleRunner.runOnce();
    chainNow += 21_601;
    await idleRunner.runOnce();
    expect(sentTexts).toHaveLength(0);

    // Case 2: Pending conversion present, no tx for >= 6h -> alerts, then resolves once tx lands
    const stalledGateways = createRunnerGateways({ pendingQuote: parseEther('1'), dexQuoteOut: 0n });
    const stalledRunner = new KeeperRunner({
      keeperAddress: null,
      getKeeperBalance: () => Promise.resolve(parseEther('1')),
      getChainTimestamp: () => Promise.resolve(chainNow),
      lowGasAlerter: alerter,
      targetsProvider: {
        getTargets: () =>
          Promise.resolve({
            quoteAssets: [],
            erc20QuoteAssets: [],
            arenaEpochs: [],
            poolIds: [],
            referralTargets: [],
            dividendTokens: [TOKEN_A],
            buybackCandidates: [],
            arenaCandidateTokens: [],
            arenaCandidateReferrers: [],
          }),
      },
      ...stalledGateways,
      loopIntervalMs: 15_000,
      minFlushWei: 1n,
      minBurnHypeWei: 1n,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      stallAlertSeconds: 21_600,
    });

    await stalledRunner.runOnce(); // initializes lastTxSentAtSeconds
    expect(sentTexts).toHaveLength(0);

    chainNow += 21_599;
    await stalledRunner.runOnce(); // 1s before threshold
    expect(sentTexts).toHaveLength(0);

    chainNow += 1;
    await stalledRunner.runOnce(); // exactly 21,600s -> alert fires!
    expect(sentTexts).toHaveLength(1);
    expect(sentTexts[0]).toContain('[ALERT][keeper]');
    expect(sentTexts[0]).toContain('1 dividend conversion(s) are pending');

    // Recovery: quote becomes available and real conversion tx lands -> single RESOLVED alert
    chainNow += 60;
    stalledGateways.dividendGateway.quoteDexSwap.mockResolvedValue(parseEther('1'));
    await stalledRunner.runOnce();
    expect(sentTexts).toHaveLength(2);
    expect(sentTexts[1]).toContain('RESOLVED [keeper:stall:v4]');

    // Subsequent tick with another tx does not repeat RESOLVED
    chainNow += 60;
    await stalledRunner.runOnce();
    expect(sentTexts).toHaveLength(2);
  });
});
