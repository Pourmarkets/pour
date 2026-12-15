'use client';

import Lenis from 'lenis';
import { usePathname } from 'next/navigation';
import { type ReactNode, useEffect, useRef } from 'react';

export interface SmoothScrollProps {
  readonly children: ReactNode;
}

/** Smooth wheel scrolling via Lenis (lerp 0.09), disabled under prefers-reduced-motion, with instant route-top resets and hash offsets. */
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

  useEffect(() => {
    if (typeof document === 'undefined') return;

    const handleHashClick = (event: MouseEvent): void => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(target instanceof HTMLAnchorElement)) return;

      const rawHref = target.getAttribute('href');
      if (!rawHref) return;

      let hash = '';
      if (rawHref.startsWith('#')) {
        hash = rawHref.slice(1);
      } else if (rawHref.includes('#')) {
        try {
          const parsed = new URL(rawHref, window.location.origin);
          if (parsed.origin !== window.location.origin || parsed.pathname !== pathname) {
            return;
          }
          hash = parsed.hash.slice(1);
        } catch {
          return;
        }
      } else {
        return;
      }

      if (!hash) return;
      const destination = document.getElementById(hash);
      if (!destination) return;

      event.preventDefault();
      try {
        window.history.replaceState(null, '', `#${hash}`);
      } catch {
        // Ignore history restrictions in sandboxed environments.
      }

      const reduced =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const offset = pathname.startsWith('/docs') ? -84 : -10;

      if (lenisRef.current && !reduced) {
        lenisRef.current.scrollTo(destination, {
          offset,
          duration: pathname.startsWith('/docs') ? 1.1 : 1.4,
        });
      } else {
        const top = destination.getBoundingClientRect().top + window.scrollY + offset;
        window.scrollTo({ top: Math.max(0, top), behavior: reduced ? 'auto' : 'smooth' });
      }
    };

    document.addEventListener('click', handleHashClick, true);
    return () => {
      document.removeEventListener('click', handleHashClick, true);
    };
  }, [pathname]);

  return <>{children}</>;
}
