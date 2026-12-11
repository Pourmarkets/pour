'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { Menu, Moon, Plus, Sun, Wallet, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { useAccount, useChainId } from 'wagmi';
import { useTheme } from '@/components/ThemeProvider';
import { PourLogo } from '@/components/brand/PourLogo';
import { WalletModal } from '@/components/layout/WalletModal';
import { EditorialCollapse } from '@/components/motion/MotionPrimitives';
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig } from '@/lib/config';
import { shortenAddress } from '@/lib/format';

interface NavItem {
  readonly href: string;
  readonly label: string;
}

const NAV_ITEMS: readonly NavItem[] = [
  { href: '/', label: 'Explore' },
  { href: '/launch', label: 'Launch' },
  { href: '/portfolio', label: 'Portfolio' },
  { href: '/arena', label: 'Arena' },
  { href: '/claim', label: 'Claim X' },
  { href: '/docs', label: 'Docs' },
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

/** Compact 58px editorial navigation bar with Framer Motion active indicator, theme toggle, Launch CTA, and wallet modal. */
export function Navbar({ className = '' }: NavbarProps) {
  const pathname = usePathname() ?? '/';
  const drawerId = useId();
  const mounted = useMounted();
  const { theme, toggleTheme } = useTheme();
  const { address, isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const [mobileOpen, setMobileOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);

  const showConnected = mounted && isConnected && Boolean(address);
  const onSupportedChain = chainId === getWebConfig().chainId;

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [mobileOpen]);

  return (
    <>
      <header
        className={`sticky top-0 z-40 w-full border-b border-hairline bg-[var(--pour-surface)]/92 backdrop-blur-md transition-colors ${className}`.trim()}
      >
        <div className="mx-auto flex h-[58px] w-full max-w-[1360px] items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-6">
            <Link href="/" aria-label="POUR Home" className="shrink-0 rounded-lg">
              <PourLogo size={32} />
            </Link>

            <nav aria-label="Primary" className="hidden items-center gap-0.5 md:flex">
              {NAV_ITEMS.map((item) => {
                const active = isRouteActive(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`relative inline-flex items-center rounded-lg px-3 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors ${
                      active
                        ? 'text-ink'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="pour-nav-active-pill"
                        transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                        className="absolute inset-0 -z-10 rounded-lg border border-hairline bg-[var(--pour-surface-secondary)]"
                      />
                    )}
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
              className="relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-hairline bg-[var(--pour-surface)] text-ink-secondary transition-colors hover:border-[var(--pour-border-strong)] hover:text-ink"
            >
              <AnimatePresence mode="wait" initial={false}>
                {mounted && theme === 'dark' ? (
                  <motion.span
                    key="theme-sun"
                    initial={{ opacity: 0, rotate: -45, scale: 0.75 }}
                    animate={{ opacity: 1, rotate: 0, scale: 1 }}
                    exit={{ opacity: 0, rotate: 45, scale: 0.75 }}
                    transition={{ duration: 0.18, ease: 'easeOut' }}
                    className="inline-flex items-center justify-center"
                  >
                    <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                  </motion.span>
                ) : (
                  <motion.span
                    key="theme-moon"
                    initial={{ opacity: 0, rotate: 45, scale: 0.75 }}
                    animate={{ opacity: 1, rotate: 0, scale: 1 }}
                    exit={{ opacity: 0, rotate: -45, scale: 0.75 }}
                    transition={{ duration: 0.18, ease: 'easeOut' }}
                    className="inline-flex items-center justify-center"
                  >
                    <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                  </motion.span>
                )}
              </AnimatePresence>
            </button>

            <Link
              href="/launch"
              className="btn-molten hidden items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[13px] whitespace-nowrap sm:inline-flex"
            >
              <Plus className="h-3.5 w-3.5 stroke-[2.5]" aria-hidden="true" />
              <span>Launch</span>
            </Link>

            {showConnected && address ? (
              <button
                type="button"
                onClick={() => setWalletOpen(true)}
                className="btn-porcelain inline-flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 font-mono text-xs tabular-nums whitespace-nowrap"
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    onSupportedChain ? 'bg-[var(--pour-positive)]' : 'bg-[var(--pour-accent)]'
                  }`}
                  aria-hidden="true"
                />
                <span>{shortenAddress(address)}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setWalletOpen(true)}
                className="btn-editorial-primary inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs whitespace-nowrap"
              >
                <Wallet className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Connect</span>
              </button>
            )}

            <button
              type="button"
              aria-expanded={mobileOpen}
              aria-controls={drawerId}
              aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
              onClick={() => setMobileOpen((prev) => !prev)}
              className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-hairline bg-[var(--pour-surface)] text-ink transition-colors hover:bg-[var(--pour-surface-secondary)] md:hidden"
            >
              {mobileOpen ? (
                <X className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Menu className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <EditorialCollapse
          open={mobileOpen}
          id={drawerId}
          className="border-t border-hairline bg-[var(--pour-canvas)] md:hidden"
        >
          <div className="px-4 py-3">
            <nav aria-label="Mobile navigation" className="flex flex-col gap-1">
              {NAV_ITEMS.map((item) => {
                const active = isRouteActive(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setMobileOpen(false)}
                    className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      active
                        ? 'border border-hairline bg-[var(--pour-surface)] text-ink'
                        : 'text-ink-secondary hover:bg-[var(--pour-surface)]/70 hover:text-ink'
                    }`}
                  >
                    <span>{item.label}</span>
                    {active && (
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-[var(--pour-accent)]"
                        aria-hidden="true"
                      />
                    )}
                  </Link>
                );
              })}

              <Link
                href="/launch"
                onClick={() => setMobileOpen(false)}
                className="btn-molten mt-2 flex items-center justify-center gap-1.5 rounded-lg px-4 py-2.5 text-sm"
              >
                <Plus className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
                <span>Launch Token · 0 HYPE</span>
              </Link>
            </nav>
          </div>
        </EditorialCollapse>
      </header>

      <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
