'use client';

import {
  ELYSIUM_ADDRESSES,
  ERC20_ABI,
  LAUNCH_FACTORY_ABI,
  MAX_DEV_BUY_TOKENS,
  SNIPER_DECAY_DURATION,
  SNIPER_START_FEE_BPS,
  normalizeXHandle,
} from '@pour/shared';
import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  ImagePlus,
  Lock,
  Rocket,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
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
} from 'viem';
import {
  useAccount,
  useChainId,
  useReadContract,
  useSignMessage,
  useWaitForTransactionReceipt,
  useWriteContract,
} from 'wagmi';
import {
  type SelectedVanitySalt,
  VanitySaltCard,
} from '@/components/launch/VanitySaltCard';
import { VaultModeSelector } from '@/components/launch/VaultModeSelector';
import { WalletModal } from '@/components/layout/WalletModal';
import { LiquidGoldCanvas } from '@/components/motion/LiquidGoldCanvas';
import { EDITORIAL_EASE, EditorialCollapse } from '@/components/motion/MotionPrimitives';
import { AssetBadge, resolveAssetMeta } from '@/components/ui/AssetBadge';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { ApiClientError, uploadTokenImage } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { formatBps, formatTokenAmount, shortenAddress, splitVanityAddress } from '@/lib/format';
import {
  type AllowedImageMimeType,
  DIRECT_QUOTE_OPTIONS,
  EXPLORER_BASE,
  LAUNCH_FEE_TIERS,
  type LaunchFeeTier,
  type TeamSplitRowInput,
  type VaultModeId,
  buildImageUploadMessage,
  buildLaunchContractArgs,
  computeImageSha256Hex,
  computeLaunchFeeBreakdown,
  createSaltPreview,
  isPreviewBullionAsset,
  validatePourSplitWallets,
  validateTeamSplits,
  validateTokenImageBuffer,
} from '@/lib/launch';
import { PREVIEW_GOLD_ADDRESS } from '@/lib/previewData';
import { formatWalletError } from '@/lib/walletError';

interface PreparedTokenIcon {
  readonly file: File;
  readonly name: string;
  readonly mimeType: AllowedImageMimeType;
  readonly byteSize: number;
  readonly sha256: string;
  readonly previewUrl: string;
}

const DEFAULT_TEAM_SPLITS: readonly TeamSplitRowInput[] = [
  { account: '', bps: '5000' },
  { account: '', bps: '5000' },
];

export interface LaunchFormProps {
  readonly className?: string;
}

/** 2-Step Pons x Montra editorial Launch Wizard with sticky live preview and collapsible advanced options. */
export function LaunchForm({ className = '' }: LaunchFormProps) {
  const mounted = useMounted();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const { address, isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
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

  const [step, setStep] = useState<1 | 2>(1);
  const [walletOpen, setWalletOpen] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showVanityPanel, setShowVanityPanel] = useState(false);

  const [ctoOriginAddress, setCtoOriginAddress] = useState<Address | null>(initialCtoAddress);
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [quoteAsset, setQuoteAsset] = useState<Address>(zeroAddress);
  const [totalFeeBps, setTotalFeeBps] = useState<LaunchFeeTier>(200);
  const [antiSniperEnabled, setAntiSniperEnabled] = useState(true);
  const [vaultMode, setVaultMode] = useState<VaultModeId>(0);
  const [dividendRewardAsset, setDividendRewardAsset] = useState<Address>(
    contractsReady ? ELYSIUM_ADDRESSES.EQSPCX : PREVIEW_GOLD_ADDRESS,
  );
  const [xHandle, setXHandle] = useState('');
  const [teamSplits, setTeamSplits] = useState<readonly TeamSplitRowInput[]>(DEFAULT_TEAM_SPLITS);
  const [pourMarketingWallet, setPourMarketingWallet] = useState('');
  const [pourTreasuryWallet, setPourTreasuryWallet] = useState('');
  const [devBuyInput, setDevBuyInput] = useState('');
  const [vanitySalt, setVanitySalt] = useState<SelectedVanitySalt | null>(null);

  const [preparedIcon, setPreparedIcon] = useState<PreparedTokenIcon | null>(null);
  const [iconError, setIconError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [uploadedImageUrl, setUploadedImageUrl] = useState<string | null>(null);

  const autoUploadedTokenRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastSaltScopeRef = useRef<string | null>(null);

  useEffect(() => {
    setCtoOriginAddress(initialCtoAddress);
  }, [initialCtoAddress]);

  useEffect(() => {
    return () => {
      if (preparedIcon?.previewUrl) {
        URL.revokeObjectURL(preparedIcon.previewUrl);
      }
    };
  }, [preparedIcon]);

  const { data: memeTokenImplData } = useReadContract({
    address: launchFactoryAddress,
    abi: LAUNCH_FACTORY_ABI,
    functionName: 'memeTokenImpl',
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady,
    },
  });

  const memeTokenImpl =
    typeof memeTokenImplData === 'string' && isAddress(memeTokenImplData)
      ? getAddress(memeTokenImplData)
      : undefined;

  // Initialize local 0x...901d vanity salt once per scope without mounting a duplicate VanitySaltCard.
  useEffect(() => {
    if (!mounted) return;
    const scopeKey = `${address ?? 'none'}:${launchFactoryAddress}:${memeTokenImpl ?? 'none'}`;
    if (lastSaltScopeRef.current === scopeKey) return;
    lastSaltScopeRef.current = scopeKey;
    const preview = createSaltPreview({
      creator: address,
      launchFactory: launchFactoryAddress,
      memeTokenImpl,
      startNonce: 0n,
    });
    setVanitySalt({
      userSalt: preview.userSalt,
      predictedAddress: preview.predictedAddress,
      saltSig: '0x',
      saltDeadline: 0n,
      source: 'local',
      isPreview: preview.isPreview,
    });
  }, [address, launchFactoryAddress, memeTokenImpl, mounted]);

  const selectedQuoteMeta = useMemo(
    () =>
      DIRECT_QUOTE_OPTIONS.find(
        (item) => getAddress(item.address) === getAddress(quoteAsset),
      ) ?? DIRECT_QUOTE_OPTIONS[0]!,
    [quoteAsset],
  );

  const devBuyWei = useMemo(() => {
    const trimmed = devBuyInput.trim();
    if (trimmed.length === 0) return 0n;
    try {
      const parsed = parseUnits(trimmed, selectedQuoteMeta.decimals);
      return parsed > 0n ? parsed : 0n;
    } catch {
      return -1n;
    }
  }, [devBuyInput, selectedQuoteMeta.decimals]);

  const needsQuoteApproval =
    quoteAsset !== zeroAddress && devBuyWei > 0n && contractsReady && onConfiguredChain;

  const { data: quoteAllowanceData, refetch: refetchAllowance } = useReadContract({
    address: quoteAsset,
    abi: ERC20_ABI,
    functionName: 'allowance',
    args: address && launchFactoryAddress !== zeroAddress ? [address, launchFactoryAddress] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && isConnected && Boolean(address) && needsQuoteApproval,
    },
  });

  const currentAllowance = typeof quoteAllowanceData === 'bigint' ? quoteAllowanceData : 0n;
  const allowanceInsufficient = needsQuoteApproval && currentAllowance < devBuyWei;

  const {
    writeContractAsync: writeApproveAsync,
    data: approveTxHash,
    isPending: isApproveWriting,
  } = useWriteContract();
  const { isLoading: isApproveConfirming, isSuccess: isApproveConfirmed } =
    useWaitForTransactionReceipt({ hash: approveTxHash });

  useEffect(() => {
    if (isApproveConfirmed) {
      void refetchAllowance();
    }
  }, [isApproveConfirmed, refetchAllowance]);

  const {
    writeContractAsync: writeLaunchAsync,
    data: launchTxHash,
    isPending: isWriting,
  } = useWriteContract();
  const {
    data: receipt,
    isLoading: isConfirming,
    isSuccess: isConfirmed,
  } = useWaitForTransactionReceipt({ hash: launchTxHash });
  const { signMessageAsync, isPending: isSigningImage } = useSignMessage();

  const launchedTokenAddress = useMemo(() => {
    if (!receipt || !isConfirmed) return null;
    try {
      const events = parseEventLogs({
        abi: LAUNCH_FACTORY_ABI,
        eventName: 'TokenLaunched',
        logs: receipt.logs,
      });
      const first = events[0];
      if (first && first.args.token) {
        return getAddress(first.args.token);
      }
    } catch {
      // Fallback to predicted vanity address
    }
    return vanitySalt?.predictedAddress ?? null;
  }, [isConfirmed, receipt, vanitySalt?.predictedAddress]);

  const handleIconUploadForToken = useCallback(
    async (targetToken: Address): Promise<void> => {
      if (!preparedIcon) return;
      setUploadStatus(null);
      if (!webConfig.apiUrl) {
        setUploadStatus('Preview mode — artwork uploads open once the live server is active.');
        return;
      }

      try {
        const timestamp = Math.floor(Date.now() / 1000);
        const message = buildImageUploadMessage({
          chainId: webConfig.chainId,
          tokenAddress: targetToken,
          sha256: preparedIcon.sha256,
          timestamp,
        });
        const signature = await signMessageAsync({ message });
        const uploaded = await uploadTokenImage({
          tokenAddress: targetToken,
          file: preparedIcon.file,
          signature,
          timestamp,
        });
        setUploadedImageUrl(uploaded.imageUrl);
        setUploadStatus(`Uploaded ${preparedIcon.name} (${uploaded.mimeType}).`);
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
        void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(targetToken) });
      } catch (error) {
        if (error instanceof ApiClientError && error.code === 'PREVIEW_MODE_READONLY') {
          setUploadStatus('Preview mode — artwork uploads open once the live server is active.');
        } else {
          setUploadStatus(
            formatWalletError(error, 'Artwork upload failed — click retry below.'),
          );
        }
      }
    },
    [preparedIcon, queryClient, signMessageAsync, webConfig.apiUrl, webConfig.chainId],
  );

  useEffect(() => {
    if (!isConfirmed) return;
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.unclaimedXAll() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.saltStats() });
    if (launchedTokenAddress) {
      void queryClient.invalidateQueries({
        queryKey: pourQueryKeys.tokenDetail(launchedTokenAddress),
      });
    }
  }, [isConfirmed, launchedTokenAddress, queryClient]);

  useEffect(() => {
    if (
      !mounted ||
      !isConfirmed ||
      !launchedTokenAddress ||
      !preparedIcon ||
      !webConfig.apiUrl ||
      autoUploadedTokenRef.current === launchedTokenAddress
    ) {
      return;
    }
    autoUploadedTokenRef.current = launchedTokenAddress;
    void handleIconUploadForToken(launchedTokenAddress);
  }, [
    handleIconUploadForToken,
    isConfirmed,
    launchedTokenAddress,
    mounted,
    preparedIcon,
    webConfig.apiUrl,
  ]);

  const feeBreakdown = useMemo(
    () => computeLaunchFeeBreakdown(totalFeeBps, quoteAsset === zeroAddress),
    [quoteAsset, totalFeeBps],
  );

  const predictedParts = vanitySalt ? splitVanityAddress(vanitySalt.predictedAddress) : null;
  const rewardMeta = resolveAssetMeta(dividendRewardAsset);
  const isApproving = isApproveWriting || isApproveConfirming;
  const isLaunching = isWriting || isConfirming;
  const txBusy = isApproving || isLaunching;

  const step1Valid = name.trim().length > 0 && name.trim().length <= 64 && symbol.trim().length > 0 && symbol.trim().length <= 16;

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
    if (!contractsReady || !isConnected || !address || !onConfiguredChain || devBuyWei <= 0n) return;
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

  function handleContinueToEconomics(): void {
    setFormError(null);
    if (!step1Valid) {
      setFormError('Enter both a Token Name and Ticker Symbol to continue.');
      return;
    }
    setStep(2);
  }

  async function handleLaunchSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    const trimmedSymbol = symbol.trim();
    if (trimmedName.length === 0 || trimmedName.length > 64) {
      setStep(1);
      setFormError('Token Name must be between 1 and 64 characters.');
      return;
    }
    if (trimmedSymbol.length === 0 || trimmedSymbol.length > 16) {
      setStep(1);
      setFormError('Ticker Symbol must be between 1 and 16 characters.');
      return;
    }
    if (devBuyWei < 0n) {
      setFormError(`Enter a valid non-negative ${selectedQuoteMeta.symbol} amount for your first buy.`);
      return;
    }
    if (vaultMode === 1 || vaultMode === 2) {
      try {
        normalizeXHandle(xHandle);
      } catch {
        setFormError('Enter a valid X handle (1–15 letters, numbers, or underscores).');
        return;
      }
    }

    let normalizedSplits: ReturnType<typeof validateTeamSplits>['normalizedSplits'] = [];
    if (vaultMode === 4) {
      const splitCheck = validateTeamSplits(teamSplits);
      if (!splitCheck.valid) {
        setFormError(splitCheck.error ?? 'Invalid team split configuration.');
        return;
      }
      normalizedSplits = splitCheck.normalizedSplits;
    } else if (vaultMode === 5) {
      const pourCheck = validatePourSplitWallets(pourMarketingWallet, pourTreasuryWallet);
      if (!pourCheck.valid) {
        setFormError(pourCheck.error ?? 'Invalid POUR Split wallets.');
        return;
      }
      normalizedSplits = pourCheck.normalizedSplits;
    }

    if (!vanitySalt) {
      setFormError('Your 0x...901d vanity address is still initializing. Try again in a second.');
      return;
    }

    if (!contractsReady) {
      setFormError(
        'Preview mode — live launches open once POUR contracts deploy on Elysium.',
      );
      return;
    }
    const usesDividends = vaultMode === 0 || vaultMode === 2;
    if (usesDividends && isPreviewBullionAsset(dividendRewardAsset)) {
      setFormError(
        'Preview GOLD/SILVER placeholders are unavailable on live contracts; choose a live hard asset like EQSPCX or kHYPE.',
      );
      return;
    }
    if (!mounted || !isConnected || !address) {
      setWalletOpen(true);
      setFormError('Connect your wallet before launching.');
      return;
    }
    if (!onConfiguredChain) {
      setFormError(`Switch your wallet to ${webConfig.chain.name} (${webConfig.chainId}) to launch.`);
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
        dividendRewardAsset,
        xHandle,
        teamSplits: normalizedSplits,
        ctoOriginAddress,
        userSalt: vanitySalt.userSalt,
        saltSig: vanitySalt.saltSig,
        saltDeadline: vanitySalt.saltDeadline,
        devBuyQuoteWei: devBuyWei,
        minDevTokensOut: devBuyWei > 0n ? 1n : 0n,
        contractsConfigured: contractsReady,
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

  return (
    <>
      <form
        onSubmit={(event) => {
          void handleLaunchSubmit(event);
        }}
        className={`min-w-0 space-y-6 ${className}`.trim()}
      >
        {/* Editorial Header */}
        <header className="card-porcelain relative overflow-hidden rounded-2xl p-6 sm:p-8">
          <LiquidGoldCanvas variant="launch" />
          <div className="relative z-10 flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-2">
              <h1 className="font-serif-editorial text-4xl leading-none text-ink sm:text-5xl">
                Launch a token on <span className="italic text-molten-gold">POUR</span>.
              </h1>
              <p className="max-w-xl text-sm leading-relaxed text-ink-secondary">
                Two quick steps on Elysium. Give it a name and a face, choose where fees go, and
                your locked Uniswap V4 pool opens live the moment you sign.
              </p>
            </div>

            {ctoOriginAddress && (
              <div className="flex items-center gap-2 rounded-xl border border-violet-500/30 bg-violet-500/10 px-3.5 py-2 text-xs text-ink">
                <ShieldCheck className="h-4 w-4 shrink-0 text-violet-500" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="font-semibold">Montra CTO · 1.2x Day-1 Boost</p>
                  <p className="truncate font-mono text-[11px] text-ink-secondary">
                    {shortenAddress(ctoOriginAddress)}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Clear Montra CTO origin"
                  onClick={() => setCtoOriginAddress(null)}
                  className="ml-1 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md hover:bg-[var(--pour-surface)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        </header>

        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          {/* Left Column: 2-Step Creator Wizard */}
          <div className="card-porcelain min-w-0 rounded-2xl p-6 sm:p-7 lg:col-span-7">
            {/* Step Progress Tabs */}
            <div className="mb-6 flex items-center gap-4 border-b border-hairline pb-4">
              <button
                type="button"
                onClick={() => {
                  setFormError(null);
                  setStep(1);
                }}
                className={`inline-flex cursor-pointer items-center gap-2 text-xs font-semibold transition-colors ${
                  step === 1 ? 'text-ink' : 'text-ink-muted hover:text-ink'
                }`}
              >
                <span
                  className={`inline-flex h-5 w-5 items-center justify-center rounded-full font-mono text-[11px] ${
                    step === 1
                      ? 'bg-[var(--pour-ink)] text-[var(--pour-canvas)]'
                      : 'border border-hairline bg-[var(--pour-surface-secondary)] text-ink-secondary'
                  }`}
                >
                  1
                </span>
                <span>Identity</span>
              </button>

              <span className="h-px w-6 bg-[var(--pour-border)]" aria-hidden="true" />

              <button
                type="button"
                onClick={() => {
                  setFormError(null);
                  setStep(2);
                }}
                className={`inline-flex cursor-pointer items-center gap-2 text-xs font-semibold transition-colors ${
                  step === 2 ? 'text-ink' : 'text-ink-muted hover:text-ink'
                }`}
              >
                <span
                  className={`inline-flex h-5 w-5 items-center justify-center rounded-full font-mono text-[11px] ${
                    step === 2
                      ? 'bg-[var(--pour-ink)] text-[var(--pour-canvas)]'
                      : 'border border-hairline bg-[var(--pour-surface-secondary)] text-ink-secondary'
                  }`}
                >
                  2
                </span>
                <span>Economics &amp; Vault</span>
              </button>
            </div>

            <AnimatePresence mode="wait">
              {step === 1 ? (
                <motion.div
                  key="launch-step-1"
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -8 }}
                  transition={{ duration: 0.22, ease: EDITORIAL_EASE }}
                  className="space-y-5"
                >
                  <div>
                    <h2 className="font-serif-editorial text-2xl text-ink">
                      Give it a name and a face.
                    </h2>
                    <p className="mt-1 text-xs text-ink-secondary">
                      Your artwork uploads via your creator wallet signature right after launch.
                    </p>
                  </div>

                  {/* Artwork Upload */}
                  <div className="flex flex-wrap items-center gap-4">
                    <div className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-dashed border-[var(--pour-border-strong)] bg-[var(--pour-surface-secondary)]">
                      {preparedIcon?.previewUrl ? (
                        <img
                          src={preparedIcon.previewUrl}
                          alt={name || 'Token preview'}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <ImagePlus className="h-5 w-5 text-ink-muted" aria-hidden="true" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          ref={fileInputRef}
                          id="launch-token-icon"
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          onChange={(event) => {
                            void handleFileSelect(event);
                          }}
                          className="sr-only"
                        />
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="btn-porcelain inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs"
                        >
                          <span>{preparedIcon ? 'Replace image' : 'Upload image'}</span>
                        </button>
                        {preparedIcon && (
                          <button
                            type="button"
                            aria-label="Remove selected token icon"
                            onClick={() => {
                              setPreparedIcon(null);
                              setIconError(null);
                              if (fileInputRef.current) fileInputRef.current.value = '';
                            }}
                            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-hairline text-ink-muted hover:text-[var(--pour-negative)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                      <p className="text-[11px] text-ink-muted">
                        {preparedIcon
                          ? `${preparedIcon.name} · ${Math.max(1, Math.round(preparedIcon.byteSize / 1024))} KB`
                          : 'Optional · PNG, JPEG, or WebP up to 2 MB'}
                      </p>
                      {iconError && (
                        <p role="alert" className="text-xs font-medium text-[var(--pour-negative)]">
                          {iconError}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Name & Ticker */}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <div className="flex items-center justify-between">
                        <label htmlFor="launch-token-name" className="text-xs font-semibold text-ink">
                          Name
                        </label>
                        <span className="font-mono text-[10px] text-ink-muted tabular-nums">
                          {name.length}/64
                        </span>
                      </div>
                      <input
                        id="launch-token-name"
                        type="text"
                        maxLength={64}
                        required
                        value={name}
                        onChange={(event) => {
                          setName(event.target.value);
                          if (formError) setFormError(null);
                        }}
                        placeholder="Aurelia Bullion"
                        className="input-porcelain mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-sm placeholder:text-ink-muted"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between">
                        <label htmlFor="launch-token-symbol" className="text-xs font-semibold text-ink">
                          Ticker
                        </label>
                        <span className="font-mono text-[10px] text-ink-muted tabular-nums">
                          {symbol.length}/16
                        </span>
                      </div>
                      <div className="input-group-porcelain mt-1.5 flex items-center rounded-xl px-3.5">
                        <span className="select-none font-mono text-sm font-semibold text-ink-muted">
                          $
                        </span>
                        <input
                          id="launch-token-symbol"
                          type="text"
                          maxLength={16}
                          required
                          value={symbol}
                          onChange={(event) => {
                            setSymbol(event.target.value.toUpperCase());
                            if (formError) setFormError(null);
                          }}
                          placeholder="AURE"
                          className="w-full px-1.5 py-2.5 font-mono text-sm font-semibold text-ink placeholder:text-ink-muted"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Quote Pair */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span id="launch-quote-asset-label" className="text-xs font-semibold text-ink">
                        Trades against
                      </span>
                      <span className="text-[11px] text-ink-muted">
                        Locked for good once launched
                      </span>
                    </div>

                    <div
                      role="group"
                      aria-labelledby="launch-quote-asset-label"
                      className="flex flex-wrap gap-1.5"
                    >
                      {DIRECT_QUOTE_OPTIONS.map((asset) => {
                        const selected = getAddress(quoteAsset) === getAddress(asset.address);
                        return (
                          <button
                            key={asset.address}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setQuoteAsset(getAddress(asset.address))}
                            className={`cursor-pointer rounded-lg border px-3 py-1.5 font-mono text-xs font-medium transition-colors ${
                              selected
                                ? 'border-[var(--pour-ink)] bg-[var(--pour-ink)] text-[var(--pour-canvas)]'
                                : 'border-hairline bg-[var(--pour-surface)] text-ink-secondary hover:border-[var(--pour-border-strong)] hover:text-ink'
                            }`}
                          >
                            {asset.symbol}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {formError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs font-medium text-[var(--pour-negative)]"
                    >
                      {formError}
                    </div>
                  )}

                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      onClick={handleContinueToEconomics}
                      className="btn-editorial-primary inline-flex cursor-pointer items-center gap-2 rounded-xl px-5 py-2.5 text-sm"
                    >
                      <span>Continue to Economics</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  key="launch-step-2"
                  initial={{ opacity: 0, x: 8 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 8 }}
                  transition={{ duration: 0.22, ease: EDITORIAL_EASE }}
                  className="space-y-6"
                >
                  <div>
                    <h2 className="font-serif-editorial text-2xl text-ink">
                      Choose how fees work.
                    </h2>
                    <p className="mt-1 text-xs text-ink-secondary">
                      This route is locked on-chain at launch so holders know exactly where fees go.
                    </p>
                  </div>

                  {/* Vault Mode Selector */}
                  <VaultModeSelector
                    vaultMode={vaultMode}
                    onVaultModeChange={setVaultMode}
                    quoteAsset={quoteAsset}
                    dividendRewardAsset={dividendRewardAsset}
                    onDividendRewardAssetChange={setDividendRewardAsset}
                    xHandle={xHandle}
                    onXHandleChange={setXHandle}
                    teamSplits={teamSplits}
                    onTeamSplitsChange={setTeamSplits}
                    pourMarketingWallet={pourMarketingWallet}
                    onPourMarketingWalletChange={setPourMarketingWallet}
                    pourTreasuryWallet={pourTreasuryWallet}
                    onPourTreasuryWalletChange={setPourTreasuryWallet}
                    contractsConfigured={contractsReady}
                  />

                  {/* Swap Fee Tier */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-ink">Swap fee</span>
                      <span className="font-mono text-[11px] text-ink-secondary tabular-nums">
                        {formatBps(feeBreakdown.creatorBps)} to vault ·{' '}
                        {formatBps(feeBreakdown.protocolBps)} protocol
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-2">
                      {LAUNCH_FEE_TIERS.map((tier) => {
                        const active = totalFeeBps === tier;
                        return (
                          <button
                            key={tier}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setTotalFeeBps(tier)}
                            className={`cursor-pointer rounded-xl border py-2 text-center font-mono text-xs font-semibold transition-all ${
                              active
                                ? 'border-[var(--pour-accent)] bg-[var(--pour-accent-soft)] text-ink ring-1 ring-[var(--pour-accent)]/35'
                                : 'border-hairline bg-[var(--pour-surface)] text-ink-secondary hover:border-[var(--pour-border-strong)] hover:text-ink'
                            }`}
                          >
                            {formatBps(tier)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Collapsible Protections & First Buy */}
                  <div className="space-y-2.5 border-t border-hairline pt-4">
                    <button
                      type="button"
                      onClick={() => setShowAdvanced((prev) => !prev)}
                      aria-expanded={showAdvanced}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/55 px-4 py-3 text-left text-xs transition-colors hover:border-[var(--pour-border-strong)]"
                    >
                      <div className="min-w-0 truncate">
                        <span className="font-semibold text-ink">
                          Anti-snipe &amp; first buy
                        </span>
                        <span className="ml-2 font-mono text-[11px] text-ink-secondary">
                          {antiSniperEnabled ? 'Shield On (15m)' : 'Shield Off'}
                          {devBuyInput.trim().length > 0
                            ? ` · First buy ${devBuyInput.trim()} ${selectedQuoteMeta.symbol}`
                            : ''}
                        </span>
                      </div>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 text-ink-muted transition-transform ${
                          showAdvanced ? 'rotate-180' : ''
                        }`}
                        aria-hidden="true"
                      />
                    </button>

                    <EditorialCollapse open={showAdvanced}>
                      <div className="space-y-4 rounded-xl border border-hairline bg-[var(--pour-surface)] p-4">
                        <div className="flex items-center justify-between gap-4">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-ink">Anti-sniper shield</p>
                            <p className="mt-0.5 text-[11px] leading-relaxed text-ink-secondary">
                              Starts at {formatBps(SNIPER_START_FEE_BPS)} and decays linearly over{' '}
                              {Math.round(Number(SNIPER_DECAY_DURATION) / 60)} minutes so bots can&apos;t
                              front-run your pool.
                            </p>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={antiSniperEnabled}
                            aria-label="Toggle anti-sniper decay"
                            onClick={() => setAntiSniperEnabled((prev) => !prev)}
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                              antiSniperEnabled
                                ? 'border-[var(--pour-accent)] bg-[var(--pour-accent)]'
                                : 'border-hairline bg-[var(--pour-surface-secondary)]'
                            }`}
                          >
                            <span
                              className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                                antiSniperEnabled ? 'translate-x-5' : 'translate-x-1'
                              }`}
                            />
                          </button>
                        </div>

                        <div className="border-t border-hairline pt-3.5">
                          <div className="flex items-center justify-between gap-2">
                            <label htmlFor="launch-dev-buy" className="text-xs font-semibold text-ink">
                              First buy ({selectedQuoteMeta.symbol}, optional)
                            </label>
                            <span className="font-mono text-[11px] text-ink-muted">
                              Cap: {formatTokenAmount(MAX_DEV_BUY_TOKENS, 18, 0)} (10%)
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-ink-secondary">
                            Lands inside your launch transaction itself so no bot gets in before you.
                          </p>
                          <div className="input-group-porcelain mt-2 flex items-center rounded-xl px-3.5">
                            <input
                              id="launch-dev-buy"
                              type="text"
                              inputMode="decimal"
                              value={devBuyInput}
                              onChange={(event) => setDevBuyInput(event.target.value)}
                              placeholder="0.0"
                              className="w-full py-2.5 font-mono text-sm text-ink placeholder:text-ink-muted"
                            />
                            <span className="select-none font-mono text-xs font-semibold text-ink-secondary">
                              {selectedQuoteMeta.symbol}
                            </span>
                          </div>
                        </div>
                      </div>
                    </EditorialCollapse>

                    {/* Collapsible Vanity Address Controls */}
                    <button
                      type="button"
                      onClick={() => setShowVanityPanel((prev) => !prev)}
                      aria-expanded={showVanityPanel}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/55 px-4 py-3 text-left text-xs transition-colors hover:border-[var(--pour-border-strong)]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--pour-accent)]" aria-hidden="true" />
                        <span className="truncate font-semibold text-ink">Vanity address (0x...901d)</span>
                        {predictedParts && (
                          <span className="shrink-0 font-mono text-[11px] text-ink-secondary">
                            {shortenAddress(vanitySalt!.predictedAddress)}
                          </span>
                        )}
                      </div>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 text-ink-muted transition-transform ${
                          showVanityPanel ? 'rotate-180' : ''
                        }`}
                        aria-hidden="true"
                      />
                    </button>

                    <EditorialCollapse open={showVanityPanel}>
                      <VanitySaltCard
                        creator={address}
                        launchFactory={launchFactoryAddress}
                        memeTokenImpl={memeTokenImpl}
                        value={vanitySalt}
                        onChange={setVanitySalt}
                        autoInit={false}
                      />
                    </EditorialCollapse>
                  </div>

                  {formError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs font-medium text-[var(--pour-negative)]"
                    >
                      {formError}
                    </div>
                  )}

                  {allowanceInsufficient && (
                    <button
                      type="button"
                      disabled={txBusy}
                      onClick={() => {
                        void handleApproveQuote();
                      }}
                      className="btn-porcelain flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold disabled:opacity-55"
                    >
                      <span>
                        {isApproving
                          ? `Approving ${selectedQuoteMeta.symbol}...`
                          : `Approve ${selectedQuoteMeta.symbol} for first buy`}
                      </span>
                    </button>
                  )}

                  {isApproveConfirmed && (
                    <div
                      role="status"
                      className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-[var(--pour-positive)]"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{selectedQuoteMeta.symbol} approved for first buy.</span>
                    </div>
                  )}

                  {/* Footer Action Buttons */}
                  <div className="flex items-center justify-between gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setFormError(null);
                        setStep(1);
                      }}
                      className="btn-porcelain inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Identity</span>
                    </button>

                    <button
                      type="submit"
                      disabled={txBusy || allowanceInsufficient}
                      className="btn-molten inline-flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60 sm:flex-none"
                    >
                      <Rocket className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {isLaunching
                          ? 'Launching on Elysium...'
                          : devBuyWei > 0n
                            ? `Launch + Buy ${devBuyInput.trim()} ${selectedQuoteMeta.symbol}`
                            : 'Launch Token · 0 HYPE'}
                      </span>
                    </button>
                  </div>

                  {/* Confirmation Banner */}
                  {isConfirmed && launchedTokenAddress && (
                    <div className="space-y-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs">
                      <div className="flex items-center gap-2 font-semibold text-[var(--pour-positive)]">
                        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>Live on Kinetiq Elysium</span>
                      </div>
                      <p className="break-all font-mono text-ink">{launchedTokenAddress}</p>
                      {uploadStatus && <p className="text-ink-secondary">{uploadStatus}</p>}
                      {uploadedImageUrl && (
                        <p className="text-[var(--pour-positive)]">Token artwork uploaded.</p>
                      )}
                      <div className="flex flex-wrap gap-2 pt-1">
                        <Link
                          href={`/token/${launchedTokenAddress}`}
                          className="btn-editorial-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs"
                        >
                          <span>Open Trading Terminal</span>
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </Link>
                        {launchTxHash && (
                          <a
                            href={`${EXPLORER_BASE}/tx/${launchTxHash}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn-porcelain inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs"
                          >
                            <span>Explorer</span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                        {preparedIcon && !uploadedImageUrl && webConfig.apiUrl && (
                          <button
                            type="button"
                            disabled={isSigningImage}
                            onClick={() => {
                              void handleIconUploadForToken(launchedTokenAddress);
                            }}
                            className="btn-porcelain inline-flex cursor-pointer items-center rounded-lg px-3 py-1.5 text-xs"
                          >
                            {isSigningImage ? 'Signing...' : 'Retry artwork upload'}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Right Column: Sticky "On the board" Live Preview */}
          <aside
            aria-label="Live market preview"
            className="space-y-4 lg:sticky lg:top-20 lg:col-span-5"
          >
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-medium text-ink-muted">On the board</span>
              {predictedParts && (
                <span className="font-mono text-[11px] text-ink-secondary">
                  {predictedParts.prefix.slice(0, 8)}...
                  <span className="font-semibold text-[var(--pour-accent-text)]">
                    {predictedParts.suffix}
                  </span>
                </span>
              )}
            </div>

            <div className="card-porcelain space-y-5 rounded-2xl p-5 sm:p-6">
              <div className="flex items-center gap-3.5">
                {preparedIcon?.previewUrl ? (
                  <img
                    src={preparedIcon.previewUrl}
                    alt={name || 'Token icon'}
                    className="h-12 w-12 shrink-0 rounded-2xl border border-hairline object-cover"
                  />
                ) : (
                  <TokenAvatar
                    symbol={symbol.trim() || 'PR'}
                    name={name.trim() || 'Your Token'}
                    size={48}
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-base font-semibold text-ink">
                      {name.trim() || 'Your Token'}
                    </h3>
                    <span className="rounded-md border border-hairline bg-[var(--pour-surface-secondary)] px-2 py-0.5 font-mono text-[11px] font-medium text-ink-secondary">
                      {selectedQuoteMeta.symbol} pair
                    </span>
                  </div>
                  <p className="mt-0.5 font-mono text-xs text-ink-muted">
                    ${symbol.trim() || 'TICKER'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(vaultMode === 0 || vaultMode === 2) && (
                  <AssetBadge address={dividendRewardAsset} size="sm" />
                )}
                {(vaultMode === 1 || vaultMode === 2) && (
                  <AssetBadge
                    tag="x-claimable"
                    size="sm"
                    label={xHandle.trim() ? `@${xHandle.trim().replace(/^@/, '')}` : 'X Vault'}
                  />
                )}
                {vaultMode === 3 && <AssetBadge tag="buyback" size="sm" label="Buyback & Burn" />}
                {vaultMode === 4 && <AssetBadge tag="team" size="sm" label="Team Split" />}
                {vaultMode === 5 && (
                  <>
                    <AssetBadge tag="buyback" size="sm" label="POUR Split 50/20/15/15" />
                    <AssetBadge address={zeroAddress} size="sm" />
                  </>
                )}
                {ctoOriginAddress && <AssetBadge tag="cto" size="sm" />}
              </div>

              <dl className="grid grid-cols-2 gap-4 border-t border-hairline pt-4 text-xs">
                <div>
                  <dt className="text-ink-muted">Fixed supply</dt>
                  <dd className="mt-0.5 font-mono font-semibold tabular-nums text-ink">
                    1,000,000,000
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-muted">Launch fee</dt>
                  <dd className="mt-0.5 font-mono font-semibold tabular-nums text-[var(--pour-positive)]">
                    0 HYPE
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-muted">Swap fee</dt>
                  <dd className="mt-0.5 font-mono font-semibold tabular-nums text-ink">
                    {formatBps(totalFeeBps)}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-muted">Vault route</dt>
                  <dd className="mt-0.5 truncate font-medium text-ink">
                    {vaultMode === 0
                      ? `${rewardMeta.symbol} dividends`
                      : vaultMode === 1
                        ? 'X Creator Escrow'
                        : vaultMode === 2
                          ? `50% ${rewardMeta.symbol} / 50% X`
                          : vaultMode === 3
                            ? 'Buyback & Burn'
                            : vaultMode === 4
                              ? 'Team Split'
                              : '50% Burn · 20% HYPE · 15/15'}
                  </dd>
                </div>
              </dl>

              <div className="flex items-start gap-2.5 rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-3.5 text-xs leading-relaxed text-ink-secondary">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--pour-accent)]" aria-hidden="true" />
                <p>
                  Liquidity locks permanently in Uniswap V4 on launch. No bonding-curve delay and no
                  migration step.
                </p>
              </div>
            </div>
          </aside>
        </div>
      </form>

      <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
