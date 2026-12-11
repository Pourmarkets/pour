'use client';

import { HARD_ASSET_DIVIDEND_VAULT_ABI } from '@pour/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Coins, ExternalLink, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getAddress, zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useReadContract,
  useWaitForTransactionReceipt,
  useWriteContract,
} from 'wagmi';
import { AssetBadge, resolveAssetMeta } from '@/components/ui/AssetBadge';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig } from '@/lib/config';
import { formatTokenAmount, formatUsd } from '@/lib/format';
import { EXPLORER_BASE } from '@/lib/launch';
import { getAssetDecimals } from '@/lib/pool';
import type { TokenSummary } from '@/lib/schemas';
import { formatWalletError } from '@/lib/walletError';

export interface ClaimableDividendBoxProps {
  readonly token: TokenSummary;
  readonly className?: string;
}

/** Reads `HardAssetDividendVault.pendingReward` and provides 1-click `claim(token)` execution. */
export function ClaimableDividendBox({ token, className = '' }: ClaimableDividendBoxProps) {
  const mounted = useMounted();
  const queryClient = useQueryClient();
  const { address, isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const webConfig = getWebConfig();
  const dividendVaultAddress = webConfig.contracts.dividendVault;
  const contractsReady = webConfig.contractsConfigured && dividendVaultAddress !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;
  const supportsDividends = token.vaultMode === 0 || token.vaultMode === 2 || token.vaultMode === 5;

  const { data: pendingData, refetch } = useReadContract({
    address: dividendVaultAddress,
    abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
    functionName: 'pendingReward',
    args: address ? [getAddress(token.address), address] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled:
        mounted &&
        isConnected &&
        Boolean(address) &&
        contractsReady &&
        supportsDividends,
    },
  });

  const { writeContractAsync, data: txHash, isPending: isWriting } = useWriteContract();
  const { isLoading: isConfirming, isSuccess: isConfirmed } = useWaitForTransactionReceipt({
    hash: txHash,
  });

  const [claimError, setClaimError] = useState<string | null>(null);

  useEffect(() => {
    if (isConfirmed) {
      void refetch();
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(token.address) });
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
    }
  }, [isConfirmed, queryClient, refetch, token.address]);

  const rewardMeta = resolveAssetMeta(token.dividendRewardAsset);
  const rewardDecimals = getAssetDecimals(token.dividendRewardAsset);
  const pendingWei = typeof pendingData === 'bigint' ? pendingData : 0n;
  const walletReady = mounted && isConnected && Boolean(address);
  const txBusy = isWriting || isConfirming;

  async function handleClaimDividends(): Promise<void> {
    setClaimError(null);
    if (!supportsDividends) {
      setClaimError('This pool routes creator fees without a hard-asset dividend vault.');
      return;
    }
    if (!contractsReady) {
      setClaimError('Preview mode — dividend claims open once POUR contracts deploy on Elysium.');
      return;
    }
    if (!walletReady) {
      setClaimError('Connect your wallet in the top bar to claim your dividends.');
      return;
    }
    if (!onConfiguredChain) {
      setClaimError(`Switch wallet to ${webConfig.chain.name} (${webConfig.chainId}) to claim.`);
      return;
    }

    try {
      await writeContractAsync({
        address: dividendVaultAddress,
        abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
        functionName: 'claim',
        args: [getAddress(token.address)],
      });
    } catch (error) {
      setClaimError(formatWalletError(error, 'Dividend claim failed.'));
    }
  }

  return (
    <section
      aria-label="Claimable hard-asset dividends"
      className={`card-porcelain min-w-0 space-y-4 rounded-2xl p-5 ${className}`.trim()}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--pour-accent-soft)] text-[var(--pour-accent)]">
            <Coins className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h3 className="font-display text-sm font-extrabold text-ink">
              Your Claimable Hard-Asset Dividends
            </h3>
            <p className="text-[11px] text-ink-secondary">
              Total distributed: {formatUsd(token.totalDividendsUsd)}
            </p>
          </div>
        </div>

        {supportsDividends && <AssetBadge address={token.dividendRewardAsset} size="sm" />}
      </div>

      {!supportsDividends ? (
        <div className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-3.5 text-xs text-ink-secondary">
          {token.vaultMode === 1
            ? 'X Creator Vault — 100% of creator fees are held for the tagged X handle.'
            : token.vaultMode === 3
              ? 'Buyback & Burn vault — 100% of creator fees buy back and burn supply.'
              : 'Team / CTO Split vault — 100% of creator fees split across team wallets.'}
        </div>
      ) : (
        <>
          <div className="rounded-2xl border border-[var(--pour-accent)]/25 bg-[var(--pour-accent-soft)] p-4">
            <p className="text-[11px] font-semibold tracking-wider text-ink-secondary uppercase">
              Pending {rewardMeta.label} Balance
            </p>
            <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-ink">
              {walletReady
                ? `${formatTokenAmount(pendingWei, rewardDecimals, 6)} ${rewardMeta.symbol}`
                : `— ${rewardMeta.symbol}`}
            </p>
            <p className="mt-1 text-xs text-ink-secondary">
              {!walletReady
                ? 'Connect your wallet to check your claimable dividends.'
                : !contractsReady
                  ? 'Preview mode — live balances appear once POUR contracts deploy.'
                  : !onConfiguredChain
                    ? `Switch wallet to ${webConfig.chain.name} (${webConfig.chainId}).`
                    : pendingWei > 0n
                      ? `Ready to claim ${rewardMeta.symbol} directly to your wallet.`
                      : `Hold $${token.symbol} to earn automatic ${rewardMeta.label} distributions.`}
            </p>
          </div>

          {claimError && (
            <div
              role="alert"
              className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs font-medium text-[var(--pour-accent-text)]"
            >
              {claimError}
            </div>
          )}

          {txHash && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-semibold text-[var(--pour-positive)]"
            >
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{isConfirmed ? 'Dividends claimed!' : 'Claim pending...'}</span>
              </span>
              <a
                href={`${EXPLORER_BASE}/tx/${txHash}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono underline"
              >
                <span>Explorer</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          )}

          <button
            type="button"
            disabled={
              txBusy ||
              !walletReady ||
              !contractsReady ||
              !onConfiguredChain ||
              pendingWei === 0n
            }
            onClick={() => {
              void handleClaimDividends();
            }}
            className="btn-molten flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm disabled:cursor-not-allowed disabled:opacity-55"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            <span>{txBusy ? 'Claiming Dividends...' : 'Claim Dividends'}</span>
          </button>
        </>
      )}
    </section>
  );
}
