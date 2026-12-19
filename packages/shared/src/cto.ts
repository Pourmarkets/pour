import { type Address, type Hex, getAddress, isAddress, keccak256, toHex, zeroAddress } from 'viem';
import { normalizeTelegramUrl, normalizeWebsiteUrl, normalizeXUrl } from './metadata.js';

export const CTO_MIN_TOKEN_AGE_SECONDS = 604_800;
export const CTO_TAKEOVER_TIMELOCK_SECONDS = 172_800;
export const CTO_VETO_COOLDOWN_SECONDS = 1_209_600;
export const CTO_MIN_APPLICANT_BALANCE_WEI = 1_000_000n * 10n ** 18n;
export const CTO_TOKEN_TOTAL_SUPPLY_WEI = 1_000_000_000n * 10n ** 18n;
export const CTO_MAX_ACTIVE_PROPOSALS = 3;
export const CTO_MIN_REASON_LENGTH = 50;
export const CTO_MAX_REASON_LENGTH = 1000;
export const CTO_MAX_PROOF_URL_LENGTH = 500;
export const CTO_MAX_TEAM_SPLITS = 5;
export const CTO_BPS_DENOMINATOR = 10_000;

export interface CtoTeamSplitInput {
  readonly account: string;
  readonly bps: number;
}

export interface CtoApplicationInput {
  readonly reason: string;
  readonly proofUrl: string;
  readonly xUrl?: string | null;
  readonly websiteUrl?: string | null;
  readonly telegramUrl?: string | null;
  readonly proposedTeamSplits?: readonly CtoTeamSplitInput[];
}

export interface NormalizedCtoApplication {
  readonly reason: string;
  readonly proofUrl: string;
  readonly xUrl: string | null;
  readonly websiteUrl: string | null;
  readonly telegramUrl: string | null;
  readonly proposedTeamSplits: Array<{ account: Address; bps: number }>;
}

const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function normalizeReason(raw: string): string {
  if (typeof raw !== 'string') {
    throw new RangeError('CTO takeover reason is required');
  }
  let clean = '';
  const unified = raw.replace(/\r\n?/g, '\n');
  for (let i = 0; i < unified.length; i += 1) {
    const code = unified.charCodeAt(i);
    if (code === 0x0a || (code >= 0x20 && code !== 0x7f)) {
      clean += unified[i];
    }
  }
  const normalized = clean.replace(/\n{3,}/g, '\n\n').trim();
  if (normalized.length < CTO_MIN_REASON_LENGTH) {
    throw new RangeError(`CTO reason must be at least ${CTO_MIN_REASON_LENGTH} characters`);
  }
  if (normalized.length > CTO_MAX_REASON_LENGTH) {
    throw new RangeError(`CTO reason must be ${CTO_MAX_REASON_LENGTH} characters or fewer`);
  }
  return normalized;
}

function normalizeProofUrl(raw: string): string {
  if (typeof raw !== 'string') {
    throw new RangeError('Proof URL is required');
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new RangeError('Proof URL is required');
  }
  if (/\s/.test(trimmed) || !trimmed.toLowerCase().startsWith('https://')) {
    throw new RangeError('Proof URL must use https://');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new RangeError('Proof URL must be a valid https:// URL');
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
    throw new RangeError('Proof URL must point to a public https:// domain');
  }

  const normalized = parsed.toString();
  if (normalized.length > CTO_MAX_PROOF_URL_LENGTH) {
    throw new RangeError(`Proof URL must be ${CTO_MAX_PROOF_URL_LENGTH} characters or fewer`);
  }
  return normalized;
}

function normalizeTeamSplits(
  rawSplits: readonly CtoTeamSplitInput[] | undefined,
  vaultMode: number,
): Array<{ account: Address; bps: number }> {
  if (vaultMode === 5) {
    throw new RangeError('POUR_SPLIT pools do not support CTO takeovers');
  }
  if (!Number.isInteger(vaultMode) || vaultMode < 0 || vaultMode > 4) {
    throw new RangeError(`Unsupported vault mode for CTO takeover: ${vaultMode}`);
  }

  const splits = rawSplits ?? [];
  if (vaultMode !== 4) {
    if (splits.length > 0) {
      throw new RangeError('Team splits are only allowed for TEAM_CTO_SPLIT (mode 4) pools');
    }
    return [];
  }

  if (splits.length === 0 || splits.length > CTO_MAX_TEAM_SPLITS) {
    throw new RangeError(`TEAM_CTO_SPLIT requires between 1 and ${CTO_MAX_TEAM_SPLITS} recipients`);
  }

  const seen = new Set<string>();
  const normalized: Array<{ account: Address; bps: number }> = [];
  let totalBps = 0;

  for (let i = 0; i < splits.length; i += 1) {
    const entry = splits[i]!;
    const rawAccount = typeof entry.account === 'string' ? entry.account.trim() : '';
    if (!isAddress(rawAccount)) {
      throw new RangeError(`Split recipient #${i + 1} must be a valid EVM address`);
    }
    const account = getAddress(rawAccount);
    if (account === zeroAddress) {
      throw new RangeError(`Split recipient #${i + 1} cannot be the zero address`);
    }
    const lower = account.toLowerCase();
    if (seen.has(lower)) {
      throw new RangeError(`Split recipient #${i + 1} is a duplicate address`);
    }
    seen.add(lower);

    if (!Number.isInteger(entry.bps) || entry.bps <= 0 || entry.bps > CTO_BPS_DENOMINATOR) {
      throw new RangeError(`Split recipient #${i + 1} bps must be an integer between 1 and ${CTO_BPS_DENOMINATOR}`);
    }
    totalBps += entry.bps;
    normalized.push({ account, bps: entry.bps });
  }

  if (totalBps !== CTO_BPS_DENOMINATOR) {
    throw new RangeError(`Team splits must sum to ${CTO_BPS_DENOMINATOR} bps`);
  }

  return normalized;
}

/** Validates and canonically normalizes a native CTO takeover application payload. */
export function normalizeCtoApplicationInput(
  input: CtoApplicationInput,
  vaultMode: number,
): NormalizedCtoApplication {
  const proposedTeamSplits = normalizeTeamSplits(input.proposedTeamSplits, vaultMode);
  const reason = normalizeReason(input.reason);
  const proofUrl = normalizeProofUrl(input.proofUrl);
  const xUrl = normalizeXUrl(input.xUrl);
  const websiteUrl = normalizeWebsiteUrl(input.websiteUrl);
  const telegramUrl = normalizeTelegramUrl(input.telegramUrl);

  if (!xUrl && !telegramUrl) {
    throw new RangeError('At least one of X URL or Telegram URL is required');
  }

  return {
    reason,
    proofUrl,
    xUrl,
    websiteUrl,
    telegramUrl,
    proposedTeamSplits,
  };
}

/** Computes a deterministic `keccak256` commitment over canonical normalized CTO application fields. */
export function computeCtoApplicationHash(normalized: NormalizedCtoApplication): Hex {
  const canonical = JSON.stringify({
    proofUrl: normalized.proofUrl,
    proposedTeamSplits: normalized.proposedTeamSplits.map((split) => ({
      account: getAddress(split.account),
      bps: split.bps,
    })),
    reason: normalized.reason,
    telegramUrl: normalized.telegramUrl,
    websiteUrl: normalized.websiteUrl,
    xUrl: normalized.xUrl,
  });
  return keccak256(toHex(canonical));
}

/** Builds the canonical EIP-191 message signed by an eligible holder submitting a CTO application. */
export function buildCtoApplicationMessage(params: {
  chainId: number;
  tokenAddress: string;
  applicant: string;
  payloadHash: Hex;
  timestamp: number;
}): string {
  const tokenLower = getAddress(params.tokenAddress).toLowerCase();
  const applicantLower = getAddress(params.applicant).toLowerCase();
  return `POUR:CTO_APPLICATION:${params.chainId}:${tokenLower}:${applicantLower}:${params.payloadHash.toLowerCase()}:${params.timestamp}`;
}

/** Builds the canonical EIP-191 message signed by governance when rejecting a CTO application. */
export function buildCtoReviewMessage(params: {
  chainId: number;
  applicationId: string;
  action: 'reject';
  noteHash: Hex;
  timestamp: number;
}): string {
  return `POUR:CTO_REVIEW:${params.chainId}:${params.applicationId}:${params.action}:${params.noteHash.toLowerCase()}:${params.timestamp}`;
}

/** Computes a deterministic `keccak256` commitment over a trimmed CTO review note. */
export function computeCtoNoteHash(note: string): Hex {
  return keccak256(toHex(note.trim()));
}

/** Formats a wei token balance as a deterministic 2-decimal percentage of total supply (floored to bps). */
export function formatSupplySharePct(
  balanceWei: bigint | string,
  totalSupplyWei: bigint = CTO_TOKEN_TOTAL_SUPPLY_WEI,
): string {
  const balance = typeof balanceWei === 'string' ? BigInt(balanceWei) : balanceWei;
  if (balance < 0n || totalSupplyWei <= 0n) {
    throw new RangeError('Token balance must be non-negative and total supply must be positive');
  }
  const scaledBps = (balance * 10_000n) / totalSupplyWei;
  const whole = scaledBps / 100n;
  const frac = (scaledBps % 100n).toString().padStart(2, '0');
  return `${whole}.${frac}%`;
}
