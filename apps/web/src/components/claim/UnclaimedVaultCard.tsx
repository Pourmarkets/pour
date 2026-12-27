'use client';

import { SOCIAL_FEE_VAULT_ABI, type UnclaimedXVault, getExplorerTxUrl } from '@pour/shared';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Clock, ExternalLink, Lock, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useWriteContract,
} from 'wagmi';
import { resolveAssetMeta } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { getWebConfig, hasCoreContracts, resolveWebDeployment } from '@/lib/config';
import {
  formatTokenAmount,
  formatUsd,
  shortenAddress,
} from '@/lib/format';
import { type LiveHypeUsdStatus, formatUsdForAsset, getAssetDecimals } from '@/lib/pool';
import { formatWalletError } from '@/lib/walletError';

const ESCROW_WINDOW_SECONDS = 60 * 86_400;

export function resolveVaultQuoteDecimals(quoteAsset: string): number {
  return getAssetDecimals(quoteAsset);
}

export interface VaultExpiryState {
  readonly mounted: boolean;
  readonly expired: boolean;
  readonly secondsRemaining: number;
  readonly progressPercent: number;
  readonly label: string;
}

/** Computes hydration-safe 60-day X escrow countdown and progress bar percentage for the active tranche. */
export function computeVaultExpiryState(
  vault: Pick<UnclaimedXVault, 'expiresAt' | 'expired'> & {
    readonly boundWallet?: string | null;
  },
  options: {
    readonly mounted: boolean;
    readonly nowSeconds: number | null;
    readonly isPreview?: boolean;
  },
): VaultExpiryState {
  if (vault.boundWallet) {
    return {
      mounted: options.mounted,
      expired: false,
      secondsRemaining: ESCROW_WINDOW_SECONDS,
      progressPercent: 100,
      label: 'Linked · Never expires',
    };
  }

  if (!options.mounted) {
    return {
      mounted: false,
      expired: vault.expired,
      secondsRemaining: 0,
      progressPercent: 0,
      label: vault.expired ? 'Expired · Sweepable' : '60-day claim window',
    };
  }

  if (vault.expiresAt <= 0) {
    return {
      mounted: true,
      expired: false,
      secondsRemaining: 0,
      progressPercent: 0,
      label: 'New 60-day window starts on next fee',
    };
  }

  const clock = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const secondsRemaining = Math.max(0, vault.expiresAt - clock);
  const expired = vault.expired || secondsRemaining === 0;
  const progressPercent = expired
    ? 0
    : Math.min(100, Math.max(4, Math.round((secondsRemaining / ESCROW_WINDOW_SECONDS) * 100)));

  if (expired) {
    return {
      mounted: true,
      expired: true,
      secondsRemaining: 0,
      progressPercent: 0,
      label: 'Expired · Sweepable',
    };
  }

  const days = Math.max(1, Math.ceil(secondsRemaining / 86_400));
  return {
    mounted: true,
    expired: false,
    secondsRemaining,
    progressPercent,
    label: `Burns in ${days} ${days === 1 ? 'day' : 'days'} if unclaimed`,
  };
}

export interface UnclaimedVaultCardProps {
  readonly vault: UnclaimedXVault;
  readonly onOpenClaimModal: (vault: UnclaimedXVault) => void;
  readonly livePrice?: LiveHypeUsdStatus;
  readonly className?: string;
}

/** Elevated porcelain card for an X-handle fee escrow vault with 60-day expiry tracker and claim action. */
export function UnclaimedVaultCard({
  vault,
  onOpenClaimModal,
  livePrice,
  className = '',
}: UnclaimedVaultCardProps) {
  const mounted = useMounted();
  const queryClient = useQueryClient();
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);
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
  const [boundError, setBoundError] = useState<string | null>(null);

  useEffect(() => {
    if (!mounted) return;
    const updateClock = (): void => setNowSeconds(Math.floor(Date.now() / 1000));
    updateClock();
    const timer = setInterval(updateClock, 60_000);
    return () => clearInterval(timer);
  }, [mounted]);

  useEffect(() => {
    if (!isConfirmed) return;
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.unclaimedXAll() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
  }, [isConfirmed, queryClient]);

  const expiry = computeVaultExpiryState(vault, {
    mounted,
    nowSeconds,
  });

  const quoteMeta = resolveAssetMeta(vault.quoteAsset);
  const quoteDecimals = resolveVaultQuoteDecimals(vault.quoteAsset);
  const formattedQuote = formatTokenAmount(vault.unclaimedAmount, quoteDecimals, 4);

  const vaultDeployment = resolveWebDeployment(webConfig, vault.deployment);
  const vaultContract = vaultDeployment.contracts.socialFeeVault;
  const contractsReady =
    hasCoreContracts(vaultDeployment.contracts) && vaultContract !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;
  const isBound = vault.boundWallet !== null;
  const isBoundToConnected =
    mounted &&
    isConnected &&
    Boolean(address) &&
    vault.boundWallet !== null &&
    getAddress(vault.boundWallet) === getAddress(address!);

  const txBusy = isWriting || isConfirming;
  const urgentWindow = !expiry.expired && expiry.mounted && expiry.secondsRemaining < 7 * 86_400;
  let hasUnclaimedBalance = false;
  try {
    hasUnclaimedBalance = BigInt(vault.unclaimedAmount) > 0n;
  } catch {
    hasUnclaimedBalance = false;
  }

  async function handleClaimBound(): Promise<void> {
    setBoundError(null);
    resetWrite?.();
    if (!hasUnclaimedBalance) return;
    if (!contractsReady) {
      setBoundError('Preview mode: live claims open once POUR contracts deploy on Elysium.');
      return;
    }
    if (!onConfiguredChain) {
      setBoundError(`Switch wallet to ${webConfig.chain.name} (${webConfig.chainId}) to claim.`);
      return;
    }

    try {
      await writeContractAsync({
        address: vaultContract,
        abi: SOCIAL_FEE_VAULT_ABI,
        functionName: 'claimBound',
        args: [
          vault.token as Address,
          vault.handleHash as Hex,
          vault.quoteAsset as Address,
        ],
      });
    } catch (error) {
      setBoundError(formatWalletError(error, 'Claim transaction failed.'));
    }
  }

  return (
    <article
      className={`card-porcelain-interactive flex min-w-0 flex-col justify-between gap-4 rounded-2xl p-5 ${className}`.trim()}
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate font-display text-lg font-extrabold text-ink">
              {vault.xHandle ? `@${vault.xHandle}` : shortenAddress(vault.handleHash)}
            </h3>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
              <Link
                href={`/token/${vault.token}`}
                className="inline-flex items-center rounded-lg border border-hairline bg-[var(--pour-surface-secondary)]/65 px-2 py-0.5 font-mono font-bold text-ink transition-colors hover:border-[var(--pour-border-strong)] hover:text-[var(--pour-accent-text)]"
              >
                ${vault.tokenSymbol}
              </Link>
              <CopyAddress address={vault.token} className="px-2 py-0.5 text-[11px]" />
            </div>
          </div>

          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold whitespace-nowrap ${
              isBound
                ? 'border-emerald-500/25 bg-emerald-500/10 text-[var(--pour-positive)]'
                : 'border-hairline bg-[var(--pour-surface-secondary)] text-ink'
            }`}
          >
            {isBound ? (
              <>
                <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>Linked to {shortenAddress(vault.boundWallet!)}</span>
              </>
            ) : (
              <>
                <Lock className="h-3 w-3 shrink-0 text-[var(--pour-accent)]" aria-hidden="true" />
                <span>Unclaimed Vault</span>
              </>
            )}
          </span>
        </div>

        <div className="rounded-2xl border border-[var(--pour-accent)]/25 bg-[var(--pour-accent-soft)] p-4">
          <p className="text-[11px] font-semibold tracking-wider text-ink-secondary uppercase">
            Unclaimed Creator Fees
          </p>
          <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-display text-2xl font-extrabold tabular-nums text-ink">
              {livePrice
                ? formatUsdForAsset(vault.unclaimedUsd, vault.quoteAsset, livePrice)
                : formatUsd(vault.unclaimedUsd)}
            </span>
            <span className="font-mono text-xs font-bold tabular-nums text-[var(--pour-accent-text)]">
              {formattedQuote} {quoteMeta.symbol}
            </span>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1 font-medium text-ink-secondary">
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>60-Day Claim Window</span>
            </span>
            <span
              className={`font-mono text-xs font-semibold tabular-nums ${
                expiry.expired
                  ? 'text-[var(--pour-negative)]'
                  : urgentWindow
                    ? 'text-[var(--pour-accent-text)]'
                    : 'text-ink'
              }`}
            >
              {expiry.label}
            </span>
          </div>

          <div
            role="progressbar"
            aria-label="60-day escrow time remaining"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={expiry.progressPercent}
            className="h-2 w-full overflow-hidden rounded-full bg-[var(--pour-surface-secondary)]"
          >
            <div
              className={`h-full rounded-full transition-all ${
                expiry.expired
                  ? 'bg-[var(--pour-negative)]'
                  : urgentWindow
                    ? 'bg-orange-500'
                    : 'bg-[var(--pour-accent)]'
              }`}
              style={{ width: `${expiry.progressPercent}%` }}
            />
          </div>
        </div>

        {boundError && (
          <div
            role="alert"
            className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-medium text-[var(--pour-accent-text)]"
          >
            {boundError}
          </div>
        )}

        {txHash &&
          (isReceiptError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-[var(--pour-negative)]"
            >
              <span className="inline-flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{receiptError?.message ?? 'Claim failed on-chain.'}</span>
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
              className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-[var(--pour-positive)]"
            >
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{isConfirmed ? 'Claimed!' : 'Claim pending...'}</span>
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
      </div>

      {isBoundToConnected ? (
        <button
          type="button"
          disabled={txBusy || !contractsReady || !onConfiguredChain || !hasUnclaimedBalance}
          onClick={() => {
            void handleClaimBound();
          }}
          className="btn-molten flex w-full cursor-pointer items-center justify-center rounded-xl px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-55"
        >
          {txBusy ? 'Claiming Linked Fees...' : 'Claim Linked Fees'}
        </button>
      ) : isBound ? (
        <button
          type="button"
          disabled
          className="btn-porcelain flex w-full cursor-not-allowed items-center justify-center rounded-xl px-4 py-2.5 text-xs text-ink-secondary opacity-70"
        >
          Linked to {shortenAddress(vault.boundWallet!)}
        </button>
      ) : (
        <button
          type="button"
          disabled={expiry.expired}
          onClick={() => onOpenClaimModal(vault)}
          className="btn-molten flex w-full cursor-pointer items-center justify-center rounded-xl px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-50"
        >
          {expiry.expired ? 'Expired · Sweepable to Buyback' : 'Verify @handle & Claim'}
        </button>
      )}
    </article>
  );
}
