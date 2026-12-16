import type { Metadata } from 'next';
import { CtoVerifyFlow } from '@/components/cto/CtoVerifyFlow';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { getWebConfig } from '@/lib/config';

export const metadata: Metadata = {
  title: 'Migrate from Montra · Verified CTO',
  description:
    'Verify an original Montra token on-chain and relaunch on POUR with a Verified CTO badge and a 1.2x Day-1 Arena boost.',
};

export default function CtoPage() {
  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="Verified CTO"
        description="Montra CTO verification and relaunches open once Pour contracts deploy on Elysium."
      />
    );
  }

  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-6">
        <CtoVerifyFlow />
      </div>
    </div>
  );
}
