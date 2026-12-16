import {
  type ArenaLeaderboard,
  type ArenaReferrerEntry,
  type ArenaTokenEntry,
  ArenaLeaderboardSchema,
  CHALLENGE_WINDOW,
  type CanonicalStats,
  CanonicalStatsSchema,
  type Candle1m,
  Candle1mSchema,
  ELYSIUM_ADDRESSES,
  EPOCH_DURATION,
  HARD_ASSET_CATALOG,
  type TokenFilter,
  type TokenSort,
  type TokenSummary,
  TokenSummarySchema,
  type UnclaimedXVault,
  UnclaimedXVaultSchema,
  computeArenaPayouts,
  computeReferrerScore,
  computeTokenScore,
  hashXHandle,
} from '@pour/shared';
import { type Address, type Hex, getAddress, zeroAddress, zeroHash } from 'viem';
import {
  type SaltPoolStats,
  SaltPoolStatsSchema,
  type TokenCandles,
  TokenCandlesSchema,
  type TokenDetail,
  TokenDetailSchema,
  type TokenDividendItem,
  type TokenPage,
  TokenPageSchema,
  type TokenSwapItem,
  type UnclaimedXVaultPage,
  UnclaimedXVaultPageSchema,
} from '@/lib/schemas';

export const PREVIEW_NOW_SECONDS = 1_765_382_400;
export const PREVIEW_EPOCH = Math.floor(PREVIEW_NOW_SECONDS / Number(EPOCH_DURATION));

const GOLD_FILTER_SET = new Set<string>(
  HARD_ASSET_CATALOG.filter((a) => a.category === 'metal' && /gold|xaut|gld/i.test(a.symbol)).map((a) =>
    getAddress(a.address),
  ),
);

const SILVER_FILTER_SET = new Set<string>(
  HARD_ASSET_CATALOG.filter((a) => a.category === 'metal' && /silver|slv/i.test(a.symbol)).map((a) =>
    getAddress(a.address),
  ),
);

function vanityTokenAddress(index: number): Address {
  return getAddress(`0x${index.toString(16).padStart(36, '0')}901d`);
}

function makeBytes32(seed: number): Hex {
  return `0x${seed.toString(16).padStart(64, '0')}`;
}

function makeTrader(seed: number): Address {
  return getAddress(`0xa00000000000000000000000000000000000${seed.toString(16).padStart(4, '0')}`);
}

const CREATOR_A = getAddress('0x8888000000000000000000000000000000000001');
const CREATOR_B = getAddress('0x8888000000000000000000000000000000000002');
const CREATOR_C = getAddress('0x8888000000000000000000000000000000000003');

const RAW_PREVIEW_TOKENS: readonly TokenSummary[] = [
  {
    address: vanityTokenAddress(1),
    poolId: makeBytes32(101),
    name: 'Aurelia Bullion',
    symbol: 'AURE',
    creator: CREATOR_A,
    quoteAsset: zeroAddress,
    vaultMode: 0,
    dividendRewardAsset: ELYSIUM_ADDRESSES.XAUT0,
    xHandleHash: zeroHash,
    xHandle: null,
    isCto: false,
    ctoOriginAddress: null,
    totalFeeBps: 200,
    feeLocked: true,
    antiSniperEnabled: true,
    launchedAt: PREVIEW_NOW_SECONDS - 18_400,
    priceUsd: '0.00482',
    marketCapUsd: '4820000',
    volume24hUsd: '412500.00',
    totalDividendsUsd: '18420.50',
    imageUrl: null,
  },
  {
    address: vanityTokenAddress(2),
    poolId: makeBytes32(102),
    name: 'Orbital Foundry',
    symbol: 'ORBIT',
    creator: CREATOR_B,
    quoteAsset: zeroAddress,
    vaultMode: 1,
    dividendRewardAsset: ELYSIUM_ADDRESSES.EQSPCX,
    xHandleHash: hashXHandle('sample_creator'),
    xHandle: 'sample_creator',
    isCto: false,
    ctoOriginAddress: null,
    totalFeeBps: 200,
    feeLocked: true,
    antiSniperEnabled: true,
    launchedAt: PREVIEW_NOW_SECONDS - 9_600,
    priceUsd: '0.00365',
    marketCapUsd: '3650000',
    volume24hUsd: '328900.00',
    totalDividendsUsd: '12950.00',
    imageUrl: null,
  },
  {
    address: vanityTokenAddress(3),
    poolId: makeBytes32(103),
    name: 'Jensen Compute',
    symbol: 'JENSN',
    creator: CREATOR_C,
    quoteAsset: zeroAddress,
    vaultMode: 2,
    dividendRewardAsset: ELYSIUM_ADDRESSES.WNVDAX,
    xHandleHash: hashXHandle('kinetiq_ai'),
    xHandle: 'kinetiq_ai',
    isCto: true,
    ctoOriginAddress: getAddress('0x7777000000000000000000000000000000000001'),
    totalFeeBps: 300,
    feeLocked: false,
    antiSniperEnabled: true,
    launchedAt: PREVIEW_NOW_SECONDS - 5_400,
    priceUsd: '0.00541',
    marketCapUsd: '5410000',
    volume24hUsd: '289400.00',
    totalDividendsUsd: '22180.25',
    imageUrl: null,
  },
  {
    address: vanityTokenAddress(4),
    poolId: makeBytes32(104),
    name: 'Silver Crucible',
    symbol: 'SLVRX',
    creator: CREATOR_A,
    quoteAsset: ELYSIUM_ADDRESSES.USDC,
    vaultMode: 0,
    dividendRewardAsset: ELYSIUM_ADDRESSES.KNTQ,
    xHandleHash: zeroHash,
    xHandle: null,
    isCto: false,
    ctoOriginAddress: null,
    totalFeeBps: 200,
    feeLocked: false,
    antiSniperEnabled: true,
    launchedAt: PREVIEW_NOW_SECONDS - 28_000,
    priceUsd: '0.00194',
    marketCapUsd: '1940000',
    volume24hUsd: '164300.00',
    totalDividendsUsd: '6740.80',
    imageUrl: null,
  },
  {
    address: vanityTokenAddress(5),
    poolId: makeBytes32(105),
    name: 'Kinetiq Mint',
    symbol: 'KMINT',
    creator: CREATOR_B,
    quoteAsset: zeroAddress,
    vaultMode: 0,
    dividendRewardAsset: ELYSIUM_ADDRESSES.KHYPE,
    xHandleHash: zeroHash,
    xHandle: null,
    isCto: true,
    ctoOriginAddress: getAddress('0x7777000000000000000000000000000000000002'),
    totalFeeBps: 100,
    feeLocked: true,
    antiSniperEnabled: false,
    launchedAt: PREVIEW_NOW_SECONDS - 3_200,
    priceUsd: '0.00278',
    marketCapUsd: '2780000',
    volume24hUsd: '198750.00',
    totalDividendsUsd: '9120.40',
    imageUrl: null,
  },
  {
    address: vanityTokenAddress(6),
    poolId: makeBytes32(106),
    name: 'Cyber Foundry',
    symbol: 'CYBR',
    creator: CREATOR_C,
    quoteAsset: zeroAddress,
    vaultMode: 0,
    dividendRewardAsset: ELYSIUM_ADDRESSES.EQTSLA,
    xHandleHash: zeroHash,
    xHandle: null,
    isCto: false,
    ctoOriginAddress: null,
    totalFeeBps: 200,
    feeLocked: false,
    antiSniperEnabled: true,
    launchedAt: PREVIEW_NOW_SECONDS - 42_000,
    priceUsd: '0.00112',
    marketCapUsd: '1120000',
    volume24hUsd: '94200.00',
    totalDividendsUsd: '3890.00',
    imageUrl: null,
  },
  {
    address: vanityTokenAddress(7),
    poolId: makeBytes32(107),
    name: 'Bullion Reserve',
    symbol: 'BLN',
    creator: CREATOR_A,
    quoteAsset: zeroAddress,
    vaultMode: 1,
    dividendRewardAsset: ELYSIUM_ADDRESSES.XAUT0,
    xHandleHash: hashXHandle('elysium_gold'),
    xHandle: 'elysium_gold',
    isCto: false,
    ctoOriginAddress: null,
    totalFeeBps: 200,
    feeLocked: true,
    antiSniperEnabled: true,
    launchedAt: PREVIEW_NOW_SECONDS - 1_800,
    priceUsd: '0.00089',
    marketCapUsd: '890000',
    volume24hUsd: '118500.00',
    totalDividendsUsd: '4125.00',
    imageUrl: null,
  },
  {
    address: vanityTokenAddress(8),
    poolId: makeBytes32(108),
    name: 'Unit Reserve',
    symbol: 'UBTCM',
    creator: CREATOR_B,
    quoteAsset: zeroAddress,
    vaultMode: 0,
    dividendRewardAsset: ELYSIUM_ADDRESSES.UBTC,
    xHandleHash: zeroHash,
    xHandle: null,
    isCto: false,
    ctoOriginAddress: null,
    totalFeeBps: 500,
    feeLocked: false,
    antiSniperEnabled: false,
    launchedAt: PREVIEW_NOW_SECONDS - 64_000,
    priceUsd: '0.00064',
    marketCapUsd: '640000',
    volume24hUsd: '54600.00',
    totalDividendsUsd: '2150.00',
    imageUrl: null,
  },
];

export const PREVIEW_TOKENS: readonly TokenSummary[] = RAW_PREVIEW_TOKENS.map((token) =>
  TokenSummarySchema.parse(token),
);

function buildPreviewCandlesForToken(token: TokenSummary, seedIndex: number): readonly Candle1m[] {
  const basePrice = Number(token.priceUsd);
  const count = 48;
  const startBucket = PREVIEW_NOW_SECONDS - count * 60;
  const candles: Candle1m[] = [];
  let prevClose = basePrice * 0.84;

  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin((i + seedIndex * 3) * 0.45) * 0.032 + 0.004;
    const open = prevClose;
    const close = i === count - 1 ? basePrice : Math.max(basePrice * 0.5, open * (1 + wave));
    const spread = Math.max(open, close) * 0.024;
    const high = Math.max(open, close) + spread;
    const low = Math.max(basePrice * 0.3, Math.min(open, close) - spread * 0.75);
    const quoteVol = 4.5 + ((i + seedIndex * 5) % 11) * 1.35;
    const usdVol = quoteVol * 25;

    candles.push(
      Candle1mSchema.parse({
        bucket: startBucket + i * 60,
        open: open.toFixed(6),
        high: high.toFixed(6),
        low: low.toFixed(6),
        close: close.toFixed(6),
        volumeQuote: quoteVol.toFixed(2),
        volumeUsd: usdVol.toFixed(2),
        trades: 3 + ((i + seedIndex) % 9),
      }),
    );
    prevClose = close;
  }

  return candles;
}

const PREVIEW_DETAILS_MAP = new Map<string, TokenDetail>();
const PREVIEW_CANDLES_MAP = new Map<string, TokenCandles>();

for (const [idx, token] of PREVIEW_TOKENS.entries()) {
  const tokenAddr = getAddress(token.address);
  const candles = buildPreviewCandlesForToken(token, idx + 1);
  PREVIEW_CANDLES_MAP.set(
    tokenAddr,
    TokenCandlesSchema.parse({
      token,
      candles,
    }),
  );

  const recentSwaps: TokenSwapItem[] = [0, 1, 2, 3].map((offset) => {
    const isBuy = offset % 2 === 0;
    const blockNumber = 12_480_500 - offset * 17 - idx * 3;
    const quoteWei = (BigInt(2 + offset) * 10n ** 18n).toString();
    return {
      id: `${makeBytes32(1000 + idx * 10 + offset)}:${offset}`,
      blockNumber,
      blockTimestamp: PREVIEW_NOW_SECONDS - (offset + 1) * 95,
      txHash: makeBytes32(1000 + idx * 10 + offset),
      logIndex: offset,
      trader: makeTrader(idx * 10 + offset + 1),
      referrer: offset === 0 ? CREATOR_A : null,
      isBuy,
      amountToken: (BigInt(150_000 + offset * 42_000) * 10n ** 18n).toString(),
      amountQuote: quoteWei,
      priceQuote: (Number(token.priceUsd) / 25).toFixed(6),
      priceUsd: token.priceUsd,
      volumeUsd: String((2 + offset) * 25),
      protocolFee: (BigInt(8 + offset * 4) * 10n ** 15n).toString(),
      creatorFee: (BigInt(32 + offset * 16) * 10n ** 15n).toString(),
      referrerFee: offset === 0 ? (2n * 10n ** 15n).toString() : '0',
      effectiveFeeBps: token.totalFeeBps,
    };
  });

  const rewardDecimals =
    HARD_ASSET_CATALOG.find(
      (a) => a.address.toLowerCase() === token.dividendRewardAsset.toLowerCase(),
    )?.decimals ?? 18;
  const rewardScale = 10n ** BigInt(Math.max(0, rewardDecimals - 2));

  const recentConversions: TokenDividendItem[] = [0, 1].map((offset) => ({
    id: `conv-${idx}-${offset}`,
    blockNumber: 12_480_420 - offset * 180,
    blockTimestamp: PREVIEW_NOW_SECONDS - (offset + 1) * 1_450,
    quoteAsset: token.quoteAsset,
    rewardAsset: token.dividendRewardAsset,
    quoteSpent: (BigInt(12 + offset * 6) * 10n ** 18n).toString(),
    rewardReceived: (BigInt(85 + offset * 30) * rewardScale).toString(),
    amountUsd: String((12 + offset * 6) * 25),
    viaFiller: token.dividendRewardAsset === ELYSIUM_ADDRESSES.XAUT0,
    isEmergency: false,
    txHash: makeBytes32(2000 + idx * 10 + offset),
  }));

  PREVIEW_DETAILS_MAP.set(
    tokenAddr,
    TokenDetailSchema.parse({
      token,
      recentSwaps,
      recentConversions,
    }),
  );
}

const PREVIEW_ARENA_POT_WEI = 185n * 10n ** 18n;
const PREVIEW_HYPE_USD = 25n;

const ARENA_TOKEN_INPUTS = [
  { token: getAddress(PREVIEW_TOKENS[0]!.address), symbol: PREVIEW_TOKENS[0]!.symbol, feesHype: 140n * 10n ** 18n, uniqueBuyers: 64, isCtoBoost: false },
  { token: getAddress(PREVIEW_TOKENS[2]!.address), symbol: PREVIEW_TOKENS[2]!.symbol, feesHype: 112n * 10n ** 18n, uniqueBuyers: 49, isCtoBoost: true },
  { token: getAddress(PREVIEW_TOKENS[1]!.address), symbol: PREVIEW_TOKENS[1]!.symbol, feesHype: 96n * 10n ** 18n, uniqueBuyers: 36, isCtoBoost: false },
  { token: getAddress(PREVIEW_TOKENS[4]!.address), symbol: PREVIEW_TOKENS[4]!.symbol, feesHype: 68n * 10n ** 18n, uniqueBuyers: 25, isCtoBoost: true },
  { token: getAddress(PREVIEW_TOKENS[3]!.address), symbol: PREVIEW_TOKENS[3]!.symbol, feesHype: 44n * 10n ** 18n, uniqueBuyers: 16, isCtoBoost: false },
] as const;

const ARENA_REFERRER_INPUTS = [
  { referrer: getAddress('0xb100000000000000000000000000000000000001'), feesHype: 120n * 10n ** 18n, uniqueUsers: 25 },
  { referrer: getAddress('0xb200000000000000000000000000000000000002'), feesHype: 84n * 10n ** 18n, uniqueUsers: 16 },
  { referrer: getAddress('0xb300000000000000000000000000000000000003'), feesHype: 45n * 10n ** 18n, uniqueUsers: 9 },
  { referrer: getAddress('0xb400000000000000000000000000000000000004'), feesHype: 22n * 10n ** 18n, uniqueUsers: 6 },
] as const;

function buildPreviewArenaLeaderboard(epoch: number = PREVIEW_EPOCH): ArenaLeaderboard {
  const scoredTokens = ARENA_TOKEN_INPUTS.map((entry) => ({
    ...entry,
    score: computeTokenScore({
      epochTokenFees: entry.feesHype,
      uniqueBuyers: BigInt(entry.uniqueBuyers),
      isCtoDayOne: entry.isCtoBoost,
    }),
  })).sort((a, b) => (b.score > a.score ? 1 : b.score < a.score ? -1 : 0));

  const scoredReferrers = ARENA_REFERRER_INPUTS.map((entry) => ({
    ...entry,
    score: computeReferrerScore({
      epochRefFees: entry.feesHype,
      uniqueUsers: BigInt(entry.uniqueUsers),
    }),
  })).sort((a, b) => (b.score > a.score ? 1 : b.score < a.score ? -1 : 0));

  const leader = scoredTokens[0] ?? null;
  const payouts = computeArenaPayouts({
    epochPot: PREVIEW_ARENA_POT_WEI,
    winningTokenFees: leader ? leader.feesHype : null,
    topReferrers: scoredReferrers.map((r) => ({
      referrer: r.referrer,
      epochRefFees: r.feesHype,
    })),
  });

  const awardByRef = new Map<Address, bigint>(
    payouts.referrerAwards.map((award) => [award.referrer, award.award]),
  );

  const tokensOut: ArenaTokenEntry[] = scoredTokens.map((t, index) => ({
    token: t.token,
    symbol: t.symbol,
    feesHype: t.feesHype.toString(),
    uniqueBuyers: t.uniqueBuyers,
    isCtoBoost: t.isCtoBoost,
    score: t.score.toString(),
    projectedBuybackHype: index === 0 ? payouts.buybackAmount.toString() : '0',
  }));

  const referrersOut: ArenaReferrerEntry[] = scoredReferrers.map((r, rank) => ({
    rank,
    referrer: r.referrer,
    feesHype: r.feesHype.toString(),
    uniqueUsers: r.uniqueUsers,
    score: r.score.toString(),
    projectedPrizeHype: (awardByRef.get(r.referrer) ?? 0n).toString(),
  }));

  const epochEnd = (epoch + 1) * Number(EPOCH_DURATION);
  return ArenaLeaderboardSchema.parse({
    epoch,
    epochEnd,
    challengeWindowEnd: epochEnd + Number(CHALLENGE_WINDOW),
    potHype: PREVIEW_ARENA_POT_WEI.toString(),
    potUsd: ((PREVIEW_ARENA_POT_WEI * PREVIEW_HYPE_USD) / 10n ** 18n).toString(),
    finalized: false,
    leadingToken: leader?.token ?? null,
    leadingTokenScore: (leader?.score ?? 0n).toString(),
    tokens: tokensOut,
    referrers: referrersOut,
  });
}

const PREVIEW_X_VAULTS: readonly UnclaimedXVault[] = [
  UnclaimedXVaultSchema.parse({
    handleHash: hashXHandle('sample_creator'),
    xHandle: 'sample_creator',
    boundWallet: null,
    boundXUserId: null,
    token: PREVIEW_TOKENS[1]!.address,
    tokenSymbol: PREVIEW_TOKENS[1]!.symbol,
    quoteAsset: zeroAddress,
    unclaimedAmount: (148n * 10n ** 18n).toString(),
    unclaimedUsd: '3700.00',
    firstAccruedAt: PREVIEW_NOW_SECONDS - 9_600,
    expiresAt: PREVIEW_NOW_SECONDS + 5_174_400,
    expired: false,
  }),
  UnclaimedXVaultSchema.parse({
    handleHash: hashXHandle('kinetiq_ai'),
    xHandle: 'kinetiq_ai',
    boundWallet: null,
    boundXUserId: null,
    token: PREVIEW_TOKENS[2]!.address,
    tokenSymbol: PREVIEW_TOKENS[2]!.symbol,
    quoteAsset: zeroAddress,
    unclaimedAmount: (94n * 10n ** 18n).toString(),
    unclaimedUsd: '2350.00',
    firstAccruedAt: PREVIEW_NOW_SECONDS - 5_400,
    expiresAt: PREVIEW_NOW_SECONDS + 5_178_600,
    expired: false,
  }),
  UnclaimedXVaultSchema.parse({
    handleHash: hashXHandle('elysium_gold'),
    xHandle: 'elysium_gold',
    boundWallet: null,
    boundXUserId: null,
    token: PREVIEW_TOKENS[6]!.address,
    tokenSymbol: PREVIEW_TOKENS[6]!.symbol,
    quoteAsset: zeroAddress,
    unclaimedAmount: (42n * 10n ** 18n).toString(),
    unclaimedUsd: '1050.00',
    firstAccruedAt: PREVIEW_NOW_SECONDS - 1_800,
    expiresAt: PREVIEW_NOW_SECONDS + 5_182_200,
    expired: false,
  }),
  UnclaimedXVaultSchema.parse({
    handleHash: hashXHandle('hyper_founder'),
    xHandle: 'hyper_founder',
    boundWallet: null,
    boundXUserId: null,
    token: PREVIEW_TOKENS[1]!.address,
    tokenSymbol: PREVIEW_TOKENS[1]!.symbol,
    quoteAsset: zeroAddress,
    unclaimedAmount: (18n * 10n ** 18n).toString(),
    unclaimedUsd: '450.00',
    firstAccruedAt: PREVIEW_NOW_SECONDS - 5_200_000,
    expiresAt: PREVIEW_NOW_SECONDS - 1_200,
    expired: true,
  }),
];

const PREVIEW_STATS: CanonicalStats = CanonicalStatsSchema.parse({
  dailyPotUsd: ((PREVIEW_ARENA_POT_WEI * PREVIEW_HYPE_USD) / 10n ** 18n).toString(),
  dailyPotHype: PREVIEW_ARENA_POT_WEI.toString(),
  totalUnclaimedXUsd: '7100.00',
  totalDividendsPaidUsd: '80076.95',
  totalPourBurned: '1420500.00',
  totalLaunches: PREVIEW_TOKENS.length,
  totalVolume24hUsd: '1661150.00',
  freshnessState: 'live',
  indexedBlock: 12_480_512,
});

const PREVIEW_SALT_STATS: SaltPoolStats = SaltPoolStatsSchema.parse({
  available: 256,
  reserved: 4,
  consumed: 8,
  suffix: '901d',
});

function compareDecimalStrings(a: string, b: string): number {
  const [aIntRaw = '0', aFracRaw = ''] = a.split('.');
  const [bIntRaw = '0', bFracRaw = ''] = b.split('.');
  const aInt = aIntRaw.replace(/^0+/, '') || '0';
  const bInt = bIntRaw.replace(/^0+/, '') || '0';
  if (aInt.length !== bInt.length) {
    return aInt.length < bInt.length ? -1 : 1;
  }
  if (aInt !== bInt) {
    return aInt < bInt ? -1 : 1;
  }
  const maxFrac = Math.max(aFracRaw.length, bFracRaw.length);
  const aFrac = aFracRaw.padEnd(maxFrac, '0');
  const bFrac = bFracRaw.padEnd(maxFrac, '0');
  return aFrac < bFrac ? -1 : aFrac > bFrac ? 1 : 0;
}

function compareHexAsc(a: string, b: string): number {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  return al < bl ? -1 : al > bl ? 1 : 0;
}

function matchesPreviewFilter(token: TokenSummary, filter: TokenFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'gold':
      return GOLD_FILTER_SET.has(token.dividendRewardAsset) || GOLD_FILTER_SET.has(token.quoteAsset);
    case 'silver':
      return SILVER_FILTER_SET.has(token.dividendRewardAsset) || SILVER_FILTER_SET.has(token.quoteAsset);
    case 'spacex':
      return (
        token.dividendRewardAsset === ELYSIUM_ADDRESSES.EQSPCX ||
        token.quoteAsset === ELYSIUM_ADDRESSES.EQSPCX
      );
    case 'nvda':
      return (
        token.dividendRewardAsset === ELYSIUM_ADDRESSES.WNVDAX ||
        token.quoteAsset === ELYSIUM_ADDRESSES.WNVDAX
      );
    case 'tsla':
      return (
        token.dividendRewardAsset === ELYSIUM_ADDRESSES.EQTSLA ||
        token.quoteAsset === ELYSIUM_ADDRESSES.EQTSLA
      );
    case 'khype':
      return (
        token.dividendRewardAsset === ELYSIUM_ADDRESSES.KHYPE ||
        token.quoteAsset === ELYSIUM_ADDRESSES.KHYPE
      );
    case 'kntq':
      return (
        token.dividendRewardAsset === ELYSIUM_ADDRESSES.KNTQ ||
        token.quoteAsset === ELYSIUM_ADDRESSES.KNTQ
      );
    case 'x-claimable':
      return token.vaultMode === 1 || token.vaultMode === 2;
    case 'cto':
      return token.isCto;
  }
}

function comparePreviewTokens(a: TokenSummary, b: TokenSummary, sort: TokenSort): number {
  const addrCmp = compareHexAsc(a.address, b.address);
  switch (sort) {
    case 'trending': {
      const volCmp = compareDecimalStrings(b.volume24hUsd, a.volume24hUsd);
      if (volCmp !== 0) return volCmp;
      if (b.launchedAt !== a.launchedAt) return b.launchedAt - a.launchedAt;
      return addrCmp;
    }
    case 'volume24h': {
      const cmp = compareDecimalStrings(b.volume24hUsd, a.volume24hUsd);
      return cmp !== 0 ? cmp : addrCmp;
    }
    case 'newest':
      return b.launchedAt !== a.launchedAt ? b.launchedAt - a.launchedAt : addrCmp;
    case 'marketCap': {
      const cmp = compareDecimalStrings(b.marketCapUsd, a.marketCapUsd);
      return cmp !== 0 ? cmp : addrCmp;
    }
    case 'dividends': {
      const cmp = compareDecimalStrings(b.totalDividendsUsd, a.totalDividendsUsd);
      return cmp !== 0 ? cmp : addrCmp;
    }
  }
}

function encodePreviewTokenCursor(token: TokenSummary, sort: TokenSort): string {
  const addrHex = token.address.slice(2).toLowerCase();
  switch (sort) {
    case 'trending':
      return `trending:${token.volume24hUsd}:${token.launchedAt}:${addrHex}`;
    case 'newest':
      return `newest:${token.launchedAt}:${addrHex}`;
    case 'volume24h':
      return `volume24h:${token.volume24hUsd}:${addrHex}`;
    case 'marketCap':
      return `marketCap:${token.marketCapUsd}:${addrHex}`;
    case 'dividends':
      return `dividends:${token.totalDividendsUsd}:${addrHex}`;
  }
}

function encodePreviewSocialCursor(vault: UnclaimedXVault, sort: 'amount' | 'expiring'): string {
  const key = sort === 'amount' ? vault.unclaimedAmount : String(vault.expiresAt);
  return `${sort}:${key}:${vault.handleHash.slice(2).toLowerCase()}:${vault.token.slice(2).toLowerCase()}:${vault.quoteAsset.slice(2).toLowerCase()}`;
}

export interface PreviewTokensQuery {
  readonly cursor?: string;
  readonly limit?: number;
  readonly filter?: TokenFilter;
  readonly sort?: TokenSort;
  readonly q?: string;
}

export interface PreviewCandlesQuery {
  readonly from?: number;
  readonly to?: number;
  readonly limit?: number;
}

export interface PreviewUnclaimedQuery {
  readonly cursor?: string;
  readonly limit?: number;
  readonly q?: string;
  readonly includeExpired?: boolean;
  readonly sort?: 'amount' | 'expiring';
}

/** Returns deterministic canonical stats for preview fallback mode. */
export function getPreviewStats(): CanonicalStats {
  return PREVIEW_STATS;
}

/** Filters, sorts, searches, and cursor-paginates preview tokens matching `services/api` semantics 1:1. */
export function listPreviewTokens(query: PreviewTokensQuery = {}): TokenPage {
  const filter = query.filter ?? 'all';
  const sort = query.sort ?? 'trending';
  const limit = Math.min(100, Math.max(1, query.limit ?? 24));
  const qLower = query.q?.trim().replace(/^@+/, '').toLowerCase() ?? '';

  const filtered = PREVIEW_TOKENS.filter((token) => {
    if (!matchesPreviewFilter(token, filter)) return false;
    if (qLower.length > 0) {
      const haystacks = [
        token.name.toLowerCase(),
        token.symbol.toLowerCase(),
        token.address.toLowerCase(),
        token.xHandle?.toLowerCase() ?? '',
      ];
      if (!haystacks.some((h) => h.includes(qLower))) return false;
    }
    return true;
  }).sort((a, b) => comparePreviewTokens(a, b, sort));

  let startIdx = 0;
  if (query.cursor) {
    const idx = filtered.findIndex((t) => encodePreviewTokenCursor(t, sort) === query.cursor);
    startIdx = idx >= 0 ? idx + 1 : 0;
  }

  const pageItems = filtered.slice(startIdx, startIdx + limit);
  const hasMore = startIdx + limit < filtered.length;
  const last = pageItems[pageItems.length - 1];

  return TokenPageSchema.parse({
    items: pageItems,
    nextCursor: hasMore && last ? encodePreviewTokenCursor(last, sort) : null,
    hasMore,
    limit,
  });
}

/** Returns preview token detail (`recentSwaps` + `recentConversions`) or `null` for unknown addresses. */
export function getPreviewTokenDetail(address: Address | string): TokenDetail | null {
  try {
    return PREVIEW_DETAILS_MAP.get(getAddress(address)) ?? null;
  } catch {
    return null;
  }
}

/** Returns preview 1m OHLCV candles bounded by `[from, to]` and `limit`, or `null` for unknown addresses. */
export function getPreviewTokenCandles(
  address: Address | string,
  query: PreviewCandlesQuery = {},
): TokenCandles | null {
  let detail: TokenCandles | undefined;
  try {
    detail = PREVIEW_CANDLES_MAP.get(getAddress(address));
  } catch {
    return null;
  }
  if (!detail) return null;

  const limit = Math.min(1000, Math.max(1, query.limit ?? 240));
  const bounded = detail.candles.filter(
    (c) =>
      (query.from === undefined || c.bucket >= query.from) &&
      (query.to === undefined || c.bucket <= query.to),
  );
  const sliced =
    query.from !== undefined ? bounded.slice(0, limit) : bounded.slice(Math.max(0, bounded.length - limit));

  return TokenCandlesSchema.parse({
    token: detail.token,
    candles: sliced,
  });
}

/** Returns the Daily Arena leaderboard preview fixture computed with `computeArenaPayouts`. */
export function getPreviewArenaLeaderboard(epoch?: number): ArenaLeaderboard {
  return buildPreviewArenaLeaderboard(epoch ?? PREVIEW_EPOCH);
}

/** Filters, sorts, and cursor-paginates preview Unclaimed X-Handle vaults. */
export function listPreviewUnclaimedXVaults(query: PreviewUnclaimedQuery = {}): UnclaimedXVaultPage {
  const limit = Math.min(100, Math.max(1, query.limit ?? 24));
  const sort = query.sort ?? 'amount';
  const includeExpired = query.includeExpired ?? false;
  const qLower = query.q?.trim().replace(/^@+/, '').toLowerCase() ?? '';

  const filtered = PREVIEW_X_VAULTS.filter((v) => {
    if (!includeExpired && v.expired) return false;
    if (qLower.length > 0) {
      const haystacks = [
        v.xHandle?.toLowerCase() ?? '',
        v.handleHash.toLowerCase(),
        v.token.toLowerCase(),
        v.tokenSymbol.toLowerCase(),
      ];
      if (!haystacks.some((h) => h.includes(qLower))) return false;
    }
    return true;
  }).sort((a, b) => {
    if (sort === 'amount') {
      const diff = BigInt(b.unclaimedAmount) - BigInt(a.unclaimedAmount);
      if (diff !== 0n) return diff > 0n ? 1 : -1;
    } else if (a.expiresAt !== b.expiresAt) {
      return a.expiresAt - b.expiresAt;
    }
    return compareHexAsc(a.handleHash, b.handleHash);
  });

  let startIdx = 0;
  if (query.cursor) {
    const idx = filtered.findIndex((v) => encodePreviewSocialCursor(v, sort) === query.cursor);
    startIdx = idx >= 0 ? idx + 1 : 0;
  }

  const items = filtered.slice(startIdx, startIdx + limit);
  const hasMore = startIdx + limit < filtered.length;
  const last = items[items.length - 1];

  return UnclaimedXVaultPageSchema.parse({
    items,
    nextCursor: hasMore && last ? encodePreviewSocialCursor(last, sort) : null,
    hasMore,
    limit,
  });
}

/** Returns preview vanity salt pool statistics. */
export function getPreviewSaltStats(): SaltPoolStats {
  return PREVIEW_SALT_STATS;
}
