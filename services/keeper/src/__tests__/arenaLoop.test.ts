import { CHALLENGE_WINDOW, EPOCH_DURATION, POUR_ERRORS_ABI } from '@pour/shared';
import { describe, expect, it, vi } from 'vitest';
import { type Hex, encodeErrorResult, getAddress, parseEther, zeroAddress } from 'viem';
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

  it('retries transient proposal failures inside the 15-minute challenge window and succeeds', async () => {
    let tokenCalls = 0;
    let refCalls = 0;
    const gw: ArenaLoopGateway = {
      getEpochState: vi.fn(() => Promise.resolve({
        epoch,
        finalized: false,
        potHype: parseEther('50'),
        leadingToken: zeroAddress,
        leadingTokenScore: 0n,
        topReferrers: [zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress],
        pendingHookArenaPot: 0n,
      })),
      getTokenScore: vi.fn(() => Promise.resolve(parseEther('80'))),
      getReferrerScore: vi.fn(() => Promise.resolve(parseEther('25'))),
      sendFlushArenaPot: vi.fn(() => Promise.resolve(TX_HASH)),
      sendProposeTokenWinner: vi.fn(() => {
        tokenCalls += 1;
        if (tokenCalls === 1) return Promise.reject(new Error('transient rpc timeout'));
        return Promise.resolve(TX_HASH);
      }),
      sendProposeTopReferrer: vi.fn(() => {
        refCalls += 1;
        if (refCalls === 1) return Promise.reject(new Error('503 upstream error'));
        return Promise.resolve(TX_HASH);
      }),
      sendFinalizeEpoch: vi.fn(() => Promise.resolve(TX_HASH)),
    };

    const reports = await runArenaLoop({
      gateway: gw,
      targetEpochs: [epoch],
      candidateTokens: [TOK_B],
      candidateReferrers: [REF_1],
      dryRun: false,
      now: () => epochEnd + 60,
      retryOptions: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5 },
    });

    expect(reports.map((r) => r.action)).toEqual(['proposed_token', 'proposed_referrer']);
    expect(tokenCalls).toBe(2);
    expect(refCalls).toBe(2);
  });

  it('does not retry deterministic ScoreNotHigher reverts and logs a clear alert when a challenge window is missed', async () => {
    const scoreNotHigher = encodeErrorResult({ abi: POUR_ERRORS_ABI, errorName: 'ScoreNotHigher' });
    const proposeMock = vi.fn(() =>
      Promise.reject(Object.assign(new Error('execution reverted'), { data: scoreNotHigher })),
    );

    const deterministicGw: ArenaLoopGateway = {
      getEpochState: vi.fn(() => Promise.resolve({
        epoch,
        finalized: false,
        potHype: parseEther('50'),
        leadingToken: zeroAddress,
        leadingTokenScore: 0n,
        topReferrers: [zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress],
        pendingHookArenaPot: 0n,
      })),
      getTokenScore: vi.fn(() => Promise.resolve(parseEther('80'))),
      getReferrerScore: vi.fn(() => Promise.resolve(0n)),
      sendFlushArenaPot: vi.fn(() => Promise.resolve(TX_HASH)),
      sendProposeTokenWinner: proposeMock,
      sendProposeTopReferrer: vi.fn(() => Promise.resolve(TX_HASH)),
      sendFinalizeEpoch: vi.fn(() => Promise.resolve(TX_HASH)),
    };

    const deterministicReports = await runArenaLoop({
      gateway: deterministicGw,
      targetEpochs: [epoch],
      candidateTokens: [TOK_B],
      candidateReferrers: [],
      dryRun: false,
      now: () => epochEnd + 60,
      retryOptions: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5 },
    });
    expect(proposeMock).toHaveBeenCalledTimes(1);
    expect(deterministicReports[0]?.action).toBe('failed');
    expect(deterministicReports[0]?.error).toContain('PourErrors.ScoreNotHigher');

    // Missed challenge window: positive pot with zero proposed winners logs alert, invokes onAlert, and finalizes rollover
    const warnMock = vi.fn();
    const onAlertMock = vi.fn(() => Promise.resolve());
    const missedReports = await runArenaLoop({
      gateway: deterministicGw,
      targetEpochs: [epoch],
      candidateTokens: [TOK_B],
      candidateReferrers: [REF_1],
      dryRun: false,
      now: () => challengeEnd + 5,
      retryOptions: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 5 },
      logger: { warn: warnMock },
      onAlert: onAlertMock,
    });

    expect(missedReports.map((r) => r.action)).toEqual(['missed_window_alert', 'finalized']);
    expect(warnMock).toHaveBeenCalledWith(expect.stringContaining('MISSED CHALLENGE WINDOW'));
    expect(onAlertMock).toHaveBeenCalledWith(
      expect.stringContaining('MISSED CHALLENGE WINDOW'),
      `arena-missed:${epoch.toString()}`,
    );
    expect(deterministicGw.sendFinalizeEpoch).toHaveBeenCalledWith(epoch);
  });
});
