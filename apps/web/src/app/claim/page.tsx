import type { Metadata } from 'next';
import { ClaimDirectory } from '@/components/claim/ClaimDirectory';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { getWebConfig } from '@/lib/config';

export const metadata: Metadata = {
  title: 'Claim Unclaimed X Creator Fees',
  description:
    'Sign in with X to verify your handle and claim creator fees on Kinetiq Elysium within the 60-day window.',
};

export default function ClaimPage() {
  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="X Creator Claims"
        description="X handle verification and creator fee claims open once Pour contracts deploy on Elysium."
      />
    );
  }

  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-6">
        <ClaimDirectory />
      </div>
    </div>
  );
}
