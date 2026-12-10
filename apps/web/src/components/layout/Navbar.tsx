'use client';

import { Menu, Wallet, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useId, useState } from 'react';
import { useAccount, useChainId } from 'wagmi';
import { PourLogo } from '@/components/brand/PourLogo';
import { WalletModal } from '@/components/layout/WalletModal';
import { useMounted } from '@/hooks/useMounted';
import { shortenAddress } from '@/lib/format';

interface NavItem {
  readonly href: string;
  readonly label: string;
}

const NAV_ITEMS: readonly NavItem[] = [
  { href: '/', label: 'Explore' },
  { href: '/arena', label: 'Daily War' },
  { href: '/claim', label: 'Claim X Fees' },
  { href: '/cto', label: 'Montra CTO' },
];

function isRouteActive(pathname: string, href: string): boolean {
  if (href === '/') {
    return pathname === '/';
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export interface NavbarProps {
  readonly className?: string;
}

/** Sticky Pure Porcelain navigation bar with route highlights, Launch CTA, wallet pill, and 390px mobile drawer. */
export function Navbar({ className = '' }: NavbarProps) {
  const pathname = usePathname() ?? '/';
  const drawerId = useId();
  const mounted = useMounted();
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);

  const showConnected = mounted && isConnected && Boolean(address);
  const onSupportedChain = chainId === 99901 || chainId === 99801;

  return (
    <>
      <header
        className={`sticky top-0 z-40 w-full border-b border-[#EAE2D6] bg-white/95 backdrop-blur-md ${className}`.trim()}
      >
        <div className="mx-auto flex h-16 w-full max-w-7xl items-center justify-between gap-2 px-4 sm:gap-4 sm:px-6 lg:px-8">
          <Link href="/" aria-label="POUR Home" className="shrink-0 rounded-xl">
            <PourLogo />
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-1 md:flex">
            {NAV_ITEMS.map((item) => {
              const active = isRouteActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold whitespace-nowrap transition-colors ${
                    active
                      ? 'border border-[#EAE2D6] bg-[#F4EFE6] text-[#141210]'
                      : 'border border-transparent text-[#6B655D] hover:bg-[#FAF7F2] hover:text-[#141210]'
                  }`}
                >
                  {active && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]" aria-hidden="true" />
                  )}
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <Link
              href="/launch"
              className="btn-molten hidden items-center rounded-xl px-4 py-2 text-sm whitespace-nowrap sm:inline-flex"
            >
              Launch — 0 HYPE
            </Link>

            {showConnected && address ? (
              <button
                type="button"
                onClick={() => setWalletOpen(true)}
                className="btn-porcelain inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-xl px-3 py-2 font-mono text-xs tabular-nums whitespace-nowrap sm:px-3.5 sm:text-sm"
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    onSupportedChain ? 'bg-[#059669]' : 'bg-[#F59E0B]'
                  }`}
                  aria-hidden="true"
                />
                <span>{shortenAddress(address)}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setWalletOpen(true)}
                className="btn-porcelain inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold whitespace-nowrap sm:px-4 sm:text-sm"
              >
                <Wallet className="h-3.5 w-3.5 shrink-0 text-[#B45309]" aria-hidden="true" />
                <span>Connect Wallet</span>
              </button>
            )}

            <button
              type="button"
              aria-expanded={mobileOpen}
              aria-controls={drawerId}
              aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
              onClick={() => setMobileOpen((prev) => !prev)}
              className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#EAE2D6] bg-white text-[#141210] transition-colors hover:bg-[#FAF7F2] md:hidden"
            >
              {mobileOpen ? (
                <X className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Menu className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {mobileOpen && (
          <div
            id={drawerId}
            className="border-t border-[#EAE2D6] bg-[#FAF7F2] px-4 py-3 md:hidden"
          >
            <nav aria-label="Mobile navigation" className="flex flex-col gap-1.5">
              {NAV_ITEMS.map((item) => {
                const active = isRouteActive(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setMobileOpen(false)}
                    className={`flex items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-semibold transition-colors ${
                      active
                        ? 'border border-[#EAE2D6] bg-white text-[#141210]'
                        : 'text-[#6B655D] hover:bg-white/70 hover:text-[#141210]'
                    }`}
                  >
                    <span>{item.label}</span>
                    {active && (
                      <span className="h-2 w-2 rounded-full bg-[#F59E0B]" aria-hidden="true" />
                    )}
                  </Link>
                );
              })}

              <Link
                href="/launch"
                onClick={() => setMobileOpen(false)}
                className="btn-molten mt-1.5 flex items-center justify-center rounded-xl px-4 py-2.5 text-sm"
              >
                Launch — 0 HYPE
              </Link>
            </nav>
          </div>
        )}
      </header>

      <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
