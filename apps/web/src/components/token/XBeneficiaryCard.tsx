'use client';

import { POUR_LENS_ABI } from '@pour/shared';
import { keepPreviousData } from '@tanstack/react-query';
import { ArrowRight, AtSign, Clock, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { type Hex, getAddress, zeroAddress } from 'viem';
import { useReadContract } from 'wagmi';
import { resolveAssetMeta } from '@/components/ui/AssetBadge';
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig, hasCoreContracts, resolveWebDeployment } from '@/lib/config';
import { formatTokenAmount, shortenAddress } from '@/lib/format';
import type { PourLensXVaultOverview } from '@/lib/lens';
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
  const tokenDeployment = resolveWebDeployment(webConfig, token.deployment);
  const pourLensAddress = tokenDeployment.contracts.pourLens;
  const contractsReady =
    hasCoreContracts(tokenDeployment.contracts) && pourLensAddress !== zeroAddress;
  const handleHash = token.xHandleHash as Hex;

  const { data: xVaultOverviewData } = useReadContract({
    address: pourLensAddress,
    abi: POUR_LENS_ABI,
    functionName: 'getXVaultOverview',
    args: [getAddress(token.address), handleHash, getAddress(token.quoteAsset)],
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady && isXMode,
      placeholderData: keepPreviousData,
    },
  });

  if (!isXMode) {
    return null;
  }

  const xVaultOverview = xVaultOverviewData as PourLensXVaultOverview | undefined;
  const boundWallet =
    xVaultOverview && getAddress(xVaultOverview.boundWallet) !== zeroAddress
      ? getAddress(xVaultOverview.boundWallet)
      : null;
  const unclaimedWei = xVaultOverview ? xVaultOverview.unclaimed : 0n;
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
