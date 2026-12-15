'use client';

import { useEffect, useRef } from 'react';

export interface GoldWaveTopProps {
  readonly phaseOffset?: number;
}

/** Living molten-gold wave edge separating paper and gold sections; pauses when off-screen, hidden, or under reduced motion. */
export function GoldWaveTop({ phaseOffset = 0 }: GoldWaveTopProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const pathRef = useRef<SVGPathElement | null>(null);

  useEffect(() => {
    const svgEl = svgRef.current;
    const pathEl = pathRef.current;
    if (!svgEl || !pathEl || typeof window === 'undefined') return;

    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    if (media?.matches) return;

    let inViewport = true;
    let tabVisible = document.visibilityState !== 'hidden';
    let rafId = 0;
    const t0 = performance.now();

    const stop = (): void => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const tick = (now: number): void => {
      if (!inViewport || !tabVisible || media?.matches) {
        rafId = 0;
        return;
      }
      const t = (now - t0) / 1000;
      const amp = 14 + 8 * Math.sin(t * 0.7);
      const y1 = 40 - amp * Math.sin(t * 0.9 + phaseOffset);
      pathEl.setAttribute('d', `M0 80 L0 40 Q360 ${y1.toFixed(2)} 720 40 T1440 40 L1440 80 Z`);
      rafId = window.requestAnimationFrame(tick);
    };

    const sync = (): void => {
      if (!inViewport || !tabVisible || media?.matches) {
        stop();
        return;
      }
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const observer =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              inViewport = entries.some((entry) => entry.isIntersecting);
              sync();
            },
            { threshold: 0 },
          )
        : null;
    observer?.observe(svgEl);

    const handleVisibility = (): void => {
      tabVisible = document.visibilityState !== 'hidden';
      sync();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    media?.addEventListener?.('change', sync);
    sync();

    return () => {
      stop();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', handleVisibility);
      media?.removeEventListener?.('change', sync);
    };
  }, [phaseOffset]);

  return (
    <svg
      ref={svgRef}
      className="pour-wave-top"
      viewBox="0 0 1440 80"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path ref={pathRef} d="M0 80 L0 40 Q360 0 720 40 T1440 40 L1440 80 Z" />
    </svg>
  );
}
