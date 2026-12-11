import type { Metadata } from 'next';
import { CtoVerifyFlow } from '@/components/cto/CtoVerifyFlow';

export const metadata: Metadata = {
  title: 'Migrate from Montra · Verified CTO',
  description:
    'Verify an original Montra token on-chain and relaunch on POUR with a Verified CTO badge and a 1.2x Day-1 Arena boost.',
};

export default function CtoPage() {
  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
      <CtoVerifyFlow />
    </div>
  );
}
