/** Extracts numeric EIP-1193 / JSON-RPC error codes from nested viem/wagmi error causes. */
export function getWalletErrorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('code' in error && typeof (error as { code?: unknown }).code === 'number') {
    return (error as { code: number }).code;
  }
  if ('cause' in error) {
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

/** Normalizes viem/wagmi wallet errors into concise, single-line human-readable messages without stack dumps. */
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
  if (typeof error === 'object' && error !== null && 'shortMessage' in error) {
    const shortMessage = (error as { shortMessage?: unknown }).shortMessage;
    if (typeof shortMessage === 'string' && shortMessage.trim().length > 0) {
      return shortMessage.trim().split('\n')[0] ?? fallback;
    }
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim().split('\n')[0] ?? fallback;
  }
  return fallback;
}
