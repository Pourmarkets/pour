'use client';

import Link from 'next/link';
import { useEffect } from 'react';

export interface RootErrorProps {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}

/** Branded recovery boundary so client runtime errors never drop users onto a raw error screen. */
export default function GlobalError({ error, reset }: RootErrorProps) {
  useEffect(() => {
    // Keep production diagnostics visible in console without leaking secrets.
    console.error('[pour] route error boundary caught:', error?.message);
  }, [error]);

  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto flex min-h-[60vh] w-full max-w-[640px] flex-col items-center justify-center px-6 py-16 text-center">
        <div className="pour-card-lg w-full space-y-5 p-8">
          <p className="font-mono text-xs font-bold uppercase tracking-widest text-[var(--pour-accent-text)]">
            Something spilled
          </p>
          <h1 className="font-display text-3xl font-black tracking-tight text-[var(--ink)] sm:text-4xl">
            We hit an unexpected snag.
          </h1>
          <p className="mx-auto max-w-md text-sm leading-relaxed text-[var(--ink2)]">
            Your wallet and on-chain funds are untouched. Reload this view to try again, or head
            back to live markets.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => reset()}
              className="pour-btn pour-btn-solid pour-btn-sm"
            >
              Try again
            </button>
            <Link href="/markets" className="pour-btn pour-btn-sm">
              See live markets
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
