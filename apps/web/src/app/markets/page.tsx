import type { Metadata } from 'next';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { MarketsDirectory } from '@/components/markets/MarketsDirectory';
import { getWebConfig } from '@/lib/config';

export const metadata: Metadata = {
  title: 'Markets · Live Tokens on Pour',
  description:
    'Every token launched on Pour, updating as trades land. Trade or claim what is inside.',
};

export default function MarketsPage() {
  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="Markets"
        description="Live token markets open once Pour contracts deploy on Elysium. Browse the overview on home or read the docs."
      />
    );
  }

  return <MarketsDirectory />;
}
