import {
  ALLOWED_FEE_TIERS,
  BPS_DENOMINATOR,
  DEAD_ADDRESS,
  DEFAULT_VANITY_MASK,
  DEFAULT_VANITY_SUFFIX,
  ELYSIUM_ADDRESSES,
  HARD_ASSET_CATALOG,
  POUR_SPLIT_BURN_BPS,
  POUR_SPLIT_DIVIDEND_BPS,
  POUR_SPLIT_MARKETING_BPS,
  POUR_SPLIT_TREASURY_BPS,
  PROTOCOL_FEE_BPS,
  computeFeeSplits,
  hashXHandle,
  mineVanitySalt,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  getAddress,
  isAddress,
  zeroAddress,
  zeroHash,
} from 'viem';
import { PREVIEW_GOLD_ADDRESS, PREVIEW_SILVER_ADDRESS } from './previewData';

export const EXPLORER_BASE = 'https://explorer.elysium.kinetiq.xyz';
export const MAX_TOKEN_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_TEAM_SPLITS = 5;

export type VaultModeId = 0 | 1 | 2 | 3 | 4 | 5;
export type LaunchFeeTier = 100 | 200 | 300 | 500;
export type AllowedImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp';

export const LAUNCH_FEE_TIERS: readonly LaunchFeeTier[] = ALLOWED_FEE_TIERS.map(
  (tier) => Number(tier) as LaunchFeeTier,
);

export const PREVIEW_LAUNCH_FACTORY: Address = getAddress(
  '0x4444000000000000000000000000000000000001',
);
export const PREVIEW_MEME_TOKEN_IMPL: Address = getAddress(
  '0x3333000000000000000000000000000000000001',
);
export const PREVIEW_CREATOR_ADDRESS: Address = getAddress(
  '0x8888000000000000000000000000000000000001',
);

export interface HardAssetOption {
  readonly symbol: string;
  readonly name: string;
  readonly address: Address;
  readonly decimals: number;
  readonly category: 'native' | 'crypto' | 'metal' | 'preipo' | 'equity';
  readonly accentColor: `#${string}`;
  readonly isPreviewBullion: boolean;
}

export const HARD_ASSET_LAUNCH_OPTIONS: readonly HardAssetOption[] = [
  {
    symbol: 'GOLD',
    name: 'Tokenized Gold Bullion',
    address: PREVIEW_GOLD_ADDRESS,
    decimals: 18,
    category: 'metal',
    accentColor: '#D97706',
    isPreviewBullion: true,
  },
  {
    symbol: 'SILVER',
    name: 'Tokenized Silver Bullion',
    address: PREVIEW_SILVER_ADDRESS,
    decimals: 18,
    category: 'metal',
    accentColor: '#64748B',
    isPreviewBullion: true,
  },
  ...HARD_ASSET_CATALOG.filter((asset) => asset.dividendDefault).map((asset) => ({
    symbol: asset.symbol,
    name: asset.name,
    address: getAddress(asset.address),
    decimals: asset.decimals,
    category: asset.category,
    accentColor: asset.accentColor,
    isPreviewBullion: false,
  })),
];

export const DIRECT_QUOTE_OPTIONS = HARD_ASSET_CATALOG.filter(
  (asset) => asset.directQuoteDefault,
);

const PREVIEW_BULLION_ADDRESS_SET = new Set<string>([
  PREVIEW_GOLD_ADDRESS.toLowerCase(),
  PREVIEW_SILVER_ADDRESS.toLowerCase(),
]);

/** Returns true when `assetAddress` is a preview-only GOLD/SILVER sentinel (`0x9000...0001`/`0x9000...0002`). */
export function isPreviewBullionAsset(assetAddress: string): boolean {
  return PREVIEW_BULLION_ADDRESS_SET.has(assetAddress.trim().toLowerCase());
}

export interface LaunchFeeBreakdown {
  readonly totalFeeBps: number;
  readonly protocolBps: number;
  readonly creatorBps: number;
  readonly pourBuybackBps: number;
  readonly referralBps: number;
  readonly treasuryBps: number;
  readonly arenaBps: number;
}

/** Computes exact Solidity-parity fee split breakdown in basis points via `@pour/shared` `computeFeeSplits`. */
export function computeLaunchFeeBreakdown(
  totalFeeBps: number,
  isNativeHype: boolean,
): LaunchFeeBreakdown {
  const safeBase = BigInt(Math.max(Number(PROTOCOL_FEE_BPS), Math.round(totalFeeBps)));
  const splits = computeFeeSplits({
    totalFee: safeBase,
    effectiveFeeBps: safeBase,
    baseFeeBps: safeBase,
    isNativeHype,
    hasReferrer: true,
  });

  return {
    totalFeeBps: Number(safeBase),
    protocolBps: Number(splits.protocolFee),
    creatorBps: Number(splits.creatorFee),
    pourBuybackBps: Number(splits.pourCut),
    referralBps: Number(splits.actualRefCut),
    treasuryBps: Number(splits.treasuryCut),
    arenaBps: Number(splits.arenaTotal),
  };
}

export interface TeamSplitRowInput {
  readonly account: string;
  readonly bps: string;
}

export interface NormalizedTeamSplit {
  readonly account: Address;
  readonly bps: number;
}

export interface TeamSplitValidationResult {
  readonly valid: boolean;
  readonly totalBps: number;
  readonly error: string | null;
  readonly normalizedSplits: readonly NormalizedTeamSplit[];
}

function formatSplitPercent(bps: number): string {
  return (bps / 100).toFixed(2).replace(/\.?0+$/, '');
}

/** Validates 1..5 team/CTO split rows against Solidity `LaunchFactory` (`sum === 10,000 bps` / 100%, non-zero accounts). */
export function validateTeamSplits(
  rows: readonly TeamSplitRowInput[],
): TeamSplitValidationResult {
  if (rows.length === 0 || rows.length > MAX_TEAM_SPLITS) {
    return {
      valid: false,
      totalBps: 0,
      error: `Provide between 1 and ${MAX_TEAM_SPLITS} recipient wallets.`,
      normalizedSplits: [],
    };
  }

  let totalBps = 0;
  const normalizedSplits: NormalizedTeamSplit[] = [];
  const seenAccounts = new Set<string>();

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const rawAccount = row.account.trim();
    if (!isAddress(rawAccount)) {
      return {
        valid: false,
        totalBps,
        error: `Recipient #${i + 1} needs a valid 0x wallet address.`,
        normalizedSplits: [],
      };
    }
    const account = getAddress(rawAccount);
    if (account === zeroAddress) {
      return {
        valid: false,
        totalBps,
        error: `Recipient #${i + 1} cannot be the zero address.`,
        normalizedSplits: [],
      };
    }
    const lower = account.toLowerCase();
    if (seenAccounts.has(lower)) {
      return {
        valid: false,
        totalBps,
        error: `Recipient #${i + 1} duplicates an earlier wallet address.`,
        normalizedSplits: [],
      };
    }
    seenAccounts.add(lower);

    const parsedBps = Number(row.bps.trim());
    if (!Number.isInteger(parsedBps) || parsedBps <= 0 || parsedBps > Number(BPS_DENOMINATOR)) {
      return {
        valid: false,
        totalBps,
        error: `Recipient #${i + 1} share must be between 0.01% and 100%.`,
        normalizedSplits: [],
      };
    }

    totalBps += parsedBps;
    normalizedSplits.push({ account, bps: parsedBps });
  }

  if (totalBps !== Number(BPS_DENOMINATOR)) {
    return {
      valid: false,
      totalBps,
      error: `Team shares must total 100% (currently ${formatSplitPercent(totalBps)}%).`,
      normalizedSplits: [],
    };
  }

  return {
    valid: true,
    totalBps,
    error: null,
    normalizedSplits,
  };
}

/** Validates the two immutable Marketing (15%) and Treasury (15%) wallets for `VaultMode.POUR_SPLIT` (50/20/15/15). */
export function validatePourSplitWallets(
  marketingWallet: string,
  treasuryWallet: string,
): TeamSplitValidationResult {
  const fixedTotalBps = Number(
    POUR_SPLIT_BURN_BPS +
      POUR_SPLIT_DIVIDEND_BPS +
      POUR_SPLIT_MARKETING_BPS +
      POUR_SPLIT_TREASURY_BPS,
  );
  const rawMarketing = marketingWallet.trim();
  const rawTreasury = treasuryWallet.trim();

  if (!isAddress(rawMarketing)) {
    return {
      valid: false,
      totalBps: fixedTotalBps,
      error: 'Marketing wallet needs a valid 0x address.',
      normalizedSplits: [],
    };
  }
  const marketing = getAddress(rawMarketing);
  if (marketing === zeroAddress) {
    return {
      valid: false,
      totalBps: fixedTotalBps,
      error: 'Marketing wallet cannot be the zero address.',
      normalizedSplits: [],
    };
  }

  if (!isAddress(rawTreasury)) {
    return {
      valid: false,
      totalBps: fixedTotalBps,
      error: 'Treasury wallet needs a valid 0x address.',
      normalizedSplits: [],
    };
  }
  const treasury = getAddress(rawTreasury);
  if (treasury === zeroAddress) {
    return {
      valid: false,
      totalBps: fixedTotalBps,
      error: 'Treasury wallet cannot be the zero address.',
      normalizedSplits: [],
    };
  }

  return {
    valid: fixedTotalBps === Number(BPS_DENOMINATOR),
    totalBps: fixedTotalBps,
    error: null,
    normalizedSplits: [
      { account: marketing, bps: Number(POUR_SPLIT_MARKETING_BPS) },
      { account: treasury, bps: Number(POUR_SPLIT_TREASURY_BPS) },
    ],
  };
}

export interface SaltPreviewInput {
  readonly creator?: Address | string | null;
  readonly launchFactory?: Address | null;
  readonly memeTokenImpl?: Address | null;
  readonly startNonce?: bigint;
}

export interface SaltPreviewResult {
  readonly userSalt: Hex;
  readonly effectiveSalt: Hex;
  readonly predictedAddress: Address;
  readonly iterations: number;
  readonly isPreview: boolean;
}

/** Deterministically mines a local creator-bound `0x...901d` EIP-1167 salt via `@pour/shared` `mineVanitySalt`. */
export function createSaltPreview(input: SaltPreviewInput = {}): SaltPreviewResult {
  const hasLiveFactory =
    Boolean(input.launchFactory) &&
    input.launchFactory !== zeroAddress &&
    Boolean(input.memeTokenImpl) &&
    input.memeTokenImpl !== zeroAddress;

  const deployer = hasLiveFactory ? getAddress(input.launchFactory!) : PREVIEW_LAUNCH_FACTORY;
  const implementation = hasLiveFactory
    ? getAddress(input.memeTokenImpl!)
    : PREVIEW_MEME_TOKEN_IMPL;

  const rawCreator = input.creator && isAddress(input.creator) ? getAddress(input.creator) : zeroAddress;
  const creator = rawCreator === zeroAddress ? PREVIEW_CREATOR_ADDRESS : rawCreator;

  const mined = mineVanitySalt({
    implementation,
    deployer,
    creator,
    suffix: DEFAULT_VANITY_SUFFIX,
    mask: DEFAULT_VANITY_MASK,
    startNonce: input.startNonce ?? 0n,
  });

  return {
    ...mined,
    isPreview: !hasLiveFactory || rawCreator === zeroAddress,
  };
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const XSS_POLYGLOT_PATTERN =
  /<(?:svg|script|html|iframe|object|embed|foreignobject)\b|<!doctype\b|<\?xml\b/i;

function readUint32BE(buf: Uint8Array, offset: number): number {
  return (
    (((buf[offset] ?? 0) << 24) |
      ((buf[offset + 1] ?? 0) << 16) |
      ((buf[offset + 2] ?? 0) << 8) |
      (buf[offset + 3] ?? 0)) >>>
    0
  );
}

function readUint32LE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] ?? 0) |
      ((buf[offset + 1] ?? 0) << 8) |
      ((buf[offset + 2] ?? 0) << 16) |
      ((buf[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function readAscii(buf: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i += 1) {
    out += String.fromCharCode(buf[i] ?? 0);
  }
  return out;
}

function isPngBytes(buf: Uint8Array): boolean {
  if (buf.length < 33) return false;
  for (let i = 0; i < PNG_MAGIC.length; i += 1) {
    if (buf[i] !== PNG_MAGIC[i]) return false;
  }
  if (readUint32BE(buf, 8) !== 13) return false;
  if (readAscii(buf, 12, 16) !== 'IHDR') return false;
  return readUint32BE(buf, 16) > 0 && readUint32BE(buf, 20) > 0;
}

function isJpegBytes(buf: Uint8Array): boolean {
  if (buf.length < 16) return false;
  if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff || (buf[3] ?? 0) < 0xc0) {
    return false;
  }
  return buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9;
}

function isWebpBytes(buf: Uint8Array): boolean {
  if (buf.length < 20) return false;
  if (readAscii(buf, 0, 4) !== 'RIFF') return false;
  const riffSize = readUint32LE(buf, 4);
  if (riffSize < 12 || riffSize > buf.length - 8) return false;
  if (readAscii(buf, 8, 12) !== 'WEBP') return false;
  const chunk = readAscii(buf, 12, 16);
  return chunk === 'VP8 ' || chunk === 'VP8L' || chunk === 'VP8X';
}

export interface ImageValidationResult {
  readonly valid: boolean;
  readonly mimeType: AllowedImageMimeType | null;
  readonly byteSize: number;
  readonly error: string | null;
}

/** Validates raw token icon bytes as PNG, JPEG, or WebP (`<= 2 MB`), rejecting polyglot markup. */
export function validateTokenImageBuffer(
  bytes: Uint8Array,
  declaredMimeType?: string,
): ImageValidationResult {
  if (bytes.length === 0) {
    return {
      valid: false,
      mimeType: null,
      byteSize: 0,
      error: 'Selected image file is empty.',
    };
  }
  if (bytes.length > MAX_TOKEN_IMAGE_BYTES) {
    return {
      valid: false,
      mimeType: null,
      byteSize: bytes.length,
      error: 'Token image must be 2 MB or smaller.',
    };
  }

  let detected: AllowedImageMimeType | null = null;
  if (isPngBytes(bytes)) {
    detected = 'image/png';
  } else if (isJpegBytes(bytes)) {
    detected = 'image/jpeg';
  } else if (isWebpBytes(bytes)) {
    detected = 'image/webp';
  }

  if (detected === null) {
    if (
      declaredMimeType &&
      !['image/png', 'image/jpeg', 'image/webp'].includes(declaredMimeType)
    ) {
      return {
        valid: false,
        mimeType: null,
        byteSize: bytes.length,
        error: 'Only PNG, JPEG, and WebP images are supported.',
      };
    }
    return {
      valid: false,
      mimeType: null,
      byteSize: bytes.length,
      error: 'File content is not a valid PNG, JPEG, or WebP image.',
    };
  }

  const latin1 =
    typeof TextDecoder !== 'undefined'
      ? new TextDecoder('latin1').decode(bytes)
      : Array.from(bytes, (b) => String.fromCharCode(b)).join('');
  if (XSS_POLYGLOT_PATTERN.test(latin1)) {
    return {
      valid: false,
      mimeType: null,
      byteSize: bytes.length,
      error: 'Image contains unsupported embedded script or markup tags.',
    };
  }

  return {
    valid: true,
    mimeType: detected,
    byteSize: bytes.length,
    error: null,
  };
}

/** Computes lowercase hex SHA-256 digest of binary token image bytes using Web Crypto. */
export async function computeImageSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** Builds canonical EIP-191 image upload message matching `services/api/src/images.ts` verbatim. */
export function buildImageUploadMessage(input: {
  readonly chainId: number;
  readonly tokenAddress: Address;
  readonly sha256: string;
  readonly timestamp: number;
}): string {
  const tokenLower = getAddress(input.tokenAddress).toLowerCase();
  return `POUR:IMAGE_UPLOAD:${input.chainId}:${tokenLower}:${input.sha256.toLowerCase()}:${input.timestamp}`;
}

export interface BuildLaunchArgsInput {
  readonly name: string;
  readonly symbol: string;
  readonly quoteAsset: Address;
  readonly totalFeeBps: LaunchFeeTier;
  readonly antiSniperEnabled: boolean;
  readonly vaultMode: VaultModeId;
  readonly dividendRewardAsset: Address;
  readonly xHandle: string;
  readonly teamSplits: readonly NormalizedTeamSplit[];
  readonly ctoOriginAddress: Address | null;
  readonly userSalt: Hex;
  readonly saltSig: Hex;
  readonly saltDeadline: bigint;
  readonly devBuyQuoteWei: bigint;
  readonly minDevTokensOut: bigint;
  readonly contractsConfigured?: boolean;
}

export interface BuiltLaunchContractCall {
  readonly params: {
    readonly name: string;
    readonly symbol: string;
    readonly quoteAsset: Address;
    readonly totalFeeBps: number;
    readonly antiSniperEnabled: boolean;
    readonly vaultMode: number;
    readonly dividendRewardAsset: Address;
    readonly xHandleHash: Hex;
    readonly teamSplits: readonly NormalizedTeamSplit[];
    readonly ctoOriginAddress: Address;
    readonly userSalt: Hex;
    readonly saltSig: Hex;
    readonly saltDeadline: bigint;
    readonly devBuyQuote: bigint;
    readonly minDevTokensOut: bigint;
  };
  readonly value: bigint;
}

/** Builds exact `LaunchFactory.launch(p)` arguments and `msg.value` matching Solidity 1:1. */
export function buildLaunchContractArgs(input: BuildLaunchArgsInput): BuiltLaunchContractCall {
  const name = input.name.trim();
  const symbol = input.symbol.trim().toUpperCase();
  if (name.length === 0 || name.length > 64) {
    throw new RangeError('Token name must be 1 to 64 characters');
  }
  if (symbol.length === 0 || symbol.length > 16) {
    throw new RangeError('Token symbol must be 1 to 16 characters');
  }

  const quoteAsset = getAddress(input.quoteAsset);
  const usesDividends = input.vaultMode === 0 || input.vaultMode === 2 || input.vaultMode === 5;
  const usesXEscrow = input.vaultMode === 1 || input.vaultMode === 2;
  const usesTeamSplits = input.vaultMode === 4 || input.vaultMode === 5;

  const dividendRewardAsset =
    input.vaultMode === 5
      ? zeroAddress
      : usesDividends
        ? getAddress(input.dividendRewardAsset)
        : zeroAddress;
  if (
    usesDividends &&
    input.contractsConfigured !== false &&
    isPreviewBullionAsset(dividendRewardAsset)
  ) {
    throw new RangeError('Preview GOLD/SILVER sentinels are not supported on live contracts');
  }
  if (
    usesDividends &&
    ((quoteAsset === zeroAddress && dividendRewardAsset === getAddress(ELYSIUM_ADDRESSES.WHYPE)) ||
      (quoteAsset === getAddress(ELYSIUM_ADDRESSES.WHYPE) && dividendRewardAsset === zeroAddress))
  ) {
    throw new RangeError('Wrapped HYPE cannot pair with native HYPE as dividend asset');
  }

  if (input.vaultMode === 5) {
    const [marketing, treasury] = input.teamSplits;
    if (
      input.teamSplits.length !== 2 ||
      !marketing ||
      !treasury ||
      marketing.account === zeroAddress ||
      treasury.account === zeroAddress ||
      marketing.bps !== Number(POUR_SPLIT_MARKETING_BPS) ||
      treasury.bps !== Number(POUR_SPLIT_TREASURY_BPS)
    ) {
      throw new RangeError('POUR Split requires valid Marketing (15%) and Treasury (15%) wallets');
    }
  }

  const xHandleHash = usesXEscrow ? hashXHandle(input.xHandle) : zeroHash;
  const teamSplits = usesTeamSplits ? input.teamSplits : [];
  const ctoOriginAddress = input.ctoOriginAddress ? getAddress(input.ctoOriginAddress) : zeroAddress;

  const devBuyQuote = input.devBuyQuoteWei > 0n ? input.devBuyQuoteWei : 0n;
  const minDevTokensOut =
    devBuyQuote > 0n ? (input.minDevTokensOut > 0n ? input.minDevTokensOut : 1n) : 0n;
  const value = quoteAsset === zeroAddress ? devBuyQuote : 0n;

  return {
    params: {
      name,
      symbol,
      quoteAsset,
      totalFeeBps: input.totalFeeBps,
      antiSniperEnabled: input.antiSniperEnabled,
      vaultMode: input.vaultMode,
      dividendRewardAsset,
      xHandleHash,
      teamSplits,
      ctoOriginAddress,
      userSalt: input.userSalt,
      saltSig: input.saltSig,
      saltDeadline: input.saltSig !== '0x' && input.saltSig.length > 2 ? input.saltDeadline : 0n,
      devBuyQuote,
      minDevTokensOut,
    },
    value,
  };
}

export const BURN_VAULT_ADDRESS = DEAD_ADDRESS;
