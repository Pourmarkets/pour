'use client';

import { EPOCH_DURATION } from '@pour/shared';
import { useEffect, useState } from 'react';
import { formatCountdown } from '@/lib/format';
import { useMounted } from './useMounted';

const EPOCH_SECONDS = Number(EPOCH_DURATION);

export interface UtcCountdownResult {
  readonly mounted: boolean;
  readonly formatted: string;
  readonly secondsRemaining: number;
}

function getNextUtcMidnightSeconds(nowSeconds: number): number {
  return (Math.floor(nowSeconds / EPOCH_SECONDS) + 1) * EPOCH_SECONDS;
}

/** Hydration-safe 1-second UTC epoch countdown returning `'--:--:--'` until client mount. */
export function useUtcCountdown(targetTimestampSeconds?: number): UtcCountdownResult {
  const mounted = useMounted();
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (!mounted) return;

    const updateNow = (): void => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    };

    updateNow();
    const timer = setInterval(updateNow, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [mounted]);

  if (!mounted || nowSeconds === null) {
    return {
      mounted: false,
      formatted: '--:--:--',
      secondsRemaining: 0,
    };
  }

  const target = targetTimestampSeconds ?? getNextUtcMidnightSeconds(nowSeconds);
  const secondsRemaining = Math.max(0, target - nowSeconds);

  return {
    mounted: true,
    formatted: formatCountdown(secondsRemaining),
    secondsRemaining,
  };
}
