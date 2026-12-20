import {
  type ArenaLeaderboard,
  type CanonicalStats,
  ELYSIUM_ADDRESSES,
  type TokenSummary,
  type UnclaimedXVault,
  computeArenaPayouts,
} from '@pour/shared';
import { type Address, type Hex, formatUnits, getAddress, zeroAddress } from 'viem';
import { DIRECT_QUOTE_OPTIONS } from './launch';
import {
  type LiveHypeUsdStatus,
  getAssetDecimals,
  resolveLiveHypeUsdPrice,
} from './pool';

const Q192 = 1n << 192n;
const WHYPE_USDC_DECIMAL_SHIFT = 10n ** 12n;
const PRICE_PRECISION_SCALE = 10n ** 18n;
const FIXED_MEME_SUPPLY_HUMAN = 1_000_000_000;

/** Minimal Uniswap V3 `slot0()` ABI for reading live on-chain WHYPE/USDC price directly when API is down. */
export const V3_SLOT0_ABI = [
  {
    type: 'function',
    name: 'slot0',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'sqrtPriceX96', type: 'uint160' },
      { name: 'tick', type: 'int24' },
      { name: 'observationIndex', type: 'uint16' },
      { name: 'observationCardinality', type: 'uint16' },
      { name: 'observationCardinalityNext', type: 'uint16' },
      { name: 'feeProtocol', type: 'uint8' },
      { name: 'unlocked', type: 'bool' },
    ],
  },
] as const;

/** Canonical quote asset list queried in `PourLens.getAccountPortfolio` and `getProtocolSnapshot`. */
export const LENS_QUOTE_ASSETS: readonly Address[] = DIRECT_QUOTE_OPTIONS.map((opt) => opt.address);

export interface PourLensTokenDividendView {
  readonly registered: boolean;
  readonly quoteAsset: Address;
  readonly rewardAsset: Address;
  readonly accRewardPerShare: bigint;
  readonly eligibleSupply: bigint;
  readonly pendingQuote: bigint;
  readonly totalConverted: bigint;
  readonly totalClaimed: bigint;
  readonly lastConvertAt: number;
  readonly firstPendingSince: number;
  readonly emergencyReady: boolean;
}

export interface PourLensPoolConfig {
  readonly token: Address;
  readonly quoteAsset: Address;
  readonly creator: Address;
  readonly launchedAt: number;
  readonly totalFeeBps: number;
  readonly feeLocked: boolean;
  readonly antiSniperEnabled: boolean;
  readonly isCto: boolean;
  readonly tokenIsCurrency0: boolean;
  readonly vaultMode: number;
  readonly dividendRewardAsset: Address;
  readonly xHandleHash: Hex;
}

export interface PourLensPoolKey {
  readonly currency0: Address;
  readonly currency1: Address;
  readonly fee: number;
  readonly tickSpacing: number;
  readonly hooks: Address;
}

export interface PourLensTokenOverview {
  readonly exists: boolean;
  readonly token: Address;
  readonly poolId: Hex;
  readonly config: PourLensPoolConfig;
  readonly poolKey: PourLensPoolKey;
  readonly sqrtPriceX96: bigint;
  readonly tick: number;
  readonly liquidity: bigint;
  readonly effectiveBuyFeeBps: number;
  readonly totalSupply: bigint;
  readonly deadBalance: bigint;
  readonly totalTokenBurned: bigint;
  readonly tokenBuybackPending: bigint;
  readonly lastTokenBuybackAt: number;
  readonly pendingPoolCreatorFees: bigint;
  readonly ctoOriginAddress: Address;
  readonly dividend: PourLensTokenDividendView;
  readonly teamSplits: readonly { readonly account: Address; readonly bps: number }[];
}

export interface PourLensAccountTokenPosition {
  readonly token: Address;
  readonly balance: bigint;
  readonly pendingDividend: bigint;
  readonly dividendRewardAsset: Address;
  readonly dividendExcluded: boolean;
}

export interface PourLensAccountAssetClaims {
  readonly asset: Address;
  readonly referralClaimable: bigint;
  readonly pendingDeferredReferral: bigint;
  readonly teamClaimable: bigint;
}

export interface PourLensAccountPortfolio {
  readonly account: Address;
  readonly nativeBalance: bigint;
  readonly arenaClaimablePrize: bigint;
  readonly tokenPositions: readonly PourLensAccountTokenPosition[];
  readonly assetClaims: readonly PourLensAccountAssetClaims[];
}

export interface PourLensArenaTokenMetric {
  readonly token: Address;
  readonly fees: bigint;
  readonly uniqueBuyers: bigint;
  readonly ctoBoost: boolean;
  readonly score: bigint;
  readonly eligible: boolean;
}

export interface PourLensArenaReferrerMetric {
  readonly referrer: Address;
  readonly fees: bigint;
  readonly uniqueUsers: bigint;
  readonly score: bigint;
  readonly eligible: boolean;
}

export interface PourLensArenaSnapshot {
  readonly epoch: bigint;
  readonly currentEpoch: bigint;
  readonly epochStart: bigint;
  readonly epochEnd: bigint;
  readonly challengeWindowEnd: bigint;
  readonly epochPot: bigint;
  readonly pendingHookArenaPot: bigint;
  readonly finalized: boolean;
  readonly challengeWindowOpen: boolean;
  readonly canFinalize: boolean;
  readonly leadingToken: Address;
  readonly leadingTokenScore: bigint;
  readonly topReferrers: readonly [Address, Address, Address, Address, Address];
  readonly topReferrerScores: readonly [bigint, bigint, bigint, bigint, bigint];
  readonly tokens: readonly PourLensArenaTokenMetric[];
  readonly referrers: readonly PourLensArenaReferrerMetric[];
}

export interface PourLensXVaultOverview {
  readonly token: Address;
  readonly handleHash: Hex;
  readonly quoteAsset: Address;
  readonly boundWallet: Address;
  readonly boundXUserId: bigint;
  readonly nonce: bigint;
  readonly unclaimed: bigint;
  readonly firstAccruedAt: bigint;
  readonly expiresAt: bigint;
  readonly isExpired: boolean;
}

export interface PourLensProtocolSnapshot {
  readonly totalLaunches: bigint;
  readonly vanitySuffix: bigint;
  readonly vanityMask: bigint;
  readonly currentEpoch: bigint;
  readonly currentEpochPot: bigint;
  readonly totalArenaClaimablePrizes: bigint;
  readonly pourConfigLocked: boolean;
  readonly pourToken: Address;
  readonly pourPoolId: Hex;
  readonly pourPendingHype: bigint;
  readonly pourTotalHypeSpent: bigint;
  readonly pourTotalBurned: bigint;
  readonly pourMaxClipHype: bigint;
  readonly pourCooldownSeconds: number;
  readonly pourLastBurnAt: number;
  readonly configuredAssets: readonly Address[];
  readonly quoteBalances: readonly {
    readonly asset: Address;
    readonly pendingHookPourFees: bigint;
    readonly pendingHookTreasuryFees: bigint;
    readonly pourPendingErc20: bigint;
    readonly referralTotalUnclaimed: bigint;
    readonly treasuryClaimable: bigint;
  }[];
}

/** Converts Uniswap V3 WHYPE/USDC (token0=USDC 6 dec, token1=WHYPE 18 dec) `sqrtPriceX96` into human HYPE/USD. */
export function deriveHypeUsdFromV3Slot0(sqrtPriceX96: bigint | undefined | null): number | null {
  if (!sqrtPriceX96 || sqrtPriceX96 <= 0n) return null;
  const spSq = sqrtPriceX96 * sqrtPriceX96;
  if (spSq <= 0n) return null;
  const usdc = getAddress(ELYSIUM_ADDRESSES.USDC);
  const whype = getAddress(ELYSIUM_ADDRESSES.WHYPE);
  const scale = 1_000_000n;
  const scaled =
    BigInt(usdc) < BigInt(whype)
      ? (Q192 * WHYPE_USDC_DECIMAL_SHIFT * scale) / spSq
      : (spSq * WHYPE_USDC_DECIMAL_SHIFT * scale) / Q192;
  if (scaled <= 0n) return null;
  const val = Number(scaled) / Number(scale);
  return Number.isFinite(val) && val > 0 ? val : null;
}

/** Resolves live HYPE/USD preferring fresh `/v1/stats`, falling back directly to on-chain WHYPE/USDC V3 `slot0()`. */
export function resolveEffectiveLiveHypeUsd(params: {
  readonly stats?: Pick<CanonicalStats, 'hypeUsdPrice' | 'hypeUsdAsOf' | 'quoteUsdPrices'> | null;
  readonly onChainSqrtPriceX96?: bigint | null;
  readonly nowSeconds?: number;
}): LiveHypeUsdStatus {
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const fromStats = resolveLiveHypeUsdPrice(params.stats, now);
  if (fromStats.isFresh && fromStats.priceUsd !== null) {
    return fromStats;
  }
  const onChainUsd = deriveHypeUsdFromV3Slot0(params.onChainSqrtPriceX96);
  if (onChainUsd !== null) {
    return {
      priceUsd: onChainUsd,
      asOf: now,
      ageSeconds: 0,
      isFresh: true,
    };
  }
  return fromStats;
}

/** Converts a POUR Uniswap V4 `sqrtPriceX96` into human quote units per 1 meme token (18 dec). */
export function derivePriceQuoteFromSqrtPriceX96(params: {
  readonly sqrtPriceX96: bigint;
  readonly tokenIsCurrency0: boolean;
  readonly quoteDecimals: number;
}): number | null {
  if (params.sqrtPriceX96 <= 0n) return null;
  const spSq = params.sqrtPriceX96 * params.sqrtPriceX96;
  if (spSq <= 0n) return null;

  const decDiff = 18 - params.quoteDecimals;
  const numShift = decDiff > 0 ? 10n ** BigInt(decDiff) : 1n;
  const denShift = decDiff < 0 ? 10n ** BigInt(-decDiff) : 1n;

  // tokenIsCurrency0 -> raw(quote)/raw(token) = spSq / 2^192 -> human quote/token = (spSq * 10^(18 - quoteDec)) / 2^192
  // !tokenIsCurrency0 -> raw(token)/raw(quote) = spSq / 2^192 -> human quote/token = (2^192 * 10^(18 - quoteDec)) / spSq
  const scaled = params.tokenIsCurrency0
    ? (spSq * numShift * PRICE_PRECISION_SCALE) / (Q192 * denShift)
    : (Q192 * numShift * PRICE_PRECISION_SCALE) / (spSq * denShift);

  if (scaled <= 0n) return 0;
  const val = Number.parseFloat(formatUnits(scaled, 18));
  return Number.isFinite(val) && val >= 0 ? val : null;
}

/** Computes USD amount for a known-price asset (`USDC`, `HYPE`/`WHYPE`, or any live quote in `livePrice.quoteUsdPrices`), returning null when price is unknown. */
export function computeAssetAmountUsd(
  rawAmount: bigint,
  assetAddress: Address | string,
  livePrice: LiveHypeUsdStatus,
): number | null {
  const checksummed = getAddress(assetAddress);
  const normalized = checksummed.toLowerCase();
  const decimals = getAssetDecimals(normalized);
  const human = Number.parseFloat(formatUnits(rawAmount, decimals));
  if (!Number.isFinite(human) || human < 0) return null;

  if (normalized === ELYSIUM_ADDRESSES.USDC.toLowerCase()) {
    return human;
  }
  if (!livePrice.isFresh) {
    return null;
  }
  if (normalized === zeroAddress || normalized === ELYSIUM_ADDRESSES.WHYPE.toLowerCase()) {
    if (livePrice.priceUsd === null) return null;
    return human * livePrice.priceUsd;
  }
  const quoteUsdRaw =
    livePrice.quoteUsdPrices?.[normalized] ?? livePrice.quoteUsdPrices?.[checksummed];
  if (typeof quoteUsdRaw === 'string') {
    const unitUsd = Number(quoteUsdRaw);
    if (Number.isFinite(unitUsd) && unitUsd > 0) {
      return human * unitUsd;
    }
  }
  return null;
}

/** Builds a live `TokenSummary` from `PourLens.getTokenOverview`, overlaid with indexer metadata/aggregates when available. */
export function buildTokenSummaryFromLens(params: {
  readonly overview: PourLensTokenOverview;
  readonly onChainName?: string | null;
  readonly onChainSymbol?: string | null;
  readonly livePrice: LiveHypeUsdStatus;
  readonly indexerToken?: TokenSummary | null;
  readonly deployment?: string;
}): TokenSummary {
  const { overview, onChainName, onChainSymbol, livePrice, indexerToken, deployment } = params;
  const cfg = overview.config;
  const tokenAddress = getAddress(overview.token);
  const quoteAsset = getAddress(cfg.quoteAsset);
  const quoteDecimals = getAssetDecimals(quoteAsset);
  const priceQuote = derivePriceQuoteFromSqrtPriceX96({
    sqrtPriceX96: overview.sqrtPriceX96,
    tokenIsCurrency0: cfg.tokenIsCurrency0,
    quoteDecimals,
  });

  const quoteUsdUnit = computeAssetAmountUsd(10n ** BigInt(quoteDecimals), quoteAsset, livePrice);
  const livePriceUsd =
    priceQuote !== null && quoteUsdUnit !== null ? priceQuote * quoteUsdUnit : null;

  const supplyHuman =
    overview.totalSupply > 0n
      ? Number.parseFloat(formatUnits(overview.totalSupply, 18))
      : FIXED_MEME_SUPPLY_HUMAN;
  const liveMarketCapUsd =
    livePriceUsd !== null && Number.isFinite(supplyHuman) ? livePriceUsd * supplyHuman : null;

  const onChainDividendsUsd = overview.dividend.registered
    ? computeAssetAmountUsd(
        overview.dividend.totalConverted,
        overview.dividend.rewardAsset,
        livePrice,
      )
    : null;

  const name =
    indexerToken?.name ||
    (onChainName && onChainName.trim().length > 0 ? onChainName.trim() : null) ||
    `Token ${tokenAddress.slice(0, 6)}…${tokenAddress.slice(-4)}`;
  const symbol =
    indexerToken?.symbol ||
    (onChainSymbol && onChainSymbol.trim().length > 0 ? onChainSymbol.trim() : null) ||
    tokenAddress.slice(2, 6).toUpperCase();

  return {
    address: tokenAddress,
    poolId: overview.poolId,
    name,
    symbol,
    creator: getAddress(cfg.creator),
    quoteAsset,
    vaultMode: Number(cfg.vaultMode),
    dividendRewardAsset: getAddress(cfg.dividendRewardAsset),
    xHandleHash: cfg.xHandleHash,
    xHandle: indexerToken?.xHandle ?? null,
    isCto: cfg.isCto,
    ctoOriginAddress:
      overview.ctoOriginAddress !== zeroAddress ? getAddress(overview.ctoOriginAddress) : null,
    totalFeeBps: Number(cfg.totalFeeBps),
    feeLocked: cfg.feeLocked,
    antiSniperEnabled: cfg.antiSniperEnabled,
    launchedAt: Number(cfg.launchedAt),
    priceUsd:
      livePriceUsd !== null
        ? livePriceUsd.toFixed(18).replace(/\.?0+$/, '') || '0'
        : (indexerToken?.priceUsd ?? '0'),
    price24hRefUsd: indexerToken?.price24hRefUsd ?? null,
    marketCapUsd:
      liveMarketCapUsd !== null
        ? liveMarketCapUsd.toFixed(2)
        : (indexerToken?.marketCapUsd ?? '0'),
    volume24hUsd: indexerToken?.volume24hUsd ?? '0',
    totalDividendsUsd:
      onChainDividendsUsd !== null
        ? onChainDividendsUsd.toFixed(2)
        : (indexerToken?.totalDividendsUsd ?? '0'),
    imageUrl: indexerToken?.imageUrl ?? null,
    deployment: deployment ?? indexerToken?.deployment,
    pendingCto: indexerToken?.pendingCto ?? null,
    ctoVetoCooldownUntil: indexerToken?.ctoVetoCooldownUntil ?? null,
  };
}

/** Merges live `PourLens.getArenaSnapshot` state on top of indexer arena contender labels. */
export function mergeArenaLeaderboardWithLens(params: {
  readonly lensSnapshot: PourLensArenaSnapshot;
  readonly indexerArena?: ArenaLeaderboard | null;
  readonly livePrice: LiveHypeUsdStatus;
}): ArenaLeaderboard {
  const { lensSnapshot, indexerArena, livePrice } = params;
  const totalPotWei = lensSnapshot.epochPot + lensSnapshot.pendingHookArenaPot;
  const potUsdNum = computeAssetAmountUsd(totalPotWei, zeroAddress, livePrice);

  const indexerTokenMap = new Map(
    (indexerArena?.tokens ?? []).map((t) => [t.token.toLowerCase(), t]),
  );

  const sortedLensTokens = [...lensSnapshot.tokens].sort((a, b) =>
    b.score > a.score ? 1 : b.score < a.score ? -1 : 0,
  );
  const tokens = sortedLensTokens.map((metric, idx) => {
    const meta = indexerTokenMap.get(metric.token.toLowerCase());
    const projectedBuyback =
      idx === 0 && metric.eligible
        ? computeArenaPayouts({
            epochPot: totalPotWei,
            winningTokenFees: metric.fees,
            topReferrers: [],
          }).buybackAmount
        : 0n;
    return {
      token: getAddress(metric.token),
      symbol: meta?.symbol ?? metric.token.slice(2, 6).toUpperCase(),
      feesHype: metric.fees.toString(),
      uniqueBuyers: Number(metric.uniqueBuyers),
      isCtoBoost: metric.ctoBoost,
      score: metric.score.toString(),
      projectedBuybackHype: projectedBuyback.toString(),
    };
  });

  const lensRefMap = new Map(
    lensSnapshot.referrers.map((r) => [r.referrer.toLowerCase(), r]),
  );
  const rawReferrers: Array<{
    readonly referrer: Address;
    readonly feesHype: bigint;
    readonly uniqueUsers: number;
    readonly score: bigint;
  }> = [];
  const seenRefs = new Set<string>();

  for (const metric of lensSnapshot.referrers) {
    const addr = getAddress(metric.referrer);
    seenRefs.add(addr.toLowerCase());
    rawReferrers.push({
      referrer: addr,
      feesHype: metric.fees,
      uniqueUsers: Number(metric.uniqueUsers),
      score: metric.score,
    });
  }

  // Also include on-chain topReferrers even when indexer candidates were unavailable
  for (let i = 0; i < lensSnapshot.topReferrers.length; i += 1) {
    const refAddr = getAddress(lensSnapshot.topReferrers[i]!);
    if (refAddr === zeroAddress || seenRefs.has(refAddr.toLowerCase())) continue;
    seenRefs.add(refAddr.toLowerCase());
    const matched = lensRefMap.get(refAddr.toLowerCase());
    rawReferrers.push({
      referrer: refAddr,
      feesHype: matched ? matched.fees : 0n,
      uniqueUsers: matched ? Number(matched.uniqueUsers) : 0,
      score: lensSnapshot.topReferrerScores[i] ?? 0n,
    });
  }

  rawReferrers.sort((a, b) => (b.score > a.score ? 1 : b.score < a.score ? -1 : 0));
  const payouts = computeArenaPayouts({
    epochPot: totalPotWei,
    winningTokenFees: null,
    topReferrers: rawReferrers.slice(0, 5).map((r) => ({
      referrer: r.referrer,
      epochRefFees: r.feesHype,
    })),
  });
  const referrers = rawReferrers.map((ref, idx) => ({
    referrer: ref.referrer,
    rank: idx,
    feesHype: ref.feesHype.toString(),
    uniqueUsers: ref.uniqueUsers,
    score: ref.score.toString(),
    projectedPrizeHype: (payouts.referrerAwards[idx]?.award ?? 0n).toString(),
  }));

  return {
    epoch: Number(lensSnapshot.epoch),
    epochEnd: Number(lensSnapshot.epochEnd),
    challengeWindowEnd: Number(lensSnapshot.challengeWindowEnd),
    potHype: totalPotWei.toString(),
    potUsd: potUsdNum !== null ? potUsdNum.toFixed(2) : (indexerArena?.potUsd ?? '0.00'),
    finalized: lensSnapshot.finalized,
    leadingToken:
      lensSnapshot.leadingToken !== zeroAddress ? getAddress(lensSnapshot.leadingToken) : null,
    leadingTokenScore: lensSnapshot.leadingTokenScore.toString(),
    tokens,
    referrers,
  };
}

/** Overlays live `PourLens.getXVaultsOverview` escrow balances and bindings onto indexer X vault items. */
export function mergeXVaultsWithLens(params: {
  readonly indexerVaults: readonly UnclaimedXVault[];
  readonly lensOverviews?: readonly PourLensXVaultOverview[];
  readonly livePrice: LiveHypeUsdStatus;
}): UnclaimedXVault[] {
  const { indexerVaults, lensOverviews, livePrice } = params;
  if (!lensOverviews || lensOverviews.length === 0) {
    return [...indexerVaults];
  }

  const byKey = new Map<string, PourLensXVaultOverview>();
  for (const ov of lensOverviews) {
    const key = `${ov.handleHash.toLowerCase()}:${ov.token.toLowerCase()}:${ov.quoteAsset.toLowerCase()}`;
    byKey.set(key, ov);
  }

  return indexerVaults.map((vault) => {
    const key = `${vault.handleHash.toLowerCase()}:${vault.token.toLowerCase()}:${vault.quoteAsset.toLowerCase()}`;
    const ov = byKey.get(key);
    if (!ov) return vault;

    const usdNum = computeAssetAmountUsd(ov.unclaimed, ov.quoteAsset, livePrice);
    return {
      ...vault,
      boundWallet: ov.boundWallet !== zeroAddress ? getAddress(ov.boundWallet) : null,
      unclaimedAmount: ov.unclaimed.toString(),
      unclaimedUsd: usdNum !== null ? usdNum.toFixed(2) : vault.unclaimedUsd,
      firstAccruedAt: Number(ov.firstAccruedAt),
      expiresAt: Number(ov.expiresAt),
      expired: ov.isExpired,
    };
  });
}
