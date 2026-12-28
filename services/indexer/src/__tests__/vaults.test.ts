import { PGlite } from '@electric-sql/pglite';
import {
  ALPHA_VAULT_LOCKUP_SECONDS,
  ALPHA_VAULT_NAV_PRECISION,
  ELYSIUM_ADDRESSES,
  POUR_ALPHA_VAULT_ABI,
  POUR_ALPHA_VAULT_FACTORY_ABI,
  computeHwmFeePreview,
  computeVaultCapacityRemaining,
  computeVaultNavPerShare,
} from '@pour/shared';
import { asc, eq } from 'drizzle-orm';
import { drizzle, type PgliteQueryResultHKT } from 'drizzle-orm/pglite';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type Address,
  type Hex,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  keccak256,
  parseAbiParameters,
  toBytes,
  zeroAddress,
} from 'viem';
import { loadIndexerConfig } from '../config.js';
import * as schema from '../db/schema.js';
import {
  type DecodedPourEvent,
  type DecoderContracts,
  type RawRpcLog,
  decodePourLog,
  getWatchedAddresses,
} from '../decoder.js';
import { ElysiumIndexer, type IndexerRpcClient, type RpcBlockHeader } from '../ingest.js';
import { InMemoryIndexerStore, PostgresIndexerStore } from '../store.js';

const require = createRequire(import.meta.url);
const { pushSchema } = require('drizzle-kit/api') as typeof import('drizzle-kit/api');

const FACTORY = getAddress('0x1000000000000000000000000000000000000001');
const HOOK = getAddress('0x20000000000000000000000000000000000020CC');
const DIV_VAULT = getAddress('0x3000000000000000000000000000000000000003');
const SOCIAL_VAULT = getAddress('0x4000000000000000000000000000000000000004');
const REFERRAL_VAULT = getAddress('0x5000000000000000000000000000000000000005');
const ARENA = getAddress('0x6000000000000000000000000000000000000006');
const POUR_VAULT = getAddress('0x7000000000000000000000000000000000000007');
const VAULT_FACTORY = getAddress('0x8000000000000000000000000000000000000088');
const POOL_MGR = ELYSIUM_ADDRESSES.PoolManager;

const VAULT_1 = getAddress('0x9000000000000000000000000000000000000001');
const VAULT_2 = getAddress('0x9000000000000000000000000000000000000002');
const UNKNOWN_VAULT = getAddress('0x90000000000000000000000000000000000000ff');
const TOKEN_A = getAddress('0x999999999999999999999999999999999999901d');
const TOKEN_B = getAddress('0x888888888888888888888888888888888888901d');
const MANAGER = getAddress('0x1111111111111111111111111111111111111111');
const OPERATOR = getAddress('0x2222222222222222222222222222222222222222');
const OPERATOR_2 = getAddress('0x3333333333333333333333333333333333333333');
const ALICE = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const BOB = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const CAROL = getAddress('0xcccccccccccccccccccccccccccccccccccccccc');

const E18 = 10n ** 18n;
const QUOTE_PRICES = new Map<Address, string>([
  [zeroAddress, '25'],
  [ELYSIUM_ADDRESSES.USDC, '1'],
]);

const CONTRACTS: DecoderContracts = {
  launchFactory: FACTORY,
  launchHook: HOOK,
  dividendVault: DIV_VAULT,
  socialFeeVault: SOCIAL_VAULT,
  referralVault: REFERRAL_VAULT,
  dailyArena: ARENA,
  pourBuybackVault: POUR_VAULT,
  poolManager: POOL_MGR,
  pourAlphaVaultFactory: VAULT_FACTORY,
  alphaVaults: new Set<Address>([VAULT_1]),
};

function h(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

function encodeFactoryLog(
  indexedArgs: Record<string, unknown>,
  dataSig: string,
  dataValues: readonly unknown[],
  blockNumber: bigint,
  txHash: Hex,
  logIndex: number,
  address: Address = VAULT_FACTORY,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: POUR_ALPHA_VAULT_FACTORY_ABI,
    eventName: 'VaultCreated',
    args: indexedArgs as never,
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(parseAbiParameters(dataSig), dataValues as never);
  return {
    address,
    topics,
    data,
    blockNumber,
    transactionHash: txHash,
    logIndex,
  };
}

function encodeVaultLog(
  eventName:
    | 'DepositRequested'
    | 'DepositCancelled'
    | 'RedeemRequested'
    | 'RedeemCancelled'
    | 'EpochSettled'
    | 'RedeemClaimed'
    | 'ManagerFeesClaimed'
    | 'EmergencyProRataRedeemed'
    | 'OperatorPausedByDrawdown'
    | 'VaultTradeExecuted'
    | 'DividendsHarvested'
    | 'OperatorUpdated'
    | 'OperatorResumed',
  indexedArgs: Record<string, unknown>,
  dataSig: string,
  dataValues: readonly unknown[],
  blockNumber: bigint,
  txHash: Hex,
  logIndex: number,
  address: Address = VAULT_1,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: POUR_ALPHA_VAULT_ABI,
    eventName,
    args: indexedArgs as never,
  }).filter((t): t is Hex => typeof t === 'string');
  const data = dataSig
    ? encodeAbiParameters(parseAbiParameters(dataSig), dataValues as never)
    : ('0x' as Hex);
  return {
    address,
    topics,
    data,
    blockNumber,
    transactionHash: txHash,
    logIndex,
  };
}

function makeBaseEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    CHAIN_ID: '99901',
    ELYSIUM_RPC_URL: 'https://rpc.keyed.invalid/v1/key',
    DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    LAUNCH_FACTORY_ADDRESS: FACTORY,
    LAUNCH_HOOK_ADDRESS: HOOK,
    HARD_ASSET_DIVIDEND_VAULT_ADDRESS: DIV_VAULT,
    SOCIAL_FEE_VAULT_ADDRESS: SOCIAL_VAULT,
    REFERRAL_VAULT_ADDRESS: REFERRAL_VAULT,
    DAILY_ARENA_ADDRESS: ARENA,
    POUR_BUYBACK_VAULT_ADDRESS: POUR_VAULT,
    POOL_MANAGER_ADDRESS: POOL_MGR,
    START_BLOCK: '100',
    ...overrides,
  };
}

async function snapshotVaultTables(db: ReturnType<typeof drizzle<typeof schema>>) {
  const [vaults, positions, trades, requests, snapshots] = await Promise.all([
    db.select().from(schema.alphaVaults).orderBy(asc(schema.alphaVaults.deployment), asc(schema.alphaVaults.address)),
    db
      .select()
      .from(schema.alphaVaultPositions)
      .orderBy(
        asc(schema.alphaVaultPositions.deployment),
        asc(schema.alphaVaultPositions.vaultAddress),
        asc(schema.alphaVaultPositions.token),
      ),
    db
      .select()
      .from(schema.alphaVaultTrades)
      .orderBy(
        asc(schema.alphaVaultTrades.deployment),
        asc(schema.alphaVaultTrades.blockNumber),
        asc(schema.alphaVaultTrades.logIndex),
      ),
    db
      .select()
      .from(schema.alphaVaultRequests)
      .orderBy(
        asc(schema.alphaVaultRequests.deployment),
        asc(schema.alphaVaultRequests.vaultAddress),
        asc(schema.alphaVaultRequests.account),
      ),
    db
      .select()
      .from(schema.alphaVaultSnapshots)
      .orderBy(
        asc(schema.alphaVaultSnapshots.deployment),
        asc(schema.alphaVaultSnapshots.vaultAddress),
        asc(schema.alphaVaultSnapshots.blockNumber),
        asc(schema.alphaVaultSnapshots.logIndex),
      ),
  ]);
  return { vaults, positions, trades, requests, snapshots };
}

describe('PourAlphaVault config & watched addresses', () => {
  it('supports optional POUR_ALPHA_VAULT_FACTORY_ADDRESS on flat env and pourAlphaVaultFactory in POUR_DEPLOYMENTS_JSON', () => {
    const withoutFactory = loadIndexerConfig(makeBaseEnv());
    expect(withoutFactory.contracts.pourAlphaVaultFactory).toBeNull();
    expect(getWatchedAddresses(withoutFactory.contracts)).not.toContain(VAULT_FACTORY);

    const zeroFactory = loadIndexerConfig(makeBaseEnv({ POUR_ALPHA_VAULT_FACTORY_ADDRESS: zeroAddress }));
    expect(zeroFactory.contracts.pourAlphaVaultFactory).toBeNull();

    const withFactory = loadIndexerConfig(
      makeBaseEnv({ POUR_ALPHA_VAULT_FACTORY_ADDRESS: VAULT_FACTORY.toLowerCase() }),
    );
    expect(withFactory.contracts.pourAlphaVaultFactory).toBe(VAULT_FACTORY);
    expect(getWatchedAddresses(withFactory.contracts)).toContain(VAULT_FACTORY);

    const jsonEnv = makeBaseEnv({
      POUR_DEPLOYMENTS_JSON: JSON.stringify([
        {
          id: 'v5',
          startBlock: 500,
          isDefault: true,
          contracts: {
            launchFactory: FACTORY,
            launchHook: HOOK,
            zapRouter: getAddress('0x1111111111111111111111111111111111111111'),
            dividendVault: DIV_VAULT,
            socialFeeVault: SOCIAL_VAULT,
            referralVault: REFERRAL_VAULT,
            dailyArena: ARENA,
            pourAlphaVaultFactory: VAULT_FACTORY.toLowerCase(),
          },
        },
      ]),
    });
    const fromJson = loadIndexerConfig(jsonEnv);
    expect(fromJson.contracts.pourAlphaVaultFactory).toBe(VAULT_FACTORY);
    expect(fromJson.deployments[0]?.contracts.pourAlphaVaultFactory).toBe(VAULT_FACTORY);
  });
});

describe('PourAlphaVault event decoder', () => {
  it('decodes VaultCreated and all 13 PourAlphaVault events and ignores unknown clones or unconfigured factory', () => {
    const ts = 1_750_000_000;
    const logs: RawRpcLog[] = [
      encodeFactoryLog(
        { vault: VAULT_1, manager: MANAGER, operator: OPERATOR },
        'bool isAiAgent, string name, uint256 managerSeedKntq, uint16 maxTokenWeightBps, uint16 dailyDrawdownLimitBps, uint32 minTokenAgeSec',
        [true, 'Alpha One', 1000n * E18, 2500, 1000, 3600],
        100n,
        h(1),
        0,
      ),
      encodeVaultLog(
        'DepositRequested',
        { user: ALICE },
        'uint256 amount, uint256 totalPending',
        [500n * E18, 500n * E18],
        101n,
        h(2),
        0,
      ),
      encodeVaultLog('DepositCancelled', { user: ALICE }, 'uint256 amount', [500n * E18], 101n, h(2), 1),
      encodeVaultLog(
        'RedeemRequested',
        { user: ALICE },
        'uint256 shares, uint256 totalPendingShares',
        [100n * E18, 100n * E18],
        101n,
        h(2),
        2,
      ),
      encodeVaultLog('RedeemCancelled', { user: ALICE }, 'uint256 shares', [100n * E18], 101n, h(2), 3),
      encodeVaultLog(
        'EpochSettled',
        { epochId: 1n },
        'uint256 navPerShare, uint256 highWaterMarkNavPerShare, uint256 tradingKntq, uint256 totalShares, uint256 managerFeeKntq, uint256 burnFeeKntq, uint256 depositsFilledKntq, uint256 redemptionsFilledKntq',
        [ALPHA_VAULT_NAV_PRECISION, ALPHA_VAULT_NAV_PRECISION, 1500n * E18, 1500n * E18, 15n * E18, 5n * E18, 500n * E18, 0n],
        102n,
        h(3),
        0,
      ),
      encodeVaultLog('RedeemClaimed', { user: ALICE }, 'uint256 kntqOut', [100n * E18], 103n, h(4), 0),
      encodeVaultLog('ManagerFeesClaimed', { manager: MANAGER }, 'uint256 kntqOut', [15n * E18], 103n, h(4), 1),
      encodeVaultLog(
        'EmergencyProRataRedeemed',
        { user: BOB },
        'uint256 sharesBurned, uint256 kntqOut, uint256 positionsSliced',
        [50n * E18, 40n * E18, 2n],
        104n,
        h(5),
        0,
      ),
      encodeVaultLog(
        'OperatorPausedByDrawdown',
        {},
        'uint256 dayStartEquityKntq, uint256 currentBookEquityKntq, uint16 dailyDrawdownLimitBps',
        [1000n * E18, 850n * E18, 1000],
        105n,
        h(6),
        0,
      ),
      encodeVaultLog(
        'VaultTradeExecuted',
        { caller: OPERATOR, token: TOKEN_A },
        'bool isBuy, uint256 amountIn, uint256 amountOut, uint256 tradingKntqAfter, uint256 openPositionsCount',
        [true, 200n * E18, 1000n * E18, 800n * E18, 1n],
        106n,
        h(7),
        0,
      ),
      encodeVaultLog(
        'DividendsHarvested',
        { token: TOKEN_A },
        'uint256 kntqHarvested, uint256 tradingKntqAfter',
        [25n * E18, 825n * E18],
        107n,
        h(8),
        0,
      ),
      encodeVaultLog('OperatorUpdated', { oldOperator: OPERATOR, newOperator: OPERATOR_2 }, '', [], 108n, h(9), 0),
      encodeVaultLog('OperatorResumed', { manager: MANAGER }, 'uint256 resetEquityKntq', [825n * E18], 109n, h(10), 0),
    ];

    const decoded = logs.map((log) => decodePourLog(log, CONTRACTS, ts));
    expect(decoded.map((e) => e?.kind)).toEqual([
      'VaultCreated',
      'DepositRequested',
      'DepositCancelled',
      'RedeemRequested',
      'RedeemCancelled',
      'EpochSettled',
      'RedeemClaimed',
      'ManagerFeesClaimed',
      'EmergencyProRataRedeemed',
      'OperatorPausedByDrawdown',
      'VaultTradeExecuted',
      'DividendsHarvested',
      'OperatorUpdated',
      'OperatorResumed',
    ]);

    expect(decoded[0]).toMatchObject({
      kind: 'VaultCreated',
      address: VAULT_FACTORY,
      args: {
        vault: VAULT_1,
        manager: MANAGER,
        operator: OPERATOR,
        isAiAgent: true,
        name: 'Alpha One',
        managerSeedKntq: 1000n * E18,
        maxTokenWeightBps: 2500,
        dailyDrawdownLimitBps: 1000,
        minTokenAgeSec: 3600,
      },
    });
    expect(decoded[10]).toMatchObject({
      kind: 'VaultTradeExecuted',
      address: VAULT_1,
      args: {
        caller: OPERATOR,
        token: TOKEN_A,
        isBuy: true,
        amountIn: 200n * E18,
        amountOut: 1000n * E18,
        tradingKntqAfter: 800n * E18,
        openPositionsCount: 1,
      },
    });

    // Unknown clone address must be ignored even if ABI matches.
    const unknownCloneLog = encodeVaultLog(
      'DepositRequested',
      { user: ALICE },
      'uint256 amount, uint256 totalPending',
      [10n * E18, 10n * E18],
      110n,
      h(11),
      0,
      UNKNOWN_VAULT,
    );
    expect(decodePourLog(unknownCloneLog, CONTRACTS, ts)).toBeNull();

    // Unconfigured factory ignores VaultCreated.
    const withoutFactory: DecoderContracts = { ...CONTRACTS, pourAlphaVaultFactory: null };
    expect(decodePourLog(logs[0]!, withoutFactory, ts)).toBeNull();
  });
});

describe('PourAlphaVault end-to-end Postgres (PGlite) reduction & reorg rollback', () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let store: PostgresIndexerStore<PgliteQueryResultHKT>;

  beforeAll(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema });
    const { apply } = await pushSchema(schema, drizzle(pg));
    await apply();
    store = new PostgresIndexerStore(db);
  });

  afterAll(async () => {
    await pg.close();
  });

  beforeEach(async () => {
    await pg.exec(`
      TRUNCATE TABLE
        indexer_state, deployment_indexer_state, indexed_blocks, tokens, swaps, candles_1m,
        dividend_conversions, filler_fills, x_vault_balances, daily_arena_epochs,
        daily_arena_entries, token_images, premined_salts, indexed_events,
        predict_markets, predict_bets, predict_checkpoints, predict_claims,
        alpha_vaults, alpha_vault_positions, alpha_vault_trades, alpha_vault_requests, alpha_vault_snapshots
      RESTART IDENTITY;
    `);
  });

  function makeBatch(deployment: string, blockNumber: bigint, timestamp: number, events: DecodedPourEvent[]) {
    return {
      deployment,
      chainId: 99901,
      headBlock: blockNumber,
      finalizedBlock: 0n,
      freshnessState: 'live' as const,
      blocks: [
        {
          blockNumber,
          blockHash: h(50_000 + Number(blockNumber)),
          parentHash: h(50_000 + Number(blockNumber) - 1),
          timestamp,
        },
      ],
      events,
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    };
  }

  it('replays full vault lifecycle with 10x cap partial fill, FIFO rotation, trades, dividends, HWM fees, claims, and idempotency', async () => {
    const t0 = 1_750_000_000;
    const memStore = new InMemoryIndexerStore();
    const applyBoth = async (blockNumber: bigint, timestamp: number, events: DecodedPourEvent[]) => {
      const batch = makeBatch('v4', blockNumber, timestamp, events);
      await store.applyBatch(batch);
      await memStore.applyBatch(batch);
    };

    const seed = 1000n * E18;
    const initNav = computeVaultNavPerShare(seed, seed);

    // Block 100: VaultCreated
    await applyBoth(100n, t0, [
      {
        id: `${h(100)}:0`,
        kind: 'VaultCreated',
        blockNumber: 100n,
        blockTimestamp: t0,
        txHash: h(100),
        logIndex: 0,
        address: VAULT_FACTORY,
        args: {
          vault: VAULT_1,
          manager: MANAGER,
          operator: OPERATOR,
          isAiAgent: true,
          name: 'Alpha One',
          managerSeedKntq: seed,
          maxTokenWeightBps: 5000,
          dailyDrawdownLimitBps: 1000,
          minTokenAgeSec: 600,
        },
      },
    ]);

    const [created] = await db.select().from(schema.alphaVaults);
    expect(created).toMatchObject({
      deployment: 'v4',
      address: VAULT_1,
      name: 'Alpha One',
      manager: MANAGER,
      operator: OPERATOR,
      isAiAgent: true,
      managerSeedKntq: seed.toString(),
      tradingKntq: seed.toString(),
      totalOpenCostBasisKntq: '0',
      totalShares: seed.toString(),
      managerShares: seed.toString(),
      navPerShare: initNav.toString(),
      highWaterMarkNavPerShare: initNav.toString(),
      peakNavPerShare: initNav.toString(),
      maxDrawdownBps: 0,
      epochId: 0,
      tradeCount: 0,
      openPositionsCount: 0,
      operatorPaused: false,
    });
    const [mgrInitReq] = await db
      .select()
      .from(schema.alphaVaultRequests)
      .where(eq(schema.alphaVaultRequests.account, MANAGER));
    expect(mgrInitReq).toMatchObject({
      shares: seed.toString(),
      shareUnlockAt: t0 + ALPHA_VAULT_LOCKUP_SECONDS,
      pendingDepositKntq: '0',
      pendingRedeemShares: '0',
    });

    // Block 101: Alice deposits 6000, Bob deposits 5000 (11000 total > 9000 remaining cap),
    // Carol deposits 100 then cancels, Manager queues 200 behind Bob to prove FIFO rotation.
    await applyBoth(101n, t0 + 10, [
      {
        id: `${h(101)}:0`,
        kind: 'DepositRequested',
        blockNumber: 101n,
        blockTimestamp: t0 + 10,
        txHash: h(101),
        logIndex: 0,
        address: VAULT_1,
        args: { user: ALICE, amount: 6000n * E18, totalPending: 6000n * E18 },
      },
      {
        id: `${h(101)}:1`,
        kind: 'DepositRequested',
        blockNumber: 101n,
        blockTimestamp: t0 + 10,
        txHash: h(101),
        logIndex: 1,
        address: VAULT_1,
        args: { user: BOB, amount: 5000n * E18, totalPending: 5000n * E18 },
      },
      {
        id: `${h(101)}:2`,
        kind: 'DepositRequested',
        blockNumber: 101n,
        blockTimestamp: t0 + 10,
        txHash: h(101),
        logIndex: 2,
        address: VAULT_1,
        args: { user: CAROL, amount: 100n * E18, totalPending: 100n * E18 },
      },
      {
        id: `${h(101)}:3`,
        kind: 'DepositCancelled',
        blockNumber: 101n,
        blockTimestamp: t0 + 10,
        txHash: h(101),
        logIndex: 3,
        address: VAULT_1,
        args: { user: CAROL, amount: 100n * E18 },
      },
      {
        id: `${h(101)}:4`,
        kind: 'DepositRequested',
        blockNumber: 101n,
        blockTimestamp: t0 + 10,
        txHash: h(101),
        logIndex: 4,
        address: VAULT_1,
        args: { user: MANAGER, amount: 200n * E18, totalPending: 200n * E18 },
      },
    ]);

    // Compute exact Epoch 1 settlement numbers mirroring PourAlphaVault._processDepositQueue:
    let t1 = seed;
    let s1 = seed;
    const aliceShares = (6000n * E18 * (s1 + 1000n)) / (t1 + 1000n);
    t1 += 6000n * E18;
    s1 += aliceShares;
    const bobCap = computeVaultCapacityRemaining(t1, s1, seed).remainingCapacityKntq;
    expect(bobCap).toBe(3000n * E18);
    const bobShares = (bobCap * (s1 + 1000n)) / (t1 + 1000n);
    t1 += bobCap;
    s1 += bobShares;
    const mgrSharesAdded = (200n * E18 * (s1 + 1000n)) / (t1 + 1000n);
    t1 += 200n * E18;
    s1 += mgrSharesAdded;
    const nav1 = computeVaultNavPerShare(t1, s1);

    // Block 102: EpochSettled #1 (Alice filled 6000, Bob partial 3000 & rotated, Carol skipped, Manager filled 200)
    await applyBoth(102n, t0 + 20, [
      {
        id: `${h(102)}:0`,
        kind: 'EpochSettled',
        blockNumber: 102n,
        blockTimestamp: t0 + 20,
        txHash: h(102),
        logIndex: 0,
        address: VAULT_1,
        args: {
          epochId: 1n,
          navPerShare: nav1,
          highWaterMarkNavPerShare: initNav,
          tradingKntq: t1,
          totalShares: s1,
          managerFeeKntq: 0n,
          burnFeeKntq: 0n,
          depositsFilledKntq: 9200n * E18,
          redemptionsFilledKntq: 0n,
        },
      },
    ]);

    const reqs1 = await db
      .select()
      .from(schema.alphaVaultRequests)
      .where(eq(schema.alphaVaultRequests.vaultAddress, VAULT_1));
    const reqByAcct = new Map(reqs1.map((r) => [r.account, r]));
    expect(reqByAcct.get(ALICE)?.pendingDepositKntq).toBe('0');
    expect(reqByAcct.get(ALICE)?.shares).toBe(aliceShares.toString());
    expect(reqByAcct.get(ALICE)?.depositQueueOrder).toBeNull();
    expect(reqByAcct.get(BOB)?.pendingDepositKntq).toBe((2000n * E18).toString());
    expect(reqByAcct.get(BOB)?.shares).toBe(bobShares.toString());
    expect(reqByAcct.get(BOB)?.depositQueueOrder).not.toBeNull();
    expect(reqByAcct.get(CAROL)?.pendingDepositKntq).toBe('0');
    expect(reqByAcct.get(MANAGER)?.pendingDepositKntq).toBe('0');
    expect(reqByAcct.get(MANAGER)?.shares).toBe((seed + mgrSharesAdded).toString());

    const [vAfterE1] = await db.select().from(schema.alphaVaults);
    expect(vAfterE1?.pendingDepositsKntq).toBe((2000n * E18).toString());
    expect(vAfterE1?.managerShares).toBe((seed + mgrSharesAdded).toString());
    expect(vAfterE1?.epochId).toBe(1);

    // Block 103: Buy TOKEN_A (spend 2000, get 1000 tokens), partial sell (sell 400 tokens for 300 -> loss dips NAV below peak!),
    // full sell (sell 600 tokens for 3700 -> net profit +2000!), then DividendsHarvested (+500 KNTQ).
    const afterBuy = t1 - 2000n * E18;
    const afterPartSell = afterBuy + 300n * E18;
    const afterFullSell = afterPartSell + 3700n * E18;
    const afterDivs = afterFullSell + 500n * E18;

    await applyBoth(103n, t0 + 30, [
      {
        id: `${h(103)}:0`,
        kind: 'VaultTradeExecuted',
        blockNumber: 103n,
        blockTimestamp: t0 + 30,
        txHash: h(103),
        logIndex: 0,
        address: VAULT_1,
        args: {
          caller: OPERATOR,
          token: TOKEN_A,
          isBuy: true,
          amountIn: 2000n * E18,
          amountOut: 1000n * E18,
          tradingKntqAfter: afterBuy,
          openPositionsCount: 1,
        },
      },
      {
        id: `${h(103)}:1`,
        kind: 'VaultTradeExecuted',
        blockNumber: 103n,
        blockTimestamp: t0 + 30,
        txHash: h(103),
        logIndex: 1,
        address: VAULT_1,
        args: {
          caller: OPERATOR,
          token: TOKEN_A,
          isBuy: false,
          amountIn: 400n * E18,
          amountOut: 300n * E18,
          tradingKntqAfter: afterPartSell,
          openPositionsCount: 1,
        },
      },
    ]);

    // Check open position after partial sell: remaining balance 600, remaining costBasis 2000 - (2000 * 400 / 1000) = 1200
    const [midPos] = await db.select().from(schema.alphaVaultPositions);
    expect(midPos).toMatchObject({
      vaultAddress: VAULT_1,
      token: TOKEN_A,
      tokenBalance: (600n * E18).toString(),
      costBasisKntq: (1200n * E18).toString(),
    });
    const dipNav = computeVaultNavPerShare(afterPartSell + 1200n * E18, s1);
    const expectedDdBps = Number(((initNav - dipNav) * 10_000n) / initNav);
    const [midVault] = await db.select().from(schema.alphaVaults);
    expect(midVault?.maxDrawdownBps).toBe(expectedDdBps);
    expect(midVault?.maxDrawdownBps).toBeGreaterThan(0);

    // Block 104: Full sell + dividend harvest
    await applyBoth(104n, t0 + 40, [
      {
        id: `${h(104)}:0`,
        kind: 'VaultTradeExecuted',
        blockNumber: 104n,
        blockTimestamp: t0 + 40,
        txHash: h(104),
        logIndex: 0,
        address: VAULT_1,
        args: {
          caller: OPERATOR,
          token: TOKEN_A,
          isBuy: false,
          amountIn: 600n * E18,
          amountOut: 3700n * E18,
          tradingKntqAfter: afterFullSell,
          openPositionsCount: 0,
        },
      },
      {
        id: `${h(104)}:1`,
        kind: 'DividendsHarvested',
        blockNumber: 104n,
        blockTimestamp: t0 + 40,
        txHash: h(104),
        logIndex: 1,
        address: VAULT_1,
        args: {
          token: TOKEN_A,
          kntqHarvested: 500n * E18,
          tradingKntqAfter: afterDivs,
        },
      },
    ]);

    expect(await db.select().from(schema.alphaVaultPositions)).toHaveLength(0);
    expect(await db.select().from(schema.alphaVaultTrades)).toHaveLength(3);

    // Block 105: EpochSettled #2 — HWM performance fee crystallization (15% manager / 5% burn) + Bob's rotated 2000 KNTQ fills!
    const fee = computeHwmFeePreview(afterDivs, s1, initNav);
    const t2PreDep = afterDivs - fee.totalFeeKntq;
    const hwm2 = fee.postFeeNavPerShare;
    const bobCap2 = computeVaultCapacityRemaining(t2PreDep, s1, seed + mgrSharesAdded).remainingCapacityKntq;
    const bobFill2 = 2000n * E18 < bobCap2 ? 2000n * E18 : bobCap2;
    const bobShares2 = (bobFill2 * (s1 + 1000n)) / (t2PreDep + 1000n);
    const t2 = t2PreDep + bobFill2;
    const s2 = s1 + bobShares2;
    const nav2 = computeVaultNavPerShare(t2, s2);

    await applyBoth(105n, t0 + 50, [
      {
        id: `${h(105)}:0`,
        kind: 'EpochSettled',
        blockNumber: 105n,
        blockTimestamp: t0 + 50,
        txHash: h(105),
        logIndex: 0,
        address: VAULT_1,
        args: {
          epochId: 2n,
          navPerShare: nav2,
          highWaterMarkNavPerShare: hwm2,
          tradingKntq: t2,
          totalShares: s2,
          managerFeeKntq: fee.managerFeeKntq,
          burnFeeKntq: fee.burnFeeKntq,
          depositsFilledKntq: bobFill2,
          redemptionsFilledKntq: 0n,
        },
      },
    ]);

    const [vAfterE2] = await db.select().from(schema.alphaVaults);
    expect(vAfterE2).toMatchObject({
      epochId: 2,
      managerFeeClaimable: fee.managerFeeKntq.toString(),
      highWaterMarkNavPerShare: hwm2.toString(),
      tradingKntq: t2.toString(),
      totalShares: s2.toString(),
      pendingDepositsKntq: (2000n * E18 - bobFill2).toString(),
      maxDrawdownBps: expectedDdBps,
    });

    // Block 106: Alice requests redeem of 1000 shares (plus Carol tests RedeemRequested + RedeemCancelled)
    const redeemShares = 1000n * E18;
    await applyBoth(106n, t0 + ALPHA_VAULT_LOCKUP_SECONDS + 100, [
      {
        id: `${h(106)}:0`,
        kind: 'RedeemRequested',
        blockNumber: 106n,
        blockTimestamp: t0 + ALPHA_VAULT_LOCKUP_SECONDS + 100,
        txHash: h(106),
        logIndex: 0,
        address: VAULT_1,
        args: { user: ALICE, shares: redeemShares, totalPendingShares: redeemShares },
      },
      {
        id: `${h(106)}:1`,
        kind: 'RedeemRequested',
        blockNumber: 106n,
        blockTimestamp: t0 + ALPHA_VAULT_LOCKUP_SECONDS + 100,
        txHash: h(106),
        logIndex: 1,
        address: VAULT_1,
        args: { user: BOB, shares: 10n * E18, totalPendingShares: 10n * E18 },
      },
      {
        id: `${h(106)}:2`,
        kind: 'RedeemCancelled',
        blockNumber: 106n,
        blockTimestamp: t0 + ALPHA_VAULT_LOCKUP_SECONDS + 100,
        txHash: h(106),
        logIndex: 2,
        address: VAULT_1,
        args: { user: BOB, shares: 10n * E18 },
      },
    ]);

    const aliceKntqOut = (redeemShares * (t2 + 1000n)) / (s2 + 1000n);
    const t3 = t2 - aliceKntqOut;
    const s3 = s2 - redeemShares;
    const nav3 = computeVaultNavPerShare(t3, s3);

    // Block 107: EpochSettled #3 + RedeemClaimed + ManagerFeesClaimed
    await applyBoth(107n, t0 + ALPHA_VAULT_LOCKUP_SECONDS + 200, [
      {
        id: `${h(107)}:0`,
        kind: 'EpochSettled',
        blockNumber: 107n,
        blockTimestamp: t0 + ALPHA_VAULT_LOCKUP_SECONDS + 200,
        txHash: h(107),
        logIndex: 0,
        address: VAULT_1,
        args: {
          epochId: 3n,
          navPerShare: nav3,
          highWaterMarkNavPerShare: hwm2,
          tradingKntq: t3,
          totalShares: s3,
          managerFeeKntq: 0n,
          burnFeeKntq: 0n,
          depositsFilledKntq: 0n,
          redemptionsFilledKntq: aliceKntqOut,
        },
      },
    ]);

    const [aliceBeforeClaim] = await db
      .select()
      .from(schema.alphaVaultRequests)
      .where(eq(schema.alphaVaultRequests.account, ALICE));
    expect(aliceBeforeClaim?.claimableRedeemKntq).toBe(aliceKntqOut.toString());
    expect(aliceBeforeClaim?.pendingRedeemShares).toBe('0');
    expect(aliceBeforeClaim?.redeemRequestedAt).toBeNull();

    const claimEvents: DecodedPourEvent[] = [
      {
        id: `${h(108)}:0`,
        kind: 'RedeemClaimed',
        blockNumber: 108n,
        blockTimestamp: t0 + ALPHA_VAULT_LOCKUP_SECONDS + 300,
        txHash: h(108),
        logIndex: 0,
        address: VAULT_1,
        args: { user: ALICE, kntqOut: aliceKntqOut },
      },
      {
        id: `${h(108)}:1`,
        kind: 'ManagerFeesClaimed',
        blockNumber: 108n,
        blockTimestamp: t0 + ALPHA_VAULT_LOCKUP_SECONDS + 300,
        txHash: h(108),
        logIndex: 1,
        address: VAULT_1,
        args: { manager: MANAGER, kntqOut: fee.managerFeeKntq },
      },
    ];
    await applyBoth(108n, t0 + ALPHA_VAULT_LOCKUP_SECONDS + 300, claimEvents);
    const snapAfter108 = await snapshotVaultTables(db);
    // Duplicate replay of block 108 must be a strict no-op.
    await applyBoth(108n, t0 + ALPHA_VAULT_LOCKUP_SECONDS + 300, claimEvents);
    expect(await snapshotVaultTables(db)).toEqual(snapAfter108);

    const [aliceAfterClaim] = await db
      .select()
      .from(schema.alphaVaultRequests)
      .where(eq(schema.alphaVaultRequests.account, ALICE));
    expect(aliceAfterClaim?.claimableRedeemKntq).toBe('0');
    const [vFinal] = await db.select().from(schema.alphaVaults);
    expect(vFinal?.managerFeeClaimable).toBe('0');

    // Parity check with InMemoryIndexerStore
    expect(memStore.alphaVaults.get(`v4:${VAULT_1}`)?.tradingKntq).toBe(vFinal?.tradingKntq);
    expect(memStore.alphaVaults.get(`v4:${VAULT_1}`)?.totalShares).toBe(vFinal?.totalShares);
    expect(memStore.alphaVaults.get(`v4:${VAULT_1}`)?.managerFeeClaimable).toBe('0');
    expect(memStore.alphaVaultTrades.size).toBe(3);
  });

  it('slices open positions with exact BigInt math on EmergencyProRataRedeemed and handles operator pause/resume/update', async () => {
    const t0 = 1_750_000_000;
    const seed = 1000n * E18;
    const aliceDep = 500n * E18;

    await store.applyBatch(
      makeBatch('v4', 100n, t0, [
        {
          id: `${h(200)}:0`,
          kind: 'VaultCreated',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: h(200),
          logIndex: 0,
          address: VAULT_FACTORY,
          args: {
            vault: VAULT_1,
            manager: MANAGER,
            operator: OPERATOR,
            isAiAgent: true,
            name: 'Emergency Vault',
            managerSeedKntq: seed,
            maxTokenWeightBps: 5000,
            dailyDrawdownLimitBps: 1000,
            minTokenAgeSec: 0,
          },
        },
        {
          id: `${h(200)}:1`,
          kind: 'DepositRequested',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: h(200),
          logIndex: 1,
          address: VAULT_1,
          args: { user: ALICE, amount: aliceDep, totalPending: aliceDep },
        },
        {
          id: `${h(200)}:2`,
          kind: 'EpochSettled',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: h(200),
          logIndex: 2,
          address: VAULT_1,
          args: {
            epochId: 1n,
            navPerShare: ALPHA_VAULT_NAV_PRECISION,
            highWaterMarkNavPerShare: ALPHA_VAULT_NAV_PRECISION,
            tradingKntq: seed + aliceDep,
            totalShares: seed + aliceDep,
            managerFeeKntq: 0n,
            burnFeeKntq: 0n,
            depositsFilledKntq: aliceDep,
            redemptionsFilledKntq: 0n,
          },
        },
      ]),
    );

    // Open 2 positions with odd wei values to verify exact floor division
    const buyAIn = 301n;
    const buyAOut = 1001n;
    const buyBIn = 203n;
    const buyBOut = 997n;
    const totalTradingAfterBuys = seed + aliceDep - buyAIn - buyBIn;
    const sharesToBurn = 500n * E18;
    const totalBefore = seed + aliceDep;

    await store.applyBatch(
      makeBatch('v4', 101n, t0 + 10, [
        {
          id: `${h(201)}:0`,
          kind: 'VaultTradeExecuted',
          blockNumber: 101n,
          blockTimestamp: t0 + 10,
          txHash: h(201),
          logIndex: 0,
          address: VAULT_1,
          args: {
            caller: OPERATOR,
            token: TOKEN_A,
            isBuy: true,
            amountIn: buyAIn,
            amountOut: buyAOut,
            tradingKntqAfter: seed + aliceDep - buyAIn,
            openPositionsCount: 1,
          },
        },
        {
          id: `${h(201)}:1`,
          kind: 'VaultTradeExecuted',
          blockNumber: 101n,
          blockTimestamp: t0 + 10,
          txHash: h(201),
          logIndex: 1,
          address: VAULT_1,
          args: {
            caller: OPERATOR,
            token: TOKEN_B,
            isBuy: true,
            amountIn: buyBIn,
            amountOut: buyBOut,
            tradingKntqAfter: totalTradingAfterBuys,
            openPositionsCount: 2,
          },
        },
        {
          id: `${h(201)}:2`,
          kind: 'RedeemRequested',
          blockNumber: 101n,
          blockTimestamp: t0 + 10,
          txHash: h(201),
          logIndex: 2,
          address: VAULT_1,
          args: { user: ALICE, shares: sharesToBurn, totalPendingShares: sharesToBurn },
        },
      ]),
    );

    const kntqSlice = (totalTradingAfterBuys * sharesToBurn) / totalBefore;
    await store.applyBatch(
      makeBatch('v4', 102n, t0 + 180_000, [
        {
          id: `${h(202)}:0`,
          kind: 'EmergencyProRataRedeemed',
          blockNumber: 102n,
          blockTimestamp: t0 + 180_000,
          txHash: h(202),
          logIndex: 0,
          address: VAULT_1,
          args: {
            user: ALICE,
            sharesBurned: sharesToBurn,
            kntqOut: kntqSlice,
            positionsSliced: 2n,
          },
        },
        {
          id: `${h(202)}:1`,
          kind: 'OperatorPausedByDrawdown',
          blockNumber: 102n,
          blockTimestamp: t0 + 180_000,
          txHash: h(202),
          logIndex: 1,
          address: VAULT_1,
          args: {
            dayStartEquityKntq: 1500n * E18,
            currentBookEquityKntq: 1200n * E18,
            dailyDrawdownLimitBps: 1000,
          },
        },
      ]),
    );

    const expectedBalA = buyAOut - (buyAOut * sharesToBurn) / totalBefore;
    const expectedCostA = buyAIn - (buyAIn * sharesToBurn) / totalBefore;
    const expectedBalB = buyBOut - (buyBOut * sharesToBurn) / totalBefore;
    const expectedCostB = buyBIn - (buyBIn * sharesToBurn) / totalBefore;

    const positions = await db
      .select()
      .from(schema.alphaVaultPositions)
      .orderBy(asc(schema.alphaVaultPositions.token));
    expect(positions).toHaveLength(2);
    expect(positions.find((p) => p.token === TOKEN_A)).toMatchObject({
      tokenBalance: expectedBalA.toString(),
      costBasisKntq: expectedCostA.toString(),
    });
    expect(positions.find((p) => p.token === TOKEN_B)).toMatchObject({
      tokenBalance: expectedBalB.toString(),
      costBasisKntq: expectedCostB.toString(),
    });

    const [vaultPaused] = await db.select().from(schema.alphaVaults);
    expect(vaultPaused).toMatchObject({
      tradingKntq: (totalTradingAfterBuys - kntqSlice).toString(),
      totalOpenCostBasisKntq: (expectedCostA + expectedCostB).toString(),
      totalShares: (totalBefore - sharesToBurn).toString(),
      openPositionsCount: 2,
      operatorPaused: true,
    });
    const [aliceReq] = await db
      .select()
      .from(schema.alphaVaultRequests)
      .where(eq(schema.alphaVaultRequests.account, ALICE));
    expect(aliceReq?.pendingRedeemShares).toBe('0');
    expect(aliceReq?.redeemRequestedAt).toBeNull();

    // Resume + update operator
    await store.applyBatch(
      makeBatch('v4', 103n, t0 + 180_100, [
        {
          id: `${h(203)}:0`,
          kind: 'OperatorUpdated',
          blockNumber: 103n,
          blockTimestamp: t0 + 180_100,
          txHash: h(203),
          logIndex: 0,
          address: VAULT_1,
          args: { oldOperator: OPERATOR, newOperator: OPERATOR_2 },
        },
        {
          id: `${h(203)}:1`,
          kind: 'OperatorResumed',
          blockNumber: 103n,
          blockTimestamp: t0 + 180_100,
          txHash: h(203),
          logIndex: 1,
          address: VAULT_1,
          args: { manager: MANAGER, resetEquityKntq: totalTradingAfterBuys - kntqSlice + expectedCostA + expectedCostB },
        },
      ]),
    );

    const [vaultResumed] = await db.select().from(schema.alphaVaults);
    expect(vaultResumed?.operator).toBe(OPERATOR_2);
    expect(vaultResumed?.operatorPaused).toBe(false);
  });

  it('restores all 5 vault tables byte-for-byte on rollbackFromBlock and isolates deployments', async () => {
    const t0 = 1_750_000_000;
    const memStore = new InMemoryIndexerStore();
    const seed = 1000n * E18;
    const depAmt = 500n * E18;

    const applyBoth = async (dep: string, blockNumber: bigint, ts: number, events: DecodedPourEvent[]) => {
      const batch = makeBatch(dep, blockNumber, ts, events);
      await store.applyBatch(batch);
      await memStore.applyBatch(batch);
    };

    // Block 100: VaultCreated (v4) + separate vault on v5
    await applyBoth('v4', 100n, t0, [
      {
        id: `${h(300)}:0`,
        kind: 'VaultCreated',
        blockNumber: 100n,
        blockTimestamp: t0,
        txHash: h(300),
        logIndex: 0,
        address: VAULT_FACTORY,
        args: {
          vault: VAULT_1,
          manager: MANAGER,
          operator: OPERATOR,
          isAiAgent: false,
          name: 'Rollback Vault',
          managerSeedKntq: seed,
          maxTokenWeightBps: 5000,
          dailyDrawdownLimitBps: 1000,
          minTokenAgeSec: 600,
        },
      },
    ]);
    await applyBoth('v5', 100n, t0, [
      {
        id: `${h(305)}:0`,
        kind: 'VaultCreated',
        blockNumber: 100n,
        blockTimestamp: t0,
        txHash: h(305),
        logIndex: 0,
        address: VAULT_FACTORY,
        args: {
          vault: VAULT_2,
          manager: MANAGER,
          operator: OPERATOR,
          isAiAgent: true,
          name: 'Isolated V5',
          managerSeedKntq: seed,
          maxTokenWeightBps: 3000,
          dailyDrawdownLimitBps: 500,
          minTokenAgeSec: 300,
        },
      },
    ]);

    // Block 101: DepositRequested + EpochSettled (v4)
    await applyBoth('v4', 101n, t0 + 60, [
      {
        id: `${h(301)}:0`,
        kind: 'DepositRequested',
        blockNumber: 101n,
        blockTimestamp: t0 + 60,
        txHash: h(301),
        logIndex: 0,
        address: VAULT_1,
        args: { user: ALICE, amount: depAmt, totalPending: depAmt },
      },
      {
        id: `${h(301)}:1`,
        kind: 'EpochSettled',
        blockNumber: 101n,
        blockTimestamp: t0 + 60,
        txHash: h(301),
        logIndex: 1,
        address: VAULT_1,
        args: {
          epochId: 1n,
          navPerShare: ALPHA_VAULT_NAV_PRECISION,
          highWaterMarkNavPerShare: ALPHA_VAULT_NAV_PRECISION,
          tradingKntq: seed + depAmt,
          totalShares: seed + depAmt,
          managerFeeKntq: 0n,
          burnFeeKntq: 0n,
          depositsFilledKntq: depAmt,
          redemptionsFilledKntq: 0n,
        },
      },
    ]);

    const snapshotAt101 = await snapshotVaultTables(db);
    expect(snapshotAt101.vaults).toHaveLength(2);
    expect(snapshotAt101.snapshots).toHaveLength(3);

    // Block 102: Trade buy + OperatorPausedByDrawdown on v4
    await applyBoth('v4', 102n, t0 + 120, [
      {
        id: `${h(302)}:0`,
        kind: 'VaultTradeExecuted',
        blockNumber: 102n,
        blockTimestamp: t0 + 120,
        txHash: h(302),
        logIndex: 0,
        address: VAULT_1,
        args: {
          caller: OPERATOR,
          token: TOKEN_A,
          isBuy: true,
          amountIn: 300n * E18,
          amountOut: 900n * E18,
          tradingKntqAfter: seed + depAmt - 300n * E18,
          openPositionsCount: 1,
        },
      },
      {
        id: `${h(302)}:1`,
        kind: 'OperatorPausedByDrawdown',
        blockNumber: 102n,
        blockTimestamp: t0 + 120,
        txHash: h(302),
        logIndex: 1,
        address: VAULT_1,
        args: {
          dayStartEquityKntq: seed + depAmt,
          currentBookEquityKntq: 1200n * E18,
          dailyDrawdownLimitBps: 1000,
        },
      },
    ]);

    const at102 = await snapshotVaultTables(db);
    expect(at102.positions).toHaveLength(1);
    expect(at102.trades).toHaveLength(1);
    expect(at102.vaults.find((v) => v.deployment === 'v4')?.operatorPaused).toBe(true);

    // Roll back v4 from block 102 -> all 5 tables must match block 101 byte-for-byte
    await store.rollbackFromBlock(102n, 'v4');
    await memStore.rollbackFromBlock(102n, 'v4');

    const afterRollback102 = await snapshotVaultTables(db);
    expect(afterRollback102).toEqual(snapshotAt101);
    expect(memStore.alphaVaultPositions.size).toBe(0);
    expect(memStore.alphaVaultTrades.size).toBe(0);
    expect(memStore.alphaVaults.get(`v4:${VAULT_1}`)?.operatorPaused).toBe(false);

    // Roll back v4 from block 100 -> v4 vault vanishes while v5 survives untouched
    await store.rollbackFromBlock(100n, 'v4');
    await memStore.rollbackFromBlock(100n, 'v4');

    const afterRollback100 = await snapshotVaultTables(db);
    expect(afterRollback100.vaults).toHaveLength(1);
    expect(afterRollback100.vaults[0]?.deployment).toBe('v5');
    expect(afterRollback100.vaults[0]?.address).toBe(VAULT_2);
    expect(afterRollback100.requests).toHaveLength(1);
    expect(afterRollback100.snapshots).toHaveLength(1);
    expect(memStore.alphaVaults.size).toBe(1);
  });
});

describe('ElysiumIndexer dynamic alpha vault clone tracking', () => {
  it('catches same-batch clone events on VaultCreated and watches known clones in subsequent batches', async () => {
    const t0 = 1_750_000_000;
    let currentHead = 100n;
    const getLogsCalls: Array<{ fromBlock: bigint; toBlock: bigint; address: Address[] }> = [];

    const createLog = encodeFactoryLog(
      { vault: VAULT_1, manager: MANAGER, operator: OPERATOR },
      'bool isAiAgent, string name, uint256 managerSeedKntq, uint16 maxTokenWeightBps, uint16 dailyDrawdownLimitBps, uint32 minTokenAgeSec',
      [true, 'Same Block Vault', 1000n * E18, 2500, 1000, 600],
      100n,
      h(500),
      0,
    );
    const sameBlockDeposit = encodeVaultLog(
      'DepositRequested',
      { user: ALICE },
      'uint256 amount, uint256 totalPending',
      [100n * E18, 100n * E18],
      100n,
      h(500),
      1,
      VAULT_1,
    );

    const rpc: IndexerRpcClient = {
      getBlockNumber: () => Promise.resolve(currentHead),
      getLogs: ({ fromBlock, toBlock, address }) => {
        const list = address ? [...address] : [];
        getLogsCalls.push({ fromBlock, toBlock, address: list });
        const hasFactory = list.some((a) => a.toLowerCase() === VAULT_FACTORY.toLowerCase());
        const hasVault1 = list.some((a) => a.toLowerCase() === VAULT_1.toLowerCase());
        const out: RawRpcLog[] = [];
        if (fromBlock <= 100n && toBlock >= 100n) {
          if (hasFactory) out.push(createLog);
          if (hasVault1) out.push(sameBlockDeposit);
        }
        return Promise.resolve(out);
      },
      getBlock: ({ blockNumber }): Promise<RpcBlockHeader> =>
        Promise.resolve({
          number: blockNumber,
          hash: keccak256(toBytes(`blk-${blockNumber}`)),
          parentHash: keccak256(toBytes(`blk-${blockNumber - 1n}`)),
          timestamp: t0,
        }),
    };

    const store = new InMemoryIndexerStore();
    const indexer = new ElysiumIndexer({
      config: loadIndexerConfig(makeBaseEnv({ POUR_ALPHA_VAULT_FACTORY_ADDRESS: VAULT_FACTORY })),
      rpc,
      store,
      readQuoteUsdPrices: () => Promise.resolve(null),
    });

    // Block 100: initial call watches factory only, detects VaultCreated, immediately fetches VAULT_1 for [100, 100]!
    const res1 = await indexer.syncOnce();
    expect(res1.eventsProcessed).toBe(2);
    expect(getLogsCalls).toHaveLength(2);
    expect(getLogsCalls[0]?.address).toContain(VAULT_FACTORY);
    expect(getLogsCalls[0]?.address).not.toContain(VAULT_1);
    expect(getLogsCalls[1]).toEqual({ fromBlock: 100n, toBlock: 100n, address: [VAULT_1] });

    expect(store.alphaVaults.get(`v4:${VAULT_1}`)?.pendingDepositsKntq).toBe((100n * E18).toString());
    expect(store.alphaVaultRequests.get(`v4:${VAULT_1}:${ALICE}`)?.pendingDepositKntq).toBe((100n * E18).toString());

    // Block 101: subsequent batch automatically includes VAULT_1 from getKnownAlphaVaults!
    currentHead = 101n;
    await indexer.syncOnce();
    expect(getLogsCalls).toHaveLength(3);
    expect(getLogsCalls[2]?.address).toContain(VAULT_FACTORY);
    expect(getLogsCalls[2]?.address).toContain(VAULT_1);
  });
});
