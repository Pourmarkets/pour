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

type WipePhase = 'idle' | 'cover' | 'leave';

interface PageTransitionContextValue {
  readonly navigate: (href: string) => void;
  readonly isTransitioning: boolean;
}

const PageTransitionContext = createContext<PageTransitionContextValue>({
  navigate: () => {},
  isTransitioning: false,
});

const COVER_DURATION_MS = 560;
const LEAVE_DURATION_MS = 650;

function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface PageTransitionProviderProps {
  readonly children: ReactNode;
}

/** Runs the molten-gold wave wipe across internal route transitions (skipped under prefers-reduced-motion). */
export function PageTransitionProvider({ children }: PageTransitionProviderProps) {
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const [phase, setPhase] = useState<WipePhase>('idle');
  const timersRef = useRef<number[]>([]);
  const activeRef = useRef(false);

  const clearTimers = useCallback((): void => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const navigate = useCallback(
    (href: string): void => {
      if (typeof window === 'undefined') return;

      if (isReducedMotionPreferred()) {
        router.push(href);
        return;
      }

      if (activeRef.current) return;
      activeRef.current = true;
      clearTimers();
      setPhase('cover');

      const coverTimer = window.setTimeout(() => {
        router.push(href);
        setPhase('leave');

        const leaveTimer = window.setTimeout(() => {
          setPhase('idle');
          activeRef.current = false;
        }, LEAVE_DURATION_MS);
        timersRef.current.push(leaveTimer);
      }, COVER_DURATION_MS);

      timersRef.current.push(coverTimer);
    },
    [clearTimers, router],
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

      event.preventDefault();
      navigate(`${parsed.pathname}${parsed.search}${parsed.hash}`);
    };

    document.addEventListener('click', handleInternalLinkClick, true);
    return () => {
      document.removeEventListener('click', handleInternalLinkClick, true);
    };
  }, [navigate, pathname]);

  return (
    <PageTransitionContext.Provider value={{ navigate, isTransitioning: phase !== 'idle' }}>
      {children}
      <div
        data-wipe-phase={phase}
        className={`pour-wipe ${phase === 'cover' ? 'cover' : phase === 'leave' ? 'leave' : ''}`.trim()}
        aria-hidden="true"
      >
        <div className="pour-wipe-body" />
        <svg viewBox="0 0 1440 72" preserveAspectRatio="none">
          <path d="M0 0 L1440 0 L1440 30 Q1080 72 720 30 T0 30 Z" />
        </svg>
      </div>
    </PageTransitionContext.Provider>
  );
}

export function usePageTransition(): PageTransitionContextValue {
  return useContext(PageTransitionContext);
}
