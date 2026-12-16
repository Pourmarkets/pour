import type { Metadata } from 'next';
import { ArenaView } from '@/components/arena/ArenaView';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { getWebConfig } from '@/lib/config';

export const metadata: Metadata = {
  title: 'Daily HYPE Buyback Arena',
  description:
    'Compete in the daily 24-hour HYPE buyback leaderboard with automated on-chain settlement and Top-5 referrer HYPE prizes.',
};

export default function ArenaPage() {
  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="Daily Arena"
        description="Daily HYPE buyback leaderboards and prizes open once Pour contracts deploy on Elysium."
      />
    );
  }

  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-6">
        <ArenaView />
      </div>
    </div>
  );
}
