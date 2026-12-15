import type { Metadata } from 'next';
import { PortfolioView } from '@/components/portfolio/PortfolioView';

export const metadata: Metadata = {
  title: 'Portfolio · Dividends, Referrals & Prizes',
  description:
    'Manage your Kinetiq Elysium token holdings, claim hard-asset dividends, withdraw referral fees, and collect Daily Arena prizes.',
};

export default function PortfolioPage() {
  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-6">
        <PortfolioView />
      </div>
    </div>
  );
}
