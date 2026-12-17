'use client';

import Lenis from 'lenis';
import { usePathname } from 'next/navigation';
import { type ReactNode, useEffect, useRef } from 'react';

export interface SmoothScrollProps {
  readonly children: ReactNode;
}

/** Smooth wheel scrolling via Lenis (lerp 0.09), disabled under prefers-reduced-motion, with instant route-top resets. */
export function SmoothScroll({ children }: SmoothScrollProps) {
  const pathname = usePathname() ?? '/';
  const lenisRef = useRef<Lenis | null>(null);
  const lastPathnameRef = useRef<string>(pathname);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    let rafId = 0;

    const teardown = (): void => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (lenisRef.current) {
        lenisRef.current.destroy();
        lenisRef.current = null;
      }
    };

    const boot = (): void => {
      teardown();
      if (media.matches) return;

      const instance = new Lenis({
        lerp: 0.09,
        smoothWheel: true,
      });
      lenisRef.current = instance;

      const tick = (time: number): void => {
        instance.raf(time);
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    };

    boot();

    const handlePreferenceChange = (): void => {
      boot();
    };
    media.addEventListener?.('change', handlePreferenceChange);

    return () => {
      media.removeEventListener?.('change', handlePreferenceChange);
      teardown();
    };
  }, []);

  useEffect(() => {
    if (lastPathnameRef.current === pathname) return;
    lastPathnameRef.current = pathname;

    if (lenisRef.current) {
      lenisRef.current.scrollTo(0, { immediate: true });
    }
    if (typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
  }, [pathname]);

  return <>{children}</>;
}
