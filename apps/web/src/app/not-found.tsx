import { ArrowLeft, Compass } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PourMark } from '@/components/brand/PourMark';

export const metadata: Metadata = {
  title: '404 · Page Not Found',
  description: 'Return to pourmarkets.xyz to explore live Kinetiq Elysium markets.',
};

/** Clean editorial 404 page rendered when a route or token address does not exist. */
export default function NotFound() {
  return (
    <div className="mx-auto flex min-h-[68vh] w-full max-w-2xl items-center justify-center px-4 py-12 sm:px-6 lg:px-8">
      <section
        aria-label="Page not found"
        className="card-porcelain w-full rounded-2xl px-6 py-12 text-center sm:px-10"
      >
        <PourMark size={80} expression="sleep" title="Page not found" className="mx-auto mb-5" />
        <p className="font-mono text-xs font-medium tracking-wider text-ink-muted uppercase">
          404 · Not Found
        </p>

        <h1 className="mt-3 font-serif-editorial text-4xl text-ink sm:text-5xl">
          This page doesn&apos;t exist.
        </h1>

        <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-ink-secondary">
          The token address or route you opened isn&apos;t listed on pourmarkets.xyz. Head back to
          Explore to browse live Elysium markets.
        </p>

        <div className="mt-7 flex flex-wrap items-center justify-center gap-2.5">
          <Link
            href="/"
            className="btn-editorial-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Explore</span>
          </Link>

          <Link
            href="/arena"
            className="btn-porcelain inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm"
          >
            <Compass className="h-4 w-4 text-[var(--pour-accent)]" aria-hidden="true" />
            <span>Daily Arena</span>
          </Link>
        </div>
      </section>
    </div>
  );
}
