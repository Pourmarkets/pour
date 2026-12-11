import type { Metadata } from 'next';
import { HeroSection } from '@/components/home/HeroSection';
import { TokenDirectory } from '@/components/home/TokenDirectory';

export const metadata: Metadata = {
  title: 'Explore Markets · Hard-Asset Tokens on Elysium',
  description:
    'Launch and trade tokens backed by real assets on Kinetiq Elysium. Zero launch fee, permanently locked Uniswap V4 liquidity, and X creator fee vaults.',
};

export default function HomePage() {
  return (
    <div className="mx-auto w-full max-w-[1360px] space-y-8 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
      <HeroSection />
      <TokenDirectory />
    </div>
  );
}
