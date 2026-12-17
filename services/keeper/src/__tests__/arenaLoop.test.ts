import { CHALLENGE_WINDOW, EPOCH_DURATION } from '@pour/shared';
import { describe, expect, it, vi } from 'vitest';
import { type Hex, getAddress, parseEther, zeroAddress } from 'viem';
import { type ArenaLoopGateway, runArenaLoop } from '../arenaLoop.js';

const TOK_A = getAddress('0x100000000000000000000000000000000000901d');
const TOK_B = getAddress('0x200000000000000000000000000000000000901d');
const REF_1 = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const REF_2 = getAddress('0xcccccccccccccccccccccccccccccccccccccccc');
const TX_HASH = `0x${'dd'.repeat(32)}` as Hex;

describe('runArenaLoop', () => {
  const epoch = 19_675n;
  const epochEnd = Number((epoch + 1n) * EPOCH_DURATION);
  const challengeEnd = epochEnd + Number(CHALLENGE_WINDOW);

  it('proposes strictly higher token winner and eligible top referrers inside the 15m challenge window', async () => {
    const gw: ArenaLoopGateway = {
      getEpochState: vi.fn(() => Promise.resolve({
        epoch,
        finalized: false,
        potHype: parseEther('100'),
        leadingToken: TOK_A,
        leadingTokenScore: parseEther('50'),
        topReferrers: [REF_1, zeroAddress, zeroAddress, zeroAddress, zeroAddress],
        pendingHookArenaPot: parseEther('5'),
      })),
      getTokenScore: vi.fn((_ep, tok) => Promise.resolve(tok === TOK_B ? parseEther('80') : parseEther('50'))),
      getReferrerScore: vi.fn((_ep, ref) => Promise.resolve(ref === REF_1 ? parseEther('40') : parseEther('25'))),
      sendFlushArenaPot: vi.fn(() => Promise.resolve(TX_HASH)),
      sendProposeTokenWinner: vi.fn(() => Promise.resolve(TX_HASH)),
      sendProposeTopReferrer: vi.fn(() => Promise.resolve(TX_HASH)),
      sendFinalizeEpoch: vi.fn(() => Promise.resolve(TX_HASH)),
    };

    const reports = await runArenaLoop({
      gateway: gw,
      targetEpochs: [epoch],
      candidateTokens: [TOK_A, TOK_B],
      candidateReferrers: [REF_1, REF_2],
      dryRun: false,
      now: () => epochEnd + 120, // inside 15m challenge window
    });

    expect(reports.map((r) => r.action)).toEqual(['flushed_pot', 'proposed_token', 'proposed_referrer']);
    expect(gw.sendFlushArenaPot).toHaveBeenCalledWith(epoch);
    expect(gw.sendProposeTokenWinner).toHaveBeenCalledWith(epoch, TOK_B);
    expect(gw.sendProposeTopReferrer).toHaveBeenCalledWith(epoch, REF_2);
    expect(gw.sendFinalizeEpoch).not.toHaveBeenCalled();
  });

  it('flushes pending pot and calls finalizeEpoch once challenge window closes', async () => {
    const gw: ArenaLoopGateway = {
      getEpochState: vi.fn(() => Promise.resolve({
        epoch,
        finalized: false,
        potHype: parseEther('100'),
        leadingToken: TOK_B,
        leadingTokenScore: parseEther('80'),
        topReferrers: [REF_1, REF_2, zeroAddress, zeroAddress, zeroAddress],
        pendingHookArenaPot: 0n,
      })),
      getTokenScore: vi.fn(() => Promise.resolve(0n)),
      getReferrerScore: vi.fn(() => Promise.resolve(0n)),
      sendFlushArenaPot: vi.fn(() => Promise.resolve(TX_HASH)),
      sendProposeTokenWinner: vi.fn(() => Promise.resolve(TX_HASH)),
      sendProposeTopReferrer: vi.fn(() => Promise.resolve(TX_HASH)),
      sendFinalizeEpoch: vi.fn(() => Promise.resolve(TX_HASH)),
    };

    const reports = await runArenaLoop({
      gateway: gw,
      targetEpochs: [epoch],
      candidateTokens: [TOK_B],
      candidateReferrers: [REF_1],
      dryRun: false,
      now: () => challengeEnd + 1,
    });

    expect(reports).toHaveLength(1);
    expect(reports[0]?.action).toBe('finalized');
    expect(gw.sendFinalizeEpoch).toHaveBeenCalledWith(epoch);
  });

  it('skips active epochs and already finalized epochs cleanly', async () => {
    const gw: ArenaLoopGateway = {
      getEpochState: vi.fn(() => Promise.resolve({
        epoch,
        finalized: true,
        potHype: parseEther('100'),
        leadingToken: TOK_B,
        leadingTokenScore: parseEther('80'),
        topReferrers: [zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress],
        pendingHookArenaPot: 0n,
      })),
      getTokenScore: vi.fn(() => Promise.resolve(0n)),
      getReferrerScore: vi.fn(() => Promise.resolve(0n)),
      sendFlushArenaPot: vi.fn(() => Promise.resolve(TX_HASH)),
      sendProposeTokenWinner: vi.fn(() => Promise.resolve(TX_HASH)),
      sendProposeTopReferrer: vi.fn(() => Promise.resolve(TX_HASH)),
      sendFinalizeEpoch: vi.fn(() => Promise.resolve(TX_HASH)),
    };

    const active = await runArenaLoop({
      gateway: gw,
      targetEpochs: [epoch],
      candidateTokens: [],
      candidateReferrers: [],
      dryRun: false,
      now: () => epochEnd - 10,
    });
    expect(active[0]?.action).toBe('skipped_epoch_active');

    const finalized = await runArenaLoop({
      gateway: gw,
      targetEpochs: [epoch],
      candidateTokens: [],
      candidateReferrers: [],
      dryRun: false,
      now: () => challengeEnd + 10,
    });
    expect(finalized[0]?.action).toBe('skipped_finalized');
  });
});
