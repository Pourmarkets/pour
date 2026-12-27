import { EPOCH_DURATION } from '@pour/shared';
import type { IndexerDbHandle } from '@pour/indexer/db';
import { describe, expect, it, vi } from 'vitest';
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  getAddress,
  parseEther,
  parseGwei,
  zeroAddress,
  zeroHash,
} from 'viem';
import { LowGasAlerter } from '../alerts.js';
import { loadKeeperConfig } from '../config.js';
import {
  PostgresKeeperTargetsProvider,
  createViemKeeperGateway,
  createZeroQuoteProvider,
  queryRecentFillerFillsSummary,
} from '../gateway.js';
import { runKeeperStartupSelfCheck, startKeeperService } from '../index.js';
import { KeeperRunner, keeperStallAlertKey } from '../runner.js';
import { KeeperTxManager } from '../txManager.js';

// Synthetic test-only key and addresses (never real deployed contracts or wallets)
const TEST_PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const KEEPER_ADDR = getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');

function makeSyntheticContracts(prefixHex: string) {
  const addr = (suffix: string): Address => getAddress(`0x${prefixHex}${'0'.repeat(36 - suffix.length)}${suffix}`);
  return {
    launchFactory: addr('01'),
    launchHook: addr('02'),
    zapRouter: addr('03'),
    dividendVault: addr('04'),
    socialFeeVault: addr('05'),
    referralVault: addr('06'),
    dailyArena: addr('07'),
    pourBuybackVault: addr('08'),
    assetRegistry: addr('09'),
    hardAssetFiller: addr('0a'),
  };
}

const GEN_A_CONTRACTS = makeSyntheticContracts('1010');
const GEN_B_CONTRACTS = makeSyntheticContracts('2020');
const V4_CONTRACTS = makeSyntheticContracts('4040');

const MULTI_DEPLOYMENTS_JSON = JSON.stringify([
  {
    id: 'gen-a',
    startBlock: '1000',
    isDefault: false,
    supportsCto: false,
    supportsMultiAssetArena: false,
    contracts: GEN_A_CONTRACTS,
  },
  {
    id: 'gen-b',
    startBlock: '2000',
    isDefault: false,
    supportsCto: false,
    supportsMultiAssetArena: false,
    contracts: GEN_B_CONTRACTS,
  },
  {
    id: 'v4',
    startBlock: '3000',
    isDefault: true,
    supportsCto: true,
    supportsMultiAssetArena: true,
    supportsAutoPushTeamFees: true,
    contracts: V4_CONTRACTS,
  },
]);

function txHashFor(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}`;
}

function createStubGateways() {
  return {
    arenaGateway: {
      getEpochState: vi.fn((epoch: bigint) =>
        Promise.resolve({
          epoch,
          finalized: true,
          potHype: 0n,
          leadingToken: zeroAddress as Address,
          leadingTokenScore: 0n,
          topReferrers: [] as Address[],
          pendingHookArenaPot: 0n,
        }),
      ),
      getTokenScore: vi.fn((_epoch: bigint, _token: Address) => Promise.resolve(0n)),
      getReferrerScore: vi.fn((_epoch: bigint, _referrer: Address) => Promise.resolve(0n)),
      sendFlushArenaPot: vi.fn((_epoch: bigint) => Promise.resolve(txHashFor(1))),
      sendProposeTokenWinner: vi.fn((_epoch: bigint, _token: Address) => Promise.resolve(txHashFor(2))),
      sendProposeTopReferrer: vi.fn((_epoch: bigint, _referrer: Address) => Promise.resolve(txHashFor(3))),
      sendFinalizeEpoch: vi.fn((_epoch: bigint) => Promise.resolve(txHashFor(4))),
    },
    hookGateway: {
      getPendingProtocolFees: vi.fn((_asset: Address) => Promise.resolve({ pour: 0n, treasury: 0n })),
      getPendingArenaPot: vi.fn((_epoch: bigint) => Promise.resolve(0n)),
      getPendingPoolCreatorFees: vi.fn((_poolId: Hex) => Promise.resolve(0n)),
      getPendingReferralFees: vi.fn((_referrer: Address, _quoteAsset: Address) => Promise.resolve(0n)),
      getTokenBuybackState: vi.fn((_token: Address, _quoteAsset: Address) => Promise.resolve({ pending: 0n, lastBuybackAt: 0 })),
      getQuoteAssetConfig: vi.fn((_asset: Address) => Promise.resolve(null)),
      quoteTokenBuybackOut: vi.fn(() => Promise.resolve(0n)),
      sendFlushProtocolFees: vi.fn((_asset: Address) => Promise.resolve(txHashFor(5))),
      sendFlushArenaPot: vi.fn((_epoch: bigint) => Promise.resolve(txHashFor(6))),
      sendFlushPoolCreatorFees: vi.fn((_poolId: Hex) => Promise.resolve(txHashFor(7))),
      sendFlushReferralFees: vi.fn((_referrer: Address, _quoteAsset: Address) => Promise.resolve(txHashFor(8))),
      sendExecuteTokenBuybackBurn: vi.fn(() => Promise.resolve(txHashFor(9))),
    },
    dividendGateway: {
      getTokenState: vi.fn(() => Promise.resolve(null)),
      getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
      getFillerQuoteState: vi.fn(() => Promise.resolve(null)),
      quoteDexSwap: vi.fn(() => Promise.resolve(0n)),
      sendConvertAndDistribute: vi.fn(() => Promise.resolve(txHashFor(10))),
      sendEmergencyConvertWithTwap: vi.fn(() => Promise.resolve(txHashFor(11))),
    },
    buybackGateway: {
      getVaultState: vi.fn(() =>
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
      ),
      getPendingErc20State: vi.fn(() => Promise.resolve({ pending: 0n, lastConvertAt: 0 })),
      getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
      quoteErc20ToHypeOut: vi.fn(() => Promise.resolve(0n)),
      quoteHypeToPourOut: vi.fn(() => Promise.resolve(0n)),
      sendConvertErc20ToHype: vi.fn(() => Promise.resolve(txHashFor(12))),
      sendExecuteBuybackBurn: vi.fn(() => Promise.resolve(txHashFor(13))),
    },
  };
}

describe('multi-deployment keeper', () => {
  it('parses POUR_DEPLOYMENTS_JSON with gen-a, gen-b, v4 and preserves single-deployment fallback', () => {
    const multiCfg = loadKeeperConfig({
      NODE_ENV: 'production',
      RPC_URL: 'https://elysium-mainnet.g.alchemy.com/v2/keyed',
      KEEPER_PRIVATE_KEY: TEST_PK,
      POUR_DEPLOYMENTS_JSON: MULTI_DEPLOYMENTS_JSON,
    });

    expect(multiCfg.deployments.map((d) => d.id)).toEqual(['gen-a', 'gen-b', 'v4']);
    expect(multiCfg.deployments[0]).toMatchObject({
      id: 'gen-a',
      startBlock: 1000n,
      isDefault: false,
      supportsCto: false,
      supportsMultiAssetArena: false,
      supportsAutoPushTeamFees: false,
      contracts: {
        launchHook: GEN_A_CONTRACTS.launchHook,
        dailyArena: GEN_A_CONTRACTS.dailyArena,
        dividendVault: GEN_A_CONTRACTS.dividendVault,
      },
    });
    expect(multiCfg.deployments[1]).toMatchObject({
      id: 'gen-b',
      startBlock: 2000n,
      isDefault: false,
      supportsMultiAssetArena: false,
      supportsAutoPushTeamFees: false,
    });
    expect(multiCfg.deployments[2]).toMatchObject({
      id: 'v4',
      startBlock: 3000n,
      isDefault: true,
      supportsCto: true,
      supportsMultiAssetArena: true,
      supportsAutoPushTeamFees: true,
    });
    // Default contracts mirror v4
    expect(multiCfg.contracts.launchHook).toBe(V4_CONTRACTS.launchHook);
    expect(multiCfg.contracts.dailyArena).toBe(V4_CONTRACTS.dailyArena);

    // Fallback when POUR_DEPLOYMENTS_JSON is absent synthesizes single v4 deployment
    const fallbackCfg = loadKeeperConfig({
      NODE_ENV: 'development',
      LAUNCH_HOOK_ADDRESS: V4_CONTRACTS.launchHook,
      ASSET_REGISTRY_ADDRESS: V4_CONTRACTS.assetRegistry,
      HARD_ASSET_DIVIDEND_VAULT_ADDRESS: V4_CONTRACTS.dividendVault,
      DAILY_ARENA_ADDRESS: V4_CONTRACTS.dailyArena,
      POUR_BUYBACK_VAULT_ADDRESS: V4_CONTRACTS.pourBuybackVault,
    });
    expect(fallbackCfg.deployments).toHaveLength(1);
    expect(fallbackCfg.deployments[0]).toMatchObject({
      id: 'v4',
      startBlock: 0n,
      isDefault: true,
      supportsCto: true,
      supportsMultiAssetArena: true,
      contracts: {
        launchHook: V4_CONTRACTS.launchHook,
        dailyArena: V4_CONTRACTS.dailyArena,
        dividendVault: V4_CONTRACTS.dividendVault,
      },
    });
    expect(fallbackCfg.contracts).toEqual(fallbackCfg.deployments[0]!.contracts);
  });

  it('isolates multi-deployment execution so an error in gen-a never prevents gen-b or v4 from executing', async () => {
    const alerter = new LowGasAlerter({ chainId: 99901, dryRun: true, logger: { warn: vi.fn() } });
    const genBExecuted: string[] = [];
    const v4Executed: string[] = [];

    const genAGateways = createStubGateways();
    const genBGateways = createStubGateways();
    genBGateways.hookGateway.getPendingProtocolFees.mockResolvedValue({
      pour: parseEther('1'),
      treasury: 0n,
    });
    genBGateways.hookGateway.sendFlushProtocolFees.mockImplementation((asset: Address) => {
      genBExecuted.push(asset);
      return Promise.resolve(txHashFor(21));
    });

    const v4Gateways = createStubGateways();
    v4Gateways.hookGateway.getPendingProtocolFees.mockResolvedValue({
      pour: parseEther('2'),
      treasury: 0n,
    });
    v4Gateways.hookGateway.sendFlushProtocolFees.mockImplementation((asset: Address) => {
      v4Executed.push(asset);
      return Promise.resolve(txHashFor(41));
    });

    const commonOpts = {
      keeperAddress: null,
      getKeeperBalance: () => Promise.resolve(parseEther('1')),
      lowGasAlerter: alerter,
      loopIntervalMs: 60_000,
      minFlushWei: parseEther('0.01'),
      minBurnHypeWei: parseEther('0.1'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => 1_800_000_000,
    };

    const emptyTargets = {
      quoteAssets: [zeroAddress],
      erc20QuoteAssets: [],
      arenaEpochs: [],
      poolIds: [],
      referralTargets: [],
      dividendTokens: [],
      buybackCandidates: [],
      arenaCandidateTokens: [],
      arenaCandidateReferrers: [],
    };

    const genARunner = new KeeperRunner({
      ...commonOpts,
      deploymentId: 'gen-a',
      targetsProvider: {
        getTargets: () => Promise.reject(new Error('gen-a DB timeout')),
      },
      ...genAGateways,
      arenaAssetGateway: null,
    });
    const genBRunner = new KeeperRunner({
      ...commonOpts,
      deploymentId: 'gen-b',
      targetsProvider: { getTargets: () => Promise.resolve(emptyTargets) },
      ...genBGateways,
      arenaAssetGateway: null,
    });
    const v4Runner = new KeeperRunner({
      ...commonOpts,
      deploymentId: 'v4',
      targetsProvider: { getTargets: () => Promise.resolve(emptyTargets) },
      ...v4Gateways,
    });

    const [repA, repB, repV4] = await Promise.all([
      genARunner.runOnce(),
      genBRunner.runOnce(),
      v4Runner.runOnce(),
    ]);

    expect(repA.errors).toHaveLength(1);
    expect(repA.errors[0]).toContain('gen-a DB timeout');
    expect(repB.errors).toEqual([]);
    expect(repV4.errors).toEqual([]);
    expect(genBExecuted).toEqual([zeroAddress]);
    expect(v4Executed).toEqual([zeroAddress]);
  });

  it('shares one KeeperTxManager across gen-a, gen-b, and v4 gateways with monotonic nonces and zero collisions', async () => {
    const config = loadKeeperConfig({
      NODE_ENV: 'development',
      DRY_RUN: 'false',
      KEEPER_PRIVATE_KEY: TEST_PK,
      POUR_DEPLOYMENTS_JSON: MULTI_DEPLOYMENTS_JSON,
    });

    const recordedSubmissions: Array<{ address: Address; functionName: string; nonce: number }> = [];
    const receiptHashes = new Set<Hex>();
    let hashCounter = 100;

    const getPendingNonce = vi.fn(() => Promise.resolve(50));
    const sharedTxManager = new KeeperTxManager({
      accountAddress: KEEPER_ADDR,
      maxFeePerGasWei: parseGwei('50'),
      getPendingNonce,
      getGasPrice: () => Promise.resolve(parseGwei('1')),
      getTransactionReceipt: (hash) =>
        Promise.resolve(receiptHashes.has(hash) ? { transactionHash: hash, status: 'success' } : null),
      receiptTimeoutMs: 200,
      pollIntervalMs: 10,
      sleep: () => Promise.resolve(),
    });

    const mockPublicClient = {
      simulateContract: vi.fn((args: { address: Address; functionName: string; nonce: number }) =>
        Promise.resolve({ request: args }),
      ),
    } as unknown as PublicClient;

    const mockWalletClient = {
      writeContract: vi.fn(
        async (req: { address: Address; functionName: string; nonce: number }) => {
          // Small async yield to verify serialization even under concurrent invocations
          await Promise.resolve();
          recordedSubmissions.push({
            address: req.address,
            functionName: req.functionName,
            nonce: req.nonce,
          });
          const hash = txHashFor(++hashCounter);
          receiptHashes.add(hash);
          return hash;
        },
      ),
    } as unknown as WalletClient;

    const gatewaysByDep = new Map(
      config.deployments.map((dep) => [
        dep.id,
        createViemKeeperGateway(config, createZeroQuoteProvider(), undefined, mockPublicClient, undefined, {
          txManager: sharedTxManager,
          walletClient: mockWalletClient,
          contracts: dep.contracts,
          deploymentId: dep.id,
        }),
      ]),
    );

    const [h1, h2, h3, h4] = await Promise.all([
      gatewaysByDep.get('v4')!.hookGateway.sendFlushProtocolFees(zeroAddress),
      gatewaysByDep.get('gen-a')!.arenaGateway.sendFinalizeEpoch(20806n),
      gatewaysByDep.get('gen-b')!.arenaGateway.sendFinalizeEpoch(20806n),
      gatewaysByDep.get('gen-a')!.hookGateway.sendFlushProtocolFees(zeroAddress),
    ]);

    expect(new Set([h1, h2, h3, h4]).size).toBe(4);
    expect(getPendingNonce).toHaveBeenCalledTimes(1);
    expect(recordedSubmissions.map((s) => s.nonce)).toEqual([50, 51, 52, 53]);
    expect(sharedTxManager.getTrackedNonce()).toBe(54);

    // Arena txs from gen-a and gen-b jump ahead of the second routine flush while targeting each deployment's contracts
    expect(recordedSubmissions[0]).toMatchObject({
      address: V4_CONTRACTS.launchHook,
      functionName: 'flushProtocolFees',
    });
    expect(recordedSubmissions[1]).toMatchObject({
      address: GEN_A_CONTRACTS.dailyArena,
      functionName: 'finalizeEpoch',
    });
    expect(recordedSubmissions[2]).toMatchObject({
      address: GEN_B_CONTRACTS.dailyArena,
      functionName: 'finalizeEpoch',
    });
    expect(recordedSubmissions[3]).toMatchObject({
      address: GEN_A_CONTRACTS.launchHook,
      functionName: 'flushProtocolFees',
    });
  });

  it('catches up missed unfinalized past Arena epochs in ascending order on gen-a while skipping arenaAssetLoop', async () => {
    const currentEpoch = 20807n;
    const nowSeconds = Number(currentEpoch * EPOCH_DURATION) + 3_600;
    const capturedWheres: unknown[] = [];

    let selectIdx = 0;
    const makeChain = (rows: unknown[]) => ({
      from: () => ({
        where: (clause: unknown) => {
          capturedWheres.push(clause);
          return {
            groupBy: () => ({
              orderBy: () => ({
                limit: () => Promise.resolve(rows),
              }),
            }),
            orderBy: () => ({
              limit: () => Promise.resolve(rows),
            }),
            limit: () => Promise.resolve(rows),
          };
        },
      }),
    });

    const mockDb = {
      select: () => {
        const idx = selectIdx++ % 5;
        if (idx === 0) return makeChain([]); // tokens
        if (idx === 1) return makeChain([]); // swaps referral targets
        if (idx === 2) {
          // Return unsorted + duplicate past unfinalized epochs to verify ascending dedupe
          return makeChain([{ epoch: '20806' }, { epoch: '20805' }, { epoch: '20806' }]);
        }
        return makeChain([]); // dailyArenaEntries (token + referrer)
      },
    };

    const targetsProvider = new PostgresKeeperTargetsProvider(mockDb as never, 'gen-a');
    const snapshot = await targetsProvider.getTargets(nowSeconds);
    expect(snapshot.arenaEpochs).toEqual([20805n, 20806n, 20807n]);
    expect(capturedWheres).toHaveLength(5);

    // Also verify filler fills summary scopes by deploymentId without throwing
    const fillerDb = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve([]),
        }),
      }),
    };
    const fillsSummary = await queryRecentFillerFillsSummary(fillerDb as never, nowSeconds - 86_400, 'gen-a');
    expect(fillsSummary.size).toBe(0);

    // Run gen-a runner with arenaAssetGateway=null (supportsMultiAssetArena=false)
    const finalizedOrder: bigint[] = [];
    const genAGateways = createStubGateways();
    genAGateways.arenaGateway.getEpochState.mockImplementation((epoch: bigint) =>
      Promise.resolve({
        epoch,
        finalized: false,
        potHype: epoch < currentEpoch ? parseEther('1.5') : parseEther('0.5'),
        leadingToken: getAddress('0x111111111111111111111111111111111111901d'),
        leadingTokenScore: 100n,
        topReferrers: [],
        pendingHookArenaPot: 0n,
      }),
    );
    genAGateways.arenaGateway.sendFinalizeEpoch.mockImplementation((epoch: bigint) => {
      finalizedOrder.push(epoch);
      return Promise.resolve(txHashFor(Number(epoch)));
    });

    const runner = new KeeperRunner({
      deploymentId: 'gen-a',
      keeperAddress: null,
      getKeeperBalance: () => Promise.resolve(parseEther('1')),
      lowGasAlerter: new LowGasAlerter({ chainId: 99901, dryRun: true }),
      targetsProvider,
      ...genAGateways,
      arenaAssetGateway: null,
      loopIntervalMs: 60_000,
      minFlushWei: parseEther('0.01'),
      minBurnHypeWei: parseEther('0.1'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => nowSeconds,
    });

    const report = await runner.runOnce();
    expect(finalizedOrder).toEqual([20805n, 20806n]);
    expect(report.arenaActions.map((a) => `${a.epoch.toString()}:${a.action}`)).toEqual([
      '20805:finalized',
      '20806:finalized',
      '20807:skipped_epoch_active',
    ]);
    expect(report.arenaAssetActions).toEqual([]);
  });

  it('fires deployment-scoped [ALERT][keeper] on >6h stall, resolves on recovery, and logs one startup line per deployment', async () => {
    let chainNow = Number(20807n * EPOCH_DURATION) + 7_200;
    const sentTexts: string[] = [];
    const runnerWarnings: string[] = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
      sentTexts.push(body.text ?? '');
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    const alerter = new LowGasAlerter({
      chainId: 99901,
      telegramBotToken: 'ops-bot',
      telegramChatId: '-100777',
      dryRun: false,
      nowMs: () => chainNow * 1_000,
      fetchImpl: fetchMock as unknown as typeof fetch,
      logger: { warn: vi.fn() },
    });

    // gen-a has an unfinalized past Arena epoch that keeps failing finalization
    let failGenAFinalize = true;
    const genAGateways = createStubGateways();
    genAGateways.arenaGateway.getEpochState.mockImplementation((epoch: bigint) =>
      Promise.resolve({
        epoch,
        finalized: false,
        potHype: parseEther('2'),
        leadingToken: getAddress('0x111111111111111111111111111111111111901d'),
        leadingTokenScore: 10n,
        topReferrers: [],
        pendingHookArenaPot: 0n,
      }),
    );
    genAGateways.arenaGateway.sendFinalizeEpoch.mockImplementation(() => {
      if (failGenAFinalize) return Promise.reject(new Error('Unauthorized'));
      return Promise.resolve(txHashFor(999));
    });

    // gen-b has a pending hook flush in dry-run-like / failing state that later clears
    let genBHasPendingFlush = true;
    const genBGateways = createStubGateways();
    genBGateways.hookGateway.getPendingProtocolFees.mockImplementation(() =>
      Promise.resolve({ pour: genBHasPendingFlush ? parseEther('1') : 0n, treasury: 0n }),
    );
    genBGateways.hookGateway.sendFlushProtocolFees.mockRejectedValue(new Error('temporary revert'));

    const genARunner = new KeeperRunner({
      deploymentId: 'gen-a',
      keeperAddress: null,
      getKeeperBalance: () => Promise.resolve(parseEther('1')),
      getChainTimestamp: () => Promise.resolve(chainNow),
      lowGasAlerter: alerter,
      logger: { warn: (m) => runnerWarnings.push(m) },
      targetsProvider: {
        getTargets: () =>
          Promise.resolve({
            quoteAssets: [],
            erc20QuoteAssets: [],
            arenaEpochs: [20806n],
            poolIds: [],
            referralTargets: [],
            dividendTokens: [],
            buybackCandidates: [],
            arenaCandidateTokens: [],
            arenaCandidateReferrers: [],
          }),
      },
      ...genAGateways,
      arenaAssetGateway: null,
      loopIntervalMs: 60_000,
      minFlushWei: parseEther('0.01'),
      minBurnHypeWei: parseEther('0.1'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      stallAlertSeconds: 21_600,
    });

    const genBRunner = new KeeperRunner({
      deploymentId: 'gen-b',
      keeperAddress: null,
      getKeeperBalance: () => Promise.resolve(parseEther('1')),
      getChainTimestamp: () => Promise.resolve(chainNow),
      lowGasAlerter: alerter,
      logger: { warn: (m) => runnerWarnings.push(m) },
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
      ...genBGateways,
      arenaAssetGateway: null,
      loopIntervalMs: 60_000,
      minFlushWei: parseEther('0.01'),
      minBurnHypeWei: parseEther('0.1'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      stallAlertSeconds: 21_600,
    });

    // Initial tick sets baseline timestamps
    await genARunner.runOnce();
    await genBRunner.runOnce();
    expect(sentTexts).toHaveLength(0);

    // Advance past 6h -> both deployments emit independent alerts with deployment=<id>
    chainNow += 21_601;
    await genARunner.runOnce();
    await genBRunner.runOnce();

    expect(runnerWarnings.some((m) => m.includes('[ALERT][keeper]') && m.includes('deployment=gen-a'))).toBe(true);
    expect(runnerWarnings.some((m) => m.includes('[ALERT][keeper]') && m.includes('deployment=gen-b'))).toBe(true);
    expect(sentTexts).toHaveLength(2);
    expect(sentTexts[0]).toContain('[ALERT][keeper] deployment=gen-a');
    expect(sentTexts[0]).toContain('1 unfinalized arena epoch(s)');
    expect(sentTexts[1]).toContain('[ALERT][keeper] deployment=gen-b');
    expect(sentTexts[1]).toContain('1 hook flush/buyback(s)');

    // gen-a tx lands -> resolves ONLY gen-a
    chainNow += 60;
    failGenAFinalize = false;
    await genARunner.runOnce();
    expect(sentTexts).toHaveLength(3);
    expect(sentTexts[2]).toContain(`RESOLVED [${keeperStallAlertKey('gen-a')}]`);

    // gen-b pending work clears externally -> resolves gen-b
    chainNow += 60;
    genBHasPendingFlush = false;
    await genBRunner.runOnce();
    expect(sentTexts).toHaveLength(4);
    expect(sentTexts[3]).toContain(`RESOLVED [${keeperStallAlertKey('gen-b')}]`);

    // Startup self-check emits one structured line per deployment and skips arenaAsset reads on gen-a/gen-b
    const startupInfos: string[] = [];
    const readFunctionsByAddress: Array<{ address: Address; functionName: string }> = [];
    const infoSpy = vi.spyOn(console, 'info').mockImplementation((msg?: unknown) => {
      startupInfos.push(String(msg ?? ''));
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const mockPublicClient = {
        getBalance: vi.fn(() => Promise.resolve(parseEther('5'))),
        getBlockNumber: vi.fn(() => Promise.resolve(30_000_000n)),
        getBlock: vi.fn(() => Promise.resolve({ timestamp: BigInt(chainNow) })),
        readContract: vi.fn((args: { address: Address; functionName: string }) => {
          readFunctionsByAddress.push({ address: args.address, functionName: args.functionName });
          if (args.functionName === 'epochFinalized') return Promise.resolve(true);
          if (args.functionName === 'getTopReferrers') return Promise.resolve([]);
          if (args.functionName === 'leadingToken') return Promise.resolve(zeroAddress);
          if (args.functionName === 'configLocked') return Promise.resolve(false);
          if (args.functionName === 'pourToken' || args.functionName === 'pourQuoteAsset' || args.functionName === 'whype') {
            return Promise.resolve(zeroAddress);
          }
          if (args.functionName === 'pourPoolId') return Promise.resolve(zeroHash);
          if (args.functionName === 'getAssetConfig') {
            return Promise.resolve({
              minConvertAmount: 0n,
              maxClipQuote: 0n,
              cooldownSeconds: 0n,
              maxImpactBps: 0n,
            });
          }
          if (args.functionName === 'getPairRoute') {
            return Promise.resolve({ venue: 0, maxClipQuote: 0n });
          }
          return Promise.resolve(0n);
        }),
      } as unknown as PublicClient;

      const blockByDep: Record<string, bigint> = {
        'gen-a': 10_001n,
        'gen-b': 20_002n,
        v4: 30_003n,
      };
      let stateReadIdx = 0;
      const stateOrder = ['gen-a', 'gen-b', 'v4'];
      const fakeDbHandle = {
        db: {
          select: (fields: Record<string, unknown>) => ({
            from: () => ({
              where: () => {
                if ('lastIndexedBlock' in fields) {
                  const dep = stateOrder[stateReadIdx++] ?? 'v4';
                  return { limit: () => Promise.resolve([{ lastIndexedBlock: blockByDep[dep] }]) };
                }
                return {
                  orderBy: () => ({ limit: () => Promise.resolve([]) }),
                  limit: () => Promise.resolve([]),
                };
              },
            }),
          }),
          selectDistinct: () => ({
            from: () => ({
              where: () => ({ limit: () => Promise.resolve([]) }),
            }),
          }),
        },
        sql: {},
        close: vi.fn(() => Promise.resolve()),
      } as unknown as IndexerDbHandle;

      const service = await startKeeperService(
        {
          NODE_ENV: 'test',
          DRY_RUN: 'true',
          KEEPER_ADDRESS: KEEPER_ADDR,
          KEEPER_LOOP_INTERVAL_MS: '60000',
          POUR_DEPLOYMENTS_JSON: MULTI_DEPLOYMENTS_JSON,
        },
        {
          dbHandle: fakeDbHandle,
          publicClient: mockPublicClient,
          skipChainIdCheck: true,
        },
      );

      expect(service.runners.size).toBe(3);
      expect(service.runner).toBe(service.runners.get('v4'));

      const startupLines = startupInfos.filter((line) => line.startsWith('[keeper][startup]'));
      expect(startupLines).toHaveLength(3);
      expect(startupLines[0]).toContain(
        `[keeper][startup] deployment=gen-a address=${KEEPER_ADDR} balance=5 HYPE lastProcessedBlock=10001 pendingConversions=0 pendingArenaEpochs=0 pendingArenaAssets=none dryRun=true`,
      );
      expect(startupLines[1]).toContain(
        `[keeper][startup] deployment=gen-b address=${KEEPER_ADDR} balance=5 HYPE lastProcessedBlock=20002 pendingConversions=0 pendingArenaEpochs=0 pendingArenaAssets=none dryRun=true`,
      );
      expect(startupLines[2]).toContain(
        `[keeper][startup] deployment=v4 address=${KEEPER_ADDR} balance=5 HYPE lastProcessedBlock=30003 pendingConversions=0 pendingArenaEpochs=0 pendingArenaAssets=none dryRun=true`,
      );

      // Verify gen-a and gen-b NEVER called v4/v5-only DailyArena or auto-push LaunchHook functions
      const v4OnlyFns = new Set([
        'pendingAssetPot',
        'pendingArenaAssetPot',
        'getArenaAssetConfig',
        'pendingWinnerBuybackHype',
        'convertAssetToHype',
        'dispatchWinnerBuyback',
        'pushTeamFees',
        'teamClaimable',
        'getTeamSplits',
      ]);
      const forbiddenCalls = readFunctionsByAddress.filter(
        (call) =>
          v4OnlyFns.has(call.functionName) &&
          (call.address === GEN_A_CONTRACTS.dailyArena ||
            call.address === GEN_A_CONTRACTS.launchHook ||
            call.address === GEN_B_CONTRACTS.dailyArena ||
            call.address === GEN_B_CONTRACTS.launchHook),
      );
      expect(forbiddenCalls).toEqual([]);

      // Also test runKeeperStartupSelfCheck directly with pendingArenaEpochs
      const directInfos: string[] = [];
      const selfCheck = await runKeeperStartupSelfCheck({
        deploymentId: 'gen-a',
        keeperAddress: KEEPER_ADDR,
        dryRun: false,
        getKeeperBalance: () => Promise.resolve(parseEther('1.25')),
        lowGasAlerter: new LowGasAlerter({ chainId: 99901, dryRun: true }),
        getLastProcessedBlock: () => Promise.resolve(12345n),
        getPendingConversionsCount: () => Promise.resolve(2),
        getPendingArenaEpochsCount: () => Promise.resolve(1),
        logger: { info: (m) => directInfos.push(m), warn: vi.fn() },
      });
      expect(selfCheck).toEqual({
        deploymentId: 'gen-a',
        balanceWei: parseEther('1.25'),
        lastProcessedBlock: 12345n,
        pendingConversions: 2,
        pendingArenaEpochs: 1,
        pendingArenaAssets: [],
      });
      expect(directInfos[0]).toContain('deployment=gen-a');
      expect(directInfos[0]).toContain('pendingArenaEpochs=1');

      await service.shutdown();
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
