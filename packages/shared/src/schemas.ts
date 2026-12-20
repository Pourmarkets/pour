import { z } from 'zod';

export const AddressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'Invalid EVM address');
export const Bytes32Schema = z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'Invalid bytes32 hex');
export const UintStringSchema = z.string().regex(/^\d+$/, 'Expected unsigned integer string');
export const DecimalStringSchema = z.string().regex(/^\d+(?:\.\d+)?$/, 'Expected non-negative decimal string');

export const FreshnessStateSchema = z.enum(['live', 'syncing', 'delayed', 'stale']);

export const CanonicalStatsSchema = z.object({
  dailyPotUsd: DecimalStringSchema,
  dailyPotHype: UintStringSchema,
  totalUnclaimedXUsd: DecimalStringSchema,
  totalDividendsPaidUsd: DecimalStringSchema,
  totalPourBurned: DecimalStringSchema,
  totalLaunches: z.number().int().nonnegative(),
  totalVolume24hUsd: DecimalStringSchema,
  hypeUsdPrice: DecimalStringSchema.nullable().optional(),
  hypeUsdAsOf: z.number().int().nonnegative().nullable().optional(),
  quoteUsdPrices: z.record(AddressSchema, DecimalStringSchema).nullable().optional(),
  freshnessState: FreshnessStateSchema,
  indexedBlock: z.number().int().nonnegative(),
});

export const CursorStringSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_.:-]+$/, 'Invalid cursor format');

export const CursorPageQuerySchema = z.object({
  cursor: CursorStringSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(24),
});

export const CursorPageSchema = z.object({
  nextCursor: CursorStringSchema.nullable(),
  hasMore: z.boolean(),
  limit: z.number().int().min(1).max(100),
});

export function createCursorPageSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return CursorPageSchema.extend({
    items: z.array(itemSchema),
  });
}

export const TokenFilterSchema = z.enum([
  'all',
  'gold',
  'silver',
  'spacex',
  'nvda',
  'tsla',
  'khype',
  'kntq',
  'x-claimable',
  'cto',
]);

export const TokenSortSchema = z.enum(['trending', 'volume24h', 'newest', 'marketCap', 'dividends']);

export const CtoSplitRecipientSchema = z.object({
  account: AddressSchema,
  bps: z.number().int().positive().max(10_000),
});

export const PendingCtoTakeoverSchema = z.object({
  proposedLead: AddressSchema,
  executableAt: z.number().int().nonnegative(),
  proposedSplits: z.array(CtoSplitRecipientSchema),
});

export const CtoApplicationStatusSchema = z.enum([
  'pending',
  'proposed',
  'executed',
  'vetoed',
  'rejected',
  'superseded',
]);

export const CtoApplicationSchema = z.object({
  id: z.string().min(1),
  tokenAddress: AddressSchema,
  applicant: AddressSchema,
  status: CtoApplicationStatusSchema,
  reason: z.string(),
  proofUrl: z.string(),
  xUrl: z.string().nullable(),
  websiteUrl: z.string().nullable(),
  telegramUrl: z.string().nullable(),
  proposedSplits: z.array(CtoSplitRecipientSchema),
  creatorBalanceWei: UintStringSchema,
  applicantBalanceWei: UintStringSchema,
  creatorBalancePct: z.string(),
  applicantBalancePct: z.string(),
  reviewNote: z.string().nullable(),
  proposeTxHash: Bytes32Schema.nullable(),
  executeTxHash: Bytes32Schema.nullable(),
  executableAt: z.number().int().nonnegative().nullable(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export const CtoApplicationPageSchema = z.object({
  items: z.array(CtoApplicationSchema),
  nextCursor: z.string().nullable(),
});

export const TokenSummarySchema = z.object({
  address: AddressSchema,
  poolId: Bytes32Schema,
  name: z.string().min(1).max(64),
  symbol: z.string().min(1).max(16),
  creator: AddressSchema,
  quoteAsset: AddressSchema,
  vaultMode: z.number().int().min(0).max(5),
  dividendRewardAsset: AddressSchema,
  xHandleHash: Bytes32Schema,
  xHandle: z.string().nullable(),
  isCto: z.boolean(),
  ctoOriginAddress: AddressSchema.nullable(),
  totalFeeBps: z.number().int().min(40).max(500),
  feeLocked: z.boolean(),
  antiSniperEnabled: z.boolean(),
  launchedAt: z.number().int().nonnegative(),
  priceUsd: DecimalStringSchema,
  price24hRefUsd: DecimalStringSchema.nullable().optional(),
  marketCapUsd: DecimalStringSchema,
  volume24hUsd: DecimalStringSchema,
  totalDividendsUsd: DecimalStringSchema,
  imageUrl: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine((value) => !value.toLowerCase().startsWith('data:'), 'Inline data URIs are forbidden in summary payloads')
    .nullable(),
  deployment: z.string().min(1).max(32).optional(),
  pendingCto: PendingCtoTakeoverSchema.nullable().optional(),
  ctoVetoCooldownUntil: z.number().int().nonnegative().nullable().optional(),
});

export const Candle1mSchema = z.object({
  bucket: z.number().int().nonnegative(),
  open: DecimalStringSchema,
  high: DecimalStringSchema,
  low: DecimalStringSchema,
  close: DecimalStringSchema,
  volumeQuote: DecimalStringSchema,
  volumeUsd: DecimalStringSchema,
  trades: z.number().int().nonnegative(),
});

export const ArenaTokenEntrySchema = z.object({
  token: AddressSchema,
  symbol: z.string().min(1).max(16),
  feesHype: UintStringSchema,
  uniqueBuyers: z.number().int().nonnegative(),
  isCtoBoost: z.boolean(),
  score: UintStringSchema,
  projectedBuybackHype: UintStringSchema,
});

export const ArenaReferrerEntrySchema = z.object({
  rank: z.number().int().min(0).max(4),
  referrer: AddressSchema,
  feesHype: UintStringSchema,
  uniqueUsers: z.number().int().nonnegative(),
  score: UintStringSchema,
  projectedPrizeHype: UintStringSchema,
});

export const ArenaLeaderboardSchema = z.object({
  epoch: z.number().int().nonnegative(),
  epochEnd: z.number().int().nonnegative(),
  challengeWindowEnd: z.number().int().nonnegative(),
  potHype: UintStringSchema,
  potUsd: DecimalStringSchema,
  finalized: z.boolean(),
  leadingToken: AddressSchema.nullable(),
  leadingTokenScore: UintStringSchema,
  tokens: z.array(ArenaTokenEntrySchema),
  referrers: z.array(ArenaReferrerEntrySchema),
});

export const UnclaimedXVaultSchema = z.object({
  deployment: z.string().min(1).max(32).optional(),
  handleHash: Bytes32Schema,
  xHandle: z.string().nullable(),
  boundWallet: AddressSchema.nullable(),
  boundXUserId: UintStringSchema.nullable(),
  token: AddressSchema,
  tokenSymbol: z.string().min(1).max(16),
  quoteAsset: AddressSchema,
  unclaimedAmount: UintStringSchema,
  unclaimedUsd: DecimalStringSchema,
  firstAccruedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  expired: z.boolean(),
});

export const ClaimKindSchema = z.enum(['dividend', 'social', 'referral', 'arena', 'team']);

export const ClaimEventItemSchema = z.object({
  id: z.string().min(1),
  deployment: z.string().min(1).max(32).optional(),
  kind: ClaimKindSchema,
  account: AddressSchema,
  token: AddressSchema.nullable(),
  asset: AddressSchema,
  amount: UintStringSchema,
  blockNumber: z.number().int().nonnegative(),
  blockTimestamp: z.number().int().nonnegative(),
  txHash: Bytes32Schema,
});

const SafeHttpsLinkSchema = z
  .string()
  .max(256)
  .refine((value) => value.startsWith('https://'), 'Metadata links must use https://');

export const TokenMetadataSchema = z.object({
  description: z.string().max(280).nullable(),
  xUrl: SafeHttpsLinkSchema.nullable(),
  websiteUrl: SafeHttpsLinkSchema.nullable(),
  telegramUrl: SafeHttpsLinkSchema.nullable(),
  updatedAt: z.number().int().nonnegative(),
});

export const ClaimsResponseSchema = z.object({
  items: z.array(ClaimEventItemSchema),
});

export const DeploymentHealthSchema = z.object({
  ok: z.boolean(),
  freshnessState: FreshnessStateSchema,
  indexedBlock: z.number().int().nonnegative(),
  headBlock: z.number().int().nonnegative(),
});

export type FreshnessState = z.infer<typeof FreshnessStateSchema>;
export type CanonicalStats = z.infer<typeof CanonicalStatsSchema>;
export type CursorPageQuery = z.infer<typeof CursorPageQuerySchema>;
export type CursorPage = z.infer<typeof CursorPageSchema>;
export type TokenFilter = z.infer<typeof TokenFilterSchema>;
export type TokenSort = z.infer<typeof TokenSortSchema>;
export type TokenSummary = z.infer<typeof TokenSummarySchema>;
export type Candle1m = z.infer<typeof Candle1mSchema>;
export type ArenaTokenEntry = z.infer<typeof ArenaTokenEntrySchema>;
export type ArenaReferrerEntry = z.infer<typeof ArenaReferrerEntrySchema>;
export type ArenaLeaderboard = z.infer<typeof ArenaLeaderboardSchema>;
export type UnclaimedXVault = z.infer<typeof UnclaimedXVaultSchema>;
export type ClaimKind = z.infer<typeof ClaimKindSchema>;
export type ClaimEventItem = z.infer<typeof ClaimEventItemSchema>;
export type ClaimsResponse = z.infer<typeof ClaimsResponseSchema>;
export type DeploymentHealth = z.infer<typeof DeploymentHealthSchema>;
export type TokenMetadata = z.infer<typeof TokenMetadataSchema>;
export type CtoSplitRecipient = z.infer<typeof CtoSplitRecipientSchema>;
export type PendingCtoTakeover = z.infer<typeof PendingCtoTakeoverSchema>;
export type CtoApplicationStatus = z.infer<typeof CtoApplicationStatusSchema>;
export type CtoApplication = z.infer<typeof CtoApplicationSchema>;
export type CtoApplicationPage = z.infer<typeof CtoApplicationPageSchema>;
