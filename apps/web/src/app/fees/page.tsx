import type { Metadata } from 'next';
import { FeesSection } from '@/components/home/FeesSection';

export const metadata: Metadata = {
  title: 'Fees',
  description:
    'See where every drop of a Pour swap fee goes: creator choice, $POUR burn, referrer, treasury, and the Daily Arena pot.',
};

export default function FeesPage() {
  return (
    <div className="min-h-[70vh] bg-[var(--esp)]" data-tone="esp">
      <FeesSection headingAs="h1" />
    </div>
  );
}
