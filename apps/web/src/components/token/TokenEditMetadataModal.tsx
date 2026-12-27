'use client';

import {
  LAUNCH_HOOK_ABI,
  MAX_TOKEN_DESCRIPTION_LENGTH,
  PROTOCOL_FEE_BPS,
  buildTokenMetadataMessage,
  computeTokenMetadataHash,
  getExplorerTxUrl,
  normalizeTokenMetadataInput,
} from '@pour/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ChevronDown, ExternalLink, ImagePlus, Lock, Pencil, X } from 'lucide-react';
import {
  type ChangeEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import type { Address, Hex } from 'viem';
import { zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useSignMessage,
  useWriteContract,
} from 'wagmi';
import { EditorialModal } from '@/components/motion/MotionPrimitives';
import { resolveSafeTokenImageUrl } from '@/components/ui/TokenAvatar';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import {
  ApiClientError,
  type ApiReadResult,
  updateTokenMetadata,
  uploadTokenImage,
} from '@/lib/api';
import { getWebConfig, resolveWebDeployment } from '@/lib/config';
import { formatBps } from '@/lib/format';
import {
  buildImageUploadMessage,
  computeImageSha256Hex,
  validateTokenImageBuffer,
} from '@/lib/launch';
import type { TokenDetail, TokenMetadata } from '@/lib/schemas';
import { formatWalletError } from '@/lib/walletError';

const MIN_TOTAL_FEE_BPS = Number(PROTOCOL_FEE_BPS);
const FEE_PRESET_BPS = [40, 50, 100, 200, 300] as const;

interface SelectedLogoState {
  readonly file: File;
  readonly name: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly previewUrl: string;
}

export interface TokenEditMetadataModalProps {
  readonly open: boolean;
  readonly tokenAddress: Address;
  readonly tokenSymbol: string;
  readonly deployment?: string;
  readonly initialMetadata: TokenMetadata | null;
  readonly initialImageUrl?: string | null;
  readonly poolId?: Hex;
  readonly totalFeeBps?: number;
  readonly feeLocked?: boolean;
  readonly onOnChainUpdated?: () => void;
  readonly onClose: () => void;
}

/** Creator/CTO-lead modal for token metadata, logo upload, and on-chain swap fee lower/lock controls. */
export function TokenEditMetadataModal({
  open,
  tokenAddress,
  tokenSymbol,
  deployment,
  initialMetadata,
  initialImageUrl = null,
  poolId,
  totalFeeBps,
  feeLocked = false,
  onOnChainUpdated,
  onClose,
}: TokenEditMetadataModalProps) {
  const titleId = useId();
  const descId = useId();
  const xId = useId();
  const websiteId = useId();
  const telegramId = useId();
  const logoInputId = useId();
  const feeInputId = useId();
  const lockConfirmId = useId();

  const queryClient = useQueryClient();
  const { chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const { signMessageAsync } = useSignMessage();
  const {
    writeContractAsync: writeFeeAsync,
    data: feeTxHash,
    isPending: isFeeWriting,
    reset: resetFeeWrite,
  } = useWriteContract();
  const resetFeeWriteRef = useRef(resetFeeWrite);
  resetFeeWriteRef.current = resetFeeWrite;
  const webConfig = getWebConfig();
  const tokenDeployment = resolveWebDeployment(webConfig, deployment);
  const feeReceipt = useWalletFirstReceipt({
    hash: feeTxHash,
    chainId: webConfig.chainId,
    enabled: Boolean(feeTxHash),
  });
  const feeReverted = feeReceipt.data?.status === 'reverted';
  const feeConfirmed = feeReceipt.isSuccess && !feeReverted;
  const feeFailed = feeReceipt.isError || feeReverted;
  const launchHookAddress = tokenDeployment.contracts.launchHook;
  const hookConfigured = launchHookAddress !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;

  const [description, setDescription] = useState('');
  const [xUrl, setXUrl] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [telegramUrl, setTelegramUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const [selectedLogo, setSelectedLogo] = useState<SelectedLogoState | null>(null);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [logoStatus, setLogoStatus] = useState<string | null>(null);
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const logoObjectUrlRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [newFeeBpsInput, setNewFeeBpsInput] = useState('');
  const [lockConfirmed, setLockConfirmed] = useState(false);
  const [feeError, setFeeError] = useState<string | null>(null);
  const [lastFeeTx, setLastFeeTx] = useState<{
    readonly hash: Hex;
    readonly action: 'lower' | 'lock';
  } | null>(null);
  const handledFeeHashRef = useRef<Hex | null>(null);

  const revokeLogoPreview = useCallback((): void => {
    if (logoObjectUrlRef.current && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(logoObjectUrlRef.current);
      logoObjectUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      revokeLogoPreview();
    };
  }, [revokeLogoPreview]);

  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setDescription(initialMetadata?.description ?? '');
      setXUrl(initialMetadata?.xUrl ?? '');
      setWebsiteUrl(initialMetadata?.websiteUrl ?? '');
      setTelegramUrl(initialMetadata?.telegramUrl ?? '');
      setError(null);
      revokeLogoPreview();
      setSelectedLogo(null);
      setLogoError(null);
      setLogoStatus(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setNewFeeBpsInput(
        totalFeeBps !== undefined && totalFeeBps > MIN_TOTAL_FEE_BPS
          ? String(Math.max(MIN_TOTAL_FEE_BPS, Math.min(50, totalFeeBps - 1)))
          : '',
      );
      setLockConfirmed(false);
      setFeeError(null);
      setLastFeeTx(null);
      if (typeof resetFeeWriteRef.current === 'function') {
        resetFeeWriteRef.current();
      }
    }
    wasOpenRef.current = open;
  }, [initialMetadata, open, revokeLogoPreview, totalFeeBps]);

  // Refetch strictly once per confirmed on-chain fee tx hash to prevent render/confirmation loops.
  useEffect(() => {
    if (
      !feeTxHash ||
      !feeConfirmed ||
      handledFeeHashRef.current === feeTxHash
    ) {
      return;
    }
    handledFeeHashRef.current = feeTxHash;
    onOnChainUpdated?.();
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(tokenAddress) });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
  }, [feeConfirmed, feeTxHash, onOnChainUpdated, queryClient, tokenAddress]);

  const feeBusy = isFeeWriting || feeReceipt.isLoading;
  const anyBusy = isSaving || isUploadingLogo || feeBusy;

  const handleClose = useCallback((): void => {
    if (anyBusy) return;
    setError(null);
    setLogoError(null);
    setFeeError(null);
    onClose();
  }, [anyBusy, onClose]);

  async function handleLogoSelect(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    setLogoError(null);
    setLogoStatus(null);
    revokeLogoPreview();
    const file = event.target.files?.[0];
    if (!file) {
      setSelectedLogo(null);
      return;
    }

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const validation = validateTokenImageBuffer(bytes, file.type);
      if (!validation.valid || !validation.mimeType) {
        setSelectedLogo(null);
        setLogoError(validation.error ?? 'Invalid image file.');
        return;
      }
      const sha256 = await computeImageSha256Hex(bytes);
      const previewUrl =
        typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : '';
      logoObjectUrlRef.current = previewUrl || null;
      setSelectedLogo({
        file,
        name: file.name,
        mimeType: validation.mimeType,
        byteSize: validation.byteSize,
        sha256,
        previewUrl,
      });
    } catch {
      setSelectedLogo(null);
      setLogoError('Unable to read the selected image file.');
    }
  }

  async function handleLogoUpload(): Promise<void> {
    if (!selectedLogo || isUploadingLogo) return;
    setLogoError(null);
    setLogoStatus(null);

    if (!webConfig.apiUrl) {
      setLogoError('Uploading a token logo requires a live POUR API connection.');
      return;
    }

    setIsUploadingLogo(true);
    try {
      const timestamp = Math.floor(Date.now() / 1000);
      const message = buildImageUploadMessage({
        chainId: webConfig.chainId,
        tokenAddress,
        sha256: selectedLogo.sha256,
        timestamp,
      });
      const signature = await signMessageAsync({ message });
      const uploaded = await uploadTokenImage({
        tokenAddress,
        file: selectedLogo.file,
        signature,
        timestamp,
      });

      queryClient.setQueryData<ApiReadResult<TokenDetail | null>>(
        pourQueryKeys.tokenDetail(tokenAddress),
        (prev) =>
          prev?.data
            ? {
                ...prev,
                data: {
                  ...prev.data,
                  token: { ...prev.data.token, imageUrl: uploaded.imageUrl },
                },
              }
            : prev,
      );
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(tokenAddress) });
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
      revokeLogoPreview();
      setSelectedLogo(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setLogoStatus(`Logo updated (${uploaded.mimeType}).`);
    } catch (uploadError) {
      if (uploadError instanceof ApiClientError && uploadError.code === 'API_UNAVAILABLE') {
        setLogoError('Uploading a token logo requires a live POUR API connection.');
      } else if (
        uploadError instanceof ApiClientError &&
        (uploadError.status === 404 || uploadError.code === 'TOKEN_NOT_FOUND')
      ) {
        setLogoError('This token is still indexing. Wait a few seconds and try again.');
      } else {
        setLogoError(formatWalletError(uploadError, 'Could not upload logo. Please try again.'));
      }
    } finally {
      setIsUploadingLogo(false);
    }
  }

  async function handleLowerFee(): Promise<void> {
    if (!poolId || totalFeeBps === undefined || feeLocked || feeBusy) return;
    setFeeError(null);
    const trimmed = newFeeBpsInput.trim();
    const parsed = Number(trimmed);
    if (trimmed.length === 0 || !Number.isInteger(parsed)) {
      setFeeError('Enter a whole number in basis points (for example, 50 for 0.50%).');
      return;
    }
    if (parsed >= totalFeeBps) {
      setFeeError(`New swap fee must be strictly lower than ${formatBps(totalFeeBps)} (${totalFeeBps} bps).`);
      return;
    }
    if (parsed < MIN_TOTAL_FEE_BPS) {
      setFeeError(`Swap fee cannot be lower than 0.40% (${MIN_TOTAL_FEE_BPS} bps).`);
      return;
    }
    if (!hookConfigured) {
      setFeeError('LaunchHook contract address is not configured.');
      return;
    }
    if (!onConfiguredChain) {
      setFeeError(`Switch wallet to ${webConfig.chain.name} (${webConfig.chainId}) to update fees.`);
      return;
    }
    try {
      const hash = await writeFeeAsync({
        address: launchHookAddress,
        abi: LAUNCH_HOOK_ABI,
        functionName: 'lowerTotalFee',
        args: [poolId, parsed],
      });
      setLastFeeTx({ hash, action: 'lower' });
    } catch (err) {
      setFeeError(formatWalletError(err, 'Could not lower swap fee.'));
    }
  }

  async function handleLockFee(): Promise<void> {
    if (!poolId || totalFeeBps === undefined || feeLocked || feeBusy || !lockConfirmed) return;
    setFeeError(null);
    if (!hookConfigured) {
      setFeeError('LaunchHook contract address is not configured.');
      return;
    }
    if (!onConfiguredChain) {
      setFeeError(`Switch wallet to ${webConfig.chain.name} (${webConfig.chainId}) to lock fees.`);
      return;
    }
    try {
      const hash = await writeFeeAsync({
        address: launchHookAddress,
        abi: LAUNCH_HOOK_ABI,
        functionName: 'lockFeePermanently',
        args: [poolId],
      });
      setLastFeeTx({ hash, action: 'lock' });
    } catch (err) {
      setFeeError(formatWalletError(err, 'Could not lock swap fee.'));
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (isSaving) return;
    setError(null);

    if (!webConfig.apiUrl) {
      setError('Saving token details requires a live POUR API connection.');
      return;
    }

    let normalized;
    try {
      normalized = normalizeTokenMetadataInput({
        description,
        xUrl,
        websiteUrl,
        telegramUrl,
      });
    } catch (validationError) {
      setError(
        validationError instanceof Error ? validationError.message : 'Check your token details and try again.',
      );
      return;
    }

    setIsSaving(true);
    try {
      // Guarantee monotonic updatedAt against replay protection even on back-to-back saves within the same second.
      const timestamp = Math.max(
        Math.floor(Date.now() / 1000),
        (initialMetadata?.updatedAt ?? 0) + 1,
      );
      const payloadHash = computeTokenMetadataHash(normalized);
      const message = buildTokenMetadataMessage({
        chainId: webConfig.chainId,
        tokenAddress,
        payloadHash,
        timestamp,
      });
      const signature = await signMessageAsync({ message });
      const saved = await updateTokenMetadata({
        tokenAddress,
        ...normalized,
        signature,
        timestamp,
      });

      queryClient.setQueryData<ApiReadResult<TokenDetail | null>>(
        pourQueryKeys.tokenDetail(tokenAddress),
        (prev) => (prev?.data ? { ...prev, data: { ...prev.data, metadata: saved.metadata } } : prev),
      );
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(tokenAddress) });
      onClose();
    } catch (saveError) {
      if (saveError instanceof ApiClientError && saveError.code === 'API_UNAVAILABLE') {
        setError('Saving token details requires a live POUR API connection.');
      } else if (
        saveError instanceof ApiClientError &&
        (saveError.status === 404 || saveError.code === 'TOKEN_NOT_FOUND')
      ) {
        setError('This token is still indexing. Wait a few seconds and try again.');
      } else {
        setError(formatWalletError(saveError, 'Could not save token details. Please try again.'));
      }
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <EditorialModal open={open} onClose={handleClose} ariaLabelledBy={titleId} maxWidthClass="max-w-lg">
      <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] pb-4">
        <div className="min-w-0 space-y-1">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--paper)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ink2)]">
            <Pencil className="h-3 w-3" aria-hidden="true" />
            <span>Creator details</span>
          </div>
          <h2 id={titleId} className="truncate font-display text-2xl font-normal tracking-tight text-[var(--ink)]">
            Edit ${tokenSymbol} details
          </h2>
          <p className="text-xs text-[var(--ink2)]">
            Sign a gasless message with the creator wallet to update description and social links.
          </p>
        </div>

        <button
          type="button"
          onClick={handleClose}
          disabled={anyBusy}
          aria-label="Close edit details modal"
          className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--paper)] text-[var(--ink2)] transition-colors hover:border-[var(--ink)] hover:text-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Token logo upload (independent EIP-191 signed PUT /v1/tokens/:addr/image) */}
      <div className="mt-4 space-y-2.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={logoInputId}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ink)]"
          >
            <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Token logo</span>
          </label>
          <span className="text-[11px] text-[var(--ink2)]">PNG, JPEG, or WebP (max 2 MB)</span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {selectedLogo?.previewUrl ? (
            /* eslint-disable-next-line @next/next/no-img-element -- local file preview */
            <img
              src={selectedLogo.previewUrl}
              alt="Selected logo preview"
              width={44}
              height={44}
              className="h-11 w-11 shrink-0 rounded-xl border border-[var(--line)] object-cover"
            />
          ) : (() => {
            const safeCurrent = resolveSafeTokenImageUrl(initialImageUrl);
            return safeCurrent ? (
              /* eslint-disable-next-line @next/next/no-img-element -- current token artwork */
              <img
                src={safeCurrent}
                alt={`Current ${tokenSymbol} logo`}
                width={44}
                height={44}
                className="h-11 w-11 shrink-0 rounded-xl border border-[var(--line)] object-cover"
              />
            ) : null;
          })()}
          <input
            ref={fileInputRef}
            id={logoInputId}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            disabled={isUploadingLogo}
            onChange={(event) => {
              void handleLogoSelect(event);
            }}
            className="min-w-0 flex-1 text-xs text-[var(--ink2)] file:mr-2.5 file:cursor-pointer file:rounded-lg file:border file:border-[var(--line)] file:bg-[var(--raise)] file:px-2.5 file:py-1 file:text-xs file:font-semibold file:text-[var(--ink)]"
          />
          <button
            type="button"
            disabled={!selectedLogo || isUploadingLogo}
            onClick={() => {
              void handleLogoUpload();
            }}
            className="pour-btn pour-btn-sm shrink-0 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isUploadingLogo ? 'Uploading...' : 'Upload logo'}
          </button>
        </div>

        {logoError && (
          <div
            role="alert"
            className="rounded-xl border border-[var(--down)]/30 bg-[var(--down)]/10 px-3 py-2 text-xs font-medium text-[var(--down)]"
          >
            {logoError}
          </div>
        )}
        {logoStatus && (
          <div
            role="status"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--up)]"
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{logoStatus}</span>
          </div>
        )}
      </div>

      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="mt-4 space-y-3.5">
        {error && (
          <div
            role="alert"
            className="rounded-xl border border-[var(--down)]/30 bg-[var(--down)]/10 px-3.5 py-2.5 text-xs font-medium text-[var(--down)]"
          >
            {error}
          </div>
        )}

        <div className="pour-fl !mb-0">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={descId}>Description</label>
            <span className="font-mono text-[11px] text-[var(--ink2)]">
              {description.length}/{MAX_TOKEN_DESCRIPTION_LENGTH}
            </span>
          </div>
          <textarea
            id={descId}
            maxLength={MAX_TOKEN_DESCRIPTION_LENGTH}
            placeholder="Short pitch for your token. Leave blank to clear."
            value={description}
            disabled={isSaving}
            onChange={(event) => {
              setDescription(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>

        <div className="pour-fl !mb-0">
          <label htmlFor={xId}>X</label>
          <input
            id={xId}
            type="text"
            maxLength={256}
            placeholder="@handle or https://x.com/..."
            autoComplete="off"
            value={xUrl}
            disabled={isSaving}
            onChange={(event) => {
              setXUrl(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>

        <div className="pour-fl !mb-0">
          <label htmlFor={websiteId}>Website</label>
          <input
            id={websiteId}
            type="text"
            inputMode="url"
            maxLength={256}
            placeholder="https://example.com"
            autoComplete="off"
            value={websiteUrl}
            disabled={isSaving}
            onChange={(event) => {
              setWebsiteUrl(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>

        <div className="pour-fl !mb-0">
          <label htmlFor={telegramId}>Telegram</label>
          <input
            id={telegramId}
            type="text"
            maxLength={256}
            placeholder="@group or https://t.me/..."
            autoComplete="off"
            value={telegramUrl}
            disabled={isSaving}
            onChange={(event) => {
              setTelegramUrl(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--line)] pt-4">
          <button
            type="button"
            onClick={handleClose}
            disabled={anyBusy}
            className="pour-btn pour-btn-sm disabled:cursor-not-allowed disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSaving}
            className="pour-btn pour-btn-solid pour-btn-sm disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSaving ? 'Saving…' : 'Save details'}
          </button>
        </div>
      </form>

      {poolId !== undefined && totalFeeBps !== undefined && (
        <details className="group mt-4 rounded-xl border border-[var(--line)] bg-[var(--paper)]">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-semibold text-[var(--ink)] [&::-webkit-details-marker]:hidden">
            <span className="inline-flex items-center gap-2">
              <Lock className="h-3.5 w-3.5 text-[var(--ink2)]" aria-hidden="true" />
              <span>Swap fee settings</span>
              <span className="font-mono text-[11px] font-normal text-[var(--ink2)]">
                ({formatBps(totalFeeBps)}{feeLocked ? ', locked' : ''})
              </span>
            </span>
            <ChevronDown
              className="h-4 w-4 text-[var(--ink2)] transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>

          <div className="space-y-3 border-t border-[var(--line)] p-3.5">
            {feeLocked ? (
              <p className="text-xs font-semibold text-[var(--up)]">
                Swap fee is permanently locked at {formatBps(totalFeeBps)}
              </p>
            ) : (
              <p className="text-xs text-[var(--ink2)]">
                Current fee: <strong className="font-mono text-[var(--ink)]">{formatBps(totalFeeBps)}</strong>.
                You can lower it down to 0.40% ({MIN_TOTAL_FEE_BPS} bps), never raise it.
              </p>
            )}

            {(feeError || feeFailed) && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--down)]/30 bg-[var(--down)]/10 px-3 py-2 text-xs font-medium text-[var(--down)]"
              >
                {feeError ??
                  formatWalletError(
                    feeReceipt.error,
                    feeReverted ? 'Swap fee transaction reverted on-chain.' : 'Swap fee transaction failed.',
                  )}
              </div>
            )}

            {feeTxHash && (
              <div
                role="status"
                className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[var(--ink)]"
              >
                {feeConfirmed ? (
                  <span className="inline-flex items-center gap-1.5 text-[var(--up)]">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {lastFeeTx?.hash === feeTxHash && lastFeeTx.action === 'lock'
                        ? 'Swap fee permanently locked.'
                        : 'Swap fee lowered.'}
                    </span>
                  </span>
                ) : feeFailed ? (
                  <span className="text-[var(--down)]">
                    {feeReverted ? 'Transaction reverted on-chain.' : 'Transaction failed.'}
                  </span>
                ) : (
                  <span>Transaction pending...</span>
                )}
                <a
                  href={getExplorerTxUrl(feeTxHash, webConfig.chainId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline"
                >
                  <span>Explorer</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={feeInputId} className="text-xs font-semibold text-[var(--ink)]">
                  New swap fee (bps)
                </label>
                {newFeeBpsInput.trim().length > 0 && Number.isFinite(Number(newFeeBpsInput)) && Number(newFeeBpsInput) >= 0 && (
                  <span className="font-mono text-[11px] text-[var(--ink2)]">
                    {formatBps(Number(newFeeBpsInput))}
                  </span>
                )}
              </div>

              {!feeLocked && totalFeeBps > MIN_TOTAL_FEE_BPS && (
                <div className="flex flex-wrap gap-1.5">
                  {FEE_PRESET_BPS.filter((bps) => bps < totalFeeBps).map((presetBps) => (
                    <button
                      key={presetBps}
                      type="button"
                      disabled={feeBusy}
                      onClick={() => {
                        setNewFeeBpsInput(String(presetBps));
                        setFeeError(null);
                      }}
                      className="cursor-pointer rounded-full border border-[var(--line)] bg-[var(--raise)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink)] transition-colors hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {formatBps(presetBps)}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <input
                  id={feeInputId}
                  type="number"
                  inputMode="numeric"
                  step={1}
                  min={MIN_TOTAL_FEE_BPS}
                  max={Math.max(MIN_TOTAL_FEE_BPS, totalFeeBps - 1)}
                  value={newFeeBpsInput}
                  disabled={feeLocked || feeBusy || totalFeeBps <= MIN_TOTAL_FEE_BPS}
                  onChange={(event) => {
                    setNewFeeBpsInput(event.target.value);
                    if (feeError) setFeeError(null);
                  }}
                  placeholder={String(MIN_TOTAL_FEE_BPS)}
                  className="w-28 rounded-lg border border-[var(--line)] bg-[var(--raise)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={feeLocked || feeBusy || totalFeeBps <= MIN_TOTAL_FEE_BPS}
                  onClick={() => {
                    void handleLowerFee();
                  }}
                  className="pour-btn pour-btn-sm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Lower swap fee
                </button>
              </div>
              {!feeLocked && totalFeeBps <= MIN_TOTAL_FEE_BPS && (
                <p className="text-[11px] text-[var(--ink2)]">
                  Already at the 0.40% protocol minimum.
                </p>
              )}
            </div>

            <div className="space-y-2 border-t border-[var(--line)] pt-3">
              <label
                htmlFor={lockConfirmId}
                className="flex items-start gap-2 text-xs text-[var(--ink2)]"
              >
                <input
                  id={lockConfirmId}
                  type="checkbox"
                  checked={lockConfirmed}
                  disabled={feeLocked || feeBusy}
                  onChange={(event) => setLockConfirmed(event.target.checked)}
                  className="mt-0.5 shrink-0"
                />
                <span>I understand locking the swap fee cannot be undone.</span>
              </label>
              <button
                type="button"
                disabled={feeLocked || feeBusy || !lockConfirmed}
                onClick={() => {
                  void handleLockFee();
                }}
                className="pour-btn pour-btn-sm w-full disabled:cursor-not-allowed disabled:opacity-50"
              >
                Lock fee permanently
              </button>
            </div>
          </div>
        </details>
      )}
    </EditorialModal>
  );
}
