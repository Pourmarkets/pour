import { ELYSIUM_ADDRESSES } from '@pour/shared';
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  getAddress,
  parseEther,
  zeroAddress,
  zeroHash,
} from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { LowGasAlerter } from '../alerts.js';
import { loadKeeperConfig } from '../config.js';
import { createViemKeeperGateway, createZeroQuoteProvider } from '../gateway.js';
import { runKeeperStartupSelfCheck } from '../index.js';
import { KeeperRunner } from '../runner.js';
import { KeeperTxManager } from '../txManager.js';
import {
  type VaultLoopGateway,
  type VaultOnChainSnapshot,
  createVaultLoopState,
  runVaultCycle,
  vaultDividendPairKey,
} from '../vaultLoop.js';

const FACTORY_ADDR = getAddress('0x7777000000000000000000000000000000000001');
const VAULT_A = getAddress('0xaaaa000000000000000000000000000000000001');
const VAULT_B = getAddress('0xbbbb000000000000000000000000000000000002');
const VAULT_C = getAddress('0xcccc000000000000000000000000000000000003');
const TOKEN_A = getAddress('0x111100000000000000000000000000000000901d');
const TOKEN_B = getAddress('0x222200000000000000000000000000000000901d');

function txHash(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}`;
}

function makeSnapshot(
  vault: Address,
  overrides: Partial<VaultOnChainSnapshot> = {},
): VaultOnChainSnapshot {
  return {
    vault,
    openPositions: [],
    canSettleEpoch: true,
    totalShares: parseEther('1000'),
    tradingKntq: parseEther('1000'),
    highWaterMarkNavPerShare: parseEther('1'),
    totalPendingDepositsKntq: 0n,
    pendingDepositQueueLength: 0n,
    pendingRedeemQueueLength: 0n,
    navPerShare: parseEther('1'),
    ...overrides,
  };
}

function makeGateway(overrides: Partial<VaultLoopGateway> = {}): VaultLoopGateway {
  return {
    getVaultCount: vi.fn(() => Promise.resolve(0)),
    getVaultsAt: vi.fn((indices: readonly number[]) =>
      Promise.resolve(
        indices.map((i) => (i === 0 ? VAULT_A : i === 1 ? VAULT_B : VAULT_C)),
      ),
    ),
    getVaultSnapshots: vi.fn((vaults: readonly Address[]) =>
      Promise.resolve(new Map(vaults.map((v) => [v, makeSnapshot(v)]))),
    ),
    getPendingDividends: vi.fn(() => Promise.resolve(new Map<string, bigint>())),
    sendHarvestDividends: vi.fn(() => Promise.resolve(txHash(101))),
    sendSettleEpoch: vi.fn(() => Promise.resolve(txHash(201))),
    ...overrides,
  };
}

describe('runVaultCycle', () => {
  it('skips cleanly with 0 RPC calls when pourAlphaVaultFactory is null or zeroAddress', async () => {
    const gateway = makeGateway();

    const resNull = await runVaultCycle({
      pourAlphaVaultFactory: null,
      gateway,
      vaultHarvestMinKntqWei: parseEther('1'),
      vaultSettleMinProfitKntqWei: parseEther('5'),
      dryRun: false,
    });
    expect(resNull).toEqual({ status: 'disabled', vaultCount: 0, actions: [] });

    const resZero = await runVaultCycle({
      pourAlphaVaultFactory: zeroAddress,
      gateway,
      vaultHarvestMinKntqWei: parseEther('1'),
      vaultSettleMinProfitKntqWei: parseEther('5'),
      dryRun: false,
    });
    expect(resZero).toEqual({ status: 'disabled', vaultCount: 0, actions: [] });
    expect(gateway.getVaultCount).not.toHaveBeenCalled();
    expect(gateway.getVaultsAt).not.toHaveBeenCalled();
    expect(gateway.getVaultSnapshots).not.toHaveBeenCalled();
    expect(gateway.getPendingDividends).not.toHaveBeenCalled();
  });

  it('discovers vaults incrementally via vaultCount and vaultAt cache across ticks', async () => {
    const state = createVaultLoopState();
    let currentCount = 2;
    const gateway = makeGateway({
      getVaultCount: vi.fn(() => Promise.resolve(currentCount)),
      getVaultsAt: vi.fn((indices: readonly number[]) =>
        Promise.resolve(indices.map((i) => [VAULT_A, VAULT_B, VAULT_C][i]!)),
      ),
    });

    // Tick 1: count = 2 -> fetches indices [0, 1]
    const r1 = await runVaultCycle({
      pourAlphaVaultFactory: FACTORY_ADDR,
      gateway,
      state,
      vaultHarvestMinKntqWei: parseEther('1'),
      vaultSettleMinProfitKntqWei: parseEther('5'),
      dryRun: false,
    });
    expect(r1.status).toBe('ok');
    expect(r1.vaultCount).toBe(2);
    expect(gateway.getVaultsAt).toHaveBeenCalledTimes(1);
    expect(gateway.getVaultsAt).toHaveBeenLastCalledWith([0, 1]);

    // Tick 2: count unchanged (2) -> zero vaultAt calls
    await runVaultCycle({
      pourAlphaVaultFactory: FACTORY_ADDR,
      gateway,
      state,
      vaultHarvestMinKntqWei: parseEther('1'),
      vaultSettleMinProfitKntqWei: parseEther('5'),
      dryRun: false,
    });
    expect(gateway.getVaultsAt).toHaveBeenCalledTimes(1);

    // Tick 3: count increases to 3 -> fetches ONLY [2]
    currentCount = 3;
    const r3 = await runVaultCycle({
      pourAlphaVaultFactory: FACTORY_ADDR,
      gateway,
      state,
      vaultHarvestMinKntqWei: parseEther('1'),
      vaultSettleMinProfitKntqWei: parseEther('5'),
      dryRun: false,
    });
    expect(r3.vaultCount).toBe(3);
    expect(gateway.getVaultsAt).toHaveBeenCalledTimes(2);
    expect(gateway.getVaultsAt).toHaveBeenLastCalledWith([2]);
  });

  it('harvests KNTQ dividends when claimable >= minThreshold and skips below threshold or zero shares', async () => {
    const infoLogs: string[] = [];
    const gateway = makeGateway({
      getVaultCount: vi.fn(() => Promise.resolve(3)),
      getVaultSnapshots: vi.fn(() =>
        Promise.resolve(
          new Map<Address, VaultOnChainSnapshot>([
            [
              VAULT_A,
              makeSnapshot(VAULT_A, {
                openPositions: [TOKEN_A, TOKEN_B],
                canSettleEpoch: false,
                totalShares: parseEther('500'),
              }),
            ],
            [
              VAULT_B,
              makeSnapshot(VAULT_B, {
                openPositions: [TOKEN_A],
                canSettleEpoch: false,
                totalShares: 0n,
              }),
            ],
            [
              VAULT_C,
              makeSnapshot(VAULT_C, {
                openPositions: [],
                canSettleEpoch: true,
                totalShares: parseEther('500'),
              }),
            ],
          ]),
        ),
      ),
      getPendingDividends: vi.fn((pairs) => {
        // VAULT_B has totalShares=0 so it must NOT even be queried for dividends
        expect(pairs).toEqual([
          { vault: VAULT_A, token: TOKEN_A },
          { vault: VAULT_A, token: TOKEN_B },
        ]);
        return Promise.resolve(
          new Map<string, bigint>([
            [`${VAULT_A.toLowerCase()}:${TOKEN_A.toLowerCase()}`, parseEther('1.5')],
            [`${VAULT_A.toLowerCase()}:${TOKEN_B.toLowerCase()}`, parseEther('0.99')],
          ]),
        );
      }),
    });

    const res = await runVaultCycle({
      pourAlphaVaultFactory: FACTORY_ADDR,
      gateway,
      vaultHarvestMinKntqWei: parseEther('1'),
      vaultSettleMinProfitKntqWei: parseEther('5'),
      dryRun: false,
      logger: { info: (msg) => infoLogs.push(msg), warn: vi.fn() },
    });

    expect(gateway.sendHarvestDividends).toHaveBeenCalledTimes(1);
    expect(gateway.sendHarvestDividends).toHaveBeenCalledWith(VAULT_A, TOKEN_A);
    expect(res.actions.filter((a) => a.action === 'harvested')).toHaveLength(1);
    expect(infoLogs.some((line) => line.includes('[vaults] harvested'))).toBe(true);
  });

  it('settles flat vaults with pending deposits or HWM fee >= threshold, skips open/idle, and prevents tombstone spam', async () => {
    const infoLogs: string[] = [];
    const state = createVaultLoopState();

    // VAULT_A: flat + pending deposit -> settle
    // VAULT_B: flat + HWM fee >= 5 KNTQ (tradingKntq=1100, shares=1000, hwm=1.0 -> profit=100, totalFee=20 >= 5) -> settle
    // VAULT_C: flat + 0 pending + HWM fee < 5 KNTQ (tradingKntq=1010 -> profit=10, totalFee=2 < 5) -> skip idle!
    const gateway = makeGateway({
      getVaultCount: vi.fn(() => Promise.resolve(3)),
      getVaultSnapshots: vi.fn(() =>
        Promise.resolve(
          new Map<Address, VaultOnChainSnapshot>([
            [
              VAULT_A,
              makeSnapshot(VAULT_A, {
                canSettleEpoch: true,
                totalPendingDepositsKntq: parseEther('50'),
                pendingDepositQueueLength: 1n,
              }),
            ],
            [
              VAULT_B,
              makeSnapshot(VAULT_B, {
                canSettleEpoch: true,
                tradingKntq: parseEther('1100'),
                totalShares: parseEther('1000'),
                highWaterMarkNavPerShare: parseEther('1'),
                navPerShare: parseEther('1.1'),
              }),
            ],
            [
              VAULT_C,
              makeSnapshot(VAULT_C, {
                canSettleEpoch: true,
                tradingKntq: parseEther('1010'),
                totalShares: parseEther('1000'),
                highWaterMarkNavPerShare: parseEther('1'),
                navPerShare: parseEther('1.01'),
              }),
            ],
          ]),
        ),
      ),
    });

    const r1 = await runVaultCycle({
      pourAlphaVaultFactory: FACTORY_ADDR,
      gateway,
      state,
      vaultHarvestMinKntqWei: parseEther('1'),
      vaultSettleMinProfitKntqWei: parseEther('5'),
      dryRun: false,
      logger: { info: (msg) => infoLogs.push(msg), warn: vi.fn() },
    });

    expect(gateway.sendSettleEpoch).toHaveBeenCalledTimes(2);
    expect(gateway.sendSettleEpoch).toHaveBeenNthCalledWith(1, VAULT_A);
    expect(gateway.sendSettleEpoch).toHaveBeenNthCalledWith(2, VAULT_B);
    expect(r1.actions.filter((a) => a.action === 'settled_epoch')).toHaveLength(2);
    expect(infoLogs.some((line) => line.includes('[vaults] settled epoch'))).toBe(true);

    // Tick 2 with identical unchanged queue/tombstone state -> anti-spam guard prevents re-broadcasting!
    const r2 = await runVaultCycle({
      pourAlphaVaultFactory: FACTORY_ADDR,
      gateway,
      state,
      vaultHarvestMinKntqWei: parseEther('1'),
      vaultSettleMinProfitKntqWei: parseEther('5'),
      dryRun: false,
      logger: { info: (msg) => infoLogs.push(msg), warn: vi.fn() },
    });

    expect(gateway.sendSettleEpoch).toHaveBeenCalledTimes(2);
    expect(r2.actions.filter((a) => a.action === 'settled_epoch')).toHaveLength(0);

    // Also verify open positions vault is skipped even with pending deposits
    const openGw = makeGateway({
      getVaultCount: vi.fn(() => Promise.resolve(1)),
      getVaultSnapshots: vi.fn(() =>
        Promise.resolve(
          new Map<Address, VaultOnChainSnapshot>([
            [
              VAULT_A,
              makeSnapshot(VAULT_A, {
                openPositions: [TOKEN_A],
                canSettleEpoch: false,
                totalPendingDepositsKntq: parseEther('100'),
              }),
            ],
          ]),
        ),
      ),
    });
    const rOpen = await runVaultCycle({
      pourAlphaVaultFactory: FACTORY_ADDR,
      gateway: openGw,
      vaultHarvestMinKntqWei: parseEther('1'),
      vaultSettleMinProfitKntqWei: parseEther('5'),
      dryRun: false,
    });
    expect(openGw.sendSettleEpoch).not.toHaveBeenCalled();
    expect(rOpen.actions.filter((a) => a.action === 'settled_epoch')).toHaveLength(0);
  });

  it('isolates simulation or tx failure on one vault so other vaults still harvest and settle', async () => {
    const gateway = makeGateway({
      getVaultCount: vi.fn(() => Promise.resolve(2)),
      getVaultSnapshots: vi.fn(() =>
        Promise.resolve(
          new Map<Address, VaultOnChainSnapshot>([
            [
              VAULT_A,
              makeSnapshot(VAULT_A, {
                canSettleEpoch: true,
                totalPendingDepositsKntq: parseEther('25'),
              }),
            ],
            [
              VAULT_B,
              makeSnapshot(VAULT_B, {
                canSettleEpoch: true,
                totalPendingDepositsKntq: parseEther('30'),
              }),
            ],
          ]),
        ),
      ),
      sendSettleEpoch: vi.fn((vault: Address) => {
        if (vault === VAULT_A) {
          return Promise.reject(new Error('eth_call simulation reverted'));
        }
        return Promise.resolve(txHash(202));
      }),
    });

    const res = await runVaultCycle({
      pourAlphaVaultFactory: FACTORY_ADDR,
      gateway,
      vaultHarvestMinKntqWei: parseEther('1'),
      vaultSettleMinProfitKntqWei: parseEther('5'),
      dryRun: false,
      logger: { info: vi.fn(), warn: vi.fn() },
    });

    expect(gateway.sendSettleEpoch).toHaveBeenCalledTimes(2);
    expect(res.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ vault: VAULT_A, action: 'failed_settle' }),
        expect.objectContaining({ vault: VAULT_B, action: 'settled_epoch', txHash: txHash(202) }),
      ]),
    );
  });

  it('loads vault keeper config defaults/overrides, wires gateway/runner isolation, and logs alphaVaults at startup', async () => {
    const defaults = loadKeeperConfig({ NODE_ENV: 'development' });
    expect(defaults.contracts.pourAlphaVaultFactory).toBeNull();
    expect(defaults.vaultHarvestMinKntqWei).toBe(parseEther('1'));
    expect(defaults.vaultSettleMinProfitKntqWei).toBe(parseEther('5'));

    const custom = loadKeeperConfig({
      NODE_ENV: 'development',
      POUR_ALPHA_VAULT_FACTORY_ADDRESS: FACTORY_ADDR,
      KEEPER_VAULT_HARVEST_MIN_KNTQ_WEI: '2000000000000000000',
      KEEPER_VAULT_SETTLE_MIN_PROFIT_KNTQ_WEI: '10000000000000000000',
    });
    expect(custom.contracts.pourAlphaVaultFactory).toBe(FACTORY_ADDR);
    expect(custom.vaultHarvestMinKntqWei).toBe(parseEther('2'));
    expect(custom.vaultSettleMinProfitKntqWei).toBe(parseEther('10'));

    const readClient = {
      readContract: vi.fn(),
      multicall: vi.fn(),
      getBalance: vi.fn(() => Promise.resolve(parseEther('1'))),
      getBlock: vi.fn(() => Promise.resolve({ timestamp: 1_700_002_000n })),
      simulateContract: vi.fn(),
    } as unknown as PublicClient;

    const bundleOff = createViemKeeperGateway(defaults, createZeroQuoteProvider(), undefined, readClient);
    expect(bundleOff.vaultGateway).toBeNull();

    const bundleOn = createViemKeeperGateway(custom, createZeroQuoteProvider(), undefined, readClient);
    expect(bundleOn.vaultGateway).not.toBeNull();

    // Startup self-check logs alphaVaults=<count> when configured
    const infoLogs: string[] = [];
    const startupRes = await runKeeperStartupSelfCheck({
      keeperAddress: null,
      dryRun: true,
      getKeeperBalance: () => Promise.resolve(parseEther('1')),
      lowGasAlerter: new LowGasAlerter({ chainId: 99901, dryRun: true }),
      getAlphaVaultsCount: () => Promise.resolve(7),
      logger: { info: (msg) => infoLogs.push(msg), warn: vi.fn() },
    });
    expect(startupRes.alphaVaults).toBe(7);
    expect(infoLogs[0]).toContain('alphaVaults=7');

    // Runner isolation: vaultLoop error must not prevent buyback or other loops from completing
    const buybackCalled = vi.fn(() =>
      Promise.resolve({
        configLocked: false,
        pourToken: zeroAddress,
        pourPoolId: zeroHash,
        pendingHype: 0n,
        maxClipHype: 0n,
        cooldownSeconds: 0,
        lastBurnAt: 0,
        whype: zeroAddress,
      }),
    );
    const runner = new KeeperRunner({
      keeperAddress: null,
      getKeeperBalance: () => Promise.resolve(parseEther('1')),
      lowGasAlerter: new LowGasAlerter({ chainId: 99901, dryRun: true }),
      targetsProvider: {
        getTargets: () =>
          Promise.resolve({
            quoteAssets: [],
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
      arenaGateway: {
        getEpochState: vi.fn(),
        getTokenScore: vi.fn(),
        getReferrerScore: vi.fn(),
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
        getTokenState: vi.fn(() => Promise.resolve(null)),
        getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
        getFillerQuoteState: vi.fn(() => Promise.resolve(null)),
        quoteDexSwap: vi.fn(() => Promise.resolve(0n)),
        sendConvertAndDistribute: vi.fn(),
        sendEmergencyConvertWithTwap: vi.fn(),
      },
      buybackGateway: {
        getVaultState: buybackCalled,
        getPendingErc20State: vi.fn(() => Promise.resolve({ pending: 0n, lastConvertAt: 0 })),
        getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
        quoteErc20ToHypeOut: vi.fn(() => Promise.resolve(0n)),
        quoteHypeToPourOut: vi.fn(() => Promise.resolve(0n)),
        sendConvertErc20ToHype: vi.fn(),
        sendExecuteBuybackBurn: vi.fn(),
      },
      pourAlphaVaultFactory: FACTORY_ADDR,
      vaultGateway: makeGateway({
        getVaultCount: vi.fn(() => Promise.reject(new Error('factory RPC down'))),
      }),
      vaultHarvestMinKntqWei: parseEther('1'),
      vaultSettleMinProfitKntqWei: parseEther('5'),
      loopIntervalMs: 10_000,
      minFlushWei: 1n,
      minBurnHypeWei: 1n,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
    });

    const report = await runner.runOnce();
    expect(buybackCalled).toHaveBeenCalledTimes(1);
    expect(report.errors.some((e) => e.startsWith('vault_loop:'))).toBe(true);
  });

  it('executes chunked Multicall3 reads, filters non-KNTQ dividend rewards, and simulates writes on sendPublicClient in viem vaultGateway', async () => {
    const testPk = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as Hex;
    const keeperAddr = getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
    const dividendVaultAddr = getAddress('0x5555000000000000000000000000000000000005');
    const kntqAddr = getAddress(ELYSIUM_ADDRESSES.KNTQ);
    const nonKntqReward = getAddress('0x6666000000000000000000000000000000000006');

    const cfg = loadKeeperConfig({
      NODE_ENV: 'test',
      DRY_RUN: 'false',
      KEEPER_PRIVATE_KEY: testPk,
      HARD_ASSET_DIVIDEND_VAULT_ADDRESS: dividendVaultAddr,
      POUR_ALPHA_VAULT_FACTORY_ADDRESS: FACTORY_ADDR,
    });

    const readContract = vi.fn(({ functionName }: { functionName: string }) => {
      if (functionName === 'vaultCount') return Promise.resolve(2n);
      if (functionName === 'kntq') return Promise.resolve(kntqAddr);
      return Promise.resolve(0n);
    });

    const multicall = vi.fn(
      ({ contracts }: { contracts: readonly { functionName: string; args?: readonly unknown[] }[] }) => {
        const firstFn = contracts[0]?.functionName;
        if (firstFn === 'vaultAt') {
          return Promise.resolve(contracts.map((c) => (c.args?.[0] === 0n ? VAULT_A : VAULT_B)));
        }
        if (firstFn === 'getOpenPositions') {
          return Promise.resolve([
            { status: 'success', result: [TOKEN_A, TOKEN_B] },
            { status: 'success', result: false },
            { status: 'success', result: parseEther('500') },
            { status: 'success', result: parseEther('400') },
            { status: 'success', result: parseEther('1') },
            { status: 'success', result: 0n },
            { status: 'success', result: [0n, 0n] as const },
            { status: 'success', result: parseEther('0.8') },
          ]);
        }
        if (firstFn === 'tokenStates') {
          return Promise.resolve(
            contracts.map((c) => {
              const token = String(c.args?.[0] ?? '').toLowerCase();
              const rewardAsset = token === TOKEN_A.toLowerCase() ? kntqAddr : nonKntqReward;
              return {
                status: 'success',
                result: [kntqAddr, rewardAsset, 0n, 1n, 0n, 0n, 0n, 0, 0, true] as const,
              };
            }),
          );
        }
        if (firstFn === 'pendingReward') {
          return Promise.resolve(
            contracts.map(() => ({ status: 'success', result: parseEther('2.5') })),
          );
        }
        return Promise.resolve([]);
      },
    );

    const simulateContract = vi.fn((params: unknown) => Promise.resolve({ request: params }));
    const writeContract = vi.fn(() => Promise.resolve(txHash(901)));

    const readClient = {
      readContract,
      multicall,
      getBalance: vi.fn(() => Promise.resolve(parseEther('1'))),
      getBlock: vi.fn(() => Promise.resolve({ timestamp: 1_700_002_000n })),
      simulateContract: vi.fn(),
    } as unknown as PublicClient;

    const sendClient = {
      simulateContract,
      getTransactionCount: vi.fn(() => Promise.resolve(0)),
      getGasPrice: vi.fn(() => Promise.resolve(1_000_000_000n)),
      getTransactionReceipt: vi.fn(() =>
        Promise.resolve({ transactionHash: txHash(901), status: 'success' as const }),
      ),
    } as unknown as PublicClient;

    const txManager = new KeeperTxManager({
      accountAddress: keeperAddr,
      maxFeePerGasWei: 50_000_000_000n,
      getPendingNonce: () => Promise.resolve(0),
      getGasPrice: () => Promise.resolve(1_000_000_000n),
      getTransactionReceipt: () =>
        Promise.resolve({ transactionHash: txHash(901), status: 'success' }),
    });

    const bundle = createViemKeeperGateway(cfg, createZeroQuoteProvider(), undefined, readClient, undefined, {
      sendPublicClient: sendClient,
      walletClient: { writeContract } as unknown as WalletClient,
      txManager,
    });

    const vg = bundle.vaultGateway!;
    expect(await vg.getVaultCount()).toBe(2);
    expect(await vg.getVaultsAt([0, 1])).toEqual([VAULT_A, VAULT_B]);

    const snaps = await vg.getVaultSnapshots([VAULT_A]);
    expect(snaps.get(VAULT_A)?.openPositions).toEqual([TOKEN_A, TOKEN_B]);

    const pending = await vg.getPendingDividends([
      { vault: VAULT_A, token: TOKEN_A },
      { vault: VAULT_A, token: TOKEN_B },
    ]);
    // TOKEN_A has KNTQ reward -> included; TOKEN_B has non-KNTQ reward -> filtered out!
    expect(pending.get(vaultDividendPairKey(VAULT_A, TOKEN_A))).toBe(parseEther('2.5'));
    expect(pending.has(vaultDividendPairKey(VAULT_A, TOKEN_B))).toBe(false);

    const hHash = await vg.sendHarvestDividends(VAULT_A, TOKEN_A);
    const sHash = await vg.sendSettleEpoch(VAULT_A);
    expect(hHash).toBe(txHash(901));
    expect(sHash).toBe(txHash(901));
    expect(simulateContract).toHaveBeenCalledTimes(2);
    expect(readClient.simulateContract).not.toHaveBeenCalled();
    expect(writeContract).toHaveBeenCalledTimes(2);
  });

  it('retries factory.kntq() on subsequent calls after a transient RPC error instead of pinning fallback', async () => {
    const dividendVaultAddr = getAddress('0x5555000000000000000000000000000000000005');
    const customKntq = getAddress('0x9999000000000000000000000000000000009999');
    let failKntq = true;
    let kntqCalls = 0;

    const cfg = loadKeeperConfig({
      NODE_ENV: 'test',
      DRY_RUN: 'true',
      HARD_ASSET_DIVIDEND_VAULT_ADDRESS: dividendVaultAddr,
      POUR_ALPHA_VAULT_FACTORY_ADDRESS: FACTORY_ADDR,
    });

    const readClient = {
      readContract: vi.fn(({ functionName }: { functionName: string }) => {
        if (functionName === 'kntq') {
          kntqCalls += 1;
          if (failKntq) {
            return Promise.reject(new Error('transient RPC timeout'));
          }
          return Promise.resolve(customKntq);
        }
        return Promise.resolve(0n);
      }),
      multicall: vi.fn(({ contracts }: { contracts: readonly { functionName: string }[] }) => {
        if (contracts[0]?.functionName === 'tokenStates') {
          return Promise.resolve([
            {
              status: 'success',
              result: [customKntq, customKntq, 0n, 1n, 0n, 0n, 0n, 0, 0, true] as const,
            },
          ]);
        }
        if (contracts[0]?.functionName === 'pendingReward') {
          return Promise.resolve([{ status: 'success', result: parseEther('4') }]);
        }
        return Promise.resolve([]);
      }),
      getBalance: vi.fn(() => Promise.resolve(parseEther('1'))),
      getBlock: vi.fn(() => Promise.resolve({ timestamp: 1_700_002_000n })),
      simulateContract: vi.fn(),
    } as unknown as PublicClient;

    const bundle = createViemKeeperGateway(cfg, createZeroQuoteProvider(), undefined, readClient);
    const vg = bundle.vaultGateway!;

    // Call 1: factory.kntq() fails transiently -> uses fallback for this call without pinning cache
    const first = await vg.getPendingDividends([{ vault: VAULT_A, token: TOKEN_A }]);
    expect(first.has(vaultDividendPairKey(VAULT_A, TOKEN_A))).toBe(false);
    const callsAfterFirst = kntqCalls;

    // Call 2: factory.kntq() is retried, succeeds with customKntq, and matches TOKEN_A
    failKntq = false;
    const second = await vg.getPendingDividends([{ vault: VAULT_A, token: TOKEN_A }]);
    expect(second.get(vaultDividendPairKey(VAULT_A, TOKEN_A))).toBe(parseEther('4'));
    expect(kntqCalls).toBe(callsAfterFirst + 1);
  });
});
