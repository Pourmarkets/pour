import type { Metadata } from 'next';
import Link from 'next/link';
import { PourMark } from '@/components/brand/PourMark';

export const metadata: Metadata = {
  title: '404 · Page Not Found',
  description: 'Return to pourmarkets.xyz to explore live Kinetiq Elysium markets.',
};

/** Reference-matched 404 page with sleeping cat, plain headline, and home button. */
export default function NotFound() {
  return (
    <div className="pour-page flex items-center justify-center" data-tone="paper">
      <div className="mx-auto w-full max-w-[680px] px-6">
        <section
          aria-label="Page not found"
          className="pour-card-lg px-6 py-14 text-center sm:px-12"
        >
          <PourMark
            size={96}
            expression="sleep"
            title="The Pour cat, sleeping"
            className="mx-auto mb-5"
          />
          <p className="font-mono text-xs font-semibold tracking-[0.08em] text-[var(--ink2)] uppercase">
            404 · Not found
          </p>

          <h1
            className="mt-3 font-display text-[clamp(38px,5.6vw,64px)] leading-[0.95] text-[var(--ink)]"
            style={{ fontVariationSettings: "'wdth' 80" }}
          >
            This page went for a nap.
          </h1>

          <p className="mx-auto mt-4 max-w-md text-base leading-relaxed text-[var(--ink2)]">
            The token address or route you opened isn&apos;t here. Head back home or open the live
            markets.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link href="/" className="pour-btn pour-btn-solid">
              Back home
            </Link>
            <Link href="/markets" className="pour-btn">
              See live markets
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
