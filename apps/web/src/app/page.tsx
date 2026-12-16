import type { Metadata } from 'next';
import { FeesSection } from '@/components/home/FeesSection';
import { HeroSection } from '@/components/home/HeroSection';
import { HomeArenaSection } from '@/components/home/HomeArenaSection';
import { PickWhatsInsideSection } from '@/components/home/PickWhatsInsideSection';
import { PouringNowSection } from '@/components/home/PouringNowSection';
import { StepsSection } from '@/components/home/StepsSection';

export const metadata: Metadata = {
  title: 'POUR · Memes with something real inside',
  description:
    'Launch a token on Elysium in one transaction. Its trading fees can pay holders in bitcoin, ether or stocks. No launch fee, and the liquidity is locked for good.',
};

export default function HomePage() {
  return (
    <div className="pour-home">
      <HeroSection />
      <PickWhatsInsideSection />
      <StepsSection />
      <FeesSection />
      <PouringNowSection />
      <HomeArenaSection />
    </div>
  );
}
