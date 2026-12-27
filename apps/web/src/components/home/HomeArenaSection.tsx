'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatUnits } from 'viem';
import { GoldWaveTop } from '@/components/home/GoldWaveTop';
import { WordReveal } from '@/components/motion/MotionPrimitives';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useProtocolSnapshot } from '@/hooks/usePourLens';
import { useUtcCountdown } from '@/hooks/useUtcCountdown';
import { fetchArenaLeaderboard, fetchStats } from '@/lib/api';
import { getWebConfig } from '@/lib/config';

const CAT_BODY_PATH =
  'M50 90 C29 90 14 78 14 59 C14 51 16 45 19 40 L22 9 L45 27 C47 26.6 48.5 26.5 50 26.5 C51.5 26.5 53 26.6 55 27 L78 9 L81 40 C84 45 86 51 86 59 C86 78 71 90 50 90 Z';

function parseHypePot(weiString: string | undefined): number {
  if (!weiString) return 0;
  try {
    const val = Number.parseFloat(formatUnits(BigInt(weiString), 18));
    return Number.isFinite(val) && val >= 0 ? val : 0;
  } catch {
    return 0;
  }
}

function formatArenaPotDisplay(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0.0';
  if (value >= 1) return value.toFixed(1);
  if (value >= 0.001) return value.toFixed(3);
  return value >= 0.0001 ? value.toFixed(4) : '<0.0001';
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Gold Daily Arena spotlight with live pot, UTC midnight countdown, bobbing winner cat, and /arena CTA. */
export function HomeArenaSection() {
  const webConfig = getWebConfig();
  const { appLive } = webConfig;
  const isVisible = useDocumentVisible();
  const potRef = useRef<HTMLParagraphElement | null>(null);
  const rolledRef = useRef(false);

  const arenaQuery = useQuery({
    queryKey: pourQueryKeys.arena(),
    queryFn: () => fetchArenaLeaderboard(),
    enabled: appLive,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    enabled: appLive,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const needsArenaChainFallback = !webConfig.apiUrl || (arenaQuery.isError && statsQuery.isError);
  const { snapshot: protocolSnapshot, isPending: protocolPending } = useProtocolSnapshot(
    appLive && needsArenaChainFallback,
  );

  const isLoading = arenaQuery.isPending && statsQuery.isPending && protocolPending;
  const hasData = Boolean(
    protocolSnapshot || arenaQuery.data?.data || statsQuery.data?.data,
  );
  const isError =
    !isLoading && !hasData && (arenaQuery.isError || statsQuery.isError);

  const targetPot = useMemo(() => {
    if (protocolSnapshot) {
      return parseHypePot(protocolSnapshot.currentEpochPot.toString());
    }
    const fromArena = parseHypePot(arenaQuery.data?.data.potHype);
    if (fromArena > 0) return fromArena;
    return parseHypePot(statsQuery.data?.data.dailyPotHype);
  }, [arenaQuery.data, protocolSnapshot, statsQuery.data]);

  const isEmpty = hasData && targetPot === 0 && (arenaQuery.data?.data.tokens.length ?? 0) === 0;

  const [displayPot, setDisplayPot] = useState<string>(() => formatArenaPotDisplay(targetPot));
  const countdown = useUtcCountdown();
  const [hours, minutes, seconds] = countdown.formatted.split(':') as [string, string, string];

  useEffect(() => {
    if (!hasData || isEmpty) return;
    if (rolledRef.current) {
      setDisplayPot(formatArenaPotDisplay(targetPot));
      return;
    }
    if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
      rolledRef.current = true;
      setDisplayPot(formatArenaPotDisplay(targetPot));
      return;
    }

    setDisplayPot(formatArenaPotDisplay(targetPot));
    const node = potRef.current;
    if (!node) return;

    let rafId = 0;
    const startRoll = (): void => {
      rolledRef.current = true;
      const startedAt = performance.now();
      const tick = (now: number): void => {
        const k = Math.min(1, Math.max(0, (now - startedAt) / 1600));
        const eased = 1 - Math.pow(1 - k, 3);
        setDisplayPot(formatArenaPotDisplay(targetPot * eased));
        if (k < 1) {
          rafId = window.requestAnimationFrame(tick);
        }
      };
      rafId = window.requestAnimationFrame(tick);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !rolledRef.current) {
          observer.disconnect();
          startRoll();
        }
      },
      { threshold: 0.5 },
    );

    observer.observe(node);
    return () => {
      observer.disconnect();
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [hasData, isEmpty, targetPot]);

  if (!appLive) {
    return null;
  }

  return (
    <section id="arena" data-tone="gold" className="pour-gold pour-arena">
      <GoldWaveTop phaseOffset={2} />

      <div className="pour-wrap pour-arena-grid">
        <div className="pour-arena-copy">
          <WordReveal text="Today's Arena." as="h2" />
          <p>
            Every day at midnight UTC, the top token and the day&apos;s top 5 referrers split
            the pot. Score is fees times the square root of real buyers, so wash trading can&apos;t
            win back what it pays.
          </p>

          {isLoading ? (
            <div
              data-testid="home-arena-loading"
              aria-label="Loading Arena pot"
              className="mt-6 h-16 w-48 animate-pulse rounded-xl bg-black/10"
            />
          ) : isError ? (
            <p
              role="alert"
              data-testid="home-arena-error"
              className="mt-6 font-medium text-[var(--ink)]"
            >
              Live data is unavailable right now.
            </p>
          ) : isEmpty ? (
            <p data-testid="home-arena-empty" className="mt-6 font-medium text-[var(--ink)]">
              No Arena pot has accrued yet today.
            </p>
          ) : (
            <>
              <p ref={potRef} className="pour-pot" data-testid="home-arena-pot">
                {displayPot}
                <small> HYPE</small>
              </p>

              <div className="pour-clock" aria-label="Time until the pot settles">
                <div>
                  <b>{hours}</b>
                  <span>hours</span>
                </div>
                <div>
                  <b>{minutes}</b>
                  <span>minutes</span>
                </div>
                <div>
                  <b>{seconds}</b>
                  <span>seconds</span>
                </div>
              </div>
            </>
          )}

          <div className="mt-7">
            <Link href="/arena" className="pour-btn pour-btn-solid">
              View Arena leaderboard
            </Link>
          </div>
        </div>

        <svg
          className="pour-wincat"
          viewBox="0 0 100 100"
          role="img"
          aria-label="The Pour cat, winning"
        >
          <path d={CAT_BODY_PATH} fill="#12100E" />
          <g stroke="#F0A81C" fill="none" strokeWidth="5.5" strokeLinecap="round">
            <path d="M29 57 Q36 48.5 43 57" />
            <path d="M57 57 Q64 48.5 71 57" />
          </g>
          <path d="M42 65 H58 C58 72 54.5 76 50 76 C45.5 76 42 72 42 65 Z" fill="#F0A81C" />
        </svg>
      </div>
    </section>
  );
}
