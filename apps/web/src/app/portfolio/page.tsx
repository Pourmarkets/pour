import type { Metadata } from 'next';
import { PortfolioView } from '@/components/portfolio/PortfolioView';

export const metadata: Metadata = {
  title: 'Portfolio · Dividends, Referrals & Prizes',
  description:
    'Manage your Kinetiq Elysium token holdings, claim hard-asset dividends, withdraw referral fees, and collect Daily Arena prizes.',
};

export default function PortfolioPage() {
  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
      <PortfolioView />
    </div>
  );
}
