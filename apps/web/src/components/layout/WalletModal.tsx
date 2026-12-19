'use client';

import { ArrowRightLeft, ExternalLink, LogOut, PieChart, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  type Connector,
  useAccount,
  useChainId,
  useConnect,
  useDisconnect,
  useSwitchChain,
} from 'wagmi';
import { EditorialModal } from '@/components/motion/MotionPrimitives';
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
import { formatWalletError, isUserRejectedError } from '@/lib/walletError';

export interface WalletModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly backdropClassName?: string;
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

function isAlreadyConnectedError(error: unknown): boolean {
  return error instanceof Error && error.name === 'ConnectorAlreadyConnectedError';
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

interface WalletBrandMeta {
  readonly isMetaMask: boolean;
  readonly rank: number;
  readonly tileColor: string;
}

function matchWalletBrand(connector: Connector): WalletBrandMeta {
  const id = connector.id.toLowerCase();
  const name = connector.name.toLowerCase();
  if (id === 'io.metamask' || id === 'metamask' || name === 'metamask') {
    return { isMetaMask: true, rank: 0, tileColor: '#E2761B' };
  }
  if (id === 'io.metamask.flask' || id.includes('metamask') || name.includes('metamask')) {
    return { isMetaMask: true, rank: 1, tileColor: '#E2761B' };
  }
  if (id.includes('rabby') || name.includes('rabby')) {
    return { isMetaMask: false, rank: 2, tileColor: '#7084FF' };
  }
  if (id.includes('okex') || id.includes('okx') || name.includes('okx')) {
    return { isMetaMask: false, rank: 3, tileColor: '#12100E' };
  }
  if (id.includes('coinbase') || name.includes('coinbase')) {
    return { isMetaMask: false, rank: 4, tileColor: '#0052FF' };
  }
  if (id.includes('phantom') || name.includes('phantom')) {
    return { isMetaMask: false, rank: 5, tileColor: '#AB9FF2' };
  }
  return { isMetaMask: false, rank: 10, tileColor: '#C98212' };
}

function isMetaMaskConnector(connector: Connector): boolean {
  return matchWalletBrand(connector).isMetaMask;
}

function walletTileColor(connector: Connector): string {
  return matchWalletBrand(connector).tileColor;
}

export function resolveBrowserConnectors(
  connectors: readonly Connector[],
  mounted: boolean,
): readonly Connector[] {
  const resolved: Connector[] = [];
  const seenKeys = new Set<string>();

  for (const connector of connectors) {
    if (connector.id === 'injected' || connector.id === 'metaMask') continue;
    const key = connector.id.toLowerCase();
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    resolved.push(connector);
  }

  if (!resolved.some(isMetaMaskConnector) && mounted && hasMetaMaskEthereum()) {
    const legacyMetaMask = connectors.find((c) => c.id === 'metaMask');
    if (legacyMetaMask) {
      resolved.push(legacyMetaMask);
    }
  }

  return resolved.sort((a, b) => matchWalletBrand(a).rank - matchWalletBrand(b).rank);
}

/** Switches to the configured Elysium chain with automatic `wallet_addEthereumChain` fallback when unrecognized. */
export async function switchOrAddElysiumChain(options: {
  readonly switchChainAsync: (args: { chainId: number }) => Promise<unknown>;
  readonly activeConnector?: Connector;
}): Promise<string | null> {
  const webConfig = getWebConfig();
  const targetChainId = webConfig.chainId;
  const targetChainName = webConfig.chain.name;

  try {
    await options.switchChainAsync({ chainId: targetChainId });
    return null;
  } catch (error) {
    if (isUserRejectedError(error)) {
      return 'Network switch was cancelled in your wallet.';
    }

    let provider: Eip1193Provider | null = null;
    if (options.activeConnector && typeof options.activeConnector.getProvider === 'function') {
      try {
        const connectorProvider = await options.activeConnector.getProvider();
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
        return null;
      } catch (addError) {
        return formatWalletError(
          addError,
          `Could not add ${targetChainName} (${targetChainId}) to your wallet.`,
        );
      }
    }

    return formatWalletError(
      error,
      `Unable to switch to ${targetChainName} (${targetChainId}).`,
    );
  }
}

/** Accessible wallet modal supporting EIP-6963 browser extensions (MetaMask first), mobile deep-links, and Elysium switching. */
export function WalletModal({ open, onClose, backdropClassName = 'z-[90]' }: WalletModalProps) {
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
  const [pendingWalletName, setPendingWalletName] = useState<string | null>(null);

  const handleClose = useCallback((): void => {
    setFeedback(null);
    setPendingWalletName(null);
    resetConnect?.();
    onClose();
  }, [onClose, resetConnect]);

  useEffect(() => {
    if (!open) return;

    // Ask any late-loading browser extensions to announce via EIP-6963.
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('eip6963:requestProvider'));
    }
  }, [open]);

  const detectedWallets = useMemo(
    () => resolveBrowserConnectors(connectors, mounted),
    [connectors, mounted],
  );

  // Clear stale "No browser wallet extension detected" notice once a late EIP-6963 provider announces.
  useEffect(() => {
    if (detectedWallets.length > 0 && feedback?.includes('No browser wallet extension detected')) {
      setFeedback(null);
    }
  }, [detectedWallets.length, feedback]);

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
  const isBusy = isConnecting || pendingWalletName !== null;

  async function connectWithConnector(connector: Connector): Promise<void> {
    setFeedback(null);
    setPendingWalletName(connector.name);
    try {
      await connectAsync({ connector });
      handleClose();
    } catch (error) {
      if (isAlreadyConnectedError(error)) {
        try {
          if (disconnectAsync) {
            await disconnectAsync();
          } else {
            disconnect();
          }
          await connectAsync({ connector });
          handleClose();
          return;
        } catch (retryError) {
          setFeedback(formatWalletError(retryError, `Unable to connect ${connector.name}.`));
          return;
        }
      }
      setFeedback(formatWalletError(error, `Unable to connect ${connector.name}.`));
    } finally {
      setPendingWalletName(null);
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
        isMobile
          ? 'No browser wallet extension detected. Open pourmarkets.xyz in a mobile wallet app below.'
          : 'No browser wallet extension detected. Install or unlock MetaMask and refresh this page.',
      );
      return;
    }

    await connectWithConnector(genericInjectedConnector);
  }

  async function handleSwitchToElysium(): Promise<void> {
    setFeedback(null);
    const err = await switchOrAddElysiumChain({ switchChainAsync, activeConnector });
    if (err) {
      setFeedback(err);
    }
  }

  return (
    <EditorialModal
      open={open}
      onClose={handleClose}
      ariaLabelledBy={titleId}
      maxWidthClass="max-w-[420px]"
      backdropClassName={backdropClassName}
      className="pour-wm-box"
    >
      <div className="grid grid-cols-[1fr_auto] items-start gap-3">
        <h2 id={titleId} className="pour-wm-title">
          {showConnected ? 'Wallet connected' : 'Connect a wallet'}
        </h2>
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close"
          className="pour-wm-close"
        >
          &times;
        </button>
      </div>

      {!showConnected && (
        <p className="text-[14px] leading-relaxed text-[var(--ink2)]">
          Pick a wallet installed in this browser. Pour runs on Elysium, and your wallet will ask
          to switch if it&apos;s on another network.
        </p>
      )}

      {feedback && (
        <div
          role="alert"
          className="rounded-[14px] border border-[var(--m1)]/40 bg-[color-mix(in_srgb,var(--m1)_12%,var(--paper))] px-3.5 py-2.5 text-[13px] font-medium text-[var(--ink)]"
        >
          {feedback}
        </div>
      )}

      {showConnected && address ? (
        <div className="grid gap-3.5">
          <div className="rounded-[16px] border border-[var(--line)] bg-[var(--paper)] p-3.5">
            <div className="mb-2 flex items-center justify-between gap-2 text-xs text-[var(--ink2)]">
              <span>Active account</span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-[var(--ink)]">
                <span
                  className={`h-2 w-2 rounded-full ${
                    isTargetChain
                      ? 'bg-[#3DBE7A]'
                      : isElysiumTestnet
                        ? 'bg-[var(--gold)]'
                        : 'bg-[#C2410C]'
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
              className="pour-btn pour-btn-solid pour-btn-sm w-full"
            >
              <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
              <span>
                {isSwitching ? 'Check your wallet…' : `Switch to Elysium (${targetChainId})`}
              </span>
            </button>
          )}

          {isTargetChain && (
            <div className="flex items-center gap-2 rounded-[14px] border border-[var(--up)]/30 bg-[color-mix(in_srgb,var(--up)_12%,transparent)] px-3.5 py-2 text-xs font-semibold text-[var(--up)]">
              <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Connected to {targetChainName}.</span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <Link
              href="/portfolio"
              onClick={handleClose}
              className="pour-btn pour-btn-sm w-full"
            >
              <PieChart className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Portfolio</span>
            </Link>

            <button
              type="button"
              onClick={() => {
                setFeedback(null);
                disconnect();
              }}
              className="pour-btn pour-btn-sm w-full text-[var(--down)]"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Disconnect</span>
            </button>
          </div>
        </div>
      ) : isBusy ? (
        <div className="grid gap-2.5 py-3 text-center" aria-live="polite">
          <div className="pour-wm-spin" aria-hidden="true" />
          <b className="text-[15px] font-semibold text-[var(--ink)]">
            Open {pendingWalletName ?? 'your wallet'} to continue
          </b>
          <p className="text-[14px] text-[var(--ink2)]">
            Approve the connection in your wallet.
          </p>
        </div>
      ) : (
        <>
          <div className="grid gap-2">
            {detectedWallets.length > 0 ? (
              detectedWallets.map((connector) => {
                const key = connector.uid ?? connector.id;
                const initial = connector.name.trim().charAt(0).toUpperCase() || 'W';
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      void connectWithConnector(connector);
                    }}
                    className="pour-wl-row"
                  >
                    {isSafeIconUrl(connector.icon) ? (
                      /* eslint-disable-next-line @next/next/no-img-element -- EIP-6963 wallet data URI icon */
                      <img
                        src={connector.icon}
                        alt=""
                        aria-hidden="true"
                        width={32}
                        height={32}
                        referrerPolicy="no-referrer"
                        className="h-8 w-8 shrink-0 rounded-[10px] object-contain"
                      />
                    ) : (
                      <span
                        className="pour-wl-tile"
                        style={{ background: walletTileColor(connector) }}
                        aria-hidden="true"
                      >
                        {initial}
                      </span>
                    )}
                    <span className="truncate">{connector.name}</span>
                    <small className="ml-auto font-mono text-[12px] font-medium text-[var(--ink2)]">
                      Detected
                    </small>
                  </button>
                );
              })
            ) : (
              <>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    void handleConnectBrowser();
                  }}
                  className="pour-wl-row"
                >
                  <span
                    className="pour-wl-tile"
                    style={{ background: '#E2761B' }}
                    aria-hidden="true"
                  >
                    W
                  </span>
                  <span>Connect browser wallet</span>
                  <small className="ml-auto font-mono text-[12px] font-medium text-[var(--ink2)]">
                    Browser
                  </small>
                </button>

                {!isMobile && !hasDetectedMetaMask && (
                  <a
                    href={METAMASK_DOWNLOAD_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="pour-wl-row text-[14px] no-underline"
                  >
                    <span
                      className="pour-wl-tile"
                      style={{ background: '#E2761B' }}
                      aria-hidden="true"
                    >
                      M
                    </span>
                    <span className="truncate">Install MetaMask extension</span>
                    <ExternalLink className="ml-auto h-3.5 w-3.5 shrink-0 text-[var(--ink2)]" aria-hidden="true" />
                  </a>
                )}

                {isMobile && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {mobileLinks.map((wallet) => (
                      <a
                        key={wallet.id}
                        href={wallet.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs font-semibold text-[var(--ink)] no-underline transition-colors hover:border-[var(--m1)]"
                      >
                        <span className="truncate">{wallet.name}</span>
                        <ExternalLink className="h-3 w-3 shrink-0 text-[var(--ink2)]" aria-hidden="true" />
                      </a>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          <p className="border-t border-[var(--line)] pt-3 text-[13px] text-[var(--ink2)]">
            On a phone? Open pourmarkets.xyz inside your wallet app&apos;s browser.
          </p>
        </>
      )}
    </EditorialModal>
  );
}
