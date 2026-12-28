'use client';

import {
  ERC20_ABI,
  POUR_ALPHA_VAULT_ABI,
  POUR_ALPHA_VAULT_FACTORY_ABI,
  type AlphaVaultDetailResponse,
  type AlphaVaultListResponse,
  type AlphaVaultUserResponse,
  alphaVaultDetailResponseSchema,
  alphaVaultListResponseSchema,
  alphaVaultUserResponseSchema,
} from '@pour/shared';
import { type QueryClient, keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { type Address, type Hex, decodeErrorResult, getAddress, isAddress, zeroAddress } from 'viem';
import type { z } from 'zod';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { ApiClientError, type ApiClientOptions } from './api';
import { getWebConfig } from './config';
import { formatTokenAmount, formatCountdown as formatBaseCountdown } from './format';
import { ApiErrorPayloadSchema } from './schemas';
import {
  RATE_LIMIT_ERROR_MESSAGE,
  getWalletErrorCode,
  isRateLimitError,
  isUserRejectedError,
} from './walletError';
import type { WsServerMessage } from './ws';

const READ_TIMEOUT_MS = 8_000;

export type AlphaVaultFilterType = 'all' | 'ai' | 'human';
export type AlphaVaultSortType = 'roi' | 'tvl' | 'drawdown';

export interface AlphaVaultsQuery {
  readonly type?: AlphaVaultFilterType;
  readonly sort?: AlphaVaultSortType;
  readonly deployment?: string;
  readonly limit?: number;
  readonly offset?: number;
}

const ALPHA_VAULT_DECODE_ABI = [
  ...ERC20_ABI,
  ...POUR_ALPHA_VAULT_FACTORY_ABI,
  ...POUR_ALPHA_VAULT_ABI,
] as const;

const ALPHA_VAULT_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  AlreadyInitialized: 'This vault is already initialized.',
  CreationPaused: 'New Alpha Vault launches are currently paused.',
  DeadlineExpired: 'Swap deadline expired. Try again.',
  DepositBelowMinimum: 'Deposit must be at least 10 KNTQ.',
  EmergencyExitNotReady: 'The 48-hour pro-rata escape hatch has not unlocked yet.',
  ExactTransferRequired: 'Fee-on-transfer tokens are not supported.',
  FailedDeployment: 'Vault deployment failed. Check your parameters and try again.',
  InsufficientBalance: 'Insufficient KNTQ balance for this action.',
  InsufficientShares: 'You do not have enough vault shares.',
  InsufficientTokenBalance: 'Insufficient token balance inside the vault.',
  InsufficientTradingKntq: 'Not enough liquid KNTQ inside the vault for this trade.',
  InvalidAiOperator: 'AI Agent vaults require a separate, non-zero operator wallet address.',
  InvalidParams: 'Check vault name, seed amount, weight cap, drawdown limit, and token age.',
  InvalidPoolKey: 'Pool key is invalid for KNTQ vault trading.',
  ManagerFloorViolated: 'Managers must keep at least 10% skin-in-the-game relative to vault TVL.',
  MaxOpenPositionsReached: 'Vault already holds the maximum of 8 open token positions.',
  MaxTokenWeightExceeded: 'Trade exceeds the per-token weight cap.',
  NothingToCancel: 'No pending request is available to cancel.',
  NothingToClaim: 'No claimable KNTQ is available right now.',
  NothingToRedeem: 'No pending redemption shares to exit.',
  OperatorPaused: 'Daily drawdown circuit breaker is tripped. Only the manager can resume trading.',
  PoolNotAuthorized: 'This pool is not an authorized Pour V4 pool.',
  PositionsStillOpen: 'Vault must be flat (0 open positions) before settling an epoch.',
  ReentrancyGuardReentrantCall: 'Transaction blocked by reentrancy protection. Try again.',
  SafeERC20FailedOperation: 'KNTQ transfer failed. Check balance and allowance.',
  SelfCreatedTokenForbidden: 'Vaults cannot trade self-created tokens (anti-self-rug guard).',
  SharesLocked: 'Your shares are still inside the 24-hour deposit lockup period.',
  SlippageExceeded: 'Price moved beyond your slippage tolerance.',
  SwapSettlementMismatch: 'Swap settlement amount mismatch.',
  TokenTooYoung: 'Token has not met this vault minimum token age requirement yet.',
  Unauthorized: 'Your wallet is not authorized to run this action.',
  UnsupportedDividendAsset: 'Dividend asset is not supported for automated vault harvesting.',
  UnsupportedQuoteAsset: 'Alpha Vaults trade KNTQ-quoted Pour pools only.',
  ZeroAddress: 'A required contract or wallet address is missing.',
  ZeroAmount: 'Enter an amount greater than zero.',
  ZeroShares: 'Enter a share amount greater than zero.',
  ERC20InsufficientBalance: 'Insufficient KNTQ balance.',
  ERC20InsufficientAllowance: 'KNTQ allowance is too low. Approve KNTQ first.',
  ERC20InvalidSpender: 'Invalid approval spender address. Refresh the page and try again.',
  ERC20InvalidApprover: 'Invalid wallet address. Reconnect your wallet and try again.',
};

const RAW_HEX_ERROR_RE = /\b(0x[0-9a-fA-F]{8,})\b/;

function tryDecodeVaultErrorName(rawHex: string): string | null {
  if (!/^0x[0-9a-fA-F]{8,}$/.test(rawHex)) return null;
  try {
    const decoded = decodeErrorResult({
      abi: ALPHA_VAULT_DECODE_ABI,
      data: rawHex as Hex,
    });
    return decoded.errorName;
  } catch {
    return null;
  }
}

function extractVaultErrorName(error: unknown, depth: number = 0): string | null {
  if (depth > 8 || typeof error !== 'object' || error === null) return null;
  const record = error as {
    data?: unknown;
    raw?: unknown;
    shortMessage?: unknown;
    message?: unknown;
    cause?: unknown;
  };
  if (typeof record.data === 'object' && record.data !== null) {
    const errName = (record.data as { errorName?: unknown }).errorName;
    if (typeof errName === 'string' && errName.length > 0) {
      return errName;
    }
  }
  if (typeof record.data === 'string') {
    const decoded = tryDecodeVaultErrorName(record.data);
    if (decoded) return decoded;
  }
  if (typeof record.raw === 'string') {
    const decoded = tryDecodeVaultErrorName(record.raw);
    if (decoded) return decoded;
  }
  if (record.cause && record.cause !== error) {
    const nested = extractVaultErrorName(record.cause, depth + 1);
    if (nested) return nested;
  }
  for (const text of [record.shortMessage, record.message]) {
    if (typeof text === 'string') {
      for (const knownName of Object.keys(ALPHA_VAULT_ERROR_MESSAGES)) {
        if (text.includes(knownName)) {
          return knownName;
        }
      }
      const match = RAW_HEX_ERROR_RE.exec(text);
      if (match?.[1]) {
        const decoded = tryDecodeVaultErrorName(match[1]);
        if (decoded) return decoded;
      }
    }
  }
  return null;
}

/** Decodes Alpha Vault factory/vault custom errors and RPC throttling into plain user messages. */
export function decodeAlphaVaultError(error: unknown, fallback: string): string {
  if (isUserRejectedError(error)) {
    return 'Transaction cancelled in your wallet.';
  }
  if (isRateLimitError(error)) {
    return RATE_LIMIT_ERROR_MESSAGE;
  }
  if (getWalletErrorCode(error) === -32002) {
    return 'A wallet request is already open. Check your wallet extension to continue.';
  }
  const errorName = extractVaultErrorName(error);
  if (errorName) {
    return ALPHA_VAULT_ERROR_MESSAGES[errorName] ?? `Transaction reverted (${errorName}).`;
  }
  if (typeof error === 'object' && error !== null) {
    const shortMessage = (error as { shortMessage?: unknown }).shortMessage;
    if (typeof shortMessage === 'string' && shortMessage.trim().length > 0) {
      return shortMessage.split(/\r?\n/)[0]?.trim() || fallback;
    }
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.split(/\r?\n/)[0]?.trim() || fallback;
  }
  return fallback;
}

/** Formats raw KNTQ wei (`18` decimals) with pinned `'en-US'` grouping. */
export function formatKntq(wei: bigint | string, maxFractionDigits: number = 2): string {
  return formatTokenAmount(wei, 18, maxFractionDigits);
}

/** Formats signed basis points (e.g. `4820` -> `'+48.20%'`, `-410` -> `'-4.10%'`, `0` -> `'0.00%'`). */
export function formatSignedBps(bps: number): string {
  if (!Number.isFinite(bps) || bps === 0) return '0.00%';
  const pct = (bps / 100).toFixed(2);
  return bps > 0 ? `+${pct}%` : `${pct}%`;
}

/** Formats countdown seconds as `HH:MM:SS`, or `'Ready'` once elapsed. */
export function formatCountdown(remainingSeconds: number | null): string {
  if (remainingSeconds === null) return '--:--:--';
  if (remainingSeconds <= 0) return 'Ready';
  return formatBaseCountdown(remainingSeconds);
}

function resolveVaultsApiBaseUrl(options?: ApiClientOptions): string | null {
  if (options?.apiUrl === undefined) {
    const cfg = getWebConfig();
    if (!cfg.appLive) return null;
    return cfg.apiUrl ? cfg.apiUrl.replace(/\/+$/, '') : null;
  }
  return options.apiUrl ? options.apiUrl.replace(/\/+$/, '') : null;
}

async function readVaultsJson<T>(params: {
  readonly path: string;
  readonly search?: URLSearchParams;
  readonly schema: z.ZodType<T>;
  readonly context: string;
  readonly allowNotFound?: boolean;
  readonly options?: ApiClientOptions;
}): Promise<T | null> {
  const baseUrl = resolveVaultsApiBaseUrl(params.options);
  if (!baseUrl) {
    throw new ApiClientError(503, 'API_UNAVAILABLE', 'Live data is unavailable right now.');
  }
  const query = params.search?.toString();
  const url = query && query.length > 0 ? `${baseUrl}${params.path}?${query}` : `${baseUrl}${params.path}`;
  const fetchFn: typeof fetch = (input, init) => (params.options?.fetchImpl ?? fetch)(input, init);

  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
  } catch {
    throw new ApiClientError(503, 'NETWORK_ERROR', 'Live data is unavailable right now.');
  }

  if (params.allowNotFound && res.status === 404) {
    return null;
  }

  if (!res.ok) {
    try {
      const json: unknown = await res.json();
      const parsedErr = ApiErrorPayloadSchema.safeParse(json);
      if (parsedErr.success) {
        throw new ApiClientError(res.status, parsedErr.data.error.code, parsedErr.data.error.message);
      }
    } catch (err) {
      if (err instanceof ApiClientError) throw err;
    }
    throw new ApiClientError(res.status, `HTTP_${res.status}`, res.statusText || `HTTP error ${res.status}`);
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new ApiClientError(502, 'INVALID_API_RESPONSE', `Invalid JSON in ${params.context} response`);
  }

  const parsed = params.schema.safeParse(json);
  if (!parsed.success) {
    throw new ApiClientError(502, 'INVALID_API_RESPONSE', `Malformed ${params.context} payload from API`);
  }
  return parsed.data;
}

/** Fetches the Alpha Vault leaderboard & Humans vs AI scoreboard from `GET /v1/vaults`. */
export async function fetchAlphaVaults(
  query: AlphaVaultsQuery = {},
  options?: ApiClientOptions,
): Promise<AlphaVaultListResponse> {
  const search = new URLSearchParams();
  if (query.type) search.set('type', query.type);
  if (query.sort) search.set('sort', query.sort);
  if (query.deployment && query.deployment.trim().length > 0) {
    search.set('deployment', query.deployment.trim());
  }
  if (query.limit !== undefined) search.set('limit', String(query.limit));
  if (query.offset !== undefined) search.set('offset', String(query.offset));

  const result = await readVaultsJson({
    path: '/v1/vaults',
    search,
    schema: alphaVaultListResponseSchema,
    context: 'alpha vaults list',
    options,
  });
  return result!;
}

/** Fetches full Alpha Vault detail telemetry, positions, trades, and NAV snapshots from `GET /v1/vaults/:address`. */
export async function fetchAlphaVaultDetail(
  address: Address | string,
  query?: { readonly deployment?: string },
  options?: ApiClientOptions,
): Promise<AlphaVaultDetailResponse | null> {
  if (!isAddress(address) || getAddress(address) === zeroAddress) {
    throw new ApiClientError(400, 'INVALID_ADDRESS', 'Invalid EVM vault address');
  }
  const normalized = getAddress(address);
  const search = new URLSearchParams();
  if (query?.deployment && query.deployment.trim().length > 0) {
    search.set('deployment', query.deployment.trim());
  }
  return readVaultsJson({
    path: `/v1/vaults/${normalized}`,
    search,
    schema: alphaVaultDetailResponseSchema,
    context: 'alpha vault detail',
    allowNotFound: true,
    options,
  });
}

/** Fetches a wallet's Alpha Vault shares, pending queues, claimable KNTQ, and escape hatch readiness. */
export async function fetchUserAlphaVaultPositions(
  account: Address | string,
  query?: { readonly deployment?: string },
  options?: ApiClientOptions,
): Promise<AlphaVaultUserResponse> {
  if (!isAddress(account) || getAddress(account) === zeroAddress) {
    throw new ApiClientError(400, 'INVALID_ADDRESS', 'Invalid EVM account address');
  }
  const normalized = getAddress(account);
  const search = new URLSearchParams();
  if (query?.deployment && query.deployment.trim().length > 0) {
    search.set('deployment', query.deployment.trim());
  }
  const result = await readVaultsJson({
    path: `/v1/vaults/user/${normalized}`,
    search,
    schema: alphaVaultUserResponseSchema,
    context: 'alpha vault user positions',
    options,
  });
  return result!;
}

/** Patches/invalidates Alpha Vault React Query caches on live `vault_trade`, `vault_settled`, or `vault_paused` WS events. */
export function applyVaultWsMessageToCache(
  queryClient: QueryClient,
  msg: WsServerMessage,
): void {
  if (
    msg.type !== 'vault_trade' &&
    msg.type !== 'vault_settled' &&
    msg.type !== 'vault_paused'
  ) {
    return;
  }

  const vaultAddr = msg.data.vaultAddress;
  if (msg.type === 'vault_paused') {
    const pausedVal = typeof msg.data.payload.operatorPaused === 'boolean'
      ? msg.data.payload.operatorPaused
      : true;
    const listEntries = queryClient.getQueriesData<AlphaVaultListResponse>({
      queryKey: ['pour', 'vaults', 'list'],
    });
    for (const [key, existing] of listEntries) {
      if (!existing) continue;
      let changed = false;
      const nextVaults = existing.vaults.map((v) => {
        if (v.address.toLowerCase() !== vaultAddr.toLowerCase()) return v;
        changed = true;
        return { ...v, operatorPaused: pausedVal };
      });
      if (changed) {
        queryClient.setQueryData<AlphaVaultListResponse>(key, { ...existing, vaults: nextVaults });
      }
    }
  }

  const vaultAddrLower = vaultAddr.toLowerCase();
  void queryClient.invalidateQueries({
    predicate: (query) => {
      const key = query.queryKey;
      return (
        key[0] === 'pour' &&
        key[1] === 'vaults' &&
        key[2] === 'detail' &&
        typeof key[4] === 'string' &&
        key[4].toLowerCase() === vaultAddrLower
      );
    },
  });
  void queryClient.invalidateQueries({ queryKey: ['pour', 'vaults', 'list'] });
  if (msg.type === 'vault_settled') {
    void queryClient.invalidateQueries({ queryKey: ['pour', 'vaults', 'user'] });
  }
}

export interface UseVaultsOptions {
  readonly enabled?: boolean;
  readonly subscribeLive?: boolean;
}

/** Fetches `/v1/vaults` and syncs live updates over the `vaults` WebSocket channel. */
export function useVaults(query: AlphaVaultsQuery = {}, options: UseVaultsOptions = {}) {
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const cfg = getWebConfig();
  const enabled = (options.enabled ?? true) && cfg.appLive && Boolean(cfg.apiUrl);
  const subscribeLive = options.subscribeLive ?? true;

  const handleVaultMessage = useCallback(
    (msg: WsServerMessage) => {
      applyVaultWsMessageToCache(queryClient, msg);
    },
    [queryClient],
  );

  const { connected: wsConnected } = useLiveStream({
    subscribeArena: false,
    subscribeVaults: subscribeLive,
    onVaultMessage: handleVaultMessage,
    enabled: enabled && subscribeLive,
  });

  return useQuery({
    queryKey: pourQueryKeys.vaultsList({
      type: query.type ?? 'all',
      sort: query.sort ?? 'roi',
      deployment: query.deployment ?? undefined,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    }),
    queryFn: () => fetchAlphaVaults(query),
    enabled,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: enabled && isVisible && !wsConnected ? 20_000 : false,
    refetchIntervalInBackground: false,
  });
}

export interface UseVaultDetailOptions {
  readonly deployment?: string;
  readonly enabled?: boolean;
}

/** Fetches `/v1/vaults/:address` and subscribes to live `vault:<address>` WS events. */
export function useVaultDetail(
  address: Address | string | null | undefined,
  options: UseVaultDetailOptions = {},
) {
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const cfg = getWebConfig();
  const validAddress =
    address && isAddress(address) && getAddress(address) !== zeroAddress ? getAddress(address) : null;
  const enabled = (options.enabled ?? true) && validAddress !== null && cfg.appLive && Boolean(cfg.apiUrl);

  const handleVaultMessage = useCallback(
    (msg: WsServerMessage) => {
      applyVaultWsMessageToCache(queryClient, msg);
    },
    [queryClient],
  );

  const { connected: wsConnected } = useLiveStream({
    subscribeArena: false,
    vaultAddress: validAddress,
    onVaultMessage: handleVaultMessage,
    enabled,
  });

  return useQuery({
    queryKey: pourQueryKeys.vaultDetail(validAddress ?? zeroAddress, options.deployment),
    queryFn: () => fetchAlphaVaultDetail(validAddress!, { deployment: options.deployment }),
    enabled,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: enabled && isVisible && !wsConnected ? 20_000 : false,
    refetchIntervalInBackground: false,
  });
}

export interface UseUserVaultPositionsOptions {
  readonly deployment?: string;
  readonly enabled?: boolean;
}

/** Fetches connected wallet's Alpha Vault shares, claims, and escape hatch readiness from `/v1/vaults/user/:account`. */
export function useUserVaultPositions(
  account: Address | string | null | undefined,
  options: UseUserVaultPositionsOptions = {},
) {
  const isVisible = useDocumentVisible();
  const cfg = getWebConfig();
  const validAccount =
    account && isAddress(account) && getAddress(account) !== zeroAddress ? getAddress(account) : null;
  const enabled = (options.enabled ?? true) && validAccount !== null && cfg.appLive && Boolean(cfg.apiUrl);

  return useQuery({
    queryKey: pourQueryKeys.vaultUserPositions(validAccount ?? zeroAddress, options.deployment),
    queryFn: () => fetchUserAlphaVaultPositions(validAccount!, { deployment: options.deployment }),
    enabled,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: enabled && isVisible ? 20_000 : false,
    refetchIntervalInBackground: false,
  });
}
