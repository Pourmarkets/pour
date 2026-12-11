'use client';

import { ArrowRightLeft, ExternalLink, LogOut, PieChart, ShieldCheck, Wallet, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  type Connector,
  useAccount,
  useChainId,
  useConnect,
  useDisconnect,
  useSwitchChain,
} from 'wagmi';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig } from '@/lib/config';
import {
  buildAddElysiumChainParams,
  getMobileWalletDeepLinks,
  hasInjectedEthereum,
  hasMetaMaskEthereum,
  isMobileUserAgent,
} from '@/lib/mobileWallet';

export interface WalletModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

interface Eip1193Provider {
  request: (args: { method: string; params?: readonly unknown[] }) => Promise<unknown>;
}

const METAMASK_DOWNLOAD_URL = 'https://metamask.io/download/';

function isEip1193Provider(candidate: unknown): candidate is Eip1193Provider {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    'request' in candidate &&
    typeof (candidate as { request: unknown }).request === 'function'
  );
}

function getInjectedProvider(): Eip1193Provider | null {
  if (!hasInjectedEthereum()) return null;
  const candidate = (window as Window & { ethereum?: unknown }).ethereum;
  return isEip1193Provider(candidate) ? candidate : null;
}

function getErrorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('code' in error && typeof (error as { code?: unknown }).code === 'number') {
    return (error as { code: number }).code;
  }
  if ('cause' in error) {
    return getErrorCode((error as { cause?: unknown }).cause);
  }
  return undefined;
}

function isUserRejectedError(error: unknown): boolean {
  if (getErrorCode(error) === 4001) return true;
  if (error instanceof Error && error.name === 'UserRejectedRequestError') return true;
  return false;
}

function isAlreadyConnectedError(error: unknown): boolean {
  return error instanceof Error && error.name === 'ConnectorAlreadyConnectedError';
}

function formatWalletError(error: unknown, fallback: string): string {
  if (isUserRejectedError(error)) {
    return 'Connection request was cancelled in your wallet.';
  }
  if (getErrorCode(error) === -32002) {
    return 'A connection request is already open in your wallet extension — click its icon in your browser toolbar to approve it.';
  }
  if (typeof error === 'object' && error !== null && 'shortMessage' in error) {
    const shortMessage = (error as { shortMessage?: unknown }).shortMessage;
    if (typeof shortMessage === 'string' && shortMessage.trim().length > 0) {
      return shortMessage.trim();
    }
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.split('\n')[0] ?? fallback;
  }
  return fallback;
}

function isSafeIconUrl(icon: string | undefined): icon is string {
  if (!icon) return false;
  const trimmed = icon.trim();
  return (
    trimmed.startsWith('data:image/png;base64,') ||
    trimmed.startsWith('data:image/svg+xml') ||
    trimmed.startsWith('data:image/webp;base64,') ||
    trimmed.startsWith('https://')
  );
}

function isMetaMaskConnector(connector: Connector): boolean {
  const id = connector.id.toLowerCase();
  const name = connector.name.toLowerCase();
  return id === 'io.metamask' || id === 'io.metamask.flask' || id === 'metamask' || name.includes('metamask');
}

function walletSortRank(connector: Connector): number {
  const id = connector.id.toLowerCase();
  const name = connector.name.toLowerCase();
  if (id === 'io.metamask' || name === 'metamask') return 0;
  if (id.includes('metamask') || name.includes('metamask')) return 1;
  if (id.includes('rabby') || name.includes('rabby')) return 2;
  if (id.includes('okex') || id.includes('okx') || name.includes('okx')) return 3;
  if (id.includes('coinbase') || name.includes('coinbase')) return 4;
  if (id.includes('phantom') || name.includes('phantom')) return 5;
  return 10;
}

function resolveBrowserConnectors(
  connectors: readonly Connector[],
  mounted: boolean,
): readonly Connector[] {
  const eip6963: Connector[] = [];
  const seenKeys = new Set<string>();

  for (const connector of connectors) {
    if (connector.id === 'injected' || connector.id === 'metaMask') continue;
    const key = connector.id.toLowerCase();
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    eip6963.push(connector);
  }

  if (eip6963.length > 0) {
    return [...eip6963].sort((a, b) => walletSortRank(a) - walletSortRank(b));
  }

  if (mounted && hasMetaMaskEthereum()) {
    const legacyMetaMask = connectors.find((c) => c.id === 'metaMask');
    if (legacyMetaMask) return [legacyMetaMask];
  }

  return [];
}

/** Accessible theme-adaptive wallet modal supporting EIP-6963 browser extensions (MetaMask first), mobile deep-links, and Elysium switching. */
export function WalletModal({ open, onClose }: WalletModalProps) {
  const titleId = useId();
  const mounted = useMounted();
  const {
    address,
    isConnected,
    chainId: accountChainId,
    connector: activeConnector,
  } = useAccount();
  const fallbackChainId = useChainId();
  const { connectors, connectAsync, reset: resetConnect, isPending: isConnecting } = useConnect();
  const { disconnect, disconnectAsync } = useDisconnect();
  const { switchChainAsync, isPending: isSwitching } = useSwitchChain();
  const [feedback, setFeedback] = useState<string | null>(null);
  const [pendingConnectorKey, setPendingConnectorKey] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;

    // Ask any late-loading browser extensions (MetaMask, Rabby, OKX, etc.) to announce via EIP-6963.
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('eip6963:requestProvider'));
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setFeedback(null);
        setPendingConnectorKey(null);
        resetConnect?.();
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
  }, [open, onClose, resetConnect]);

  const detectedWallets = useMemo(
    () => resolveBrowserConnectors(connectors, mounted),
    [connectors, mounted],
  );

  if (!open) {
    return null;
  }

  const webConfig = getWebConfig();
  const currentUrl =
    mounted && typeof window !== 'undefined' ? window.location.href : webConfig.siteUrl;
  const mobileLinks = getMobileWalletDeepLinks(currentUrl);
  const isMobile =
    mounted && typeof navigator !== 'undefined' ? isMobileUserAgent(navigator.userAgent) : false;
  const genericInjectedConnector =
    connectors.find((connector) => connector.id === 'injected') ??
    connectors.find((connector) => connector.type === 'injected') ??
    connectors[0];

  const showConnected = mounted && isConnected && Boolean(address);
  const chainId = accountChainId ?? fallbackChainId;
  const targetChainId = webConfig.chainId;
  const targetChainName = webConfig.chain.name;
  const isTargetChain = chainId === targetChainId;
  const isElysiumTestnet = chainId === 99801;
  const hasDetectedMetaMask = detectedWallets.some(isMetaMaskConnector);

  function handleClose(): void {
    setFeedback(null);
    setPendingConnectorKey(null);
    resetConnect?.();
    onClose();
  }

  async function connectWithConnector(connector: Connector): Promise<void> {
    setFeedback(null);
    const key = connector.uid ?? connector.id;
    setPendingConnectorKey(key);
    try {
      await connectAsync({ connector });
    } catch (error) {
      if (isAlreadyConnectedError(error)) {
        try {
          if (disconnectAsync) {
            await disconnectAsync();
          } else {
            disconnect();
          }
          await connectAsync({ connector });
          return;
        } catch (retryError) {
          setFeedback(formatWalletError(retryError, `Unable to connect ${connector.name}.`));
          return;
        }
      }
      setFeedback(formatWalletError(error, `Unable to connect ${connector.name}.`));
    } finally {
      setPendingConnectorKey(null);
    }
  }

  async function handleConnectBrowser(): Promise<void> {
    setFeedback(null);
    const primaryDetected = detectedWallets[0];
    if (primaryDetected) {
      await connectWithConnector(primaryDetected);
      return;
    }

    if (!hasInjectedEthereum() || !genericInjectedConnector) {
      setFeedback(
        'No browser wallet extension detected. Install or unlock MetaMask, refresh this page, or open POUR in a mobile wallet app below.',
      );
      return;
    }

    await connectWithConnector(genericInjectedConnector);
  }

  async function handleSwitchToElysium(): Promise<void> {
    setFeedback(null);
    try {
      await switchChainAsync({ chainId: targetChainId });
    } catch (error) {
      if (isUserRejectedError(error)) {
        setFeedback('Network switch was cancelled in your wallet.');
        return;
      }

      let provider: Eip1193Provider | null = null;
      if (activeConnector && typeof activeConnector.getProvider === 'function') {
        try {
          const connectorProvider = await activeConnector.getProvider();
          if (isEip1193Provider(connectorProvider)) {
            provider = connectorProvider;
          }
        } catch {
          provider = null;
        }
      }
      if (!provider) {
        provider = getInjectedProvider();
      }

      if (provider) {
        try {
          await provider.request({
            method: 'wallet_addEthereumChain',
            params: [buildAddElysiumChainParams(targetChainId, webConfig.rpcUrl)],
          });
          return;
        } catch (addError) {
          setFeedback(
            formatWalletError(
              addError,
              `Could not add ${targetChainName} (${targetChainId}) to your wallet.`,
            ),
          );
          return;
        }
      }

      setFeedback(
        formatWalletError(error, `Unable to switch to ${targetChainName} (${targetChainId}).`),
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
              <span>{targetChainName} · {targetChainId}</span>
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
                      isTargetChain
                        ? 'bg-[var(--pour-positive)]'
                        : isElysiumTestnet
                          ? 'bg-[var(--pour-accent)]'
                          : 'bg-[var(--pour-negative)]'
                    }`}
                    aria-hidden="true"
                  />
                  {isTargetChain
                    ? `${targetChainName} (${targetChainId})`
                    : chainId === 99901
                      ? 'Elysium (99901)'
                      : isElysiumTestnet
                        ? 'Testnet (99801)'
                        : `Chain ${chainId}`}
                </span>
              </div>

              <CopyAddress address={address} truncate={false} className="w-full justify-between" />
            </div>

            {!isTargetChain && (
              <button
                type="button"
                disabled={isSwitching}
                onClick={() => {
                  void handleSwitchToElysium();
                }}
                className="btn-molten flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
                <span>
                  {isSwitching ? 'Switching Network...' : `Switch to Elysium (${targetChainId})`}
                </span>
              </button>
            )}

            {isTargetChain && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-[var(--pour-positive)]">
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Connected to {targetChainName}.</span>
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
            {detectedWallets.length > 0 ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs text-ink-secondary">
                  <span>Browser Extensions</span>
                  <span className="font-mono text-[10px] font-medium text-[var(--pour-positive)]">
                    {detectedWallets.length} detected
                  </span>
                </div>

                <div className="space-y-2">
                  {detectedWallets.map((connector, index) => {
                    const key = connector.uid ?? connector.id;
                    const busy = pendingConnectorKey === key || (isConnecting && pendingConnectorKey === null);
                    const primary = index === 0;
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={isConnecting || pendingConnectorKey !== null}
                        onClick={() => {
                          void connectWithConnector(connector);
                        }}
                        className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                          primary ? 'btn-molten' : 'btn-porcelain'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          {isSafeIconUrl(connector.icon) ? (
                            <img
                              src={connector.icon}
                              alt=""
                              aria-hidden="true"
                              className="h-5 w-5 shrink-0 rounded-md object-contain"
                            />
                          ) : (
                            <Wallet className="h-4 w-4 shrink-0" aria-hidden="true" />
                          )}
                          <span className="truncate font-semibold">
                            {busy ? `Connecting ${connector.name}...` : connector.name}
                          </span>
                        </span>
                        <span
                          className={`shrink-0 rounded-md px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            primary
                              ? 'bg-black/15 text-current'
                              : 'bg-[var(--pour-surface-secondary)] text-ink-secondary'
                          }`}
                        >
                          Detected
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={isConnecting || pendingConnectorKey !== null}
                  onClick={() => {
                    void handleConnectBrowser();
                  }}
                  className="btn-molten flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Wallet className="h-4 w-4" aria-hidden="true" />
                  <span>{isConnecting || pendingConnectorKey ? 'Connecting...' : 'Connect Browser Wallet'}</span>
                </button>

                {!isMobile && !hasDetectedMetaMask && (
                  <a
                    href={METAMASK_DOWNLOAD_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-porcelain flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-xs"
                  >
                    <span className="font-medium text-ink">
                      Need MetaMask? Install browser extension
                    </span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                  </a>
                )}
              </div>
            )}

            <div className="space-y-2.5 border-t border-hairline pt-4">
              <div className="flex items-center justify-between text-xs text-ink-secondary">
                <span>Mobile Wallet Apps</span>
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
