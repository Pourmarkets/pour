'use client';

import { HARD_ASSET_CATALOG, HARD_ASSET_DIVIDEND_VAULT_ABI } from '@pour/shared';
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
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig } from '@/lib/config';
import { formatTokenAmount, formatUsd } from '@/lib/format';
import { EXPLORER_BASE } from '@/lib/launch';
import type { TokenSummary } from '@/lib/schemas';

const DECIMALS_BY_ADDRESS = new Map<string, number>(
  HARD_ASSET_CATALOG.map((asset) => [asset.address.toLowerCase(), asset.decimals]),
);

function resolveRewardDecimals(rewardAddress: string): number {
  if (rewardAddress.toLowerCase() === zeroAddress) return 18;
  return DECIMALS_BY_ADDRESS.get(rewardAddress.toLowerCase()) ?? 18;
}

export interface ClaimableDividendBoxProps {
  readonly token: TokenSummary;
  readonly className?: string;
}

/** Reads `HardAssetDividendVault.pendingReward` and provides 1-click `claim(token)` execution. */
export function ClaimableDividendBox({ token, className = '' }: ClaimableDividendBoxProps) {
  const mounted = useMounted();
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const webConfig = getWebConfig();
  const dividendVaultAddress = webConfig.contracts.dividendVault;
  const contractsReady = webConfig.contractsConfigured && dividendVaultAddress !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;
  const supportsDividends = token.vaultMode === 0 || token.vaultMode === 2;

  const { data: pendingData, refetch } = useReadContract({
    address: dividendVaultAddress,
    abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
    functionName: 'pendingReward',
    args: address ? [getAddress(token.address), address] : undefined,
    query: {
      enabled:
        mounted &&
        isConnected &&
        Boolean(address) &&
        contractsReady &&
        onConfiguredChain &&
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
    }
  }, [isConfirmed, refetch]);

  const rewardMeta = resolveAssetMeta(token.dividendRewardAsset);
  const rewardDecimals = resolveRewardDecimals(token.dividendRewardAsset);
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
      setClaimError(
        'Preview Mode: Configure NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS to claim hard-asset dividends on-chain.',
      );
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
      setClaimError(error instanceof Error ? error.message : 'Dividend claim failed.');
    }
  }

  return (
    <section
      aria-label="Claimable hard-asset dividends"
      className={`card-porcelain min-w-0 space-y-4 rounded-3xl p-5 ${className}`.trim()}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#FEF3C7] text-[#B45309]">
            <Coins className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h3 className="font-display text-sm font-extrabold text-[#141210]">
              Your Claimable Hard-Asset Dividends
            </h3>
            <p className="text-[11px] text-[#6B655D]">
              Total distributed: {formatUsd(token.totalDividendsUsd)}
            </p>
          </div>
        </div>

        {supportsDividends && <AssetBadge address={token.dividendRewardAsset} size="sm" />}
      </div>

      {!supportsDividends ? (
        <div className="rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] p-3.5 text-xs text-[#6B655D]">
          {token.vaultMode === 1
            ? 'Mode B X-Handle Escrow pool — 100% of creator fees accrue to the beneficiary X handle.'
            : token.vaultMode === 3
              ? 'Mode D Buyback & Burn pool — 100% of creator fees buy back and burn supply.'
              : 'Mode E Team Split pool — 100% of creator fees split across team wallets.'}
        </div>
      ) : (
        <>
          <div className="rounded-2xl border border-[#EAE2D6] bg-gradient-to-br from-[#FFFBEB] via-[#FAF7F2] to-[#F4EFE6] p-4">
            <p className="text-[11px] font-semibold tracking-wider text-[#6B655D] uppercase">
              Pending {rewardMeta.label} Balance
            </p>
            <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-[#141210]">
              {walletReady
                ? `${formatTokenAmount(pendingWei, rewardDecimals, 6)} ${rewardMeta.symbol}`
                : `— ${rewardMeta.symbol}`}
            </p>
            <p className="mt-1 text-xs text-[#6B655D]">
              {!walletReady
                ? 'Connect your wallet to inspect pending O(1) holder dividends.'
                : !contractsReady
                  ? 'Preview Mode active — live balances appear once HardAssetDividendVault deploys.'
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
              className="rounded-2xl border border-[#B45309]/25 bg-[#FEF3C7] px-3.5 py-2.5 text-xs font-medium text-[#92400E]"
            >
              {claimError}
            </div>
          )}

          {txHash && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#047857]/20 bg-[#ECFDF5] px-3.5 py-2.5 text-xs font-semibold text-[#047857]"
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
