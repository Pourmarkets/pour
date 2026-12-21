import { ERC20_ABI, POUR_ERRORS_ABI, ZAP_ROUTER_ABI } from '@pour/shared';
import { type Hex, decodeErrorResult } from 'viem';

const TRADE_DECODE_ABI = [...ERC20_ABI, ...ZAP_ROUTER_ABI, ...POUR_ERRORS_ABI] as const;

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
};

const RAW_HEX_ERROR_RE = /\b(0x[0-9a-fA-F]{8,})\b/;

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

/** Normalizes viem/wagmi wallet errors into decoded, human-readable messages without stack dumps or truncated revert reasons. */
export function formatWalletError(error: unknown, fallback: string): string {
  if (isUserRejectedError(error)) {
    return 'Request was cancelled in your wallet.';
  }
  if (getWalletErrorCode(error) === -32002) {
    return 'A request is already open in your wallet extension. Click its icon in your browser toolbar to approve it.';
  }
  if (getWalletErrorCode(error) === -32005) {
    return 'Elysium RPC rate limit reached. Wait a few seconds and try again.';
  }

  const decodedName = extractDecodedErrorName(error);
  if (decodedName && KNOWN_ERROR_MESSAGES[decodedName]) {
    return KNOWN_ERROR_MESSAGES[decodedName];
  }

  if (typeof error === 'object' && error !== null && 'shortMessage' in error) {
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
