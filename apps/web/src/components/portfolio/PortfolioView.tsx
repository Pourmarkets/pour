'use client';

import {
  DAILY_ARENA_ABI,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  LAUNCH_HOOK_ABI,
  POUR_LENS_ABI,
  REFERRAL_VAULT_ABI,
  getExplorerTxUrl,
} from '@pour/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { useEffect, useMemo, useState } from 'react';
import { type Address, getAddress, zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useReadContract,
  useWaitForTransactionReceipt,
  useWriteContract,
} from 'wagmi';
import { WalletModal } from '@/components/layout/WalletModal';
import { AssetBadge, resolveAssetMeta } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { FreshnessPill } from '@/components/ui/FreshnessPill';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useOnChainHypeUsdSlot0 } from '@/hooks/usePourLens';
import { fetchClaims, fetchStats, fetchTokens } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { formatHypeFromWei, formatTokenAmount } from '@/lib/format';
import { DIRECT_QUOTE_OPTIONS } from '@/lib/launch';
import {
  LENS_QUOTE_ASSETS,
  type PourLensAccountPortfolio,
  resolveEffectiveLiveHypeUsd,
} from '@/lib/lens';
import { formatUsdForAsset, getAssetDecimals } from '@/lib/pool';
import { buildReferralUrl } from '@/lib/referral';
import type { ClaimKind } from '@/lib/schemas';
import { formatWalletError } from '@/lib/walletError';

const CLAIM_KIND_LABELS: Record<ClaimKind, string> = {
  dividend: 'Dividend',
  social: 'X Escrow',
  referral: 'Referral',
  arena: 'Arena Prize',
  team: 'Team Fee',
};

function claimFractionDigits(decimals: number): number {
  return decimals === 8 ? 6 : decimals === 6 ? 2 : 4;
}

/** Dedicated Portfolio dashboard for wallet balances, token holdings, dividends, referrals, arena prizes, and team fees. */
export function PortfolioView() {
  const mounted = useMounted();
  const queryClient = useQueryClient();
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
  const pourLensAddress = webConfig.contracts.pourLens;
  const lensReady = pourLensAddress !== zeroAddress;

  const { connected: streamConnected } = useLiveStream({
    subscribeArena: false,
    subscribeDividends: true,
    subscribeClaims: true,
    enabled: showConnected && webConfig.appLive,
  });

  const tokensQuery = useQuery({
    queryKey: pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 24 }),
    queryFn: () => fetchTokens({ filter: 'all', sort: 'trending', limit: 24 }),
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });
  const tokensResult = tokensQuery.data;

  const claimsQuery = useQuery({
    queryKey: pourQueryKeys.claims(address ? { account: address, limit: 20 } : undefined),
    queryFn: () => fetchClaims({ account: address!, limit: 20 }),
    enabled: showConnected && Boolean(address) && webConfig.appLive,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: streamConnected ? false : 15_000,
  });

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });
  const { sqrtPriceX96: onChainHypeSqrtPriceX96 } = useOnChainHypeUsdSlot0(showConnected);
  const livePrice = resolveEffectiveLiveHypeUsd({
    stats: statsQuery.data?.data ?? null,
    onChainSqrtPriceX96: onChainHypeSqrtPriceX96,
  });

  const indexedTokens = useMemo(() => tokensResult?.data.items ?? [], [tokensResult]);
  const candidateTokenAddresses = useMemo(
    () => indexedTokens.map((t) => getAddress(t.address)),
    [indexedTokens],
  );

  const { data: portfolioData, refetch: refetchPortfolio } = useReadContract({
    address: pourLensAddress,
    abi: POUR_LENS_ABI,
    functionName: 'getAccountPortfolio',
    args: address ? [address, candidateTokenAddresses, LENS_QUOTE_ASSETS] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled: showConnected && Boolean(address) && lensReady,
      placeholderData: keepPreviousData,
    },
  });

  const {
    writeContractAsync,
    data: claimTxHash,
    isPending: isClaimWriting,
    reset: resetWrite,
  } = useWriteContract();
  const { isLoading: isClaimConfirming, isSuccess: isClaimConfirmed } =
    useWaitForTransactionReceipt({ hash: claimTxHash });

  useEffect(() => {
    if (!isClaimConfirmed) return;
    void refetchPortfolio();
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.claimsAll() });
  }, [isClaimConfirmed, queryClient, refetchPortfolio]);

  const lensPortfolio = portfolioData as PourLensAccountPortfolio | undefined;
  const nativeBalanceWei = lensPortfolio?.nativeBalance ?? 0n;
  const arenaPrize = lensPortfolio?.arenaClaimablePrize ?? 0n;
  const nativeClaims = lensPortfolio?.assetClaims.find(
    (entry) => entry.asset.toLowerCase() === zeroAddress,
  );
  const refClaimable = nativeClaims?.referralClaimable ?? 0n;
  const teamClaimable = nativeClaims?.teamClaimable ?? 0n;
  const totalClaimableHype = refClaimable + arenaPrize + teamClaimable;

  const erc20QuoteAssets = DIRECT_QUOTE_OPTIONS.filter((opt) => opt.address !== zeroAddress);
  const erc20Claimables = erc20QuoteAssets
    .map((asset) => {
      const matched = lensPortfolio?.assetClaims.find(
        (entry) => entry.asset.toLowerCase() === asset.address.toLowerCase(),
      );
      return {
        asset,
        refWei: matched?.referralClaimable ?? 0n,
        teamWei: matched?.teamClaimable ?? 0n,
      };
    })
    .filter((entry) => entry.refWei > 0n || entry.teamWei > 0n);

  const positionByToken = useMemo(() => {
    const map = new Map<
      string,
      {
        readonly balance: bigint;
        readonly pendingDividend: bigint;
        readonly dividendRewardAsset: Address;
        readonly dividendExcluded: boolean;
      }
    >();
    for (const pos of lensPortfolio?.tokenPositions ?? []) {
      map.set(pos.token.toLowerCase(), pos);
    }
    return map;
  }, [lensPortfolio]);

  const referralLink =
    showConnected && address ? buildReferralUrl(webConfig.siteUrl, '/', address) : null;

  const myLaunchedTokens = indexedTokens.filter(
    (t) => address && t.creator.toLowerCase() === address.toLowerCase(),
  );
  const activeMarkets = indexedTokens.slice(0, 12);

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
    kind: 'referral' | 'arena' | 'team' | 'dividend',
    assetAddress: Address = zeroAddress,
  ): Promise<void> {
    resetWrite?.();
    setClaimError(null);
    if (!showConnected || !contractsReady) return;
    if (!onConfiguredChain) {
      setClaimError(`Switch your wallet to ${webConfig.chain.name} (${webConfig.chainId}) to claim.`);
      return;
    }
    try {
      if (kind === 'dividend') {
        await writeContractAsync({
          address: webConfig.contracts.dividendVault,
          abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
          functionName: 'claim',
          args: [assetAddress],
        });
      } else if (kind === 'referral') {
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
        <header className="pour-ph">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h1>Portfolio</h1>
              {statsQuery.data?.data ? (
                <FreshnessPill
                  state={statsQuery.data.data.freshnessState}
                  indexedBlock={statsQuery.data.data.indexedBlock}
                />
              ) : statsQuery.isError ? (
                <FreshnessPill state="stale" />
              ) : null}
            </div>
            <p className="mt-2">
              Track your Elysium holdings, hard-asset dividends, referral earnings, and Daily Arena
              prizes in one place.
            </p>
          </div>

          {showConnected && address ? (
            <CopyAddress address={address} />
          ) : (
            <button
              type="button"
              onClick={() => setWalletOpen(true)}
              className="pour-btn pour-btn-solid"
            >
              <Wallet className="h-4 w-4" aria-hidden="true" />
              <span>Connect Wallet</span>
            </button>
          )}
        </header>

        {!showConnected ? (
          <div className="space-y-6">
            <div className="pour-card-lg p-8 text-center sm:p-12">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border-[1.5px] border-[var(--line)] bg-[var(--sand)] text-[var(--m1)]">
                <Wallet className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="mt-4 font-display text-3xl text-[var(--ink)]">
                Connect your wallet to view balances
              </h2>
              <p className="mx-auto mt-2 max-w-md text-sm text-[var(--ink2)]">
                Claim hard-asset dividends, withdraw referral rewards (0.10% of every trade), and
                manage your launched pools directly on Kinetiq Elysium.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setWalletOpen(true)}
                  className="pour-btn pour-btn-solid"
                >
                  <Wallet className="h-4 w-4" aria-hidden="true" />
                  <span>Connect Wallet</span>
                </button>
                <Link href="/markets" className="pour-btn">
                  Explore Markets
                </Link>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="pour-card p-5">
                <Coins className="h-4 w-4 text-[var(--m1)]" aria-hidden="true" />
                <h3 className="mt-3 text-sm font-semibold text-[var(--ink)]">Hard-Asset Dividends</h3>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ink2)]">
                  Every trade in a dividend pool streams real assets like SpaceX, NVIDIA, or kHYPE
                  directly to holders. Claim anytime on-chain.
                </p>
              </div>
              <div className="pour-card p-5">
                <Gift className="h-4 w-4 text-[var(--m1)]" aria-hidden="true" />
                <h3 className="mt-3 text-sm font-semibold text-[var(--ink)]">
                  Referrals (0.10% of volume)
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ink2)]">
                  Share any pourmarkets.xyz link with your wallet address and earn 0.10% of every
                  trade (25% of the protocol fee), credited as the trade settles.
                </p>
              </div>
              <div className="pour-card p-5">
                <Trophy className="h-4 w-4 text-[var(--m1)]" aria-hidden="true" />
                <h3 className="mt-3 text-sm font-semibold text-[var(--ink)]">Daily Arena &amp; Team Splits</h3>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ink2)]">
                  Claim your top-5 referrer prizes from the Daily Arena and any Team/CTO fee shares
                  anytime on-chain.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            {/* KPI Summary Strip */}
            <div className="pour-stats">
              <div className="pour-stat border-[1.5px] border-[var(--line)]">
                <span>Native HYPE Balance</span>
                <b data-testid="portfolio-native-balance" className="font-mono text-2xl">
                  {`${formatHypeFromWei(nativeBalanceWei, 3)} HYPE`}
                </b>
              </div>

              <div className="pour-stat border-[1.5px] border-[var(--line)]">
                <span>Total Claimable HYPE</span>
                <b className="font-mono text-2xl text-[var(--up)]">
                  {formatHypeFromWei(totalClaimableHype, 4)} HYPE
                </b>
              </div>

              <div className="pour-stat border-[1.5px] border-[var(--line)]">
                <span>Your Launches</span>
                <b className="font-mono text-2xl">{myLaunchedTokens.length}</b>
              </div>

              <div className="pour-stat flex flex-col justify-between border-[1.5px] border-[var(--line)]">
                <span>Your Referral Link (0.10% of volume)</span>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-xs text-[var(--ink)]">
                    {referralLink ?? 'pourmarkets.xyz'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void handleCopyReferral();
                    }}
                    className="pour-btn pour-btn-sm shrink-0 text-[12px]"
                  >
                    {copiedRef ? (
                      <>
                        <Check className="h-3 w-3 text-[var(--up)]" aria-hidden="true" />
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
                    href={getExplorerTxUrl(claimTxHash, webConfig.chainId)}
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
              <h2 className="font-display text-2xl text-[var(--ink)]">Claimable Rewards</h2>
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
                <div className="pour-card flex flex-col justify-between gap-4 p-5">
                  <div>
                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--ink2)]">
                      <Gift className="h-3.5 w-3.5 text-[var(--m1)]" aria-hidden="true" />
                      <span>Referral Kickbacks</span>
                    </div>
                    <p className="mt-2 font-mono text-xl font-bold tabular-nums text-[var(--ink)]">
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
                    className="pour-btn pour-btn-solid pour-btn-sm w-full justify-center disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {refClaimable > 0n ? 'Claim Referrals' : 'Nothing to claim'}
                  </button>
                </div>

                <div className="pour-card flex flex-col justify-between gap-4 p-5">
                  <div>
                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--ink2)]">
                      <Trophy className="h-3.5 w-3.5 text-[var(--m1)]" aria-hidden="true" />
                      <span>Daily Arena Prizes</span>
                    </div>
                    <p className="mt-2 font-mono text-xl font-bold tabular-nums text-[var(--ink)]">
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
                    className="pour-btn pour-btn-solid pour-btn-sm w-full justify-center disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {arenaPrize > 0n ? 'Claim Arena Prize' : 'Nothing to claim'}
                  </button>
                </div>

                <div className="pour-card flex flex-col justify-between gap-4 p-5">
                  <div>
                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--ink2)]">
                      <Users className="h-3.5 w-3.5 text-[var(--m1)]" aria-hidden="true" />
                      <span>Team / CTO Split Fees</span>
                    </div>
                    <p className="mt-2 font-mono text-xl font-bold tabular-nums text-[var(--ink)]">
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
                    className="pour-btn pour-btn-solid pour-btn-sm w-full justify-center disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {teamClaimable > 0n ? 'Claim Team Fees' : 'Nothing to claim'}
                  </button>
                </div>
              </div>

              {erc20Claimables.length > 0 && (
                <div className="pour-card divide-y divide-[var(--line)] overflow-hidden">
                  {erc20Claimables.map(({ asset, refWei, teamWei }) => {
                    const displayDigits = claimFractionDigits(asset.decimals);
                    return (
                      <div
                        key={asset.address}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="flex items-center gap-2.5">
                          <AssetBadge address={asset.address} size="sm" />
                          <span className="font-mono text-xs text-[var(--ink2)]">
                            {refWei > 0n
                              ? `Ref: ${formatTokenAmount(refWei, asset.decimals, displayDigits)} ${asset.symbol}`
                              : ''}
                            {refWei > 0n && teamWei > 0n ? ' · ' : ''}
                            {teamWei > 0n
                              ? `Team: ${formatTokenAmount(teamWei, asset.decimals, displayDigits)} ${asset.symbol}`
                              : ''}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          {refWei > 0n && (
                            <button
                              type="button"
                              disabled={
                                isClaimWriting ||
                                isClaimConfirming ||
                                !contractsReady ||
                                !onConfiguredChain
                              }
                              onClick={() => {
                                void handleClaim('referral', asset.address);
                              }}
                              className="pour-btn pour-btn-sm text-xs disabled:opacity-45"
                            >
                              Claim {asset.symbol} Ref
                            </button>
                          )}
                          {teamWei > 0n && (
                            <button
                              type="button"
                              disabled={
                                isClaimWriting ||
                                isClaimConfirming ||
                                !contractsReady ||
                                !onConfiguredChain
                              }
                              onClick={() => {
                                void handleClaim('team', asset.address);
                              }}
                              className="pour-btn pour-btn-sm text-xs disabled:opacity-45"
                            >
                              Claim {asset.symbol} Team
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Quick Access to Pools & Dividends */}
            <section aria-label="Your pools and dividends" className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-2xl text-[var(--ink)]">Your Pools &amp; Dividends</h2>
                <Link
                  href="/launch"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--ink2)] hover:text-[var(--ink)]"
                >
                  <Rocket className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Launch new pool</span>
                </Link>
              </div>

              {tokensQuery.isPending ? (
                <div
                  data-testid="portfolio-markets-loading"
                  aria-label="Loading your pools and dividends"
                  className="pour-card space-y-3 p-5"
                >
                  {Array.from({ length: 3 }, (_, idx) => (
                    <div
                      key={idx}
                      className="h-10 animate-pulse rounded-lg bg-[var(--pour-surface-secondary)]"
                    />
                  ))}
                </div>
              ) : tokensQuery.isError ? (
                <div
                  role="alert"
                  data-testid="portfolio-markets-error"
                  className="pour-card p-6 text-center text-sm text-[var(--ink2)]"
                >
                  Live data is unavailable right now.
                </div>
              ) : activeMarkets.length === 0 ? (
                <div
                  data-testid="portfolio-markets-empty"
                  className="pour-card p-6 text-center text-sm text-[var(--ink2)]"
                >
                  No tokens have launched yet.
                </div>
              ) : (
                <div className="pour-dtable">
                  <table>
                    <thead>
                      <tr>
                        <th>Token</th>
                        <th>Reward / Mode</th>
                        <th>Your Balance</th>
                        <th>Claimable Dividend</th>
                        <th>Market cap</th>
                        <th className="text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeMarkets.map((token) => {
                        const pos = positionByToken.get(token.address.toLowerCase());
                        const isDividendMode =
                          token.vaultMode === 0 || token.vaultMode === 2 || token.vaultMode === 5;
                        const rewardAddr =
                          pos && pos.dividendRewardAsset !== zeroAddress
                            ? pos.dividendRewardAsset
                            : token.dividendRewardAsset;
                        const rewardMeta = resolveAssetMeta(rewardAddr);
                        const rewardDecimals = getAssetDecimals(rewardAddr);
                        const pendingDividendWei = isDividendMode ? (pos?.pendingDividend ?? 0n) : 0n;
                        const holderBalanceWei = pos?.balance ?? 0n;
                        return (
                          <tr key={token.address}>
                            <td>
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
                                  <p className="truncate text-sm font-semibold text-[var(--ink)]">
                                    {token.name}
                                  </p>
                                  <p className="font-mono text-[11px] text-[var(--ink2)]">
                                    ${token.symbol}
                                  </p>
                                </div>
                              </Link>
                            </td>
                            <td>
                              {isDividendMode ? (
                                <AssetBadge address={rewardAddr} size="sm" />
                              ) : token.vaultMode === 1 ? (
                                <AssetBadge tag="x-claimable" label="X Vault" size="sm" />
                              ) : token.vaultMode === 3 ? (
                                <AssetBadge tag="buyback" label="Buyback & Burn" size="sm" />
                              ) : (
                                <AssetBadge tag="team" label="Team Split" size="sm" />
                              )}
                            </td>
                            <td
                              data-testid={`portfolio-balance-${token.address.toLowerCase()}`}
                              className="font-mono text-xs tabular-nums text-[var(--ink)]"
                            >
                              {formatTokenAmount(holderBalanceWei, 18, 2)} ${token.symbol}
                            </td>
                            <td
                              data-testid={`portfolio-pending-dividend-${token.address.toLowerCase()}`}
                              className={`font-mono text-xs font-semibold tabular-nums ${
                                isDividendMode ? 'text-[var(--up)]' : 'text-[var(--ink2)]'
                              }`}
                            >
                              {isDividendMode
                                ? `${formatTokenAmount(pendingDividendWei, rewardDecimals, claimFractionDigits(rewardDecimals))} ${rewardMeta.symbol}`
                                : '—'}
                            </td>
                            <td className="font-mono text-xs font-semibold tabular-nums">
                              {formatUsdForAsset(token.marketCapUsd, token.quoteAsset, livePrice, {
                                compact: true,
                              })}{' '}
                              MC
                            </td>
                            <td className="text-right">
                              <div className="inline-flex items-center gap-2">
                                {isDividendMode && pendingDividendWei > 0n && (
                                  <button
                                    type="button"
                                    data-testid={`portfolio-claim-dividend-${token.address.toLowerCase()}`}
                                    disabled={
                                      isClaimWriting ||
                                      isClaimConfirming ||
                                      !contractsReady ||
                                      !onConfiguredChain
                                    }
                                    onClick={() => {
                                      void handleClaim('dividend', getAddress(token.address));
                                    }}
                                    className="pour-btn pour-btn-solid pour-btn-sm text-xs disabled:opacity-45"
                                  >
                                    Claim
                                  </button>
                                )}
                                <Link
                                  href={`/token/${token.address}`}
                                  className="pour-btn pour-btn-sm inline-flex items-center gap-1 text-xs"
                                >
                                  <span>Manage</span>
                                  <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                                </Link>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Live Claim History */}
            <section aria-label="Recent claims" className="space-y-3" data-testid="portfolio-claim-history">
              <h2 className="font-display text-2xl text-[var(--ink)]">Recent Claims</h2>
              {claimsQuery.isPending && !claimsQuery.data ? (
                <div className="pour-card space-y-3 p-5" aria-label="Loading recent claims">
                  {Array.from({ length: 2 }, (_, idx) => (
                    <div
                      key={idx}
                      className="h-9 animate-pulse rounded-lg bg-[var(--pour-surface-secondary)]"
                    />
                  ))}
                </div>
              ) : claimsQuery.isError && !claimsQuery.data ? (
                <div role="alert" className="pour-card p-6 text-center text-sm text-[var(--ink2)]">
                  Claim history is unavailable right now.
                </div>
              ) : (claimsQuery.data?.data.items.length ?? 0) === 0 ? (
                <div className="pour-card p-6 text-center text-sm text-[var(--ink2)]">
                  No claims recorded yet.
                </div>
              ) : (
                <div className="pour-dtable">
                  <table>
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th>Amount</th>
                        <th>Block</th>
                        <th className="text-right">Receipt</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(claimsQuery.data?.data.items ?? []).map((claim) => {
                        const assetMeta = resolveAssetMeta(claim.asset);
                        const decimals = getAssetDecimals(claim.asset);
                        const amountWei = BigInt(claim.amount);
                        return (
                          <tr key={claim.id} data-testid={`portfolio-claim-row-${claim.id}`}>
                            <td className="text-xs font-semibold text-[var(--ink)]">
                              {CLAIM_KIND_LABELS[claim.kind]}
                            </td>
                            <td className="font-mono text-xs font-semibold tabular-nums text-[var(--up)]">
                              {formatTokenAmount(amountWei, decimals, 6)} {assetMeta.symbol}
                            </td>
                            <td className="font-mono text-xs tabular-nums text-[var(--ink2)]">
                              #{claim.blockNumber}
                            </td>
                            <td className="text-right">
                              <a
                                href={getExplorerTxUrl(claim.txHash, webConfig.chainId)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-mono text-xs text-[var(--ink2)] underline hover:text-[var(--ink)]"
                              >
                                <span>Tx</span>
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </a>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
