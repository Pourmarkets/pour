import { type Address, getAddress } from 'viem';
import type { SingleFlightTtlCache } from './cache.js';
import type { PourApiRepository } from './store.js';
import type { WsHub } from './ws.js';

export const DEFAULT_REALTIME_POLL_MS = 1_000;
export const DEFAULT_STATS_HEARTBEAT_MS = 10_000;
export const MAX_SEEN_LAUNCHES = 1_000;
const MAX_LAUNCH_BATCH = 10;
const MAX_SEEN_EVENTS = 1_000;
export const MAX_EVENT_BATCH = 200;
const MISSING_TOKEN_CACHE_MAX = 500;
const MISSING_TOKEN_CACHE_TTL_MS = 60_000;

export interface RealtimeBroadcasterOptions {
  readonly repo: PourApiRepository;
  readonly wsHub: WsHub;
  readonly readCache?: SingleFlightTtlCache;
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
  const { repo, wsHub, readCache } = options;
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
  let predictInitialized = false;
  let vaultsInitialized = false;
  let lastStatsKey: string | null = null;
  let lastActivityKey: string | null = null;
  let lastGlobalSwapPolledBlock: number | null = null;
  let lastPredictPolledBlock: number | null = null;
  let lastVaultPolledBlock: number | null = null;
  let lastStatsBroadcastMs = 0;
  let lastFanoutMs = 0;
  let prevStatsSubscribers = 0;
  let lastArenaKey: string | null = null;
  const seenLaunches = new Set<string>();
  const seenGlobalSwaps = new Set<string>();
  const seenDividends = new Set<string>();
  const seenClaims = new Set<string>();
  const seenPredictBets = new Set<string>();
  const seenPredictCheckpoints = new Set<string>();
  const seenPredictResolutions = new Set<string>();
  const seenVaultEvents = new Set<string>();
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
        stats.totalPourBurned,
        stats.freshnessState,
      ].join('|');
      // Decouple heavy DB fanout from indexedBlock ticks (~10 blocks/s on Elysium)
      const activityKey = [
        stats.totalLaunches,
        stats.totalVolume24hUsd,
        stats.totalDividendsPaidUsd,
        stats.totalUnclaimedXUsd,
        stats.totalPourBurned,
        stats.dailyPotHype,
      ].join('|');

      const nowMs = getNowMs();
      const statsChanged = statsKey !== lastStatsKey;
      lastStatsKey = statsKey;
      const activityChanged = activityKey !== lastActivityKey;
      lastActivityKey = activityKey;
      const fanoutSafetyDue =
        statsHeartbeatMs > 0 && nowMs - lastFanoutMs >= statsHeartbeatMs;
      const shouldFanout = !initialized || activityChanged || fanoutSafetyDue;
      if (shouldFanout) {
        lastFanoutMs = nowMs;
      }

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

      if (wsHub.getChannelSubscriberCount('launches') > 0 && shouldFanout) {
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
            readCache?.deleteByPrefix('tokens:');
            readCache?.delete('stats');
            wsHub.broadcastLaunch(token);
          }
        }
      }

      if (wsHub.getChannelSubscriberCount('arena') > 0 && (shouldFanout || lastArenaKey === null)) {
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
          readCache?.deleteByPrefix('arena:');
          wsHub.broadcastArena(arena);
        }
      }

      const subscribedTokens = wsHub.getSubscribedTokenAddresses();
      const hasTradesSubscribers = wsHub.getChannelSubscriberCount('trades') > 0;
      const hasGlobalSwapReader = typeof repo.listRecentSwaps === 'function';

      if (hasGlobalSwapReader) {
        if (hasTradesSubscribers || subscribedTokens.length > 0) {
          const blockAdvanced =
            lastGlobalSwapPolledBlock === null || stats.indexedBlock !== lastGlobalSwapPolledBlock;
          if (!globalSwapsInitialized || blockAdvanced || activityChanged) {
            const recentGlobalSwaps = await repo.listRecentSwaps!(MAX_EVENT_BATCH);
            lastGlobalSwapPolledBlock = stats.indexedBlock;
            if (!globalSwapsInitialized) {
              for (const swap of recentGlobalSwaps) {
                recordBounded(seenGlobalSwaps, swap.id, MAX_SEEN_EVENTS);
              }
              globalSwapsInitialized = true;
            } else {
              const subscribedTokenMap = new Map<string, Address>();
              for (const addr of subscribedTokens) {
                subscribedTokenMap.set(addr.toLowerCase(), addr);
              }
              const freshGlobalSwaps = recentGlobalSwaps
                .filter((swap) => !seenGlobalSwaps.has(swap.id))
                .reverse();
              for (const swap of freshGlobalSwaps) {
                recordBounded(seenGlobalSwaps, swap.id, MAX_SEEN_EVENTS);
                // Evict stale server cache before broadcasting so immediate client refetches never read pre-swap state.
                const checksummedSwapToken = getAddress(swap.token);
                readCache?.delete(`token:${checksummedSwapToken}`);
                readCache?.deleteByPrefix(`candles:${checksummedSwapToken}:`);
                readCache?.deleteByPrefix('tokens:');
                readCache?.delete('stats');
                if (hasTradesSubscribers) {
                  wsHub.broadcastTrade(swap.token, swap);
                }
                const subAddr = subscribedTokenMap.get(swap.token.toLowerCase());
                if (subAddr) {
                  wsHub.broadcastTokenSwap(subAddr, swap);
                }
              }
            }
          }
        }
      } else {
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
          if (!seen || shouldFanout) {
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
                const checksummedToken = getAddress(tokenAddress);
                readCache?.delete(`token:${checksummedToken}`);
                readCache?.deleteByPrefix(`candles:${checksummedToken}:`);
                readCache?.deleteByPrefix('tokens:');
                readCache?.delete('stats');
                wsHub.broadcastTokenSwap(tokenAddress, swap);
                wsHub.broadcastTrade(tokenAddress, swap);
              }
              if (seen.size > 200) {
                const keep = new Set(detail.recentSwaps.map((swap) => swap.id));
                seenSwapsByToken.set(key, keep);
              }
            }
          }
        }
      }

      if (
        (wsHub.getChannelSubscriberCount('dividend') > 0 || subscribedTokens.length > 0) &&
        (!dividendsInitialized || shouldFanout)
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
            readCache?.delete(`token:${getAddress(div.token)}`);
            readCache?.delete('stats');
            wsHub.broadcastDividend(div);
          }
        }
      }

      if (
        (wsHub.getChannelSubscriberCount('claim') > 0 || subscribedTokens.length > 0) &&
        (!claimsInitialized || shouldFanout)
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
            if (claim.token) {
              readCache?.delete(`token:${getAddress(claim.token)}`);
            }
            readCache?.delete('stats');
            wsHub.broadcastClaim(claim);
          }
        }
      }

      const subscribedPredictChannels =
        typeof wsHub.getSubscribedPredictChannels === 'function'
          ? wsHub.getSubscribedPredictChannels()
          : [];
      const hasPredictSubscribers =
        wsHub.getChannelSubscriberCount('predict') > 0 || subscribedPredictChannels.length > 0;
      const hasPredictReader = typeof repo.listRecentPredictEvents === 'function';

      if (hasPredictReader && hasPredictSubscribers) {
        const predictBlockAdvanced =
          lastPredictPolledBlock === null || stats.indexedBlock !== lastPredictPolledBlock;
        if (!predictInitialized || predictBlockAdvanced) {
          const recentPredict = await repo.listRecentPredictEvents!(MAX_EVENT_BATCH);
          lastPredictPolledBlock = stats.indexedBlock;
          if (!predictInitialized) {
            for (const bet of recentPredict.bets) {
              recordBounded(seenPredictBets, bet.id, MAX_SEEN_EVENTS);
            }
            for (const cp of recentPredict.checkpoints) {
              recordBounded(seenPredictCheckpoints, cp.id, MAX_SEEN_EVENTS);
            }
            for (const res of recentPredict.resolutions) {
              recordBounded(seenPredictResolutions, res.id, MAX_SEEN_EVENTS);
            }
            predictInitialized = true;
          } else {
            const freshBets = recentPredict.bets.filter((bet) => !seenPredictBets.has(bet.id)).reverse();
            const freshCheckpoints = recentPredict.checkpoints
              .filter((cp) => !seenPredictCheckpoints.has(cp.id))
              .reverse();
            const freshResolutions = recentPredict.resolutions
              .filter((res) => !seenPredictResolutions.has(res.id))
              .reverse();
            if (freshBets.length > 0 || freshCheckpoints.length > 0 || freshResolutions.length > 0) {
              readCache?.deleteByPrefix('predict:');
            }
            for (const bet of freshBets) {
              recordBounded(seenPredictBets, bet.id, MAX_SEEN_EVENTS);
              wsHub.broadcastPredictBet?.(bet);
            }
            for (const cp of freshCheckpoints) {
              recordBounded(seenPredictCheckpoints, cp.id, MAX_SEEN_EVENTS);
              wsHub.broadcastPredictCheckpoint?.(cp);
            }
            for (const res of freshResolutions) {
              recordBounded(seenPredictResolutions, res.id, MAX_SEEN_EVENTS);
              wsHub.broadcastPredictResolved?.(res);
            }
          }
        }
      }

      const subscribedVaultAddresses =
        typeof wsHub.getSubscribedVaultAddresses === 'function'
          ? wsHub.getSubscribedVaultAddresses()
          : [];
      const hasVaultSubscribers =
        wsHub.getChannelSubscriberCount('vaults') > 0 || subscribedVaultAddresses.length > 0;
      const hasVaultReader = typeof repo.listRecentAlphaVaultEvents === 'function';

      if (!hasVaultSubscribers) {
        vaultsInitialized = false;
        lastVaultPolledBlock = null;
      } else if (hasVaultReader) {
        if (
          vaultsInitialized &&
          lastVaultPolledBlock !== null &&
          stats.indexedBlock < lastVaultPolledBlock
        ) {
          // Reorg rollback: rewind cursor silently without re-querying or broadcasting stale rows.
          lastVaultPolledBlock = stats.indexedBlock;
        } else if (
          !vaultsInitialized ||
          lastVaultPolledBlock === null ||
          stats.indexedBlock > lastVaultPolledBlock
        ) {
          const sinceBlock =
            vaultsInitialized && lastVaultPolledBlock !== null ? lastVaultPolledBlock : undefined;
          const recentVaultEvents = await repo.listRecentAlphaVaultEvents!(
            sinceBlock,
            MAX_EVENT_BATCH,
          );
          lastVaultPolledBlock = stats.indexedBlock;
          if (!vaultsInitialized) {
            for (const item of recentVaultEvents) {
              recordBounded(seenVaultEvents, item.id, MAX_SEEN_EVENTS);
            }
            vaultsInitialized = true;
          } else {
            const freshVaultEvents = recentVaultEvents.filter(
              (item) => !seenVaultEvents.has(item.id),
            );
            if (freshVaultEvents.length > 0) {
              readCache?.deleteByPrefix('vaults:');
            }
            for (const item of freshVaultEvents) {
              recordBounded(seenVaultEvents, item.id, MAX_SEEN_EVENTS);
              wsHub.broadcastAlphaVaultEvent?.(item.event);
            }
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
