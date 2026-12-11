import type { Metadata } from 'next';
import { ClaimDirectory } from '@/components/claim/ClaimDirectory';

export const metadata: Metadata = {
  title: 'Claim Unclaimed X Creator Fees',
  description:
    'Verify any X handle via OAuth2 PKCE to claim escrowed creator fees on Kinetiq Elysium within the 60-day window.',
};

export default function ClaimPage() {
  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 py-8 sm:px-6 lg:px-8">
      <ClaimDirectory />
    </div>
  );
}
