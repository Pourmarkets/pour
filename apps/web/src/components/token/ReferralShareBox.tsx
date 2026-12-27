'use client';

import { REFERRAL_VAULT_ABI, getExplorerTxUrl } from '@pour/shared';
import { keepPreviousData } from '@tanstack/react-query';
import { AlertTriangle, Check, CheckCircle2, Copy, ExternalLink, Gift, Share2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { type Address, getAddress, isAddress, zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useReadContract,
  useWriteContract,
} from 'wagmi';
import { resolveAssetMeta } from '@/components/ui/AssetBadge';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { getWebConfig, hasCoreContracts, resolveWebDeployment } from '@/lib/config';
import { formatHypeFromWei, formatTokenAmount } from '@/lib/format';
import { getAssetDecimals } from '@/lib/pool';
import { buildReferralUrl } from '@/lib/referral';
import { formatWalletError } from '@/lib/walletError';

export interface ReferralShareBoxProps {
  readonly tokenAddress: string;
  readonly quoteAsset?: Address | string;
  readonly deployment?: string;
  readonly lensNativeClaimable?: bigint;
  readonly lensQuoteClaimable?: bigint;
  readonly onRefetchLens?: () => void;
  readonly className?: string;
}

/** 1-Click referral link generator (`?ref=`) paired with live `ReferralVault.claimable` and `claim`/`claimBatch`. */
export function ReferralShareBox({
  tokenAddress,
  quoteAsset = zeroAddress,
  deployment,
  lensNativeClaimable,
  lensQuoteClaimable,
  onRefetchLens,
  className = '',
}: ReferralShareBoxProps) {
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const { address, isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const webConfig = getWebConfig();
  const tokenDeployment = resolveWebDeployment(webConfig, deployment);
  const referralVaultAddress = tokenDeployment.contracts.referralVault;
  const contractsReady =
    hasCoreContracts(tokenDeployment.contracts) && referralVaultAddress !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;
  const walletReady = mounted && isConnected && Boolean(address);
  const normalizedQuoteAsset = isAddress(quoteAsset) ? getAddress(quoteAsset) : zeroAddress;
  const hasNonNativeQuote = normalizedQuoteAsset !== zeroAddress;
  const quoteMeta = resolveAssetMeta(normalizedQuoteAsset);
  const quoteDecimals = getAssetDecimals(normalizedQuoteAsset);
  const quoteMaxFractionDigits = quoteDecimals === 8 ? 6 : 4;

  const hasLensNative = lensNativeClaimable !== undefined;
  const hasLensQuote = lensQuoteClaimable !== undefined;

  const nativeRefEnabled = !hasLensNative && mounted && isConnected && Boolean(address) && contractsReady;
  const { data: claimableData, refetch: refetchNative } = useReadContract({
    address: referralVaultAddress,
    abi: REFERRAL_VAULT_ABI,
    functionName: 'claimable',
    args: address ? [address, zeroAddress] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled: nativeRefEnabled,
      placeholderData: keepPreviousData,
      refetchInterval: nativeRefEnabled && isVisible ? 20_000 : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const quoteRefEnabled =
    !hasLensQuote &&
    mounted &&
    isConnected &&
    Boolean(address) &&
    contractsReady &&
    hasNonNativeQuote;
  const { data: quoteClaimableData, refetch: refetchQuote } = useReadContract({
    address: referralVaultAddress,
    abi: REFERRAL_VAULT_ABI,
    functionName: 'claimable',
    args: address ? [address, normalizedQuoteAsset] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled: quoteRefEnabled,
      placeholderData: keepPreviousData,
      refetchInterval: quoteRefEnabled && isVisible ? 20_000 : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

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
    if (isConfirmed) {
      if (onRefetchLens) {
        onRefetchLens();
      } else {
        void refetchNative();
        if (hasNonNativeQuote) {
          void refetchQuote();
        }
      }
    }
  }, [hasNonNativeQuote, isConfirmed, onRefetchLens, refetchNative, refetchQuote]);

  const nativeClaimableWei =
    lensNativeClaimable !== undefined
      ? lensNativeClaimable
      : typeof claimableData === 'bigint'
        ? claimableData
        : 0n;
  const quoteClaimableWei = hasNonNativeQuote
    ? lensQuoteClaimable !== undefined
      ? lensQuoteClaimable
      : typeof quoteClaimableData === 'bigint'
        ? quoteClaimableData
        : 0n
    : 0n;
  const claimableAssets: Address[] = [];
  if (nativeClaimableWei > 0n) {
    claimableAssets.push(zeroAddress);
  }
  if (hasNonNativeQuote && quoteClaimableWei > 0n) {
    claimableAssets.push(normalizedQuoteAsset);
  }
  const hasAnyClaimable = claimableAssets.length > 0;
  const txBusy = isWriting || isConfirming;
  const origin =
    mounted && typeof window !== 'undefined' ? window.location.origin : webConfig.siteUrl;
  const normalizedToken = getAddress(tokenAddress);
  const shareUrl =
    walletReady && address
      ? buildReferralUrl(origin, `/token/${normalizedToken}`, address)
      : null;

  async function handleCopyReferral(): Promise<void> {
    setFeedback(null);
    if (!walletReady || !shareUrl) {
      setFeedback('Connect your wallet in the top bar to generate your personal ?ref= link.');
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setFeedback(`Share link: ${shareUrl}`);
      return;
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = setTimeout(() => {
        setCopied(false);
      }, 1_800);
    } catch {
      setFeedback('Clipboard access blocked by browser permissions.');
    }
  }

  async function handleClaimReferral(): Promise<void> {
    setFeedback(null);
    resetWrite?.();
    if (!contractsReady) {
      setFeedback('Preview mode: referral claims open once POUR contracts deploy on Elysium.');
      return;
    }
    if (!walletReady) {
      setFeedback('Connect your wallet first to claim referral HYPE.');
      return;
    }
    if (!onConfiguredChain) {
      setFeedback(`Switch wallet to ${webConfig.chain.name} (${webConfig.chainId}) to claim.`);
      return;
    }

    if (claimableAssets.length === 0) {
      return;
    }

    try {
      if (claimableAssets.length > 1) {
        await writeContractAsync({
          address: referralVaultAddress,
          abi: REFERRAL_VAULT_ABI,
          functionName: 'claimBatch',
          args: [claimableAssets],
        });
      } else {
        await writeContractAsync({
          address: referralVaultAddress,
          abi: REFERRAL_VAULT_ABI,
          functionName: 'claim',
          args: [claimableAssets[0]!],
        });
      }
    } catch (error) {
      setFeedback(formatWalletError(error, 'Referral claim transaction failed.'));
    }
  }

  return (
    <section
      aria-label="Referral link and rewards"
      className={`card-porcelain min-w-0 space-y-4 rounded-2xl p-5 ${className}`.trim()}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--pour-accent-soft)] text-[var(--pour-accent)]">
            <Share2 className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h3 className="font-display text-sm font-extrabold text-ink">
              Share &amp; Earn 0.10% of Every Trade
            </h3>
            <p className="text-[11px] text-ink-secondary">
              0.10% of every trade (25% of the protocol fee) + Top-5 Daily Arena bonuses
            </p>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => {
          void handleCopyReferral();
        }}
        className="btn-molten flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-4 py-3 text-xs font-extrabold"
      >
        {copied ? (
          <>
            <Check className="h-4 w-4 shrink-0 text-[#12100E]" aria-hidden="true" />
            <span>Referral Link Copied</span>
          </>
        ) : (
          <>
            <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Copy Referral Link (0.10% of volume)</span>
          </>
        )}
      </button>

      {shareUrl && (
        <p className="truncate rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/65 px-3 py-2 font-mono text-[11px] text-ink-secondary">
          {shareUrl}
        </p>
      )}

      <div className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-3.5">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-secondary">
              <Gift className="h-3.5 w-3.5 text-[var(--pour-accent)]" aria-hidden="true" />
              <span>Claimable Referral HYPE</span>
            </span>
            <span className="font-mono text-sm font-extrabold tabular-nums text-ink">
              {walletReady ? `${formatHypeFromWei(nativeClaimableWei, 4)} HYPE` : '—'}
            </span>
          </div>

          {hasNonNativeQuote && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink-secondary">
                Claimable {quoteMeta.symbol}
              </span>
              <span className="font-mono text-sm font-extrabold tabular-nums text-ink">
                {walletReady
                  ? `${formatTokenAmount(quoteClaimableWei, quoteDecimals, quoteMaxFractionDigits)} ${quoteMeta.symbol}`
                  : '—'}
              </span>
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={
            txBusy ||
            !walletReady ||
            !contractsReady ||
            !onConfiguredChain ||
            !hasAnyClaimable
          }
          onClick={() => {
            void handleClaimReferral();
          }}
          className="btn-porcelain mt-3 flex w-full cursor-pointer items-center justify-center rounded-xl px-3.5 py-2 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-55"
        >
          {txBusy
            ? 'Claiming Referral Rewards...'
            : claimableAssets.length > 1
              ? `Claim Referral HYPE & ${quoteMeta.symbol}`
              : hasNonNativeQuote && quoteClaimableWei > 0n
                ? `Claim Referral ${quoteMeta.symbol}`
                : 'Claim Referral HYPE'}
        </button>
      </div>

      {feedback && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs font-medium text-[var(--pour-accent-text)]"
        >
          {feedback}
        </div>
      )}

      {txHash &&
        (isReceiptError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-[var(--pour-negative)]"
          >
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{receiptError?.message ?? 'Referral claim failed on-chain.'}</span>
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
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-[var(--pour-positive)]"
          >
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{isConfirmed ? 'Referral rewards claimed!' : 'Claim pending...'}</span>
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
    </section>
  );
}
