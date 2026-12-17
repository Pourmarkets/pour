import { describe, expect, it, vi } from 'vitest';
import { type Hex, getAddress, parseEther, zeroAddress } from 'viem';
import { type HookLoopGateway, runHookLoop } from '../hookLoop.js';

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
});
