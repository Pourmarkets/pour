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
import {
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Lock,
  Rocket,
  ShieldAlert,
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
import { AssetBadge, resolveAssetMeta } from '@/components/ui/AssetBadge';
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
  isPreviewBullionAsset,
  validateTeamSplits,
  validateTokenImageBuffer,
} from '@/lib/launch';
import { PREVIEW_GOLD_ADDRESS } from '@/lib/previewData';

interface PreparedTokenIcon {
  readonly file: File;
  readonly name: string;
  readonly mimeType: AllowedImageMimeType;
  readonly byteSize: number;
  readonly sha256: string;
}

const DEFAULT_TEAM_SPLITS: readonly TeamSplitRowInput[] = [
  { account: '', bps: '5000' },
  { account: '', bps: '5000' },
];

export interface LaunchFormProps {
  readonly className?: string;
}

/** 1-Tx $0 Launch Wizard for POUR with 5 Vault Modes, 0x...901d vanity salt, and creator-signed image upload. */
export function LaunchForm({ className = '' }: LaunchFormProps) {
  const mounted = useMounted();
  const searchParams = useSearchParams();
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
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
  const [devBuyInput, setDevBuyInput] = useState('');
  const [vanitySalt, setVanitySalt] = useState<SelectedVanitySalt | null>(null);

  const [preparedIcon, setPreparedIcon] = useState<PreparedTokenIcon | null>(null);
  const [iconError, setIconError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [uploadedImageUrl, setUploadedImageUrl] = useState<string | null>(null);

  const autoUploadedTokenRef = useRef<string | null>(null);

  useEffect(() => {
    setCtoOriginAddress(initialCtoAddress);
  }, [initialCtoAddress]);

  const { data: memeTokenImplData } = useReadContract({
    address: launchFactoryAddress,
    abi: LAUNCH_FACTORY_ABI,
    functionName: 'memeTokenImpl',
    query: {
      enabled: mounted && contractsReady && onConfiguredChain,
    },
  });

  const memeTokenImpl =
    typeof memeTokenImplData === 'string' && isAddress(memeTokenImplData)
      ? getAddress(memeTokenImplData)
      : undefined;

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
  const {
    isLoading: isApproveConfirming,
    isSuccess: isApproveConfirmed,
  } = useWaitForTransactionReceipt({
    hash: approveTxHash,
  });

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
  } = useWaitForTransactionReceipt({
    hash: launchTxHash,
  });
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
      // Fallback to predicted vanity address if receipt logs are partial
    }
    return vanitySalt?.predictedAddress ?? null;
  }, [isConfirmed, receipt, vanitySalt?.predictedAddress]);

  const handleIconUploadForToken = useCallback(
    async (targetToken: Address): Promise<void> => {
      if (!preparedIcon) return;
      setUploadStatus(null);
      if (!webConfig.apiUrl) {
        setUploadStatus(
          'Preview Mode: Icon upload skipped because NEXT_PUBLIC_API_URL is not configured.',
        );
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
        setUploadStatus(`Uploaded ${preparedIcon.name} (${uploaded.mimeType}) successfully.`);
      } catch (error) {
        if (error instanceof ApiClientError && error.code === 'PREVIEW_MODE_READONLY') {
          setUploadStatus('Preview Mode: Configure NEXT_PUBLIC_API_URL to persist token icons.');
        } else {
          setUploadStatus(
            error instanceof Error ? error.message : 'Token icon upload failed; click retry below.',
          );
        }
      }
    },
    [preparedIcon, signMessageAsync, webConfig.apiUrl, webConfig.chainId],
  );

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
        setIconError(validation.error ?? 'Invalid token image file.');
        return;
      }
      const sha256 = await computeImageSha256Hex(bytes);
      setPreparedIcon({
        file,
        name: file.name,
        mimeType: validation.mimeType,
        byteSize: validation.byteSize,
        sha256,
      });
    } catch {
      setPreparedIcon(null);
      setIconError('Unable to read the selected image file.');
    }
  }

  async function handleApproveQuote(): Promise<void> {
    setFormError(null);
    if (!contractsReady || !isConnected || !address || devBuyWei <= 0n) return;
    try {
      await writeApproveAsync({
        address: quoteAsset,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [launchFactoryAddress, devBuyWei],
      });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Quote asset approval failed.');
    }
  }

  async function handleLaunchSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    const trimmedSymbol = symbol.trim();
    if (trimmedName.length === 0 || trimmedName.length > 64) {
      setFormError('Token Name must be between 1 and 64 characters.');
      return;
    }
    if (trimmedSymbol.length === 0 || trimmedSymbol.length > 16) {
      setFormError('Token Symbol must be between 1 and 16 characters.');
      return;
    }
    if (devBuyWei < 0n) {
      setFormError(`Enter a valid non-negative ${selectedQuoteMeta.symbol} amount for atomic dev buy.`);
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
    }

    if (!vanitySalt) {
      setFormError('Vanity 0x...901d salt is still initializing; retry in a moment.');
      return;
    }

    if (!contractsReady) {
      setFormError(
        'Preview Mode: Configure NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS to broadcast LaunchFactory.launch on-chain.',
      );
      return;
    }
    const usesDividends = vaultMode === 0 || vaultMode === 2;
    if (usesDividends && isPreviewBullionAsset(dividendRewardAsset)) {
      setFormError(
        'Preview GOLD/SILVER sentinels are unavailable on live contracts; select an on-chain Hard Asset such as EQSPCX or kHYPE.',
      );
      return;
    }
    if (!mounted || !isConnected || !address) {
      setFormError('Connect your creator wallet in the top bar before launching.');
      return;
    }
    if (!onConfiguredChain) {
      setFormError(`Switch your wallet to ${webConfig.chain.name} (${webConfig.chainId}) to launch.`);
      return;
    }
    if (vanitySalt.isPreview || !memeTokenImpl) {
      setFormError(
        'Live LaunchFactory implementation is not loaded or salt is still in preview mode; wait a moment and re-reserve or re-mine a fresh 0x...901d salt.',
      );
      return;
    }
    const nowSeconds = BigInt(Math.floor(Date.now() / 1000));
    if (vanitySalt.source === 'api' && nowSeconds >= vanitySalt.saltDeadline) {
      setFormError(
        'Your API-signed 0x...901d vanity salt reservation has expired; re-reserve or re-mine a fresh 0x...901d salt.',
      );
      return;
    }
    if (allowanceInsufficient) {
      setFormError(`Approve ${selectedQuoteMeta.symbol} spending for LaunchFactory before launching.`);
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
      setFormError(error instanceof Error ? error.message : 'Launch transaction failed.');
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void handleLaunchSubmit(event);
      }}
      className={`min-w-0 space-y-6 ${className}`.trim()}
    >
      <header className="card-porcelain rounded-3xl p-5 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 rounded-full border border-[#EAE2D6] bg-[#FAF7F2] px-3 py-1 text-xs font-semibold text-[#6B655D]">
              <Sparkles className="h-3.5 w-3.5 text-[#B45309]" aria-hidden="true" />
              <span>Direct-to-Pool Uniswap V4 · 0 HYPE Launch Fee</span>
            </div>
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#141210] sm:text-4xl">
              Launch a Token in 1 Transaction
            </h1>
            <p className="max-w-2xl text-sm leading-relaxed text-[#6B655D]">
              Deploy a vanity <span className="font-mono font-bold text-[#B45309]">0x...901d</span>{' '}
              ERC-20 directly into a locked Uniswap V4 pool on Elysium with Hard-Asset dividends or
              60-day X-handle creator escrow.
            </p>
          </div>

          {ctoOriginAddress && (
            <div className="flex items-center gap-2 rounded-2xl border border-[#5B21B6]/25 bg-[#EDE9FE] px-4 py-2.5 text-xs text-[#5B21B6]">
              <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-bold">Verified Montra CTO · 1.2x Day-1 Boost</p>
                <p className="truncate font-mono text-[11px]">{ctoOriginAddress}</p>
              </div>
              <button
                type="button"
                aria-label="Clear Montra CTO origin"
                onClick={() => setCtoOriginAddress(null)}
                className="ml-1 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg hover:bg-white/60"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="min-w-0 space-y-6 lg:col-span-7">
          {/* 1. Token Identity */}
          <section aria-label="Token identity" className="card-porcelain rounded-3xl p-5 sm:p-6">
            <h2 className="font-display text-lg font-extrabold text-[#141210]">
              1. Token Identity &amp; Quote Asset
            </h2>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="launch-token-name"
                  className="block text-xs font-bold text-[#141210]"
                >
                  Token Name (1–64)
                </label>
                <input
                  id="launch-token-name"
                  type="text"
                  maxLength={64}
                  required
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Aurelia Bullion"
                  className="mt-1.5 w-full rounded-xl border border-[#EAE2D6] bg-white px-3.5 py-2.5 text-sm text-[#141210] placeholder:text-[#6B655D]/60 focus:border-[#F59E0B] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="launch-token-symbol"
                  className="block text-xs font-bold text-[#141210]"
                >
                  Ticker Symbol (1–16)
                </label>
                <input
                  id="launch-token-symbol"
                  type="text"
                  maxLength={16}
                  required
                  value={symbol}
                  onChange={(event) => setSymbol(event.target.value.toUpperCase())}
                  placeholder="AURE"
                  className="mt-1.5 w-full rounded-xl border border-[#EAE2D6] bg-white px-3.5 py-2.5 font-mono text-sm font-bold text-[#141210] placeholder:text-[#6B655D]/60 focus:border-[#F59E0B] focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-4">
              <label
                htmlFor="launch-quote-asset"
                className="block text-xs font-bold text-[#141210]"
              >
                Pool Quote Currency
              </label>
              <select
                id="launch-quote-asset"
                value={quoteAsset}
                onChange={(event) => setQuoteAsset(getAddress(event.target.value))}
                className="mt-1.5 w-full cursor-pointer rounded-xl border border-[#EAE2D6] bg-white px-3.5 py-2.5 text-sm font-semibold text-[#141210] focus:border-[#F59E0B] focus:outline-none"
              >
                {DIRECT_QUOTE_OPTIONS.map((asset) => (
                  <option key={asset.address} value={asset.address}>
                    {asset.symbol} — {asset.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="mt-4">
              <label
                htmlFor="launch-token-icon"
                className="block text-xs font-bold text-[#141210]"
              >
                Token Icon (Optional · PNG / JPEG / WebP · &lt;= 2 MB)
              </label>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-[#D9CEBC] bg-[#FAF7F2] p-3.5">
                <div className="min-w-0 flex-1">
                  <input
                    id="launch-token-icon"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(event) => {
                      void handleFileSelect(event);
                    }}
                    className="block w-full cursor-pointer text-xs text-[#6B655D] file:mr-3 file:cursor-pointer file:rounded-xl file:border file:border-[#EAE2D6] file:bg-white file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-[#141210] hover:file:bg-[#F4EFE6]"
                  />
                  {preparedIcon ? (
                    <p className="mt-2 truncate font-mono text-[11px] text-[#047857]">
                      Ready: {preparedIcon.name} ({preparedIcon.mimeType},{' '}
                      {Math.max(1, Math.round(preparedIcon.byteSize / 1024))} KB) — signed upload after launch
                    </p>
                  ) : (
                    <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#6B655D]">
                      <ImagePlus className="h-3.5 w-3.5 shrink-0 text-[#B45309]" aria-hidden="true" />
                      <span>Stored off-chain via EIP-191 creator signature (never inlined on-chain).</span>
                    </p>
                  )}
                </div>

                {preparedIcon && (
                  <button
                    type="button"
                    aria-label="Remove selected token icon"
                    onClick={() => {
                      setPreparedIcon(null);
                      setIconError(null);
                    }}
                    className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#EAE2D6] bg-white text-[#6B655D] hover:text-[#B91C1C]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
              {iconError && (
                <p role="alert" className="mt-1.5 text-xs font-semibold text-[#B91C1C]">
                  {iconError}
                </p>
              )}
            </div>
          </section>

          {/* 2. Vault Mode */}
          <section aria-label="Vault mode routing" className="card-porcelain rounded-3xl p-5 sm:p-6">
            <h2 className="font-display text-lg font-extrabold text-[#141210]">
              2. Creator Fee &amp; Hard-Asset Vault Mode
            </h2>
            <p className="mt-0.5 text-xs text-[#6B655D]">
              Select where the creator share of every swap fee is routed automatically by LaunchHook.
            </p>
            <VaultModeSelector
              className="mt-4"
              vaultMode={vaultMode}
              onVaultModeChange={setVaultMode}
              quoteAsset={quoteAsset}
              dividendRewardAsset={dividendRewardAsset}
              onDividendRewardAssetChange={setDividendRewardAsset}
              xHandle={xHandle}
              onXHandleChange={setXHandle}
              teamSplits={teamSplits}
              onTeamSplitsChange={setTeamSplits}
              contractsConfigured={contractsReady}
            />
          </section>

          {/* 3. Fees, Anti-Sniper & Atomic Dev Buy */}
          <section aria-label="Fee tier and launch protections" className="card-porcelain rounded-3xl p-5 sm:p-6">
            <h2 className="font-display text-lg font-extrabold text-[#141210]">
              3. Swap Fee Tier, Anti-Sniper &amp; Atomic Dev Buy
            </h2>

            <div className="mt-4">
              <span className="block text-xs font-bold text-[#141210]">
                Total Swap Fee Tier (40 bps fixed protocol split + creator vault share)
              </span>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {LAUNCH_FEE_TIERS.map((tier) => {
                  const active = totalFeeBps === tier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setTotalFeeBps(tier)}
                      className={`cursor-pointer rounded-2xl border px-3 py-2.5 text-left transition-all ${
                        active
                          ? 'border-[#F59E0B] bg-[#FFFBEB] ring-1 ring-[#F59E0B]/40'
                          : 'border-[#EAE2D6] bg-white hover:bg-[#FAF7F2]'
                      }`}
                    >
                      <span className="block font-mono text-xs font-extrabold tabular-nums text-[#141210]">
                        {tier} bps
                      </span>
                      <span className="block text-[11px] font-medium text-[#6B655D]">
                        {formatBps(tier)} total
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between gap-4 rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] p-4">
              <div className="min-w-0">
                <p className="font-display text-sm font-extrabold text-[#141210]">
                  Anti-Sniper Decay ({formatBps(SNIPER_START_FEE_BPS)} -&gt; {formatBps(totalFeeBps)} /{' '}
                  {Number(SNIPER_DECAY_DURATION) / 60}m)
                </p>
                <p className="mt-0.5 text-xs text-[#6B655D]">
                  Protects block-0 liquidity with linear decay over 15 minutes; sniper excess routes
                  to Daily Arena &amp; $POUR burn. Your atomic dev buy bypasses this tax.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={antiSniperEnabled}
                aria-label="Toggle anti-sniper decay"
                onClick={() => setAntiSniperEnabled((prev) => !prev)}
                className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                  antiSniperEnabled
                    ? 'border-[#B45309]/30 bg-[#F59E0B]'
                    : 'border-[#D9CEBC] bg-[#EAE2D6]'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                    antiSniperEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="mt-4 rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="launch-dev-buy"
                  className="font-display text-sm font-extrabold text-[#141210]"
                >
                  Optional Atomic Dev Buy ({selectedQuoteMeta.symbol})
                </label>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#B45309]/25 bg-[#FEF3C7] px-2.5 py-0.5 font-mono text-[11px] font-bold text-[#B45309]">
                  <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                  <span>&lt;= 10% supply cap</span>
                </span>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <input
                  id="launch-dev-buy"
                  type="text"
                  inputMode="decimal"
                  value={devBuyInput}
                  onChange={(event) => setDevBuyInput(event.target.value)}
                  placeholder="0.0"
                  className="min-w-0 flex-1 rounded-xl border border-[#EAE2D6] bg-white px-3.5 py-2 font-mono text-sm tabular-nums text-[#141210] focus:border-[#F59E0B] focus:outline-none"
                />
                {['0', '0.5', '1', '2'].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setDevBuyInput(preset === '0' ? '' : preset)}
                    className="btn-porcelain cursor-pointer rounded-xl px-3 py-2 font-mono text-xs font-bold"
                  >
                    {preset === '0' ? 'None' : `${preset} ${selectedQuoteMeta.symbol}`}
                  </button>
                ))}
              </div>

              <p className="mt-2 text-xs text-[#6B655D]">
                On-chain guard enforces at most{' '}
                <span className="font-mono font-semibold text-[#141210]">
                  {formatTokenAmount(MAX_DEV_BUY_TOKENS, 18, 0)} tokens
                </span>{' '}
                (10% of fixed 1B supply) in the launch transaction.
              </p>
            </div>
          </section>

          {/* 4. Vanity Salt */}
          <VanitySaltCard
            creator={address}
            launchFactory={launchFactoryAddress}
            memeTokenImpl={memeTokenImpl}
            value={vanitySalt}
            onChange={setVanitySalt}
          />
        </div>

        {/* Sticky Foundry Launch Summary */}
        <aside className="min-w-0 lg:col-span-5">
          <div className="card-porcelain space-y-5 rounded-3xl p-5 sm:p-6 lg:sticky lg:top-20">
            <div className="flex items-start justify-between gap-3 border-b border-[#EAE2D6] pb-4">
              <div>
                <p className="text-[11px] font-bold tracking-wider text-[#B45309] uppercase">
                  Foundry Launch Summary
                </p>
                <h2 className="mt-0.5 font-display text-xl font-extrabold text-[#141210]">
                  {name.trim() || 'Untitled Token'}{' '}
                  <span className="font-mono text-base text-[#6B655D]">
                    ${symbol.trim() || 'SYMBOL'}
                  </span>
                </h2>
              </div>

              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#047857]/20 bg-[#ECFDF5] px-2.5 py-1 text-[11px] font-bold text-[#047857]">
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>V4 LP Locked</span>
              </span>
            </div>

            <div className="rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] p-4">
              <p className="text-[11px] font-semibold tracking-wider text-[#6B655D] uppercase">
                Predicted `0x...901d` Address
              </p>
              <p
                data-testid="summary-predicted-address"
                className="mt-1 break-all font-mono text-xs font-semibold tabular-nums text-[#141210]"
              >
                {predictedParts ? (
                  <>
                    <span>{predictedParts.prefix}</span>
                    {predictedParts.isVanity && (
                      <span className="ml-0.5 inline-block rounded bg-[#FEF3C7] px-1 py-0.5 font-bold text-[#B45309]">
                        {predictedParts.suffix}
                      </span>
                    )}
                  </>
                ) : (
                  'Computing 0x...901d...'
                )}
              </p>
            </div>

            <dl className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B655D]">Platform Launch Fee</dt>
                <dd className="font-mono font-bold text-[#047857]">$0 (0 HYPE)</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B655D]">Quote Currency</dt>
                <dd className="font-mono font-bold text-[#141210]">{selectedQuoteMeta.symbol}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B655D]">Vault Routing</dt>
                <dd>
                  {vaultMode === 0 || vaultMode === 2 ? (
                    <AssetBadge
                      address={dividendRewardAsset}
                      size="sm"
                      label={
                        vaultMode === 2 ? `50/50 · ${rewardMeta.symbol}` : rewardMeta.label
                      }
                    />
                  ) : vaultMode === 1 ? (
                    <AssetBadge
                      tag="x-claimable"
                      size="sm"
                      label={xHandle.trim() ? `@${xHandle.trim().replace(/^@/, '')}` : 'X Escrow'}
                    />
                  ) : vaultMode === 3 ? (
                    <AssetBadge tag="buyback" size="sm" label="Buyback & Burn" />
                  ) : (
                    <AssetBadge tag="team" size="sm" label="Team Split" />
                  )}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B655D]">Total Swap Fee</dt>
                <dd className="font-mono font-bold tabular-nums text-[#141210]">
                  {feeBreakdown.totalFeeBps} bps ({formatBps(feeBreakdown.totalFeeBps)})
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B655D]">Protocol Split (Fixed)</dt>
                <dd
                  data-testid="summary-protocol-bps"
                  className="font-mono font-semibold tabular-nums text-[#141210]"
                >
                  {feeBreakdown.protocolBps} bps ({formatBps(feeBreakdown.protocolBps)})
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B655D]">Creator / Vault Share</dt>
                <dd
                  data-testid="summary-creator-bps"
                  className="font-mono font-bold tabular-nums text-[#B45309]"
                >
                  {feeBreakdown.creatorBps} bps ({formatBps(feeBreakdown.creatorBps)})
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-[#EAE2D6] pt-2 text-[11px] text-[#6B655D]">
                <dt>Protocol Split Allocation</dt>
                <dd className="font-mono tabular-nums">
                  {feeBreakdown.protoBuybackBps} burn · {feeBreakdown.referralBps} ref ·{' '}
                  {feeBreakdown.treasuryBps} treas · {feeBreakdown.arenaBps} arena
                </dd>
              </div>
            </dl>

            {formError && (
              <div
                role="alert"
                className="rounded-2xl border border-[#B45309]/25 bg-[#FEF3C7] px-3.5 py-2.5 text-xs font-medium text-[#92400E]"
              >
                {formError}
              </div>
            )}

            {approveTxHash && (
              <div
                role="status"
                className="flex items-center justify-between gap-2 rounded-2xl border border-[#047857]/20 bg-[#ECFDF5] px-3.5 py-2.5 text-xs font-semibold text-[#047857]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {isApproveConfirmed
                      ? `${selectedQuoteMeta.symbol} approved for LaunchFactory!`
                      : `Approving ${selectedQuoteMeta.symbol}...`}
                  </span>
                </span>
                <a
                  href={`${EXPLORER_BASE}/tx/${approveTxHash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline"
                >
                  <span>Explorer</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            )}

            {launchTxHash && (
              <div
                role="status"
                className="space-y-2 rounded-2xl border border-[#047857]/20 bg-[#ECFDF5] p-3.5 text-xs text-[#047857]"
              >
                <div className="flex items-center justify-between gap-2 font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {isConfirmed ? 'Token launched on Elysium!' : 'Launch pending confirmation...'}
                    </span>
                  </span>
                  <a
                    href={`${EXPLORER_BASE}/tx/${launchTxHash}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono underline"
                  >
                    <span>Explorer</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>

                {launchedTokenAddress && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#047857]/15 pt-2">
                    <span className="font-mono text-[11px]">
                      Deployed: {shortenAddress(launchedTokenAddress)}
                    </span>
                    <Link
                      href={`/token/${launchedTokenAddress}`}
                      className="font-bold underline hover:text-[#065F46]"
                    >
                      Open Terminal -&gt;
                    </Link>
                  </div>
                )}

                {uploadStatus && <p className="text-[11px] text-[#141210]">{uploadStatus}</p>}

                {isConfirmed &&
                  launchedTokenAddress &&
                  preparedIcon &&
                  !uploadedImageUrl &&
                  Boolean(webConfig.apiUrl) && (
                    <button
                      type="button"
                      disabled={isSigningImage}
                      onClick={() => {
                        void handleIconUploadForToken(launchedTokenAddress);
                      }}
                      className="btn-porcelain w-full cursor-pointer rounded-xl px-3 py-1.5 text-xs"
                    >
                      {isSigningImage ? 'Signing Icon Upload...' : 'Sign & Upload Token Icon'}
                    </button>
                  )}
              </div>
            )}

            {allowanceInsufficient && (
              <button
                type="button"
                disabled={txBusy}
                onClick={() => {
                  void handleApproveQuote();
                }}
                className="btn-porcelain flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span>
                  {isApproving
                    ? `Approving ${selectedQuoteMeta.symbol}...`
                    : `Approve ${selectedQuoteMeta.symbol} for Dev Buy`}
                </span>
              </button>
            )}

            <button
              type="submit"
              disabled={txBusy || allowanceInsufficient}
              className="btn-molten flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-5 py-3.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Rocket className="h-4 w-4" aria-hidden="true" />
              <span>
                {isLaunching
                  ? 'Launching on Elysium...'
                  : isApproving
                    ? `Approving ${selectedQuoteMeta.symbol}...`
                    : devBuyWei > 0n && quoteAsset === zeroAddress
                      ? `Launch Token — ${devBuyInput.trim()} HYPE Dev Buy`
                      : 'Launch Token — 0 HYPE'}
              </span>
            </button>
          </div>
        </aside>
      </div>
    </form>
  );
}
