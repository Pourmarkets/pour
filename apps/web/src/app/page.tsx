import type { Metadata } from 'next';
import { HeroSection } from '@/components/home/HeroSection';
import { TokenDirectory } from '@/components/home/TokenDirectory';

export const metadata: Metadata = {
  title: 'Discover Launches · Liquid Gold Memes on Elysium',
  description:
    'Direct-to-Pool Uniswap V4 launches on Kinetiq Elysium paying Gold, Silver, and SpaceX dividends with X-claimable creator fee vaults.',
};

export default function HomePage() {
  return (
    <div className="mx-auto w-full max-w-7xl space-y-10 px-4 py-8 sm:px-6 lg:space-y-14 lg:px-8">
      <HeroSection />
      <TokenDirectory />
    </div>
  );
}
