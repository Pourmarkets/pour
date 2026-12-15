import type { ReactNode } from 'react';
import { Footer } from '@/components/layout/Footer';
import { Navbar } from '@/components/layout/Navbar';
import { ReferralBanner } from '@/components/layout/ReferralBanner';

export interface AppShellProps {
  readonly children: ReactNode;
}

/** Shared application shell composing fixed tone-aware navbar, referral banner, main canvas, and espresso footer. */
export function AppShell({ children }: AppShellProps) {
  return (
    <div className="foundry-surface flex min-h-screen flex-col overflow-x-clip">
      <Navbar />
      <div className="pt-[72px]">
        <ReferralBanner />
      </div>
      <main data-tone="paper" className="flex-1">
        {children}
      </main>
      <Footer />
    </div>
  );
}
