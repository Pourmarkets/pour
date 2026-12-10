'use client';

import { ArrowRightLeft, ExternalLink, LogOut, ShieldCheck, Wallet, X } from 'lucide-react';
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

/** Accessible light-porcelain wallet modal supporting injected browsers, mobile deep-links, and Elysium network switching. */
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
        'No browser wallet extension detected. Install MetaMask or Rabby, or tap a mobile wallet below.',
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141210]/35 p-4 backdrop-blur-xs"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="card-porcelain relative w-full max-w-md rounded-3xl p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#EAE2D6] pb-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#EAE2D6] bg-[#F4EFE6] px-2.5 py-0.5 text-[11px] font-semibold text-[#6B655D]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]" aria-hidden="true" />
              <span>Kinetiq Elysium · 99901</span>
            </div>
            <h2
              id={titleId}
              className="font-display text-xl font-extrabold tracking-tight text-[#141210]"
            >
              {showConnected ? 'Wallet Connected' : 'Connect Wallet'}
            </h2>
          </div>

          <button
            type="button"
            onClick={handleClose}
            aria-label="Close wallet modal"
            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#EAE2D6] bg-white text-[#6B655D] transition-colors hover:bg-[#FAF7F2] hover:text-[#141210]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {feedback && (
          <div
            role="alert"
            className="mt-4 rounded-2xl border border-[#B45309]/25 bg-[#FEF3C7] px-3.5 py-2.5 text-xs font-medium text-[#92400E]"
          >
            {feedback}
          </div>
        )}

        {showConnected && address ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-2xl border border-[#EAE2D6] bg-[#F4EFE6] p-4">
              <div className="mb-2 flex items-center justify-between gap-2 text-xs font-semibold text-[#6B655D]">
                <span>Active Account</span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    isElysiumMainnet
                      ? 'border-[#047857]/20 bg-[#D1FAE5] text-[#047857]'
                      : isElysiumTestnet
                        ? 'border-[#B45309]/20 bg-[#FEF3C7] text-[#B45309]'
                        : 'border-[#C2410C]/20 bg-[#FFEDD5] text-[#C2410C]'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      isElysiumMainnet
                        ? 'bg-[#059669]'
                        : isElysiumTestnet
                          ? 'bg-[#D97706]'
                          : 'bg-[#EA580C]'
                    }`}
                    aria-hidden="true"
                  />
                  {isElysiumMainnet
                    ? 'Elysium (99901)'
                    : isElysiumTestnet
                      ? 'Elysium Testnet (99801)'
                      : `Wrong Network (${chainId})`}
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
                className="btn-molten flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
                <span>{isSwitching ? 'Switching Network...' : 'Switch to Elysium (99901)'}</span>
              </button>
            )}

            {isElysiumMainnet && (
              <div className="flex items-center gap-2 rounded-2xl border border-[#047857]/20 bg-[#ECFDF5] px-4 py-2.5 text-xs font-semibold text-[#047857]">
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Ready for 0 HYPE launches &amp; 1-click hard-asset zaps on Elysium.</span>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                setFeedback(null);
                disconnect();
              }}
              className="btn-porcelain flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm"
            >
              <LogOut className="h-4 w-4 text-[#6B655D]" aria-hidden="true" />
              <span>Disconnect</span>
            </button>
          </div>
        ) : (
          <div className="mt-5 space-y-5">
            <button
              type="button"
              disabled={isConnecting}
              onClick={() => {
                void handleConnectBrowser();
              }}
              className="btn-molten flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-4 py-3.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Wallet className="h-4 w-4" aria-hidden="true" />
              <span>{isConnecting ? 'Connecting...' : 'Connect Browser Wallet'}</span>
            </button>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs font-semibold text-[#6B655D]">
                <span>Mobile 1-Tap Deep-Links</span>
                {isMobile && (
                  <span className="rounded-full bg-[#FEF3C7] px-2 py-0.5 text-[10px] font-semibold text-[#B45309]">
                    Mobile Detected
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {mobileLinks.map((wallet) => (
                  <a
                    key={wallet.id}
                    href={wallet.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-porcelain flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-xs"
                  >
                    <span className="truncate font-semibold text-[#141210]">{wallet.name}</span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[#6B655D]" aria-hidden="true" />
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
