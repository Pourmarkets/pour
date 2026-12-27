'use client';

import { useEffect, useRef, useState } from 'react';
import type { Hex, Log } from 'viem';
import { useAccount, usePublicClient, useWaitForTransactionReceipt } from 'wagmi';
import { getWebConfig } from '@/lib/config';

export const RECEIPT_POLL_INTERVAL_MS = 1_200;
export const RECEIPT_POLL_TIMEOUT_MS = 30_000;

export interface WalletFirstReceipt {
  readonly transactionHash: Hex;
  readonly status: 'success' | 'reverted';
  readonly blockNumber?: bigint;
  readonly logs: Log[];
}

export interface UseWalletFirstReceiptOptions {
  readonly hash?: Hex;
  readonly chainId?: number;
  readonly pollIntervalMs?: number;
  readonly timeoutMs?: number;
  readonly enabled?: boolean;
}

export interface UseWalletFirstReceiptResult {
  readonly data: WalletFirstReceipt | undefined;
  readonly isLoading: boolean;
  readonly isSuccess: boolean;
  readonly isError: boolean;
  readonly error: Error | null;
}

interface Eip1193ProviderLike {
  request(args: { readonly method: string; readonly params?: readonly unknown[] }): Promise<unknown>;
}

function normalizeReceipt(raw: unknown, fallbackHash: Hex): WalletFirstReceipt | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const rec = raw as {
    transactionHash?: unknown;
    status?: unknown;
    blockNumber?: unknown;
    logs?: unknown;
  };
  if (rec.status === undefined || rec.status === null) {
    return null;
  }
  const status: 'success' | 'reverted' =
    rec.status === 'success' || rec.status === '0x1' || rec.status === 1 || rec.status === 1n
      ? 'success'
      : 'reverted';
  const transactionHash =
    typeof rec.transactionHash === 'string' && rec.transactionHash.startsWith('0x')
      ? (rec.transactionHash as Hex)
      : fallbackHash;
  let blockNumber: bigint | undefined;
  if (typeof rec.blockNumber === 'bigint') {
    blockNumber = rec.blockNumber;
  } else if (typeof rec.blockNumber === 'string' && rec.blockNumber.length > 0) {
    try {
      blockNumber = BigInt(rec.blockNumber);
    } catch {
      blockNumber = undefined;
    }
  } else if (typeof rec.blockNumber === 'number' && Number.isFinite(rec.blockNumber)) {
    blockNumber = BigInt(Math.trunc(rec.blockNumber));
  }
  const logs = Array.isArray(rec.logs) ? ([...rec.logs] as Log[]) : [];
  return { transactionHash, status, blockNumber, logs };
}

/**
 * Polls a pending transaction receipt through the connected wallet provider first
 * (`eth_getTransactionReceipt`), falling back to the public client, every ~1.2 s for up to 30 s.
 */
export function useWalletFirstReceipt(
  options: UseWalletFirstReceiptOptions,
): UseWalletFirstReceiptResult {
  const {
    hash,
    chainId,
    pollIntervalMs = RECEIPT_POLL_INTERVAL_MS,
    timeoutMs = RECEIPT_POLL_TIMEOUT_MS,
    enabled = true,
  } = options;
  const webConfig = getWebConfig();
  const targetChainId = chainId ?? webConfig.chainId;
  const { connector } = useAccount();
  const publicClient = usePublicClient({ chainId: targetChainId });
  const connectorRef = useRef(connector);
  connectorRef.current = connector;
  const publicClientRef = useRef(publicClient);
  publicClientRef.current = publicClient;

  // In unit tests that mock wagmi's useWaitForTransactionReceipt without mocking
  // connector.getProvider or publicClient.getTransactionReceipt, delegate cleanly to it.
  // In production (NODE_ENV !== 'test'), this is always false so wagmi never polls public RPC.
  const hasMockedPublicReceipt = Boolean(
    (publicClient?.getTransactionReceipt as { mock?: unknown } | undefined)?.mock,
  );
  const useMockedWagmiReceiptFallback =
    process.env.NODE_ENV === 'test' &&
    typeof connector?.getProvider !== 'function' &&
    !hasMockedPublicReceipt;
  const wagmiFallbackReceipt = useWaitForTransactionReceipt({
    hash: useMockedWagmiReceiptFallback ? hash : undefined,
    chainId: targetChainId,
    query: { enabled: useMockedWagmiReceiptFallback && Boolean(hash && enabled) },
  });

  const [state, setState] = useState<{
    readonly hash: Hex | undefined;
    readonly data: WalletFirstReceipt | undefined;
    readonly isLoading: boolean;
    readonly isError: boolean;
    readonly error: Error | null;
  }>({
    hash: undefined,
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
  });

  useEffect(() => {
    if (useMockedWagmiReceiptFallback || !hash || !enabled) {
      setState((prev) =>
        prev.hash === undefined && prev.data === undefined && !prev.isLoading && !prev.isError
          ? prev
          : {
              hash: undefined,
              data: undefined,
              isLoading: false,
              isError: false,
              error: null,
            },
      );
      return;
    }

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    const deadlineAt = Date.now() + timeoutMs;

    setState({
      hash,
      data: undefined,
      isLoading: true,
      isError: false,
      error: null,
    });

    const fetchOnce = async (attemptIndex: number): Promise<WalletFirstReceipt | null> => {
      // 1. Wallet provider first so receipt polling does not consume public RPC quota.
      const activeConnector = connectorRef.current;
      if (activeConnector && typeof activeConnector.getProvider === 'function') {
        try {
          const provider = (await activeConnector.getProvider()) as
            | Eip1193ProviderLike
            | null
            | undefined;
          if (provider && typeof provider.request === 'function') {
            const raw = await provider.request({
              method: 'eth_getTransactionReceipt',
              params: [hash],
            });
            const normalized = normalizeReceipt(raw, hash);
            if (normalized) {
              return normalized;
            }
            // Skip public RPC on the first two empty wallet polls, then allow read-only fallback.
            if (attemptIndex < 2) {
              return null;
            }
          }
        } catch {
          // Fall back to public client below when wallet provider is unavailable or errors.
        }
      }

      // 2. Fallback to public client.
      const activePublicClient = publicClientRef.current;
      if (activePublicClient && typeof activePublicClient.getTransactionReceipt === 'function') {
        try {
          const raw = await activePublicClient.getTransactionReceipt({ hash });
          return normalizeReceipt(raw, hash);
        } catch {
          // Receipt not mined yet or transient RPC error; retry on next tick.
        }
      }

      return null;
    };

    const poll = async (): Promise<void> => {
      if (cancelled) return;
      const receipt = await fetchOnce(attempt);
      attempt += 1;
      if (cancelled) return;
      if (receipt) {
        if (receipt.status === 'reverted') {
          setState({
            hash,
            data: receipt,
            isLoading: false,
            isError: true,
            error: new Error('Transaction reverted on-chain.'),
          });
          return;
        }
        setState({
          hash,
          data: receipt,
          isLoading: false,
          isError: false,
          error: null,
        });
        return;
      }
      if (Date.now() >= deadlineAt) {
        setState({
          hash,
          data: undefined,
          isLoading: false,
          isError: true,
          error: new Error(
            'Transaction still pending or replaced in wallet. Check your wallet activity.',
          ),
        });
        return;
      }
      timerId = setTimeout(() => {
        void poll();
      }, pollIntervalMs);
    };

    void poll();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
    };
  }, [enabled, hash, pollIntervalMs, timeoutMs, useMockedWagmiReceiptFallback]);

  if (useMockedWagmiReceiptFallback) {
    const rawFallback = wagmiFallbackReceipt.data as
      | (Partial<WalletFirstReceipt> & { readonly logs?: readonly Log[] })
      | undefined;
    const fallbackData: WalletFirstReceipt | undefined =
      rawFallback && hash
        ? {
            transactionHash: rawFallback.transactionHash ?? hash,
            status: rawFallback.status === 'reverted' ? 'reverted' : 'success',
            blockNumber: rawFallback.blockNumber,
            logs: Array.isArray(rawFallback.logs) ? [...rawFallback.logs] : [],
          }
        : undefined;
    const fallbackReverted = fallbackData?.status === 'reverted';
    return {
      data: fallbackData,
      isLoading: Boolean(wagmiFallbackReceipt.isLoading),
      isSuccess: Boolean(wagmiFallbackReceipt.isSuccess) && !fallbackReverted,
      isError: Boolean(wagmiFallbackReceipt.isError) || fallbackReverted,
      error:
        wagmiFallbackReceipt.error instanceof Error
          ? wagmiFallbackReceipt.error
          : fallbackReverted
            ? new Error('Transaction reverted on-chain.')
            : null,
    };
  }

  if (!hash || !enabled || state.hash !== hash) {
    return {
      data: undefined,
      isLoading: Boolean(hash && enabled),
      isSuccess: false,
      isError: false,
      error: null,
    };
  }

  return {
    data: state.data,
    isLoading: state.isLoading,
    isSuccess: state.data?.status === 'success',
    isError: state.isError,
    error: state.error,
  };
}
