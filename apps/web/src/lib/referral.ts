import { type Address, getAddress, isAddress, zeroAddress } from 'viem';

export const REFERRAL_STORAGE_KEY = 'pour:referrer';

/** Validates an EVM address query/storage value, checksums it, and rejects `zeroAddress`. */
export function parseReferrerParam(raw: string | null | undefined): Address | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !isAddress(trimmed)) {
    return null;
  }
  const normalized = getAddress(trimmed);
  return normalized === zeroAddress ? null : normalized;
}

/** Reads the persisted referrer address from `localStorage` safely (SSR/Safari private-mode safe). */
export function getStoredReferrer(): Address | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(REFERRAL_STORAGE_KEY);
    return parseReferrerParam(raw);
  } catch {
    return null;
  }
}

/** Validates and persists a referrer address to `localStorage` safely without overwriting valid data with junk. */
export function saveReferrer(addr: string): Address | null {
  const normalized = parseReferrerParam(addr);
  if (!normalized) return null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(REFERRAL_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage failures in Safari Private Browsing or restricted iframes
    }
  }
  return normalized;
}

/** Clears any persisted referrer address from `localStorage` safely. */
export function clearStoredReferrer(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(REFERRAL_STORAGE_KEY);
  } catch {
    // Ignore storage failures in Safari Private Browsing or restricted iframes
  }
}

/** Captures `?ref=` from a URL search string, persists it, or falls back to the stored referrer. */
export function captureReferrerFromSearch(search: string): Address | null {
  const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const fromQuery = parseReferrerParam(params.get('ref'));
  if (fromQuery) {
    saveReferrer(fromQuery);
    return fromQuery;
  }
  return getStoredReferrer();
}

/** Returns `zeroAddress` when referrer is missing or matches connected account (`ZapRouter._normalizeReferrer` parity). */
export function resolveEffectiveReferrer(
  storedRef: Address | string | null | undefined,
  connectedAccount: Address | string | null | undefined,
): Address {
  const ref = parseReferrerParam(storedRef);
  if (!ref) return zeroAddress;
  const account = parseReferrerParam(connectedAccount);
  if (account && ref === account) {
    return zeroAddress;
  }
  return ref;
}

/** Builds a shareable `?ref=` URL for a valid non-zero account and HTTP(S) origin. */
export function buildReferralUrl(
  origin: string,
  pathname: string,
  account: Address | string | null | undefined,
): string | null {
  const normalizedAccount = parseReferrerParam(account);
  if (!normalizedAccount) return null;

  let base: URL;
  try {
    base = new URL(origin);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') {
      return null;
    }
  } catch {
    return null;
  }

  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const target = new URL(normalizedPath, base.origin);
  target.searchParams.set('ref', normalizedAccount);
  return target.toString();
}
