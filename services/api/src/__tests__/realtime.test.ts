import type { ArenaLeaderboard, CanonicalStats, TokenSummary } from '@pour/shared';
import { type Address, getAddress, zeroAddress, zeroHash } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { createRealtimeBroadcaster } from '../realtime.js';
import type { PourApiRepository, TokenDetailResult, TokenSwapItem } from '../store.js';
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

  it('fans out newly launched tokens, new swaps, stats changes, and arena updates to WsHub', async () => {
    let stats = makeStats({ indexedBlock: 100, totalLaunches: 1 });
    let tokens = [makeToken(TOKEN_A, 'AURE')];
    let swaps = [makeSwap('swap-1')];
    let arena = makeArena(20432, '10000000000000000000');

    const repo = {
      getCanonicalStats: vi.fn(async () => stats),
      listTokens: vi.fn(async () => ({ items: tokens, nextCursor: null, hasMore: false, limit: 10 })),
      getArenaLeaderboard: vi.fn(async () => arena),
      getTokenDetail: vi.fn(
        async (): Promise<TokenDetailResult> => ({
          token: tokens[0]!,
          recentSwaps: swaps,
          recentConversions: [],
        }),
      ),
    } as unknown as PourApiRepository;

    const broadcastStats = vi.fn();
    const broadcastArena = vi.fn();
    const broadcastLaunch = vi.fn();
    const broadcastTokenSwap = vi.fn();
    const broadcastTrade = vi.fn();

    const wsHub = {
      getClientCount: () => 2,
      getChannelSubscriberCount: () => 1,
      getSubscribedTokenAddresses: () => [TOKEN_A],
      broadcastStats,
      broadcastArena,
      broadcastLaunch,
      broadcastTokenSwap,
      broadcastTrade,
    } as unknown as WsHub;

    const broadcaster = createRealtimeBroadcaster({ repo, wsHub });

    // First poll seeds baseline state without duplicating historical launches/swaps
    await broadcaster.pollOnce();
    expect(broadcastStats).not.toHaveBeenCalled();
    expect(broadcastLaunch).not.toHaveBeenCalled();
    expect(broadcastTokenSwap).not.toHaveBeenCalled();
    expect(broadcastTrade).not.toHaveBeenCalled();

    // New launch + new swap + new block arrive in Postgres
    const launchedToken = makeToken(TOKEN_B, 'NEWB');
    const newSwap = makeSwap('swap-2');
    stats = makeStats({ indexedBlock: 101, totalLaunches: 2, dailyPotHype: '15000000000000000000' });
    tokens = [launchedToken, ...tokens];
    swaps = [newSwap, ...swaps];
    arena = makeArena(20432, '15000000000000000000');

    await broadcaster.pollOnce();

    expect(broadcastStats).toHaveBeenCalledWith(stats);
    expect(broadcastLaunch).toHaveBeenCalledWith(launchedToken);
    expect(broadcastArena).toHaveBeenCalledWith(arena);
    expect(broadcastTokenSwap).toHaveBeenCalledWith(TOKEN_A, newSwap);
    expect(broadcastTrade).toHaveBeenCalledWith(TOKEN_A, newSwap);
  });

  it('negative-caches nonexistent token channels so realtime polling does not repeatedly query Postgres', async () => {
    let block = 100;
    const getTokenDetail = vi.fn(async () => null);
    const repo = {
      getCanonicalStats: vi.fn(async () => makeStats({ indexedBlock: block })),
      listTokens: vi.fn(async () => ({ items: [], nextCursor: null, hasMore: false, limit: 10 })),
      getArenaLeaderboard: vi.fn(async () => makeArena(20432, '0')),
      getTokenDetail,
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
    } as unknown as WsHub;

    const broadcaster = createRealtimeBroadcaster({ repo, wsHub });
    await broadcaster.pollOnce();
    block = 101;
    await broadcaster.pollOnce();
    block = 102;
    await broadcaster.pollOnce();

    expect(getTokenDetail).toHaveBeenCalledTimes(1);
  });
});
