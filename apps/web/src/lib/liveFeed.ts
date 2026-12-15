'use client';

import { useSyncExternalStore } from 'react';

export const MAX_LIVE_EVENTS = 30;
const FLASH_DURATION_MS = 1_000;
const ENTER_DURATION_MS = 950;

export interface LiveEventItem {
  readonly id: string;
  readonly kind: 'launch' | 'trade' | 'arena';
  readonly text: string;
  readonly tokenAddress?: string;
  readonly symbol?: string;
  readonly isBuy?: boolean;
  readonly timestampMs: number;
}

export interface TokenLivePatch {
  readonly flash: 'up' | 'down' | 'enter' | null;
  readonly change24hPct?: number;
  readonly sparkline?: readonly number[];
}

const EMPTY_EVENTS: readonly LiveEventItem[] = [];
const EMPTY_PATCH: TokenLivePatch = { flash: null };

let liveEvents: LiveEventItem[] = [];
let eventSeq = 0;
const eventListeners = new Set<() => void>();

const tokenPatches = new Map<string, TokenLivePatch>();
const tokenListeners = new Map<string, Set<() => void>>();
const flashTimers = new Map<string, ReturnType<typeof setTimeout>>();

function emitEvents(): void {
  for (const listener of [...eventListeners]) {
    listener();
  }
}

function emitToken(addrLower: string): void {
  const subs = tokenListeners.get(addrLower);
  if (!subs) return;
  for (const listener of [...subs]) {
    listener();
  }
}

function scheduleFlashClear(addrLower: string, durationMs: number): void {
  const existing = flashTimers.get(addrLower);
  if (existing !== undefined) {
    clearTimeout(existing);
  }
  const timer = setTimeout(() => {
    flashTimers.delete(addrLower);
    const prev = tokenPatches.get(addrLower);
    if (!prev || prev.flash === null) return;
    tokenPatches.set(addrLower, { ...prev, flash: null });
    emitToken(addrLower);
  }, durationMs);
  flashTimers.set(addrLower, timer);
}

/** Prepends a live event to the bounded 30-item in-memory feed used by home ticker and hero toasts. */
export function pushLiveEvent(input: Omit<LiveEventItem, 'id' | 'timestampMs'>): void {
  eventSeq += 1;
  const item: LiveEventItem = {
    ...input,
    id: `ev-${eventSeq}`,
    timestampMs: Date.now(),
  };
  liveEvents = [item, ...liveEvents].slice(0, MAX_LIVE_EVENTS);
  emitEvents();
}

/** Records a live trade patch for a single token so only that row re-renders and flashes up/down for 1s. */
export function recordTokenTradeUpdate(params: {
  readonly tokenAddress: string;
  readonly isBuy: boolean;
  readonly changeDeltaPct: number;
  readonly baseChangePct?: number;
  readonly normalizedPoint?: number;
}): void {
  const key = params.tokenAddress.toLowerCase();
  const prev = tokenPatches.get(key);
  const nextChange =
    (prev?.change24hPct ?? params.baseChangePct ?? 0) + params.changeDeltaPct;
  const clampedChange = Math.max(-99, Math.min(999, nextChange));

  const prevSpark = prev?.sparkline;
  const point = params.normalizedPoint ?? (params.isBuy ? 0.72 : 0.34);
  const nextSpark = prevSpark
    ? [...prevSpark.slice(1), Math.max(0.06, Math.min(0.94, point))]
    : undefined;

  tokenPatches.set(key, {
    flash: params.isBuy ? 'up' : 'down',
    change24hPct: clampedChange,
    sparkline: nextSpark,
  });
  emitToken(key);
  scheduleFlashClear(key, FLASH_DURATION_MS);
}

/** Marks a newly launched token address for the gold enter animation on markets lists. */
export function recordTokenLaunchEnter(tokenAddress: string): void {
  const key = tokenAddress.toLowerCase();
  const prev = tokenPatches.get(key);
  tokenPatches.set(key, {
    ...prev,
    flash: 'enter',
  });
  emitToken(key);
  scheduleFlashClear(key, ENTER_DURATION_MS);
}

/** Snapshot getter for tests and non-React consumers. */
export function getLiveEventsSnapshot(): readonly LiveEventItem[] {
  return liveEvents;
}

/** Resets in-memory live feed state (used in unit tests). */
export function resetLiveFeedForTests(): void {
  for (const timer of flashTimers.values()) {
    clearTimeout(timer);
  }
  flashTimers.clear();
  liveEvents = [];
  tokenPatches.clear();
  emitEvents();
}

function subscribeEvents(listener: () => void): () => void {
  eventListeners.add(listener);
  return () => {
    eventListeners.delete(listener);
  };
}

/** React hook subscribing to the bounded 30-item live event feed. */
export function useLiveEvents(): readonly LiveEventItem[] {
  return useSyncExternalStore(
    subscribeEvents,
    () => liveEvents,
    () => EMPTY_EVENTS,
  );
}

/** Per-token subscription hook so a trade flash re-renders only its own row, never the whole list. */
export function useTokenLivePatch(tokenAddress: string): TokenLivePatch {
  const key = tokenAddress.toLowerCase();

  return useSyncExternalStore(
    (listener) => {
      let set = tokenListeners.get(key);
      if (!set) {
        set = new Set<() => void>();
        tokenListeners.set(key, set);
      }
      set.add(listener);
      return () => {
        const current = tokenListeners.get(key);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) {
          tokenListeners.delete(key);
        }
      };
    },
    () => tokenPatches.get(key) ?? EMPTY_PATCH,
    () => EMPTY_PATCH,
  );
}
