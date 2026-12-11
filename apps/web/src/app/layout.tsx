import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/Providers';
import { AppShell } from '@/components/layout/AppShell';
import { bricolage, instrumentSerif, jakarta, jetbrains } from './fonts';
import './globals.css';

const SITE_URL = 'https://pourmarkets.xyz';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#F7F5F0',
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: 'POUR',
  title: {
    default: 'POUR — Hard-Asset Token Markets on Elysium',
    template: '%s · POUR',
  },
  description:
    'Launch tokens backed by real assets on Kinetiq Elysium. Zero launch fee, locked Uniswap V4 pools, SpaceX & Gold dividends, and X-claimable creator vaults.',
  keywords: [
    'POUR',
    'pourmarkets.xyz',
    'Kinetiq Elysium',
    'Uniswap V4',
    'Hard Asset Dividends',
    'X Creator Vaults',
    'HYPE',
  ],
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: SITE_URL,
    siteName: 'POUR',
    title: 'POUR — Hard-Asset Token Markets on Elysium',
    description:
      'Launch tokens backed by real assets on Kinetiq Elysium. Zero launch fee, locked Uniswap V4 pools, and X-claimable creator vaults.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'POUR — Hard-Asset Token Markets on Elysium',
    description:
      'Launch tokens backed by real assets on Kinetiq Elysium. Zero launch fee, locked Uniswap V4 pools, and X-claimable creator vaults.',
  },
  icons: {
    icon: '/icon.svg',
  },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${instrumentSerif.variable} ${bricolage.variable} ${jakarta.variable} ${jetbrains.variable}`}
      suppressHydrationWarning
    >
      <body className="min-h-screen font-sans antialiased selection:bg-amber-300/40">
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
