'use client';

import {
  MAX_TOKEN_DESCRIPTION_LENGTH,
  buildTokenMetadataMessage,
  computeTokenMetadataHash,
  normalizeTokenMetadataInput,
} from '@pour/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Pencil, X } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Address } from 'viem';
import { useSignMessage } from 'wagmi';
import { EditorialModal } from '@/components/motion/MotionPrimitives';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { ApiClientError, type ApiReadResult, updateTokenMetadata } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import type { TokenDetail, TokenMetadata } from '@/lib/schemas';
import { formatWalletError } from '@/lib/walletError';

export interface TokenEditMetadataModalProps {
  readonly open: boolean;
  readonly tokenAddress: Address;
  readonly tokenSymbol: string;
  readonly initialMetadata: TokenMetadata | null;
  readonly onClose: () => void;
}

/** Creator-only modal to sign and update token description and social links via PUT /v1/tokens/:addr/metadata. */
export function TokenEditMetadataModal({
  open,
  tokenAddress,
  tokenSymbol,
  initialMetadata,
  onClose,
}: TokenEditMetadataModalProps) {
  const titleId = useId();
  const descId = useId();
  const xId = useId();
  const websiteId = useId();
  const telegramId = useId();

  const queryClient = useQueryClient();
  const { signMessageAsync } = useSignMessage();
  const webConfig = getWebConfig();

  const [description, setDescription] = useState('');
  const [xUrl, setXUrl] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [telegramUrl, setTelegramUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setDescription(initialMetadata?.description ?? '');
      setXUrl(initialMetadata?.xUrl ?? '');
      setWebsiteUrl(initialMetadata?.websiteUrl ?? '');
      setTelegramUrl(initialMetadata?.telegramUrl ?? '');
      setError(null);
    }
    wasOpenRef.current = open;
  }, [initialMetadata, open]);

  const handleClose = useCallback((): void => {
    if (isSaving) return;
    setError(null);
    onClose();
  }, [isSaving, onClose]);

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
          disabled={isSaving}
          aria-label="Close edit details modal"
          className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--paper)] text-[var(--ink2)] transition-colors hover:border-[var(--ink)] hover:text-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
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
            disabled={isSaving}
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
    </EditorialModal>
  );
}
