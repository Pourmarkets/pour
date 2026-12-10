import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LaunchForm } from '@/components/launch/LaunchForm';

export const metadata: Metadata = {
  title: 'Launch Token — 0 HYPE',
  description:
    'Deploy a vanity 0x...901d token directly into a locked Uniswap V4 pool on Kinetiq Elysium for 0 HYPE.',
};

function LaunchFormSkeleton() {
  return (
    <div className="space-y-6" aria-label="Loading launch wizard">
      <div className="card-porcelain h-36 animate-pulse rounded-3xl p-6" />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="card-porcelain h-96 animate-pulse rounded-3xl lg:col-span-7" />
        <div className="card-porcelain h-80 animate-pulse rounded-3xl lg:col-span-5" />
      </div>
    </div>
  );
}

export default function LaunchPage() {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <Suspense fallback={<LaunchFormSkeleton />}>
        <LaunchForm />
      </Suspense>
    </div>
  );
}
