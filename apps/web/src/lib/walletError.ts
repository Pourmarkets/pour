import { ERC20_ABI, POUR_ERRORS_ABI, POUR_PREDICT_ABI, ZAP_ROUTER_ABI } from '@pour/shared';
import { type Hex, decodeErrorResult } from 'viem';

const TRADE_DECODE_ABI = [
  ...ERC20_ABI,
  ...ZAP_ROUTER_ABI,
  ...POUR_ERRORS_ABI,
  ...POUR_PREDICT_ABI,
] as const;

export const RATE_LIMIT_ERROR_MESSAGE = 'The network is busy. Wait a moment and try again.';

const KNOWN_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  ERC20InvalidSpender: 'Invalid approval spender address. Refresh the page and try again.',
  ERC20InvalidApprover: 'Invalid wallet address for token approval. Reconnect your wallet and try again.',
  ERC20InsufficientBalance: 'Insufficient token balance for this trade.',
  ERC20InsufficientAllowance: 'Token allowance is too low. Approve the token again before selling.',
  SlippageExceeded: 'Price moved past your max slippage. Increase slippage or try again.',
  SignatureExpired: 'Trade quote expired before confirmation. Try again.',
  PoolNotAuthorized: 'This pool is not authorized on the active router. Refresh the page.',
  InsufficientLiquidity: 'Not enough pool liquidity for this trade size. Try a smaller amount.',
  NativeTransferFailed: 'HYPE transfer failed. Try again.',
  InvalidRoute: 'No valid swap route found for this pair.',
  ZeroAmount: 'Enter an amount greater than zero.',
  ZeroAddress: 'Missing required contract address. Refresh the page and try again.',
  Unauthorized: 'This action is not authorized for your wallet.',
  CooldownActive: 'Cooldown is still active. Wait a moment and try again.',
  BettingClosed: 'Betting cutoff has passed for this prediction market.',
  BetBelowMinimum: 'Stake is below the minimum bet size for this market.',
  PotCapExceeded: 'Stake exceeds the remaining LP-depth safety cap for this market.',
  AlreadyClaimed: 'This prediction payout has already been claimed.',
  NothingToClaim: 'No claimable KNTQ payout is available for this market.',
  MarketNotResolved: 'This prediction market has not resolved yet.',
  MarketAlreadyResolved: 'This prediction market is already resolved.',
  InvalidSide: 'Select a valid YES or NO side before submitting.',
  CreationPaused: 'Prediction market creation is currently paused.',
  InsufficientPoolDepth: 'Pool depth is too low for this prediction market.',
  CheckpointCooldown: 'Checkpoint cooldown is still active. Wait 60 seconds between checks.',
  CheckpointWindowClosed: 'The checkpoint window for this market has closed.',
};

const RAW_HEX_ERROR_RE = /\b(0x[0-9a-fA-F]{8,})\b/;
const RATE_LIMIT_TEXT_RE =
  /rate[\s-]*limit|too\s+many\s+requests|request\s+exceeds\s+defined\s+limit|\bhttp\s*429\b|\bstatus[:\s]+429\b|-32005|-32017/i;

/** Extracts numeric EIP-1193 / JSON-RPC error codes from nested viem/wagmi error causes. */
export function getWalletErrorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('code' in error && typeof (error as { code?: unknown }).code === 'number') {
    return (error as { code: number }).code;
  }
  if ('cause' in error && (error as { cause?: unknown }).cause !== error) {
    return getWalletErrorCode((error as { cause?: unknown }).cause);
  }
  return undefined;
}

/** Returns true when the error represents an RPC rate-limit / throttle response (HTTP 429, -32005, -32017, or "rate limit"). */
export function isRateLimitError(error: unknown, depth: number = 0): boolean {
  if (depth > 8 || error === null || error === undefined) {
    return false;
  }
  if (typeof error === 'string') {
    return RATE_LIMIT_TEXT_RE.test(error);
  }
  if (typeof error !== 'object') {
    return false;
  }
  const record = error as {
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    message?: unknown;
    shortMessage?: unknown;
    details?: unknown;
    reason?: unknown;
    cause?: unknown;
  };
  if (
    record.status === 429 ||
    record.statusCode === 429 ||
    record.code === 429 ||
    record.code === -32005 ||
    record.code === '-32005' ||
    record.code === -32017 ||
    record.code === '-32017'
  ) {
    return true;
  }
  for (const field of [record.shortMessage, record.message, record.details, record.reason]) {
    if (typeof field === 'string' && RATE_LIMIT_TEXT_RE.test(field)) {
      return true;
    }
  }
  if (record.cause && record.cause !== error) {
    return isRateLimitError(record.cause, depth + 1);
  }
  return false;
}

/** Returns true when the user rejected or cancelled the wallet request (EIP-1193 code 4001). */
export function isUserRejectedError(error: unknown): boolean {
  if (getWalletErrorCode(error) === 4001) return true;
  if (error instanceof Error && error.name === 'UserRejectedRequestError') return true;
  if (
    typeof error === 'object' &&
    error !== null &&
    'cause' in error &&
    error.cause !== error &&
    isUserRejectedError((error as { cause?: unknown }).cause)
  ) {
    return true;
  }
  return false;
}

function tryDecodeErrorName(rawHex: string): string | null {
  if (!/^0x[0-9a-fA-F]{8,}$/.test(rawHex)) return null;
  try {
    const decoded = decodeErrorResult({
      abi: TRADE_DECODE_ABI,
      data: rawHex as Hex,
    });
    return decoded.errorName;
  } catch {
    return null;
  }
}

function extractDecodedErrorName(error: unknown, depth: number = 0): string | null {
  if (depth > 8 || typeof error !== 'object' || error === null) return null;
  const record = error as {
    data?: unknown;
    raw?: unknown;
    shortMessage?: unknown;
    message?: unknown;
    cause?: unknown;
  };

  if (typeof record.data === 'object' && record.data !== null) {
    const errorName = (record.data as { errorName?: unknown }).errorName;
    if (typeof errorName === 'string' && errorName.length > 0) {
      return errorName;
    }
  }
  if (typeof record.data === 'string') {
    const decoded = tryDecodeErrorName(record.data);
    if (decoded) return decoded;
  }
  if (typeof record.raw === 'string') {
    const decoded = tryDecodeErrorName(record.raw);
    if (decoded) return decoded;
  }
  if (record.cause && record.cause !== error) {
    const nested = extractDecodedErrorName(record.cause, depth + 1);
    if (nested) return nested;
  }
  for (const text of [record.shortMessage, record.message]) {
    if (typeof text === 'string') {
      for (const knownName of Object.keys(KNOWN_ERROR_MESSAGES)) {
        if (text.includes(knownName)) {
          return knownName;
        }
      }
      const match = RAW_HEX_ERROR_RE.exec(text);
      if (match?.[1]) {
        const decoded = tryDecodeErrorName(match[1]);
        if (decoded) return decoded;
      }
    }
  }
  return null;
}

function formatConciseMessage(raw: string, fallback: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const first = lines[0];
  if (!first) return fallback;
  if (first.endsWith(':') && lines[1]) {
    return `${first} ${lines[1]}`;
  }
  return first;
}

/** Converts wagmi/viem/EIP-1193 wallet errors into concise, user-safe feedback strings. */
export function formatWalletError(error: unknown, fallback: string): string {
  if (isUserRejectedError(error)) {
    return 'Transaction cancelled in your wallet.';
  }
  if (isRateLimitError(error)) {
    return RATE_LIMIT_ERROR_MESSAGE;
  }
  const code = getWalletErrorCode(error);
  if (code === -32002) {
    return 'A wallet request is already open. Check your wallet extension to continue.';
  }

  const decodedName = extractDecodedErrorName(error);
  if (decodedName) {
    return KNOWN_ERROR_MESSAGES[decodedName] ?? `Transaction reverted (${decodedName}).`;
  }

  if (typeof error === 'object' && error !== null) {
    const shortMessage = (error as { shortMessage?: unknown }).shortMessage;
    if (typeof shortMessage === 'string' && shortMessage.trim().length > 0) {
      return formatConciseMessage(shortMessage, fallback);
    }
  }

  if (error instanceof Error && error.message.trim().length > 0) {
    return formatConciseMessage(error.message, fallback);
  }

  return fallback;
}
