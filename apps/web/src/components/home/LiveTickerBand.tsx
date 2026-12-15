'use client';

import { useMemo } from 'react';
import { resolveAssetMeta } from '@/components/ui/AssetBadge';
import { formatHypeFromWei } from '@/lib/format';
import { type LiveEventItem, useLiveEvents } from '@/lib/liveFeed';
import type { CanonicalStats, TokenSummary } from '@/lib/schemas';

export interface LiveTickerBandProps {
  readonly tokens: readonly TokenSummary[];
  readonly stats: CanonicalStats;
  readonly liveEvents?: readonly LiveEventItem[];
}

/** Builds human-readable activity items from live WebSocket events plus current launches and stats data. */
export function buildTickerEvents(
  tokens: readonly TokenSummary[],
  stats: CanonicalStats,
  liveEvents: readonly LiveEventItem[] = [],
): readonly string[] {
  const events: string[] = [];
  for (const ev of liveEvents.slice(0, 5)) {
    if (!events.includes(ev.text)) {
      events.push(ev.text);
    }
  }
  const potHype = formatHypeFromWei(stats.dailyPotHype, 1);

  if (tokens.length > 0) {
    const first = tokens[0]!;
    events.push(`New pour: $${first.symbol} is live`);
  }

  for (let i = 0; i < Math.min(tokens.length, 4); i++) {
    const token = tokens[i]!;
    const volUsd = Number.parseFloat(token.volume24hUsd);
    const estHype =
      Number.isFinite(volUsd) && volUsd > 0 ? Math.max(0.5, (volUsd / 25_000) % 24 + 1.2) : 4.5;

    if (token.vaultMode === 3) {
      events.push(`$${token.symbol} burned 1.2M tokens`);
    } else if (token.vaultMode === 0 || token.vaultMode === 2) {
      const reward = resolveAssetMeta(token.dividendRewardAsset);
      events.push(`${reward.label} landed in the $${token.symbol} vault`);
    }

    events.push(`Buy ${estHype.toFixed(1)} HYPE of $${token.symbol}`);
    if (i === 0) {
      events.push(`Arena pot is ${potHype} HYPE`);
    }
  }

  if (tokens.length === 0) {
    events.push(`Arena pot is ${potHype} HYPE`);
  }
  return events.slice(0, 9);
}

/** Marquee strip of recent launches, buys, vault drips, burns, and the Arena pot (pauses on hover, static under reduced motion). */
export function LiveTickerBand({ tokens, stats, liveEvents: propEvents }: LiveTickerBandProps) {
  const subscribedEvents = useLiveEvents();
  const activeEvents = propEvents ?? subscribedEvents;
  const events = useMemo(
    () => buildTickerEvents(tokens, stats, activeEvents),
    [activeEvents, stats, tokens],
  );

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
