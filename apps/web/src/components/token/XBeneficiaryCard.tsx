'use client';

import { SOCIAL_FEE_VAULT_ABI } from '@pour/shared';
import { ArrowRight, AtSign, Clock, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { useReadContract } from 'wagmi';
import { resolveAssetMeta } from '@/components/ui/AssetBadge';
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig } from '@/lib/config';
import { formatTokenAmount, shortenAddress } from '@/lib/format';
import { getAssetDecimals } from '@/lib/pool';
import type { TokenSummary } from '@/lib/schemas';

export interface XBeneficiaryCardProps {
  readonly token: TokenSummary;
  readonly className?: string;
}

/** Displays X-handle escrow beneficiary details, 60-day burn window badge, and `/claim` link for Mode B & C pools. */
export function XBeneficiaryCard({ token, className = '' }: XBeneficiaryCardProps) {
  const mounted = useMounted();
  const isXMode = token.vaultMode === 1 || token.vaultMode === 2;
  const webConfig = getWebConfig();
  const socialVaultAddress = webConfig.contracts.socialFeeVault;
  const contractsReady = webConfig.contractsConfigured && socialVaultAddress !== zeroAddress;
  const handleHash = token.xHandleHash as Hex;

  const { data: boundWalletData } = useReadContract({
    address: socialVaultAddress,
    abi: SOCIAL_FEE_VAULT_ABI,
    functionName: 'boundWallet',
    args: [handleHash],
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady && isXMode,
    },
  });

  const { data: unclaimedData } = useReadContract({
    address: socialVaultAddress,
    abi: SOCIAL_FEE_VAULT_ABI,
    functionName: 'unclaimed',
    args: [getAddress(token.address), handleHash, getAddress(token.quoteAsset)],
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady && isXMode,
    },
  });

  if (!isXMode) {
    return null;
  }

  const boundWallet =
    typeof boundWalletData === 'string' && getAddress(boundWalletData) !== zeroAddress
      ? getAddress(boundWalletData as Address)
      : null;
  const unclaimedWei = typeof unclaimedData === 'bigint' ? unclaimedData : 0n;
  const handleLabel = token.xHandle ? `@${token.xHandle}` : shortenAddress(token.xHandleHash);
  const quoteMeta = resolveAssetMeta(token.quoteAsset);
  const quoteDecimals = getAssetDecimals(token.quoteAsset);
  const quoteMaxFractionDigits = quoteDecimals === 8 ? 6 : 4;

  return (
    <section
      aria-label="X-Handle fee beneficiary"
      className={`card-porcelain min-w-0 space-y-4 rounded-2xl p-5 ${className}`.trim()}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--pour-ink)] text-[var(--pour-canvas)]">
            <AtSign className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-sm font-extrabold text-ink">
              X-Handle Beneficiary
            </h3>
            <p className="truncate font-mono text-xs font-bold text-[var(--pour-accent-text)]">{handleLabel}</p>
          </div>
        </div>

        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-bold text-[var(--pour-accent-text)]">
          <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>60-Day Burn Window</span>
        </span>
      </div>

      <div className="space-y-1.5 rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-3.5 text-xs">
        <p className="text-ink-secondary">
          {token.vaultMode === 2
            ? '50% of creator swap fees are held on-chain for this X handle.'
            : '100% of creator swap fees are held on-chain for this X handle.'}
        </p>

        {boundWallet ? (
          <p className="flex items-center gap-1.5 font-semibold text-[var(--pour-positive)]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Linked to {shortenAddress(boundWallet)}</span>
          </p>
        ) : (
          <p className="text-[11px] text-ink-secondary">
            Awaiting X sign-in to link payout wallet.
          </p>
        )}

        {contractsReady && unclaimedWei > 0n && (
          <p className="font-mono text-xs font-bold tabular-nums text-ink">
            Escrowed: {formatTokenAmount(unclaimedWei, quoteDecimals, quoteMaxFractionDigits)}{' '}
            {quoteMeta.symbol}
          </p>
        )}
      </div>

      <Link
        href="/claim"
        className="btn-porcelain flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-bold"
      >
        <span>Verify &amp; Claim on /claim</span>
        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
      </Link>
    </section>
  );
}
