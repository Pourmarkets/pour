import type { Address } from 'viem';
import type { PourApiRepository } from './store.js';
import type { WsHub } from './ws.js';

export const DEFAULT_REALTIME_POLL_MS = 1_000;
export const DEFAULT_STATS_HEARTBEAT_MS = 10_000;
export const MAX_SEEN_LAUNCHES = 1_000;
const MAX_LAUNCH_BATCH = 10;
const MAX_SEEN_EVENTS = 500;
const MAX_EVENT_BATCH = 25;
const MISSING_TOKEN_CACHE_MAX = 500;
const MISSING_TOKEN_CACHE_TTL_MS = 60_000;

export interface RealtimeBroadcasterOptions {
  readonly repo: PourApiRepository;
  readonly wsHub: WsHub;
  readonly pollIntervalMs?: number;
  readonly statsHeartbeatMs?: number;
  readonly nowMs?: () => number;
  readonly onError?: (error: unknown) => void;
}

export interface RealtimeBroadcaster {
  pollOnce(): Promise<void>;
  start(): void;
  stop(): void;
}

/** Polls Postgres changes while WebSocket clients are connected and fans out stats, launches, arena, and swaps to WsHub. */
export function createRealtimeBroadcaster(
  options: RealtimeBroadcasterOptions,
): RealtimeBroadcaster {
  const { repo, wsHub } = options;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_REALTIME_POLL_MS;
  const statsHeartbeatMs = options.statsHeartbeatMs ?? DEFAULT_STATS_HEARTBEAT_MS;
  const getNowMs = options.nowMs ?? (() => Date.now());
  const onError = options.onError;

  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  let initialized = false;
  let globalSwapsInitialized = false;
  let dividendsInitialized = false;
  let claimsInitialized = false;
  let lastStatsKey: string | null = null;
  let lastStatsBroadcastMs = 0;
  let prevStatsSubscribers = 0;
  let lastArenaKey: string | null = null;
  const seenLaunches = new Set<string>();
  const seenGlobalSwaps = new Set<string>();
  const seenDividends = new Set<string>();
  const seenClaims = new Set<string>();
  const seenSwapsByToken = new Map<string, Set<string>>();
  const missingTokenCache = new Map<string, number>();

  function recordBounded(set: Set<string>, id: string, limit: number): void {
    if (set.has(id)) {
      set.delete(id);
    }
    set.add(id);
    while (set.size > limit) {
      const oldest = set.values().next().value;
      if (oldest === undefined) break;
      set.delete(oldest);
    }
  }

  function recordSeenLaunch(addrLower: string): void {
    if (seenLaunches.has(addrLower)) {
      seenLaunches.delete(addrLower);
    }
    seenLaunches.add(addrLower);
    while (seenLaunches.size > MAX_SEEN_LAUNCHES) {
      const oldest = seenLaunches.values().next().value;
      if (oldest === undefined) break;
      seenLaunches.delete(oldest);
    }
  }

  function recordMissingToken(addrLower: string, nowMs: number): void {
    if (missingTokenCache.size >= MISSING_TOKEN_CACHE_MAX) {
      for (const [key, exp] of missingTokenCache.entries()) {
        if (exp <= nowMs) missingTokenCache.delete(key);
      }
      if (missingTokenCache.size >= MISSING_TOKEN_CACHE_MAX) {
        const oldest = missingTokenCache.keys().next().value;
        if (oldest !== undefined) missingTokenCache.delete(oldest);
      }
    }
    missingTokenCache.set(addrLower, nowMs + MISSING_TOKEN_CACHE_TTL_MS);
  }

  async function pollOnce(): Promise<void> {
    if (running || wsHub.getClientCount() === 0) {
      return;
    }
    running = true;
    try {
      const stats = await repo.getCanonicalStats();
      const statsKey = [
        stats.indexedBlock,
        stats.totalLaunches,
        stats.totalVolume24hUsd,
        stats.dailyPotHype,
        stats.totalDividendsPaidUsd,
        stats.totalUnclaimedXUsd,
        stats.freshnessState,
      ].join('|');

      const nowMs = getNowMs();
      const statsChanged = statsKey !== lastStatsKey;
      lastStatsKey = statsKey;
      const statsSubscribers = wsHub.getChannelSubscriberCount('stats');
      const statsHeartbeatDue =
        statsHeartbeatMs > 0 && nowMs - lastStatsBroadcastMs >= statsHeartbeatMs;
      const statsSubscriberJoined = statsSubscribers > prevStatsSubscribers;

      if (
        initialized &&
        statsSubscribers > 0 &&
        (statsChanged || statsSubscriberJoined || statsHeartbeatDue)
      ) {
        wsHub.broadcastStats(stats);
        lastStatsBroadcastMs = nowMs;
      } else if (!initialized) {
        lastStatsBroadcastMs = nowMs;
      }
      prevStatsSubscribers = statsSubscribers;

      if (wsHub.getChannelSubscriberCount('launches') > 0) {
        const latestPage = await repo.listTokens({
          filter: 'all',
          sort: 'newest',
          limit: MAX_LAUNCH_BATCH,
        });
        if (!initialized) {
          for (const token of latestPage.items) {
            recordSeenLaunch(token.address.toLowerCase());
          }
        } else {
          const fresh = latestPage.items
            .filter((token) => !seenLaunches.has(token.address.toLowerCase()))
            .reverse();
          for (const token of fresh) {
            recordSeenLaunch(token.address.toLowerCase());
            wsHub.broadcastLaunch(token);
          }
        }
      }

      if (wsHub.getChannelSubscriberCount('arena') > 0 && (statsChanged || lastArenaKey === null)) {
        const arena = await repo.getArenaLeaderboard();
        const arenaKey = [
          arena.epoch,
          arena.potHype,
          arena.finalized,
          arena.tokens.length,
          arena.tokens[0]?.token ?? '',
          arena.tokens[0]?.score ?? '',
          arena.referrers[0]?.referrer ?? '',
        ].join('|');
        const arenaChanged = arenaKey !== lastArenaKey;
        lastArenaKey = arenaKey;
        if (initialized && arenaChanged) {
          wsHub.broadcastArena(arena);
        }
      }

      const hasGlobalSwapReader = typeof repo.listRecentSwaps === 'function';
      if (hasGlobalSwapReader && wsHub.getChannelSubscriberCount('trades') > 0) {
        const recentGlobalSwaps = await repo.listRecentSwaps!(MAX_EVENT_BATCH);
        if (!globalSwapsInitialized) {
          for (const swap of recentGlobalSwaps) {
            recordBounded(seenGlobalSwaps, swap.id, MAX_SEEN_EVENTS);
          }
          globalSwapsInitialized = true;
        } else {
          const freshGlobalSwaps = recentGlobalSwaps
            .filter((swap) => !seenGlobalSwaps.has(swap.id))
            .reverse();
          for (const swap of freshGlobalSwaps) {
            recordBounded(seenGlobalSwaps, swap.id, MAX_SEEN_EVENTS);
            wsHub.broadcastTrade(swap.token, swap);
          }
        }
      }

      const subscribedTokens = wsHub.getSubscribedTokenAddresses();
      const activeLower = new Set(subscribedTokens.map((addr) => addr.toLowerCase()));
      for (const tracked of seenSwapsByToken.keys()) {
        if (!activeLower.has(tracked)) {
          seenSwapsByToken.delete(tracked);
        }
      }

      for (const tokenAddress of subscribedTokens) {
        const key = tokenAddress.toLowerCase();
        const missingUntil = missingTokenCache.get(key);
        if (missingUntil !== undefined) {
          if (missingUntil > nowMs) continue;
          missingTokenCache.delete(key);
        }
        const seen = seenSwapsByToken.get(key);
        if (!seen || statsChanged) {
          const detail = await repo.getTokenDetail(tokenAddress as Address);
          if (!detail) {
            recordMissingToken(key, nowMs);
            continue;
          }
          if (!seen) {
            const initialSet = new Set<string>();
            for (const swap of detail.recentSwaps) {
              initialSet.add(swap.id);
            }
            seenSwapsByToken.set(key, initialSet);
          } else {
            const newSwaps = detail.recentSwaps.filter((swap) => !seen.has(swap.id)).reverse();
            for (const swap of newSwaps) {
              seen.add(swap.id);
              wsHub.broadcastTokenSwap(tokenAddress, swap);
              if (!hasGlobalSwapReader) {
                wsHub.broadcastTrade(tokenAddress, swap);
              }
            }
            if (seen.size > 200) {
              const keep = new Set(detail.recentSwaps.map((swap) => swap.id));
              seenSwapsByToken.set(key, keep);
            }
          }
        }
      }

      if (
        (wsHub.getChannelSubscriberCount('dividend') > 0 || subscribedTokens.length > 0) &&
        (!dividendsInitialized || statsChanged)
      ) {
        const recentDividends = await repo.listRecentDividendConversions(MAX_EVENT_BATCH);
        if (!dividendsInitialized) {
          for (const div of recentDividends) {
            recordBounded(seenDividends, div.id, MAX_SEEN_EVENTS);
          }
          dividendsInitialized = true;
        } else {
          const freshDividends = recentDividends.filter((div) => !seenDividends.has(div.id)).reverse();
          for (const div of freshDividends) {
            recordBounded(seenDividends, div.id, MAX_SEEN_EVENTS);
            wsHub.broadcastDividend(div);
          }
        }
      }

      if (
        (wsHub.getChannelSubscriberCount('claim') > 0 || subscribedTokens.length > 0) &&
        (!claimsInitialized || statsChanged)
      ) {
        const recentClaims = await repo.listRecentClaims({ limit: MAX_EVENT_BATCH });
        if (!claimsInitialized) {
          for (const claim of recentClaims) {
            recordBounded(seenClaims, claim.id, MAX_SEEN_EVENTS);
          }
          claimsInitialized = true;
        } else {
          const freshClaims = recentClaims.filter((claim) => !seenClaims.has(claim.id)).reverse();
          for (const claim of freshClaims) {
            recordBounded(seenClaims, claim.id, MAX_SEEN_EVENTS);
            wsHub.broadcastClaim(claim);
          }
        }
      }

      initialized = true;
    } catch (error) {
      onError?.(error);
    } finally {
      running = false;
    }
  }

  return {
    pollOnce,
    start(): void {
      if (timer !== null || pollIntervalMs <= 0) return;
      timer = setInterval(() => {
        void pollOnce();
      }, pollIntervalMs);
      timer.unref?.();
    },
    stop(): void {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
