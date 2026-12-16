import type { Metadata } from 'next';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { PortfolioView } from '@/components/portfolio/PortfolioView';
import { getWebConfig } from '@/lib/config';

export const metadata: Metadata = {
  title: 'Portfolio · Dividends, Referrals & Prizes',
  description:
    'Manage your Kinetiq Elysium token holdings, claim hard-asset dividends, withdraw referral fees, and collect Daily Arena prizes.',
};

export default function PortfolioPage() {
  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="Portfolio"
        description="Wallet holdings, hard-asset dividend claims, and referral payouts open once Pour contracts deploy on Elysium."
      />
    );
  }

  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-6">
        <PortfolioView />
      </div>
    </div>
  );
}
