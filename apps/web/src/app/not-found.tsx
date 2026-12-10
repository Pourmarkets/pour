import { ArrowLeft, Compass } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { GoldenGooseMark } from '@/components/brand/GoldenGooseMark';

export const metadata: Metadata = {
  title: '404 · Crucible Page Not Found',
  description: 'Return to POUR Explore to discover live Kinetiq Elysium Uniswap V4 launches.',
};

/** Light-First Sunlit Foundry 404 page rendered when a route or token address does not exist. */
export default function NotFound() {
  return (
    <div className="mx-auto flex min-h-[70vh] w-full max-w-3xl items-center justify-center px-4 py-12 sm:px-6 lg:px-8">
      <section
        aria-label="Page not found"
        className="card-porcelain w-full rounded-3xl px-6 py-10 text-center sm:px-10 sm:py-14"
      >
        <div className="mx-auto flex max-w-md flex-col items-center">
          <div className="rounded-3xl border border-[#EAE2D6] bg-[#FAF7F2] p-4 shadow-xs">
            <GoldenGooseMark size={72} title="POUR Golden Goose Emblem" />
          </div>

          <span className="badge-asset badge-gold mt-6 font-mono uppercase tracking-wider">
            404 · Route Missing
          </span>

          <h1 className="mt-4 font-display text-3xl font-extrabold tracking-tight text-[#141210] sm:text-4xl">
            Crucible Page Not Found
          </h1>

          <p className="mt-3 text-sm leading-relaxed text-[#6B655D] sm:text-base">
            This Kinetiq Elysium pool or foundry route has moved or was never minted. Head back to
            Explore to inspect live launches, hard-asset yields, and the Daily Arena.
          </p>

          <div className="mt-7 flex w-full flex-col items-center justify-center gap-3 sm:w-auto sm:flex-row">
            <Link
              href="/"
              className="btn-molten inline-flex w-full items-center justify-center gap-2 rounded-2xl px-6 py-3 text-sm sm:w-auto"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Back to Explore</span>
            </Link>

            <Link
              href="/arena"
              className="btn-porcelain inline-flex w-full items-center justify-center gap-2 rounded-2xl px-5 py-3 text-sm sm:w-auto"
            >
              <Compass className="h-4 w-4 text-[#B45309]" aria-hidden="true" />
              <span>Open Daily Arena</span>
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
