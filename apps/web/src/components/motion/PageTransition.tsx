'use client';

import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

interface PageTransitionContextValue {
  readonly navigate: (href: string) => void;
  readonly isTransitioning: boolean;
}

const PageTransitionContext = createContext<PageTransitionContextValue>({
  navigate: () => {},
  isTransitioning: false,
});

const SHOW_DELAY_MS = 80;
const FAILSAFE_CLEAR_MS = 4_000;

function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface PageTransitionProviderProps {
  readonly children: ReactNode;
}

/** Passive, non-blocking top progress bar for slow uncached navigations; never delays or hijacks clicks. */
export function PageTransitionProvider({ children }: PageTransitionProviderProps) {
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const [active, setActive] = useState(false);
  const showTimerRef = useRef<number | null>(null);
  const failsafeTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback((): void => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (failsafeTimerRef.current !== null) {
      window.clearTimeout(failsafeTimerRef.current);
      failsafeTimerRef.current = null;
    }
  }, []);

  const stopProgress = useCallback((): void => {
    clearTimers();
    setActive(false);
  }, [clearTimers]);

  const startProgress = useCallback((): void => {
    if (typeof window === 'undefined' || isReducedMotionPreferred()) return;
    clearTimers();
    showTimerRef.current = window.setTimeout(() => {
      setActive(true);
    }, SHOW_DELAY_MS);
    failsafeTimerRef.current = window.setTimeout(() => {
      setActive(false);
    }, FAILSAFE_CLEAR_MS);
  }, [clearTimers]);

  useEffect(() => {
    stopProgress();
  }, [pathname, stopProgress]);

  useEffect(() => clearTimers, [clearTimers]);

  const navigate = useCallback(
    (href: string): void => {
      startProgress();
      router.push(href);
    },
    [router, startProgress],
  );

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;

    const handleInternalLinkClick = (event: MouseEvent): void => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        isReducedMotionPreferred()
      ) {
        return;
      }

      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target && anchor.target !== '_self') return;
      if (anchor.hasAttribute('download')) return;

      const rawHref = anchor.getAttribute('href');
      if (!rawHref || rawHref.startsWith('#')) return;

      let parsed: URL;
      try {
        parsed = new URL(rawHref, window.location.origin);
      } catch {
        return;
      }

      if (parsed.origin !== window.location.origin) return;
      if (parsed.pathname === pathname && parsed.search === window.location.search) {
        return;
      }

      // Passive capture listener: never call preventDefault(), so Next.js <Link> handles navigation natively.
      startProgress();
    };

    document.addEventListener('click', handleInternalLinkClick, true);
    return () => {
      document.removeEventListener('click', handleInternalLinkClick, true);
    };
  }, [pathname, startProgress]);

  return (
    <PageTransitionContext.Provider value={{ navigate, isTransitioning: active }}>
      {children}
      <div
        data-nav-progress={active ? 'active' : 'idle'}
        className={`pour-nav-progress ${active ? 'active' : ''}`.trim()}
        aria-hidden="true"
      />
    </PageTransitionContext.Provider>
  );
}

export function usePageTransition(): PageTransitionContextValue {
  return useContext(PageTransitionContext);
}
