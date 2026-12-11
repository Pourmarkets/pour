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
  ExternalLink,
  Gift,
  Rocket,
  Trophy,
  Users,
  Wallet,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { type Address, zeroAddress } from 'viem';
import {
  useAccount,
  useBalance,
  useChainId,
  useReadContract,
  useReadContracts,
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
import { formatCompactUsd, formatHypeFromWei, formatTokenAmount, formatUsd } from '@/lib/format';
import { DIRECT_QUOTE_OPTIONS, EXPLORER_BASE } from '@/lib/launch';
import { listPreviewTokens } from '@/lib/previewData';
import { buildReferralUrl } from '@/lib/referral';
import { formatWalletError } from '@/lib/walletError';

/** Dedicated Portfolio dashboard for wallet balances, token holdings, dividends, referrals, arena prizes, and team fees. */
export function PortfolioView() {
  const mounted = useMounted();
  const { address, isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const webConfig = getWebConfig();
  const [walletOpen, setWalletOpen] = useState(false);
  const [copiedRef, setCopiedRef] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);

  const showConnected = mounted && isConnected && Boolean(address);
  const onConfiguredChain = chainId === webConfig.chainId;
  const contractsReady = webConfig.contractsConfigured;

  const { data: nativeBalance, refetch: refetchNative } = useBalance({
    address,
    chainId: webConfig.chainId,
    query: { enabled: showConnected },
  });

  const { data: refClaimableRaw, refetch: refetchRef } = useReadContract({
    address: webConfig.contracts.referralVault,
    abi: REFERRAL_VAULT_ABI,
    functionName: 'claimable',
    args: address ? [address, zeroAddress] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled:
        showConnected &&
        contractsReady &&
        webConfig.contracts.referralVault !== zeroAddress,
    },
  });

  const { data: arenaPrizeRaw, refetch: refetchArena } = useReadContract({
    address: webConfig.contracts.dailyArena,
    abi: DAILY_ARENA_ABI,
    functionName: 'claimablePrizes',
    args: address ? [address] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled:
        showConnected &&
        contractsReady &&
        webConfig.contracts.dailyArena !== zeroAddress,
    },
  });

  const { data: teamClaimableRaw, refetch: refetchTeam } = useReadContract({
    address: webConfig.contracts.launchHook,
    abi: LAUNCH_HOOK_ABI,
    functionName: 'teamClaimable',
    args: address ? [address, zeroAddress] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled:
        showConnected &&
        contractsReady &&
        webConfig.contracts.launchHook !== zeroAddress,
    },
  });

  const erc20QuoteAssets = DIRECT_QUOTE_OPTIONS.filter((opt) => opt.address !== zeroAddress);

  const { data: erc20RefReads, refetch: refetchErc20Ref } = useReadContracts({
    contracts: address
      ? erc20QuoteAssets.map((asset) => ({
          address: webConfig.contracts.referralVault,
          abi: REFERRAL_VAULT_ABI,
          functionName: 'claimable' as const,
          args: [address, asset.address] as const,
          chainId: webConfig.chainId,
        }))
      : [],
    query: {
      enabled:
        showConnected &&
        contractsReady &&
        Boolean(address) &&
        webConfig.contracts.referralVault !== zeroAddress,
    },
  });

  const { data: erc20TeamReads, refetch: refetchErc20Team } = useReadContracts({
    contracts: address
      ? erc20QuoteAssets.map((asset) => ({
          address: webConfig.contracts.launchHook,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'teamClaimable' as const,
          args: [address, asset.address] as const,
          chainId: webConfig.chainId,
        }))
      : [],
    query: {
      enabled:
        showConnected &&
        contractsReady &&
        Boolean(address) &&
        webConfig.contracts.launchHook !== zeroAddress,
    },
  });

  const { data: tokensResult } = useQuery({
    queryKey: pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 24 }),
    queryFn: () => fetchTokens({ filter: 'all', sort: 'trending', limit: 24 }),
    placeholderData: () => ({
      data: listPreviewTokens({ filter: 'all', sort: 'trending', limit: 24 }),
      isPreview: true,
    }),
  });

  const { writeContractAsync, data: claimTxHash, isPending: isClaimWriting } = useWriteContract();
  const { isLoading: isClaimConfirming, isSuccess: isClaimConfirmed } =
    useWaitForTransactionReceipt({ hash: claimTxHash });

  useEffect(() => {
    if (!isClaimConfirmed) return;
    void refetchNative();
    void refetchRef();
    void refetchArena();
    void refetchTeam();
    void refetchErc20Ref();
    void refetchErc20Team();
  }, [
    isClaimConfirmed,
    refetchArena,
    refetchErc20Ref,
    refetchErc20Team,
    refetchNative,
    refetchRef,
    refetchTeam,
  ]);

  const refClaimable = typeof refClaimableRaw === 'bigint' ? refClaimableRaw : 0n;
  const arenaPrize = typeof arenaPrizeRaw === 'bigint' ? arenaPrizeRaw : 0n;
  const teamClaimable = typeof teamClaimableRaw === 'bigint' ? teamClaimableRaw : 0n;
  const totalClaimableHype = refClaimable + arenaPrize + teamClaimable;

  const erc20Claimables = erc20QuoteAssets
    .map((asset, idx) => {
      const refRes = erc20RefReads?.[idx]?.result;
      const teamRes = erc20TeamReads?.[idx]?.result;
      return {
        asset,
        refWei: typeof refRes === 'bigint' ? refRes : 0n,
        teamWei: typeof teamRes === 'bigint' ? teamRes : 0n,
      };
    })
    .filter((entry) => entry.refWei > 0n || entry.teamWei > 0n);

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

  async function handleClaim(
    kind: 'referral' | 'arena' | 'team',
    assetAddress: Address = zeroAddress,
  ): Promise<void> {
    setClaimError(null);
    if (!showConnected || !contractsReady) return;
    if (!onConfiguredChain) {
      setClaimError(`Switch your wallet to ${webConfig.chain.name} (${webConfig.chainId}) to claim.`);
      return;
    }
    try {
      if (kind === 'referral') {
        await writeContractAsync({
          address: webConfig.contracts.referralVault,
          abi: REFERRAL_VAULT_ABI,
          functionName: 'claim',
          args: [assetAddress],
        });
      } else if (kind === 'arena') {
        await writeContractAsync({
          address: webConfig.contracts.dailyArena,
          abi: DAILY_ARENA_ABI,
          functionName: 'claimPrize',
        });
      } else {
        await writeContractAsync({
          address: webConfig.contracts.launchHook,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'claimTeamFees',
          args: [assetAddress],
        });
      }
    } catch (error) {
      setClaimError(formatWalletError(error, 'Claim transaction failed.'));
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
                  Claim your top-5 referrer prizes from the Daily Arena and any Team/CTO fee shares
                  anytime on-chain.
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
              <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs font-medium text-[var(--pour-positive)]">
                <span>Claim confirmed on {webConfig.chain.name}.</span>
                {claimTxHash && (
                  <a
                    href={`${EXPLORER_BASE}/tx/${claimTxHash}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono underline"
                  >
                    <span>Explorer</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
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
                      refClaimable === 0n ||
                      isClaimWriting ||
                      isClaimConfirming ||
                      !contractsReady ||
                      !onConfiguredChain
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
                      arenaPrize === 0n ||
                      isClaimWriting ||
                      isClaimConfirming ||
                      !contractsReady ||
                      !onConfiguredChain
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
                      teamClaimable === 0n ||
                      isClaimWriting ||
                      isClaimConfirming ||
                      !contractsReady ||
                      !onConfiguredChain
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

              {erc20Claimables.length > 0 && (
                <div className="card-porcelain divide-y divide-[var(--pour-border)] overflow-hidden rounded-2xl">
                  {erc20Claimables.map(({ asset, refWei, teamWei }) => (
                    <div
                      key={asset.address}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="flex items-center gap-2.5">
                        <AssetBadge address={asset.address} size="sm" />
                        <span className="font-mono text-xs text-ink-secondary">
                          {refWei > 0n
                            ? `Ref: ${formatTokenAmount(refWei, asset.decimals, 4)} ${asset.symbol}`
                            : ''}
                          {refWei > 0n && teamWei > 0n ? ' · ' : ''}
                          {teamWei > 0n
                            ? `Team: ${formatTokenAmount(teamWei, asset.decimals, 4)} ${asset.symbol}`
                            : ''}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        {refWei > 0n && (
                          <button
                            type="button"
                            disabled={isClaimWriting || isClaimConfirming || !onConfiguredChain}
                            onClick={() => {
                              void handleClaim('referral', asset.address);
                            }}
                            className="btn-porcelain cursor-pointer rounded-lg px-3 py-1.5 text-xs disabled:opacity-45"
                          >
                            Claim {asset.symbol} Ref
                          </button>
                        )}
                        {teamWei > 0n && (
                          <button
                            type="button"
                            disabled={isClaimWriting || isClaimConfirming || !onConfiguredChain}
                            onClick={() => {
                              void handleClaim('team', asset.address);
                            }}
                            className="btn-porcelain cursor-pointer rounded-lg px-3 py-1.5 text-xs disabled:opacity-45"
                          >
                            Claim {asset.symbol} Team
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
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
