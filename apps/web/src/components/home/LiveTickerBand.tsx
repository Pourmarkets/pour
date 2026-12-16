'use client';

import { useMemo } from 'react';
import { formatHypeFromWei, formatUsd } from '@/lib/format';
import { type LiveEventItem, useLiveEvents } from '@/lib/liveFeed';
import { resolveLiveHypeUsdPrice } from '@/lib/pool';
import type { CanonicalStats, TokenSummary } from '@/lib/schemas';

export interface LiveTickerBandProps {
  readonly tokens: readonly TokenSummary[];
  readonly stats: CanonicalStats;
  readonly liveEvents?: readonly LiveEventItem[];
}

/** Builds factual activity items strictly from real WebSocket events, launched tokens, and non-zero Arena pot. */
export function buildTickerEvents(
  tokens: readonly TokenSummary[],
  stats: CanonicalStats | null,
  liveEvents: readonly LiveEventItem[] = [],
): readonly string[] {
  const events: string[] = [];
  const pushUnique = (text: string): void => {
    if (!events.includes(text)) {
      events.push(text);
    }
  };

  for (const ev of liveEvents.slice(0, 6)) {
    pushUnique(ev.text);
  }

  for (const token of tokens.slice(0, 5)) {
    pushUnique(`New pour: $${token.symbol} is live`);
  }

  let potWei = 0n;
  if (stats) {
    try {
      potWei = BigInt(stats.dailyPotHype);
    } catch {
      potWei = 0n;
    }
  }
  if (stats && potWei > 0n) {
    pushUnique(`Arena pot is ${formatHypeFromWei(stats.dailyPotHype, 1)} HYPE`);
  }

  const liveHype = resolveLiveHypeUsdPrice(stats);
  if (liveHype.isFresh && liveHype.priceUsd !== null) {
    pushUnique(`HYPE ${formatUsd(liveHype.priceUsd, 2)}`);
  }

  return events.slice(0, 9);
}

/** Marquee strip of real launches, WebSocket trades, and live Arena pot (hidden when no live events exist). */
export function LiveTickerBand({ tokens, stats, liveEvents: propEvents }: LiveTickerBandProps) {
  const subscribedEvents = useLiveEvents();
  const activeEvents = propEvents ?? subscribedEvents;
  const events = useMemo(
    () => buildTickerEvents(tokens, stats, activeEvents),
    [activeEvents, stats, tokens],
  );

  if (events.length === 0) {
    return null;
  }

  return (
    <div className="pour-ticker" aria-label="Latest activity">
      <div className="pour-ticker-track">
        {events.map((item, index) => (
          <span key={`a-${index}-${item}`}>
            <i aria-hidden="true" />
            {item}
          </span>
        ))}
        {events.map((item, index) => (
          <span key={`b-${index}-${item}`} className="pour-ticker-dup" aria-hidden="true">
            <i aria-hidden="true" />
            {item}
          </span>
        ))}
      </div>
    </div>
  );
}
