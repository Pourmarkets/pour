'use client';

import { usePathname } from 'next/navigation';
import { type ReactNode, useEffect, useRef } from 'react';

export interface SmoothScrollProps {
  readonly children: ReactNode;
}

/** Native browser scrolling with instant route-top resets and zero background rAF overhead. */
export function SmoothScroll({ children }: SmoothScrollProps) {
  const pathname = usePathname() ?? '/';
  const lastPathnameRef = useRef<string>(pathname);

  useEffect(() => {
    if (lastPathnameRef.current === pathname) return;
    lastPathnameRef.current = pathname;

    if (typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
  }, [pathname]);

  return <>{children}</>;
}
