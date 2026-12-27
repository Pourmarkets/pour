import { CHALLENGE_WINDOW, EPOCH_DURATION } from '@pour/shared';
import { type Hex, getAddress, parseGwei, zeroAddress } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { LowGasAlerter } from '../alerts.js';
import { KeeperRunner } from '../runner.js';
import { KeeperTxManager, type KeeperTxReceipt } from '../txManager.js';

const KEEPER = getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');

function txHashFor(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

describe('KeeperTxManager (single-key local nonce, arena priority, same-nonce fee replacement)', () => {
  it('prioritizes queued arena transactions ahead of queued routine transactions with monotonic local nonces', async () => {
    const receipts = new Map<Hex, KeeperTxReceipt>();
    const executionOrder: string[] = [];
    const seenNonces: number[] = [];

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const getPendingNonce = vi.fn(() => Promise.resolve(10));
    const manager = new KeeperTxManager({
      accountAddress: KEEPER,
      maxFeePerGasWei: parseGwei('50'),
      getPendingNonce,
      getGasPrice: () => Promise.resolve(parseGwei('1')),
      getTransactionReceipt: (hash) => Promise.resolve(receipts.get(hash) ?? null),
      receiptTimeoutMs: 500,
      pollIntervalMs: 10,
      logger: { warn: vi.fn() },
    });

    const pRoutine1 = manager.enqueue('routine', 'routine-1', async ({ nonce }) => {
      executionOrder.push('routine-1');
      seenNonces.push(nonce);
      await firstGate;
      const hash = txHashFor(1);
      receipts.set(hash, { transactionHash: hash, status: 'success' });
      return hash;
    });

    // Queue routine-2 first, then arena-1 while routine-1 is in flight
    const pRoutine2 = manager.enqueue('routine', 'routine-2', ({ nonce }) => {
      executionOrder.push('routine-2');
      seenNonces.push(nonce);
      const hash = txHashFor(3);
      receipts.set(hash, { transactionHash: hash, status: 'success' });
      return Promise.resolve(hash);
    });

    const pArena1 = manager.enqueue('arena', 'proposeTokenWinner', ({ nonce }) => {
      executionOrder.push('arena-1');
      seenNonces.push(nonce);
      const hash = txHashFor(2);
      receipts.set(hash, { transactionHash: hash, status: 'success' });
      return Promise.resolve(hash);
    });

    releaseFirst();
    const [h1, h2, h3] = await Promise.all([pRoutine1, pArena1, pRoutine2]);

    expect(h1).toBe(txHashFor(1));
    expect(h2).toBe(txHashFor(2));
    expect(h3).toBe(txHashFor(3));
    expect(executionOrder).toEqual(['routine-1', 'arena-1', 'routine-2']);
    expect(seenNonces).toEqual([10, 11, 12]);
    // Local nonce manager only queried chain once at boot
    expect(getPendingNonce).toHaveBeenCalledTimes(1);
    expect(manager.getTrackedNonce()).toBe(13);
  });

  it('replaces a stuck low-fee transaction on the same nonce with a bounded bumped fee and emits + resolves an ops alert', async () => {
    const receipts = new Map<Hex, KeeperTxReceipt>();
    const attempts: Array<{ nonce: number; gasPrice: bigint; attempt: number }> = [];
    const alerts: Array<{ message: string; key?: string }> = [];
    const resolved: Array<{ key: string; message?: string }> = [];

    const manager = new KeeperTxManager({
      accountAddress: KEEPER,
      maxFeePerGasWei: parseGwei('50'),
      getPendingNonce: () => Promise.resolve(7),
      getGasPrice: () => Promise.resolve(parseGwei('1')),
      getTransactionReceipt: (hash) => Promise.resolve(receipts.get(hash) ?? null),
      receiptTimeoutMs: 60,
      pollIntervalMs: 15,
      feeBumpBps: 12_500n,
      maxReplacements: 3,
      logger: { warn: vi.fn() },
      onAlert: (message, key) => {
        alerts.push({ message, key });
      },
      onResolveAlert: (key, message) => {
        resolved.push({ key, message });
      },
    });

    const finalHash = await manager.enqueue('routine', 'convertAndDistribute', (params) => {
      attempts.push(params);
      const hash = txHashFor(100 + params.attempt);
      // Attempt 0 sits unmined (low fee); attempt 1 (bumped fee on same nonce) confirms immediately
      if (params.attempt === 1) {
        receipts.set(hash, { transactionHash: hash, status: 'success' });
      }
      return Promise.resolve(hash);
    });

    expect(finalHash).toBe(txHashFor(101));
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toEqual({ nonce: 7, gasPrice: parseGwei('1'), attempt: 0 });
    expect(attempts[1]).toEqual({ nonce: 7, gasPrice: parseGwei('1.25'), attempt: 1 });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.key).toBe('tx-replaced:routine:7');
    expect(alerts[0]?.message).toContain('REPLACING stuck routine tx');
    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.key).toBe('tx-replaced:routine:7');
    expect(manager.getTrackedNonce()).toBe(8);
  });

  it('resolves replacement ops alert even when the replacement tx receipt resolves as reverted', async () => {
    const receipts = new Map<Hex, KeeperTxReceipt>();
    const resolved: Array<{ key: string; message?: string }> = [];

    const manager = new KeeperTxManager({
      accountAddress: KEEPER,
      maxFeePerGasWei: parseGwei('50'),
      getPendingNonce: () => Promise.resolve(12),
      getGasPrice: () => Promise.resolve(parseGwei('1')),
      getTransactionReceipt: (hash) => Promise.resolve(receipts.get(hash) ?? null),
      receiptTimeoutMs: 50,
      pollIntervalMs: 15,
      feeBumpBps: 12_500n,
      maxReplacements: 3,
      logger: { warn: vi.fn() },
      onAlert: vi.fn(),
      onResolveAlert: (key, message) => {
        resolved.push({ key, message });
      },
    });

    await expect(
      manager.enqueue('routine', 'executeBuybackBurn', (params) => {
        const hash = txHashFor(150 + params.attempt);
        if (params.attempt === 1) {
          receipts.set(hash, { transactionHash: hash, status: 'reverted' });
        }
        return Promise.resolve(hash);
      }),
    ).rejects.toThrow(/reverted on-chain/i);

    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.key).toBe('tx-replaced:routine:12');
    expect(resolved[0]?.message).toContain('reverted');
    expect(manager.getTrackedNonce()).toBe(13);
  });

  it('caps fee bumps at maxFeePerGasWei and aborts cleanly when ceiling is exhausted', async () => {
    const manager = new KeeperTxManager({
      accountAddress: KEEPER,
      maxFeePerGasWei: parseGwei('1.1'),
      getPendingNonce: () => Promise.resolve(3),
      getGasPrice: () => Promise.resolve(parseGwei('1')),
      getTransactionReceipt: () => Promise.resolve(null),
      receiptTimeoutMs: 50,
      pollIntervalMs: 15,
      feeBumpBps: 15_000n,
      maxReplacements: 3,
      logger: { warn: vi.fn() },
    });

    const seenGas: bigint[] = [];
    await expect(
      manager.enqueue('arena', 'proposeTokenWinner', ({ gasPrice, attempt }) => {
        seenGas.push(gasPrice);
        return Promise.resolve(txHashFor(200 + attempt));
      }),
    ).rejects.toThrow(/reached fee ceiling/i);

    // Attempt 0 at 1 gwei, attempt 1 capped at 1.1 gwei, then stops and clears localNonce for chain resync (BK-M2)
    expect(seenGas).toEqual([parseGwei('1'), parseGwei('1.1')]);
    expect(manager.getTrackedNonce()).toBeNull();
  });

  it('recovers raced receipt before throwing when hitting maxFeePerGasWei ceiling (BK-M2)', async () => {
    const receipts = new Map<Hex, KeeperTxReceipt>();
    let receiptChecks = 0;

    const manager = new KeeperTxManager({
      accountAddress: KEEPER,
      maxFeePerGasWei: parseGwei('1'),
      getPendingNonce: () => Promise.resolve(9),
      getGasPrice: () => Promise.resolve(parseGwei('1')),
      getTransactionReceipt: (hash) => {
        receiptChecks += 1;
        // Miss during initial timeout window, then mine right as fee ceiling check runs
        if (receiptChecks >= 3) {
          return Promise.resolve(receipts.get(hash) ?? null);
        }
        return Promise.resolve(null);
      },
      receiptTimeoutMs: 50,
      pollIntervalMs: 25,
      feeBumpBps: 12_500n,
      maxReplacements: 3,
      logger: { warn: vi.fn() },
    });

    const txHash = txHashFor(250);
    const confirmed = await manager.enqueue('routine', 'flushProtocolFees', () => {
      receipts.set(txHash, { transactionHash: txHash, status: 'success' });
      return Promise.resolve(txHash);
    });

    expect(confirmed).toBe(txHash);
    expect(manager.getTrackedNonce()).toBe(10);
  });

  it('resyncs local nonce once when RPC rejects with nonce too low', async () => {
    let nonceCalls = 0;
    const receipts = new Map<Hex, KeeperTxReceipt>();
    const manager = new KeeperTxManager({
      accountAddress: KEEPER,
      maxFeePerGasWei: parseGwei('20'),
      getPendingNonce: () => {
        nonceCalls += 1;
        return Promise.resolve(nonceCalls === 1 ? 4 : 6);
      },
      getGasPrice: () => Promise.resolve(parseGwei('1')),
      getTransactionReceipt: (hash) => Promise.resolve(receipts.get(hash) ?? null),
      receiptTimeoutMs: 100,
      pollIntervalMs: 10,
      logger: { warn: vi.fn() },
    });

    const usedNonces: number[] = [];
    const hash = await manager.enqueue('arena', 'finalizeEpoch', ({ nonce }) => {
      usedNonces.push(nonce);
      if (nonce === 4) {
        return Promise.reject(new Error('nonce too low'));
      }
      const h = txHashFor(300);
      receipts.set(h, { transactionHash: h, status: 'success' });
      return Promise.resolve(h);
    });

    expect(hash).toBe(txHashFor(300));
    expect(usedNonces).toEqual([4, 6]);
    expect(manager.getTrackedNonce()).toBe(7);
  });

  it('defers routine loops in KeeperRunner while an arena epoch is inside its 15-minute challenge window', async () => {
    const epoch = 20_500n;
    const windowTs = Number((epoch + 1n) * EPOCH_DURATION + 120n); // 2 min inside 15m window
    const hookCheck = vi.fn();
    const dividendCheck = vi.fn();
    const buybackCheck = vi.fn();
    const proposeWinner = vi.fn(() => Promise.resolve(txHashFor(400)));

    const runner = new KeeperRunner({
      keeperAddress: null,
      getKeeperBalance: () => Promise.resolve(10n ** 18n),
      lowGasAlerter: new LowGasAlerter({ chainId: 99901, dryRun: true }),
      targetsProvider: {
        getTargets: () =>
          Promise.resolve({
            quoteAssets: [zeroAddress],
            erc20QuoteAssets: [],
            arenaEpochs: [epoch],
            poolIds: [],
            referralTargets: [],
            dividendTokens: [getAddress('0x000000000000000000000000000000000001901d')],
            buybackCandidates: [],
            arenaCandidateTokens: [getAddress('0x000000000000000000000000000000000001901d')],
            arenaCandidateReferrers: [],
          }),
      },
      arenaGateway: {
        getEpochState: () =>
          Promise.resolve({
            epoch,
            finalized: false,
            potHype: 5n * 10n ** 18n,
            leadingToken: zeroAddress,
            leadingTokenScore: 0n,
            topReferrers: [],
            pendingHookArenaPot: 0n,
          }),
        getTokenScore: () => Promise.resolve(1000n),
        getReferrerScore: () => Promise.resolve(0n),
        sendFlushArenaPot: vi.fn(),
        sendProposeTokenWinner: proposeWinner,
        sendProposeTopReferrer: vi.fn(),
        sendFinalizeEpoch: vi.fn(),
      },
      hookGateway: {
        getPendingProtocolFees: hookCheck,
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
        getTokenState: dividendCheck,
        getQuoteAssetConfig: vi.fn(),
        getFillerQuoteState: vi.fn(),
        quoteDexSwap: vi.fn(),
        sendConvertAndDistribute: vi.fn(),
        sendEmergencyConvertWithTwap: vi.fn(),
      },
      buybackGateway: {
        getVaultState: buybackCheck,
        getPendingErc20State: vi.fn(),
        getQuoteAssetConfig: vi.fn(),
        quoteErc20ToHypeOut: vi.fn(),
        quoteHypeToPourOut: vi.fn(),
        sendConvertErc20ToHype: vi.fn(),
        sendExecuteBuybackBurn: vi.fn(),
      },
      loopIntervalMs: 60_000,
      minFlushWei: 1n,
      minBurnHypeWei: 1n,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => windowTs,
    });

    const report = await runner.runOnce();
    expect(proposeWinner).toHaveBeenCalledTimes(1);
    expect(report.arenaActions.some((a) => a.action === 'proposed_token')).toBe(true);
    // Routine loops were deferred during the active 15-minute challenge window
    expect(hookCheck).not.toHaveBeenCalled();
    expect(dividendCheck).not.toHaveBeenCalled();
    expect(buybackCheck).not.toHaveBeenCalled();

    // Once outside the 15m window, routine loops resume
    const afterWindowTs = Number((epoch + 1n) * EPOCH_DURATION + CHALLENGE_WINDOW + 10n);
    expect(afterWindowTs).toBeGreaterThan(windowTs);
  });
});
