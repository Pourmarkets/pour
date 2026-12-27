'use client';

import {
  ASSET_REGISTRY_ABI,
  ELYSIUM_ADDRESSES,
  ERC20_ABI,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  HARD_ASSET_FILLER_ABI,
  LAUNCH_FACTORY_ABI,
  MAX_TOKEN_DESCRIPTION_LENGTH,
  MULTICALL3_ABI,
  buildTokenMetadataMessage,
  computeTokenMetadataHash,
  getExplorerTxUrl,
  hasAnyTokenMetadata,
  hashXHandle,
  normalizeTokenMetadataInput,
  normalizeXHandle,
} from '@pour/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ChevronDown, ExternalLink, Sparkles, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  type ChangeEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type Address,
  getAddress,
  isAddress,
  parseEventLogs,
  parseUnits,
  zeroAddress,
  zeroHash,
} from 'viem';
import {
  useAccount,
  useChainId,
  useReadContract,
  useReadContracts,
  useSignMessage,
  useSwitchChain,
  useWriteContract,
} from 'wagmi';
import {
  type SelectedVanitySalt,
  VanitySaltCard,
} from '@/components/launch/VanitySaltCard';
import { VaultModeSelector } from '@/components/launch/VaultModeSelector';
import { WalletModal, switchOrAddElysiumChain } from '@/components/layout/WalletModal';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys, prependLaunchedTokenToCache } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { ApiClientError, updateTokenMetadata, uploadTokenImage } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { shortenAddress, splitVanityAddress } from '@/lib/format';
import {
  type AllowedImageMimeType,
  DIRECT_QUOTE_OPTIONS,
  DIVIDEND_REWARD_OPTIONS,
  type FillerRateSnapshot,
  GOLD_ASSET_ADDRESSES,
  LAUNCH_FEE_TIERS,
  LAUNCH_PAIR_GROUPS,
  type LaunchFeeTier,
  PAIR_CHECKING_REASON,
  PAIR_UNAVAILABLE_REASON,
  REWARD_UNAVAILABLE_MESSAGE,
  type TeamSplitRowInput,
  type VaultModeId,
  buildImageUploadMessage,
  buildLaunchContractArgs,
  computeImageSha256Hex,
  computeLaunchFeeBreakdown,
  createSaltPreview,
  formatLaunchRewardPhrase,
  getLaunchDividendRewardOptions,
  getLaunchRewardRouteCandidates,
  hasNonZeroPairRoute,
  isDividendAssetPayable,
  isFillerRateFresh,
  isGoldAssetAddress,
  isLaunchPairOptionAvailable,
  resolveLaunchAssetDisplay,
  validateTeamSplits,
  validateTokenImageBuffer,
} from '@/lib/launch';
import { recordTokenLaunchEnter } from '@/lib/liveFeed';
import {
  PAIR_ROUTE_CALLS_PER_ASSET,
  buildPairRouteMulticallContracts,
  evaluatePairRouteMulticallResults,
} from '@/lib/pool';
import { formatWalletError } from '@/lib/walletError';

const EMPTY_ADDRESS_SET: ReadonlySet<string> = new Set<string>();
const MULTICALL3_ADDRESS: Address = getAddress(ELYSIUM_ADDRESSES.Multicall3);
const USDC_ADDRESS: Address = getAddress(ELYSIUM_ADDRESSES.USDC);

function parseFillerRateTuple(result: unknown): FillerRateSnapshot | null {
  if (!Array.isArray(result) || result.length < 3) return null;
  const rewardPerQuoteE18 = typeof result[0] === 'bigint' ? result[0] : 0n;
  const updatedAt = Number(result[1] ?? 0);
  const maxAge = Number(result[2] ?? 0);
  if (!Number.isFinite(updatedAt) || !Number.isFinite(maxAge)) return null;
  return { rewardPerQuoteE18, updatedAt, maxAge };
}

const CAT_BODY_PATH =
  'M50 90 C29 90 14 78 14 59 C14 51 16 45 19 40 L22 9 L45 27 C47 26.6 48.5 26.5 50 26.5 C51.5 26.5 53 26.6 55 27 L78 9 L81 40 C84 45 86 51 86 59 C86 78 71 90 50 90 Z';

interface PreparedTokenIcon {
  readonly file: File;
  readonly name: string;
  readonly mimeType: AllowedImageMimeType;
  readonly byteSize: number;
  readonly sha256: string;
  readonly previewUrl: string;
}

export interface LaunchFormProps {
  readonly className?: string;
}

/** Single-page reference-matched Launch form with AssetRegistry multicall, sticky live preview, and atomic V4 launch flow. */
export function LaunchForm({ className = '' }: LaunchFormProps) {
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const { address, isConnected, chainId: accountChainId, connector: activeConnector } = useAccount();
  const fallbackChainId = useChainId();
  const { switchChainAsync, isPending: isSwitchingChain } = useSwitchChain();
  const chainId = accountChainId ?? fallbackChainId;
  const webConfig = getWebConfig();
  const launchFactoryAddress = webConfig.contracts.launchFactory;
  const contractsReady = webConfig.contractsConfigured && launchFactoryAddress !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;

  const rawCtoParam = searchParams.get('cto')?.trim() ?? '';
  const initialCtoAddress = useMemo(() => {
    if (!rawCtoParam || !isAddress(rawCtoParam)) return null;
    const normalized = getAddress(rawCtoParam);
    return normalized === zeroAddress ? null : normalized;
  }, [rawCtoParam]);

  const [walletOpen, setWalletOpen] = useState(false);
  const [showVanityPanel, setShowVanityPanel] = useState(false);

  // a) The basics
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [description, setDescription] = useState('');
  const [socialX, setSocialX] = useState('');
  const [socialWebsite, setSocialWebsite] = useState('');
  const [socialTelegram, setSocialTelegram] = useState('');
  const [preparedIcon, setPreparedIcon] = useState<PreparedTokenIcon | null>(null);
  const [iconError, setIconError] = useState<string | null>(null);

  // b) Paired with
  const [quoteAsset, setQuoteAsset] = useState<Address>(zeroAddress);

  // c) What's inside
  const [vaultMode, setVaultMode] = useState<VaultModeId>(0);
  const [dividendRewardAsset, setDividendRewardAsset] = useState<Address | null>(null);
  const [rewardUnavailableMessage, setRewardUnavailableMessage] = useState<string | null>(null);
  const [xHandle, setXHandle] = useState('');
  const [teamSplits, setTeamSplits] = useState<readonly TeamSplitRowInput[]>([]);

  // d) Trading
  const [totalFeeBps, setTotalFeeBps] = useState<LaunchFeeTier>(100);
  const [antiSniperEnabled, setAntiSniperEnabled] = useState(false);
  const [ctoEnabled, setCtoEnabled] = useState<boolean>(Boolean(initialCtoAddress));
  const [ctoAddressInput, setCtoAddressInput] = useState<string>(initialCtoAddress ?? '');
  const [devBuyInput, setDevBuyInput] = useState('');
  const [vanitySalt, setVanitySalt] = useState<SelectedVanitySalt | null>(null);

  // Feedback & post-launch state
  const [formError, setFormError] = useState<string | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [uploadedImageUrl, setUploadedImageUrl] = useState<string | null>(null);
  const [isUploadingIcon, setIsUploadingIcon] = useState(false);
  const [metadataStatus, setMetadataStatus] = useState<string | null>(null);
  const [savedMetadata, setSavedMetadata] = useState(false);
  const [isSavingMetadata, setIsSavingMetadata] = useState(false);

  const autoPostLaunchTokenRef = useRef<string | null>(null);
  const prependedTokenRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastSaltScopeRef = useRef<string | null>(null);
  const prevQuoteAssetRef = useRef<Address>(zeroAddress);
  const prevAvailabilityReadyRef = useRef<boolean>(false);

  useEffect(() => {
    if (initialCtoAddress) {
      setCtoEnabled(true);
      setCtoAddressInput(initialCtoAddress);
    }
  }, [initialCtoAddress]);

  useEffect(() => {
    return () => {
      if (preparedIcon?.previewUrl) {
        URL.revokeObjectURL(preparedIcon.previewUrl);
      }
    };
  }, [preparedIcon]);

  // Read LaunchFactory.memeTokenImpl(), LaunchFactory.assetRegistry(), and HardAssetDividendVault.filler()
  const { data: memeTokenImplData } = useReadContract({
    address: launchFactoryAddress,
    abi: LAUNCH_FACTORY_ABI,
    functionName: 'memeTokenImpl',
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady,
      staleTime: Infinity,
      meta: { skipBlockRefresh: true },
    },
  });

  const {
    data: assetRegistryData,
    refetch: refetchAssetRegistry,
    isFetching: isFetchingAssetRegistry,
  } = useReadContract({
    address: launchFactoryAddress,
    abi: LAUNCH_FACTORY_ABI,
    functionName: 'assetRegistry',
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady,
      staleTime: Infinity,
      meta: { skipBlockRefresh: true },
    },
  });

  const dividendVaultAddress = webConfig.contracts.dividendVault;
  const {
    data: fillerAddressData,
    refetch: refetchFillerAddress,
    isFetching: isFetchingFillerAddress,
  } = useReadContract({
    address: dividendVaultAddress,
    abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
    functionName: 'filler',
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady && dividendVaultAddress !== zeroAddress,
      staleTime: Infinity,
      meta: { skipBlockRefresh: true },
    },
  });

  const memeTokenImpl =
    typeof memeTokenImplData === 'string' && isAddress(memeTokenImplData)
      ? getAddress(memeTokenImplData)
      : undefined;

  const assetRegistryAddress =
    typeof assetRegistryData === 'string' &&
    isAddress(assetRegistryData) &&
    getAddress(assetRegistryData) !== zeroAddress
      ? getAddress(assetRegistryData)
      : undefined;

  const fillerAddress =
    typeof fillerAddressData === 'string' &&
    isAddress(fillerAddressData) &&
    getAddress(fillerAddressData) !== zeroAddress
      ? getAddress(fillerAddressData)
      : undefined;

  const rewardRouteCandidates = useMemo(
    () => getLaunchRewardRouteCandidates(quoteAsset),
    [quoteAsset],
  );

  const fillerRouteCandidates = useMemo(
    () =>
      rewardRouteCandidates.filter((asset) => getAddress(asset.address) !== zeroAddress),
    [rewardRouteCandidates],
  );

  const nonNativeQuoteOptions = useMemo(
    () => DIRECT_QUOTE_OPTIONS.filter((asset) => getAddress(asset.address) !== zeroAddress),
    [],
  );

  // Read chain timestamp, quote/reward flags, pair routes, filler stock + rates, gold supply, and live pair market routes in one multicall.
  const registryContracts = useMemo(() => {
    if (!assetRegistryAddress || !fillerAddress) return [];
    const normalizedPair = getAddress(quoteAsset);
    return [
      {
        address: MULTICALL3_ADDRESS,
        abi: MULTICALL3_ABI,
        functionName: 'getCurrentBlockTimestamp' as const,
        args: [] as const,
        chainId: webConfig.chainId,
      },
      ...DIRECT_QUOTE_OPTIONS.map((asset) => ({
        address: assetRegistryAddress,
        abi: ASSET_REGISTRY_ABI,
        functionName: 'isDirectQuoteEnabled' as const,
        args: [getAddress(asset.address)] as const,
        chainId: webConfig.chainId,
      })),
      ...DIVIDEND_REWARD_OPTIONS.map((asset) => ({
        address: assetRegistryAddress,
        abi: ASSET_REGISTRY_ABI,
        functionName: 'isDividendRewardEnabled' as const,
        args: [getAddress(asset.address)] as const,
        chainId: webConfig.chainId,
      })),
      ...rewardRouteCandidates.map((asset) => ({
        address: assetRegistryAddress,
        abi: ASSET_REGISTRY_ABI,
        functionName: 'getPairRoute' as const,
        args: [normalizedPair, getAddress(asset.address)] as const,
        chainId: webConfig.chainId,
      })),
      ...fillerRouteCandidates.map((asset) => ({
        address: getAddress(asset.address),
        abi: ERC20_ABI,
        functionName: 'balanceOf' as const,
        args: [fillerAddress] as const,
        chainId: webConfig.chainId,
      })),
      ...fillerRouteCandidates.map((asset) => ({
        address: fillerAddress,
        abi: HARD_ASSET_FILLER_ABI,
        functionName: 'rates' as const,
        args: [normalizedPair, getAddress(asset.address)] as const,
        chainId: webConfig.chainId,
      })),
      ...GOLD_ASSET_ADDRESSES.map((goldAddr) => ({
        address: goldAddr,
        abi: ERC20_ABI,
        functionName: 'totalSupply' as const,
        args: [] as const,
        chainId: webConfig.chainId,
      })),
      ...GOLD_ASSET_ADDRESSES.map((goldAddr) => ({
        address: assetRegistryAddress,
        abi: ASSET_REGISTRY_ABI,
        functionName: 'getPairRoute' as const,
        args: [zeroAddress, goldAddr] as const,
        chainId: webConfig.chainId,
      })),
      ...GOLD_ASSET_ADDRESSES.map((goldAddr) => ({
        address: assetRegistryAddress,
        abi: ASSET_REGISTRY_ABI,
        functionName: 'getPairRoute' as const,
        args: [USDC_ADDRESS, goldAddr] as const,
        chainId: webConfig.chainId,
      })),
      ...GOLD_ASSET_ADDRESSES.map((goldAddr) => ({
        address: goldAddr,
        abi: ERC20_ABI,
        functionName: 'balanceOf' as const,
        args: [fillerAddress] as const,
        chainId: webConfig.chainId,
      })),
      ...GOLD_ASSET_ADDRESSES.map((goldAddr) => ({
        address: fillerAddress,
        abi: HARD_ASSET_FILLER_ABI,
        functionName: 'rates' as const,
        args: [zeroAddress, goldAddr] as const,
        chainId: webConfig.chainId,
      })),
      ...GOLD_ASSET_ADDRESSES.map((goldAddr) => ({
        address: fillerAddress,
        abi: HARD_ASSET_FILLER_ABI,
        functionName: 'rates' as const,
        args: [USDC_ADDRESS, goldAddr] as const,
        chainId: webConfig.chainId,
      })),
      ...nonNativeQuoteOptions.flatMap((asset) =>
        buildPairRouteMulticallContracts(getAddress(asset.address), webConfig.chainId),
      ),
    ];
  }, [
    assetRegistryAddress,
    fillerAddress,
    fillerRouteCandidates,
    nonNativeQuoteOptions,
    quoteAsset,
    rewardRouteCandidates,
    webConfig.chainId,
  ]);

  const {
    data: registryMulticallData,
    refetch: refetchRegistry,
    isFetching: isFetchingRegistry,
  } = useReadContracts({
    contracts: registryContracts,
    batchSize: 32_768,
    query: {
      enabled: mounted && contractsReady && Boolean(assetRegistryAddress) && Boolean(fillerAddress),
      staleTime: 30_000,
      refetchInterval: isVisible ? 30_000 : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
      meta: { skipBlockRefresh: true },
    },
  });

  const {
    availabilityReady,
    enabledQuoteSet,
    enabledRewardSet,
    payableRewardSet,
    liveGoldPairSet,
    livePairRouteSet,
  } = useMemo(() => {
    const failClosed = {
      availabilityReady: false,
      enabledQuoteSet: null as ReadonlySet<string> | null,
      enabledRewardSet: null as ReadonlySet<string> | null,
      payableRewardSet: null as ReadonlySet<string> | null,
      liveGoldPairSet: EMPTY_ADDRESS_SET,
      livePairRouteSet: null as ReadonlySet<string> | null,
    };

    if (!contractsReady || !assetRegistryAddress || !fillerAddress) {
      return failClosed;
    }

    const quoteCount = DIRECT_QUOTE_OPTIONS.length;
    const rewardCount = DIVIDEND_REWARD_OPTIONS.length;
    const routeCount = rewardRouteCandidates.length;
    const fillerCount = fillerRouteCandidates.length;
    const goldCount = GOLD_ASSET_ADDRESSES.length;
    const goldFillerChecks = goldCount * 3;
    const pairMarketChecks = nonNativeQuoteOptions.length * PAIR_ROUTE_CALLS_PER_ASSET;
    const expectedCount =
      1 +
      quoteCount +
      rewardCount +
      routeCount +
      fillerCount * 2 +
      goldCount * 3 +
      goldFillerChecks +
      pairMarketChecks;

    if (!Array.isArray(registryMulticallData) || registryMulticallData.length !== expectedCount) {
      return failClosed;
    }

    let cursor = 0;
    const timestampResult = registryMulticallData[cursor++];
    const quoteResults = registryMulticallData.slice(cursor, cursor + quoteCount);
    cursor += quoteCount;
    const rewardResults = registryMulticallData.slice(cursor, cursor + rewardCount);
    cursor += rewardCount;
    const routeResults = registryMulticallData.slice(cursor, cursor + routeCount);
    cursor += routeCount;
    const fillerBalResults = registryMulticallData.slice(cursor, cursor + fillerCount);
    cursor += fillerCount;
    const fillerRateResults = registryMulticallData.slice(cursor, cursor + fillerCount);
    cursor += fillerCount;
    const goldSupplyResults = registryMulticallData.slice(cursor, cursor + goldCount);
    cursor += goldCount;
    const goldHypeRouteResults = registryMulticallData.slice(cursor, cursor + goldCount);
    cursor += goldCount;
    const goldUsdcRouteResults = registryMulticallData.slice(cursor, cursor + goldCount);
    cursor += goldCount;
    const goldFillerBalResults = registryMulticallData.slice(cursor, cursor + goldCount);
    cursor += goldCount;
    const goldHypeRateResults = registryMulticallData.slice(cursor, cursor + goldCount);
    cursor += goldCount;
    const goldUsdcRateResults = registryMulticallData.slice(cursor, cursor + goldCount);
    cursor += goldCount;
    const pairMarketResults = registryMulticallData.slice(cursor, cursor + pairMarketChecks);

    // Require chain block timestamp and core registry reads, while isolating individual
    // asset/filler/gold/pool reverts so one inactive Tier-3 token cannot fail-close live pairs.
    const timestampOk =
      timestampResult?.status === 'success' &&
      typeof timestampResult.result === 'bigint' &&
      timestampResult.result > 0n;
    const anyQuotesOk = quoteResults.some((item) => item?.status === 'success');
    const anyRewardsOk = rewardResults.some((item) => item?.status === 'success');

    if (!timestampOk || !anyQuotesOk || !anyRewardsOk) {
      return failClosed;
    }

    const livePairRoutes = new Set<string>([zeroAddress.toLowerCase()]);
    for (let i = 0; i < nonNativeQuoteOptions.length; i += 1) {
      const addr = getAddress(nonNativeQuoteOptions[i]!.address);
      const slice = pairMarketResults.slice(
        i * PAIR_ROUTE_CALLS_PER_ASSET,
        (i + 1) * PAIR_ROUTE_CALLS_PER_ASSET,
      );
      if (evaluatePairRouteMulticallResults(addr, slice)) {
        livePairRoutes.add(addr.toLowerCase());
      }
    }

    const blockTimestamp = Number(timestampResult.result as bigint);

    const quotes = new Set<string>();
    for (let i = 0; i < quoteCount; i += 1) {
      const addrLower = getAddress(DIRECT_QUOTE_OPTIONS[i]!.address).toLowerCase();
      if (quoteResults[i]?.status === 'success' && quoteResults[i]?.result === true) {
        quotes.add(addrLower);
      }
    }

    const rewards = new Set<string>();
    for (let i = 0; i < rewardCount; i += 1) {
      const addrLower = getAddress(DIVIDEND_REWARD_OPTIONS[i]!.address).toLowerCase();
      if (rewardResults[i]?.status === 'success' && rewardResults[i]?.result === true) {
        rewards.add(addrLower);
      }
    }

    const v3Routable = new Set<string>();
    for (let i = 0; i < routeCount; i += 1) {
      const item = routeResults[i];
      if (item?.status === 'success' && hasNonZeroPairRoute(item.result)) {
        v3Routable.add(getAddress(rewardRouteCandidates[i]!.address).toLowerCase());
      }
    }

    const fillerBalanceByAddr = new Map<string, bigint>();
    const fillerRateByAddr = new Map<string, FillerRateSnapshot | null>();
    for (let i = 0; i < fillerCount; i += 1) {
      const lower = getAddress(fillerRouteCandidates[i]!.address).toLowerCase();
      const bal =
        fillerBalResults[i]?.status === 'success' &&
        typeof fillerBalResults[i]?.result === 'bigint'
          ? (fillerBalResults[i]!.result as bigint)
          : 0n;
      const rate =
        fillerRateResults[i]?.status === 'success'
          ? parseFillerRateTuple(fillerRateResults[i]?.result)
          : null;
      fillerBalanceByAddr.set(lower, bal);
      fillerRateByAddr.set(lower, rate);
    }

    const goldSupplyByAddr = new Map<string, bigint>();
    const liveGoldPairs = new Set<string>();
    for (let i = 0; i < goldCount; i += 1) {
      const goldAddr = GOLD_ASSET_ADDRESSES[i]!;
      const goldLower = goldAddr.toLowerCase();
      const totalSupply =
        goldSupplyResults[i]?.status === 'success' &&
        typeof goldSupplyResults[i]?.result === 'bigint'
          ? (goldSupplyResults[i]!.result as bigint)
          : 0n;
      goldSupplyByAddr.set(goldLower, totalSupply);

      const hasHypeRoute =
        goldHypeRouteResults[i]?.status === 'success' &&
        hasNonZeroPairRoute(goldHypeRouteResults[i]?.result);
      const hasUsdcRoute =
        goldUsdcRouteResults[i]?.status === 'success' &&
        hasNonZeroPairRoute(goldUsdcRouteResults[i]?.result);
      const fillerBalance =
        goldFillerBalResults[i]?.status === 'success' &&
        typeof goldFillerBalResults[i]?.result === 'bigint'
          ? (goldFillerBalResults[i]!.result as bigint)
          : 0n;
      const hypeRate =
        goldHypeRateResults[i]?.status === 'success'
          ? parseFillerRateTuple(goldHypeRateResults[i]?.result)
          : null;
      const usdcRate =
        goldUsdcRateResults[i]?.status === 'success'
          ? parseFillerRateTuple(goldUsdcRateResults[i]?.result)
          : null;

      const pairFillerRate = isFillerRateFresh(hypeRate, blockTimestamp) ? hypeRate : usdcRate;
      const pairLive = isDividendAssetPayable(
        {
          isSameAsPair: false,
          hasPairRoute: hasHypeRoute || hasUsdcRoute,
          fillerBalance,
          fillerRate: pairFillerRate,
          totalSupply,
        },
        blockTimestamp,
      );
      if (pairLive) {
        liveGoldPairs.add(goldLower);
      }
    }

    const normalizedPair = getAddress(quoteAsset);
    const pairLower = normalizedPair.toLowerCase();
    const payable = new Set<string>();

    // Rule 1: pair asset itself always pays (gold pairs also require live gold availability).
    if (!isGoldAssetAddress(normalizedPair) || liveGoldPairs.has(pairLower)) {
      payable.add(pairLower);
    }

    // Unified Rules 2 & 3 for every non-pair candidate (+ totalSupply > 0 for gold).
    for (const candidate of rewardRouteCandidates) {
      const addr = getAddress(candidate.address);
      const lower = addr.toLowerCase();
      const totalSupply = goldSupplyByAddr.has(lower) ? goldSupplyByAddr.get(lower) : undefined;
      if (
        isDividendAssetPayable(
          {
            isSameAsPair: false,
            hasPairRoute: v3Routable.has(lower),
            fillerBalance: fillerBalanceByAddr.get(lower) ?? 0n,
            fillerRate: fillerRateByAddr.get(lower) ?? null,
            totalSupply,
          },
          blockTimestamp,
        )
      ) {
        payable.add(lower);
      }
    }

    return {
      availabilityReady: true,
      enabledQuoteSet: quotes,
      enabledRewardSet: rewards,
      payableRewardSet: payable,
      liveGoldPairSet: liveGoldPairs,
      livePairRouteSet: livePairRoutes,
    };
  }, [
    assetRegistryAddress,
    contractsReady,
    fillerAddress,
    fillerRouteCandidates,
    nonNativeQuoteOptions,
    quoteAsset,
    registryMulticallData,
    rewardRouteCandidates,
  ]);

  const isCheckingAvailability =
    isFetchingAssetRegistry || isFetchingFillerAddress || isFetchingRegistry;

  const handleRetryAvailability = useCallback(() => {
    void refetchAssetRegistry();
    void refetchFillerAddress();
    void refetchRegistry();
  }, [refetchAssetRegistry, refetchFillerAddress, refetchRegistry]);

  const visiblePairGroups = useMemo(() => {
    return LAUNCH_PAIR_GROUPS.map((group) => {
      const items = group.symbols
        .map((sym) => DIRECT_QUOTE_OPTIONS.find((opt) => opt.symbol === sym))
        .filter((opt): opt is (typeof DIRECT_QUOTE_OPTIONS)[number] => Boolean(opt))
        .map((opt) => {
          const addr = getAddress(opt.address);
          const available = isLaunchPairOptionAvailable({
            address: addr,
            enabledQuoteSet,
            livePairRouteSet,
            liveGoldPairSet,
          });
          return {
            asset: opt,
            available,
            disabledReason: available
              ? null
              : availabilityReady
                ? PAIR_UNAVAILABLE_REASON
                : PAIR_CHECKING_REASON,
          };
        });
      return { label: group.label, items };
    }).filter((group) => group.items.length > 0);
  }, [availabilityReady, enabledQuoteSet, liveGoldPairSet, livePairRouteSet]);

  const enabledQuoteOptions = useMemo(
    () =>
      visiblePairGroups
        .flatMap((group) => group.items)
        .filter((entry) => entry.available)
        .map((entry) => entry.asset),
    [visiblePairGroups],
  );

  // Keep selected pair aligned with enabled pairs (defaulting to HYPE).
  useEffect(() => {
    if (enabledQuoteOptions.length === 0) return;
    const currentLower = getAddress(quoteAsset).toLowerCase();
    const stillEnabled = enabledQuoteOptions.some(
      (opt) => getAddress(opt.address).toLowerCase() === currentLower,
    );
    if (!stillEnabled) {
      const hypeOption = enabledQuoteOptions.find((opt) => opt.address === zeroAddress);
      const fallback = hypeOption ?? enabledQuoteOptions[0]!;
      setQuoteAsset(getAddress(fallback.address));
    }
  }, [enabledQuoteOptions, quoteAsset]);

  const dividendRewardOptions = useMemo(
    () =>
      getLaunchDividendRewardOptions(
        quoteAsset,
        enabledRewardSet,
        payableRewardSet,
      ),
    [enabledRewardSet, payableRewardSet, quoteAsset],
  );

  // Reset to pair asset on pair switch; fail closed while checking; clear selection + show warning if an open selection stops passing.
  useEffect(() => {
    const pairChanged =
      getAddress(prevQuoteAssetRef.current).toLowerCase() !==
      getAddress(quoteAsset).toLowerCase();
    const wasReady = prevAvailabilityReadyRef.current;
    prevQuoteAssetRef.current = quoteAsset;
    prevAvailabilityReadyRef.current = availabilityReady;

    if (!availabilityReady) {
      if (dividendRewardAsset !== null) {
        setDividendRewardAsset(null);
      }
      if (rewardUnavailableMessage !== null) {
        setRewardUnavailableMessage(null);
      }
      return;
    }

    if (dividendRewardOptions.length === 0) {
      if (dividendRewardAsset !== null) {
        setDividendRewardAsset(null);
        setRewardUnavailableMessage(REWARD_UNAVAILABLE_MESSAGE);
      }
      return;
    }

    if (dividendRewardAsset === null) {
      if (!wasReady || pairChanged) {
        setDividendRewardAsset(getAddress(dividendRewardOptions[0]!.address));
        setRewardUnavailableMessage(null);
      }
      return;
    }

    const currentLower = getAddress(dividendRewardAsset).toLowerCase();
    const stillValid = dividendRewardOptions.some(
      (opt) => getAddress(opt.address).toLowerCase() === currentLower,
    );
    if (!stillValid) {
      if (!wasReady || pairChanged) {
        setDividendRewardAsset(getAddress(dividendRewardOptions[0]!.address));
        setRewardUnavailableMessage(null);
      } else {
        setDividendRewardAsset(null);
        setRewardUnavailableMessage(REWARD_UNAVAILABLE_MESSAGE);
      }
    }
  }, [
    availabilityReady,
    dividendRewardAsset,
    dividendRewardOptions,
    quoteAsset,
    rewardUnavailableMessage,
  ]);

  function handleSelectQuoteAsset(nextQuote: Address): void {
    const normalized = getAddress(nextQuote);
    const wasSameAsPair =
      dividendRewardAsset !== null &&
      getAddress(dividendRewardAsset) === getAddress(quoteAsset);
    setQuoteAsset(normalized);
    setRewardUnavailableMessage(null);
    if (wasSameAsPair) {
      setDividendRewardAsset(normalized);
    }
  }

  function handleSelectDividendRewardAsset(nextReward: Address): void {
    setDividendRewardAsset(getAddress(nextReward));
    setRewardUnavailableMessage(null);
    if (formError) setFormError(null);
  }

  // Initialize 0x...901d vanity salt without blocking initial paint: instant default preview before
  // wallet+factory resolve, and deferred mining once connected so route transitions stay 60fps.
  useEffect(() => {
    if (!mounted) return;
    const isLiveReady =
      Boolean(address) &&
      launchFactoryAddress !== zeroAddress &&
      Boolean(memeTokenImpl);
    const scopeKey = isLiveReady
      ? `${address}:${launchFactoryAddress}:${memeTokenImpl}`
      : 'preview';
    if (lastSaltScopeRef.current === scopeKey) return;
    lastSaltScopeRef.current = scopeKey;

    if (!isLiveReady) {
      const preview = createSaltPreview();
      setVanitySalt({
        userSalt: preview.userSalt,
        predictedAddress: preview.predictedAddress,
        saltSig: '0x',
        saltDeadline: 0n,
        source: 'local',
        isPreview: true,
      });
      return;
    }

    const computeSalt = (): void => {
      let startNonce = 0n;
      if (typeof process === 'undefined' || process.env?.NODE_ENV !== 'test') {
        if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
          const buf = new Uint32Array(2);
          globalThis.crypto.getRandomValues(buf);
          startNonce = (BigInt(buf[0] ?? 0) << 32n) | BigInt(buf[1] ?? 0);
        } else {
          startNonce = BigInt(Date.now());
        }
      }
      const preview = createSaltPreview({
        creator: address,
        launchFactory: launchFactoryAddress,
        memeTokenImpl,
        startNonce,
      });
      setVanitySalt((prev) => {
        // Never clobber an API-reserved salt if the user reserved one before deferred local mining ran.
        if (prev && prev.source === 'api' && !prev.isPreview) {
          return prev;
        }
        return {
          userSalt: preview.userSalt,
          predictedAddress: preview.predictedAddress,
          saltSig: '0x',
          saltDeadline: 0n,
          source: 'local',
          isPreview: preview.isPreview,
        };
      });
    };

    const timer = window.setTimeout(computeSalt, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [address, launchFactoryAddress, memeTokenImpl, mounted]);

  const selectedQuoteMeta = useMemo(
    () =>
      DIRECT_QUOTE_OPTIONS.find(
        (item) => getAddress(item.address) === getAddress(quoteAsset),
      ) ?? DIRECT_QUOTE_OPTIONS[0]!,
    [quoteAsset],
  );

  const selectedRewardDisplay = useMemo(
    () => (dividendRewardAsset ? resolveLaunchAssetDisplay(dividendRewardAsset) : null),
    [dividendRewardAsset],
  );

  const devBuyWei = useMemo(() => {
    const trimmed = devBuyInput.trim();
    if (trimmed.length === 0) return 0n;
    try {
      const parsed = parseUnits(trimmed, selectedQuoteMeta.decimals);
      return parsed >= 0n ? parsed : -1n;
    } catch {
      return -1n;
    }
  }, [devBuyInput, selectedQuoteMeta.decimals]);

  const resolvedCtoOrigin = useMemo((): Address | null => {
    if (!ctoEnabled) return null;
    const trimmed = ctoAddressInput.trim();
    if (!trimmed || !isAddress(trimmed)) return null;
    const normalized = getAddress(trimmed);
    return normalized === zeroAddress ? null : normalized;
  }, [ctoAddressInput, ctoEnabled]);

  const needsQuoteApproval =
    mounted &&
    isConnected &&
    Boolean(address) &&
    quoteAsset !== zeroAddress &&
    devBuyWei > 0n &&
    contractsReady &&
    onConfiguredChain;

  const { data: quoteAllowanceData, refetch: refetchAllowance } = useReadContract({
    address: quoteAsset,
    abi: ERC20_ABI,
    functionName: 'allowance',
    args:
      address && launchFactoryAddress !== zeroAddress
        ? [address, launchFactoryAddress]
        : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled: needsQuoteApproval,
    },
  });

  const currentAllowance = typeof quoteAllowanceData === 'bigint' ? quoteAllowanceData : 0n;
  const allowanceInsufficient = needsQuoteApproval && currentAllowance < devBuyWei;

  const {
    writeContractAsync: writeApproveAsync,
    data: approveTxHash,
    isPending: isApproveWriting,
    reset: resetApprove,
  } = useWriteContract();
  const {
    isLoading: isApproveConfirming,
    isSuccess: isApproveConfirmed,
    isError: isApproveReceiptError,
    error: approveReceiptError,
  } = useWalletFirstReceipt({
    hash: approveTxHash,
    chainId: webConfig.chainId,
  });

  const resetApproveRef = useRef(resetApprove);
  useEffect(() => {
    resetApproveRef.current = resetApprove;
  }, [resetApprove]);

  const prevApproveScopeRef = useRef<string>(`${quoteAsset}:${devBuyWei.toString()}`);
  useEffect(() => {
    const scope = `${quoteAsset}:${devBuyWei.toString()}`;
    if (prevApproveScopeRef.current !== scope) {
      prevApproveScopeRef.current = scope;
      resetApproveRef.current?.();
    }
  }, [devBuyWei, quoteAsset]);

  useEffect(() => {
    if (isApproveConfirmed) {
      void refetchAllowance();
    }
  }, [isApproveConfirmed, refetchAllowance]);

  const {
    writeContractAsync: writeLaunchAsync,
    data: launchTxHash,
    isPending: isWriting,
    reset: resetLaunch,
  } = useWriteContract();
  const {
    data: receipt,
    isLoading: isConfirming,
    isSuccess: isConfirmed,
    isError: isLaunchReceiptError,
    error: launchReceiptError,
  } = useWalletFirstReceipt({ hash: launchTxHash, chainId: webConfig.chainId });
  const { signMessageAsync, isPending: isSigningImage } = useSignMessage();

  const launchSucceeded = isConfirmed && !isLaunchReceiptError && receipt?.status !== 'reverted';

  const launchedEventData = useMemo(() => {
    if (!receipt || !launchSucceeded) {
      return { token: null as Address | null, poolId: null as `0x${string}` | null };
    }
    try {
      const events = parseEventLogs({
        abi: LAUNCH_FACTORY_ABI,
        eventName: 'TokenLaunched',
        logs: receipt.logs,
      });
      const first = events[0];
      if (first && first.args.token) {
        return {
          token: getAddress(first.args.token),
          poolId: first.args.poolId ?? null,
        };
      }
    } catch {
      // Fallback to predicted vanity address
    }
    return { token: vanitySalt?.predictedAddress ?? null, poolId: null };
  }, [launchSucceeded, receipt, vanitySalt?.predictedAddress]);

  const launchedTokenAddress = launchedEventData.token;

  const handleIconUploadForToken = useCallback(
    async (targetToken: Address): Promise<void> => {
      if (!preparedIcon) return;
      setUploadStatus(null);
      if (!webConfig.apiUrl) {
        setUploadStatus('Artwork uploads require a live POUR API connection.');
        return;
      }

      setIsUploadingIcon(true);
      try {
        const timestamp = Math.floor(Date.now() / 1000);
        const message = buildImageUploadMessage({
          chainId: webConfig.chainId,
          tokenAddress: targetToken,
          sha256: preparedIcon.sha256,
          timestamp,
        });
        const signature = await signMessageAsync({ message });
        const maxRetries = 8;
        let uploaded: Awaited<ReturnType<typeof uploadTokenImage>> | null = null;
        for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
          try {
            uploaded = await uploadTokenImage({
              tokenAddress: targetToken,
              file: preparedIcon.file,
              signature,
              timestamp,
            });
            break;
          } catch (uploadError) {
            const isNotIndexedYet =
              uploadError instanceof ApiClientError &&
              (uploadError.status === 404 || uploadError.code === 'TOKEN_NOT_FOUND');
            if (!isNotIndexedYet || attempt === maxRetries) {
              throw uploadError;
            }
            await new Promise((resolve) => setTimeout(resolve, 1_500));
          }
        }
        if (!uploaded) return;
        setUploadedImageUrl(uploaded.imageUrl);
        setUploadStatus(`Uploaded ${preparedIcon.name} (${uploaded.mimeType}).`);
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(targetToken) });
      } catch (error) {
        if (error instanceof ApiClientError && error.code === 'API_UNAVAILABLE') {
          setUploadStatus('Artwork uploads require a live POUR API connection.');
        } else {
          setUploadStatus(
            formatWalletError(error, 'Artwork upload failed. Click retry below.'),
          );
        }
      } finally {
        setIsUploadingIcon(false);
      }
    },
    [preparedIcon, queryClient, signMessageAsync, webConfig.apiUrl, webConfig.chainId],
  );

  // Optimistic cache prepend + query invalidation once launch tx confirms.
  useEffect(() => {
    if (!launchSucceeded || !launchedTokenAddress) return;
    if (prependedTokenRef.current !== launchedTokenAddress) {
      prependedTokenRef.current = launchedTokenAddress;
      const nowSec = Math.floor(Date.now() / 1000);
      const cleanSymbol = symbol.trim().toUpperCase() || 'TOKEN';
      const cleanName = name.trim() || cleanSymbol;
      let cleanXHandle: string | null = null;
      if (vaultMode === 1 || vaultMode === 2) {
        try {
          cleanXHandle = normalizeXHandle(xHandle);
        } catch {
          cleanXHandle = null;
        }
      }

      prependLaunchedTokenToCache(queryClient, {
        address: launchedTokenAddress,
        poolId:
          launchedEventData.poolId ??
          (`0x${'00'.repeat(32)}` as `0x${string}`),
        name: cleanName,
        symbol: cleanSymbol,
        creator: address ? getAddress(address) : zeroAddress,
        quoteAsset: getAddress(quoteAsset),
        vaultMode,
        dividendRewardAsset:
          (vaultMode === 0 || vaultMode === 2 || vaultMode === 5) && dividendRewardAsset
            ? getAddress(dividendRewardAsset)
            : zeroAddress,
        xHandleHash: cleanXHandle ? hashXHandle(cleanXHandle) : zeroHash,
        xHandle: cleanXHandle,
        isCto: Boolean(resolvedCtoOrigin),
        ctoOriginAddress: resolvedCtoOrigin,
        totalFeeBps,
        feeLocked: false,
        antiSniperEnabled,
        launchedAt: nowSec,
        priceUsd: '0.00000303',
        marketCapUsd: '3030',
        volume24hUsd: '0',
        totalDividendsUsd: '0',
        imageUrl: null,
      });

      recordTokenLaunchEnter(launchedTokenAddress);
    }

    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.unclaimedXAll() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.saltStats() });
    void queryClient.invalidateQueries({
      queryKey: pourQueryKeys.tokenDetail(launchedTokenAddress),
    });
  }, [
    address,
    antiSniperEnabled,
    dividendRewardAsset,
    launchSucceeded,
    launchedEventData.poolId,
    launchedTokenAddress,
    name,
    queryClient,
    quoteAsset,
    resolvedCtoOrigin,
    symbol,
    totalFeeBps,
    vaultMode,
    xHandle,
  ]);

  const hasPendingMetadata = useMemo(
    () =>
      description.trim().length > 0 ||
      socialX.trim().length > 0 ||
      socialWebsite.trim().length > 0 ||
      socialTelegram.trim().length > 0,
    [description, socialTelegram, socialWebsite, socialX],
  );

  const handleSaveMetadataForToken = useCallback(
    async (targetToken: Address): Promise<void> => {
      if (!hasPendingMetadata) return;
      setMetadataStatus(null);
      if (!webConfig.apiUrl) {
        setMetadataStatus('Saving token links requires a live POUR API connection.');
        return;
      }

      setIsSavingMetadata(true);
      try {
        const normalized = normalizeTokenMetadataInput({
          description,
          xUrl: socialX,
          websiteUrl: socialWebsite,
          telegramUrl: socialTelegram,
        });
        if (!hasAnyTokenMetadata(normalized)) return;

        const timestamp = Math.floor(Date.now() / 1000);
        const payloadHash = computeTokenMetadataHash(normalized);
        const message = buildTokenMetadataMessage({
          chainId: webConfig.chainId,
          tokenAddress: targetToken,
          payloadHash,
          timestamp,
        });
        const signature = await signMessageAsync({ message });
        const maxRetries = 8;
        for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
          try {
            await updateTokenMetadata({
              tokenAddress: targetToken,
              ...normalized,
              signature,
              timestamp,
            });
            break;
          } catch (saveError) {
            const isNotIndexedYet =
              saveError instanceof ApiClientError &&
              (saveError.status === 404 || saveError.code === 'TOKEN_NOT_FOUND');
            if (!isNotIndexedYet || attempt === maxRetries) {
              throw saveError;
            }
            await new Promise((resolve) => setTimeout(resolve, 1_500));
          }
        }
        setSavedMetadata(true);
        setMetadataStatus(null);
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(targetToken) });
      } catch (error) {
        if (error instanceof ApiClientError && error.code === 'API_UNAVAILABLE') {
          setMetadataStatus('Saving token links requires a live POUR API connection.');
        } else {
          setMetadataStatus(
            formatWalletError(error, 'Could not save token description and links. Click retry below.'),
          );
        }
      } finally {
        setIsSavingMetadata(false);
      }
    },
    [
      description,
      hasPendingMetadata,
      queryClient,
      signMessageAsync,
      socialTelegram,
      socialWebsite,
      socialX,
      webConfig.apiUrl,
      webConfig.chainId,
    ],
  );

  useEffect(() => {
    if (
      !mounted ||
      !launchSucceeded ||
      !launchedTokenAddress ||
      !webConfig.apiUrl ||
      (!preparedIcon && !hasPendingMetadata) ||
      autoPostLaunchTokenRef.current === launchedTokenAddress
    ) {
      return;
    }
    autoPostLaunchTokenRef.current = launchedTokenAddress;
    void (async () => {
      if (preparedIcon) {
        await handleIconUploadForToken(launchedTokenAddress);
      }
      if (hasPendingMetadata) {
        await handleSaveMetadataForToken(launchedTokenAddress);
      }
    })();
  }, [
    handleIconUploadForToken,
    handleSaveMetadataForToken,
    hasPendingMetadata,
    launchSucceeded,
    launchedTokenAddress,
    mounted,
    preparedIcon,
    webConfig.apiUrl,
  ]);

  const feeBreakdown = useMemo(
    () => computeLaunchFeeBreakdown(totalFeeBps, quoteAsset === zeroAddress),
    [quoteAsset, totalFeeBps],
  );

  const feePercentNumber = totalFeeBps / 100;
  const splitRows = useMemo(() => {
    const rows: { readonly label: string; readonly value: number }[] = [
      { label: "What's inside", value: feeBreakdown.creatorBps / 100 },
      { label: '$POUR burn', value: feeBreakdown.pourBuybackBps / 100 },
      { label: 'Referrer', value: feeBreakdown.referralBps / 100 },
      { label: 'Treasury', value: feeBreakdown.treasuryBps / 100 },
    ];
    if (feeBreakdown.arenaBps > 0) {
      rows.push({ label: 'Arena', value: feeBreakdown.arenaBps / 100 });
    }
    return rows;
  }, [feeBreakdown]);

  const maxSplitRowValue = useMemo(
    () => Math.max(...splitRows.map((row) => row.value), 0.01),
    [splitRows],
  );

  const predictedParts = vanitySalt ? splitVanityAddress(vanitySalt.predictedAddress) : null;
  const isApproving = isApproveWriting || isApproveConfirming;
  const isLaunching = isWriting || isConfirming;
  const txBusy = isApproving || isLaunching;

  const trimmedName = name.trim();
  const trimmedSymbol = symbol.trim().toUpperCase();
  const formattedXHandle = xHandle.trim()
    ? `@${xHandle.trim().replace(/^@/, '')}`
    : '';
  const rewardPhrase = selectedRewardDisplay
    ? formatLaunchRewardPhrase(selectedRewardDisplay.label)
    : null;

  const previewBadge = useMemo(() => {
    switch (vaultMode) {
      case 0:
        return {
          label: rewardPhrase ? `Pays holders in ${rewardPhrase}` : 'Pick a reward asset',
          dot: selectedRewardDisplay?.dot ?? '#BDB4A6',
        };
      case 1:
        return {
          label: `Fees go to ${formattedXHandle || 'an X account'}`,
          dot: '#BDB4A6',
        };
      case 2:
        return {
          label: rewardPhrase
            ? `Half to holders in ${rewardPhrase}, half to ${formattedXHandle || 'an X account'}`
            : `Pick a reward asset, half to ${formattedXHandle || 'an X account'}`,
          dot: selectedRewardDisplay?.dot ?? '#BDB4A6',
        };
      case 3:
        return {
          label: `Buys back and burns $${trimmedSymbol || 'TICKER'}`,
          dot: '#E56A0D',
        };
      case 4:
        return {
          label: 'Split across your team',
          dot: '#8A93D8',
        };
      default:
        return {
          label: rewardPhrase ? `Pays holders in ${rewardPhrase}` : 'Pick a reward asset',
          dot: selectedRewardDisplay?.dot ?? '#BDB4A6',
        };
    }
  }, [formattedXHandle, rewardPhrase, selectedRewardDisplay?.dot, trimmedSymbol, vaultMode]);

  async function handleFileSelect(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    setIconError(null);
    const file = event.target.files?.[0];
    if (!file) {
      setPreparedIcon(null);
      return;
    }

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const validation = validateTokenImageBuffer(bytes, file.type);
      if (!validation.valid || !validation.mimeType) {
        setPreparedIcon(null);
        setIconError(validation.error ?? 'Invalid image file.');
        return;
      }
      const sha256 = await computeImageSha256Hex(bytes);
      const previewUrl =
        typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : '';
      setPreparedIcon({
        file,
        name: file.name,
        mimeType: validation.mimeType,
        byteSize: validation.byteSize,
        sha256,
        previewUrl,
      });
    } catch {
      setPreparedIcon(null);
      setIconError('Unable to read the selected image file.');
    }
  }

  async function handleApproveQuote(): Promise<void> {
    setFormError(null);
    resetApprove?.();
    if (!contractsReady || !isConnected || !address || !onConfiguredChain || devBuyWei <= 0n) {
      return;
    }
    try {
      await writeApproveAsync({
        address: quoteAsset,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [launchFactoryAddress, devBuyWei],
      });
    } catch (error) {
      setFormError(formatWalletError(error, 'Token approval failed.'));
    }
  }

  async function handleLaunchSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setFormError(null);
    resetLaunch?.();

    if (!mounted || !isConnected || !address) {
      setWalletOpen(true);
      return;
    }

    if (!onConfiguredChain) {
      const switchErr = await switchOrAddElysiumChain({ switchChainAsync, activeConnector });
      if (switchErr) {
        setFormError(switchErr);
      }
      return;
    }

    // Inline validation matching reference copy ("Add a name, a ticker, the X account to launch.")
    const missing: string[] = [];
    if (trimmedName.length === 0) missing.push('a name');
    if (trimmedSymbol.length === 0) missing.push('a ticker');
    if ((vaultMode === 1 || vaultMode === 2) && xHandle.trim().length === 0) {
      missing.push('the X account');
    }
    if (devBuyWei < 0n) {
      missing.push('a valid launch buy');
    }
    if (ctoEnabled && !resolvedCtoOrigin) {
      missing.push('a valid original token address');
    }
    if (missing.length > 0) {
      setFormError(`Add ${missing.join(', ')} to launch.`);
      return;
    }

    if ((vaultMode === 0 || vaultMode === 2) && !dividendRewardAsset) {
      setFormError(rewardUnavailableMessage ?? REWARD_UNAVAILABLE_MESSAGE);
      return;
    }

    if (trimmedName.length > 64) {
      setFormError('Token name must be 64 characters or fewer.');
      return;
    }
    if (trimmedSymbol.length > 10) {
      setFormError('Ticker must be 10 letters or numbers or fewer.');
      return;
    }

    if (hasPendingMetadata) {
      try {
        normalizeTokenMetadataInput({
          description,
          xUrl: socialX,
          websiteUrl: socialWebsite,
          telegramUrl: socialTelegram,
        });
      } catch (metadataError) {
        setFormError(
          metadataError instanceof Error
            ? metadataError.message
            : 'Check your description, X, website, or Telegram link.',
        );
        return;
      }
    }

    if (vaultMode === 1 || vaultMode === 2) {
      try {
        normalizeXHandle(xHandle);
      } catch {
        setFormError('Enter a valid X account (1–15 letters, numbers, or underscores).');
        return;
      }
    }

    let normalizedSplits: ReturnType<typeof validateTeamSplits>['normalizedSplits'] = [];
    if (vaultMode === 4) {
      const splitCheck = validateTeamSplits(teamSplits);
      if (!splitCheck.valid) {
        setFormError(splitCheck.error ?? 'Add valid team wallets whose shares add up to 100.');
        return;
      }
      normalizedSplits = splitCheck.normalizedSplits;
    }

    if (!vanitySalt) {
      setFormError('Your 0x...901d vanity address is still initializing. Try again in a second.');
      return;
    }

    if (!contractsReady) {
      setFormError('Preview mode: live launches open once POUR contracts deploy on Elysium.');
      return;
    }

    if (!availabilityReady) {
      setFormError('Checking which assets can pay out. Wait for availability checks to finish.');
      return;
    }

    if (vanitySalt.isPreview || !memeTokenImpl) {
      setFormError(
        'Live factory state is still loading or salt is in preview mode. Wait a moment and roll a fresh 0x...901d address.',
      );
      return;
    }

    const nowSeconds = BigInt(Math.floor(Date.now() / 1000));
    if (vanitySalt.source === 'api' && nowSeconds >= vanitySalt.saltDeadline) {
      setFormError('Your signed 0x...901d salt reservation expired. Roll or reserve a fresh one.');
      return;
    }

    if (allowanceInsufficient) {
      setFormError(`Approve ${selectedQuoteMeta.symbol} spending before launching.`);
      return;
    }

    try {
      const built = buildLaunchContractArgs({
        name: trimmedName,
        symbol: trimmedSymbol,
        quoteAsset,
        totalFeeBps,
        antiSniperEnabled,
        vaultMode,
        dividendRewardAsset: dividendRewardAsset ?? zeroAddress,
        xHandle,
        teamSplits: normalizedSplits,
        ctoOriginAddress: resolvedCtoOrigin,
        userSalt: vanitySalt.userSalt,
        saltSig: vanitySalt.saltSig,
        saltDeadline: vanitySalt.saltDeadline,
        devBuyQuoteWei: devBuyWei,
        minDevTokensOut: devBuyWei > 0n ? 1n : 0n,
      });

      await writeLaunchAsync({
        address: launchFactoryAddress,
        abi: LAUNCH_FACTORY_ABI,
        functionName: 'launch',
        args: [built.params],
        value: built.value,
      });
    } catch (error) {
      setFormError(formatWalletError(error, 'Launch transaction failed.'));
    }
  }

  const canConnectOrSwitch = !mounted || !isConnected || !onConfiguredChain;
  const submitLabel = !mounted || !isConnected
    ? 'Connect wallet to launch'
    : !onConfiguredChain
      ? isSwitchingChain
        ? 'Check your wallet…'
        : 'Switch to Elysium to launch'
      : isLaunching
        ? 'Opening the pool…'
        : devBuyWei > 0n
          ? `Launch & buy (${devBuyInput.trim()} ${selectedQuoteMeta.symbol})`
          : 'Launch for gas only';

  const avatarLetter = (trimmedSymbol || trimmedName || '?')[0] ?? '?';

  return (
    <>
      <div className={className}>
        <header className="pour-ph">
          <h1>Launch a token</h1>
          <p>
            One transaction, gas only. Everything below except the swap fee is final once you sign.
          </p>
        </header>

        <form
          className="pour-lgrid"
          id="lform"
          noValidate
          onSubmit={(event) => {
            void handleLaunchSubmit(event);
          }}
        >
          {/* Left column: 4 form sections in exact order */}
          <div>
            {/* a) The basics */}
            <fieldset className="pour-fs">
              <legend>The basics</legend>
              <p className="pour-hint">
                Name and ticker are set once and never change. The ticker takes up to 10 letters or
                numbers.
              </p>

              <div className="flex items-center gap-2">
                <label className="pour-drop flex-1" htmlFor="launch-token-icon">
                  <span className="pour-drop-pv">
                    {preparedIcon?.previewUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element -- local FileReader blob preview */
                      <img src={preparedIcon.previewUrl} alt={trimmedName || 'Token picture'} width={48} height={48} />
                    ) : (
                      avatarLetter
                    )}
                  </span>
                  <span className="min-w-0">
                    <b className="block font-semibold text-[var(--ink)]">Token picture</b>
                    <small className="block text-[12px] text-[var(--ink2)]">
                      {preparedIcon
                        ? `${preparedIcon.name} · ${Math.max(1, Math.round(preparedIcon.byteSize / 1024))} KB`
                        : 'PNG, JPG or WebP, square works best'}
                    </small>
                  </span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    id="launch-token-icon"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(event) => {
                      void handleFileSelect(event);
                    }}
                  />
                </label>

                {preparedIcon && (
                  <button
                    type="button"
                    aria-label="Remove selected token icon"
                    onClick={() => {
                      setPreparedIcon(null);
                      setIconError(null);
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                    className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--paper)] text-[var(--ink2)] hover:text-[var(--down)]"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>

              {iconError && (
                <p role="alert" className="mt-2 text-xs font-semibold text-[var(--down)]">
                  {iconError}
                </p>
              )}

              <div className="pour-f2-basics mt-3.5">
                <div className="pour-fl">
                  <label htmlFor="nm">Name</label>
                  <input
                    id="nm"
                    type="text"
                    maxLength={64}
                    placeholder="Cat Fund"
                    autoComplete="off"
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                      if (formError) setFormError(null);
                    }}
                  />
                </div>
                <div className="pour-fl">
                  <label htmlFor="tk">Ticker</label>
                  <input
                    id="tk"
                    type="text"
                    maxLength={10}
                    placeholder="CATF"
                    autoComplete="off"
                    value={symbol}
                    onChange={(event) => {
                      const next = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
                      setSymbol(next);
                      if (formError) setFormError(null);
                    }}
                  />
                </div>
              </div>

              <div className="pour-fl mt-3.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="launch-description">Description (optional)</label>
                  <span className="font-mono text-[11px] text-[var(--ink2)]">
                    {description.length}/{MAX_TOKEN_DESCRIPTION_LENGTH}
                  </span>
                </div>
                <textarea
                  id="launch-description"
                  maxLength={MAX_TOKEN_DESCRIPTION_LENGTH}
                  placeholder="Short pitch for your token. Saved and shown on the token page."
                  value={description}
                  onChange={(event) => {
                    setDescription(event.target.value);
                    if (formError) setFormError(null);
                  }}
                />
              </div>

              <div className="mt-3.5 grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                <div className="pour-fl !mb-0">
                  <label htmlFor="launch-social-x">X (optional)</label>
                  <input
                    id="launch-social-x"
                    type="text"
                    maxLength={256}
                    placeholder="@handle or x.com/..."
                    autoComplete="off"
                    value={socialX}
                    onChange={(event) => {
                      setSocialX(event.target.value);
                      if (formError) setFormError(null);
                    }}
                  />
                </div>
                <div className="pour-fl !mb-0">
                  <label htmlFor="launch-social-website">Website (optional)</label>
                  <input
                    id="launch-social-website"
                    type="url"
                    maxLength={256}
                    placeholder="https://example.com"
                    autoComplete="off"
                    value={socialWebsite}
                    onChange={(event) => {
                      setSocialWebsite(event.target.value);
                      if (formError) setFormError(null);
                    }}
                  />
                </div>
                <div className="pour-fl !mb-0">
                  <label htmlFor="launch-social-telegram">Telegram (optional)</label>
                  <input
                    id="launch-social-telegram"
                    type="text"
                    maxLength={256}
                    placeholder="@group or t.me/..."
                    autoComplete="off"
                    value={socialTelegram}
                    onChange={(event) => {
                      setSocialTelegram(event.target.value);
                      if (formError) setFormError(null);
                    }}
                  />
                </div>
              </div>
            </fieldset>

            {/* b) Paired with */}
            <fieldset className="pour-fs">
              <legend>Paired with</legend>
              <p className="pour-hint">
                The pool&apos;s trading pair asset. Buyers still pay with HYPE and ZapRouter swaps
                automatically.
              </p>

              <div className="pour-pairs" role="radiogroup" aria-label="Pair asset">
                {visiblePairGroups.map((group) => (
                  <div key={group.label} className="pour-pairs-grp">
                    <span>{group.label}</span>
                    <div className="pour-opts">
                      {group.items.map(({ asset, available, disabledReason }) => {
                        const addr = getAddress(asset.address);
                        const checked = available && getAddress(quoteAsset) === addr;
                        const display = resolveLaunchAssetDisplay(addr);
                        return (
                          <label
                            key={addr}
                            aria-disabled={!available}
                            title={disabledReason ?? undefined}
                            className={`pour-opt ${!available ? 'cursor-not-allowed opacity-55' : ''}`.trim()}
                          >
                            <input
                              type="radio"
                              name="pair"
                              value={asset.symbol}
                              checked={checked}
                              disabled={!available}
                              onChange={() => {
                                if (available) handleSelectQuoteAsset(addr);
                              }}
                            />
                            <span>
                              {display.label}
                              {display.label !== asset.symbol && (
                                <small className="font-mono">{asset.symbol}</small>
                              )}
                              {disabledReason && (
                                <small className="block text-[11px] font-normal opacity-80">
                                  {disabledReason}
                                </small>
                              )}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </fieldset>

            {/* c) What's inside */}
            <fieldset className="pour-fs">
              <legend>What&apos;s inside</legend>
              <p className="pour-hint">
                Where the creator part of every trade fee goes. This can never be changed after
                launch.
              </p>

              <VaultModeSelector
                vaultMode={vaultMode}
                onVaultModeChange={(nextMode) => {
                  setVaultMode(nextMode);
                  if (formError) setFormError(null);
                }}
                quoteAsset={quoteAsset}
                dividendRewardAsset={dividendRewardAsset}
                onDividendRewardAssetChange={handleSelectDividendRewardAsset}
                rewardOptions={dividendRewardOptions}
                enabledRewardAddresses={enabledRewardSet}
                payableRewardAddresses={payableRewardSet}
                availabilityReady={availabilityReady}
                isCheckingAvailability={isCheckingAvailability}
                onRetryAvailability={handleRetryAvailability}
                rewardUnavailableMessage={rewardUnavailableMessage}
                xHandle={xHandle}
                onXHandleChange={(nextX) => {
                  setXHandle(nextX);
                  if (formError) setFormError(null);
                }}
                teamSplits={teamSplits}
                onTeamSplitsChange={(nextSplits) => {
                  setTeamSplits(nextSplits);
                  if (formError) setFormError(null);
                }}
              />
            </fieldset>

            {/* d) Trading */}
            <fieldset className="pour-fs">
              <legend>Trading</legend>
              <p className="pour-hint">
                0.40% of every trade is the protocol fee. The rest of your fee goes to what&apos;s
                inside.
              </p>

              <div className="pour-fl">
                <span className="pour-lb" id="launch-swap-fee-label">
                  Swap fee
                </span>
                <div
                  className="pour-opts"
                  role="radiogroup"
                  aria-labelledby="launch-swap-fee-label"
                >
                  {LAUNCH_FEE_TIERS.map((tier) => {
                    const pct = tier / 100;
                    const checked = totalFeeBps === tier;
                    return (
                      <label key={tier} className="pour-opt">
                        <input
                          type="radio"
                          name="fee"
                          value={String(pct)}
                          checked={checked}
                          onChange={() => setTotalFeeBps(tier)}
                        />
                        <span>{pct}%</span>
                      </label>
                    );
                  })}
                </div>
                <small>You can lower it later, down to 0.40%, never raise it.</small>
              </div>

              <div className="pour-sw">
                <span>
                  <b>Anti-sniper window</b>
                  <small>
                    Buys in the first 15 minutes pay a higher fee that falls from 99% to normal.
                  </small>
                </span>
                <span className="pour-tg">
                  <input
                    type="checkbox"
                    id="snipe"
                    aria-label="Anti-sniper window"
                    checked={antiSniperEnabled}
                    onChange={(event) => setAntiSniperEnabled(event.target.checked)}
                  />
                  <i aria-hidden="true" />
                </span>
              </div>

              <div className="pour-sw">
                <span>
                  <b>Community takeover</b>
                  <small>
                    Relaunch an abandoned token. Gets a 1.2x Arena boost on day one.
                  </small>
                </span>
                <span className="pour-tg">
                  <input
                    type="checkbox"
                    id="cto"
                    aria-label="Community takeover"
                    checked={ctoEnabled}
                    onChange={(event) => {
                      setCtoEnabled(event.target.checked);
                      if (!event.target.checked) {
                        setCtoAddressInput('');
                      }
                      if (formError) setFormError(null);
                    }}
                  />
                  <i aria-hidden="true" />
                </span>
              </div>

              {ctoEnabled && (
                <div className="pour-fl mt-2.5">
                  <label htmlFor="ctoA">Original token address</label>
                  <input
                    id="ctoA"
                    type="text"
                    placeholder="0x..."
                    className="font-mono"
                    value={ctoAddressInput}
                    onChange={(event) => {
                      setCtoAddressInput(event.target.value);
                      if (formError) setFormError(null);
                    }}
                  />
                </div>
              )}

              <div className="pour-fl mt-3">
                <label htmlFor="dev">Buy at launch ({selectedQuoteMeta.symbol})</label>
                <input
                  id="dev"
                  type="text"
                  inputMode="decimal"
                  placeholder="0"
                  value={devBuyInput}
                  onChange={(event) => {
                    setDevBuyInput(event.target.value);
                    if (formError) setFormError(null);
                  }}
                />
                <small>
                  Optional. Capped at 10% of supply. Skips the anti-sniper fee, still pays the swap
                  fee.
                </small>
              </div>

              {/* Vanity 0x...901d salt reservation & re-roll panel */}
              <div className="mt-4 border-t border-[var(--line)] pt-3.5">
                <button
                  type="button"
                  onClick={() => setShowVanityPanel((prev) => !prev)}
                  aria-expanded={showVanityPanel}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3.5 py-2.5 text-left text-xs font-semibold text-[var(--ink)] transition-colors hover:border-[var(--ink2)]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--m1)]" aria-hidden="true" />
                    <span className="truncate">Vanity address (0x...901d)</span>
                    {predictedParts && (
                      <span className="shrink-0 font-mono text-[11px] font-medium text-[var(--ink2)]">
                        {shortenAddress(vanitySalt!.predictedAddress)}
                      </span>
                    )}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-[var(--ink2)] transition-transform ${
                      showVanityPanel ? 'rotate-180' : ''
                    }`}
                    aria-hidden="true"
                  />
                </button>

                {showVanityPanel && (
                  <div className="mt-3">
                    <VanitySaltCard
                      creator={address}
                      launchFactory={launchFactoryAddress}
                      memeTokenImpl={memeTokenImpl}
                      value={vanitySalt}
                      onChange={setVanitySalt}
                      autoInit={false}
                    />
                  </div>
                )}
              </div>
            </fieldset>
          </div>

          {/* Right column: Sticky preview card (goes below form on mobile) */}
          <aside className="pour-prev" aria-label="Preview">
            <div className="pour-pcard">
              <div className="pour-tok">
                <span className="pour-av" style={{ background: '#F0A81C', color: '#12100E' }}>
                  {preparedIcon?.previewUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element -- local FileReader blob preview */
                    <img src={preparedIcon.previewUrl} alt={trimmedName || 'Token preview'} width={48} height={48} />
                  ) : (
                    avatarLetter
                  )}
                </span>
                <span className="min-w-0">
                  <b className="truncate">{trimmedName || 'Your token'}</b>
                  <small className="font-mono">${trimmedSymbol || 'TICKER'}</small>
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="pour-badge pour-pcard-badge">
                  <i style={{ background: previewBadge.dot }} aria-hidden="true" />
                  <span>{previewBadge.label}</span>
                </span>
                {resolvedCtoOrigin && (
                  <span className="pour-badge pour-pcard-badge">
                    <i style={{ background: '#A78BFA' }} aria-hidden="true" />
                    <span>Migrated · 1.2x Day-1 Boost</span>
                  </span>
                )}
              </div>

              <div className="pour-split" data-testid="launch-fee-split">
                <div className="pour-split-row">
                  <span>
                    Every 100 {selectedQuoteMeta.symbol} traded pays {feePercentNumber}{' '}
                    {selectedQuoteMeta.symbol}
                  </span>
                </div>
                {splitRows.map((row) => (
                  <div key={row.label} className="grid gap-1.5">
                    <div className="pour-split-row">
                      <span>{row.label}</span>
                      <b className="pour-num">{row.value.toFixed(2)}</b>
                    </div>
                    <div className="pour-pipe">
                      <i
                        style={{
                          width: `${Math.min(100, (row.value / maxSplitRowValue) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <p className="pour-pcard-addr font-mono">
                Address will end in 901d · pool locked forever
              </p>

              {/* ERC-20 approval gate for non-HYPE dev buys */}
              {!launchSucceeded && allowanceInsufficient && (
                <button
                  type="button"
                  disabled={txBusy}
                  onClick={() => {
                    void handleApproveQuote();
                  }}
                  className="pour-btn pour-go border-[color-mix(in_srgb,var(--esp-ink)_35%,transparent)] text-[var(--esp-ink)] disabled:opacity-55"
                >
                  {isApproving
                    ? `Approving ${selectedQuoteMeta.symbol}…`
                    : `Approve ${selectedQuoteMeta.symbol} for first buy`}
                </button>
              )}

              {!launchSucceeded && isApproveReceiptError && approveTxHash && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-400/40 bg-red-500/15 px-3 py-2 text-xs font-medium text-red-200"
                >
                  <span>{approveReceiptError?.message ?? 'Token approval failed on-chain.'}</span>
                  <a
                    href={getExplorerTxUrl(approveTxHash, webConfig.chainId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono underline"
                  >
                    <span>Explorer</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              )}

              {!launchSucceeded && isApproveConfirmed && !allowanceInsufficient && devBuyWei > 0n && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 py-2 text-xs font-medium text-emerald-200"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{selectedQuoteMeta.symbol} approved for first buy.</span>
                </div>
              )}

              {/* Success state */}
              {launchSucceeded && launchedTokenAddress ? (
                <div className="pour-done" aria-live="polite" data-testid="launch-success-state">
                  <svg viewBox="0 0 100 100" role="img" aria-label="The Pour cat, awake">
                    <path d={CAT_BODY_PATH} fill="#F0A81C" />
                    <circle cx="36" cy="55" r="5.8" fill="#12100E" />
                    <circle cx="64" cy="55" r="5.8" fill="#12100E" />
                    <path d="M45.5 66 H54.5 L50 71.5 Z" fill="#12100E" />
                  </svg>
                  <p className="font-display text-[26px] font-[850] leading-tight">
                    It&apos;s live.
                  </p>
                  <p
                    className="mt-1.5 break-all font-mono text-xs opacity-80"
                    title={launchedTokenAddress}
                    data-testid="launched-token-address"
                  >
                    {shortenAddress(launchedTokenAddress)}
                  </p>

                  {isUploadingIcon && !uploadedImageUrl && (
                    <p className="mt-2 text-xs opacity-80">Uploading token artwork…</p>
                  )}
                  {uploadStatus && <p className="mt-2 text-xs opacity-80">{uploadStatus}</p>}
                  {uploadedImageUrl && (
                    <p className="mt-1 text-xs text-emerald-300">Token artwork uploaded.</p>
                  )}
                  {isSavingMetadata && !savedMetadata && (
                    <p className="mt-2 text-xs opacity-80">Saving description and links…</p>
                  )}
                  {metadataStatus && <p className="mt-2 text-xs opacity-80">{metadataStatus}</p>}
                  {savedMetadata && (
                    <p className="mt-1 text-xs text-emerald-300">Description and links saved.</p>
                  )}

                  <div className="mt-4 grid gap-2">
                    <Link
                      href={`/token/${launchedTokenAddress}`}
                      className="pour-btn pour-go border-[var(--esp-ink)] text-[var(--esp-ink)]"
                    >
                      Open the token page
                    </Link>

                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {launchTxHash && (
                        <a
                          href={getExplorerTxUrl(launchTxHash, webConfig.chainId)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--esp-ink)_30%,transparent)] px-3 py-1.5 text-xs font-semibold text-[var(--esp-ink)]"
                        >
                          <span>Explorer</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      )}
                      {preparedIcon && !uploadedImageUrl && !isUploadingIcon && webConfig.apiUrl && (
                        <button
                          type="button"
                          disabled={isSigningImage || isUploadingIcon}
                          onClick={() => {
                            void handleIconUploadForToken(launchedTokenAddress);
                          }}
                          className="inline-flex cursor-pointer items-center rounded-full border border-[color-mix(in_srgb,var(--esp-ink)_30%,transparent)] px-3 py-1.5 text-xs font-semibold text-[var(--esp-ink)]"
                        >
                          {isSigningImage ? 'Signing…' : 'Retry artwork upload'}
                        </button>
                      )}
                      {hasPendingMetadata && !savedMetadata && !isSavingMetadata && webConfig.apiUrl && (
                        <button
                          type="button"
                          disabled={isSigningImage || isSavingMetadata}
                          onClick={() => {
                            void handleSaveMetadataForToken(launchedTokenAddress);
                          }}
                          className="inline-flex cursor-pointer items-center rounded-full border border-[color-mix(in_srgb,var(--esp-ink)_30%,transparent)] px-3 py-1.5 text-xs font-semibold text-[var(--esp-ink)]"
                        >
                          {isSigningImage ? 'Signing…' : 'Retry saving details'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  {isLaunchReceiptError && launchTxHash && (
                    <div
                      role="alert"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-400/40 bg-red-500/15 px-3 py-2 text-xs font-medium text-red-200"
                    >
                      <span>{launchReceiptError?.message ?? 'Launch transaction reverted on-chain.'}</span>
                      <a
                        href={getExplorerTxUrl(launchTxHash, webConfig.chainId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono underline"
                      >
                        <span>Explorer</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </div>
                  )}

                  {formError && (
                    <p className="pour-err" role="alert">
                      {formError}
                    </p>
                  )}

                  <button
                    className="pour-btn pour-btn-solid pour-go disabled:cursor-not-allowed disabled:opacity-65"
                    type="submit"
                    disabled={
                      isSwitchingChain ||
                      (!canConnectOrSwitch && (txBusy || allowanceInsufficient || !availabilityReady))
                    }
                    style={{
                      background: '#F0A81C',
                      color: '#12100E',
                      borderColor: '#F0A81C',
                    }}
                  >
                    {submitLabel}
                  </button>
                </>
              )}
            </div>
          </aside>
        </form>
      </div>

      <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
