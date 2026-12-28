import type { ArenaLeaderboard, CanonicalStats, ClaimEventItem, TokenSummary } from '@pour/shared';
import { type Address, getAddress, zeroAddress, zeroHash } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { SingleFlightTtlCache } from '../cache.js';
import { MAX_EVENT_BATCH, createRealtimeBroadcaster } from '../realtime.js';
import {
  InMemoryApiRepository,
  type PourApiRepository,
  type RecentDividendConversion,
  type TokenDetailResult,
  type TokenSwapItem,
} from '../store.js';
import type { WsHub } from '../ws.js';

const TOKEN_A = getAddress('0x000000000000000000000000000000000001901d');
const TOKEN_B = getAddress('0x000000000000000000000000000000000002901d');

function makeStats(overrides: Partial<CanonicalStats> = {}): CanonicalStats {
  return {
    indexedBlock: 100,
    freshnessState: 'live',
    totalLaunches: 1,
    totalVolume24hUsd: '1000.00',
    totalDividendsPaidUsd: '120.00',
    totalUnclaimedXUsd: '50.00',
    totalPourBurned: '0',
    dailyPotHype: '10000000000000000000',
    dailyPotUsd: '250.00',
    ...overrides,
  };
}

function makeToken(address: Address, symbol: string): TokenSummary {
  return {
    address,
    poolId: `0x${'11'.repeat(32)}`,
    name: `${symbol} Token`,
    symbol,
    creator: getAddress('0x1111111111111111111111111111111111111111'),
    quoteAsset: zeroAddress,
    totalFeeBps: 200,
    antiSniperEnabled: true,
    vaultMode: 0,
    dividendRewardAsset: zeroAddress,
    xHandleHash: zeroHash,
    xHandle: null,
    isCto: false,
    ctoOriginAddress: null,
    feeLocked: true,
    imageUrl: null,
    launchedAt: 1_765_400_000,
    priceUsd: '0.025',
    marketCapUsd: '25000.00',
    volume24hUsd: '1000.00',
    totalDividendsUsd: '120.00',
  };
}

function makeSwap(id: string): TokenSwapItem {
  return {
    id,
    blockNumber: 101,
    blockTimestamp: 1_765_400_120,
    txHash: `0x${'aa'.repeat(32)}`,
    logIndex: 0,
    trader: getAddress('0x2222222222222222222222222222222222222222'),
    referrer: null,
    isBuy: true,
    amountToken: '1000',
    amountQuote: '1',
    priceQuote: '0.001',
    priceUsd: '0.025',
    volumeUsd: '25.00',
    protocolFee: '0.004',
    creatorFee: '0.016',
    referrerFee: '0',
    effectiveFeeBps: 200,
  };
}

function makeArena(epoch: number, potHype: string): ArenaLeaderboard {
  return {
    epoch,
    epochEnd: 1_765_497_600,
    challengeWindowEnd: 1_765_498_500,
    potHype,
    potUsd: '250.00',
    finalized: false,
    leadingToken: null,
    leadingTokenScore: '0',
    tokens: [],
    referrers: [],
  };
}

describe('createRealtimeBroadcaster', () => {
  it('skips DB queries while zero WebSocket clients are connected', async () => {
    const getCanonicalStats = vi.fn();
    const repo = { getCanonicalStats } as unknown as PourApiRepository;
    const wsHub = {
      getClientCount: () => 0,
      getChannelSubscriberCount: () => 0,
      getSubscribedTokenAddresses: () => [],
    } as unknown as WsHub;

    const broadcaster = createRealtimeBroadcaster({ repo, wsHub });
    await broadcaster.pollOnce();

    expect(getCanonicalStats).not.toHaveBeenCalled();
  });

  it('fans out newly launched tokens, new swaps, dividends, claims, stats changes, and arena updates to WsHub', async () => {
    let stats = makeStats({ indexedBlock: 100, totalLaunches: 1 });
    let tokens = [makeToken(TOKEN_A, 'AURE')];
    let swaps = [makeSwap('swap-1')];
    let arena = makeArena(20432, '10000000000000000000');
    const holder = getAddress('0x3333333333333333333333333333333333333333');
    const usdc = getAddress('0x4444444444444444444444444444444444444444');
    let dividends: RecentDividendConversion[] = [
      {
        id: 'div-1',
        token: TOKEN_A,
        blockNumber: 100,
        blockTimestamp: 1_765_400_100,
        quoteAsset: zeroAddress,
        rewardAsset: usdc,
        quoteSpent: '1000000000000000000',
        rewardReceived: '64000000',
        amountUsd: '64.00',
        viaFiller: false,
        isEmergency: false,
        txHash: `0x${'bb'.repeat(32)}`,
      },
    ];
    let claims: ClaimEventItem[] = [
      {
        id: 'claim-1',
        kind: 'dividend',
        account: holder,
        token: TOKEN_A,
        asset: usdc,
        amount: '10000000',
        blockNumber: 100,
        blockTimestamp: 1_765_400_110,
        txHash: `0x${'cc'.repeat(32)}`,
      },
    ];

    const repo = {
      getCanonicalStats: vi.fn(() => Promise.resolve(stats)),
      listTokens: vi.fn(() => Promise.resolve({ items: tokens, nextCursor: null, hasMore: false, limit: 10 })),
      getArenaLeaderboard: vi.fn(() => Promise.resolve(arena)),
      getTokenDetail: vi.fn(
        (): Promise<TokenDetailResult> => Promise.resolve({
          token: tokens[0]!,
          recentSwaps: swaps,
          recentConversions: [],
        }),
      ),
      listRecentDividendConversions: vi.fn(() => Promise.resolve(dividends)),
      listRecentClaims: vi.fn(() => Promise.resolve(claims)),
    } as unknown as PourApiRepository;

    const broadcastStats = vi.fn();
    const broadcastArena = vi.fn();
    const broadcastLaunch = vi.fn();
    const broadcastTokenSwap = vi.fn();
    const broadcastTrade = vi.fn();
    const broadcastDividend = vi.fn();
    const broadcastClaim = vi.fn();

    const wsHub = {
      getClientCount: () => 2,
      getChannelSubscriberCount: () => 1,
      getSubscribedTokenAddresses: () => [TOKEN_A],
      broadcastStats,
      broadcastArena,
      broadcastLaunch,
      broadcastTokenSwap,
      broadcastTrade,
      broadcastDividend,
      broadcastClaim,
    } as unknown as WsHub;

    const broadcaster = createRealtimeBroadcaster({ repo, wsHub });

    // First poll seeds baseline state without duplicating historical events
    await broadcaster.pollOnce();
    expect(broadcastStats).not.toHaveBeenCalled();
    expect(broadcastLaunch).not.toHaveBeenCalled();
    expect(broadcastTokenSwap).not.toHaveBeenCalled();
    expect(broadcastTrade).not.toHaveBeenCalled();
    expect(broadcastDividend).not.toHaveBeenCalled();
    expect(broadcastClaim).not.toHaveBeenCalled();

    // New launch + new swap + new dividend + new claim + new block arrive in Postgres
    const launchedToken = makeToken(TOKEN_B, 'NEWB');
    const newSwap = makeSwap('swap-2');
    const newDividend: RecentDividendConversion = {
      id: 'div-2',
      token: TOKEN_A,
      blockNumber: 101,
      blockTimestamp: 1_765_400_130,
      quoteAsset: zeroAddress,
      rewardAsset: usdc,
      quoteSpent: '2000000000000000000',
      rewardReceived: '128000000',
      amountUsd: '128.00',
      viaFiller: false,
      isEmergency: false,
      txHash: `0x${'dd'.repeat(32)}`,
    };
    const newClaim: ClaimEventItem = {
      id: 'claim-2',
      kind: 'dividend',
      account: holder,
      token: TOKEN_A,
      asset: usdc,
      amount: '42000000',
      blockNumber: 101,
      blockTimestamp: 1_765_400_135,
      txHash: `0x${'ee'.repeat(32)}`,
    };
    stats = makeStats({ indexedBlock: 101, totalLaunches: 2, dailyPotHype: '15000000000000000000' });
    tokens = [launchedToken, ...tokens];
    swaps = [newSwap, ...swaps];
    dividends = [newDividend, ...dividends];
    claims = [newClaim, ...claims];
    arena = makeArena(20432, '15000000000000000000');

    await broadcaster.pollOnce();

    expect(broadcastStats).toHaveBeenCalledWith(stats);
    expect(broadcastLaunch).toHaveBeenCalledWith(launchedToken);
    expect(broadcastArena).toHaveBeenCalledWith(arena);
    expect(broadcastTokenSwap).toHaveBeenCalledWith(TOKEN_A, newSwap);
    expect(broadcastTrade).toHaveBeenCalledWith(TOKEN_A, newSwap);
    expect(broadcastDividend).toHaveBeenCalledWith(newDividend);
    expect(broadcastClaim).toHaveBeenCalledWith(newClaim);
  });

  it('negative-caches nonexistent token channels so realtime polling does not repeatedly query Postgres', async () => {
    let block = 100;
    const getTokenDetail = vi.fn(() => Promise.resolve(null));
    const repo = {
      getCanonicalStats: vi.fn(() => Promise.resolve(makeStats({ indexedBlock: block }))),
      listTokens: vi.fn(() => Promise.resolve({ items: [], nextCursor: null, hasMore: false, limit: 10 })),
      getArenaLeaderboard: vi.fn(() => Promise.resolve(makeArena(20432, '0'))),
      getTokenDetail,
      listRecentDividendConversions: vi.fn(() => Promise.resolve([])),
      listRecentClaims: vi.fn(() => Promise.resolve([])),
    } as unknown as PourApiRepository;

    const wsHub = {
      getClientCount: () => 1,
      getChannelSubscriberCount: () => 0,
      getSubscribedTokenAddresses: () => [TOKEN_A],
      broadcastStats: vi.fn(),
      broadcastArena: vi.fn(),
      broadcastLaunch: vi.fn(),
      broadcastTokenSwap: vi.fn(),
      broadcastTrade: vi.fn(),
      broadcastDividend: vi.fn(),
      broadcastClaim: vi.fn(),
    } as unknown as WsHub;

    const broadcaster = createRealtimeBroadcaster({ repo, wsHub });
    await broadcaster.pollOnce();
    block = 101;
    await broadcaster.pollOnce();
    block = 102;
    await broadcaster.pollOnce();

    expect(getTokenDetail).toHaveBeenCalledTimes(1);
  });

  it('pushes global trade updates for tokens with zero per-token subscribers, sends periodic stats heartbeats, and skips idle listRecentSwaps', async () => {
    let now = 1_000_000;
    let stats = makeStats({ indexedBlock: 100 });
    const swap1 = {
      id: 'g-1',
      token: TOKEN_A,
      blockNumber: 100,
      logIndex: 0,
      blockTimestamp: 1_765_400_100,
      txHash: `0x${'11'.repeat(32)}` as `0x${string}`,
      isBuy: true,
      amountQuote: '1000000000000000000',
      priceQuote: '0.001',
      priceUsd: '0.064',
      volumeUsd: '64.00',
      marketCapUsd: '64000.00',
      volume24hUsd: '1064.00',
    };
    const swap2 = {
      ...swap1,
      id: 'g-2',
      token: TOKEN_B,
      blockNumber: 101,
      priceUsd: '0.095',
      volumeUsd: '190.00',
      marketCapUsd: '95000.00',
      volume24hUsd: '590.00',
    };
    let globalSwaps = [swap1];
    const listRecentSwaps = vi.fn(() => Promise.resolve(globalSwaps));

    const repo = {
      getCanonicalStats: vi.fn(() => Promise.resolve(stats)),
      listTokens: vi.fn(() => Promise.resolve({ items: [], nextCursor: null, hasMore: false, limit: 10 })),
      getArenaLeaderboard: vi.fn(() => Promise.resolve(makeArena(20432, '0'))),
      getTokenDetail: vi.fn(() => Promise.resolve(null)),
      listRecentSwaps,
      listRecentDividendConversions: vi.fn(() => Promise.resolve([])),
      listRecentClaims: vi.fn(() => Promise.resolve([])),
    } as unknown as PourApiRepository;

    const broadcastStats = vi.fn();
    const broadcastTrade = vi.fn();
    const wsHub = {
      getClientCount: () => 1,
      getChannelSubscriberCount: (ch: string) => (ch === 'trades' || ch === 'stats' ? 1 : 0),
      getSubscribedTokenAddresses: () => [],
      broadcastStats,
      broadcastArena: vi.fn(),
      broadcastLaunch: vi.fn(),
      broadcastTokenSwap: vi.fn(),
      broadcastTrade,
      broadcastDividend: vi.fn(),
      broadcastClaim: vi.fn(),
    } as unknown as WsHub;

    const broadcaster = createRealtimeBroadcaster({
      repo,
      wsHub,
      statsHeartbeatMs: 10_000,
      nowMs: () => now,
    });

    // Seed baseline (requests MAX_EVENT_BATCH = 200)
    expect(MAX_EVENT_BATCH).toBe(200);
    await broadcaster.pollOnce();
    expect(listRecentSwaps).toHaveBeenCalledWith(200);
    expect(broadcastTrade).not.toHaveBeenCalled();
    expect(broadcastStats).not.toHaveBeenCalled();

    // Idle poll with unchanged indexedBlock skips listRecentSwaps DB query completely
    now += 1_000;
    await broadcaster.pollOnce();
    expect(listRecentSwaps).toHaveBeenCalledTimes(1);

    // Trade lands on TOKEN_B at block 101 even though nobody has /token/<TOKEN_B> open
    now += 1_000;
    stats = makeStats({ indexedBlock: 101 });
    globalSwaps = [swap2, swap1];
    await broadcaster.pollOnce();
    expect(listRecentSwaps).toHaveBeenCalledTimes(2);
    expect(broadcastTrade).toHaveBeenCalledTimes(1);
    expect(broadcastTrade).toHaveBeenCalledWith(TOKEN_B, swap2);
    expect(broadcastStats).toHaveBeenCalledTimes(1);

    // Quiet market: after 10s heartbeat window elapses with same block, stats refreshes without redundant listRecentSwaps
    now += 10_000;
    await broadcaster.pollOnce();
    expect(broadcastStats).toHaveBeenCalledTimes(2);
    expect(broadcastStats).toHaveBeenLastCalledWith(stats);
    expect(listRecentSwaps).toHaveBeenCalledTimes(2);
  });

  it('decouples indexedBlock ticks from heavy DB fanout and routes token:<addr> swaps via single listRecentSwaps query (BK-H2)', async () => {
    let now = 1_000_000;
    let block = 100;
    const swap1 = {
      id: 'g-1',
      token: TOKEN_A,
      blockNumber: 100,
      logIndex: 0,
      blockTimestamp: 1_765_400_100,
      txHash: `0x${'11'.repeat(32)}` as `0x${string}`,
      isBuy: true,
      amountQuote: '1000000000000000000',
      priceQuote: '0.001',
      priceUsd: '0.064',
      volumeUsd: '64.00',
    };
    const swap2 = {
      ...swap1,
      id: 'g-2',
      token: TOKEN_A,
      blockNumber: 102,
      priceUsd: '0.070',
    };
    let globalSwaps = [swap1];

    const listTokens = vi.fn(() => Promise.resolve({ items: [], nextCursor: null, hasMore: false, limit: 10 }));
    const getArenaLeaderboard = vi.fn(() => Promise.resolve(makeArena(20432, '0')));
    const getTokenDetail = vi.fn(() => Promise.resolve(null));
    const listRecentSwaps = vi.fn(() => Promise.resolve(globalSwaps));
    const listRecentDividendConversions = vi.fn(() => Promise.resolve([]));
    const listRecentClaims = vi.fn(() => Promise.resolve([]));

    const repo = {
      getCanonicalStats: vi.fn(() => Promise.resolve(makeStats({ indexedBlock: block }))),
      listTokens,
      getArenaLeaderboard,
      getTokenDetail,
      listRecentSwaps,
      listRecentDividendConversions,
      listRecentClaims,
    } as unknown as PourApiRepository;

    const broadcastStats = vi.fn();
    const broadcastTokenSwap = vi.fn();
    const broadcastTrade = vi.fn();
    const wsHub = {
      getClientCount: () => 2,
      getChannelSubscriberCount: () => 1,
      getSubscribedTokenAddresses: () => [TOKEN_A, TOKEN_B],
      broadcastStats,
      broadcastArena: vi.fn(),
      broadcastLaunch: vi.fn(),
      broadcastTokenSwap,
      broadcastTrade,
      broadcastDividend: vi.fn(),
      broadcastClaim: vi.fn(),
    } as unknown as WsHub;

    const broadcaster = createRealtimeBroadcaster({
      repo,
      wsHub,
      statsHeartbeatMs: 10_000,
      nowMs: () => now,
    });

    // Seed baseline
    await broadcaster.pollOnce();
    expect(listTokens).toHaveBeenCalledTimes(1);
    expect(getArenaLeaderboard).toHaveBeenCalledTimes(1);
    expect(listRecentDividendConversions).toHaveBeenCalledTimes(1);
    expect(listRecentClaims).toHaveBeenCalledTimes(1);
    expect(getTokenDetail).not.toHaveBeenCalled();

    // Advance indexedBlock twice within 10s with NO activity KPI changes: heavy DB scans stay silent!
    block = 101;
    now += 1_000;
    await broadcaster.pollOnce();

    block = 102;
    now += 1_000;
    globalSwaps = [swap2, swap1];
    await broadcaster.pollOnce();

    // Stats still pushed on block change, and token:<addr> + trades both received swap2 via single listRecentSwaps!
    expect(broadcastStats).toHaveBeenCalledTimes(2);
    expect(broadcastTrade).toHaveBeenCalledWith(TOKEN_A, swap2);
    expect(broadcastTokenSwap).toHaveBeenCalledWith(TOKEN_A, swap2);
    // ZERO N-token getTokenDetail queries and ZERO repeated claims/dividends/arena/launches scans!
    expect(getTokenDetail).not.toHaveBeenCalled();
    expect(listTokens).toHaveBeenCalledTimes(1);
    expect(getArenaLeaderboard).toHaveBeenCalledTimes(1);
    expect(listRecentDividendConversions).toHaveBeenCalledTimes(1);
    expect(listRecentClaims).toHaveBeenCalledTimes(1);

    // After 10s safety-net interval elapses, background fanout refreshes once
    now += 10_000;
    await broadcaster.pollOnce();
    expect(listTokens).toHaveBeenCalledTimes(2);
    expect(listRecentDividendConversions).toHaveBeenCalledTimes(2);
    expect(listRecentClaims).toHaveBeenCalledTimes(2);
    expect(getTokenDetail).not.toHaveBeenCalled();
  });

  it('evicts stale token/tokens/stats readCache entries BEFORE broadcasting fresh swaps and returns full TokenSwapItem fields from listRecentSwaps', async () => {
    const readCache = new SingleFlightTtlCache({ ttlMs: 10_000 });
    await readCache.getOrLoad(`token:${TOKEN_A}`, () => Promise.resolve({ stale: true }));
    await readCache.getOrLoad('tokens:all:trending:24::', () => Promise.resolve({ stale: true }));
    await readCache.getOrLoad('stats', () => Promise.resolve({ stale: true }));

    const swap1 = {
      id: 'swap-cache-1',
      token: TOKEN_A,
      blockNumber: 200,
      logIndex: 1,
      blockTimestamp: 1_765_500_000,
      txHash: `0x${'11'.repeat(32)}` as const,
      trader: TOKEN_B,
      referrer: null,
      isBuy: true,
      amountToken: '1000000000000000000000',
      amountQuote: '1000000000000000000',
      priceQuote: '0.001',
      priceUsd: '0.05',
      volumeUsd: '50',
      protocolFee: '4000000000000000',
      creatorFee: '6000000000000000',
      referrerFee: '0',
      effectiveFeeBps: 100,
    };
    const swap2 = {
      ...swap1,
      id: 'swap-cache-2',
      blockNumber: 201,
      logIndex: 2,
      isBuy: false,
      txHash: `0x${'22'.repeat(32)}` as const,
    };

    let block = 200;
    let globalSwaps = [swap1];
    const repo = {
      getCanonicalStats: vi.fn(() => Promise.resolve(makeStats({ indexedBlock: block }))),
      listTokens: vi.fn(() => Promise.resolve({ items: [], nextCursor: null, hasMore: false, limit: 10 })),
      getArenaLeaderboard: vi.fn(() =>
        Promise.resolve({ epoch: 1, potHype: '0', finalized: false, tokens: [], referrers: [] }),
      ),
      getTokenDetail: vi.fn(() => Promise.resolve(null)),
      listRecentSwaps: vi.fn(() => Promise.resolve(globalSwaps)),
      listRecentDividendConversions: vi.fn(() => Promise.resolve([])),
      listRecentClaims: vi.fn(() => Promise.resolve([])),
    } as unknown as PourApiRepository;

    const cacheLoaderAtBroadcast = vi.fn(() => Promise.resolve({ stale: false }));
    const wsHub = {
      getClientCount: () => 1,
      getChannelSubscriberCount: () => 1,
      getSubscribedTokenAddresses: () => [TOKEN_A],
      broadcastStats: vi.fn(),
      broadcastArena: vi.fn(),
      broadcastLaunch: vi.fn(),
      broadcastTokenSwap: vi.fn(() => {
        void readCache.getOrLoad(`token:${TOKEN_A}`, cacheLoaderAtBroadcast);
      }),
      broadcastTrade: vi.fn(),
      broadcastDividend: vi.fn(),
      broadcastClaim: vi.fn(),
    } as unknown as WsHub;

    const broadcaster = createRealtimeBroadcaster({ repo, wsHub, readCache });
    await broadcaster.pollOnce();

    block = 201;
    globalSwaps = [swap2, swap1];
    await broadcaster.pollOnce();

    expect(cacheLoaderAtBroadcast).toHaveBeenCalledTimes(1);
    const refreshedList = await readCache.getOrLoad('tokens:all:trending:24::', () =>
      Promise.resolve({ stale: false }),
    );
    expect(refreshedList).toEqual({ stale: false });

    const memRepo = new InMemoryApiRepository();
    memRepo.seedToken(makeToken(TOKEN_A, 'A'));
    memRepo.swapsByToken.set(TOKEN_A, [swap2]);
    const listed = await memRepo.listRecentSwaps(5);
    expect(listed[0]).toMatchObject({
      id: 'swap-cache-2',
      trader: TOKEN_B,
      amountToken: '1000000000000000000000',
      effectiveFeeBps: 100,
    });
  });
});
