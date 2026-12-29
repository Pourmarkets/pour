'use client';

import { getBridgeSourceChain } from '@pour/shared';
import { Menu, Moon, Sun, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type CSSProperties, useCallback, useEffect, useId, useRef, useState } from 'react';
import { formatUnits } from 'viem';
import { useAccount, useBalance, useChainId, useDisconnect, useSwitchChain } from 'wagmi';
import { useTheme } from '@/components/ThemeProvider';
import { PourMark } from '@/components/brand/PourMark';
import { WalletModal, switchOrAddElysiumChain } from '@/components/layout/WalletModal';
import { EditorialCollapse } from '@/components/motion/MotionPrimitives';
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig, hasAlphaVaultsFactory } from '@/lib/config';

export type NavTone = 'paper' | 'gold' | 'esp';

interface NavItem {
  readonly href: string;
  readonly label: string;
}

const BASE_NAV_ITEMS: readonly NavItem[] = [
  { href: '/markets', label: 'Markets' },
  { href: '/swap', label: 'Swap' },
  { href: '/launch', label: 'Launch' },
  { href: '/arena', label: 'Arena' },
  { href: '/fees', label: 'Fees' },
  { href: '/docs', label: 'Docs' },
];

function isRouteActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function formatShortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function formatNativeBalance(
  value: bigint | undefined,
  decimals = 18,
  symbol = 'HYPE',
): string {
  if (value === undefined) return `0.00 ${symbol}`;
  const raw = Number.parseFloat(formatUnits(value, decimals));
  if (!Number.isFinite(raw)) return `0.00 ${symbol}`;
  return `${raw.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${symbol}`;
}

function isNavTone(value: string | undefined): value is NavTone {
  return value === 'paper' || value === 'gold' || value === 'esp';
}

export interface NavbarProps {
  readonly className?: string;
}

/** Fixed tone-adaptive navigation bar with liquid buttons, theme toggle, wallet modal, wrong-network pill, and account menu. */
export function Navbar({ className = '' }: NavbarProps) {
  const pathname = usePathname() ?? '/';
  const drawerId = useId();
  const navRef = useRef<HTMLElement | null>(null);
  const accountAreaRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const mounted = useMounted();
  const { theme, toggleTheme } = useTheme();
  const {
    address,
    isConnected,
    chainId: accountChainId,
    connector: activeConnector,
  } = useAccount();
  const fallbackChainId = useChainId();
  const { disconnect } = useDisconnect();
  const { switchChainAsync, isPending: isSwitching } = useSwitchChain();
  const webConfig = getWebConfig();
  const { chainId: targetChainId, appLive } = webConfig;
  const navItems: readonly NavItem[] = hasAlphaVaultsFactory(webConfig)
    ? [
        ...BASE_NAV_ITEMS.slice(0, 4),
        { href: '/vaults', label: 'Vaults' },
        ...BASE_NAV_ITEMS.slice(4),
      ]
    : BASE_NAV_ITEMS;

  const chainId = accountChainId ?? fallbackChainId;
  const activeBridgeChain =
    chainId !== targetChainId && isRouteActive(pathname, '/swap')
      ? getBridgeSourceChain(chainId)
      : null;

  const { data: balanceData } = useBalance({
    address,
    chainId: activeBridgeChain?.id ?? targetChainId,
    query: {
      enabled: appLive && mounted && isConnected && Boolean(address),
    },
  });

  const [tone, setTone] = useState<NavTone>('paper');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [switchingLocal, setSwitchingLocal] = useState(false);

  const showConnected = appLive && mounted && isConnected && Boolean(address);
  const onSupportedChain = chainId === targetChainId || Boolean(activeBridgeChain);
  const isWrongNetwork = appLive && showConnected && !onSupportedChain;
  const switching = isSwitching || switchingLocal;

  const updateTone = useCallback((): void => {
    if (typeof document === 'undefined') return;
    const navEl = navRef.current;
    const sections = document.querySelectorAll<HTMLElement>('[data-tone]');
    const probeY = 40;
    let nextTone: NavTone = 'paper';

    for (const section of sections) {
      if (section === navEl || section.tagName === 'SPAN') continue;
      const rect = section.getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0) continue;
      if (rect.top <= probeY && rect.bottom > probeY) {
        const candidate = section.dataset.tone;
        if (isNavTone(candidate)) {
          nextTone = candidate;
        }
      }
    }

    setTone(nextTone);
  }, []);

  useEffect(() => {
    updateTone();
    window.addEventListener('scroll', updateTone, { passive: true });
    window.addEventListener('resize', updateTone, { passive: true });
    return () => {
      window.removeEventListener('scroll', updateTone);
      window.removeEventListener('resize', updateTone);
    };
  }, [pathname, updateTone]);

  useEffect(() => {
    if (!mobileOpen && !menuOpen) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setMobileOpen(false);
        setMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [mobileOpen, menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target;
      if (accountAreaRef.current && target instanceof Node && !accountAreaRef.current.contains(target)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('click', handlePointerDown);
    return () => {
      document.removeEventListener('click', handlePointerDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!showConnected || isWrongNetwork) {
      setMenuOpen(false);
    }
  }, [showConnected, isWrongNetwork]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  async function handleSwitchNetwork(): Promise<void> {
    if (switching) return;
    setSwitchingLocal(true);
    try {
      await switchOrAddElysiumChain({ switchChainAsync, activeConnector });
    } finally {
      setSwitchingLocal(false);
    }
  }

  async function handleCopyAddress(): Promise<void> {
    if (!address) return;
    try {
      await navigator.clipboard?.writeText(address);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
      }, 1200);
    } catch {
      // Ignore clipboard permission failures.
    }
  }

  const faceCutout = tone === 'gold' ? '#F0A81C' : tone === 'esp' ? '#12100E' : 'var(--paper)';

  return (
    <>
      <header
        ref={navRef}
        data-tone={tone}
        style={{ '--fc': faceCutout } as CSSProperties}
        className={`pour-nav ${className}`.trim()}
      >
        <div className="pour-nav-inner">
          <Link href="/" prefetch={true} aria-label="Pour home" className="pour-brand">
            <PourMark size={32} variant="monochrome" decorative />
            <span>pour</span>
          </Link>

          <nav aria-label="Primary" className="pour-nav-links">
            {navItems.map((item) => {
              const active = isRouteActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={true}
                  aria-current={active ? 'page' : undefined}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div ref={accountAreaRef} className="pour-nav-right">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
              className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-current/25 bg-transparent text-current transition-colors hover:border-current"
            >
              {mounted && theme === 'dark' ? (
                <Sun className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            <Link href="/launch" prefetch={true} className="pour-btn pour-btn-sm pour-nav-launch">
              Launch a token
            </Link>

            {!appLive ? (
              <Link
                href="/launch"
                data-testid="wallet-opening-soon"
                className="pour-btn pour-btn-solid pour-btn-sm"
              >
                <span>Opening soon</span>
              </Link>
            ) : isWrongNetwork ? (
              <button
                type="button"
                disabled={switching}
                onClick={() => {
                  void handleSwitchNetwork();
                }}
                className="pour-btn pour-btn-solid pour-btn-sm pour-btn-wrong"
              >
                <span>Wrong network</span>
              </button>
            ) : showConnected && address ? (
              <>
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((prev) => !prev)}
                  className="pour-btn pour-btn-solid pour-btn-sm gap-2"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full bg-[#3DBE7A]"
                    aria-hidden="true"
                  />
                  <span className="font-mono text-[13px] font-semibold tabular-nums">
                    {formatShortAddress(address)}
                  </span>
                </button>

                {menuOpen && (
                  <div className="pour-amenu" role="menu" aria-label="Wallet">
                    <div className="pour-amenu-head">
                      <span className="pour-amenu-avatar" aria-hidden="true" />
                      <span className="min-w-0">
                        <b className="block font-mono text-[14px] font-semibold text-[var(--ink)]">
                          {formatShortAddress(address)}
                        </b>
                        <small className="block truncate text-[12px] text-[var(--ink2)]">
                          {activeConnector?.name ?? 'Browser Wallet'}
                        </small>
                      </span>
                    </div>

                    <div className="pour-amenu-row">
                      <span>Network</span>
                      <b className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink)]">
                        <span
                          className="h-[7px] w-[7px] rounded-full bg-[#3DBE7A]"
                          aria-hidden="true"
                        />
                        <span>{activeBridgeChain?.name ?? 'Elysium'}</span>
                      </b>
                    </div>

                    <div className="pour-amenu-row">
                      <span>Balance</span>
                      <span className="font-mono text-[13px] font-semibold tabular-nums text-[var(--ink)]">
                        {formatNativeBalance(
                          balanceData?.value,
                          balanceData?.decimals,
                          activeBridgeChain?.nativeSymbol ?? 'HYPE',
                        )}
                      </span>
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        void handleCopyAddress();
                      }}
                      className="pour-amenu-action"
                    >
                      {copied ? 'Copied' : 'Copy address'}
                    </button>

                    <Link
                      href="/portfolio"
                      prefetch={true}
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="pour-amenu-action"
                    >
                      My tokens and dividends
                    </Link>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        disconnect();
                      }}
                      className="pour-amenu-action pour-amenu-out"
                    >
                      Disconnect
                    </button>
                  </div>
                )}
              </>
            ) : (
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={() => setWalletOpen(true)}
                className="pour-btn pour-btn-solid pour-btn-sm"
              >
                <span>Connect wallet</span>
              </button>
            )}

            <button
              type="button"
              aria-expanded={mobileOpen}
              aria-controls={drawerId}
              aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
              onClick={() => setMobileOpen((prev) => !prev)}
              className="pour-nav-mobile-btn"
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
          className="border-t border-current/15 bg-[var(--paper)] text-[var(--ink)]"
        >
          <div className="px-4 py-4">
            <nav aria-label="Mobile navigation" className="flex flex-col gap-1.5">
              {navItems.map((item) => {
                const active = isRouteActive(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setMobileOpen(false)}
                    className={`flex items-center justify-between rounded-xl px-3 py-2.5 text-[15px] font-semibold no-underline transition-colors ${
                      active
                        ? 'bg-[var(--sand)] text-[var(--ink)]'
                        : 'text-[var(--ink2)] hover:bg-[var(--sand)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <span>{item.label}</span>
                  </Link>
                );
              })}

              <Link
                href="/launch"
                onClick={() => setMobileOpen(false)}
                className="pour-btn pour-btn-solid pour-btn-sm mt-2 w-full"
              >
                Launch a token
              </Link>
            </nav>
          </div>
        </EditorialCollapse>
      </header>

      {isWrongNetwork && (
        <div className="pour-wbar" role="status">
          <span>Your wallet is on another network</span>
          <button
            type="button"
            disabled={switching}
            onClick={() => {
              void handleSwitchNetwork();
            }}
          >
            {switching ? 'Check your wallet…' : 'Switch to Elysium'}
          </button>
        </div>
      )}

      {appLive && <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />}
    </>
  );
}
