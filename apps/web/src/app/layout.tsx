import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { Providers } from '@/components/Providers';
import { AppShell } from '@/components/layout/AppShell';
import { PageTransitionProvider } from '@/components/motion/PageTransition';
import { SmoothScroll } from '@/components/motion/SmoothScroll';
import { CSP_NONCE_HEADER } from '@/lib/csp';
import { anybody, instrumentSans, jetbrains } from './fonts';
import './globals.css';

const SITE_URL = 'https://pourmarkets.xyz';
const SOCIAL_CARD_IMAGE = new URL('/brand/pour-og-1200x630.png', SITE_URL).toString();
const SOCIAL_CARD_ALT = 'POUR: Memes with something real inside.';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#ECE1CB',
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  alternates: {
    canonical: '/',
  },
  applicationName: 'POUR',
  title: {
    default: 'POUR · Hard-Asset Token Markets on Elysium',
    template: '%s · POUR',
  },
  description:
    'Launch tokens backed by real assets on Kinetiq Elysium. Zero launch fee, locked Uniswap V4 pools, Bitcoin & stock dividends, and X-claimable creator vaults.',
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
    title: 'POUR · Hard-Asset Token Markets on Elysium',
    description:
      'Launch tokens backed by real assets on Kinetiq Elysium. Zero launch fee, locked Uniswap V4 pools, and X-claimable creator vaults.',
    images: [
      {
        url: SOCIAL_CARD_IMAGE,
        width: 1200,
        height: 630,
        alt: SOCIAL_CARD_ALT,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    site: '@pourmarketsxyz',
    creator: '@pourmarketsxyz',
    title: 'POUR · Hard-Asset Token Markets on Elysium',
    description:
      'Launch tokens backed by real assets on Kinetiq Elysium. Zero launch fee, locked Uniswap V4 pools, and X-claimable creator vaults.',
    images: [
      {
        url: SOCIAL_CARD_IMAGE,
        alt: SOCIAL_CARD_ALT,
      },
    ],
  },
};

const THEME_INIT_SCRIPT =
  "try{var t=localStorage.getItem('pour:theme');var isDark=t==='dark';var root=document.documentElement;root.dataset.theme=isDark?'dark':'light';root.style.colorScheme=isDark?'dark':'light';if(isDark){root.classList.add('dark');}else{root.classList.remove('dark');}var c=isDark?'#17140F':'#ECE1CB';var ms=document.querySelectorAll('meta[name=\"theme-color\"]');for(var i=0;i<ms.length;i++){ms[i].setAttribute('content',c);}}catch(e){}";

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const nonce = (await headers()).get(CSP_NONCE_HEADER) ?? undefined;

  return (
    <html
      lang="en"
      data-theme="light"
      className={`${anybody.variable} ${instrumentSans.variable} ${jetbrains.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script nonce={nonce} suppressHydrationWarning>
          {THEME_INIT_SCRIPT}
        </script>
      </head>
      <body className="min-h-screen font-sans antialiased selection:bg-amber-300/40">
        <Providers>
          <SmoothScroll>
            <PageTransitionProvider>
              <AppShell>{children}</AppShell>
            </PageTransitionProvider>
          </SmoothScroll>
        </Providers>
      </body>
    </html>
  );
}
