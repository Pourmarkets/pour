'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { type CSSProperties, Fragment, useMemo, useRef } from 'react';
import { HeroVessel } from '@/components/home/HeroVessel';
import { LiveTickerBand } from '@/components/home/LiveTickerBand';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { fetchStats, fetchTokens } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { useLiveEvents } from '@/lib/liveFeed';

const HERO_HEADLINE = 'Memes with something real inside.';

function splitHeadlineWords(text: string): ReadonlyArray<{
  readonly word: string;
  readonly letters: ReadonlyArray<{ readonly char: string; readonly index: number }>;
}> {
  let cursor = 0;
  return text.split(' ').map((word) => ({
    word,
    letters: [...word].map((char) => ({ char, index: cursor++ })),
  }));
}

const HEADLINE_WORDS = splitHeadlineWords(HERO_HEADLINE);

export interface HeroSectionProps {
  readonly className?: string;
}

/** Sticky 290vh hero stage with dropping letter entrance, scroll-filled WebGL cat vessel, and live activity ticker. */
export function HeroSection({ className = '' }: HeroSectionProps) {
  const { appLive } = getWebConfig();
  useLiveStream({ subscribeArena: true, subscribeTrades: true, enabled: appLive });
  const liveEvents = useLiveEvents();

  const heroRef = useRef<HTMLElement | null>(null);
  const h1Ref = useRef<HTMLHeadingElement | null>(null);

  const { data: statsResult } = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    enabled: appLive,
    retry: false,
  });

  const { data: tokensResult } = useQuery({
    queryKey: pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 6 }),
    queryFn: () => fetchTokens({ filter: 'all', sort: 'trending', limit: 6 }),
    enabled: appLive,
    retry: false,
  });

  const stats = statsResult?.data ?? null;
  const tokens = useMemo(() => tokensResult?.data.items ?? [], [tokensResult]);

  const toastItems = useMemo(
    () => (appLive ? liveEvents.slice(0, 6).map((ev) => ev.text) : []),
    [appLive, liveEvents],
  );

  return (
    <section
      ref={heroRef}
      id="top"
      data-tone="paper"
      aria-label="Pour overview"
      className={`pour-hero ${className}`.trim()}
    >
      <div className="pour-hero-stick">
        <div>
          <h1 ref={h1Ref} className="pour-hero-h1" aria-label={HERO_HEADLINE}>
            {HEADLINE_WORDS.map((entry, wordIndex) => (
              <Fragment key={`${entry.word}-${wordIndex}`}>
                {wordIndex > 0 ? ' ' : null}
                <span className="pour-hero-w" aria-hidden="true">
                  {entry.letters.map((letter) => (
                    <span
                      key={letter.index}
                      className="pour-hero-l"
                      style={{ '--i': letter.index } as CSSProperties}
                    >
                      {letter.char}
                    </span>
                  ))}
                </span>
              </Fragment>
            ))}
          </h1>

          <p className="pour-hero-lede">
            Launch a token on Elysium in one transaction. Its trading fees can pay holders in
            bitcoin or stocks. No launch fee, and the liquidity is locked for good.
          </p>

          <div className="pour-hero-ctas">
            <Link href="/launch" className="pour-btn pour-btn-solid">
              Launch a token
            </Link>
            <Link href="/markets" className="pour-btn">
              See live markets
            </Link>
          </div>
        </div>

        <HeroVessel heroRef={heroRef} h1Ref={h1Ref} toastItems={toastItems} />

        <div className="pour-scrollhint" aria-hidden="true">
          <i />
          <span>Scroll to pour</span>
        </div>

        {appLive && stats && <LiveTickerBand tokens={tokens} stats={stats} />}
      </div>
    </section>
  );
}
