import {
  AddressSchema,
  ArenaLeaderboardSchema,
  Bytes32Schema,
  Candle1mSchema,
  CanonicalStatsSchema,
  ClaimEventItemSchema,
  ClaimKindSchema,
  ClaimsResponseSchema,
  CtoApplicationPageSchema,
  CtoApplicationSchema,
  CtoApplicationStatusSchema,
  CtoSplitRecipientSchema,
  DecimalStringSchema,
  PendingCtoTakeoverSchema,
  TokenFilterSchema,
  TokenMetadataSchema,
  TokenSortSchema,
  TokenSummarySchema,
  UintStringSchema,
  UnclaimedXVaultSchema,
  createCursorPageSchema,
} from '@pour/shared';
import { z } from 'zod';

const HEX_DATA_SCHEMA = z.string().regex(/^0x[0-9a-fA-F]+$/, 'Expected 0x-prefixed hex data');

function isAllowedXAuthorizeUrl(value: string): boolean {
  if (!value.startsWith('https://x.com/') && !value.startsWith('https://twitter.com/')) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'x.com' || parsed.hostname === 'twitter.com') &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.port === ''
    );
  } catch {
    return false;
  }
}

export const TokenSwapItemSchema = z.object({
  id: z.string().min(1),
  blockNumber: z.number().int().nonnegative(),
  blockTimestamp: z.number().int().nonnegative(),
  txHash: Bytes32Schema,
  logIndex: z.number().int().nonnegative(),
  trader: AddressSchema,
  referrer: AddressSchema.nullable(),
  isBuy: z.boolean(),
  amountToken: UintStringSchema,
  amountQuote: UintStringSchema,
  priceQuote: DecimalStringSchema,
  priceUsd: DecimalStringSchema,
  volumeUsd: DecimalStringSchema,
  protocolFee: UintStringSchema,
  creatorFee: UintStringSchema,
  referrerFee: UintStringSchema,
  effectiveFeeBps: z.number().int().min(0).max(10_000),
});

export const TokenDividendItemSchema = z.object({
  id: z.string().min(1),
  blockNumber: z.number().int().nonnegative(),
  blockTimestamp: z.number().int().nonnegative(),
  quoteAsset: AddressSchema,
  rewardAsset: AddressSchema,
  quoteSpent: UintStringSchema,
  rewardReceived: UintStringSchema,
  amountUsd: DecimalStringSchema,
  viaFiller: z.boolean(),
  isEmergency: z.boolean(),
  txHash: Bytes32Schema,
});

export const TokenDetailSchema = z.object({
  token: TokenSummarySchema,
  metadata: TokenMetadataSchema.nullable().optional(),
  recentSwaps: z.array(TokenSwapItemSchema),
  recentConversions: z.array(TokenDividendItemSchema),
});

export const TokenCandlesSchema = z.object({
  token: TokenSummarySchema,
  candles: z.array(Candle1mSchema),
});

export const TokenPageSchema = createCursorPageSchema(TokenSummarySchema);
export const UnclaimedXVaultPageSchema = createCursorPageSchema(UnclaimedXVaultSchema);

export const SaltPoolStatsSchema = z.object({
  available: z.number().int().nonnegative(),
  reserved: z.number().int().nonnegative(),
  consumed: z.number().int().nonnegative(),
  suffix: z.literal('901d'),
});

export const OAuthStartResponseSchema = z.object({
  authorizeUrl: z
    .string()
    .url()
    .refine(
      isAllowedXAuthorizeUrl,
      'OAuth authorizeUrl must start with https://x.com/ or https://twitter.com/',
    ),
  state: z.string().min(1),
  expiresAt: z.number().int().nonnegative(),
});

export const ClaimAttestationResponseSchema = z.object({
  token: AddressSchema,
  quoteAsset: AddressSchema,
  handle: z.string().min(1),
  handleHash: Bytes32Schema,
  xUserId: UintStringSchema,
  recipient: AddressSchema,
  nonce: UintStringSchema,
  deadline: z.number().int().nonnegative(),
  signature: HEX_DATA_SCHEMA,
  typedData: z.object({
    domain: z.record(z.unknown()),
    types: z.record(z.unknown()),
    primaryType: z.literal('ClaimAttestation'),
    message: z.object({
      token: AddressSchema,
      handleHash: Bytes32Schema,
      xUserId: UintStringSchema,
      quoteAsset: AddressSchema,
      recipient: AddressSchema,
      nonce: UintStringSchema,
      deadline: UintStringSchema,
    }),
  }),
});

export const ReserveSaltResponseSchema = z.object({
  userSalt: Bytes32Schema,
  predictedAddress: AddressSchema,
  creator: AddressSchema,
  deadline: z.number().int().nonnegative(),
  signature: HEX_DATA_SCHEMA,
  typedData: z.object({
    domain: z.record(z.unknown()),
    types: z.record(z.unknown()),
    primaryType: z.literal('SaltReservation'),
    message: z.object({
      userSalt: Bytes32Schema,
      creator: AddressSchema,
      deadline: UintStringSchema,
    }),
  }),
});

export const UploadTokenImageResponseSchema = z.object({
  token: AddressSchema,
  imageUrl: z
    .string()
    .trim()
    .min(1)
    .refine((value) => !value.toLowerCase().startsWith('data:'), 'Inline data URIs are forbidden'),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  sha256: z.string().regex(/^[0-9a-fA-F]{64}$/),
  byteSize: z.number().int().positive(),
});

export const UpdateTokenMetadataResponseSchema = z.object({
  token: AddressSchema,
  metadata: TokenMetadataSchema,
});

export const CtoApplicationResponseSchema = z.object({
  application: CtoApplicationSchema,
});

export const ApiErrorPayloadSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
  }),
});

export {
  ArenaLeaderboardSchema,
  Candle1mSchema,
  CanonicalStatsSchema,
  ClaimEventItemSchema,
  ClaimKindSchema,
  ClaimsResponseSchema,
  CtoApplicationPageSchema,
  CtoApplicationSchema,
  CtoApplicationStatusSchema,
  CtoSplitRecipientSchema,
  PendingCtoTakeoverSchema,
  TokenFilterSchema,
  TokenMetadataSchema,
  TokenSortSchema,
  TokenSummarySchema,
  UnclaimedXVaultSchema,
};
export type {
  ArenaLeaderboard,
  CanonicalStats,
  Candle1m,
  ClaimEventItem,
  ClaimKind,
  ClaimsResponse,
  CtoApplication,
  CtoApplicationPage,
  CtoApplicationStatus,
  CtoSplitRecipient,
  PendingCtoTakeover,
  TokenFilter,
  TokenMetadata,
  TokenSort,
  TokenSummary,
  UnclaimedXVault,
} from '@pour/shared';

export type TokenSwapItem = z.infer<typeof TokenSwapItemSchema>;
export type TokenDividendItem = z.infer<typeof TokenDividendItemSchema>;
export type TokenDetail = z.infer<typeof TokenDetailSchema>;
export type TokenCandles = z.infer<typeof TokenCandlesSchema>;
export type TokenPage = z.infer<typeof TokenPageSchema>;
export type UnclaimedXVaultPage = z.infer<typeof UnclaimedXVaultPageSchema>;
export type SaltPoolStats = z.infer<typeof SaltPoolStatsSchema>;
export type OAuthStartResponse = z.infer<typeof OAuthStartResponseSchema>;
export type ClaimAttestationResponse = z.infer<typeof ClaimAttestationResponseSchema>;
export type ReserveSaltResponse = z.infer<typeof ReserveSaltResponseSchema>;
export type UploadTokenImageResponse = z.infer<typeof UploadTokenImageResponseSchema>;
export type UpdateTokenMetadataResponse = z.infer<typeof UpdateTokenMetadataResponseSchema>;
export type CtoApplicationResponse = z.infer<typeof CtoApplicationResponseSchema>;
