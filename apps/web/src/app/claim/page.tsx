import type { Metadata } from 'next';
import { ClaimDirectory } from '@/components/claim/ClaimDirectory';

export const metadata: Metadata = {
  title: 'Claim Unclaimed X Creator Fees',
  description:
    'Sign in with X to verify your handle and claim creator fees on Kinetiq Elysium within the 60-day window.',
};

export default function ClaimPage() {
  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
      <ClaimDirectory />
    </div>
  );
}
