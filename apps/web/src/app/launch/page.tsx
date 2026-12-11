import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LaunchForm } from '@/components/launch/LaunchForm';

export const metadata: Metadata = {
  title: 'Launch a Token · 0 HYPE',
  description:
    'Launch a vanity 0x...901d token directly into a permanently locked Uniswap V4 pool on Kinetiq Elysium with zero launch fee.',
};

function LaunchFormSkeleton() {
  return (
    <div className="space-y-6" aria-label="Loading launch wizard">
      <div className="card-porcelain h-36 animate-pulse rounded-2xl p-6" />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="card-porcelain h-96 animate-pulse rounded-2xl lg:col-span-7" />
        <div className="card-porcelain h-72 animate-pulse rounded-2xl lg:col-span-5" />
      </div>
    </div>
  );
}

export default function LaunchPage() {
  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
      <Suspense fallback={<LaunchFormSkeleton />}>
        <LaunchForm />
      </Suspense>
    </div>
  );
}
