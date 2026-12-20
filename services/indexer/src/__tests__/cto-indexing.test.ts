import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import { ELYSIUM_ADDRESSES, LAUNCH_FACTORY_ABI, LAUNCH_HOOK_ABI } from '@pour/shared';
import { eq } from 'drizzle-orm';
import { drizzle, type PgliteQueryResultHKT } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Address,
  type Hex,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  parseAbiParameters,
  zeroAddress,
} from 'viem';
import { type IndexerConfig, loadIndexerConfig } from '../config.js';
import * as schema from '../db/schema.js';
import { type DecodedPourEvent, type DecoderContracts, type RawRpcLog, decodePourLog } from '../decoder.js';
import {
  type CtoSecurityEvent,
  ElysiumIndexer,
  type IndexerRpcClient,
  type RpcBlockHeader,
} from '../ingest.js';
import { InMemoryIndexerStore, PostgresIndexerStore } from '../store.js';

const require = createRequire(import.meta.url);
const { pushSchema } = require('drizzle-kit/api') as typeof import('drizzle-kit/api');

const CONTRACTS: DecoderContracts = {
  launchFactory: getAddress('0x1000000000000000000000000000000000000001'),
  launchHook: getAddress('0x20000000000000000000000000000000000020CC'),
  dividendVault: getAddress('0x3000000000000000000000000000000000000003'),
  socialFeeVault: getAddress('0x4000000000000000000000000000000000000004'),
  referralVault: getAddress('0x5000000000000000000000000000000000000005'),
  dailyArena: getAddress('0x6000000000000000000000000000000000000006'),
  pourBuybackVault: getAddress('0x7000000000000000000000000000000000000007'),
  poolManager: ELYSIUM_ADDRESSES.PoolManager,
};

const TOKEN = getAddress('0x999999999999999999999999999999999999901d');
const OTHER_TOKEN = getAddress('0x888888888888888888888888888888888888901d');
const CREATOR = getAddress('0x1111111111111111111111111111111111111111');
const LEAD = getAddress('0x2222222222222222222222222222222222222222');
const PARTNER = getAddress('0x3333333333333333333333333333333333333333');
const RIVAL = getAddress('0x4444444444444444444444444444444444444444');
const POOL_ID = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' as Hex;
const VETO_NOTE = 'Creator vetoed CTO (14-day cooldown active)';
const QUOTE_PRICES = new Map<Address, string>([
  [zeroAddress, '25'],
  [ELYSIUM_ADDRESSES.USDC, '1'],
]);

function h(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

function makeLog(
  address: Address,
  topics: readonly (Hex | Hex[] | null)[],
  data: Hex,
  blockNumber: bigint,
  txHash: Hex,
  logIndex = 0,
): RawRpcLog {
  return {
    address,
    topics: topics.filter((topic): topic is Hex => typeof topic === 'string'),
    data,
    blockNumber,
    blockHash: h(Number(blockNumber) + 1000),
    transactionHash: txHash,
    logIndex,
  };
}

function encodePoolRegisteredLog(blockNumber: bigint, txHash: Hex, logIndex = 0): RawRpcLog {
  const topics = encodeEventTopics({
    abi: LAUNCH_HOOK_ABI,
    eventName: 'PoolRegistered',
    args: { poolId: POOL_ID, token: TOKEN, quoteAsset: zeroAddress },
  });
  const data = encodeAbiParameters(
    parseAbiParameters('address creator, uint16 totalFeeBps, uint8 vaultMode'),
    [CREATOR, 200, 4],
  );
  return makeLog(CONTRACTS.launchHook, topics, data, blockNumber, txHash, logIndex);
}

function encodeTokenLaunchedLog(blockNumber: bigint, txHash: Hex, logIndex = 1): RawRpcLog {
  const topics = encodeEventTopics({
    abi: LAUNCH_FACTORY_ABI,
    eventName: 'TokenLaunched',
    args: { token: TOKEN, poolId: POOL_ID, creator: CREATOR },
  });
  const data = encodeAbiParameters(
    parseAbiParameters('address quoteAsset, uint8 vaultMode, address ctoOriginAddress, uint256 devTokensOut'),
    [zeroAddress, 4, zeroAddress, 0n],
  );
  return makeLog(CONTRACTS.launchFactory, topics, data, blockNumber, txHash, logIndex);
}

function encodeCtoProposedLog(
  blockNumber: bigint,
  txHash: Hex,
  proposedLead: Address,
  executableAt: number,
  proposedSplits: readonly { account: Address; bps: number }[],
  logIndex = 0,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: LAUNCH_HOOK_ABI,
    eventName: 'CtoTakeoverProposed',
    args: { poolId: POOL_ID, token: TOKEN, previousCreator: CREATOR },
  });
  const data = encodeAbiParameters(
    parseAbiParameters('address proposedLead, uint40 executableAt, (address account, uint16 bps)[] proposedSplits'),
    [proposedLead, executableAt, proposedSplits],
  );
  return makeLog(CONTRACTS.launchHook, topics, data, blockNumber, txHash, logIndex);
}

function encodeCtoVetoedLog(
  blockNumber: bigint,
  txHash: Hex,
  cooldownUntil: number,
  logIndex = 0,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: LAUNCH_HOOK_ABI,
    eventName: 'CtoTakeoverVetoed',
    args: { poolId: POOL_ID, token: TOKEN, creator: CREATOR },
  });
  const data = encodeAbiParameters(parseAbiParameters('uint40 cooldownUntil'), [cooldownUntil]);
  return makeLog(CONTRACTS.launchHook, topics, data, blockNumber, txHash, logIndex);
}

function encodeCtoCancelledLog(
  blockNumber: bigint,
  txHash: Hex,
  proposedLead: Address,
  logIndex = 0,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: LAUNCH_HOOK_ABI,
    eventName: 'CtoTakeoverCancelled',
    args: { poolId: POOL_ID, token: TOKEN, proposedLead },
  });
  return makeLog(CONTRACTS.launchHook, topics, '0x', blockNumber, txHash, logIndex);
}

function encodeCtoExecutedLog(
  blockNumber: bigint,
  txHash: Hex,
  newCreator: Address,
  newTeamSplits: readonly { account: Address; bps: number }[],
  logIndex = 0,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: LAUNCH_HOOK_ABI,
    eventName: 'CtoTakeoverExecuted',
    args: { poolId: POOL_ID, token: TOKEN, previousCreator: CREATOR },
  });
  const data = encodeAbiParameters(
    parseAbiParameters('address newCreator, (address account, uint16 bps)[] newTeamSplits'),
    [newCreator, newTeamSplits],
  );
  return makeLog(CONTRACTS.launchHook, topics, data, blockNumber, txHash, logIndex);
}

function makeConfig(startBlock = 1n): IndexerConfig {
  return loadIndexerConfig({
    NODE_ENV: 'test',
    CHAIN_ID: '99901',
    ELYSIUM_RPC_URL: 'https://rpc.keyed.invalid/v1/key',
    DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    LAUNCH_FACTORY_ADDRESS: CONTRACTS.launchFactory,
    LAUNCH_HOOK_ADDRESS: CONTRACTS.launchHook,
    HARD_ASSET_DIVIDEND_VAULT_ADDRESS: CONTRACTS.dividendVault,
    SOCIAL_FEE_VAULT_ADDRESS: CONTRACTS.socialFeeVault,
    REFERRAL_VAULT_ADDRESS: CONTRACTS.referralVault,
    DAILY_ARENA_ADDRESS: CONTRACTS.dailyArena,
    POUR_BUYBACK_VAULT_ADDRESS: CONTRACTS.pourBuybackVault ?? undefined,
    POOL_MANAGER_ADDRESS: CONTRACTS.poolManager,
    START_BLOCK: startBlock.toString(),
  });
}

function makeRpc(blocks: Map<bigint, RpcBlockHeader>, logs: RawRpcLog[], headBlock: () => bigint): IndexerRpcClient {
  return {
    getBlockNumber: () => Promise.resolve(headBlock()),
    getLogs: ({ fromBlock, toBlock }) =>
      Promise.resolve(logs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock)),
    getBlock: ({ blockNumber }) => {
      const hdr = blocks.get(blockNumber);
      if (!hdr) return Promise.reject(new Error(`missing block ${blockNumber}`));
      return Promise.resolve(hdr);
    },
  };
}

function makeAppRow(overrides: Partial<schema.NewCtoApplicationRow> & { id: string }): schema.NewCtoApplicationRow {
  return {
    tokenAddress: TOKEN.toLowerCase(),
    applicant: LEAD.toLowerCase(),
    status: 'pending',
    reason: 'Original dev abandoned socials and liquidity updates for more than seven days.',
    proofUrl: 'https://x.com/example/status/12345',
    xUrl: 'https://x.com/community_cto',
    websiteUrl: null,
    telegramUrl: null,
    proposedSplitsJson: JSON.stringify([{ account: LEAD, bps: 10_000 }]),
    creatorBalanceWei: '0',
    applicantBalanceWei: (2_000_000n * 10n ** 18n).toString(),
    reviewNote: null,
    proposeTxHash: null,
    executeTxHash: null,
    executableAt: null,
    createdAt: 1_790_000_000,
    updatedAt: 1_790_000_000,
    ...overrides,
  };
}

describe('CTO event decoding', () => {
  it('decodes all four LaunchHook CTO events from raw EVM logs', () => {
    const proposedSplits = [
      { account: LEAD, bps: 7_000 },
      { account: PARTNER, bps: 3_000 },
    ];
    const execAt = 1_790_800_000;
    const cooldownUntil = 1_791_900_000;

    const proposed = decodePourLog(
      encodeCtoProposedLog(10n, h(10), LEAD, execAt, proposedSplits, 0),
      CONTRACTS,
      1_790_600_000,
    );
    expect(proposed?.kind).toBe('CtoTakeoverProposed');
    if (proposed?.kind === 'CtoTakeoverProposed') {
      expect(proposed.args).toEqual({
        poolId: POOL_ID,
        token: TOKEN,
        previousCreator: CREATOR,
        proposedLead: LEAD,
        executableAt: execAt,
        proposedSplits,
      });
    }

    const vetoed = decodePourLog(encodeCtoVetoedLog(11n, h(11), cooldownUntil, 1), CONTRACTS, 1_790_610_000);
    expect(vetoed?.kind).toBe('CtoTakeoverVetoed');
    if (vetoed?.kind === 'CtoTakeoverVetoed') {
      expect(vetoed.args).toEqual({
        poolId: POOL_ID,
        token: TOKEN,
        creator: CREATOR,
        cooldownUntil,
      });
    }

    const cancelled = decodePourLog(encodeCtoCancelledLog(12n, h(12), LEAD, 2), CONTRACTS, 1_790_620_000);
    expect(cancelled?.kind).toBe('CtoTakeoverCancelled');
    if (cancelled?.kind === 'CtoTakeoverCancelled') {
      expect(cancelled.args).toEqual({
        poolId: POOL_ID,
        token: TOKEN,
        proposedLead: LEAD,
      });
    }

    const executed = decodePourLog(
      encodeCtoExecutedLog(13n, h(13), LEAD, proposedSplits, 3),
      CONTRACTS,
      1_790_810_000,
    );
    expect(executed?.kind).toBe('CtoTakeoverExecuted');
    if (executed?.kind === 'CtoTakeoverExecuted') {
      expect(executed.args).toEqual({
        poolId: POOL_ID,
        token: TOKEN,
        previousCreator: CREATOR,
        newCreator: LEAD,
        newTeamSplits: proposedSplits,
      });
    }
  });
});

describe('CTO indexing, reconciliation, reorg replay, and ops alerts (PGlite)', () => {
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
        daily_arena_entries, token_images, token_metadata, premined_salts,
        indexed_events, cto_applications
      RESTART IDENTITY;
    `);
  });

  async function seedLaunchBlock(t0 = 1_790_000_000): Promise<void> {
    const reg = decodePourLog(encodePoolRegisteredLog(1n, h(1), 0), CONTRACTS, t0)!;
    const launch = decodePourLog(encodeTokenLaunchedLog(1n, h(1), 1), CONTRACTS, t0)!;
    await store.applyBatch({
      chainId: 99901,
      headBlock: 1n,
      finalizedBlock: 1n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 1n, blockHash: h(1001), parentHash: h(1000), timestamp: t0 }],
      events: [reg, launch],
      tokenMetadata: new Map([[POOL_ID, { poolId: POOL_ID, name: 'Mode 4 Token', symbol: 'M4' }]]),
      quoteUsdPrices: QUOTE_PRICES,
    });
  }

  it('reconciles CtoTakeoverProposed with newest pending app (preserving applicant splits), fires alert + log, and handles missing app', async () => {
    const t0 = 1_790_000_000;
    const execAt = t0 + 172_800;
    const appSplits = [{ account: LEAD, bps: 10_000 }];
    const chainSplits = [
      { account: LEAD, bps: 6_000 },
      { account: PARTNER, bps: 4_000 },
    ];

    await db.insert(schema.ctoApplications).values([
      makeAppRow({ id: 'app-old', proposedSplitsJson: JSON.stringify(appSplits), createdAt: t0 + 10, updatedAt: t0 + 10 }),
      makeAppRow({ id: 'app-new', proposedSplitsJson: JSON.stringify(appSplits), createdAt: t0 + 20, updatedAt: t0 + 20 }),
      makeAppRow({ id: 'app-rival', applicant: RIVAL.toLowerCase(), createdAt: t0 + 25, updatedAt: t0 + 25 }),
    ]);

    const blocks = new Map<bigint, RpcBlockHeader>([
      [1n, { number: 1n, hash: h(1001), parentHash: h(1000), timestamp: t0 }],
      [2n, { number: 2n, hash: h(1002), parentHash: h(1001), timestamp: t0 + 604_900 }],
    ]);
    const logs = [
      encodePoolRegisteredLog(1n, h(1), 0),
      encodeTokenLaunchedLog(1n, h(1), 1),
      encodeCtoProposedLog(2n, h(2), LEAD, execAt, chainSplits, 0),
    ];

    const alerts: CtoSecurityEvent[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const indexer = new ElysiumIndexer({
        config: makeConfig(1n),
        rpc: makeRpc(blocks, logs, () => 2n),
        store,
        quoteUsdPrices: QUOTE_PRICES,
        onCtoSecurityEvent: (ev) => {
          alerts.push(ev);
        },
      });
      await indexer.syncOnce();
    } finally {
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[ALERT][cto]'));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(h(2)));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(String(execAt)));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(TOKEN));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(CREATOR));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(LEAD));
      warnSpy.mockRestore();
    }

    const [tokenRow] = await db.select().from(schema.tokens).where(eq(schema.tokens.address, TOKEN));
    expect(tokenRow?.pendingCtoLead).toBe(LEAD);
    expect(tokenRow?.pendingCtoExecutableAt).toBe(execAt);
    expect(tokenRow?.pendingCtoSplitsJson).toBe(JSON.stringify(chainSplits));

    const apps = await db.select().from(schema.ctoApplications);
    const byId = new Map(apps.map((a) => [a.id, a]));
    expect(byId.get('app-old')?.status).toBe('pending');
    expect(byId.get('app-new')?.status).toBe('proposed');
    expect(byId.get('app-new')?.proposeTxHash).toBe(h(2));
    expect(byId.get('app-new')?.executableAt).toBe(execAt);
    expect(byId.get('app-new')?.proposedSplitsJson).toBe(JSON.stringify(appSplits));
    expect(byId.get('app-rival')?.status).toBe('pending');

    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      kind: 'CtoTakeoverProposed',
      tokenAddress: TOKEN,
      previousCreator: CREATOR,
      proposedLead: LEAD,
      executableAt: execAt,
      txHash: h(2),
    });

    // Direct on-chain governance proposal without any cto_applications row still updates tokens.pendingCto* cleanly
    await db.delete(schema.ctoApplications);
    const cancelEv = decodePourLog(encodeCtoCancelledLog(3n, h(3), LEAD, 0), CONTRACTS, t0 + 605_000)!;
    const directProposeEv = decodePourLog(
      encodeCtoProposedLog(4n, h(4), RIVAL, execAt + 1_000, [{ account: RIVAL, bps: 10_000 }], 0),
      CONTRACTS,
      t0 + 605_100,
    )!;
    await store.applyBatch({
      chainId: 99901,
      headBlock: 4n,
      finalizedBlock: 1n,
      freshnessState: 'live',
      blocks: [
        { blockNumber: 3n, blockHash: h(1003), parentHash: h(1002), timestamp: t0 + 605_000 },
        { blockNumber: 4n, blockHash: h(1004), parentHash: h(1003), timestamp: t0 + 605_100 },
      ],
      events: [cancelEv, directProposeEv],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });
    const [afterDirect] = await db.select().from(schema.tokens).where(eq(schema.tokens.address, TOKEN));
    expect(afterDirect?.pendingCtoLead).toBe(RIVAL);
    expect(afterDirect?.pendingCtoExecutableAt).toBe(execAt + 1_000);
    expect(afterDirect?.ctoVetoCooldownUntil).toBeNull();
  });

  it('reconciles CtoTakeoverCancelled back to pending without setting cooldown', async () => {
    const t0 = 1_790_000_000;
    const execAt = t0 + 700_000;
    await seedLaunchBlock(t0);
    await db.insert(schema.ctoApplications).values(makeAppRow({ id: 'app-1', createdAt: t0 + 10, updatedAt: t0 + 10 }));

    await store.applyBatch({
      chainId: 99901,
      headBlock: 2n,
      finalizedBlock: 1n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 2n, blockHash: h(1002), parentHash: h(1001), timestamp: t0 + 605_000 }],
      events: [decodePourLog(encodeCtoProposedLog(2n, h(2), LEAD, execAt, [{ account: LEAD, bps: 10_000 }]), CONTRACTS, t0 + 605_000)!],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    await store.applyBatch({
      chainId: 99901,
      headBlock: 3n,
      finalizedBlock: 1n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 3n, blockHash: h(1003), parentHash: h(1002), timestamp: t0 + 605_500 }],
      events: [decodePourLog(encodeCtoCancelledLog(3n, h(3), LEAD), CONTRACTS, t0 + 605_500)!],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const [tokenRow] = await db.select().from(schema.tokens).where(eq(schema.tokens.address, TOKEN));
    expect(tokenRow?.pendingCtoLead).toBeNull();
    expect(tokenRow?.pendingCtoExecutableAt).toBeNull();
    expect(tokenRow?.pendingCtoSplitsJson).toBeNull();
    expect(tokenRow?.ctoVetoCooldownUntil).toBeNull();

    const [app] = await db.select().from(schema.ctoApplications).where(eq(schema.ctoApplications.id, 'app-1'));
    expect(app?.status).toBe('pending');
    expect(app?.proposeTxHash).toBeNull();
    expect(app?.executableAt).toBeNull();
  });

  it('reconciles CtoTakeoverVetoed across proposed and competing pending apps (isolating other tokens) and alerts', async () => {
    const t0 = 1_790_000_000;
    const cooldownUntil = t0 + 1_900_000;
    await db.insert(schema.ctoApplications).values([
      makeAppRow({ id: 'app-proposed', status: 'pending', createdAt: t0 + 10, updatedAt: t0 + 10 }),
      makeAppRow({ id: 'app-competing', applicant: RIVAL.toLowerCase(), status: 'pending', createdAt: t0 + 15, updatedAt: t0 + 15 }),
      makeAppRow({ id: 'app-rejected', applicant: PARTNER.toLowerCase(), status: 'rejected', reviewNote: 'Spam', createdAt: t0 + 5, updatedAt: t0 + 5 }),
      makeAppRow({ id: 'app-other-token', tokenAddress: OTHER_TOKEN.toLowerCase(), status: 'pending', createdAt: t0 + 12, updatedAt: t0 + 12 }),
    ]);

    const blocks = new Map<bigint, RpcBlockHeader>([
      [1n, { number: 1n, hash: h(1001), parentHash: h(1000), timestamp: t0 }],
      [2n, { number: 2n, hash: h(1002), parentHash: h(1001), timestamp: t0 + 605_000 }],
      [3n, { number: 3n, hash: h(1003), parentHash: h(1002), timestamp: t0 + 606_000 }],
    ]);
    const logs = [
      encodePoolRegisteredLog(1n, h(1), 0),
      encodeTokenLaunchedLog(1n, h(1), 1),
      encodeCtoProposedLog(2n, h(2), LEAD, t0 + 777_800, [{ account: LEAD, bps: 10_000 }]),
      encodeCtoVetoedLog(3n, h(3), cooldownUntil),
    ];

    const alerts: CtoSecurityEvent[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const indexer = new ElysiumIndexer({
        config: makeConfig(1n),
        rpc: makeRpc(blocks, logs, () => 3n),
        store,
        quoteUsdPrices: QUOTE_PRICES,
        onCtoSecurityEvent: (ev) => {
          alerts.push(ev);
        },
      });
      await indexer.syncOnce();
    } finally {
      warnSpy.mockRestore();
    }

    const [tokenRow] = await db.select().from(schema.tokens).where(eq(schema.tokens.address, TOKEN));
    expect(tokenRow?.pendingCtoLead).toBeNull();
    expect(tokenRow?.pendingCtoExecutableAt).toBeNull();
    expect(tokenRow?.pendingCtoSplitsJson).toBeNull();
    expect(tokenRow?.ctoVetoCooldownUntil).toBe(cooldownUntil);

    const byId = new Map((await db.select().from(schema.ctoApplications)).map((a) => [a.id, a]));
    expect(byId.get('app-proposed')?.status).toBe('vetoed');
    expect(byId.get('app-proposed')?.reviewNote).toBe(VETO_NOTE);
    expect(byId.get('app-competing')?.status).toBe('vetoed');
    expect(byId.get('app-competing')?.reviewNote).toBe(VETO_NOTE);
    expect(byId.get('app-rejected')?.status).toBe('rejected');
    expect(byId.get('app-rejected')?.reviewNote).toBe('Spam');
    expect(byId.get('app-other-token')?.status).toBe('pending');

    expect(alerts.map((a) => a.kind)).toEqual(['CtoTakeoverProposed', 'CtoTakeoverVetoed']);
    expect(alerts[1]).toMatchObject({
      kind: 'CtoTakeoverVetoed',
      tokenAddress: TOKEN,
      creator: CREATOR,
      cooldownUntil,
      txHash: h(3),
    });
  });

  it('executes CTO without mutating token_metadata, tolerates throwing alert callbacks, and restores state cleanly on reorg rollback', async () => {
    const t0 = 1_790_000_000;
    const execAt = t0 + 777_800;
    const splits = [{ account: LEAD, bps: 10_000 }];

    await db.insert(schema.tokenMetadata).values({
      tokenAddress: TOKEN,
      description: 'Original creator description',
      xUrl: 'https://x.com/original',
      websiteUrl: 'https://original.example',
      telegramUrl: null,
      updatedAt: t0,
    });
    await db.insert(schema.ctoApplications).values([
      makeAppRow({ id: 'app-win', createdAt: t0 + 10, updatedAt: t0 + 10 }),
      makeAppRow({ id: 'app-lose', applicant: RIVAL.toLowerCase(), createdAt: t0 + 15, updatedAt: t0 + 15 }),
    ]);

    let head = 2n;
    const blocks = new Map<bigint, RpcBlockHeader>([
      [1n, { number: 1n, hash: h(1001), parentHash: h(1000), timestamp: t0 }],
      [2n, { number: 2n, hash: h(1002), parentHash: h(1001), timestamp: t0 + 605_000 }],
      [3n, { number: 3n, hash: h(1003), parentHash: h(1002), timestamp: execAt + 10 }],
    ]);
    const logs = [
      encodePoolRegisteredLog(1n, h(1), 0),
      encodeTokenLaunchedLog(1n, h(1), 1),
      encodeCtoProposedLog(2n, h(2), LEAD, execAt, splits),
      encodeCtoExecutedLog(3n, h(3), LEAD, splits),
    ];

    const alerts: CtoSecurityEvent[] = [];
    const errors: unknown[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const indexer = new ElysiumIndexer({
        config: makeConfig(1n),
        rpc: makeRpc(blocks, logs, () => head),
        store,
        quoteUsdPrices: QUOTE_PRICES,
        onError: (err) => errors.push(err),
        onCtoSecurityEvent: (ev) => {
          alerts.push(ev);
          throw new Error('telegram unavailable');
        },
      });

      await indexer.syncOnce(); // blocks 1..2 (Proposed)
      head = 3n;
      await indexer.syncOnce(); // block 3 (Executed)

      expect(alerts.map((a) => a.kind)).toEqual(['CtoTakeoverProposed', 'CtoTakeoverExecuted']);
      expect(errors).toHaveLength(2);

      const [execToken] = await db.select().from(schema.tokens).where(eq(schema.tokens.address, TOKEN));
      expect(execToken?.creator).toBe(LEAD);
      expect(execToken?.isCto).toBe(true);
      expect(execToken?.pendingCtoLead).toBeNull();
      expect(execToken?.pendingCtoExecutableAt).toBeNull();
      expect(execToken?.pendingCtoSplitsJson).toBeNull();

      const [meta] = await db.select().from(schema.tokenMetadata).where(eq(schema.tokenMetadata.tokenAddress, TOKEN));
      expect(meta?.description).toBe('Original creator description');
      expect(meta?.xUrl).toBe('https://x.com/original');

      const appsAfterExec = new Map((await db.select().from(schema.ctoApplications)).map((a) => [a.id, a]));
      expect(appsAfterExec.get('app-win')?.status).toBe('executed');
      expect(appsAfterExec.get('app-win')?.executeTxHash).toBe(h(3));
      expect(appsAfterExec.get('app-lose')?.status).toBe('superseded');

      // Simulate reorg removing block 3 (CtoTakeoverExecuted) and replacing tip with empty block 3b
      const alertsBeforeReorg = alerts.length;
      const warningsBeforeReorg = warnSpy.mock.calls.length;
      blocks.set(3n, { number: 3n, hash: h(2003), parentHash: h(1002), timestamp: execAt + 12 });
      logs.pop();
      const result = await indexer.syncOnce();
      expect(result.status).toBe('reorged');
      expect(alerts).toHaveLength(alertsBeforeReorg);
      expect(warnSpy.mock.calls).toHaveLength(warningsBeforeReorg);

      const [revertedToken] = await db.select().from(schema.tokens).where(eq(schema.tokens.address, TOKEN));
      expect(revertedToken?.creator).toBe(CREATOR);
      expect(revertedToken?.isCto).toBe(false);
      expect(revertedToken?.pendingCtoLead).toBe(LEAD);
      expect(revertedToken?.pendingCtoExecutableAt).toBe(execAt);
      expect(revertedToken?.pendingCtoSplitsJson).toBe(JSON.stringify(splits));

      const [revertedWin] = await db.select().from(schema.ctoApplications).where(eq(schema.ctoApplications.id, 'app-win'));
      expect(revertedWin?.status).toBe('proposed');
      expect(revertedWin?.executeTxHash).toBeNull();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('keeps InMemoryIndexerStore state and rollback identical for CTO lifecycle', async () => {
    const mem = new InMemoryIndexerStore();
    const t0 = 1_790_000_000;
    const execAt = t0 + 777_800;
    const splits = [{ account: LEAD, bps: 10_000 }];

    const reg = decodePourLog(encodePoolRegisteredLog(1n, h(1), 0), CONTRACTS, t0)!;
    const launch = decodePourLog(encodeTokenLaunchedLog(1n, h(1), 1), CONTRACTS, t0)!;
    const proposed = decodePourLog(encodeCtoProposedLog(2n, h(2), LEAD, execAt, splits), CONTRACTS, t0 + 605_000)!;
    const executed = decodePourLog(encodeCtoExecutedLog(3n, h(3), LEAD, splits), CONTRACTS, execAt + 10)! as DecodedPourEvent;

    await mem.applyBatch({
      chainId: 99901,
      headBlock: 3n,
      finalizedBlock: 1n,
      freshnessState: 'live',
      blocks: [
        { blockNumber: 1n, blockHash: h(1001), parentHash: h(1000), timestamp: t0 },
        { blockNumber: 2n, blockHash: h(1002), parentHash: h(1001), timestamp: t0 + 605_000 },
        { blockNumber: 3n, blockHash: h(1003), parentHash: h(1002), timestamp: execAt + 10 },
      ],
      events: [reg, launch, proposed, executed],
      tokenMetadata: new Map([[POOL_ID, { poolId: POOL_ID, name: 'Mem Token', symbol: 'MEM' }]]),
      quoteUsdPrices: QUOTE_PRICES,
    });

    expect(mem.tokens.get(TOKEN)?.creator).toBe(LEAD);
    expect(mem.tokens.get(TOKEN)?.isCto).toBe(true);
    expect(mem.tokens.get(TOKEN)?.pendingCtoLead).toBeNull();

    await mem.rollbackFromBlock(3n);
    expect(mem.tokens.get(TOKEN)?.creator).toBe(CREATOR);
    expect(mem.tokens.get(TOKEN)?.isCto).toBe(false);
    expect(mem.tokens.get(TOKEN)?.pendingCtoLead).toBe(LEAD);
    expect(mem.tokens.get(TOKEN)?.pendingCtoExecutableAt).toBe(execAt);
    expect(mem.tokens.get(TOKEN)?.pendingCtoSplitsJson).toBe(JSON.stringify(splits));

    await mem.rollbackFromBlock(2n);
    expect(mem.tokens.get(TOKEN)?.pendingCtoLead).toBeNull();
    expect(mem.tokens.get(TOKEN)?.pendingCtoExecutableAt).toBeNull();
    expect(mem.tokens.get(TOKEN)?.pendingCtoSplitsJson).toBeNull();
  });
});
