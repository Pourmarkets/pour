import type { Metadata } from 'next';
import { Suspense } from 'react';
import { CtoHubView } from '@/components/cto/CtoHubView';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { getWebConfig } from '@/lib/config';

export const metadata: Metadata = {
  title: 'Community Takeover · CTO Hub',
  description:
    'Apply for a native POUR community takeover or verify an original Montra token on-chain to relaunch on POUR with a 1.2x Day-1 Arena boost.',
};

export default function CtoPage() {
  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="Verified CTO"
        description="Native POUR CTO applications and Montra CTO verification open once Pour contracts deploy on Elysium."
      />
    );
  }

  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-6">
        <Suspense
          fallback={
            <div className="pour-ph">
              <h1>Native POUR Community Takeover</h1>
            </div>
          }
        >
          <CtoHubView />
        </Suspense>
      </div>
    </div>
  );
}
