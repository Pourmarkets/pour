'use client';

import {
  DAILY_ARENA_ABI,
  LAUNCH_HOOK_ABI,
  REFERRAL_VAULT_ABI,
} from '@pour/shared';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight,
  Check,
  Coins,
  Copy,
  Gift,
  Rocket,
  Trophy,
  Users,
  Wallet,
} from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { zeroAddress } from 'viem';
import {
  useAccount,
  useBalance,
  useChainId,
  useReadContract,
  useWaitForTransactionReceipt,
  useWriteContract,
} from 'wagmi';
import { WalletModal } from '@/components/layout/WalletModal';
import { EditorialReveal } from '@/components/motion/MotionPrimitives';
import { AssetBadge } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { fetchTokens } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { formatCompactUsd, formatHypeFromWei, formatUsd } from '@/lib/format';
import { listPreviewTokens } from '@/lib/previewData';
import { buildReferralUrl } from '@/lib/referral';

/** Dedicated Portfolio dashboard for wallet balances, token holdings, dividends, referrals, arena prizes, and team fees. */
export function PortfolioView() {
  const mounted = useMounted();
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const webConfig = getWebConfig();
  const [walletOpen, setWalletOpen] = useState(false);
  const [copiedRef, setCopiedRef] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);

  const showConnected = mounted && isConnected && Boolean(address);
  const onConfiguredChain = chainId === webConfig.chainId;
  const contractsReady = webConfig.contractsConfigured;

  const { data: nativeBalance } = useBalance({
    address,
    query: { enabled: showConnected },
  });

  const { data: refClaimableRaw, refetch: refetchRef } = useReadContract({
    address: webConfig.contracts.referralVault,
    abi: REFERRAL_VAULT_ABI,
    functionName: 'claimable',
    args: address ? [address, zeroAddress] : undefined,
    query: {
      enabled:
        showConnected &&
        contractsReady &&
        onConfiguredChain &&
        webConfig.contracts.referralVault !== zeroAddress,
    },
  });

  const { data: arenaPrizeRaw, refetch: refetchArena } = useReadContract({
    address: webConfig.contracts.dailyArena,
    abi: DAILY_ARENA_ABI,
    functionName: 'claimablePrizes',
    args: address ? [address] : undefined,
    query: {
      enabled:
        showConnected &&
        contractsReady &&
        onConfiguredChain &&
        webConfig.contracts.dailyArena !== zeroAddress,
    },
  });

  const { data: teamClaimableRaw, refetch: refetchTeam } = useReadContract({
    address: webConfig.contracts.launchHook,
    abi: LAUNCH_HOOK_ABI,
    functionName: 'teamClaimable',
    args: address ? [address, zeroAddress] : undefined,
    query: {
      enabled:
        showConnected &&
        contractsReady &&
        onConfiguredChain &&
        webConfig.contracts.launchHook !== zeroAddress,
    },
  });

  const { data: tokensResult } = useQuery({
    queryKey: pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 8 }),
    queryFn: () => fetchTokens({ filter: 'all', sort: 'trending', limit: 8 }),
    placeholderData: () => ({
      data: listPreviewTokens({ filter: 'all', sort: 'trending', limit: 8 }),
      isPreview: true,
    }),
  });

  const { writeContractAsync, data: claimTxHash, isPending: isClaimWriting } = useWriteContract();
  const { isLoading: isClaimConfirming, isSuccess: isClaimConfirmed } =
    useWaitForTransactionReceipt({ hash: claimTxHash });

  const refClaimable = typeof refClaimableRaw === 'bigint' ? refClaimableRaw : 0n;
  const arenaPrize = typeof arenaPrizeRaw === 'bigint' ? arenaPrizeRaw : 0n;
  const teamClaimable = typeof teamClaimableRaw === 'bigint' ? teamClaimableRaw : 0n;
  const totalClaimableHype = refClaimable + arenaPrize + teamClaimable;

  const referralLink =
    showConnected && address ? buildReferralUrl(webConfig.siteUrl, '/', address) : null;

  const myLaunchedTokens = (tokensResult?.data.items ?? []).filter(
    (t) => address && t.creator.toLowerCase() === address.toLowerCase(),
  );
  const activeMarkets = tokensResult?.data.items.slice(0, 6) ?? [];

  async function handleCopyReferral(): Promise<void> {
    if (!referralLink || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(referralLink);
      setCopiedRef(true);
      setTimeout(() => setCopiedRef(false), 1_800);
    } catch {
      // Ignore clipboard failures
    }
  }

  async function handleClaim(kind: 'referral' | 'arena' | 'team'): Promise<void> {
    setClaimError(null);
    if (!showConnected || !contractsReady || !onConfiguredChain) return;
    try {
      if (kind === 'referral') {
        await writeContractAsync({
          address: webConfig.contracts.referralVault,
          abi: REFERRAL_VAULT_ABI,
          functionName: 'claim',
          args: [zeroAddress],
        });
        void refetchRef();
      } else if (kind === 'arena') {
        await writeContractAsync({
          address: webConfig.contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'claimPrize',
        });
        void refetchArena();
      } else {
        await writeContractAsync({
          address: webConfig.contracts.launchHook,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'claimTeamFees',
          args: [zeroAddress],
        });
        void refetchTeam();
      }
    } catch (error) {
      setClaimError(error instanceof Error ? error.message : 'Claim transaction failed.');
    }
  }

  return (
    <>
      <div className="space-y-8">
        <EditorialReveal>
          <header className="flex flex-col gap-3 border-b border-hairline pb-6 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="font-serif-editorial text-4xl text-ink sm:text-5xl">Portfolio</h1>
              <p className="mt-1.5 text-sm text-ink-secondary">
                Track your Elysium holdings, hard-asset dividends, referral earnings, and Daily
                Arena prizes in one place.
              </p>
            </div>

            {showConnected && address ? (
              <CopyAddress address={address} />
            ) : (
              <button
                type="button"
                onClick={() => setWalletOpen(true)}
                className="btn-editorial-primary inline-flex cursor-pointer items-center gap-2 self-start rounded-xl px-5 py-2.5 text-sm sm:self-auto"
              >
                <Wallet className="h-4 w-4" aria-hidden="true" />
                <span>Connect Wallet</span>
              </button>
            )}
          </header>
        </EditorialReveal>

        {!showConnected ? (
          <div className="space-y-6">
            <div className="card-porcelain rounded-2xl p-8 text-center sm:p-12">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)] text-[var(--pour-accent)]">
                <Wallet className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="mt-4 font-serif-editorial text-3xl text-ink">
                Connect your wallet to view balances
              </h2>
              <p className="mx-auto mt-2 max-w-md text-sm text-ink-secondary">
                Claim hard-asset dividends, withdraw instant 25% referral kickbacks, and manage your
                launched pools directly on Kinetiq Elysium.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setWalletOpen(true)}
                  className="btn-molten inline-flex cursor-pointer items-center gap-2 rounded-xl px-5 py-2.5 text-sm"
                >
                  <Wallet className="h-4 w-4" aria-hidden="true" />
                  <span>Connect Wallet</span>
                </button>
                <Link
                  href="/"
                  className="btn-porcelain inline-flex items-center rounded-xl px-4 py-2.5 text-sm"
                >
                  Explore Markets
                </Link>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="card-porcelain rounded-2xl p-5">
                <Coins className="h-4 w-4 text-[var(--pour-accent)]" aria-hidden="true" />
                <h3 className="mt-3 text-sm font-semibold text-ink">Hard-Asset Dividends</h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                  Every trade in a dividend pool streams real assets like SpaceX, NVIDIA, or kHYPE
                  directly to holders. Claim anytime on-chain.
                </p>
              </div>
              <div className="card-porcelain rounded-2xl p-5">
                <Gift className="h-4 w-4 text-[var(--pour-accent)]" aria-hidden="true" />
                <h3 className="mt-3 text-sm font-semibold text-ink">Instant 25% Referrals</h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                  Share any pourmarkets.xyz link with your wallet address and earn 25% of protocol
                  fees in the exact same block.
                </p>
              </div>
              <div className="card-porcelain rounded-2xl p-5">
                <Trophy className="h-4 w-4 text-[var(--pour-accent)]" aria-hidden="true" />
                <h3 className="mt-3 text-sm font-semibold text-ink">Daily Arena &amp; Team Splits</h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                  Pull-claim your top-5 referrer prizes from the 24h HYPE Arena and any Team/CTO
                  creator fee allocations.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            {/* KPI Summary Strip */}
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
              <div className="card-porcelain rounded-2xl p-4">
                <p className="text-xs text-ink-secondary">Native HYPE Balance</p>
                <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-ink">
                  {nativeBalance ? `${formatHypeFromWei(nativeBalance.value, 3)} HYPE` : '0 HYPE'}
                </p>
              </div>

              <div className="card-porcelain rounded-2xl p-4">
                <p className="text-xs text-ink-secondary">Total Claimable HYPE</p>
                <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[var(--pour-positive)]">
                  {formatHypeFromWei(totalClaimableHype, 4)} HYPE
                </p>
              </div>

              <div className="card-porcelain rounded-2xl p-4">
                <p className="text-xs text-ink-secondary">Your Launches</p>
                <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-ink">
                  {myLaunchedTokens.length}
                </p>
              </div>

              <div className="card-porcelain flex flex-col justify-between rounded-2xl p-4">
                <p className="text-xs text-ink-secondary">Your Referral Link (25% Fee)</p>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-xs text-ink">
                    {referralLink ?? 'pourmarkets.xyz'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void handleCopyReferral();
                    }}
                    className="btn-porcelain inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[11px]"
                  >
                    {copiedRef ? (
                      <>
                        <Check className="h-3 w-3 text-[var(--pour-positive)]" aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

            {claimError && (
              <div
                role="alert"
                className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs font-medium text-[var(--pour-negative)]"
              >
                {claimError}
              </div>
            )}

            {isClaimConfirmed && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs font-medium text-[var(--pour-positive)]">
                Claim confirmed on Kinetiq Elysium.
              </div>
            )}

            {/* Direct On-Chain Claims */}
            <section aria-label="Claimable protocol rewards" className="space-y-3">
              <h2 className="font-serif-editorial text-2xl text-ink">Claimable Rewards</h2>
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
                <div className="card-porcelain flex flex-col justify-between gap-4 rounded-2xl p-5">
                  <div>
                    <div className="flex items-center gap-2 text-xs font-medium text-ink-secondary">
                      <Gift className="h-3.5 w-3.5 text-[var(--pour-accent)]" aria-hidden="true" />
                      <span>Referral Kickbacks</span>
                    </div>
                    <p className="mt-2 font-mono text-xl font-bold tabular-nums text-ink">
                      {formatHypeFromWei(refClaimable, 4)} HYPE
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={
                      refClaimable === 0n || isClaimWriting || isClaimConfirming || !contractsReady
                    }
                    onClick={() => {
                      void handleClaim('referral');
                    }}
                    className="btn-molten inline-flex w-full cursor-pointer items-center justify-center rounded-xl px-4 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {refClaimable > 0n ? 'Claim Referrals' : 'Nothing to claim'}
                  </button>
                </div>

                <div className="card-porcelain flex flex-col justify-between gap-4 rounded-2xl p-5">
                  <div>
                    <div className="flex items-center gap-2 text-xs font-medium text-ink-secondary">
                      <Trophy className="h-3.5 w-3.5 text-[var(--pour-accent)]" aria-hidden="true" />
                      <span>Daily Arena Prizes</span>
                    </div>
                    <p className="mt-2 font-mono text-xl font-bold tabular-nums text-ink">
                      {formatHypeFromWei(arenaPrize, 4)} HYPE
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={
                      arenaPrize === 0n || isClaimWriting || isClaimConfirming || !contractsReady
                    }
                    onClick={() => {
                      void handleClaim('arena');
                    }}
                    className="btn-molten inline-flex w-full cursor-pointer items-center justify-center rounded-xl px-4 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {arenaPrize > 0n ? 'Claim Arena Prize' : 'Nothing to claim'}
                  </button>
                </div>

                <div className="card-porcelain flex flex-col justify-between gap-4 rounded-2xl p-5">
                  <div>
                    <div className="flex items-center gap-2 text-xs font-medium text-ink-secondary">
                      <Users className="h-3.5 w-3.5 text-[var(--pour-accent)]" aria-hidden="true" />
                      <span>Team / CTO Split Fees</span>
                    </div>
                    <p className="mt-2 font-mono text-xl font-bold tabular-nums text-ink">
                      {formatHypeFromWei(teamClaimable, 4)} HYPE
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={
                      teamClaimable === 0n || isClaimWriting || isClaimConfirming || !contractsReady
                    }
                    onClick={() => {
                      void handleClaim('team');
                    }}
                    className="btn-molten inline-flex w-full cursor-pointer items-center justify-center rounded-xl px-4 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {teamClaimable > 0n ? 'Claim Team Fees' : 'Nothing to claim'}
                  </button>
                </div>
              </div>
            </section>

            {/* Quick Access to Active Dividend Markets */}
            <section aria-label="Active dividend markets" className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-serif-editorial text-2xl text-ink">Active Dividend Pools</h2>
                <Link
                  href="/launch"
                  className="inline-flex items-center gap-1 text-xs font-medium text-ink-secondary hover:text-ink"
                >
                  <Rocket className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Launch new pool</span>
                </Link>
              </div>

              <div className="card-porcelain overflow-hidden rounded-2xl">
                <div className="divide-y divide-[var(--pour-border)]">
                  {activeMarkets.map((token) => (
                    <div
                      key={token.address}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-[var(--pour-surface-secondary)]/50"
                    >
                      <Link
                        href={`/token/${token.address}`}
                        className="flex min-w-0 items-center gap-3"
                      >
                        <TokenAvatar
                          symbol={token.symbol}
                          name={token.name}
                          imageUrl={token.imageUrl}
                          size={34}
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-ink">{token.name}</p>
                          <p className="font-mono text-[11px] text-ink-muted">${token.symbol}</p>
                        </div>
                      </Link>

                      <div className="flex flex-wrap items-center gap-3">
                        {token.dividendRewardAsset.toLowerCase() !== zeroAddress && (
                          <AssetBadge address={token.dividendRewardAsset} size="sm" />
                        )}
                        <div className="text-right">
                          <p className="font-mono text-xs font-semibold tabular-nums text-ink">
                            {formatCompactUsd(token.marketCapUsd)} MC
                          </p>
                          <p className="font-mono text-[11px] tabular-nums text-[var(--pour-positive)]">
                            {formatUsd(token.totalDividendsUsd)} paid
                          </p>
                        </div>
                        <Link
                          href={`/token/${token.address}`}
                          className="btn-porcelain inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs"
                        >
                          <span>Manage</span>
                          <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
        )}
      </div>

      <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
