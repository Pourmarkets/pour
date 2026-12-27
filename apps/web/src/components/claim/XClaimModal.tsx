'use client';

import { SOCIAL_FEE_VAULT_ABI, type UnclaimedXVault, getExplorerTxUrl } from '@pour/shared';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, KeyRound, ShieldCheck, Wallet, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { type Address, type Hex, zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useWriteContract,
} from 'wagmi';
import {
  resolveVaultQuoteDecimals,
} from '@/components/claim/UnclaimedVaultCard';
import { WalletModal } from '@/components/layout/WalletModal';
import { EditorialModal } from '@/components/motion/MotionPrimitives';
import { resolveAssetMeta } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import {
  ApiClientError,
  requestClaimAttestation,
  startSocialOAuth,
} from '@/lib/api';
import { getWebConfig, hasCoreContracts, resolveWebDeployment } from '@/lib/config';
import { formatTokenAmount, formatUsd, shortenAddress } from '@/lib/format';
import { type LiveHypeUsdStatus, formatUsdForAsset } from '@/lib/pool';
import type { ClaimAttestationResponse } from '@/lib/schemas';
import { formatWalletError } from '@/lib/walletError';

export const PENDING_X_CLAIM_STORAGE_KEY = 'pour:x-claim-pending';

export interface OAuthCallbackParams {
  readonly code: string;
  readonly state: string;
  readonly expectedRecipient?: string;
}

export interface XClaimModalProps {
  readonly open: boolean;
  readonly vault: UnclaimedXVault | null;
  readonly livePrice?: LiveHypeUsdStatus;
  readonly oauthCallback?: OAuthCallbackParams | null;
  readonly onSelectVaultByHandleHash?: (handleHash: string) => void;
  readonly onClearCallback?: () => void;
  readonly onClose: () => void;
}

/** Accessible 3-step X sign-in verification and on-chain claim modal. */
export function XClaimModal({
  open,
  vault,
  livePrice,
  oauthCallback = null,
  onSelectVaultByHandleHash,
  onClearCallback,
  onClose,
}: XClaimModalProps) {
  const titleId = useId();
  const mounted = useMounted();
  const queryClient = useQueryClient();
  const { address, isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const webConfig = getWebConfig();
  const { writeContractAsync, data: txHash, isPending: isWriting, reset: resetWrite } = useWriteContract();
  const {
    isLoading: isConfirming,
    isSuccess: isConfirmed,
    isError: isReceiptError,
    error: receiptError,
  } = useWalletFirstReceipt({
    hash: txHash,
    chainId: webConfig.chainId,
  });

  useEffect(() => {
    if (!isConfirmed) return;
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.unclaimedXAll() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
  }, [isConfirmed, queryClient]);

  const [oauthPending, setOauthPending] = useState(false);
  const [attesting, setAttesting] = useState(false);
  const [attestation, setAttestation] = useState<ClaimAttestationResponse | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const processedCallbackKeyRef = useRef<string | null>(null);
  const activeRequestKeyRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);
  const onClearCallbackRef = useRef(onClearCallback);
  const onSelectVaultByHandleHashRef = useRef(onSelectVaultByHandleHash);
  const lastVaultKeyRef = useRef<string | null>(null);

  useEffect(() => {
    onClearCallbackRef.current = onClearCallback;
  }, [onClearCallback]);

  useEffect(() => {
    onSelectVaultByHandleHashRef.current = onSelectVaultByHandleHash;
  }, [onSelectVaultByHandleHash]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const vaultKey = vault ? `${vault.handleHash}:${vault.token}:${vault.quoteAsset}` : null;
  const vaultHandleHash = vault?.handleHash ?? null;
  useEffect(() => {
    if (vaultKey !== lastVaultKeyRef.current) {
      lastVaultKeyRef.current = vaultKey;
      setAttestation((prev) =>
        vaultHandleHash && prev && prev.handleHash.toLowerCase() === vaultHandleHash.toLowerCase()
          ? prev
          : null,
      );
      setFeedback(null);
      processedCallbackKeyRef.current = null;
      resetWrite?.();
    }
  }, [resetWrite, vaultHandleHash, vaultKey]);

  const handleClose = useCallback((): void => {
    setFeedback(null);
    setWalletModalOpen(false);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!open) {
      setAttesting(false);
      return;
    }
    if (!mounted || !address || !oauthCallback || !vault) return;
    if (
      oauthCallback.expectedRecipient &&
      oauthCallback.expectedRecipient.toLowerCase() !== address.toLowerCase()
    ) {
      setFeedback(
        `Switch back to wallet ${shortenAddress(oauthCallback.expectedRecipient)} to finish verifying your X account.`,
      );
      return;
    }
    const requestKey = `${oauthCallback.state}:${oauthCallback.code}:${address.toLowerCase()}:${vault.token.toLowerCase()}:${vault.quoteAsset.toLowerCase()}`;
    if (processedCallbackKeyRef.current === requestKey) return;
    processedCallbackKeyRef.current = requestKey;
    activeRequestKeyRef.current = requestKey;

    setAttesting(true);
    setFeedback(null);

    void requestClaimAttestation({
      state: oauthCallback.state,
      code: oauthCallback.code,
      recipient: address,
      token: vault.token,
      quoteAsset: vault.quoteAsset,
    })
      .then((res) => {
        if (!isMountedRef.current || activeRequestKeyRef.current !== requestKey) return;
        setAttestation(res);
        if (vault && res.handleHash.toLowerCase() !== vault.handleHash.toLowerCase()) {
          onSelectVaultByHandleHashRef.current?.(res.handleHash);
        }
        onClearCallbackRef.current?.();
      })
      .catch((error: unknown) => {
        if (!isMountedRef.current || activeRequestKeyRef.current !== requestKey) return;
        if (error instanceof ApiClientError && error.code === 'API_UNAVAILABLE') {
          setFeedback('Live data is unavailable right now. X verification requires the POUR API.');
        } else {
          setFeedback(
            error instanceof Error ? error.message : 'Unable to verify your X sign-in. Please try again.',
          );
        }
        onClearCallbackRef.current?.();
      })
      .finally(() => {
        if (isMountedRef.current && activeRequestKeyRef.current === requestKey) {
          setAttesting(false);
        }
      });
  }, [address, mounted, oauthCallback, open, vault]);

  const modalOpen = open && vault !== null;
  const vaultDeployment = resolveWebDeployment(webConfig, vault?.deployment);
  const vaultContract = vaultDeployment.contracts.socialFeeVault;
  const contractsReady =
    hasCoreContracts(vaultDeployment.contracts) && vaultContract !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;
  const walletConnected = mounted && isConnected && Boolean(address);
  const quoteMeta = resolveAssetMeta(vault?.quoteAsset ?? zeroAddress);
  const quoteDecimals = resolveVaultQuoteDecimals(vault?.quoteAsset ?? zeroAddress);
  const handleDisplay = vault
    ? vault.xHandle
      ? `@${vault.xHandle}`
      : shortenAddress(vault.handleHash)
    : '';
  const handleMatches =
    vault !== null &&
    attestation !== null &&
    attestation.handleHash.toLowerCase() === vault.handleHash.toLowerCase() &&
    attestation.token.toLowerCase() === vault.token.toLowerCase() &&
    attestation.quoteAsset.toLowerCase() === vault.quoteAsset.toLowerCase();
  const txBusy = isWriting || isConfirming;

  async function handleStartOAuth(): Promise<void> {
    if (!vault) return;
    setFeedback(null);
    if (!walletConnected || !address) {
      setWalletModalOpen(true);
      setFeedback('Connect your payout wallet before signing in with X.');
      return;
    }

    if (!webConfig.apiUrl) {
      setFeedback('X verification requires a live POUR API connection.');
      return;
    }

    setOauthPending(true);
    try {
      const response = await startSocialOAuth(address);
      if (typeof window !== 'undefined') {
        try {
          window.sessionStorage.setItem(
            PENDING_X_CLAIM_STORAGE_KEY,
            JSON.stringify({
              vault,
              state: response.state,
              recipient: address,
            }),
          );
        } catch {
          // Ignore storage errors in restricted browser contexts
        }
        window.location.assign(response.authorizeUrl);
      }
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'API_UNAVAILABLE') {
        setFeedback('X verification requires a live POUR API connection.');
      } else {
        setFeedback(
          error instanceof Error ? error.message : 'Unable to start X verification.',
        );
      }
    } finally {
      setOauthPending(false);
    }
  }

  async function handleClaimOnChain(): Promise<void> {
    if (!vault) return;
    const targetVault = vault;
    setFeedback(null);
    resetWrite?.();
    if (!walletConnected || !address) {
      setWalletModalOpen(true);
      setFeedback('Connect your recipient wallet first.');
      return;
    }
    if (!attestation || !handleMatches) {
      setFeedback('Sign in with X for this handle before claiming.');
      return;
    }
    if (attestation.recipient.toLowerCase() !== address.toLowerCase()) {
      setFeedback(
        `Switch back to wallet ${shortenAddress(attestation.recipient)} to submit this claim.`,
      );
      return;
    }
    if (BigInt(attestation.deadline) <= BigInt(Math.floor(Date.now() / 1000))) {
      setFeedback('Your X verification proof expired. Sign in with X again to refresh it.');
      return;
    }
    if (!contractsReady) {
      setFeedback('Preview mode: on-chain claims open once POUR contracts deploy on Elysium.');
      return;
    }
    if (!onConfiguredChain) {
      setFeedback(`Switch wallet to ${webConfig.chain.name} (${webConfig.chainId}) to claim fees.`);
      return;
    }

    try {
      await writeContractAsync({
        address: vaultContract,
        abi: SOCIAL_FEE_VAULT_ABI,
        functionName: 'claimWithAttestation',
        args: [
          targetVault.token as Address,
          attestation.handleHash as Hex,
          BigInt(attestation.xUserId),
          targetVault.quoteAsset as Address,
          attestation.recipient as Address,
          BigInt(attestation.deadline),
          attestation.signature as Hex,
        ],
      });
    } catch (error) {
      setFeedback(formatWalletError(error, 'On-chain claim transaction failed.'));
    }
  }

  return (
    <>
      <EditorialModal
        open={modalOpen}
        onClose={handleClose}
        ariaLabelledBy={titleId}
        active={!walletModalOpen}
        maxWidthClass="max-w-lg"
      >
        {vault && (
          <>
            <div className="flex items-start justify-between gap-3 border-b border-hairline pb-4">
              <div className="min-w-0 space-y-1">
                <div className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-[var(--pour-surface-secondary)] px-2.5 py-0.5 text-[11px] font-semibold text-ink-secondary">
                  <KeyRound className="h-3 w-3 text-[var(--pour-accent)]" aria-hidden="true" />
                  <span>X Creator Claim</span>
                </div>
                <h2
                  id={titleId}
                  className="truncate font-display text-2xl font-normal tracking-tight text-ink"
                >
                  Claim Fees for {handleDisplay}
                </h2>
                <p className="font-mono text-xs tabular-nums text-ink-secondary">
                  {livePrice
                    ? formatUsdForAsset(vault.unclaimedUsd, vault.quoteAsset, livePrice)
                    : formatUsd(vault.unclaimedUsd)}{' '}
                  ({formatTokenAmount(vault.unclaimedAmount, quoteDecimals, 4)} {quoteMeta.symbol}) · $
                  {vault.tokenSymbol}
                </p>
              </div>

              <button
                type="button"
                onClick={handleClose}
                aria-label="Close X claim modal"
                className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-hairline bg-[var(--pour-surface)] text-ink-secondary transition-colors hover:bg-[var(--pour-surface-secondary)]/65 hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {feedback && (
              <div
                role="alert"
                className="mt-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs font-medium text-[var(--pour-accent-text)]"
              >
                {feedback}
              </div>
            )}

            <div className="mt-5 space-y-4">
              {/* Step 1 */}
              <div className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--pour-ink)] font-mono text-xs font-bold text-[var(--pour-canvas)]">
                      1
                    </span>
                    <span className="font-display text-sm font-extrabold text-ink">
                      Confirm Recipient Wallet
                    </span>
                  </div>
                  {walletConnected && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-[var(--pour-positive)]">
                      <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                      Ready
                    </span>
                  )}
                </div>

                {walletConnected && address ? (
                  <div className="mt-3 space-y-2">
                    <CopyAddress address={address} truncate={false} className="w-full justify-between" />
                    {!onConfiguredChain && (
                      <p className="text-xs font-medium text-[var(--pour-accent-text)]">
                        Switch your wallet to {webConfig.chain.name} ({webConfig.chainId}) before submitting on-chain.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="mt-3 space-y-2.5">
                    <p className="text-xs text-ink-secondary">
                      Connect your payout wallet to receive fees and link it to {handleDisplay}.
                    </p>
                    <button
                      type="button"
                      onClick={() => setWalletModalOpen(true)}
                      className="btn-editorial-primary inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold"
                    >
                      <Wallet className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Connect Wallet</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Step 2 */}
              <div className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--pour-ink)] font-mono text-xs font-bold text-[var(--pour-canvas)]">
                      2
                    </span>
                    <span className="font-display text-sm font-extrabold text-ink">
                      Sign in with X
                    </span>
                  </div>
                  {attestation && handleMatches && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-[var(--pour-positive)]">
                      Verified @{attestation.handle}
                    </span>
                  )}
                </div>

                <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                  Sign in with X to prove you own{' '}
                  <span className="font-semibold text-ink">{handleDisplay}</span> and link it
                  permanently to your wallet.
                </p>

                {attestation && !handleMatches && (
                  <p className="mt-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-[var(--pour-negative)]">
                    Verified account @{attestation.handle} does not match {handleDisplay}.
                  </p>
                )}

                <button
                  type="button"
                  disabled={oauthPending || attesting}
                  onClick={() => {
                    void handleStartOAuth();
                  }}
                  className="btn-porcelain mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span>
                    {attesting
                      ? 'Verifying your X account...'
                      : oauthPending
                        ? 'Redirecting to X...'
                        : attestation && handleMatches
                          ? `Verified as @${attestation.handle}`
                          : 'Sign in with X'}
                  </span>
                </button>
              </div>

              {/* Step 3 */}
              <div className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--pour-ink)] font-mono text-xs font-bold text-[var(--pour-canvas)]">
                    3
                  </span>
                  <span className="font-display text-sm font-extrabold text-ink">
                    Link Wallet &amp; Claim On-Chain
                  </span>
                </div>

                <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                  Links your payout wallet on-chain and sends all accrued fees. Future claims take one
                  click with no X sign-in.
                </p>

                {txHash &&
                  (isReceiptError ? (
                    <div
                      role="alert"
                      className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-[var(--pour-negative)]"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{receiptError?.message ?? 'On-chain claim failed.'}</span>
                      </span>
                      <a
                        href={getExplorerTxUrl(txHash, webConfig.chainId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono underline"
                      >
                        <span>Explorer</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </div>
                  ) : (
                    <div
                      role="status"
                      className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-[var(--pour-positive)]"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{isConfirmed ? 'Handle linked & fees claimed!' : 'Claim pending...'}</span>
                      </span>
                      <a
                        href={getExplorerTxUrl(txHash, webConfig.chainId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono underline"
                      >
                        <span>Explorer</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </div>
                  ))}

                <button
                  type="button"
                  disabled={
                    txBusy ||
                    !walletConnected ||
                    !contractsReady ||
                    !onConfiguredChain ||
                    !handleMatches
                  }
                  onClick={() => {
                    void handleClaimOnChain();
                  }}
                  className="btn-molten mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm disabled:cursor-not-allowed disabled:opacity-55"
                >
                  <span>{txBusy ? 'Linking & Claiming...' : 'Link Wallet & Claim On-Chain'}</span>
                </button>
              </div>
            </div>
          </>
        )}
      </EditorialModal>

      <WalletModal
        open={walletModalOpen}
        onClose={() => setWalletModalOpen(false)}
        backdropClassName="z-[100]"
      />
    </>
  );
}
