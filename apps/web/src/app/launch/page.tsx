import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LaunchForm } from '@/components/launch/LaunchForm';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { getWebConfig } from '@/lib/config';

export const metadata: Metadata = {
  title: 'Launch a token · POUR',
  description:
    'One transaction, gas only. Launch a vanity 0x...901d token directly into a permanently locked Uniswap V4 pool on Elysium.',
};

function LaunchFormSkeleton() {
  return (
    <div className="pour-page" data-tone="paper" aria-label="Loading launch form">
      <div className="mx-auto w-full max-w-[1240px] px-6">
        <div className="h-24 animate-pulse rounded-3xl bg-[var(--raise)]" />
        <div className="pour-lgrid">
          <div className="h-96 animate-pulse rounded-3xl bg-[var(--raise)]" />
          <div className="h-80 animate-pulse rounded-3xl bg-[var(--sand)]" />
        </div>
      </div>
    </div>
  );
}

export default function LaunchPage() {
  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="Launchpad"
        description="Token launches open once Pour contracts deploy on Elysium. Read the docs to see how fees, dividends, and locked pools work."
      />
    );
  }

  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-6">
        <Suspense fallback={<LaunchFormSkeleton />}>
          <LaunchForm />
        </Suspense>
      </div>
    </div>
  );
}
