import { PGlite } from '@electric-sql/pglite';
import { ELYSIUM_ADDRESSES, MIN_BUYER_THRESHOLD } from '@pour/shared';
import { eq } from 'drizzle-orm';
import { drizzle, type PgliteQueryResultHKT } from 'drizzle-orm/pglite';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Address, type Hex, getAddress, keccak256, toBytes, zeroAddress } from 'viem';
import * as schema from '../db/schema.js';
import { normalizeDecimalString } from '../candles.js';
import type { DecodedPourEvent } from '../decoder.js';
import { PostgresIndexerStore } from '../store.js';

const require = createRequire(import.meta.url);
const { pushSchema } = require('drizzle-kit/api') as typeof import('drizzle-kit/api');

const HOOK = getAddress('0x20000000000000000000000000000000000020CC');
const FACTORY = getAddress('0x1000000000000000000000000000000000000001');
const POOL_MGR = ELYSIUM_ADDRESSES.PoolManager;
const DIV_VAULT = getAddress('0x3000000000000000000000000000000000000003');
const SOCIAL_VAULT = getAddress('0x4000000000000000000000000000000000000004');
const ARENA = getAddress('0x6000000000000000000000000000000000000006');
const POUR_VAULT = getAddress('0x7000000000000000000000000000000000000007');

const TOKEN = getAddress('0x999999999999999999999999999999999999901d');
const CREATOR = getAddress('0x8888888888888888888888888888888888888888');
const BUYER = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const REFERRER = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const POOL_ID = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' as Hex;
const HANDLE_HASH = keccak256(toBytes('pg_kol'));
const QUOTE_PRICES = new Map<Address, string>([
  [zeroAddress, '25'],
  [ELYSIUM_ADDRESSES.USDC, '1'],
]);

function h(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

describe('PostgresIndexerStore against real PostgreSQL (PGlite)', () => {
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
        daily_arena_entries, token_images, premined_salts, indexed_events
      RESTART IDENTITY;
    `);
  });

  it('executes full lifecycle, Y2038+ timestamps, uint256 epochs, bounded candle rebuilds, and block-0 rollback in Postgres', async () => {
    const tFuture = 2_500_000_000; // Year 2049 (> Y2038 int32 max!)
    const epoch = BigInt(Math.floor(tFuture / 86_400));
    const hugeEpoch = 2n ** 200n;

    const batch0Events: DecodedPourEvent[] = [
      {
        id: `${h(1)}:0`,
        kind: 'DividendTokenRegistered',
        blockNumber: 0n,
        blockTimestamp: tFuture,
        txHash: h(1),
        logIndex: 0,
        address: DIV_VAULT,
        args: { token: TOKEN, quoteAsset: zeroAddress, rewardAsset: ELYSIUM_ADDRESSES.USDC },
      },
      {
        id: `${h(1)}:1`,
        kind: 'PoolRegistered',
        blockNumber: 0n,
        blockTimestamp: tFuture,
        txHash: h(1),
        logIndex: 1,
        address: HOOK,
        args: {
          poolId: POOL_ID,
          token: TOKEN,
          quoteAsset: zeroAddress,
          creator: CREATOR,
          totalFeeBps: 200,
          vaultMode: 2,
        },
      },
      {
        id: `${h(1)}:2`,
        kind: 'TokenLaunched',
        blockNumber: 0n,
        blockTimestamp: tFuture,
        txHash: h(1),
        logIndex: 2,
        address: FACTORY,
        args: {
          token: TOKEN,
          poolId: POOL_ID,
          creator: CREATOR,
          quoteAsset: zeroAddress,
          vaultMode: 2,
          ctoOriginAddress: zeroAddress,
          devTokensOut: 0n,
        },
      },
      {
        id: `${h(1)}:3`,
        kind: 'PoolSwap',
        blockNumber: 0n,
        blockTimestamp: tFuture,
        txHash: h(1),
        logIndex: 3,
        address: POOL_MGR,
        args: {
          id: POOL_ID,
          sender: BUYER,
          amount0: -(10n ** 18n),
          amount1: 1000n * 10n ** 18n,
          sqrtPriceX96: 1n << 96n,
          liquidity: 10n ** 21n,
          tick: 0,
          fee: 0,
        },
      },
      {
        id: `${h(1)}:4`,
        kind: 'PotFunded',
        blockNumber: 0n,
        blockTimestamp: tFuture,
        txHash: h(1),
        logIndex: 4,
        address: ARENA,
        args: { epoch: hugeEpoch, funder: CREATOR, amount: 1n },
      },
      {
        id: `${h(1)}:5`,
        kind: 'SocialFeeCredited',
        blockNumber: 0n,
        blockTimestamp: tFuture,
        txHash: h(1),
        logIndex: 5,
        address: SOCIAL_VAULT,
        args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress, amount: 400n },
      },
    ];

    await store.applyBatch({
      chainId: 99901,
      headBlock: 0n,
      finalizedBlock: 0n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 0n, blockHash: h(1000), parentHash: h(999), timestamp: tFuture }],
      events: batch0Events,
      tokenMetadata: new Map([[POOL_ID, { poolId: POOL_ID, name: 'PG Token', symbol: 'PGT' }]]),
      quoteUsdPrices: QUOTE_PRICES,
    });

    // Block 1 adds another swap in same candle + dividend + burn + arena swap + fee lowering
    await store.applyBatch({
      chainId: 99901,
      headBlock: 1n,
      finalizedBlock: 0n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 1n, blockHash: h(1001), parentHash: h(1000), timestamp: tFuture + 10 }],
      events: [
        {
          id: `${h(2)}:0`,
          kind: 'PoolSwap',
          blockNumber: 1n,
          blockTimestamp: tFuture + 10,
          txHash: h(2),
          logIndex: 0,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            sender: BUYER,
            amount0: -(2n * 10n ** 18n),
            amount1: 1500n * 10n ** 18n,
            sqrtPriceX96: (1n << 96n) * 2n,
            liquidity: 10n ** 21n,
            tick: 10,
            fee: 0,
          },
        },
        {
          id: `${h(2)}:1`,
          kind: 'HypeSwapRecorded',
          blockNumber: 1n,
          blockTimestamp: tFuture + 10,
          txHash: h(2),
          logIndex: 1,
          address: ARENA,
          args: {
            epoch,
            token: TOKEN,
            buyer: BUYER,
            referrer: REFERRER,
            buyHypeVolume: MIN_BUYER_THRESHOLD,
            protocolFeeHype: 500n,
            potContributionHype: 100n,
            isCtoDayOne: false,
          },
        },
        {
          id: `${h(2)}:2`,
          kind: 'PourBuybackBurned',
          blockNumber: 1n,
          blockTimestamp: tFuture + 10,
          txHash: h(2),
          logIndex: 2,
          address: POUR_VAULT,
          args: { pourToken: TOKEN, poolId: POOL_ID, hypeSpent: 10n, pourBurned: 999n },
        },
        {
          id: `${h(2)}:3`,
          kind: 'PoolFeeLowered',
          blockNumber: 1n,
          blockTimestamp: tFuture + 10,
          txHash: h(2),
          logIndex: 3,
          address: HOOK,
          args: { poolId: POOL_ID, previousFeeBps: 200, newFeeBps: 100 },
        },
      ],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    expect((await store.getState())?.lastIndexedBlock).toBe(1n);
    expect((await store.getState())?.totalPourBurned).toBe(999n);
    expect(await store.getEarliestBlockNumber()).toBe(0n);

    const candleRowsBefore = await db.select().from(schema.candles1m);
    expect(candleRowsBefore[0]?.trades).toBe(2);

    const hugeRows = await db.select().from(schema.dailyArenaEpochs);
    expect(hugeRows.find((r) => r.epoch === hugeEpoch.toString())?.potHype).toBe('1');

    // Rollback block 1: candle reverts to 1 trade, fee reverts to 200, rewardAsset stays USDC, burn reverts to 0
    await store.rollbackFromBlock(1n);
    const candleRowsAfter = await db.select().from(schema.candles1m);
    expect(candleRowsAfter[0]?.trades).toBe(1);
    const [tok] = await db.select().from(schema.tokens);
    expect(tok?.totalFeeBps).toBe(200);
    expect(tok?.dividendRewardAsset).toBe(ELYSIUM_ADDRESSES.USDC);
    expect((await store.getState())?.totalPourBurned).toBe(0n);

    // UpdateSyncStatus marks block 0 finalized without raw sql template
    await store.updateSyncStatus({
      chainId: 99901,
      headBlock: 100n,
      finalizedBlock: 0n,
      freshnessState: 'delayed',
      updatedAt: tFuture + 20,
    });
    expect((await store.getBlock(0n))?.finalized).toBe(true);
    expect((await store.getState())?.freshnessState).toBe('delayed');

    // Rollback from block 0 clears indexer_state completely so syncOnce resumes from block 0
    await store.rollbackFromBlock(0n);
    expect(await store.getState()).toBeNull();
    expect(await store.getEarliestBlockNumber()).toBeNull();
  });

  it('chunks >500-row inserts without exceeding Postgres bind parameter limits (C3)', async () => {
    const t0 = 1_700_000_000;
    const blocks = Array.from({ length: 650 }, (_, idx) => ({
      blockNumber: BigInt(idx + 1),
      blockHash: h(10_000 + idx + 1),
      parentHash: h(10_000 + idx),
      timestamp: t0 + idx,
    }));
    const events: DecodedPourEvent[] = Array.from({ length: 650 }, (_, idx) => ({
      id: `${h(50_000 + idx)}:0`,
      kind: 'PotFunded',
      blockNumber: BigInt(idx + 1),
      blockTimestamp: t0 + idx,
      txHash: h(50_000 + idx),
      logIndex: 0,
      address: ARENA,
      args: { epoch: BigInt(idx + 1), funder: CREATOR, amount: 1n },
    }));

    await store.applyBatch({
      chainId: 99901,
      headBlock: 650n,
      finalizedBlock: 600n,
      freshnessState: 'live',
      blocks,
      events,
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const blockRows = await db.select().from(schema.indexedBlocks);
    const epochRows = await db.select().from(schema.dailyArenaEpochs);
    expect(blockRows).toHaveLength(650);
    expect(epochRows).toHaveLength(650);
  });

  it('marks premined_salts consumed on TokenLaunched and restores on reorg rollback', async () => {
    const t0 = 1_700_000_000;
    const launchTx = h(777);

    await db.insert(schema.preminedSalts).values({
      userSalt: h(888),
      predictedAddress: TOKEN,
      creatorAddress: CREATOR,
      reservedAt: t0 - 10,
      reservationExpiresAt: t0 + 300,
      consumedTxHash: null,
      createdAt: t0 - 20,
    });

    await store.applyBatch({
      chainId: 99901,
      headBlock: 5n,
      finalizedBlock: 4n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 5n, blockHash: h(5005), parentHash: h(5004), timestamp: t0 }],
      events: [
        {
          id: `${launchTx}:0`,
          kind: 'TokenLaunched',
          blockNumber: 5n,
          blockTimestamp: t0,
          txHash: launchTx,
          logIndex: 0,
          address: FACTORY,
          args: {
            token: TOKEN,
            poolId: POOL_ID,
            creator: CREATOR,
            quoteAsset: zeroAddress,
            vaultMode: 3,
            ctoOriginAddress: zeroAddress,
            devTokensOut: 0n,
          },
        },
      ],
      tokenMetadata: new Map([[POOL_ID, { poolId: POOL_ID, name: 'Salt Token', symbol: 'SALT' }]]),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const [consumed] = await db.select().from(schema.preminedSalts);
    expect(consumed?.consumedTxHash).toBe(launchTx.toLowerCase());

    await store.rollbackFromBlock(5n);
    const [restored] = await db.select().from(schema.preminedSalts);
    expect(restored?.consumedTxHash).toBeNull();
  });

  it('skips token table reads on empty batches and decays stale 24h volume for quiet tokens', async () => {
    const t0 = 1_700_000_000;
    await store.applyBatch({
      chainId: 99901,
      headBlock: 1n,
      finalizedBlock: 0n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 1n, blockHash: h(101), parentHash: h(100), timestamp: t0 }],
      events: [
        {
          id: `${h(1)}:0`,
          kind: 'PoolRegistered',
          blockNumber: 1n,
          blockTimestamp: t0,
          txHash: h(1),
          logIndex: 0,
          address: HOOK,
          args: {
            poolId: POOL_ID,
            token: TOKEN,
            quoteAsset: zeroAddress,
            creator: CREATOR,
            totalFeeBps: 200,
            vaultMode: 0,
          },
        },
        {
          id: `${h(1)}:1`,
          kind: 'PoolSwap',
          blockNumber: 1n,
          blockTimestamp: t0,
          txHash: h(1),
          logIndex: 1,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            sender: BUYER,
            amount0: -(10n ** 18n),
            amount1: 1000n * 10n ** 18n,
            sqrtPriceX96: 1n << 96n,
            liquidity: 10n ** 21n,
            tick: 0,
            fee: 0,
          },
        },
      ],
      tokenMetadata: new Map([[POOL_ID, { poolId: POOL_ID, name: 'Quiet Token', symbol: 'QUIET' }]]),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const [before] = await db.select().from(schema.tokens);
    expect(normalizeDecimalString(before?.volume24hUsd ?? '0')).toBe('25');

    // Empty batch 10s later preserves totalLaunches without running token queries or decaying yet
    await store.applyBatch({
      chainId: 99901,
      headBlock: 2n,
      finalizedBlock: 1n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 2n, blockHash: h(102), parentHash: h(101), timestamp: t0 + 10 }],
      events: [],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });
    expect((await store.getState())?.totalLaunches).toBe(1);
    const [mid] = await db.select().from(schema.tokens);
    expect(normalizeDecimalString(mid?.volume24hUsd ?? '0')).toBe('25');

    // Empty batch >24h later triggers periodic quiet-token 24h volume decay to 0
    await store.applyBatch({
      chainId: 99901,
      headBlock: 3n,
      finalizedBlock: 2n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 3n, blockHash: h(103), parentHash: h(102), timestamp: t0 + 86_500 }],
      events: [],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });
    expect((await store.getState())?.totalLaunches).toBe(1);
    const [after] = await db.select().from(schema.tokens);
    expect(normalizeDecimalString(after?.volume24hUsd ?? '0')).toBe('0');
  });

  it('preserves existing xHandle across Postgres x_vault_balances rewrites/rollbacks and materializes audit indexes (BK-M7, BK-H2)', async () => {
    const idxRes = await pg.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE indexname IN ('indexed_events_kind_block_idx', 'swaps_token_block_idx')`,
    );
    expect(idxRes.rows.map((r) => r.indexname).sort()).toEqual([
      'indexed_events_kind_block_idx',
      'swaps_token_block_idx',
    ]);

    const t0 = 1_750_000_000;
    await store.applyBatch({
      chainId: 99901,
      headBlock: 1n,
      finalizedBlock: 0n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 1n, blockHash: h(201), parentHash: h(200), timestamp: t0 }],
      events: [
        {
          id: `${h(201)}:0`,
          kind: 'SocialFeeCredited',
          blockNumber: 1n,
          blockTimestamp: t0,
          txHash: h(201),
          logIndex: 0,
          address: SOCIAL_VAULT,
          args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress, amount: 1_000n },
        },
      ],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    await db
      .update(schema.xVaultBalances)
      .set({ xHandle: 'pg_kol' })
      .where(eq(schema.xVaultBalances.handleHash, HANDLE_HASH));

    await store.applyBatch({
      chainId: 99901,
      headBlock: 2n,
      finalizedBlock: 0n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 2n, blockHash: h(202), parentHash: h(201), timestamp: t0 + 10 }],
      events: [
        {
          id: `${h(202)}:0`,
          kind: 'SocialFeeCredited',
          blockNumber: 2n,
          blockTimestamp: t0 + 10,
          txHash: h(202),
          logIndex: 0,
          address: SOCIAL_VAULT,
          args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress, amount: 2_500n },
        },
      ],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const [afterRewrite] = await db.select().from(schema.xVaultBalances);
    expect(afterRewrite?.unclaimedAmount).toBe('3500');
    expect(afterRewrite?.xHandle).toBe('pg_kol');

    await store.rollbackFromBlock(2n);
    const [afterRollback] = await db.select().from(schema.xVaultBalances);
    expect(afterRollback?.unclaimedAmount).toBe('1000');
    expect(afterRollback?.xHandle).toBe('pg_kol');
  });

  it('restores PoolInitialized price on Postgres swap rollback and supports sparse getRecentBlocksAtOrBefore', async () => {
    const t0 = 1_760_000_000;
    const initSqrtPrice = (1n << 96n) * 100n;

    await store.applyBatch({
      chainId: 99901,
      headBlock: 10n,
      finalizedBlock: 0n,
      freshnessState: 'live',
      hypeUsdPrice: '25',
      blocks: [{ blockNumber: 10n, blockHash: h(601), parentHash: h(600), timestamp: t0 }],
      events: [
        {
          id: `${h(601)}:0`,
          kind: 'PoolRegistered',
          blockNumber: 10n,
          blockTimestamp: t0,
          txHash: h(601),
          logIndex: 0,
          address: HOOK,
          args: {
            poolId: POOL_ID,
            token: TOKEN,
            quoteAsset: zeroAddress,
            creator: CREATOR,
            totalFeeBps: 200,
            vaultMode: 0,
          },
        },
        {
          id: `${h(601)}:1`,
          kind: 'PoolInitialized',
          blockNumber: 10n,
          blockTimestamp: t0,
          txHash: h(601),
          logIndex: 1,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            currency0: zeroAddress,
            currency1: TOKEN,
            fee: 0,
            tickSpacing: 200,
            hooks: HOOK,
            sqrtPriceX96: initSqrtPrice,
            tick: 0,
          },
        },
      ],
      tokenMetadata: new Map([[POOL_ID, { poolId: POOL_ID, name: 'Rollback Coin', symbol: 'RBC' }]]),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const [beforeSwap] = await db.select().from(schema.tokens);
    const initPriceQuote = normalizeDecimalString(beforeSwap?.priceQuote ?? '0');
    expect(initPriceQuote).toBe('0.0001');

    await store.applyBatch({
      chainId: 99901,
      headBlock: 2010n,
      finalizedBlock: 0n,
      freshnessState: 'live',
      hypeUsdPrice: '25',
      blocks: [{ blockNumber: 2010n, blockHash: h(602), parentHash: h(601), timestamp: t0 + 10 }],
      events: [
        {
          id: `${h(602)}:0`,
          kind: 'PoolSwap',
          blockNumber: 2010n,
          blockTimestamp: t0 + 10,
          txHash: h(602),
          logIndex: 0,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            sender: BUYER,
            amount0: -(10n ** 18n),
            amount1: 1000n * 10n ** 18n,
            sqrtPriceX96: initSqrtPrice * 2n,
            liquidity: 10n ** 21n,
            tick: 100,
            fee: 0,
          },
        },
      ],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const sparse = await store.getRecentBlocksAtOrBefore(2010n, 5);
    expect(sparse.map((b) => b.blockNumber)).toEqual([2010n, 10n]);

    await store.rollbackFromBlock(2010n);
    const [afterRollback] = await db.select().from(schema.tokens);
    expect(normalizeDecimalString(afterRollback?.priceQuote ?? '0')).toBe(initPriceQuote);
    expect(normalizeDecimalString(afterRollback?.priceUsd ?? '0')).toBe('0.0025');
    expect(normalizeDecimalString(afterRollback?.marketCapUsd ?? '0')).toBe('2500000');
  });
});
