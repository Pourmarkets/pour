import type { Metadata } from 'next';
import { ArenaView } from '@/components/arena/ArenaView';

export const metadata: Metadata = {
  title: 'Daily HYPE Buyback Arena',
  description:
    'Compete in the daily 24-hour HYPE buyback leaderboard with automated on-chain settlement and Top-5 referrer HYPE prizes.',
};

export default function ArenaPage() {
  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
      <ArenaView />
    </div>
  );
}
