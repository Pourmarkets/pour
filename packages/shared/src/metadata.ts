import { type Address, type Hex, getAddress, keccak256, stringToHex } from 'viem';

export const MAX_TOKEN_DESCRIPTION_LENGTH = 280;
export const MAX_TOKEN_LINK_LENGTH = 256;

export interface TokenMetadataInput {
  readonly description?: string | null;
  readonly xUrl?: string | null;
  readonly websiteUrl?: string | null;
  readonly telegramUrl?: string | null;
}

export interface NormalizedTokenMetadata {
  readonly description: string | null;
  readonly xUrl: string | null;
  readonly websiteUrl: string | null;
  readonly telegramUrl: string | null;
}

export interface TokenMetadataMessageInput {
  readonly chainId: number;
  readonly tokenAddress: Address;
  readonly payloadHash: Hex;
  readonly timestamp: number;
}

const X_HANDLE_PATTERN = /^@?([A-Za-z0-9_]{1,15})$/;
const TELEGRAM_HANDLE_PATTERN = /^@?([A-Za-z0-9_]{3,64})$/;
const EXPLICIT_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const ALLOWED_X_HOSTS = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com']);
const ALLOWED_TELEGRAM_HOSTS = new Set(['t.me', 'www.t.me', 'telegram.me', 'www.telegram.me']);

function stripUnsafeControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 0x0a || (code >= 0x20 && code !== 0x7f)) {
      out += value[i];
    }
  }
  return out;
}

/** Normalizes an optional token description (trimmed, control-char stripped, max 280 chars). */
export function normalizeTokenDescription(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = stripUnsafeControlChars(raw.replace(/\r\n?/g, '\n'))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (cleaned.length === 0) return null;
  if (cleaned.length > MAX_TOKEN_DESCRIPTION_LENGTH) {
    throw new RangeError(`Description must be ${MAX_TOKEN_DESCRIPTION_LENGTH} characters or fewer`);
  }
  return cleaned;
}

/** Normalizes an X/Twitter handle or URL into a canonical `https://x.com/...` URL. */
export function normalizeXUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const handleMatch = X_HANDLE_PATTERN.exec(trimmed);
  if (handleMatch) {
    return `https://x.com/${handleMatch[1]!}`;
  }

  let candidate = trimmed;
  if (!EXPLICIT_SCHEME_PATTERN.test(candidate)) {
    if (candidate.startsWith('//')) {
      throw new RangeError('X link must be a valid @handle or https://x.com/ URL');
    }
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new RangeError('X link must be a valid @handle or https://x.com/ URL');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    !ALLOWED_X_HOSTS.has(host) ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== ''
  ) {
    throw new RangeError('X link must point to https://x.com/ or https://twitter.com/');
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.length <= 1) {
    throw new RangeError('X link must include a profile or community path');
  }

  const normalized = `https://x.com${cleanPath}`;
  if (normalized.length > MAX_TOKEN_LINK_LENGTH) {
    throw new RangeError(`X link must be ${MAX_TOKEN_LINK_LENGTH} characters or fewer`);
  }
  return normalized;
}

/** Normalizes a Telegram handle or link into a canonical `https://t.me/...` URL. */
export function normalizeTelegramUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const handleMatch = TELEGRAM_HANDLE_PATTERN.exec(trimmed);
  if (handleMatch) {
    return `https://t.me/${handleMatch[1]!}`;
  }

  let candidate = trimmed;
  if (!EXPLICIT_SCHEME_PATTERN.test(candidate)) {
    if (candidate.startsWith('//')) {
      throw new RangeError('Telegram link must be a valid @group or https://t.me/ URL');
    }
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new RangeError('Telegram link must be a valid @group or https://t.me/ URL');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    !ALLOWED_TELEGRAM_HOSTS.has(host) ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== ''
  ) {
    throw new RangeError('Telegram link must point to https://t.me/');
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.length <= 1) {
    throw new RangeError('Telegram link must include a group or channel path');
  }

  const normalized = `https://t.me${cleanPath}`;
  if (normalized.length > MAX_TOKEN_LINK_LENGTH) {
    throw new RangeError(`Telegram link must be ${MAX_TOKEN_LINK_LENGTH} characters or fewer`);
  }
  return normalized;
}

/** Normalizes a public HTTPS website URL while blocking non-HTTPS, local, credentialed, and script URIs. */
export function normalizeWebsiteUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (/\s/.test(trimmed) || trimmed.startsWith('//')) {
    throw new RangeError('Website must be a valid https:// URL');
  }

  let candidate = trimmed;
  if (EXPLICIT_SCHEME_PATTERN.test(candidate)) {
    if (!candidate.toLowerCase().startsWith('https://')) {
      throw new RangeError('Website must use https://');
    }
  } else {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new RangeError('Website must be a valid https:// URL');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    !host.includes('.') ||
    host.startsWith('.') ||
    host.endsWith('.') ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    IPV4_PATTERN.test(host) ||
    host.includes('[')
  ) {
    throw new RangeError('Website must be a public https:// domain');
  }

  const normalized = parsed.toString();
  if (normalized.length > MAX_TOKEN_LINK_LENGTH) {
    throw new RangeError(`Website URL must be ${MAX_TOKEN_LINK_LENGTH} characters or fewer`);
  }
  return normalized;
}

/** Validates and normalizes all four optional token social metadata fields. */
export function normalizeTokenMetadataInput(input: TokenMetadataInput): NormalizedTokenMetadata {
  return {
    description: normalizeTokenDescription(input.description),
    xUrl: normalizeXUrl(input.xUrl),
    websiteUrl: normalizeWebsiteUrl(input.websiteUrl),
    telegramUrl: normalizeTelegramUrl(input.telegramUrl),
  };
}

/** Returns true when at least one metadata field is populated. */
export function hasAnyTokenMetadata(meta: NormalizedTokenMetadata | null | undefined): boolean {
  if (!meta) return false;
  return Boolean(meta.description || meta.xUrl || meta.websiteUrl || meta.telegramUrl);
}

/** Computes a deterministic `keccak256` commitment over canonical normalized token metadata. */
export function computeTokenMetadataHash(normalized: NormalizedTokenMetadata): Hex {
  const canonical = JSON.stringify({
    description: normalized.description,
    telegramUrl: normalized.telegramUrl,
    websiteUrl: normalized.websiteUrl,
    xUrl: normalized.xUrl,
  });
  return keccak256(stringToHex(canonical));
}

/** Builds canonical EIP-191 authorization message signed by `token.creator` for metadata updates. */
export function buildTokenMetadataMessage(input: TokenMetadataMessageInput): string {
  const tokenLower = getAddress(input.tokenAddress).toLowerCase();
  return `POUR:TOKEN_METADATA:${input.chainId}:${tokenLower}:${input.payloadHash.toLowerCase()}:${input.timestamp}`;
}
