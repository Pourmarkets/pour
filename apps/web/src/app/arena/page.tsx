import type { Metadata } from 'next';
import { ArenaView } from '@/components/arena/ArenaView';

export const metadata: Metadata = {
  title: 'Daily HYPE Buyback Arena',
  description:
    'Compete in the 24-hour UTC King-of-the-Hill HYPE buyback war with 15-minute permissionless challenge resolution and Top-5 referrer HYPE prizes.',
};

export default function ArenaPage() {
  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 py-8 sm:px-6 lg:px-8">
      <ArenaView />
    </div>
  );
}
