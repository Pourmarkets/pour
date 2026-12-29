'use client';

import {
  DAILY_ARENA_ABI,
  ERC20_ABI,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  LAUNCH_HOOK_ABI,
  POUR_ALPHA_VAULT_ABI,
  POUR_LENS_ABI,
  POUR_PREDICT_ABI,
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
  ShieldCheck,
  Target,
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
  useReadContracts,
  useWriteContract,
} from 'wagmi';
import { WalletModal } from '@/components/layout/WalletModal';
import { AssetBadge, resolveAssetMeta } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { FreshnessPill } from '@/components/ui/FreshnessPill';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useOnChainHypeUsdSlot0 } from '@/hooks/usePourLens';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { fetchClaims, fetchStats, fetchTokens } from '@/lib/api';
import {
  type WebDeploymentConfig,
  getWebConfig,
  hasAlphaVaultsFactory,
  hasCoreContracts,
  resolveWebDeployment,
} from '@/lib/config';
import { formatHypeFromWei, formatTokenAmount } from '@/lib/format';
import { DIRECT_QUOTE_OPTIONS } from '@/lib/launch';
import {
  LENS_QUOTE_ASSETS,
  type PourLensAccountPortfolio,
  resolveEffectiveLiveHypeUsd,
} from '@/lib/lens';
import { formatUsdForAsset, getAssetDecimals } from '@/lib/pool';
import {
  type EnrichedPredictMarketSummary,
  usePredictMarkets,
  useUserPredictPositions,
} from '@/lib/predict';
import { buildReferralUrl } from '@/lib/referral';
import type { ClaimKind } from '@/lib/schemas';
import { getElysiumSwapAssetByAddress } from '@/lib/swap';
import { decodeAlphaVaultError, useUserVaultPositions } from '@/lib/vaults';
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
  const isVisible = useDocumentVisible();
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
  const isMultiDeployment = webConfig.deployments.length > 1;
  const defaultDeployment = resolveWebDeployment(webConfig, null);
  const contractsReady =
    webConfig.contractsConfigured ||
    webConfig.deployments.some((dep) => hasCoreContracts(dep.contracts));
  const pourLensAddress = defaultDeployment.contracts.pourLens;
  const lensReady = pourLensAddress !== zeroAddress;

  const { connected: streamConnected } = useLiveStream({
    subscribeArena: false,
    subscribeDividends: true,
    subscribeClaims: true,
    enabled: showConnected && webConfig.appLive,
  });

  const tokensQuery = useQuery({
    queryKey: pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 100 }),
    queryFn: () => fetchTokens({ filter: 'all', sort: 'trending', limit: 100 }),
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 20_000 : false,
    refetchIntervalInBackground: false,
  });
  const tokensResult = tokensQuery.data;

  const claimsQuery = useQuery({
    queryKey: pourQueryKeys.claims(address ? { account: address, limit: 20 } : undefined),
    queryFn: () => fetchClaims({ account: address!, limit: 20 }),
    enabled: showConnected && Boolean(address) && webConfig.appLive,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible && !streamConnected ? 20_000 : false,
    refetchIntervalInBackground: false,
  });

  const predictPositionsQuery = useUserPredictPositions(address, {
    enabled: showConnected && Boolean(address) && webConfig.appLive,
  });
  const predictPositions = useMemo(
    () => predictPositionsQuery.data?.positions ?? [],
    [predictPositionsQuery.data],
  );
  const vaultPositionsQuery = useUserVaultPositions(address, {
    enabled:
      showConnected && Boolean(address) && webConfig.appLive && hasAlphaVaultsFactory(webConfig),
  });
  const vaultPositions = useMemo(
    () => vaultPositionsQuery.data?.positions ?? [],
    [vaultPositionsQuery.data],
  );
  const predictMarketsMetaQuery = usePredictMarkets(
    { status: 'all', limit: 100 },
    {
      enabled:
        showConnected && Boolean(address) && webConfig.appLive && predictPositions.length > 0,
    },
  );
  const predictMarketByKey = useMemo(() => {
    const map = new Map<string, EnrichedPredictMarketSummary>();
    for (const m of predictMarketsMetaQuery.data?.markets ?? []) {
      map.set(m.id, m);
      map.set(`${m.deployment}:${m.marketId}`, m);
    }
    return map;
  }, [predictMarketsMetaQuery.data]);

  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: isVisible ? 20_000 : false,
    refetchIntervalInBackground: false,
  });
  const needsPriceChainFallback = !webConfig.apiUrl || statsQuery.isError;
  const { sqrtPriceX96: onChainHypeSqrtPriceX96 } = useOnChainHypeUsdSlot0(
    showConnected && needsPriceChainFallback,
  );
  const livePrice = resolveEffectiveLiveHypeUsd({
    stats: statsQuery.data?.data ?? null,
    onChainSqrtPriceX96: onChainHypeSqrtPriceX96,
  });

  const indexedTokens = useMemo(() => tokensResult?.data.items ?? [], [tokensResult]);
  const candidateTokenAddresses = useMemo(
    () => indexedTokens.map((t) => getAddress(t.address)),
    [indexedTokens],
  );

  const singlePortfolioEnabled = !isMultiDeployment && showConnected && Boolean(address) && lensReady;
  const { data: singlePortfolioData, refetch: refetchSinglePortfolio } = useReadContract({
    address: pourLensAddress,
    abi: POUR_LENS_ABI,
    functionName: 'getAccountPortfolio',
    args: address ? [address, candidateTokenAddresses, LENS_QUOTE_ASSETS] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled: singlePortfolioEnabled,
      placeholderData: keepPreviousData,
      refetchInterval: singlePortfolioEnabled && isVisible ? 20_000 : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const multiPortfolioSpec = useMemo(() => {
    if (!isMultiDeployment || !address) {
      return {
        calls: [] as Array<{
          readonly address: Address;
          readonly abi: readonly unknown[];
          readonly functionName: string;
          readonly args?: readonly unknown[];
          readonly chainId: number;
        }>,
        descriptors: [] as Array<
          | {
              readonly mode: 'lens';
              readonly deployment: WebDeploymentConfig;
              readonly lensIndex: number;
            }
          | {
              readonly mode: 'direct';
              readonly deployment: WebDeploymentConfig;
              readonly arenaIndex: number;
              readonly assetIndices: readonly {
                readonly asset: Address;
                readonly refIndex: number;
                readonly teamIndex: number;
              }[];
              readonly tokenIndices: readonly {
                readonly token: Address;
                readonly rewardAsset: Address;
                readonly balanceIndex: number;
                readonly dividendIndex: number;
              }[];
            }
        >,
      };
    }

    const calls: Array<{
      readonly address: Address;
      readonly abi: readonly unknown[];
      readonly functionName: string;
      readonly args?: readonly unknown[];
      readonly chainId: number;
    }> = [];
    const descriptors: Array<
      | {
          readonly mode: 'lens';
          readonly deployment: WebDeploymentConfig;
          readonly lensIndex: number;
        }
      | {
          readonly mode: 'direct';
          readonly deployment: WebDeploymentConfig;
          readonly arenaIndex: number;
          readonly assetIndices: readonly {
            readonly asset: Address;
            readonly refIndex: number;
            readonly teamIndex: number;
          }[];
          readonly tokenIndices: readonly {
            readonly token: Address;
            readonly rewardAsset: Address;
            readonly balanceIndex: number;
            readonly dividendIndex: number;
          }[];
        }
    > = [];

    for (const dep of webConfig.deployments) {
      const depTokens = indexedTokens.filter(
        (t) => resolveWebDeployment(webConfig, t.deployment).id === dep.id,
      );
      const depTokenAddresses = depTokens.map((t) => getAddress(t.address));

      if (dep.contracts.pourLens !== zeroAddress) {
        const lensIndex = calls.length;
        calls.push({
          address: dep.contracts.pourLens,
          abi: POUR_LENS_ABI,
          functionName: 'getAccountPortfolio',
          args: [address, depTokenAddresses, LENS_QUOTE_ASSETS],
          chainId: webConfig.chainId,
        });
        descriptors.push({ mode: 'lens', deployment: dep, lensIndex });
      } else {
        let arenaIndex = -1;
        if (dep.contracts.dailyArena !== zeroAddress) {
          arenaIndex = calls.length;
          calls.push({
            address: dep.contracts.dailyArena,
            abi: DAILY_ARENA_ABI,
            functionName: 'claimablePrizes',
            args: [address],
            chainId: webConfig.chainId,
          });
        }
        const assetIndices: Array<{ asset: Address; refIndex: number; teamIndex: number }> = [];
        for (const asset of LENS_QUOTE_ASSETS) {
          let refIndex = -1;
          if (dep.contracts.referralVault !== zeroAddress) {
            refIndex = calls.length;
            calls.push({
              address: dep.contracts.referralVault,
              abi: REFERRAL_VAULT_ABI,
              functionName: 'claimable',
              args: [address, asset],
              chainId: webConfig.chainId,
            });
          }
          let teamIndex = -1;
          if (dep.contracts.launchHook !== zeroAddress) {
            teamIndex = calls.length;
            calls.push({
              address: dep.contracts.launchHook,
              abi: LAUNCH_HOOK_ABI,
              functionName: 'teamClaimable',
              args: [address, asset],
              chainId: webConfig.chainId,
            });
          }
          assetIndices.push({ asset, refIndex, teamIndex });
        }
        const tokenIndices: Array<{
          token: Address;
          rewardAsset: Address;
          balanceIndex: number;
          dividendIndex: number;
        }> = [];
        for (const tok of depTokens) {
          const tokAddr = getAddress(tok.address);
          const balanceIndex = calls.length;
          calls.push({
            address: tokAddr,
            abi: ERC20_ABI,
            functionName: 'balanceOf',
            args: [address],
            chainId: webConfig.chainId,
          });
          let dividendIndex = -1;
          if (dep.contracts.dividendVault !== zeroAddress) {
            dividendIndex = calls.length;
            calls.push({
              address: dep.contracts.dividendVault,
              abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
              functionName: 'pendingReward',
              args: [tokAddr, address],
              chainId: webConfig.chainId,
            });
          }
          tokenIndices.push({
            token: tokAddr,
            rewardAsset: getAddress(tok.dividendRewardAsset),
            balanceIndex,
            dividendIndex,
          });
        }
        descriptors.push({
          mode: 'direct',
          deployment: dep,
          arenaIndex,
          assetIndices,
          tokenIndices,
        });
      }
    }

    return { calls, descriptors };
  }, [address, indexedTokens, isMultiDeployment, webConfig]);

  const multiPortfolioEnabled =
    isMultiDeployment && showConnected && Boolean(address) && multiPortfolioSpec.calls.length > 0;
  const { data: multiPortfolioRaw, refetch: refetchMultiPortfolios } = useReadContracts({
    contracts: multiPortfolioSpec.calls as never,
    query: {
      enabled: multiPortfolioEnabled,
      placeholderData: keepPreviousData,
      refetchInterval: multiPortfolioEnabled && isVisible ? 20_000 : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const {
    writeContractAsync,
    data: claimTxHash,
    isPending: isClaimWriting,
    reset: resetWrite,
  } = useWriteContract();
  const {
    isLoading: isClaimConfirming,
    isSuccess: isClaimConfirmed,
    isError: isClaimReceiptError,
    error: claimReceiptError,
  } = useWalletFirstReceipt({
    hash: claimTxHash,
    chainId: webConfig.chainId,
  });

  useEffect(() => {
    if (!isClaimConfirmed) return;
    if (isMultiDeployment) {
      void refetchMultiPortfolios();
    } else {
      void refetchSinglePortfolio();
    }
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.claimsAll() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.predictAll() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.vaultsAll() });
  }, [
    isClaimConfirmed,
    isMultiDeployment,
    queryClient,
    refetchMultiPortfolios,
    refetchSinglePortfolio,
  ]);

  const deploymentPortfolios = useMemo(() => {
    if (!isMultiDeployment) {
      const single = singlePortfolioData as PourLensAccountPortfolio | undefined;
      return single ? [{ deployment: defaultDeployment, portfolio: single }] : [];
    }
    const batch = multiPortfolioRaw as
      | readonly { readonly status?: string; readonly result?: unknown }[]
      | undefined;
    if (!batch || batch.length !== multiPortfolioSpec.calls.length || !address) {
      return [];
    }
    const readBigInt = (idx: number): bigint => {
      if (idx < 0) return 0n;
      const entry = batch[idx];
      return entry?.status === 'success' && typeof entry.result === 'bigint' ? entry.result : 0n;
    };
    const results: Array<{
      readonly deployment: WebDeploymentConfig;
      readonly portfolio: PourLensAccountPortfolio;
    }> = [];

    for (const desc of multiPortfolioSpec.descriptors) {
      if (desc.mode === 'lens') {
        const entry = batch[desc.lensIndex];
        if (entry?.status === 'success' && entry.result && typeof entry.result === 'object') {
          results.push({
            deployment: desc.deployment,
            portfolio: entry.result as PourLensAccountPortfolio,
          });
        }
      } else {
        results.push({
          deployment: desc.deployment,
          portfolio: {
            account: address,
            nativeBalance: 0n,
            arenaClaimablePrize: readBigInt(desc.arenaIndex),
            tokenPositions: desc.tokenIndices.map((item) => ({
              token: item.token,
              balance: readBigInt(item.balanceIndex),
              pendingDividend: readBigInt(item.dividendIndex),
              dividendRewardAsset: item.rewardAsset,
              dividendExcluded: false,
            })),
            assetClaims: desc.assetIndices.map((item) => ({
              asset: item.asset,
              referralClaimable: readBigInt(item.refIndex),
              pendingDeferredReferral: 0n,
              teamClaimable: readBigInt(item.teamIndex),
            })),
          },
        });
      }
    }
    return results;
  }, [
    address,
    defaultDeployment,
    isMultiDeployment,
    multiPortfolioRaw,
    multiPortfolioSpec,
    singlePortfolioData,
  ]);

  const nativeBalanceWei = useMemo(() => {
    for (const entry of deploymentPortfolios) {
      if (entry.portfolio.nativeBalance > 0n) {
        return entry.portfolio.nativeBalance;
      }
    }
    return deploymentPortfolios[0]?.portfolio.nativeBalance ?? 0n;
  }, [deploymentPortfolios]);

  const nativeRefBuckets = useMemo(
    () =>
      deploymentPortfolios
        .map(({ deployment, portfolio }) => {
          const nativeClaims = portfolio.assetClaims.find(
            (entry) => entry.asset.toLowerCase() === zeroAddress,
          );
          return { deployment, amount: nativeClaims?.referralClaimable ?? 0n };
        })
        .filter((bucket) => bucket.amount > 0n),
    [deploymentPortfolios],
  );
  const arenaBuckets = useMemo(
    () =>
      deploymentPortfolios
        .map(({ deployment, portfolio }) => ({
          deployment,
          amount: portfolio.arenaClaimablePrize,
        }))
        .filter((bucket) => bucket.amount > 0n),
    [deploymentPortfolios],
  );
  const nativeTeamBuckets = useMemo(
    () =>
      deploymentPortfolios
        .map(({ deployment, portfolio }) => {
          const nativeClaims = portfolio.assetClaims.find(
            (entry) => entry.asset.toLowerCase() === zeroAddress,
          );
          return { deployment, amount: nativeClaims?.teamClaimable ?? 0n };
        })
        .filter((bucket) => bucket.amount > 0n),
    [deploymentPortfolios],
  );

  const refClaimable = nativeRefBuckets.reduce((acc, b) => acc + b.amount, 0n);
  const arenaPrize = arenaBuckets.reduce((acc, b) => acc + b.amount, 0n);
  const teamClaimable = nativeTeamBuckets.reduce((acc, b) => acc + b.amount, 0n);
  const totalClaimableHype = refClaimable + arenaPrize + teamClaimable;

  const erc20QuoteAssets = DIRECT_QUOTE_OPTIONS.filter((opt) => opt.address !== zeroAddress);
  const erc20Claimables = erc20QuoteAssets
    .map((asset) => {
      const refBuckets: Array<{ readonly deployment: WebDeploymentConfig; readonly amount: bigint }> = [];
      const teamBuckets: Array<{ readonly deployment: WebDeploymentConfig; readonly amount: bigint }> = [];
      for (const { deployment, portfolio } of deploymentPortfolios) {
        const matched = portfolio.assetClaims.find(
          (entry) => entry.asset.toLowerCase() === asset.address.toLowerCase(),
        );
        if (matched && matched.referralClaimable > 0n) {
          refBuckets.push({ deployment, amount: matched.referralClaimable });
        }
        if (matched && matched.teamClaimable > 0n) {
          teamBuckets.push({ deployment, amount: matched.teamClaimable });
        }
      }
      const refWei = refBuckets.reduce((acc, b) => acc + b.amount, 0n);
      const teamWei = teamBuckets.reduce((acc, b) => acc + b.amount, 0n);
      return {
        asset,
        refWei,
        teamWei,
        refBuckets,
        teamBuckets,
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
    for (const { portfolio } of deploymentPortfolios) {
      for (const pos of portfolio.tokenPositions) {
        map.set(pos.token.toLowerCase(), pos);
      }
    }
    return map;
  }, [deploymentPortfolios]);

  const referralLink =
    showConnected && address ? buildReferralUrl(webConfig.siteUrl, '/', address) : null;

  const myLaunchedTokens = indexedTokens.filter(
    (t) => address && t.creator.toLowerCase() === address.toLowerCase(),
  );
  const activeMarkets = useMemo(() => {
    const withPosition: typeof indexedTokens = [];
    const rest: typeof indexedTokens = [];
    for (const t of indexedTokens) {
      const pos = positionByToken.get(t.address.toLowerCase());
      if (pos && (pos.balance > 0n || pos.pendingDividend > 0n)) {
        withPosition.push(t);
      } else {
        rest.push(t);
      }
    }
    return [...withPosition, ...rest].slice(0, Math.max(12, withPosition.length));
  }, [indexedTokens, positionByToken]);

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
    kind: 'referral' | 'arena' | 'team' | 'dividend' | 'predict',
    assetAddress: Address = zeroAddress,
    targetDeployment: WebDeploymentConfig = defaultDeployment,
    predictMarketId?: bigint,
  ): Promise<void> {
    resetWrite?.();
    setClaimError(null);
    if (!showConnected) return;
    if (kind !== 'predict' && !contractsReady) return;
    if (!onConfiguredChain) {
      setClaimError(`Switch your wallet to ${webConfig.chain.name} (${webConfig.chainId}) to claim.`);
      return;
    }
    const targetAddress =
      kind === 'predict'
        ? targetDeployment.contracts.pourPredict
        : kind === 'dividend'
          ? targetDeployment.contracts.dividendVault
          : kind === 'referral'
            ? targetDeployment.contracts.referralVault
            : kind === 'arena'
              ? targetDeployment.contracts.dailyArena
              : targetDeployment.contracts.launchHook;
    if (targetAddress === zeroAddress) {
      setClaimError('Claim contract is not configured for this deployment.');
      return;
    }
    try {
      if (kind === 'predict') {
        if (predictMarketId === undefined) return;
        await writeContractAsync({
          address: targetAddress,
          abi: POUR_PREDICT_ABI,
          functionName: 'claim',
          args: [predictMarketId],
        });
      } else if (kind === 'dividend') {
        await writeContractAsync({
          address: targetAddress,
          abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
          functionName: 'claim',
          args: [assetAddress],
        });
      } else if (kind === 'referral') {
        await writeContractAsync({
          address: targetAddress,
          abi: REFERRAL_VAULT_ABI,
          functionName: 'claim',
          args: [assetAddress],
        });
      } else if (kind === 'arena') {
        await writeContractAsync({
          address: targetAddress,
          abi: DAILY_ARENA_ABI,
          functionName: 'claimPrize',
        });
      } else {
        await writeContractAsync({
          address: targetAddress,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'claimTeamFees',
          args: [assetAddress],
        });
      }
    } catch (error) {
      setClaimError(formatWalletError(error, 'Claim transaction failed.'));
    }
  }

  async function handleVaultClaim(
    vaultAddress: Address,
    action: 'claimRedeem' | 'claimManagerFees' | 'emergencyProRataRedeem',
  ): Promise<void> {
    resetWrite?.();
    setClaimError(null);
    if (!showConnected) return;
    if (!onConfiguredChain) {
      setClaimError(`Switch your wallet to ${webConfig.chain.name} (${webConfig.chainId}) to claim.`);
      return;
    }
    const target = getAddress(vaultAddress);
    if (target === zeroAddress) {
      setClaimError('Vault contract address is invalid.');
      return;
    }
    try {
      await writeContractAsync({
        address: target,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: action,
      });
    } catch (error) {
      setClaimError(decodeAlphaVaultError(error, 'Vault claim transaction failed.'));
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

            {(claimError || isClaimReceiptError) && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs font-medium text-[var(--pour-negative)]"
              >
                <span>
                  {claimError ?? claimReceiptError?.message ?? 'Claim transaction failed on-chain.'}
                </span>
                {isClaimReceiptError && claimTxHash && (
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

            {isClaimConfirmed && !isClaimReceiptError && (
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
                  {nativeRefBuckets.length <= 1 ? (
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
                        void handleClaim('referral', zeroAddress, nativeRefBuckets[0]?.deployment);
                      }}
                      className="pour-btn pour-btn-solid pour-btn-sm w-full justify-center disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {refClaimable > 0n ? 'Claim Referrals' : 'Nothing to claim'}
                    </button>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {nativeRefBuckets.map((bucket) => (
                        <button
                          key={bucket.deployment.contracts.referralVault}
                          type="button"
                          disabled={
                            isClaimWriting ||
                            isClaimConfirming ||
                            !contractsReady ||
                            !onConfiguredChain
                          }
                          onClick={() => {
                            void handleClaim('referral', zeroAddress, bucket.deployment);
                          }}
                          className="pour-btn pour-btn-solid pour-btn-sm w-full justify-center disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          Claim {formatHypeFromWei(bucket.amount, 6)} HYPE
                        </button>
                      ))}
                    </div>
                  )}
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
                  {arenaBuckets.length <= 1 ? (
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
                        void handleClaim('arena', zeroAddress, arenaBuckets[0]?.deployment);
                      }}
                      className="pour-btn pour-btn-solid pour-btn-sm w-full justify-center disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {arenaPrize > 0n ? 'Claim Arena Prize' : 'Nothing to claim'}
                    </button>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {arenaBuckets.map((bucket) => (
                        <button
                          key={bucket.deployment.contracts.dailyArena}
                          type="button"
                          disabled={
                            isClaimWriting ||
                            isClaimConfirming ||
                            !contractsReady ||
                            !onConfiguredChain
                          }
                          onClick={() => {
                            void handleClaim('arena', zeroAddress, bucket.deployment);
                          }}
                          className="pour-btn pour-btn-solid pour-btn-sm w-full justify-center disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          Claim {formatHypeFromWei(bucket.amount, 6)} HYPE
                        </button>
                      ))}
                    </div>
                  )}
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
                  {nativeTeamBuckets.length <= 1 ? (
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
                        void handleClaim('team', zeroAddress, nativeTeamBuckets[0]?.deployment);
                      }}
                      className="pour-btn pour-btn-solid pour-btn-sm w-full justify-center disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {teamClaimable > 0n ? 'Claim Team Fees' : 'Nothing to claim'}
                    </button>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {nativeTeamBuckets.map((bucket) => (
                        <button
                          key={bucket.deployment.contracts.launchHook}
                          type="button"
                          disabled={
                            isClaimWriting ||
                            isClaimConfirming ||
                            !contractsReady ||
                            !onConfiguredChain
                          }
                          onClick={() => {
                            void handleClaim('team', zeroAddress, bucket.deployment);
                          }}
                          className="pour-btn pour-btn-solid pour-btn-sm w-full justify-center disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          Claim {formatHypeFromWei(bucket.amount, 6)} HYPE
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {erc20Claimables.length > 0 && (
                <div className="pour-card divide-y divide-[var(--line)] overflow-hidden">
                  {erc20Claimables.map(({ asset, refWei, teamWei, refBuckets, teamBuckets }) => {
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
                        <div className="flex flex-wrap items-center gap-2">
                          {refBuckets.length === 1 && (
                            <button
                              type="button"
                              disabled={
                                isClaimWriting ||
                                isClaimConfirming ||
                                !contractsReady ||
                                !onConfiguredChain
                              }
                              onClick={() => {
                                void handleClaim('referral', asset.address, refBuckets[0]!.deployment);
                              }}
                              className="pour-btn pour-btn-sm text-xs disabled:opacity-45"
                            >
                              Claim {asset.symbol} Ref
                            </button>
                          )}
                          {refBuckets.length > 1 &&
                            refBuckets.map((bucket) => (
                              <button
                                key={`${asset.address}-ref-${bucket.deployment.contracts.referralVault}`}
                                type="button"
                                disabled={
                                  isClaimWriting ||
                                  isClaimConfirming ||
                                  !contractsReady ||
                                  !onConfiguredChain
                                }
                                onClick={() => {
                                  void handleClaim('referral', asset.address, bucket.deployment);
                                }}
                                className="pour-btn pour-btn-sm text-xs disabled:opacity-45"
                              >
                                Claim {formatTokenAmount(bucket.amount, asset.decimals, 6)}{' '}
                                {asset.symbol} Ref
                              </button>
                            ))}
                          {teamBuckets.length === 1 && (
                            <button
                              type="button"
                              disabled={
                                isClaimWriting ||
                                isClaimConfirming ||
                                !contractsReady ||
                                !onConfiguredChain
                              }
                              onClick={() => {
                                void handleClaim('team', asset.address, teamBuckets[0]!.deployment);
                              }}
                              className="pour-btn pour-btn-sm text-xs disabled:opacity-45"
                            >
                              Claim {asset.symbol} Team
                            </button>
                          )}
                          {teamBuckets.length > 1 &&
                            teamBuckets.map((bucket) => (
                              <button
                                key={`${asset.address}-team-${bucket.deployment.contracts.launchHook}`}
                                type="button"
                                disabled={
                                  isClaimWriting ||
                                  isClaimConfirming ||
                                  !contractsReady ||
                                  !onConfiguredChain
                                }
                                onClick={() => {
                                  void handleClaim('team', asset.address, bucket.deployment);
                                }}
                                className="pour-btn pour-btn-sm text-xs disabled:opacity-45"
                              >
                                Claim {formatTokenAmount(bucket.amount, asset.decimals, 6)}{' '}
                                {asset.symbol} Team
                              </button>
                            ))}
                          {getElysiumSwapAssetByAddress(asset.address) && (
                            <Link
                              href={`/swap?from=${encodeURIComponent(getElysiumSwapAssetByAddress(asset.address)!.symbol)}&to=HYPE`}
                              className="pour-btn pour-btn-sm text-xs"
                            >
                              Swap
                            </Link>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Predict Claims (PourPredict payouts & refunds) */}
            {predictPositions.length > 0 && (
              <section
                aria-label="Predict Claims"
                data-testid="portfolio-predict-claims"
                className="space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Target className="h-4 w-4 text-[var(--pour-accent-text)]" aria-hidden="true" />
                    <h2 className="font-display text-2xl text-[var(--ink)]">Predict Claims</h2>
                  </div>
                  <Link
                    href="/arena"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--ink2)] hover:text-[var(--ink)]"
                  >
                    <span>Arena Battles</span>
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>

                <div className="pour-dtable">
                  <table>
                    <thead>
                      <tr>
                        <th>Market</th>
                        <th>Your Stake</th>
                        <th>Status</th>
                        <th>Claimable KNTQ</th>
                        <th className="text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {predictPositions.map((pos) => {
                        const dep = resolveWebDeployment(webConfig, pos.deployment);
                        const rowKey = pos.marketKey ?? `${dep.id}:${pos.marketId}`;
                        const meta = predictMarketByKey.get(rowKey);
                        const yesWei = BigInt(pos.yesStakeKntq);
                        const noWei = BigInt(pos.noStakeKntq);
                        const claimableWei = BigInt(pos.claimableKntq);
                        const canClaim =
                          claimableWei > 0n &&
                          !pos.claimed &&
                          dep.contracts.pourPredict !== zeroAddress;
                        const label = meta
                          ? meta.kind === 'deathmatch'
                            ? `Battle #${pos.marketId} · $${meta.tokenASymbol ?? 'A'} vs $${meta.tokenBSymbol ?? 'B'}`
                            : `Milestone #${pos.marketId} · $${meta.tokenASymbol ?? 'Token'}`
                          : `Market #${pos.marketId}`;
                        const statusLabel = pos.claimed
                          ? 'Claimed'
                          : pos.outcome === 'unresolved'
                            ? 'Active'
                            : pos.outcome === 'refund'
                              ? 'Refund ready'
                              : claimableWei > 0n
                                ? `Won (${pos.outcome.toUpperCase()})`
                                : `Settled (${pos.outcome.toUpperCase()})`;

                        return (
                          <tr key={rowKey}>
                            <td className="text-xs font-semibold text-[var(--ink)]">{label}</td>
                            <td className="font-mono text-xs tabular-nums text-[var(--ink2)]">
                              {yesWei > 0n ? `YES ${formatTokenAmount(yesWei, 18, 2)}` : ''}
                              {yesWei > 0n && noWei > 0n ? ' · ' : ''}
                              {noWei > 0n ? `NO ${formatTokenAmount(noWei, 18, 2)}` : ''}
                              {' KNTQ'}
                            </td>
                            <td className="font-mono text-xs font-semibold">
                              <span
                                className={
                                  pos.claimed
                                    ? 'text-[var(--ink2)]'
                                    : claimableWei > 0n
                                      ? 'text-[var(--up)]'
                                      : 'text-[var(--ink2)]'
                                }
                              >
                                {statusLabel}
                              </span>
                            </td>
                            <td className="font-mono text-xs font-bold tabular-nums text-[var(--up)]">
                              {formatTokenAmount(claimableWei, 18, 2)} KNTQ
                            </td>
                            <td className="text-right">
                              <button
                                type="button"
                                data-testid={`predict-claim-btn-${rowKey}`}
                                disabled={
                                  !canClaim ||
                                  isClaimWriting ||
                                  isClaimConfirming ||
                                  !onConfiguredChain
                                }
                                onClick={() => {
                                  void handleClaim(
                                    'predict',
                                    zeroAddress,
                                    dep,
                                    BigInt(pos.marketId),
                                  );
                                }}
                                className="pour-btn pour-btn-solid pour-btn-sm text-xs disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                {pos.claimed
                                  ? 'Claimed'
                                  : claimableWei > 0n
                                    ? 'Claim KNTQ'
                                    : pos.outcome === 'unresolved'
                                      ? 'Pending'
                                      : 'Settled'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* Alpha Vault Positions & Claims */}
            {vaultPositions.length > 0 && (
              <section
                aria-label="Alpha Vault Positions and Claims"
                data-testid="portfolio-alpha-vaults"
                className="space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck
                      className="h-4 w-4 text-[var(--pour-accent-text)]"
                      aria-hidden="true"
                    />
                    <h2 className="font-display text-2xl text-[var(--ink)]">
                      Alpha Vault Positions &amp; Claims
                    </h2>
                  </div>
                  <Link
                    href="/vaults"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--ink2)] hover:text-[var(--ink)]"
                  >
                    <span>All Vaults</span>
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>

                <div className="pour-dtable">
                  <table>
                    <thead>
                      <tr>
                        <th>Vault</th>
                        <th>Shares</th>
                        <th>Est. Value</th>
                        <th>Pending / Escape</th>
                        <th>Claimable KNTQ</th>
                        <th className="text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vaultPositions.map((pos) => {
                        const vaultAddr = getAddress(pos.vaultAddress);
                        const sharesWei = BigInt(pos.shares);
                        const estValWei = BigInt(pos.estimatedKntqValue);
                        const pendingDepWei = BigInt(pos.pendingDepositKntq);
                        const pendingRedeemWei = BigInt(pos.pendingRedeemShares);
                        const claimableWei = BigInt(pos.claimableRedeemKntq);
                        const mgrFeeWei = BigInt(pos.managerFeeClaimable);
                        return (
                          <tr key={`${pos.deployment}:${vaultAddr}`}>
                            <td>
                              <Link
                                href={`/vaults/${vaultAddr}`}
                                className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--ink)] no-underline hover:underline"
                              >
                                <span>{pos.vaultName}</span>
                                <span
                                  className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                    pos.isAiAgent
                                      ? 'border-[var(--gold)]/55 bg-[color-mix(in_srgb,var(--gold)_15%,transparent)] text-[var(--pour-accent-text)]'
                                      : 'border-[var(--line)] bg-[var(--sand)] text-[var(--ink2)]'
                                  }`}
                                >
                                  {pos.isAiAgent ? 'AI' : 'HUM'}
                                </span>
                              </Link>
                            </td>
                            <td className="font-mono text-xs tabular-nums text-[var(--ink)]">
                              {formatTokenAmount(sharesWei, 18, 2)} sh
                            </td>
                            <td className="font-mono text-xs tabular-nums text-[var(--ink2)]">
                              {formatTokenAmount(estValWei, 18, 2)} KNTQ
                            </td>
                            <td className="font-mono text-xs tabular-nums text-[var(--ink2)]">
                              {pendingDepWei > 0n
                                ? `Dep ${formatTokenAmount(pendingDepWei, 18, 0)} KNTQ`
                                : pendingRedeemWei > 0n
                                  ? pos.emergencyExitReady
                                    ? '48h Escape Ready'
                                    : `Redeem ${formatTokenAmount(pendingRedeemWei, 18, 0)} sh`
                                  : 'Active'}
                            </td>
                            <td className="font-mono text-xs font-bold tabular-nums text-[var(--up)]">
                              {formatTokenAmount(claimableWei, 18, 2)} KNTQ
                              {mgrFeeWei > 0n && (
                                <span className="ml-1.5 block text-[10px] font-normal text-[var(--pour-accent-text)]">
                                  +{formatTokenAmount(mgrFeeWei, 18, 2)} mgr fee
                                </span>
                              )}
                            </td>
                            <td className="text-right">
                              <div className="inline-flex flex-wrap justify-end gap-1.5">
                                {claimableWei > 0n && (
                                  <button
                                    type="button"
                                    data-testid={`vault-claim-btn-${vaultAddr}`}
                                    disabled={
                                      isClaimWriting || isClaimConfirming || !onConfiguredChain
                                    }
                                    onClick={() => {
                                      void handleVaultClaim(vaultAddr, 'claimRedeem');
                                    }}
                                    className="pour-btn pour-btn-solid pour-btn-sm text-xs disabled:opacity-45"
                                  >
                                    Claim KNTQ
                                  </button>
                                )}
                                {mgrFeeWei > 0n && (
                                  <button
                                    type="button"
                                    data-testid={`vault-fee-btn-${vaultAddr}`}
                                    disabled={
                                      isClaimWriting || isClaimConfirming || !onConfiguredChain
                                    }
                                    onClick={() => {
                                      void handleVaultClaim(vaultAddr, 'claimManagerFees');
                                    }}
                                    className="pour-btn pour-btn-sm text-xs disabled:opacity-45"
                                  >
                                    Claim Fees
                                  </button>
                                )}
                                {pos.emergencyExitReady && pendingRedeemWei > 0n && (
                                  <button
                                    type="button"
                                    data-testid={`vault-emergency-btn-${vaultAddr}`}
                                    disabled={
                                      isClaimWriting || isClaimConfirming || !onConfiguredChain
                                    }
                                    onClick={() => {
                                      void handleVaultClaim(vaultAddr, 'emergencyProRataRedeem');
                                    }}
                                    className="pour-btn pour-btn-sm border-[var(--down)] text-xs text-[var(--down)] disabled:opacity-45"
                                  >
                                    Emergency Exit
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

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
                            <td className="text-right whitespace-nowrap">
                              <div className="inline-flex flex-nowrap items-center gap-2">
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
                                      void handleClaim(
                                        'dividend',
                                        getAddress(token.address),
                                        resolveWebDeployment(webConfig, token.deployment),
                                      );
                                    }}
                                    className="pour-btn pour-btn-solid pour-btn-sm text-xs disabled:opacity-45"
                                  >
                                    Claim
                                  </button>
                                )}
                                {(() => {
                                  const swapRewardAsset =
                                    isDividendMode && rewardAddr !== zeroAddress
                                      ? getElysiumSwapAssetByAddress(rewardAddr)
                                      : null;
                                  return swapRewardAsset ? (
                                    <Link
                                      href={`/swap?from=${encodeURIComponent(swapRewardAsset.symbol)}&to=HYPE`}
                                      data-testid={`portfolio-swap-dividend-${token.address.toLowerCase()}`}
                                      className="pour-btn pour-btn-sm inline-flex items-center gap-1 text-xs"
                                    >
                                      <span>Swap</span>
                                    </Link>
                                  ) : null;
                                })()}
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
