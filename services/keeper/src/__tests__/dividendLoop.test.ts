import { describe, expect, it, vi } from 'vitest';
import { type Address, type Hex, getAddress, parseEther, zeroAddress } from 'viem';
import {
  type DividendLoopGateway,
  type DividendTokenOnChainState,
  EMERGENCY_STALL_WINDOW_SECONDS,
  computeFillerRewardOut,
  runDividendLoop,
} from '../dividendLoop.js';

const TOK_A = getAddress('0x100000000000000000000000000000000000901d');
const TOK_B = getAddress('0x200000000000000000000000000000000000901d');
const REWARD_GOLD = getAddress('0x7777777777777777777777777777777777777777');
const TX_HASH = `0x${'aa'.repeat(32)}` as Hex;

function baseState(overrides: Partial<DividendTokenOnChainState> = {}): DividendTokenOnChainState {
  return {
    token: TOK_A,
    quoteAsset: zeroAddress,
    rewardAsset: REWARD_GOLD,
    eligibleSupply: parseEther('500000000'),
    pendingQuote: parseEther('20'),
    lastConvertAt: 1_700_000_000,
    firstPendingSince: 1_700_000_000,
    registered: true,
    ...overrides,
  };
}

function makeGateway(
  stateMap: Record<Address, DividendTokenOnChainState>,
  overrides: Partial<DividendLoopGateway> = {},
): DividendLoopGateway {
  return {
    getTokenState: vi.fn((token) => Promise.resolve(stateMap[token] ?? null)),
    getQuoteAssetConfig: vi.fn(() => Promise.resolve({
      minConvertAmount: parseEther('1'),
      maxClipQuote: parseEther('10'),
      cooldownSeconds: 300,
      maxImpactBps: 300,
    })),
    getFillerQuoteState: vi.fn(() => Promise.resolve(null)),
    quoteDexSwap: vi.fn(() => Promise.resolve(parseEther('50'))),
    sendConvertAndDistribute: vi.fn(() => Promise.resolve(TX_HASH)),
    sendEmergencyConvertWithTwap: vi.fn(() => Promise.resolve(TX_HASH)),
    ...overrides,
  };
}

describe('runDividendLoop', () => {
  it('enforces eligibleSupply > 0, cooldown, minConvertAmount, and clips to maxClipQuote', async () => {
    const now = 1_700_000_500;
    const gw = makeGateway({
      [TOK_A]: baseState({ token: TOK_A, eligibleSupply: 0n }),
      [TOK_B]: baseState({ token: TOK_B, lastConvertAt: now - 100 }),
    });

    const reports = await runDividendLoop({
      gateway: gw,
      candidateTokens: [TOK_A, TOK_B],
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });

    expect(reports[0]?.action).toBe('skipped_zero_eligible_supply');
    expect(reports[1]?.action).toBe('skipped_cooldown');
    expect(gw.sendConvertAndDistribute).not.toHaveBeenCalled();
  });

  it('uses fresh bounded HardAssetFiller when no DEX route quote exists, with non-zero slippage floor', async () => {
    const now = 1_700_000_500;
    const fillerState = {
      rewardPerQuoteE18: parseEther('6'), // 10 HYPE * 6 * (1 - 0.5%) = 59.7 reward
      updatedAt: now - 30,
      maxAge: 300,
      spreadBps: 50,
      minRateE18: parseEther('4'),
      maxRateE18: parseEther('8'),
      inventoryBalance: parseEther('1000'),
    };
    expect(computeFillerRewardOut(parseEther('10'), fillerState, now)).toBe(parseEther('59.7'));

    const gw = makeGateway(
      { [TOK_A]: baseState({ pendingQuote: parseEther('25') }) },
      {
        getFillerQuoteState: vi.fn(() => Promise.resolve(fillerState)),
        quoteDexSwap: vi.fn(() => Promise.resolve(0n)),
      },
    );

    const reports = await runDividendLoop({
      gateway: gw,
      candidateTokens: [TOK_A],
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });

    expect(reports[0]?.action).toBe('converted');
    expect(reports[0]?.clipAmount).toBe(parseEther('10')); // clipped to maxClipQuote
    expect(gw.sendConvertAndDistribute).toHaveBeenCalledWith({
      token: TOK_A,
      clipAmount: parseEther('10'),
      minRewardOut: (parseEther('59.7') * 9900n) / 10000n,
      deadline: BigInt(now + 120),
    });
  });

  it('never submits minRewardOut=0 and triggers emergency TWAP fallback only after 24h stall when enabled', async () => {
    const now = 1_700_000_000 + EMERGENCY_STALL_WINDOW_SECONDS + 10;
    const gw = makeGateway(
      { [TOK_A]: baseState({ firstPendingSince: 1_700_000_000 }) },
      {
        quoteDexSwap: vi.fn(() => Promise.resolve(0n)),
        getFillerQuoteState: vi.fn(() => Promise.resolve(null)),
      },
    );

    // Without emergency fallback -> skipped_zero_min_out (never sends minRewardOut=0)
    const skipped = await runDividendLoop({
      gateway: gw,
      candidateTokens: [TOK_A],
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      enableEmergencyFallback: false,
      now: () => now,
    });
    expect(skipped[0]?.action).toBe('skipped_zero_min_out');
    expect(gw.sendConvertAndDistribute).not.toHaveBeenCalled();

    // With emergency fallback after 24h stall -> calls emergencyConvertWithTwap
    const emergency = await runDividendLoop({
      gateway: gw,
      candidateTokens: [TOK_A],
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      enableEmergencyFallback: true,
      now: () => now,
    });
    expect(emergency[0]?.action).toBe('emergency_converted');
    expect(gw.sendEmergencyConvertWithTwap).toHaveBeenCalledWith(TOK_A);
  });

  it('supports direct quote==reward pass-through and dryRun mode without sending transactions', async () => {
    const now = 1_700_000_500;
    const gw = makeGateway({
      [TOK_A]: baseState({ quoteAsset: zeroAddress, rewardAsset: zeroAddress, pendingQuote: parseEther('5') }),
    });

    const reports = await runDividendLoop({
      gateway: gw,
      candidateTokens: [TOK_A],
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: true,
      now: () => now,
    });

    expect(reports[0]).toMatchObject({
      token: TOK_A,
      action: 'dry_run_convert',
      clipAmount: parseEther('5'),
      minRewardOut: parseEther('5'),
    });
    expect(gw.sendConvertAndDistribute).not.toHaveBeenCalled();
  });

  it('caps clipAmount at min(quoteCfg.maxClipQuote, route.maxClipQuote) for thin routes', async () => {
    const now = 1_700_000_500;
    const gw = makeGateway(
      { [TOK_A]: baseState({ pendingQuote: parseEther('40') }) },
      {
        getQuoteAssetConfig: vi.fn(() => Promise.resolve({
          minConvertAmount: parseEther('1'),
          maxClipQuote: parseEther('50'),
          cooldownSeconds: 300,
          maxImpactBps: 300,
        })),
        getPairRoute: vi.fn(() => Promise.resolve({
          venue: 2,
          maxClipQuote: parseEther('8'),
        })),
        quoteDexSwap: vi.fn(({ clipAmount }) => Promise.resolve(clipAmount * 2n)),
      },
    );

    const reports = await runDividendLoop({
      gateway: gw,
      candidateTokens: [TOK_A],
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });

    expect(reports[0]?.action).toBe('converted');
    expect(reports[0]?.clipAmount).toBe(parseEther('8'));
    expect(gw.quoteDexSwap).toHaveBeenCalledWith({
      quoteAsset: zeroAddress,
      rewardAsset: REWARD_GOLD,
      clipAmount: parseEther('8'),
    });
    expect(gw.sendConvertAndDistribute).toHaveBeenCalledWith({
      token: TOK_A,
      clipAmount: parseEther('8'),
      minRewardOut: (parseEther('16') * 9900n) / 10000n,
      deadline: BigInt(now + 120),
    });
  });

  it('follows AssetRegistry V4 venue strictly without calling or falling back to HardAssetFiller', async () => {
    const now = 1_700_000_500;
    const fillerState = {
      rewardPerQuoteE18: parseEther('99'),
      updatedAt: now - 10,
      maxAge: 3600,
      spreadBps: 50,
      minRateE18: parseEther('1'),
      maxRateE18: parseEther('1000'),
      inventoryBalance: parseEther('10000'),
    };
    const gw = makeGateway(
      { [TOK_A]: baseState({ pendingQuote: parseEther('5') }) },
      {
        getPairRoute: vi.fn(() => Promise.resolve({ venue: 2, maxClipQuote: parseEther('8') })),
        quoteDexSwap: vi.fn(() => Promise.resolve(0n)),
        getFillerQuoteState: vi.fn(() => Promise.resolve(fillerState)),
      },
    );

    const reports = await runDividendLoop({
      gateway: gw,
      candidateTokens: [TOK_A],
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });

    // V4 route whose DEX quote returns 0n must skip rather than falling back to filler.
    expect(reports[0]?.action).toBe('skipped_zero_min_out');
    expect(gw.getFillerQuoteState).not.toHaveBeenCalled();
    expect(gw.sendConvertAndDistribute).not.toHaveBeenCalled();
  });

  it('routes venue=0 strictly to HardAssetFiller without calling quoteDexSwap', async () => {
    const now = 1_700_000_500;
    const fillerState = {
      rewardPerQuoteE18: parseEther('2'),
      updatedAt: now - 10,
      maxAge: 3600,
      spreadBps: 50,
      minRateE18: parseEther('1'),
      maxRateE18: parseEther('10'),
      inventoryBalance: parseEther('1000'),
    };
    const gw = makeGateway(
      { [TOK_A]: baseState({ pendingQuote: parseEther('5') }) },
      {
        getPairRoute: vi.fn(() => Promise.resolve({ venue: 0, maxClipQuote: 0n })),
        quoteDexSwap: vi.fn(() => Promise.resolve(parseEther('50'))),
        getFillerQuoteState: vi.fn(() => Promise.resolve(fillerState)),
      },
    );

    const reports = await runDividendLoop({
      gateway: gw,
      candidateTokens: [TOK_A],
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });

    expect(reports[0]?.action).toBe('converted');
    expect(gw.quoteDexSwap).not.toHaveBeenCalled();
    expect(gw.getFillerQuoteState).toHaveBeenCalledWith(zeroAddress, REWARD_GOLD);
    expect(gw.sendConvertAndDistribute).toHaveBeenCalledWith({
      token: TOK_A,
      clipAmount: parseEther('5'),
      minRewardOut: (parseEther('9.95') * 9900n) / 10000n,
      deadline: BigInt(now + 120),
    });
  });
});
