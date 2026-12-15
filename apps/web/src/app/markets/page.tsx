import type { Metadata } from 'next';
import { MarketsDirectory } from '@/components/markets/MarketsDirectory';

export const metadata: Metadata = {
  title: 'Markets · Live Tokens on Pour',
  description:
    'Every token launched on Pour, updating as trades land. Trade or claim what is inside.',
};

export default function MarketsPage() {
  return <MarketsDirectory />;
}
