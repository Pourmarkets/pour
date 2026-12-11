import type { Metadata } from 'next';
import { CtoVerifyFlow } from '@/components/cto/CtoVerifyFlow';

export const metadata: Metadata = {
  title: 'Verified Montra CTO Migrate',
  description:
    'Verify Montra origin provenance on-chain and launch a Verified CTO token on POUR with a 1.2x Day-1 Arena ranking boost.',
};

export default function CtoPage() {
  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 py-8 sm:px-6 lg:px-8">
      <CtoVerifyFlow />
    </div>
  );
}
