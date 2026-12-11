'use client';

import { ArrowRightLeft, ExternalLink, LogOut, PieChart, ShieldCheck, Wallet, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { useAccount, useChainId, useConnect, useDisconnect, useSwitchChain } from 'wagmi';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig } from '@/lib/config';
import {
  buildAddElysiumChainParams,
  getMobileWalletDeepLinks,
  hasInjectedEthereum,
  isMobileUserAgent,
} from '@/lib/mobileWallet';

export interface WalletModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

interface Eip1193Provider {
  request: (args: { method: string; params?: readonly unknown[] }) => Promise<unknown>;
}

function getInjectedProvider(): Eip1193Provider | null {
  if (!hasInjectedEthereum()) return null;
  const candidate = (window as Window & { ethereum?: unknown }).ethereum;
  if (
    typeof candidate === 'object' &&
    candidate !== null &&
    'request' in candidate &&
    typeof (candidate as { request: unknown }).request === 'function'
  ) {
    return candidate as Eip1193Provider;
  }
  return null;
}

function isUserRejectedError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return 'code' in error && (error as { code?: unknown }).code === 4001;
}

/** Accessible theme-adaptive wallet modal supporting injected browsers, mobile deep-links, and Elysium switching. */
export function WalletModal({ open, onClose }: WalletModalProps) {
  const titleId = useId();
  const mounted = useMounted();
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { connectors, connectAsync, isPending: isConnecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChainAsync, isPending: isSwitching } = useSwitchChain();
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setFeedback(null);
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const webConfig = getWebConfig();
  const currentUrl =
    mounted && typeof window !== 'undefined' ? window.location.href : webConfig.siteUrl;
  const mobileLinks = getMobileWalletDeepLinks(currentUrl);
  const isMobile =
    mounted && typeof navigator !== 'undefined' ? isMobileUserAgent(navigator.userAgent) : false;
  const injectedConnector =
    connectors.find((connector) => connector.type === 'injected' || connector.id === 'injected') ??
    connectors[0];

  const showConnected = mounted && isConnected && Boolean(address);
  const isElysiumMainnet = chainId === 99901;
  const isElysiumTestnet = chainId === 99801;

  function handleClose(): void {
    setFeedback(null);
    onClose();
  }

  async function handleConnectBrowser(): Promise<void> {
    setFeedback(null);
    if (!hasInjectedEthereum() || !injectedConnector) {
      setFeedback(
        'No browser wallet extension detected. Install MetaMask or Rabby, or use a mobile wallet below.',
      );
      return;
    }

    try {
      await connectAsync({ connector: injectedConnector });
    } catch (error) {
      setFeedback(
        error instanceof Error ? error.message : 'Unable to connect your browser wallet.',
      );
    }
  }

  async function handleSwitchToElysium(): Promise<void> {
    setFeedback(null);
    try {
      await switchChainAsync({ chainId: 99901 });
    } catch (error) {
      if (isUserRejectedError(error)) {
        setFeedback('Network switch was cancelled in your wallet.');
        return;
      }

      const provider = getInjectedProvider();
      if (provider) {
        try {
          const rpcOverride = webConfig.chainId === 99901 ? webConfig.rpcUrl : undefined;
          await provider.request({
            method: 'wallet_addEthereumChain',
            params: [buildAddElysiumChainParams(99901, rpcOverride)],
          });
          return;
        } catch (addError) {
          setFeedback(
            addError instanceof Error
              ? addError.message
              : 'Could not add Kinetiq Elysium (99901) to your wallet.',
          );
          return;
        }
      }

      setFeedback(
        error instanceof Error ? error.message : 'Unable to switch to Kinetiq Elysium (99901).',
      );
    }
  }

  return (
    <div
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          handleClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="card-porcelain relative w-full max-w-md rounded-2xl p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-hairline pb-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-secondary">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--pour-accent)]" aria-hidden="true" />
              <span>Kinetiq Elysium · 99901</span>
            </div>
            <h2
              id={titleId}
              className="font-serif-editorial text-2xl text-ink"
            >
              {showConnected ? 'Wallet Connected' : 'Connect Wallet'}
            </h2>
          </div>

          <button
            type="button"
            onClick={handleClose}
            aria-label="Close wallet modal"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-hairline bg-[var(--pour-surface)] text-ink-secondary transition-colors hover:bg-[var(--pour-surface-secondary)] hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {feedback && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs font-medium text-ink"
          >
            {feedback}
          </div>
        )}

        {showConnected && address ? (
          <div className="mt-5 space-y-3.5">
            <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)] p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2 text-xs text-ink-secondary">
                <span>Active Account</span>
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-ink">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      isElysiumMainnet
                        ? 'bg-[var(--pour-positive)]'
                        : isElysiumTestnet
                          ? 'bg-[var(--pour-accent)]'
                          : 'bg-[var(--pour-negative)]'
                    }`}
                    aria-hidden="true"
                  />
                  {isElysiumMainnet
                    ? 'Elysium (99901)'
                    : isElysiumTestnet
                      ? 'Testnet (99801)'
                      : `Chain ${chainId}`}
                </span>
              </div>

              <CopyAddress address={address} truncate={false} className="w-full justify-between" />
            </div>

            {!isElysiumMainnet && (
              <button
                type="button"
                disabled={isSwitching}
                onClick={() => {
                  void handleSwitchToElysium();
                }}
                className="btn-molten flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
                <span>{isSwitching ? 'Switching Network...' : 'Switch to Elysium (99901)'}</span>
              </button>
            )}

            {isElysiumMainnet && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-[var(--pour-positive)]">
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Connected to Kinetiq Elysium.</span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <Link
                href="/portfolio"
                onClick={handleClose}
                className="btn-porcelain inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs"
              >
                <PieChart className="h-3.5 w-3.5" aria-hidden="true" />
                <span>View Portfolio</span>
              </Link>

              <button
                type="button"
                onClick={() => {
                  setFeedback(null);
                  disconnect();
                }}
                className="btn-porcelain inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs"
              >
                <LogOut className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />
                <span>Disconnect</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-5 space-y-5">
            <button
              type="button"
              disabled={isConnecting}
              onClick={() => {
                void handleConnectBrowser();
              }}
              className="btn-molten flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Wallet className="h-4 w-4" aria-hidden="true" />
              <span>{isConnecting ? 'Connecting...' : 'Connect Browser Wallet'}</span>
            </button>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs text-ink-secondary">
                <span>Mobile Wallets</span>
                {isMobile && (
                  <span className="font-mono text-[10px] font-medium text-[var(--pour-accent)]">
                    Mobile detected
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                {mobileLinks.map((wallet) => (
                  <a
                    key={wallet.id}
                    href={wallet.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-porcelain flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs"
                  >
                    <span className="truncate font-medium text-ink">{wallet.name}</span>
                    <ExternalLink className="h-3 w-3 shrink-0 text-ink-muted" aria-hidden="true" />
                  </a>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
