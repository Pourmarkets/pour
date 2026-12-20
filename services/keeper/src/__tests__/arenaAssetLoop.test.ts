import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { type Address, type Hex, parseEther } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import {
  type ArenaAssetLoopGateway,
  type ArenaAssetSkipTrackerEntry,
  DEFAULT_ARENA_ASSET_STALL_ALERT_SECONDS,
  runArenaAssetLoop,
} from '../arenaAssetLoop.js';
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
