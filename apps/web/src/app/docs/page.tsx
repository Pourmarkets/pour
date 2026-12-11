import type { Metadata } from 'next';
import { DocsView } from '@/components/docs/DocsView';

export const metadata: Metadata = {
  title: 'Docs',
  description:
    'Plain-English guide to launching tokens, hard-asset dividends, X Creator Vaults, Daily HYPE Buyback Arena, and Montra migrations on pourmarkets.xyz.',
};

export default function DocsPage() {
  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
      <DocsView />
    </div>
  );
}
