import { PGlite } from '@electric-sql/pglite';
import {
  ELYSIUM_ADDRESSES,
  MULTICALL3_ABI,
  POUR_PREDICT_ABI,
  PREDICT_MARKET_KIND,
  PREDICT_OUTCOME,
  PREDICT_SIDE,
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
  encodeFunctionResult,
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
const PREDICT = getAddress('0x8000000000000000000000000000000000000008');
const POOL_MGR = ELYSIUM_ADDRESSES.PoolManager;

const TOKEN_A = getAddress('0x999999999999999999999999999999999999901d');
const TOKEN_B = getAddress('0x888888888888888888888888888888888888901d');
const CREATOR = getAddress('0x7777777777777777777777777777777777777777');
const ALICE = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const BOB = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const CHALLENGER = getAddress('0xcccccccccccccccccccccccccccccccccccccccc');
const TREASURY = getAddress('0xdddddddddddddddddddddddddddddddddddddddd');

const POOL_ID_A = '0x1111111111111111111111111111111111111111111111111111111111111111' as Hex;
const POOL_ID_B = '0x2222222222222222222222222222222222222222222222222222222222222222' as Hex;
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
  pourPredict: PREDICT,
};

function h(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

function encodePredictLog(
  eventName:
    | 'MilestoneMarketCreated'
    | 'DeathmatchMarketCreated'
    | 'BetPlaced'
    | 'MilestoneCheckpointed'
    | 'CheckpointReset'
    | 'DeathmatchStartSampled'
    | 'DeathmatchEndSampled'
    | 'MarketResolved'
    | 'WinningsClaimed'
    | 'PartnerFeesClaimed',
  indexedArgs: Record<string, unknown>,
  dataSig: string,
  dataValues: readonly unknown[],
  blockNumber: bigint,
  txHash: Hex,
  logIndex: number,
  address: Address = PREDICT,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: POUR_PREDICT_ABI,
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

describe('PourPredict config & watched addresses', () => {
  it('supports optional POUR_PREDICT_ADDRESS on flat env and pourPredict in POUR_DEPLOYMENTS_JSON', () => {
    const withoutPredict = loadIndexerConfig(makeBaseEnv());
    expect(withoutPredict.contracts.pourPredict).toBeNull();
    expect(getWatchedAddresses(withoutPredict.contracts)).not.toContain(PREDICT);

    const zeroPredict = loadIndexerConfig(makeBaseEnv({ POUR_PREDICT_ADDRESS: zeroAddress }));
    expect(zeroPredict.contracts.pourPredict).toBeNull();

    const withPredict = loadIndexerConfig(makeBaseEnv({ POUR_PREDICT_ADDRESS: PREDICT.toLowerCase() }));
    expect(withPredict.contracts.pourPredict).toBe(PREDICT);
    expect(getWatchedAddresses(withPredict.contracts)).toContain(PREDICT);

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
            pourPredict: PREDICT.toLowerCase(),
          },
        },
      ]),
    });
    const fromJson = loadIndexerConfig(jsonEnv);
    expect(fromJson.contracts.pourPredict).toBe(PREDICT);
    expect(fromJson.deployments[0]?.contracts.pourPredict).toBe(PREDICT);
  });
});

describe('PourPredict event decoder', () => {
  it('decodes all 10 PourPredict events from real ABI-encoded viem logs and ignores foreign addresses', () => {
    const ts = 1_750_000_000;

    const logs: RawRpcLog[] = [
      encodePredictLog(
        'MilestoneMarketCreated',
        { marketId: 1n, token: TOKEN_A, poolId: POOL_ID_A },
        'int24 startTick, int24 targetTick, uint40 betCloseAt, uint40 resolveAt, uint256 maxTotalPotKntq',
        [-1000, 5931, ts + 600, ts + 4200, 1000n * 10n ** 18n],
        10n,
        h(1),
        0,
      ),
      encodePredictLog(
        'DeathmatchMarketCreated',
        { marketId: 2n, tokenA: TOKEN_A, tokenB: TOKEN_B },
        'uint40 betCloseAt, uint40 resolveAt, uint256 maxTotalPotKntq',
        [ts + 600, ts + 4200, 2000n * 10n ** 18n],
        11n,
        h(2),
        0,
      ),
      encodePredictLog(
        'BetPlaced',
        { marketId: 1n, bettor: ALICE },
        'uint8 side, uint256 amountKntq',
        [PREDICT_SIDE.YES, 100n * 10n ** 18n],
        12n,
        h(3),
        0,
      ),
      encodePredictLog(
        'MilestoneCheckpointed',
        { marketId: 1n },
        'uint8 hitCount, int24 liveTick, bool milestoneHit',
        [1, 6000, false],
        13n,
        h(4),
        0,
      ),
      encodePredictLog(
        'CheckpointReset',
        { marketId: 1n, challenger: CHALLENGER },
        'int24 liveTick',
        [5000],
        14n,
        h(5),
        0,
      ),
      encodePredictLog(
        'DeathmatchStartSampled',
        { marketId: 2n },
        'uint8 sampleCount, int24 tickA, int24 tickB, bool startLocked',
        [3, -120, 450, true],
        15n,
        h(6),
        0,
      ),
      encodePredictLog(
        'DeathmatchEndSampled',
        { marketId: 2n },
        'uint8 sampleCount, int24 tickA, int24 tickB, bool endLocked',
        [3, 800, 200, true],
        16n,
        h(7),
        0,
      ),
      encodePredictLog(
        'MarketResolved',
        { marketId: 1n },
        'uint8 outcome, uint256 distributablePot, uint256 burnFee, uint256 partnerFee',
        [PREDICT_OUTCOME.YES, 291n * 10n ** 18n, 6n * 10n ** 18n, 3n * 10n ** 18n],
        17n,
        h(8),
        0,
      ),
      encodePredictLog(
        'WinningsClaimed',
        { marketId: 1n, claimer: ALICE },
        'uint256 payoutKntq',
        [291n * 10n ** 18n],
        18n,
        h(9),
        0,
      ),
      encodePredictLog(
        'PartnerFeesClaimed',
        { recipient: CREATOR },
        'uint256 amountKntq',
        [3n * 10n ** 18n],
        19n,
        h(10),
        0,
      ),
    ];

    const decoded = logs.map((log) => decodePourLog(log, CONTRACTS, ts));
    expect(decoded.map((e) => e?.kind)).toEqual([
      'MilestoneMarketCreated',
      'DeathmatchMarketCreated',
      'BetPlaced',
      'MilestoneCheckpointed',
      'CheckpointReset',
      'DeathmatchStartSampled',
      'DeathmatchEndSampled',
      'MarketResolved',
      'WinningsClaimed',
      'PartnerFeesClaimed',
    ]);

    expect(decoded[0]).toMatchObject({
      kind: 'MilestoneMarketCreated',
      args: {
        marketId: 1n,
        token: TOKEN_A,
        poolId: POOL_ID_A,
        startTick: -1000,
        targetTick: 5931,
        betCloseAt: ts + 600,
        resolveAt: ts + 4200,
        maxTotalPotKntq: 1000n * 10n ** 18n,
      },
    });

    expect(decoded[4]).toMatchObject({
      kind: 'CheckpointReset',
      args: { marketId: 1n, liveTick: 5000, challenger: CHALLENGER },
    });

    expect(decoded[5]).toMatchObject({
      kind: 'DeathmatchStartSampled',
      args: { marketId: 2n, sampleCount: 3, tickA: -120, tickB: 450, startLocked: true },
    });

    expect(decoded[9]).toMatchObject({
      kind: 'PartnerFeesClaimed',
      args: { recipient: CREATOR, amountKntq: 3n * 10n ** 18n },
    });

    // When pourPredict is not configured, logs from PREDICT are ignored.
    const withoutPredict: DecoderContracts = { ...CONTRACTS, pourPredict: null };
    expect(decodePourLog(logs[0]!, withoutPredict, ts)).toBeNull();
  });
});

describe('PourPredict end-to-end Postgres (PGlite) reduction & reorg rollback', () => {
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
        predict_markets, predict_bets, predict_checkpoints, predict_claims
      RESTART IDENTITY;
    `);
  });

  it('indexes Milestone lifecycle end-to-end and executes exact multi-step reorg rollbacks', async () => {
    const t0 = 1_750_000_000;
    const memStore = new InMemoryIndexerStore();

    const applyBoth = async (
      blockNumber: bigint,
      timestamp: number,
      events: DecodedPourEvent[],
    ) => {
      const batch = {
        chainId: 99901,
        headBlock: blockNumber,
        finalizedBlock: 0n,
        freshnessState: 'live' as const,
        blocks: [
          {
            blockNumber,
            blockHash: h(10_000 + Number(blockNumber)),
            parentHash: h(10_000 + Number(blockNumber) - 1),
            timestamp,
          },
        ],
        events,
        tokenMetadata: new Map(),
        quoteUsdPrices: QUOTE_PRICES,
      };
      await store.applyBatch(batch);
      await memStore.applyBatch(batch);
    };

    // Block 1: Register tokenA so creator & pool metadata exist + create milestone market 1
    await applyBoth(1n, t0, [
      {
        id: `${h(1)}:0`,
        kind: 'PoolRegistered',
        blockNumber: 1n,
        blockTimestamp: t0,
        txHash: h(1),
        logIndex: 0,
        address: HOOK,
        args: {
          poolId: POOL_ID_A,
          token: TOKEN_A,
          quoteAsset: zeroAddress,
          creator: CREATOR,
          totalFeeBps: 200,
          vaultMode: 0,
        },
      },
      {
        id: `${h(1)}:1`,
        kind: 'MilestoneMarketCreated',
        blockNumber: 1n,
        blockTimestamp: t0,
        txHash: h(1),
        logIndex: 1,
        address: PREDICT,
        args: {
          marketId: 1n,
          token: TOKEN_A,
          poolId: POOL_ID_A,
          startTick: 1000,
          targetTick: 7931,
          betCloseAt: t0 + 600,
          resolveAt: t0 + 4200,
          maxTotalPotKntq: 1000n * 10n ** 18n,
        },
      },
    ]);

    // Block 2: Alice bets 100 YES, Bob bets 200 NO
    await applyBoth(2n, t0 + 60, [
      {
        id: `${h(2)}:0`,
        kind: 'BetPlaced',
        blockNumber: 2n,
        blockTimestamp: t0 + 60,
        txHash: h(2),
        logIndex: 0,
        address: PREDICT,
        args: { marketId: 1n, bettor: ALICE, side: PREDICT_SIDE.YES, amountKntq: 100n * 10n ** 18n },
      },
      {
        id: `${h(2)}:1`,
        kind: 'BetPlaced',
        blockNumber: 2n,
        blockTimestamp: t0 + 60,
        txHash: h(2),
        logIndex: 1,
        address: PREDICT,
        args: { marketId: 1n, bettor: BOB, side: PREDICT_SIDE.NO, amountKntq: 200n * 10n ** 18n },
      },
    ]);

    // Block 3: Alice adds 50 more YES
    await applyBoth(3n, t0 + 120, [
      {
        id: `${h(3)}:0`,
        kind: 'BetPlaced',
        blockNumber: 3n,
        blockTimestamp: t0 + 120,
        txHash: h(3),
        logIndex: 0,
        address: PREDICT,
        args: { marketId: 1n, bettor: ALICE, side: PREDICT_SIDE.YES, amountKntq: 50n * 10n ** 18n },
      },
    ]);

    // Block 4: Checkpoints 1/3, 2/3 then reset!
    await applyBoth(4n, t0 + 700, [
      {
        id: `${h(4)}:0`,
        kind: 'MilestoneCheckpointed',
        blockNumber: 4n,
        blockTimestamp: t0 + 700,
        txHash: h(4),
        logIndex: 0,
        address: PREDICT,
        args: { marketId: 1n, hitCount: 1, liveTick: 8000, milestoneHit: false },
      },
      {
        id: `${h(4)}:1`,
        kind: 'MilestoneCheckpointed',
        blockNumber: 4n,
        blockTimestamp: t0 + 760,
        txHash: h(4),
        logIndex: 1,
        address: PREDICT,
        args: { marketId: 1n, hitCount: 2, liveTick: 8050, milestoneHit: false },
      },
      {
        id: `${h(4)}:2`,
        kind: 'CheckpointReset',
        blockNumber: 4n,
        blockTimestamp: t0 + 780,
        txHash: h(4),
        logIndex: 2,
        address: PREDICT,
        args: { marketId: 1n, liveTick: 7500, challenger: CHALLENGER },
      },
    ]);

    // Block 5: Fresh streak 1/3, 2/3, 3/3
    await applyBoth(5n, t0 + 900, [
      {
        id: `${h(5)}:0`,
        kind: 'MilestoneCheckpointed',
        blockNumber: 5n,
        blockTimestamp: t0 + 900,
        txHash: h(5),
        logIndex: 0,
        address: PREDICT,
        args: { marketId: 1n, hitCount: 1, liveTick: 8100, milestoneHit: false },
      },
      {
        id: `${h(5)}:1`,
        kind: 'MilestoneCheckpointed',
        blockNumber: 5n,
        blockTimestamp: t0 + 960,
        txHash: h(5),
        logIndex: 1,
        address: PREDICT,
        args: { marketId: 1n, hitCount: 2, liveTick: 8200, milestoneHit: false },
      },
      {
        id: `${h(5)}:2`,
        kind: 'MilestoneCheckpointed',
        blockNumber: 5n,
        blockTimestamp: t0 + 1020,
        txHash: h(5),
        logIndex: 2,
        address: PREDICT,
        args: { marketId: 1n, hitCount: 3, liveTick: 8300, milestoneHit: true },
      },
    ]);

    // Block 6: MarketResolved + WinningsClaimed + PartnerFeesClaimed
    const distPot = 3395n * 10n ** 17n; // 339.5 KNTQ
    const burnFee = 7n * 10n ** 18n;
    const partnerFee = 35n * 10n ** 17n;
    await applyBoth(6n, t0 + 1100, [
      {
        id: `${h(6)}:0`,
        kind: 'MarketResolved',
        blockNumber: 6n,
        blockTimestamp: t0 + 1100,
        txHash: h(6),
        logIndex: 0,
        address: PREDICT,
        args: {
          marketId: 1n,
          outcome: PREDICT_OUTCOME.YES,
          distributablePot: distPot,
          burnFee,
          partnerFee,
        },
      },
      {
        id: `${h(6)}:1`,
        kind: 'WinningsClaimed',
        blockNumber: 6n,
        blockTimestamp: t0 + 1100,
        txHash: h(6),
        logIndex: 1,
        address: PREDICT,
        args: { marketId: 1n, claimer: ALICE, payoutKntq: distPot },
      },
      {
        id: `${h(6)}:2`,
        kind: 'PartnerFeesClaimed',
        blockNumber: 6n,
        blockTimestamp: t0 + 1100,
        txHash: h(6),
        logIndex: 2,
        address: PREDICT,
        args: { recipient: CREATOR, amountKntq: partnerFee },
      },
    ]);

    // Idempotent duplicate replay of block 6 must not alter pools, claims, or counts
    await applyBoth(6n, t0 + 1100, [
      {
        id: `${h(6)}:0`,
        kind: 'MarketResolved',
        blockNumber: 6n,
        blockTimestamp: t0 + 1100,
        txHash: h(6),
        logIndex: 0,
        address: PREDICT,
        args: {
          marketId: 1n,
          outcome: PREDICT_OUTCOME.YES,
          distributablePot: distPot,
          burnFee,
          partnerFee,
        },
      },
      {
        id: `${h(6)}:1`,
        kind: 'WinningsClaimed',
        blockNumber: 6n,
        blockTimestamp: t0 + 1100,
        txHash: h(6),
        logIndex: 1,
        address: PREDICT,
        args: { marketId: 1n, claimer: ALICE, payoutKntq: distPot },
      },
    ]);

    // Verify full state in Postgres
    const [m1] = await db.select().from(schema.predictMarkets).where(eq(schema.predictMarkets.id, 'v4:1'));
    expect(m1).toMatchObject({
      id: 'v4:1',
      deployment: 'v4',
      marketId: 1n,
      kind: PREDICT_MARKET_KIND.MILESTONE,
      tokenA: TOKEN_A,
      tokenB: null,
      poolIdA: POOL_ID_A,
      poolIdB: null,
      startTickA: 1000,
      targetTick: 7931,
      targetTickOffset: 6931,
      yesPoolKntq: (150n * 10n ** 18n).toString(),
      noPoolKntq: (200n * 10n ** 18n).toString(),
      distributablePotKntq: distPot.toString(),
      burnFeeKntq: burnFee.toString(),
      partnerFeeKntq: partnerFee.toString(),
      partnerRecipient: CREATOR,
      hitCount: 3,
      milestoneHit: true,
      outcome: PREDICT_OUTCOME.YES,
      createdBlock: 1n,
      resolvedBlock: 6n,
    });

    const betsBefore = await db
      .select()
      .from(schema.predictBets)
      .orderBy(asc(schema.predictBets.blockNumber), asc(schema.predictBets.logIndex));
    expect(betsBefore).toHaveLength(3);
    expect(betsBefore.filter((b) => b.bettor === ALICE).every((b) => b.claimed)).toBe(true);
    expect(betsBefore.find((b) => b.bettor === BOB)?.claimed).toBe(false);

    const checkpointsBefore = await db
      .select()
      .from(schema.predictCheckpoints)
      .orderBy(asc(schema.predictCheckpoints.blockNumber), asc(schema.predictCheckpoints.logIndex));
    expect(checkpointsBefore).toHaveLength(6);
    expect(checkpointsBefore.map((c) => c.eventKind)).toEqual([
      'hit',
      'hit',
      'reset',
      'hit',
      'hit',
      'hit',
    ]);
    expect(checkpointsBefore[2]?.actor).toBe(CHALLENGER);
    expect(checkpointsBefore[5]?.locked).toBe(true);

    const claimsBefore = await db.select().from(schema.predictClaims);
    expect(claimsBefore).toHaveLength(1);
    expect(claimsBefore[0]?.payoutKntq).toBe(distPot.toString());

    // Verify InMemoryIndexerStore parity
    expect(memStore.predictMarkets.get('v4:1')?.outcome).toBe(PREDICT_OUTCOME.YES);
    expect(memStore.predictClaims.size).toBe(1);

    // REORG 1: Roll back block 6 (MarketResolved + WinningsClaimed)
    await store.rollbackFromBlock(6n);
    await memStore.rollbackFromBlock(6n);

    const [m1AfterR1] = await db.select().from(schema.predictMarkets).where(eq(schema.predictMarkets.id, 'v4:1'));
    expect(m1AfterR1).toMatchObject({
      outcome: PREDICT_OUTCOME.UNRESOLVED,
      distributablePotKntq: '0',
      burnFeeKntq: '0',
      partnerFeeKntq: '0',
      resolvedBlock: null,
      hitCount: 3,
      milestoneHit: true,
      yesPoolKntq: (150n * 10n ** 18n).toString(),
      noPoolKntq: (200n * 10n ** 18n).toString(),
    });
    expect(await db.select().from(schema.predictClaims)).toHaveLength(0);
    const betsAfterR1 = await db.select().from(schema.predictBets);
    expect(betsAfterR1.every((b) => b.claimed === false && b.claimedPayoutKntq === '0' && b.claimedBlock === null)).toBe(
      true,
    );
    expect(memStore.predictMarkets.get('v4:1')?.outcome).toBe(PREDICT_OUTCOME.UNRESOLVED);
    expect(memStore.predictMarkets.get('v4:1')?.distributablePotKntq).toBe('0');
    expect(memStore.predictClaims.size).toBe(0);
    expect([...memStore.predictBets.values()].every((b) => !b.claimed)).toBe(true);

    // REORG 2: Roll back block 5 (hits 1..3 after reset -> reverts to reset state hitCount = 0, milestoneHit = false)
    await store.rollbackFromBlock(5n);
    await memStore.rollbackFromBlock(5n);

    const [m1AfterR2] = await db.select().from(schema.predictMarkets).where(eq(schema.predictMarkets.id, 'v4:1'));
    expect(m1AfterR2?.hitCount).toBe(0);
    expect(m1AfterR2?.milestoneHit).toBe(false);
    expect(m1AfterR2?.lastHitAt).toBe(0);
    expect(await db.select().from(schema.predictCheckpoints)).toHaveLength(3);
    expect(memStore.predictMarkets.get('v4:1')?.hitCount).toBe(0);
    expect(memStore.predictMarkets.get('v4:1')?.milestoneHit).toBe(false);

    // REORG 3: Roll back block 3 (Alice's second YES bet of 50 -> yesPool reverts cleanly to 100, noPool stays 200)
    await store.rollbackFromBlock(3n);
    await memStore.rollbackFromBlock(3n);

    const [m1AfterR3] = await db.select().from(schema.predictMarkets).where(eq(schema.predictMarkets.id, 'v4:1'));
    expect(m1AfterR3?.yesPoolKntq).toBe((100n * 10n ** 18n).toString());
    expect(m1AfterR3?.noPoolKntq).toBe((200n * 10n ** 18n).toString());
    expect(await db.select().from(schema.predictBets)).toHaveLength(2);
    expect(await db.select().from(schema.predictCheckpoints)).toHaveLength(0);
    expect(memStore.predictMarkets.get('v4:1')?.yesPoolKntq).toBe((100n * 10n ** 18n).toString());
    expect(memStore.predictBets.size).toBe(2);

    // REORG 4: Roll back block 1 (market creation -> market & all bets removed)
    await store.rollbackFromBlock(1n);
    await memStore.rollbackFromBlock(1n);

    expect(await db.select().from(schema.predictMarkets)).toHaveLength(0);
    expect(await db.select().from(schema.predictBets)).toHaveLength(0);
    expect(memStore.predictMarkets.size).toBe(0);
  });

  it('indexes Deathmatch lifecycle with 3-sample median tick locks and exact reorg rollback', async () => {
    const t0 = 1_760_000_000;
    const memStore = new InMemoryIndexerStore();

    const applyBoth = async (blockNumber: bigint, timestamp: number, events: DecodedPourEvent[]) => {
      const batch = {
        chainId: 99901,
        headBlock: blockNumber,
        finalizedBlock: 0n,
        freshnessState: 'live' as const,
        blocks: [
          {
            blockNumber,
            blockHash: h(20_000 + Number(blockNumber)),
            parentHash: h(20_000 + Number(blockNumber) - 1),
            timestamp,
          },
        ],
        events,
        tokenMetadata: new Map(),
        quoteUsdPrices: QUOTE_PRICES,
        predictMarketMetadata: new Map([
          [
            '2',
            {
              marketId: 2n,
              poolIdA: POOL_ID_A,
              poolIdB: POOL_ID_B,
              tokenAIsCurrency0: true,
              tokenBIsCurrency0: true,
              feeBps: 300,
              partnerRecipient: TREASURY,
            },
          ],
        ]),
      };
      await store.applyBatch(batch);
      await memStore.applyBatch(batch);
    };

    // Block 1: DeathmatchMarketCreated + BetPlaced
    await applyBoth(1n, t0, [
      {
        id: `${h(101)}:0`,
        kind: 'DeathmatchMarketCreated',
        blockNumber: 1n,
        blockTimestamp: t0,
        txHash: h(101),
        logIndex: 0,
        address: PREDICT,
        args: {
          marketId: 2n,
          tokenA: TOKEN_A,
          tokenB: TOKEN_B,
          betCloseAt: t0 + 600,
          resolveAt: t0 + 4200,
          maxTotalPotKntq: 2000n * 10n ** 18n,
        },
      },
      {
        id: `${h(101)}:1`,
        kind: 'BetPlaced',
        blockNumber: 1n,
        blockTimestamp: t0,
        txHash: h(101),
        logIndex: 1,
        address: PREDICT,
        args: { marketId: 2n, bettor: ALICE, side: PREDICT_SIDE.YES, amountKntq: 150n * 10n ** 18n },
      },
      {
        id: `${h(101)}:2`,
        kind: 'BetPlaced',
        blockNumber: 1n,
        blockTimestamp: t0,
        txHash: h(101),
        logIndex: 2,
        address: PREDICT,
        args: { marketId: 2n, bettor: BOB, side: PREDICT_SIDE.NO, amountKntq: 150n * 10n ** 18n },
      },
    ]);

    // Block 2: Start samples 1 & 2 (not locked yet)
    await applyBoth(2n, t0 + 660, [
      {
        id: `${h(102)}:0`,
        kind: 'DeathmatchStartSampled',
        blockNumber: 2n,
        blockTimestamp: t0 + 600,
        txHash: h(102),
        logIndex: 0,
        address: PREDICT,
        args: { marketId: 2n, sampleCount: 1, tickA: 300, tickB: -100, startLocked: false },
      },
      {
        id: `${h(102)}:1`,
        kind: 'DeathmatchStartSampled',
        blockNumber: 2n,
        blockTimestamp: t0 + 660,
        txHash: h(102),
        logIndex: 1,
        address: PREDICT,
        args: { marketId: 2n, sampleCount: 2, tickA: 100, tickB: -500, startLocked: false },
      },
    ]);

    // Block 3: Start sample 3 -> locks median(300, 100, 220) = 220 and median(-100, -500, -250) = -250
    await applyBoth(3n, t0 + 720, [
      {
        id: `${h(103)}:0`,
        kind: 'DeathmatchStartSampled',
        blockNumber: 3n,
        blockTimestamp: t0 + 720,
        txHash: h(103),
        logIndex: 0,
        address: PREDICT,
        args: { marketId: 2n, sampleCount: 3, tickA: 220, tickB: -250, startLocked: true },
      },
    ]);

    // Block 4: End samples 1, 2, 3 -> locks median(900, 1100, 1000) = 1000 and median(0, -100, -50) = -50
    await applyBoth(4n, t0 + 4320, [
      {
        id: `${h(104)}:0`,
        kind: 'DeathmatchEndSampled',
        blockNumber: 4n,
        blockTimestamp: t0 + 4200,
        txHash: h(104),
        logIndex: 0,
        address: PREDICT,
        args: { marketId: 2n, sampleCount: 1, tickA: 900, tickB: 0, endLocked: false },
      },
      {
        id: `${h(104)}:1`,
        kind: 'DeathmatchEndSampled',
        blockNumber: 4n,
        blockTimestamp: t0 + 4260,
        txHash: h(104),
        logIndex: 1,
        address: PREDICT,
        args: { marketId: 2n, sampleCount: 2, tickA: 1100, tickB: -100, endLocked: false },
      },
      {
        id: `${h(104)}:2`,
        kind: 'DeathmatchEndSampled',
        blockNumber: 4n,
        blockTimestamp: t0 + 4320,
        txHash: h(104),
        logIndex: 2,
        address: PREDICT,
        args: { marketId: 2n, sampleCount: 3, tickA: 1000, tickB: -50, endLocked: true },
      },
    ]);

    // Block 5: MarketResolved (YES wins)
    await applyBoth(5n, t0 + 4350, [
      {
        id: `${h(105)}:0`,
        kind: 'MarketResolved',
        blockNumber: 5n,
        blockTimestamp: t0 + 4350,
        txHash: h(105),
        logIndex: 0,
        address: PREDICT,
        args: {
          marketId: 2n,
          outcome: PREDICT_OUTCOME.YES,
          distributablePot: 291n * 10n ** 18n,
          burnFee: 6n * 10n ** 18n,
          partnerFee: 3n * 10n ** 18n,
        },
      },
    ]);

    const [dm] = await db.select().from(schema.predictMarkets).where(eq(schema.predictMarkets.id, 'v4:2'));
    expect(dm).toMatchObject({
      id: 'v4:2',
      kind: PREDICT_MARKET_KIND.DEATHMATCH,
      tokenA: TOKEN_A,
      tokenB: TOKEN_B,
      poolIdA: POOL_ID_A,
      poolIdB: POOL_ID_B,
      partnerRecipient: TREASURY,
      startSamplesCount: 3,
      startLocked: true,
      startTickA: 220,
      startTickB: -250,
      endSamplesCount: 3,
      endLocked: true,
      endTickA: 1000,
      endTickB: -50,
      outcome: PREDICT_OUTCOME.YES,
      distributablePotKntq: (291n * 10n ** 18n).toString(),
      burnFeeKntq: (6n * 10n ** 18n).toString(),
      partnerFeeKntq: (3n * 10n ** 18n).toString(),
    });
    expect(memStore.predictMarkets.get('v4:2')?.startTickA).toBe(220);
    expect(memStore.predictMarkets.get('v4:2')?.endTickA).toBe(1000);

    // Roll back block 3 (start sample 3, end samples, resolution) -> startLocked reverts to false, ticks to 0
    await store.rollbackFromBlock(3n);
    await memStore.rollbackFromBlock(3n);

    const [dmReorged] = await db.select().from(schema.predictMarkets).where(eq(schema.predictMarkets.id, 'v4:2'));
    expect(dmReorged).toMatchObject({
      startSamplesCount: 2,
      startLocked: false,
      startTickA: 0,
      startTickB: 0,
      endSamplesCount: 0,
      endLocked: false,
      endTickA: 0,
      endTickB: 0,
      outcome: PREDICT_OUTCOME.UNRESOLVED,
      distributablePotKntq: '0',
      resolvedBlock: null,
    });
    expect(memStore.predictMarkets.get('v4:2')?.startLocked).toBe(false);
    expect(memStore.predictMarkets.get('v4:2')?.startSamplesCount).toBe(2);
  });

  it('isolates predict markets and reorg rollbacks across deployments sharing marketId = 1', async () => {
    const t0 = 1_765_000_000;
    const makeBatch = (deployment: string, blockNumber: bigint, events: DecodedPourEvent[]) => ({
      deployment,
      chainId: 99901,
      headBlock: blockNumber,
      finalizedBlock: 0n,
      freshnessState: 'live' as const,
      blocks: [
        {
          blockNumber,
          blockHash: h(30_000 + Number(blockNumber)),
          parentHash: h(30_000 + Number(blockNumber) - 1),
          timestamp: t0 + Number(blockNumber),
        },
      ],
      events,
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    await store.applyBatch(
      makeBatch('v4', 10n, [
        {
          id: `${h(301)}:0`,
          kind: 'MilestoneMarketCreated',
          blockNumber: 10n,
          blockTimestamp: t0 + 10,
          txHash: h(301),
          logIndex: 0,
          address: PREDICT,
          args: {
            marketId: 1n,
            token: TOKEN_A,
            poolId: POOL_ID_A,
            startTick: 0,
            targetTick: 4055,
            betCloseAt: t0 + 600,
            resolveAt: t0 + 4200,
            maxTotalPotKntq: 1000n * 10n ** 18n,
          },
        },
      ]),
    );
    await store.applyBatch(
      makeBatch('v5', 10n, [
        {
          id: `${h(302)}:0`,
          kind: 'MilestoneMarketCreated',
          blockNumber: 10n,
          blockTimestamp: t0 + 10,
          txHash: h(302),
          logIndex: 0,
          address: PREDICT,
          args: {
            marketId: 1n,
            token: TOKEN_B,
            poolId: POOL_ID_B,
            startTick: 500,
            targetTick: 7431,
            betCloseAt: t0 + 600,
            resolveAt: t0 + 4200,
            maxTotalPotKntq: 500n * 10n ** 18n,
          },
        },
      ]),
    );

    await store.rollbackFromBlock(10n, 'v5');

    const remaining = await db.select().from(schema.predictMarkets);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.id).toBe('v4:1');
    expect(remaining[0]?.tokenA).toBe(TOKEN_A);
  });
});

describe('ElysiumIndexer PourPredict log subscription', () => {
  it('includes pourPredict in getLogs address filter when configured and skips when null', async () => {
    const t0 = 1_750_000_000;
    const seenAddressesWith: Address[][] = [];
    const seenAddressesWithout: Address[][] = [];

    const makeRpc = (
      sink: Address[][],
      logs: RawRpcLog[],
    ): IndexerRpcClient => ({
      getBlockNumber: () => Promise.resolve(100n),
      getLogs: ({ address }) => {
        sink.push(address ? [...address] : []);
        return Promise.resolve(logs);
      },
      getBlock: ({ blockNumber }): Promise<RpcBlockHeader> =>
        Promise.resolve({
          number: blockNumber,
          hash: keccak256(toBytes(`blk-${blockNumber}`)),
          parentHash: keccak256(toBytes(`blk-${blockNumber - 1n}`)),
          timestamp: t0,
        }),
    });

    const createLog = encodePredictLog(
      'MilestoneMarketCreated',
      { marketId: 7n, token: TOKEN_A, poolId: POOL_ID_A },
      'int24 startTick, int24 targetTick, uint40 betCloseAt, uint40 resolveAt, uint256 maxTotalPotKntq',
      [100, 7031, t0 + 600, t0 + 4200, 500n * 10n ** 18n],
      100n,
      h(700),
      0,
    );

    const storeWith = new InMemoryIndexerStore();
    const indexerWith = new ElysiumIndexer({
      config: loadIndexerConfig(makeBaseEnv({ POUR_PREDICT_ADDRESS: PREDICT })),
      rpc: makeRpc(seenAddressesWith, [createLog]),
      store: storeWith,
      readQuoteUsdPrices: () => Promise.resolve(null),
    });
    const resWith = await indexerWith.syncOnce();
    expect(resWith.eventsProcessed).toBe(1);
    expect(seenAddressesWith[0]).toContain(PREDICT);
    expect(storeWith.predictMarkets.get('v4:7')?.tokenA).toBe(TOKEN_A);

    const storeWithout = new InMemoryIndexerStore();
    const indexerWithout = new ElysiumIndexer({
      config: loadIndexerConfig(makeBaseEnv()),
      rpc: makeRpc(seenAddressesWithout, []),
      store: storeWithout,
      readQuoteUsdPrices: () => Promise.resolve(null),
    });
    await indexerWithout.syncOnce();
    expect(seenAddressesWithout[0]).not.toContain(PREDICT);
  });

  it('hydrates Deathmatch metadata from PourPredict.getMarket via Multicall3 during syncOnce', async () => {
    const t0 = 1_750_000_000;
    const dmLog = encodePredictLog(
      'DeathmatchMarketCreated',
      { marketId: 9n, tokenA: TOKEN_A, tokenB: TOKEN_B },
      'uint40 betCloseAt, uint40 resolveAt, uint256 maxTotalPotKntq',
      [t0 + 600, t0 + 4200, 1500n * 10n ** 18n],
      100n,
      h(900),
      0,
    );

    const getMarketReturn = encodeFunctionResult({
      abi: POUR_PREDICT_ABI,
      functionName: 'getMarket',
      result: {
        kind: PREDICT_MARKET_KIND.DEATHMATCH,
        outcome: PREDICT_OUTCOME.UNRESOLVED,
        isToken0A: false,
        isToken0B: true,
        milestoneHit: false,
        startLocked: false,
        endLocked: false,
        hitCount: 0,
        startSampleCount: 0,
        endSampleCount: 0,
        feeBps: 400,
        createdAt: t0,
        betCloseAt: t0 + 600,
        resolveAt: t0 + 4200,
        lastHitAt: 0,
        lastStartSampleAt: 0,
        lastEndSampleAt: 0,
        targetTick: 0,
        startTickA: 0,
        startTickB: 0,
        endTickA: 0,
        endTickB: 0,
        tokenA: TOKEN_A,
        tokenB: TOKEN_B,
        partnerRecipient: TREASURY,
        poolIdA: POOL_ID_A,
        poolIdB: POOL_ID_B,
        maxTotalPotKntq: 1500n * 10n ** 18n,
        yesPool: 0n,
        noPool: 0n,
        distributablePot: 0n,
      },
    });

    const multicallReturn = encodeFunctionResult({
      abi: MULTICALL3_ABI,
      functionName: 'aggregate3',
      result: [{ success: true, returnData: getMarketReturn }],
    });

    const store = new InMemoryIndexerStore();
    const indexer = new ElysiumIndexer({
      config: loadIndexerConfig(makeBaseEnv({ POUR_PREDICT_ADDRESS: PREDICT })),
      rpc: {
        getBlockNumber: () => Promise.resolve(100n),
        getLogs: () => Promise.resolve([dmLog]),
        getBlock: ({ blockNumber }): Promise<RpcBlockHeader> =>
          Promise.resolve({
            number: blockNumber,
            hash: keccak256(toBytes(`blk-${blockNumber}`)),
            parentHash: keccak256(toBytes(`blk-${blockNumber - 1n}`)),
            timestamp: t0,
          }),
        call: () => Promise.resolve({ data: multicallReturn }),
      },
      store,
      readQuoteUsdPrices: () => Promise.resolve(null),
    });

    await indexer.syncOnce();
    expect(store.predictMarkets.get('v4:9')).toMatchObject({
      poolIdA: POOL_ID_A,
      poolIdB: POOL_ID_B,
      tokenAIsCurrency0: false,
      tokenBIsCurrency0: true,
      feeBps: 400,
      partnerRecipient: TREASURY,
    });
  });
});
