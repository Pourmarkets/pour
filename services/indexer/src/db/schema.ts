import type { CtoApplicationStatus, FreshnessState } from '@pour/shared';
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

/** 1. Singleton indexer cursor, finalization watermark, and global protocol burn counter. */
export const indexerState = pgTable('indexer_state', {
  id: integer('id').primaryKey().default(1),
  chainId: integer('chain_id').notNull(),
  lastIndexedBlock: bigint('last_indexed_block', { mode: 'bigint' }).notNull(),
  lastIndexedHash: text('last_indexed_hash').notNull(),
  finalizedBlock: bigint('finalized_block', { mode: 'bigint' }).notNull(),
  headBlock: bigint('head_block', { mode: 'bigint' }).notNull(),
  freshnessState: text('freshness_state').$type<FreshnessState>().notNull(),
  totalPourBurned: numeric('total_pour_burned', { precision: 78, scale: 0 }).notNull().default('0'),
  totalLaunches: integer('total_launches').notNull().default(0),
  hypeUsdPrice: numeric('hype_usd_price', { precision: 36, scale: 12 }),
  hypeUsdAsOf: bigint('hype_usd_as_of', { mode: 'number' }),
  quoteUsdPricesJson: text('quote_usd_prices_json'),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

/** 1b. Per-deployment indexer cursor and freshness watermark. */
export const deploymentIndexerState = pgTable('deployment_indexer_state', {
  deployment: text('deployment').primaryKey(),
  chainId: integer('chain_id').notNull(),
  lastIndexedBlock: bigint('last_indexed_block', { mode: 'bigint' }).notNull(),
  lastIndexedHash: text('last_indexed_hash').notNull(),
  finalizedBlock: bigint('finalized_block', { mode: 'bigint' }).notNull(),
  headBlock: bigint('head_block', { mode: 'bigint' }).notNull(),
  freshnessState: text('freshness_state').$type<FreshnessState>().notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

/** 2. Canonical block hashes stored for up to `reorgDepth` ancestor verification and finalization. */
export const indexedBlocks = pgTable(
  'indexed_blocks',
  {
    blockNumber: bigint('block_number', { mode: 'bigint' }).primaryKey(),
    blockHash: text('block_hash').notNull(),
    parentHash: text('parent_hash').notNull(),
    timestamp: bigint('timestamp', { mode: 'number' }).notNull(),
    finalized: boolean('finalized').notNull().default(false),
  },
  (table) => [index('indexed_blocks_finalized_idx').on(table.finalized, table.blockNumber)],
);

/** 3. Launched POUR tokens with immutable vault config, CTO provenance, and rolling market KPIs. */
export const tokens = pgTable(
  'tokens',
  {
    address: text('address').primaryKey(),
    deployment: text('deployment').notNull().default('v4'),
    poolId: text('pool_id').notNull().unique(),
    name: text('name').notNull(),
    symbol: text('symbol').notNull(),
    creator: text('creator').notNull(),
    quoteAsset: text('quote_asset').notNull(),
    vaultMode: integer('vault_mode').notNull(),
    dividendRewardAsset: text('dividend_reward_asset').notNull(),
    xHandleHash: text('x_handle_hash').notNull(),
    xHandle: text('x_handle'),
    isCto: boolean('is_cto').notNull().default(false),
    ctoOriginAddress: text('cto_origin_address'),
    totalFeeBps: integer('total_fee_bps').notNull(),
    feeLocked: boolean('fee_locked').notNull().default(false),
    antiSniperEnabled: boolean('anti_sniper_enabled').notNull().default(false),
    tokenIsCurrency0: boolean('token_is_currency0').notNull().default(true),
    launchedAt: bigint('launched_at', { mode: 'number' }).notNull(),
    launchBlock: bigint('launch_block', { mode: 'bigint' }).notNull(),
    launchTxHash: text('launch_tx_hash').notNull(),
    devTokensOut: numeric('dev_tokens_out', { precision: 78, scale: 0 }).notNull().default('0'),
    sqrtPriceX96: numeric('sqrt_price_x96', { precision: 78, scale: 0 }).notNull().default('0'),
    currentTick: integer('current_tick').notNull().default(0),
    priceQuote: numeric('price_quote', { precision: 78, scale: 24 }).notNull().default('0'),
    priceUsd: numeric('price_usd', { precision: 78, scale: 18 }).notNull().default('0'),
    marketCapUsd: numeric('market_cap_usd', { precision: 78, scale: 18 }).notNull().default('0'),
    volume24hUsd: numeric('volume_24h_usd', { precision: 78, scale: 18 }).notNull().default('0'),
    totalDividendsUsd: numeric('total_dividends_usd', { precision: 78, scale: 18 }).notNull().default('0'),
    totalBurnedTokens: numeric('total_burned_tokens', { precision: 78, scale: 0 }).notNull().default('0'),
    hasImage: boolean('has_image').notNull().default(false),
    pendingCtoLead: text('pending_cto_lead'),
    pendingCtoExecutableAt: bigint('pending_cto_executable_at', { mode: 'number' }),
    pendingCtoSplitsJson: text('pending_cto_splits_json'),
    ctoVetoCooldownUntil: bigint('cto_veto_cooldown_until', { mode: 'number' }),
  },
  (table) => [
    index('tokens_launch_block_idx').on(table.launchBlock),
    index('tokens_launched_at_idx').on(table.launchedAt, table.address),
    index('tokens_market_cap_idx').on(table.marketCapUsd, table.address),
    index('tokens_volume_24h_idx').on(table.volume24hUsd, table.address),
    index('tokens_dividends_idx').on(table.totalDividendsUsd, table.address),
    index('tokens_dividend_reward_idx').on(table.dividendRewardAsset),
    index('tokens_vault_mode_idx').on(table.vaultMode),
    index('tokens_is_cto_idx').on(table.isCto),
    index('tokens_deployment_idx').on(table.deployment),
  ],
);

/** 4. Idempotent Uniswap V4 pool swap records keyed by `txHash:logIndex`. */
export const swaps = pgTable(
  'swaps',
  {
    id: text('id').primaryKey(),
    deployment: text('deployment').notNull().default('v4'),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    blockTimestamp: bigint('block_timestamp', { mode: 'number' }).notNull(),
    txHash: text('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
    poolId: text('pool_id').notNull(),
    tokenAddress: text('token_address').notNull(),
    quoteAsset: text('quote_asset').notNull(),
    trader: text('trader').notNull(),
    referrer: text('referrer'),
    isBuy: boolean('is_buy').notNull(),
    amountToken: numeric('amount_token', { precision: 78, scale: 0 }).notNull(),
    amountQuote: numeric('amount_quote', { precision: 78, scale: 0 }).notNull(),
    priceQuote: numeric('price_quote', { precision: 78, scale: 24 }).notNull(),
    priceUsd: numeric('price_usd', { precision: 78, scale: 18 }).notNull(),
    volumeUsd: numeric('volume_usd', { precision: 78, scale: 18 }).notNull(),
    protocolFee: numeric('protocol_fee', { precision: 78, scale: 0 }).notNull().default('0'),
    creatorFee: numeric('creator_fee', { precision: 78, scale: 0 }).notNull().default('0'),
    referrerFee: numeric('referrer_fee', { precision: 78, scale: 0 }).notNull().default('0'),
    effectiveFeeBps: integer('effective_fee_bps').notNull().default(0),
  },
  (table) => [
    index('swaps_block_number_idx').on(table.blockNumber),
    index('swaps_token_time_idx').on(table.tokenAddress, table.blockTimestamp, table.blockNumber, table.logIndex),
    index('swaps_token_block_idx').on(table.tokenAddress, table.blockNumber, table.logIndex),
    index('swaps_pool_idx').on(table.poolId),
    index('swaps_deployment_block_idx').on(table.deployment, table.blockNumber),
  ],
);

/** 5. 1-minute OHLCV candles keyed by `(token_address, bucket)`. */
export const candles1m = pgTable(
  'candles_1m',
  {
    tokenAddress: text('token_address').notNull(),
    bucket: bigint('bucket', { mode: 'number' }).notNull(),
    open: numeric('open', { precision: 78, scale: 18 }).notNull(),
    high: numeric('high', { precision: 78, scale: 18 }).notNull(),
    low: numeric('low', { precision: 78, scale: 18 }).notNull(),
    close: numeric('close', { precision: 78, scale: 18 }).notNull(),
    volumeQuote: numeric('volume_quote', { precision: 78, scale: 18 }).notNull(),
    volumeUsd: numeric('volume_usd', { precision: 78, scale: 18 }).notNull(),
    trades: integer('trades').notNull(),
    lastBlockNumber: bigint('last_block_number', { mode: 'bigint' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tokenAddress, table.bucket] }),
    index('candles_1m_last_block_idx').on(table.lastBlockNumber),
  ],
);

/** 6. Hard-asset dividend conversion distributions emitted by `HardAssetDividendVault`. */
export const dividendConversions = pgTable(
  'dividend_conversions',
  {
    id: text('id').primaryKey(),
    deployment: text('deployment').notNull().default('v4'),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    blockTimestamp: bigint('block_timestamp', { mode: 'number' }).notNull(),
    tokenAddress: text('token_address').notNull(),
    quoteAsset: text('quote_asset').notNull(),
    rewardAsset: text('reward_asset').notNull(),
    quoteSpent: numeric('quote_spent', { precision: 78, scale: 0 }).notNull(),
    rewardReceived: numeric('reward_received', { precision: 78, scale: 0 }).notNull(),
    amountUsd: numeric('amount_usd', { precision: 78, scale: 18 }).notNull().default('0'),
    viaFiller: boolean('via_filler').notNull().default(false),
    isEmergency: boolean('is_emergency').notNull().default(false),
    txHash: text('tx_hash').notNull(),
  },
  (table) => [
    index('dividend_conversions_block_idx').on(table.blockNumber),
    index('dividend_conversions_token_time_idx').on(table.tokenAddress, table.blockTimestamp),
    index('dividend_conversions_deployment_block_idx').on(table.deployment, table.blockNumber),
  ],
);

/** 7. Per-(handleHash, token, quoteAsset) escrow state from `SocialFeeVault`. */
export const xVaultBalances = pgTable(
  'x_vault_balances',
  {
    handleHash: text('handle_hash').notNull(),
    tokenAddress: text('token_address').notNull(),
    quoteAsset: text('quote_asset').notNull(),
    deployment: text('deployment').notNull().default('v4'),
    xHandle: text('x_handle'),
    boundWallet: text('bound_wallet'),
    boundXUserId: numeric('bound_x_user_id', { precision: 78, scale: 0 }),
    unclaimedAmount: numeric('unclaimed_amount', { precision: 78, scale: 0 }).notNull().default('0'),
    claimedAmount: numeric('claimed_amount', { precision: 78, scale: 0 }).notNull().default('0'),
    expiredBurnedAmount: numeric('expired_burned_amount', { precision: 78, scale: 0 }).notNull().default('0'),
    firstAccruedAt: bigint('first_accrued_at', { mode: 'number' }).notNull().default(0),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull().default(0),
    lastBlockNumber: bigint('last_block_number', { mode: 'bigint' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.handleHash, table.tokenAddress, table.quoteAsset] }),
    index('x_vault_balances_unclaimed_idx').on(table.unclaimedAmount),
    index('x_vault_balances_token_idx').on(table.tokenAddress),
    index('x_vault_balances_block_idx').on(table.lastBlockNumber),
    index('x_vault_balances_deployment_idx').on(table.deployment),
  ],
);

/** 8. Daily 24h UTC native `HYPE` arena epoch state and settlement results (`uint256` epoch strings). */
export const dailyArenaEpochs = pgTable(
  'daily_arena_epochs',
  {
    deployment: text('deployment').notNull().default('v4'),
    epoch: numeric('epoch', { precision: 78, scale: 0 }).notNull(),
    potHype: numeric('pot_hype', { precision: 78, scale: 0 }).notNull().default('0'),
    finalized: boolean('finalized').notNull().default(false),
    leadingToken: text('leading_token'),
    leadingTokenScore: numeric('leading_token_score', { precision: 78, scale: 0 }).notNull().default('0'),
    winnerToken: text('winner_token'),
    buybackAmount: numeric('buyback_amount', { precision: 78, scale: 0 }).notNull().default('0'),
    referrerTotalAwarded: numeric('referrer_total_awarded', { precision: 78, scale: 0 }).notNull().default('0'),
    rolloverAmount: numeric('rollover_amount', { precision: 78, scale: 0 }).notNull().default('0'),
    challengeWindowEnd: numeric('challenge_window_end', { precision: 90, scale: 0 }).notNull(),
    finalizedBlock: bigint('finalized_block', { mode: 'bigint' }),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deployment, table.epoch] }),
    index('daily_arena_epochs_epoch_idx').on(table.epoch),
  ],
);

/** 9. Daily Arena per-epoch token & referrer leaderboard aggregates (`uint256` epoch strings). */
export const dailyArenaEntries = pgTable(
  'daily_arena_entries',
  {
    deployment: text('deployment').notNull().default('v4'),
    epoch: numeric('epoch', { precision: 78, scale: 0 }).notNull(),
    entryType: text('entry_type').$type<'token' | 'referrer'>().notNull(),
    address: text('address').notNull(),
    feesHype: numeric('fees_hype', { precision: 78, scale: 0 }).notNull().default('0'),
    uniqueParticipants: integer('unique_participants').notNull().default(0),
    isCtoBoost: boolean('is_cto_boost').notNull().default(false),
    score: numeric('score', { precision: 78, scale: 0 }).notNull().default('0'),
    proposedRank: integer('proposed_rank'),
    lastBlockNumber: bigint('last_block_number', { mode: 'bigint' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deployment, table.epoch, table.entryType, table.address] }),
    index('daily_arena_entries_score_idx').on(table.epoch, table.entryType, table.score),
    index('daily_arena_entries_block_idx').on(table.lastBlockNumber),
    index('daily_arena_entries_deployment_epoch_idx').on(table.deployment, table.epoch),
  ],
);

/** 10. Validated binary token icon storage served strictly via `/v1/tokens/:addr/image`. */
export const tokenImages = pgTable('token_images', {
  tokenAddress: text('token_address').primaryKey(),
  mimeType: text('mime_type').notNull(),
  sha256: text('sha256').notNull(),
  byteSize: integer('byte_size').notNull(),
  data: bytea('data').notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

/** 10b. Creator-signed off-chain token description and verified social links. */
export const tokenMetadata = pgTable('token_metadata', {
  tokenAddress: text('token_address').primaryKey(),
  description: text('description'),
  xUrl: text('x_url'),
  websiteUrl: text('website_url'),
  telegramUrl: text('telegram_url'),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

/** 11. Pre-mined `0x...901d` EIP-1167 CREATE2 vanity salt pool. */
export const preminedSalts = pgTable(
  'premined_salts',
  {
    userSalt: text('user_salt').primaryKey(),
    predictedAddress: text('predicted_address').notNull().unique(),
    creatorAddress: text('creator_address'),
    reservedAt: bigint('reserved_at', { mode: 'number' }),
    reservationExpiresAt: bigint('reservation_expires_at', { mode: 'number' }),
    consumedTxHash: text('consumed_tx_hash'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [index('premined_salts_available_idx').on(table.consumedTxHash, table.reservationExpiresAt)],
);

/** 12. Inventory conversion fills emitted by `HardAssetFiller`. */
export const fillerFills = pgTable(
  'filler_fills',
  {
    id: text('id').primaryKey(),
    deployment: text('deployment').notNull().default('v4'),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    blockTimestamp: bigint('block_timestamp', { mode: 'number' }).notNull(),
    txHash: text('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
    quoteAsset: text('quote_asset').notNull(),
    rewardAsset: text('reward_asset').notNull(),
    quoteIn: numeric('quote_in', { precision: 78, scale: 0 }).notNull(),
    rewardOut: numeric('reward_out', { precision: 78, scale: 0 }).notNull(),
  },
  (table) => [
    index('filler_fills_block_idx').on(table.blockNumber),
    index('filler_fills_reward_time_idx').on(table.rewardAsset, table.blockTimestamp),
    index('filler_fills_deployment_block_idx').on(table.deployment, table.blockNumber),
  ],
);

/** Canonical decoded event journal supporting deterministic reorg rollback and idempotent replay. */
export const indexedEvents = pgTable(
  'indexed_events',
  {
    id: text('id').primaryKey(),
    deployment: text('deployment').notNull().default('v4'),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    blockTimestamp: bigint('block_timestamp', { mode: 'number' }).notNull(),
    txHash: text('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
    kind: text('kind').notNull(),
    tokenAddress: text('token_address'),
    handleHash: text('handle_hash'),
    epoch: numeric('epoch', { precision: 78, scale: 0 }),
    rolloverEpoch: numeric('rollover_epoch', { precision: 78, scale: 0 }),
    predictMarketId: numeric('predict_market_id', { precision: 78, scale: 0 }),
    alphaVaultAddress: text('alpha_vault_address'),
    payloadJson: text('payload_json').notNull(),
  },
  (table) => [
    index('indexed_events_block_idx').on(table.blockNumber, table.logIndex),
    index('indexed_events_kind_block_idx').on(table.kind, table.blockNumber, table.logIndex),
    index('indexed_events_token_idx').on(table.tokenAddress, table.blockNumber, table.logIndex),
    index('indexed_events_handle_idx').on(table.handleHash, table.blockNumber, table.logIndex),
    index('indexed_events_epoch_idx').on(table.epoch, table.blockNumber, table.logIndex),
    index('indexed_events_rollover_epoch_idx').on(table.rolloverEpoch, table.blockNumber, table.logIndex),
    index('indexed_events_predict_market_idx').on(table.deployment, table.predictMarketId, table.blockNumber, table.logIndex),
    index('indexed_events_alpha_vault_idx').on(table.deployment, table.alphaVaultAddress, table.blockNumber, table.logIndex),
    index('indexed_events_deployment_block_idx').on(table.deployment, table.blockNumber, table.logIndex),
  ],
);

/** 13. Off-chain native CTO takeover applications reconciled against LaunchHook CTO events. */
export const ctoApplications = pgTable(
  'cto_applications',
  {
    id: text('id').primaryKey(),
    tokenAddress: text('token_address').notNull(),
    applicant: text('applicant').notNull(),
    status: text('status').$type<CtoApplicationStatus>().notNull(),
    reason: text('reason').notNull(),
    proofUrl: text('proof_url').notNull(),
    xUrl: text('x_url'),
    websiteUrl: text('website_url'),
    telegramUrl: text('telegram_url'),
    proposedSplitsJson: text('proposed_splits_json').notNull(),
    creatorBalanceWei: text('creator_balance_wei').notNull(),
    applicantBalanceWei: text('applicant_balance_wei').notNull(),
    reviewNote: text('review_note'),
    proposeTxHash: text('propose_tx_hash'),
    executeTxHash: text('execute_tx_hash'),
    executableAt: bigint('executable_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('cto_applications_token_status_idx').on(table.tokenAddress, table.status),
    index('cto_applications_applicant_status_idx').on(table.applicant, table.status),
    index('cto_applications_created_at_idx').on(table.createdAt),
  ],
);

/** 14. PourPredict KNTQ milestone & deathmatch markets keyed by `${deployment}:${marketId}`. */
export const predictMarkets = pgTable(
  'predict_markets',
  {
    id: text('id').primaryKey(),
    deployment: text('deployment').notNull().default('v4'),
    marketId: bigint('market_id', { mode: 'bigint' }).notNull(),
    kind: integer('kind').notNull(),
    tokenA: text('token_a').notNull(),
    tokenB: text('token_b'),
    poolIdA: text('pool_id_a').notNull(),
    poolIdB: text('pool_id_b'),
    tokenAIsCurrency0: boolean('token_a_is_currency0').notNull().default(true),
    tokenBIsCurrency0: boolean('token_b_is_currency0').notNull().default(false),
    startTickA: integer('start_tick_a').notNull().default(0),
    startTickB: integer('start_tick_b').notNull().default(0),
    targetTick: integer('target_tick').notNull().default(0),
    targetTickOffset: integer('target_tick_offset').notNull().default(0),
    startAt: bigint('start_at', { mode: 'number' }).notNull(),
    betCloseAt: bigint('bet_close_at', { mode: 'number' }).notNull(),
    resolveAt: bigint('resolve_at', { mode: 'number' }).notNull(),
    feeBps: integer('fee_bps').notNull().default(300),
    maxTotalPotKntq: numeric('max_total_pot_kntq', { precision: 78, scale: 0 }).notNull().default('0'),
    yesPoolKntq: numeric('yes_pool_kntq', { precision: 78, scale: 0 }).notNull().default('0'),
    noPoolKntq: numeric('no_pool_kntq', { precision: 78, scale: 0 }).notNull().default('0'),
    distributablePotKntq: numeric('distributable_pot_kntq', { precision: 78, scale: 0 }).notNull().default('0'),
    burnFeeKntq: numeric('burn_fee_kntq', { precision: 78, scale: 0 }).notNull().default('0'),
    partnerFeeKntq: numeric('partner_fee_kntq', { precision: 78, scale: 0 }).notNull().default('0'),
    partnerRecipient: text('partner_recipient').notNull(),
    hitCount: integer('hit_count').notNull().default(0),
    lastHitAt: bigint('last_hit_at', { mode: 'number' }).notNull().default(0),
    milestoneHit: boolean('milestone_hit').notNull().default(false),
    startSamplesCount: integer('start_samples_count').notNull().default(0),
    lastStartSampleAt: bigint('last_start_sample_at', { mode: 'number' }).notNull().default(0),
    endSamplesCount: integer('end_samples_count').notNull().default(0),
    lastEndSampleAt: bigint('last_end_sample_at', { mode: 'number' }).notNull().default(0),
    startLocked: boolean('start_locked').notNull().default(false),
    endLocked: boolean('end_locked').notNull().default(false),
    endTickA: integer('end_tick_a').notNull().default(0),
    endTickB: integer('end_tick_b').notNull().default(0),
    outcome: integer('outcome').notNull().default(0),
    createdBlock: bigint('created_block', { mode: 'bigint' }).notNull(),
    resolvedBlock: bigint('resolved_block', { mode: 'bigint' }),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('predict_markets_deployment_outcome_resolve_idx').on(table.deployment, table.outcome, table.resolveAt),
    index('predict_markets_token_a_outcome_idx').on(table.tokenA, table.outcome),
    index('predict_markets_deployment_kind_outcome_idx').on(table.deployment, table.kind, table.outcome),
    index('predict_markets_created_block_idx').on(table.deployment, table.createdBlock),
  ],
);

/** 15. PourPredict bet records keyed by `${txHash}:${logIndex}`. */
export const predictBets = pgTable(
  'predict_bets',
  {
    id: text('id').primaryKey(),
    deployment: text('deployment').notNull().default('v4'),
    marketKey: text('market_key').notNull(),
    marketId: bigint('market_id', { mode: 'bigint' }).notNull(),
    bettor: text('bettor').notNull(),
    side: integer('side').notNull(),
    amountKntq: numeric('amount_kntq', { precision: 78, scale: 0 }).notNull(),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    blockTimestamp: bigint('block_timestamp', { mode: 'number' }).notNull(),
    txHash: text('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
    claimed: boolean('claimed').notNull().default(false),
    claimedPayoutKntq: numeric('claimed_payout_kntq', { precision: 78, scale: 0 }).notNull().default('0'),
    claimedBlock: bigint('claimed_block', { mode: 'bigint' }),
  },
  (table) => [
    index('predict_bets_market_block_idx').on(table.marketKey, table.blockNumber, table.logIndex),
    index('predict_bets_deployment_block_idx').on(table.deployment, table.blockNumber),
    index('predict_bets_bettor_market_idx').on(table.bettor, table.marketKey),
  ],
);

/** 16. PourPredict checkpoint, challenge reset, and deathmatch sample ledger keyed by `${txHash}:${logIndex}`. */
export const predictCheckpoints = pgTable(
  'predict_checkpoints',
  {
    id: text('id').primaryKey(),
    deployment: text('deployment').notNull().default('v4'),
    marketKey: text('market_key').notNull(),
    marketId: bigint('market_id', { mode: 'bigint' }).notNull(),
    eventKind: text('event_kind').$type<'hit' | 'reset' | 'start_sample' | 'end_sample'>().notNull(),
    hitCount: integer('hit_count').notNull(),
    tickA: integer('tick_a').notNull(),
    tickB: integer('tick_b'),
    locked: boolean('locked').notNull().default(false),
    actor: text('actor'),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    blockTimestamp: bigint('block_timestamp', { mode: 'number' }).notNull(),
    txHash: text('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
  },
  (table) => [
    index('predict_checkpoints_market_block_idx').on(table.marketKey, table.blockNumber, table.logIndex),
    index('predict_checkpoints_deployment_block_idx').on(table.deployment, table.blockNumber),
  ],
);

/** 17. PourPredict winnings claims keyed by `${deployment}:${marketId}:${claimerLower}` for exact reorg rollback. */
export const predictClaims = pgTable(
  'predict_claims',
  {
    id: text('id').primaryKey(),
    deployment: text('deployment').notNull().default('v4'),
    marketKey: text('market_key').notNull(),
    marketId: bigint('market_id', { mode: 'bigint' }).notNull(),
    claimer: text('claimer').notNull(),
    payoutKntq: numeric('payout_kntq', { precision: 78, scale: 0 }).notNull(),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    blockTimestamp: bigint('block_timestamp', { mode: 'number' }).notNull(),
    txHash: text('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
  },
  (table) => [
    index('predict_claims_deployment_block_idx').on(table.deployment, table.blockNumber),
    index('predict_claims_market_idx').on(table.marketKey),
    index('predict_claims_claimer_idx').on(table.claimer),
  ],
);

/** 18. PourAlphaVault clone summary and live accounting state keyed by `(deployment, address)`. */
export const alphaVaults = pgTable(
  'alpha_vaults',
  {
    deployment: text('deployment').notNull(),
    address: text('address').notNull(),
    name: text('name').notNull(),
    manager: text('manager').notNull(),
    operator: text('operator').notNull(),
    isAiAgent: boolean('is_ai_agent').notNull(),
    managerSeedKntq: numeric('manager_seed_kntq', { precision: 78, scale: 0 }).notNull(),
    maxTokenWeightBps: integer('max_token_weight_bps').notNull(),
    dailyDrawdownLimitBps: integer('daily_drawdown_limit_bps').notNull(),
    minTokenAgeSec: integer('min_token_age_sec').notNull(),
    tradingKntq: numeric('trading_kntq', { precision: 78, scale: 0 }).notNull(),
    totalOpenCostBasisKntq: numeric('total_open_cost_basis_kntq', { precision: 78, scale: 0 }).notNull().default('0'),
    totalShares: numeric('total_shares', { precision: 78, scale: 0 }).notNull(),
    managerShares: numeric('manager_shares', { precision: 78, scale: 0 }).notNull(),
    navPerShare: numeric('nav_per_share', { precision: 78, scale: 0 }).notNull(),
    highWaterMarkNavPerShare: numeric('high_water_mark_nav_per_share', { precision: 78, scale: 0 }).notNull(),
    epochId: integer('epoch_id').notNull().default(0),
    tradeCount: integer('trade_count').notNull().default(0),
    openPositionsCount: integer('open_positions_count').notNull().default(0),
    operatorPaused: boolean('operator_paused').notNull().default(false),
    pendingDepositsKntq: numeric('pending_deposits_kntq', { precision: 78, scale: 0 }).notNull().default('0'),
    pendingRedeemShares: numeric('pending_redeem_shares', { precision: 78, scale: 0 }).notNull().default('0'),
    managerFeeClaimable: numeric('manager_fee_claimable', { precision: 78, scale: 0 }).notNull().default('0'),
    peakNavPerShare: numeric('peak_nav_per_share', { precision: 78, scale: 0 }).notNull(),
    maxDrawdownBps: integer('max_drawdown_bps').notNull().default(0),
    createdBlock: bigint('created_block', { mode: 'bigint' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedBlock: bigint('updated_block', { mode: 'bigint' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deployment, table.address] }),
    index('alpha_vaults_deployment_created_idx').on(table.deployment, table.createdBlock),
    index('alpha_vaults_deployment_ai_idx').on(table.deployment, table.isAiAgent),
  ],
);

/** 19. PourAlphaVault active open token positions keyed by `(deployment, vaultAddress, token)`. */
export const alphaVaultPositions = pgTable(
  'alpha_vault_positions',
  {
    deployment: text('deployment').notNull(),
    vaultAddress: text('vault_address').notNull(),
    token: text('token').notNull(),
    tokenBalance: text('token_balance').notNull(),
    costBasisKntq: text('cost_basis_kntq').notNull(),
    updatedBlock: bigint('updated_block', { mode: 'bigint' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deployment, table.vaultAddress, table.token] }),
    index('alpha_vault_positions_vault_idx').on(table.deployment, table.vaultAddress),
  ],
);

/** 20. PourAlphaVault executed trade ledger keyed by `(deployment, txHash, logIndex)`. */
export const alphaVaultTrades = pgTable(
  'alpha_vault_trades',
  {
    deployment: text('deployment').notNull(),
    txHash: text('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
    vaultAddress: text('vault_address').notNull(),
    caller: text('caller').notNull(),
    token: text('token').notNull(),
    isBuy: boolean('is_buy').notNull(),
    amountIn: numeric('amount_in', { precision: 78, scale: 0 }).notNull(),
    amountOut: numeric('amount_out', { precision: 78, scale: 0 }).notNull(),
    tradingKntqAfter: numeric('trading_kntq_after', { precision: 78, scale: 0 }).notNull(),
    openPositionsCount: integer('open_positions_count').notNull(),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    timestamp: bigint('timestamp', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deployment, table.txHash, table.logIndex] }),
    index('alpha_vault_trades_vault_block_idx').on(table.deployment, table.vaultAddress, table.blockNumber, table.logIndex),
  ],
);

/** 21. PourAlphaVault per-account shares, queued deposits/redeems, and claimable balances. */
export const alphaVaultRequests = pgTable(
  'alpha_vault_requests',
  {
    deployment: text('deployment').notNull(),
    vaultAddress: text('vault_address').notNull(),
    account: text('account').notNull(),
    shares: numeric('shares', { precision: 78, scale: 0 }).notNull().default('0'),
    shareUnlockAt: bigint('share_unlock_at', { mode: 'number' }).notNull().default(0),
    pendingDepositKntq: numeric('pending_deposit_kntq', { precision: 78, scale: 0 }).notNull().default('0'),
    depositQueueOrder: bigint('deposit_queue_order', { mode: 'bigint' }),
    pendingRedeemShares: numeric('pending_redeem_shares', { precision: 78, scale: 0 }).notNull().default('0'),
    redeemRequestedAt: bigint('redeem_requested_at', { mode: 'number' }),
    redeemQueueOrder: bigint('redeem_queue_order', { mode: 'bigint' }),
    claimableRedeemKntq: numeric('claimable_redeem_kntq', { precision: 78, scale: 0 }).notNull().default('0'),
    updatedBlock: bigint('updated_block', { mode: 'bigint' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deployment, table.vaultAddress, table.account] }),
    index('alpha_vault_requests_account_idx').on(table.account, table.deployment),
  ],
);

/** 22. PourAlphaVault equity curve snapshots keyed by `(deployment, vaultAddress, blockNumber, logIndex)`. */
export const alphaVaultSnapshots = pgTable(
  'alpha_vault_snapshots',
  {
    deployment: text('deployment').notNull(),
    vaultAddress: text('vault_address').notNull(),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    logIndex: integer('log_index').notNull(),
    epochId: integer('epoch_id').notNull(),
    navPerShare: numeric('nav_per_share', { precision: 78, scale: 0 }).notNull(),
    tradingKntq: numeric('trading_kntq', { precision: 78, scale: 0 }).notNull(),
    totalOpenCostBasisKntq: numeric('total_open_cost_basis_kntq', { precision: 78, scale: 0 }).notNull(),
    tvlKntq: numeric('tvl_kntq', { precision: 78, scale: 0 }).notNull(),
    timestamp: bigint('timestamp', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deployment, table.vaultAddress, table.blockNumber, table.logIndex] }),
    index('alpha_vault_snapshots_vault_time_idx').on(table.deployment, table.vaultAddress, table.timestamp),
  ],
);

export type IndexerStateRow = typeof indexerState.$inferSelect;
export type NewIndexerStateRow = typeof indexerState.$inferInsert;
export type DeploymentIndexerStateRow = typeof deploymentIndexerState.$inferSelect;
export type NewDeploymentIndexerStateRow = typeof deploymentIndexerState.$inferInsert;
export type IndexedBlockRow = typeof indexedBlocks.$inferSelect;
export type NewIndexedBlockRow = typeof indexedBlocks.$inferInsert;
export type TokenRow = typeof tokens.$inferSelect;
export type NewTokenRow = typeof tokens.$inferInsert;
export type SwapRow = typeof swaps.$inferSelect;
export type NewSwapRow = typeof swaps.$inferInsert;
export type Candle1mRow = typeof candles1m.$inferSelect;
export type NewCandle1mRow = typeof candles1m.$inferInsert;
export type DividendConversionRow = typeof dividendConversions.$inferSelect;
export type NewDividendConversionRow = typeof dividendConversions.$inferInsert;
export type XVaultBalanceRow = typeof xVaultBalances.$inferSelect;
export type NewXVaultBalanceRow = typeof xVaultBalances.$inferInsert;
export type DailyArenaEpochRow = typeof dailyArenaEpochs.$inferSelect;
export type NewDailyArenaEpochRow = typeof dailyArenaEpochs.$inferInsert;
export type DailyArenaEntryRow = typeof dailyArenaEntries.$inferSelect;
export type NewDailyArenaEntryRow = typeof dailyArenaEntries.$inferInsert;
export type TokenImageRow = typeof tokenImages.$inferSelect;
export type NewTokenImageRow = typeof tokenImages.$inferInsert;
export type TokenMetadataRow = typeof tokenMetadata.$inferSelect;
export type NewTokenMetadataRow = typeof tokenMetadata.$inferInsert;
export type PreminedSaltRow = typeof preminedSalts.$inferSelect;
export type NewPreminedSaltRow = typeof preminedSalts.$inferInsert;
export type IndexedEventRow = typeof indexedEvents.$inferSelect;
export type NewIndexedEventRow = typeof indexedEvents.$inferInsert;
export type FillerFillRow = typeof fillerFills.$inferSelect;
export type NewFillerFillRow = typeof fillerFills.$inferInsert;
export type CtoApplicationRow = typeof ctoApplications.$inferSelect;
export type NewCtoApplicationRow = typeof ctoApplications.$inferInsert;
export type PredictMarketRow = typeof predictMarkets.$inferSelect;
export type NewPredictMarketRow = typeof predictMarkets.$inferInsert;
export type PredictBetRow = typeof predictBets.$inferSelect;
export type NewPredictBetRow = typeof predictBets.$inferInsert;
export type PredictCheckpointRow = typeof predictCheckpoints.$inferSelect;
export type NewPredictCheckpointRow = typeof predictCheckpoints.$inferInsert;
export type PredictClaimRow = typeof predictClaims.$inferSelect;
export type NewPredictClaimRow = typeof predictClaims.$inferInsert;
export type AlphaVaultRow = typeof alphaVaults.$inferSelect;
export type NewAlphaVaultRow = typeof alphaVaults.$inferInsert;
export type AlphaVaultPositionRow = typeof alphaVaultPositions.$inferSelect;
export type NewAlphaVaultPositionRow = typeof alphaVaultPositions.$inferInsert;
export type AlphaVaultTradeRow = typeof alphaVaultTrades.$inferSelect;
export type NewAlphaVaultTradeRow = typeof alphaVaultTrades.$inferInsert;
export type AlphaVaultRequestRow = typeof alphaVaultRequests.$inferSelect;
export type NewAlphaVaultRequestRow = typeof alphaVaultRequests.$inferInsert;
export type AlphaVaultSnapshotRow = typeof alphaVaultSnapshots.$inferSelect;
export type NewAlphaVaultSnapshotRow = typeof alphaVaultSnapshots.$inferInsert;
