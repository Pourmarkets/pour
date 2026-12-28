import {
  DEFAULT_DEPLOYMENT_ID,
  ELYSIUM_INDEXER_DEFAULTS,
  ELYSIUM_ADDRESSES,
  type FreshnessState,
  MAX_CONCURRENCY_LIMIT,
  type RetryOptions,
  createConcurrencyLimiter,
  defaultShouldRetry,
  getDefaultDeployment,
  withRetry,
} from '@pour/shared';
import { type Address, type Hex, type PublicClient, getAddress, zeroAddress, zeroHash } from 'viem';
import type { IndexerConfig, IndexerContractsConfig, IndexerDeploymentConfig } from './config.js';
import {
  type DecodedCtoSplit,
  type DecodedPourEvent,
  type DecoderContracts,
  type RawRpcLog,
  decodePourLog,
  getWatchedAddresses,
} from './decoder.js';
import {
  type MulticallClient,
  batchReadPoolStates,
  batchReadPredictMarkets,
  batchReadTokenMetadata,
} from './multicall.js';
import {
  type LiveHypeUsdQuote,
  type LiveQuoteUsdSnapshot,
  readLiveQuoteUsdPrices,
} from './price.js';
import type { BlockRecord, IndexerStore, PredictMarketMetadataInput, TokenMetadataInput } from './store.js';

const MAX_REORG_RETRIES_PER_CYCLE = 4;
const BATCH_RECOVERY_SUCCESS_THRESHOLD = 2;
export const MIN_LOG_LIMIT_BATCH_SIZE = 50n;
export const MAX_ERROR_BACKOFF_MS = 15_000;
export const PRICE_REFRESH_INTERVAL_MS = 10_000;

export interface RpcBlockHeader {
  readonly number: bigint;
  readonly hash: Hex;
  readonly parentHash: Hex;
  readonly timestamp: number | bigint;
}

export interface IndexerRpcClient {
  getBlockNumber(): Promise<bigint>;
  getLogs(params: {
    fromBlock: bigint;
    toBlock: bigint;
    address?: readonly Address[];
  }): Promise<readonly RawRpcLog[]>;
  getBlock(params: { blockNumber: bigint }): Promise<RpcBlockHeader>;
  call?: MulticallClient['call'];
}

export type CtoSecurityEvent =
  | {
      readonly kind: 'CtoTakeoverProposed';
      readonly poolId: Hex;
      readonly tokenAddress: Address;
      readonly previousCreator: Address;
      readonly proposedLead: Address;
      readonly executableAt: number;
      readonly proposedSplits: readonly DecodedCtoSplit[];
      readonly txHash: Hex;
      readonly blockNumber: bigint;
      readonly blockTimestamp: number;
    }
  | {
      readonly kind: 'CtoTakeoverExecuted';
      readonly poolId: Hex;
      readonly tokenAddress: Address;
      readonly previousCreator: Address;
      readonly newCreator: Address;
      readonly newTeamSplits: readonly DecodedCtoSplit[];
      readonly txHash: Hex;
      readonly blockNumber: bigint;
      readonly blockTimestamp: number;
    }
  | {
      readonly kind: 'CtoTakeoverVetoed';
      readonly poolId: Hex;
      readonly tokenAddress: Address;
      readonly creator: Address;
      readonly cooldownUntil: number;
      readonly txHash: Hex;
      readonly blockNumber: bigint;
      readonly blockTimestamp: number;
    };

/** Formats a structured `[ALERT][cto]` log and Telegram ops alert line for critical CTO lifecycle events. */
export function formatCtoSecurityAlert(event: CtoSecurityEvent): string {
  switch (event.kind) {
    case 'CtoTakeoverProposed':
      return `[ALERT][cto] CtoTakeoverProposed token=${event.tokenAddress} previousCreator=${event.previousCreator} proposedLead=${event.proposedLead} executableAt=${event.executableAt} txHash=${event.txHash}`;
    case 'CtoTakeoverExecuted':
      return `[ALERT][cto] CtoTakeoverExecuted token=${event.tokenAddress} previousCreator=${event.previousCreator} newCreator=${event.newCreator} txHash=${event.txHash}`;
    case 'CtoTakeoverVetoed':
      return `[ALERT][cto] CtoTakeoverVetoed token=${event.tokenAddress} creator=${event.creator} cooldownUntil=${event.cooldownUntil} txHash=${event.txHash}`;
  }
}

function toCtoSecurityEvent(event: DecodedPourEvent): CtoSecurityEvent | null {
  switch (event.kind) {
    case 'CtoTakeoverProposed':
      return {
        kind: 'CtoTakeoverProposed',
        poolId: event.args.poolId,
        tokenAddress: event.args.token,
        previousCreator: event.args.previousCreator,
        proposedLead: event.args.proposedLead,
        executableAt: event.args.executableAt,
        proposedSplits: event.args.proposedSplits,
        txHash: event.txHash,
        blockNumber: event.blockNumber,
        blockTimestamp: event.blockTimestamp,
      };
    case 'CtoTakeoverExecuted':
      return {
        kind: 'CtoTakeoverExecuted',
        poolId: event.args.poolId,
        tokenAddress: event.args.token,
        previousCreator: event.args.previousCreator,
        newCreator: event.args.newCreator,
        newTeamSplits: event.args.newTeamSplits,
        txHash: event.txHash,
        blockNumber: event.blockNumber,
        blockTimestamp: event.blockTimestamp,
      };
    case 'CtoTakeoverVetoed':
      return {
        kind: 'CtoTakeoverVetoed',
        poolId: event.args.poolId,
        tokenAddress: event.args.token,
        creator: event.args.creator,
        cooldownUntil: event.args.cooldownUntil,
        txHash: event.txHash,
        blockNumber: event.blockNumber,
        blockTimestamp: event.blockTimestamp,
      };
    default:
      return null;
  }
}

export interface ElysiumIndexerOptions {
  readonly config: IndexerConfig;
  readonly deployment?: IndexerDeploymentConfig;
  readonly rpc: IndexerRpcClient;
  readonly store: IndexerStore;
  readonly retryOptions?: RetryOptions;
  readonly quoteUsdPrices?: ReadonlyMap<Address, string>;
  readonly readHypeUsdPrice?: () => Promise<LiveHypeUsdQuote | null>;
  readonly readQuoteUsdPrices?: () => Promise<LiveQuoteUsdSnapshot | null>;
  readonly nowMs?: () => number;
  readonly onError?: (error: unknown) => void;
  readonly onCtoSecurityEvent?: (event: CtoSecurityEvent) => void | Promise<void>;
}

export interface SyncCycleResult {
  readonly status: 'idle' | 'synced' | 'reorged';
  readonly headBlock: bigint;
  readonly fromBlock: bigint;
  readonly toBlock: bigint;
  readonly eventsProcessed: number;
  readonly batchSize: bigint;
  readonly reorgedFromBlock?: bigint;
}

/** Maps block lag against `ELYSIUM_INDEXER_DEFAULTS.freshness` (`30 / 150 / 600` blocks). */
export function classifyFreshness(
  lagBlocks: bigint | number,
  thresholds: typeof ELYSIUM_INDEXER_DEFAULTS.freshness = ELYSIUM_INDEXER_DEFAULTS.freshness,
): FreshnessState {
  const lag =
    typeof lagBlocks === 'bigint'
      ? lagBlocks < 0n
        ? 0n
        : lagBlocks
      : BigInt(Math.max(0, Math.floor(lagBlocks)));

  if (lag <= BigInt(thresholds.syncingAbove)) return 'live';
  if (lag <= BigInt(thresholds.delayedAbove)) return 'syncing';
  if (lag <= BigInt(thresholds.staleAbove)) return 'delayed';
  return 'stale';
}

/** Detects RPC `-32017` / `-32005` / HTTP 429 / rate-or-log limit errors across nested causes so the ingester halves `batchSize`. */
export function isLogLimitError(error: unknown, seen: Set<unknown> = new Set()): boolean {
  if (typeof error !== 'object' || error === null || seen.has(error)) {
    return false;
  }
  seen.add(error);

  const record = error as Record<string, unknown>;
  if (
    record.code === -32005 ||
    record.code === '-32005' ||
    record.code === -32017 ||
    record.code === '-32017' ||
    record.code === 429 ||
    record.status === 429 ||
    record.statusCode === 429
  ) {
    return true;
  }

  for (const text of [
    error instanceof Error ? error.message : undefined,
    typeof record.shortMessage === 'string' ? record.shortMessage : undefined,
    typeof record.details === 'string' ? record.details : undefined,
  ]) {
    if (typeof text !== 'string') continue;
    const msg = text.toLowerCase();
    if (
      msg.includes('-32005') ||
      msg.includes('-32017') ||
      msg.includes('10000') ||
      msg.includes('10,000') ||
      msg.includes('query returned more') ||
      msg.includes('too many logs') ||
      msg.includes('too many results') ||
      msg.includes('too many requests') ||
      msg.includes('exceeds max') ||
      msg.includes('block range is too wide') ||
      msg.includes('exceeds max block range') ||
      msg.includes('max block range') ||
      msg.includes('rate limit') ||
      msg.includes('log limit') ||
      msg.includes('block limit') ||
      msg.includes('block range limit') ||
      msg.includes('response size limit') ||
      msg.includes('result limit') ||
      msg.includes('query limit') ||
      msg.includes('request limit') ||
      msg.includes('exceeds defined limit')
    ) {
      return true;
    }
  }

  if (record.cause !== undefined) {
    return isLogLimitError(record.cause, seen);
  }
  return false;
}

function isNextTickLimitError(error: unknown, seen: Set<unknown> = new Set()): boolean {
  if (typeof error !== 'object' || error === null || seen.has(error)) {
    return false;
  }
  seen.add(error);

  const record = error as Record<string, unknown>;
  if (
    record.code === -32017 ||
    record.code === '-32017' ||
    record.code === 429 ||
    record.status === 429 ||
    record.statusCode === 429
  ) {
    return true;
  }
  for (const text of [
    error instanceof Error ? error.message : undefined,
    typeof record.shortMessage === 'string' ? record.shortMessage : undefined,
    typeof record.details === 'string' ? record.details : undefined,
  ]) {
    if (typeof text !== 'string') continue;
    const msg = text.toLowerCase();
    if (
      msg.includes('-32017') ||
      msg.includes('rate limit') ||
      msg.includes('too many requests') ||
      msg.includes('exceeds defined limit')
    ) {
      return true;
    }
  }
  if (record.cause !== undefined) {
    return isNextTickLimitError(record.cause, seen);
  }
  return false;
}

/** Wraps a `viem` `PublicClient` into the minimal `IndexerRpcClient` interface. */
export function createViemIndexerRpcClient(client: PublicClient): IndexerRpcClient {
  return {
    getBlockNumber: () => client.getBlockNumber(),
    async getLogs({ fromBlock, toBlock, address }) {
      const logs = await client.getLogs({
        address: address ? [...address] : undefined,
        fromBlock,
        toBlock,
      });
      return logs.map((log) => {
        if (
          log.blockNumber === null ||
          log.blockHash === null ||
          log.transactionHash === null ||
          log.logIndex === null
        ) {
          throw new Error(
            'Received pending or incomplete RPC log missing blockNumber, blockHash, transactionHash, or logIndex',
          );
        }
        return {
          address: getAddress(log.address),
          topics: [...log.topics],
          data: log.data,
          blockNumber: log.blockNumber,
          blockHash: log.blockHash,
          transactionHash: log.transactionHash,
          logIndex: log.logIndex,
          removed: log.removed,
        };
      });
    },
    async getBlock({ blockNumber }) {
      const block = await client.getBlock({ blockNumber });
      return {
        number: block.number ?? blockNumber,
        hash: (block.hash ?? '0x') as Hex,
        parentHash: block.parentHash,
        timestamp: block.timestamp,
      };
    },
    call: (args) => client.call({ to: args.to, data: args.data }),
  };
}

/**
 * Adaptive Elysium (~100 ms blocks) event ingester with `-32005` batch halving, per-block timestamp hydration,
 * `Multicall3` pool metadata hydration, and atomic deep-reorg rollback (`reorgDepth = 1024`).
 */
export class ElysiumIndexer {
  private readonly config: IndexerConfig;
  readonly deploymentId: string;
  private readonly startBlock: bigint;
  private readonly supportsCto: boolean;
  private readonly contracts: IndexerContractsConfig;
  private readonly rpc: IndexerRpcClient;
  private readonly store: IndexerStore;
  private readonly retryOptions: RetryOptions;
  private readonly baseQuoteUsdPrices: ReadonlyMap<Address, string>;
  private readonly readQuoteUsdPricesFn: () => Promise<LiveQuoteUsdSnapshot | null>;
  private readonly nowMs: () => number;
  private readonly watchedAddresses: readonly Address[];
  private readonly onError?: (error: unknown) => void;
  private readonly onCtoSecurityEvent?: (event: CtoSecurityEvent) => void | Promise<void>;

  private liveHypeUsd: { readonly priceUsd: string; readonly asOf: number } | null = null;
  private liveQuoteUsdPrices: Readonly<Record<Address, string>> | null = null;
  private lastPriceRefreshMs: number | null = null;
  private batchSize: bigint;
  private consecutiveSuccesses = 0;
  private consecutiveErrors = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private activeCyclePromise: Promise<void> | null = null;

  constructor(options: ElysiumIndexerOptions) {
    this.config = options.config;
    const resolvedDeployment =
      options.deployment ??
      (options.config.deployments.length > 0 ? getDefaultDeployment(options.config.deployments) : undefined);
    this.deploymentId = resolvedDeployment?.id ?? DEFAULT_DEPLOYMENT_ID;
    this.startBlock = resolvedDeployment?.startBlock ?? options.config.startBlock;
    this.supportsCto = resolvedDeployment?.supportsCto ?? true;
    this.contracts = resolvedDeployment?.contracts ?? options.config.contracts;
    this.rpc = options.rpc;
    this.store = options.store;
    this.retryOptions = options.retryOptions ?? {};
    this.watchedAddresses = getWatchedAddresses(this.contracts);
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.onError = options.onError;
    this.onCtoSecurityEvent = options.onCtoSecurityEvent;
    this.batchSize = options.config.batchSize;

    const prices = new Map<Address, string>([[ELYSIUM_ADDRESSES.USDC, '1']]);
    if (options.config.nodeEnv === 'test' && options.config.hypeUsdPrice) {
      prices.set(zeroAddress, options.config.hypeUsdPrice);
      prices.set(ELYSIUM_ADDRESSES.WHYPE, options.config.hypeUsdPrice);
    }
    if (options.quoteUsdPrices) {
      for (const [asset, usd] of options.quoteUsdPrices.entries()) {
        prices.set(getAddress(asset), usd);
      }
    }
    this.baseQuoteUsdPrices = prices;
    if (options.readQuoteUsdPrices) {
      this.readQuoteUsdPricesFn = options.readQuoteUsdPrices;
    } else if (options.readHypeUsdPrice) {
      const legacyRead = options.readHypeUsdPrice;
      this.readQuoteUsdPricesFn = async () => {
        const quote = await legacyRead();
        if (!quote) return null;
        return {
          hypeUsdPrice: quote.priceUsd,
          asOf: quote.asOf,
          quoteUsdPrices: {
            [zeroAddress]: quote.priceUsd,
            [ELYSIUM_ADDRESSES.WHYPE]: quote.priceUsd,
            [ELYSIUM_ADDRESSES.USDC]: '1',
          },
        };
      };
    } else {
      this.readQuoteUsdPricesFn = () =>
        readLiveQuoteUsdPrices(this.rpc, { retryOptions: this.retryOptions });
    }
  }

  private async refreshLiveHypeUsd(): Promise<void> {
    const currentMs = this.nowMs();
    const shouldRefresh =
      this.liveHypeUsd === null ||
      this.lastPriceRefreshMs === null ||
      currentMs - this.lastPriceRefreshMs >= PRICE_REFRESH_INTERVAL_MS;
    if (!shouldRefresh) return;

    let snapshot: LiveQuoteUsdSnapshot | null = null;
    try {
      snapshot = await this.readQuoteUsdPricesFn();
    } catch {
      snapshot = null;
    }

    if (snapshot) {
      this.liveHypeUsd = { priceUsd: snapshot.hypeUsdPrice, asOf: snapshot.asOf };
      // Merge into cached map so partial pool/RPC failures never erase previously known USD prices
      this.liveQuoteUsdPrices = {
        ...(this.liveQuoteUsdPrices ?? {}),
        ...snapshot.quoteUsdPrices,
      };
      this.lastPriceRefreshMs = currentMs;
    } else if (this.liveHypeUsd !== null) {
      this.lastPriceRefreshMs = currentMs;
    }
  }

  private getEffectiveQuoteUsdPrices(): ReadonlyMap<Address, string> {
    if (!this.liveHypeUsd && !this.liveQuoteUsdPrices) {
      return this.baseQuoteUsdPrices;
    }
    const merged = new Map<Address, string>(this.baseQuoteUsdPrices);
    if (this.liveHypeUsd) {
      merged.set(zeroAddress, this.liveHypeUsd.priceUsd);
      merged.set(ELYSIUM_ADDRESSES.WHYPE, this.liveHypeUsd.priceUsd);
    }
    if (this.liveQuoteUsdPrices) {
      for (const [asset, usd] of Object.entries(this.liveQuoteUsdPrices)) {
        merged.set(getAddress(asset), usd);
      }
    }
    return merged;
  }

  private getSerializedLiveQuoteUsdPrices(): string | undefined {
    if (!this.liveQuoteUsdPrices) {
      return undefined;
    }
    return JSON.stringify(this.liveQuoteUsdPrices);
  }

  get currentBatchSize(): bigint {
    return this.batchSize;
  }

  get currentPollDelayMs(): number {
    if (this.consecutiveErrors === 0) {
      return this.config.pollIntervalMs;
    }
    const ceiling = Math.max(MAX_ERROR_BACKOFF_MS, this.config.pollIntervalMs);
    const multiplier = 2 ** Math.min(this.consecutiveErrors, 10);
    return Math.min(ceiling, this.config.pollIntervalMs * multiplier);
  }

  /** Walks backwards up to `reorgDepth` stored blocks to find the common ancestor and rolls back orphaned state atomically. */
  async handleReorg(divergedBlock: bigint): Promise<bigint> {
    const earliest = await this.store.getEarliestBlockNumber();
    if (earliest === null) {
      await this.store.rollbackFromBlock(this.startBlock, this.deploymentId);
      return this.startBlock;
    }

    const minFloor = earliest > this.startBlock ? earliest : this.startBlock;

    if (this.store.getRecentBlocksAtOrBefore) {
      const storedBlocks = await this.store.getRecentBlocksAtOrBefore(divergedBlock, this.config.reorgDepth);
      let reachedFloor = storedBlocks.length < this.config.reorgDepth;

      for (const stored of storedBlocks) {
        if (stored.blockNumber < minFloor) {
          reachedFloor = true;
          break;
        }

        const canonical = await withRetry(
          () => this.rpc.getBlock({ blockNumber: stored.blockNumber }),
          this.retryOptions,
        );
        if (canonical.hash.toLowerCase() === stored.blockHash.toLowerCase()) {
          const resumeFrom = stored.blockNumber + 1n;
          await this.store.rollbackFromBlock(resumeFrom, this.deploymentId);
          return resumeFrom;
        }

        if (stored.blockNumber === minFloor) {
          reachedFloor = true;
          break;
        }
      }

      if (reachedFloor) {
        await this.store.rollbackFromBlock(minFloor, this.deploymentId);
        return minFloor;
      }

      throw new Error(
        `Reorg exceeded configured reorgDepth (${this.config.reorgDepth} blocks) starting at block ${divergedBlock}`,
      );
    }

    let cursor = divergedBlock;
    let checked = 0;

    while (cursor >= minFloor && checked < this.config.reorgDepth) {
      checked += 1;
      const stored = await this.store.getBlock(cursor);
      if (!stored) {
        cursor -= 1n;
        continue;
      }

      const canonical = await withRetry(
        () => this.rpc.getBlock({ blockNumber: cursor }),
        this.retryOptions,
      );
      if (canonical.hash.toLowerCase() === stored.blockHash.toLowerCase()) {
        const resumeFrom = cursor + 1n;
        await this.store.rollbackFromBlock(resumeFrom, this.deploymentId);
        return resumeFrom;
      }
      cursor -= 1n;
    }

    if (cursor < minFloor) {
      await this.store.rollbackFromBlock(minFloor, this.deploymentId);
      return minFloor;
    }

    throw new Error(
      `Reorg exceeded configured reorgDepth (${this.config.reorgDepth} blocks) starting at block ${divergedBlock}`,
    );
  }

  /** Executes one adaptive batch sync cycle (including any `-32005` halving or reorg recovery). */
  async syncOnce(): Promise<SyncCycleResult> {
    let headBlock = await withRetry(() => this.rpc.getBlockNumber(), this.retryOptions);
    await this.refreshLiveHypeUsd();
    let state = await this.store.getCursor(this.deploymentId);

    let reorgedFromBlock: bigint | undefined;

    if (state && headBlock < state.lastIndexedBlock) {
      const resumeFrom = await this.handleReorg(headBlock);
      reorgedFromBlock = resumeFrom;
      state = await this.store.getCursor(this.deploymentId);
    } else if (state && headBlock === state.lastIndexedBlock) {
      const tipBlock = await withRetry(() => this.rpc.getBlock({ blockNumber: headBlock }), this.retryOptions);
      if (tipBlock.hash.toLowerCase() !== state.lastIndexedHash.toLowerCase()) {
        const resumeFrom = await this.handleReorg(headBlock);
        reorgedFromBlock = resumeFrom;
        state = await this.store.getCursor(this.deploymentId);
      }
    }

    let fromBlock = state ? state.lastIndexedBlock + 1n : this.startBlock;

    if (fromBlock > headBlock) {
      const finalizedBlock = this.computeFinalizedBlock(headBlock, state?.lastIndexedBlock ?? headBlock);
      await this.store.updateSyncStatus({
        deployment: this.deploymentId,
        chainId: this.config.chainId,
        headBlock,
        finalizedBlock,
        freshnessState: 'live',
        hypeUsdPrice: this.liveHypeUsd?.priceUsd,
        hypeUsdAsOf: this.liveHypeUsd?.asOf,
        quoteUsdPricesJson: this.getSerializedLiveQuoteUsdPrices(),
        updatedAt: Math.floor(Date.now() / 1000),
      });
      return {
        status: reorgedFromBlock !== undefined ? 'reorged' : 'idle',
        headBlock,
        fromBlock,
        toBlock: headBlock,
        eventsProcessed: 0,
        batchSize: this.batchSize,
        reorgedFromBlock,
      };
    }

    for (let reorgAttempt = 0; reorgAttempt < MAX_REORG_RETRIES_PER_CYCLE; reorgAttempt += 1) {
      const { toBlock, logs, alphaVaults } = await this.fetchLogsAdaptive(fromBlock, headBlock);
      const batchContracts: DecoderContracts =
        alphaVaults.size > 0 ? { ...this.contracts, alphaVaults } : this.contracts;
      const relevantLogs = await this.filterRelevantLogs(logs);
      const headers = await this.hydrateBlockHeaders(fromBlock, toBlock, relevantLogs);

      // Verify parentHash continuity against deployment_indexer_state.lastIndexedHash (fallback to stored block)
      if (state && fromBlock === state.lastIndexedBlock + 1n) {
        const expectedPrevHash =
          state.lastIndexedHash !== zeroHash
            ? state.lastIndexedHash
            : ((await this.store.getBlock(state.lastIndexedBlock))?.blockHash ?? null);
        const firstHeader = headers.get(fromBlock);
        if (
          expectedPrevHash &&
          firstHeader &&
          firstHeader.parentHash.toLowerCase() !== expectedPrevHash.toLowerCase()
        ) {
          const resumeFrom = await this.handleReorg(state.lastIndexedBlock);
          reorgedFromBlock = reorgedFromBlock ?? resumeFrom;
          state = await this.store.getCursor(this.deploymentId);
          headBlock = await withRetry(() => this.rpc.getBlockNumber(), this.retryOptions);
          fromBlock = resumeFrom;
          continue;
        }
      }

      // Verify intra-batch parent chain for any contiguous block numbers fetched together
      const sortedHeaderNums = [...headers.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      let intraBatchBroken = false;
      for (let i = 1; i < sortedHeaderNums.length; i += 1) {
        const prevNum = sortedHeaderNums[i - 1]!;
        const currNum = sortedHeaderNums[i]!;
        if (currNum === prevNum + 1n) {
          const prevHdr = headers.get(prevNum)!;
          const currHdr = headers.get(currNum)!;
          if (currHdr.parentHash.toLowerCase() !== prevHdr.blockHash.toLowerCase()) {
            intraBatchBroken = true;
            break;
          }
        }
      }
      if (intraBatchBroken) {
        headBlock = await withRetry(() => this.rpc.getBlockNumber(), this.retryOptions);
        continue;
      }

      // Verify log.blockHash consistency against hydrated headers, then decode using exact block timestamp
      let logBlockHashMismatch = false;
      const decodedEvents: DecodedPourEvent[] = [];
      for (const log of relevantLogs) {
        const header = headers.get(log.blockNumber);
        if (!header) {
          throw new Error(`Missing hydrated block header for block ${log.blockNumber}`);
        }
        if (log.blockHash && log.blockHash.toLowerCase() !== header.blockHash.toLowerCase()) {
          logBlockHashMismatch = true;
          break;
        }
        const decoded = decodePourLog(log, batchContracts, header.timestamp);
        if (decoded) {
          decodedEvents.push(decoded);
        }
      }
      if (logBlockHashMismatch) {
        headBlock = await withRetry(() => this.rpc.getBlockNumber(), this.retryOptions);
        continue;
      }

      const [tokenMetadata, predictMarketMetadata] = await Promise.all([
        this.hydrateTokenMetadata(decodedEvents),
        this.hydratePredictMarketMetadata(decodedEvents),
      ]);
      const blocks: BlockRecord[] = sortedHeaderNums.map((num) => headers.get(num)!);
      const finalizedBlock = this.computeFinalizedBlock(headBlock, toBlock);
      const freshnessState = classifyFreshness(headBlock - toBlock, this.config.freshness);

      await this.store.applyBatch({
        deployment: this.deploymentId,
        chainId: this.config.chainId,
        headBlock,
        finalizedBlock,
        freshnessState,
        blocks,
        events: decodedEvents,
        tokenMetadata,
        predictMarketMetadata,
        quoteUsdPrices: this.getEffectiveQuoteUsdPrices(),
        hypeUsdPrice: this.liveHypeUsd?.priceUsd,
        hypeUsdAsOf: this.liveHypeUsd?.asOf,
        quoteUsdPricesJson: this.getSerializedLiveQuoteUsdPrices(),
      });
      if (this.supportsCto) {
        await this.emitCtoSecurityAlerts(decodedEvents);
      }

      this.consecutiveSuccesses += 1;
      if (
        this.batchSize < this.config.batchSize &&
        this.consecutiveSuccesses >= BATCH_RECOVERY_SUCCESS_THRESHOLD
      ) {
        const doubled = this.batchSize * 2n;
        this.batchSize = doubled > this.config.batchSize ? this.config.batchSize : doubled;
        this.consecutiveSuccesses = 0;
      }

      return {
        status: reorgedFromBlock !== undefined ? 'reorged' : 'synced',
        headBlock,
        fromBlock,
        toBlock,
        eventsProcessed: decodedEvents.length,
        batchSize: this.batchSize,
        reorgedFromBlock,
      };
    }

    throw new Error(`Exceeded maximum reorg recovery retries (${MAX_REORG_RETRIES_PER_CYCLE}) in one sync cycle`);
  }

  /** Advances continuously up to `headBlock` (capped at `maxBatches` per poll tick). */
  async syncToHead(maxBatches: number = 100): Promise<SyncCycleResult> {
    let lastResult = await this.syncOnce();
    let batches = 1;
    while (batches < maxBatches && lastResult.toBlock < lastResult.headBlock) {
      lastResult = await this.syncOnce();
      batches += 1;
    }
    return lastResult;
  }

  /** Starts the non-overlapping polling loop at `config.pollIntervalMs`. */
  async start(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    await this.runTick(1);
  }

  /** Stops polling and awaits any active database/RPC cycle before returning. */
  async stop(): Promise<void> {
    this.running = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.activeCyclePromise) {
      await this.activeCyclePromise;
    }
  }

  private async runTick(maxBatches: number = 100): Promise<void> {
    if (!this.running) return;
    let catchingUp = false;
    const cycle = (async () => {
      try {
        const result = await this.syncToHead(maxBatches);
        catchingUp = result.toBlock < result.headBlock;
        this.consecutiveErrors = 0;
      } catch (error) {
        this.consecutiveErrors += 1;
        this.onError?.(error);
      }
    })();
    this.activeCyclePromise = cycle;
    await cycle;
    this.activeCyclePromise = null;

    if (this.running) {
      const delayMs = catchingUp && this.consecutiveErrors === 0 ? 100 : this.currentPollDelayMs;
      this.timer = setTimeout(() => {
        void this.runTick();
      }, delayMs);
    }
  }

  /** Drops unrelated shared-PoolManager logs before block-header hydration to avoid fetching third-party swap blocks. */
  private async filterRelevantLogs(logs: readonly RawRpcLog[]): Promise<readonly RawRpcLog[]> {
    if (logs.length === 0) return logs;
    const poolManagerLower = this.contracts.poolManager.toLowerCase();
    const nonPoolManager: RawRpcLog[] = [];
    const poolManagerLogs: RawRpcLog[] = [];
    const batchPoolIds = new Set<string>();

    for (const log of logs) {
      if (log.address.toLowerCase() === poolManagerLower) {
        poolManagerLogs.push(log);
        continue;
      }
      nonPoolManager.push(log);
      const preview = decodePourLog(log, this.contracts, 0);
      if (preview && (preview.kind === 'TokenLaunched' || preview.kind === 'PoolRegistered')) {
        batchPoolIds.add(preview.args.poolId.toLowerCase());
      }
    }

    if (poolManagerLogs.length === 0) return nonPoolManager;

    const knownPoolIds = this.store.getKnownPoolIds
      ? await this.store.getKnownPoolIds(this.deploymentId)
      : null;

    const kept: RawRpcLog[] = [...nonPoolManager];
    for (const log of poolManagerLogs) {
      const preview = decodePourLog(log, this.contracts, 0);
      if (!preview || (preview.kind !== 'PoolSwap' && preview.kind !== 'PoolInitialized')) continue;
      const poolIdLower = preview.args.id.toLowerCase();
      if (knownPoolIds === null || knownPoolIds.has(poolIdLower as Hex) || batchPoolIds.has(poolIdLower)) {
        kept.push(log);
      }
    }
    return kept;
  }

  private async emitCtoSecurityAlerts(events: readonly DecodedPourEvent[]): Promise<void> {
    for (const rawEvent of events) {
      const alert = toCtoSecurityEvent(rawEvent);
      if (!alert) continue;
      console.warn(formatCtoSecurityAlert(alert));
      if (!this.onCtoSecurityEvent) continue;
      try {
        await this.onCtoSecurityEvent(alert);
      } catch (error) {
        this.onError?.(error);
      }
    }
  }

  private computeFinalizedBlock(headBlock: bigint, indexedBlock: bigint): bigint {
    const conf = BigInt(this.config.confirmations);
    const finalized = headBlock >= conf ? headBlock - conf : 0n;
    return finalized <= indexedBlock ? finalized : indexedBlock;
  }

  private async fetchLogsAdaptive(
    fromBlock: bigint,
    headBlock: bigint,
  ): Promise<{ readonly toBlock: bigint; readonly logs: readonly RawRpcLog[]; readonly alphaVaults: ReadonlySet<Address> }> {
    const knownVaults =
      this.contracts.pourAlphaVaultFactory && this.store.getKnownAlphaVaults
        ? await this.store.getKnownAlphaVaults(this.deploymentId)
        : new Set<Address>();
    const addresses =
      knownVaults.size > 0 ? [...new Set([...this.watchedAddresses, ...knownVaults])] : this.watchedAddresses;
    const factoryLower = this.contracts.pourAlphaVaultFactory?.toLowerCase() ?? null;

    for (;;) {
      const candidateEnd = fromBlock + this.batchSize - 1n;
      const toBlock = candidateEnd < headBlock ? candidateEnd : headBlock;
      const span = toBlock - fromBlock + 1n;

      const shouldRetryForSpan = (error: unknown, attempt: number): boolean => {
        if (isLogLimitError(error)) {
          return span <= 1n ? defaultShouldRetry(error) : false;
        }
        if (this.retryOptions.shouldRetry) {
          return this.retryOptions.shouldRetry(error, attempt);
        }
        return defaultShouldRetry(error);
      };

      try {
        const logs = await withRetry(
          () =>
            this.rpc.getLogs({
              fromBlock,
              toBlock,
              address: addresses,
            }),
          {
            ...this.retryOptions,
            shouldRetry: shouldRetryForSpan,
          },
        );
        const allVaults = new Set<Address>(knownVaults);
        const newVaults: Address[] = [];
        if (factoryLower) {
          for (const log of logs) {
            if (log.address.toLowerCase() !== factoryLower) continue;
            const preview = decodePourLog(log, this.contracts, 0);
            if (preview?.kind === 'VaultCreated') {
              const vaultAddr = getAddress(preview.args.vault);
              if (!allVaults.has(vaultAddr)) {
                allVaults.add(vaultAddr);
                newVaults.push(vaultAddr);
              }
            }
          }
        }
        if (newVaults.length === 0) {
          return { toBlock, logs, alphaVaults: allVaults };
        }
        const cloneLogs = await withRetry(
          () =>
            this.rpc.getLogs({
              fromBlock,
              toBlock,
              address: newVaults,
            }),
          {
            ...this.retryOptions,
            shouldRetry: shouldRetryForSpan,
          },
        );
        const seenLogKeys = new Set<string>();
        const merged: RawRpcLog[] = [];
        for (const entry of [...logs, ...cloneLogs]) {
          const key = `${entry.transactionHash.toLowerCase()}:${entry.logIndex}`;
          if (seenLogKeys.has(key)) continue;
          seenLogKeys.add(key);
          merged.push(entry);
        }
        merged.sort((a, b) =>
          a.blockNumber < b.blockNumber ? -1 : a.blockNumber > b.blockNumber ? 1 : a.logIndex - b.logIndex,
        );
        return { toBlock, logs: merged, alphaVaults: allVaults };
      } catch (error) {
        if (isLogLimitError(error)) {
          if (isNextTickLimitError(error)) {
            // Halve batchSize rather than span so a single 429 at head never collapses batchSize straight to 50.
            const halved = (span < this.batchSize ? this.batchSize : span) / 2n;
            this.batchSize = halved >= MIN_LOG_LIMIT_BATCH_SIZE ? halved : MIN_LOG_LIMIT_BATCH_SIZE;
            this.consecutiveSuccesses = 0;
            // Defer retry to the next poll tick so rate/range-limited RPCs are never tight-looped.
            throw error;
          }
          if (span <= 1n) {
            const msg = error instanceof Error ? error.message : String(error);
            throw new Error(`RPC log limit exceeded for single block ${fromBlock}: ${msg}`);
          }
          const halved = span / 2n;
          this.batchSize = halved >= 1n ? halved : 1n;
          this.consecutiveSuccesses = 0;
          continue;
        }
        throw error;
      }
    }
  }

  private async hydrateBlockHeaders(
    fromBlock: bigint,
    toBlock: bigint,
    logs: readonly RawRpcLog[],
  ): Promise<Map<bigint, BlockRecord>> {
    const uniqueNumbers = new Set<bigint>([fromBlock, toBlock]);
    for (const log of logs) {
      uniqueNumbers.add(log.blockNumber);
    }

    const sortedNumbers = [...uniqueNumbers].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const limiter = createConcurrencyLimiter(MAX_CONCURRENCY_LIMIT);

    const headers = await Promise.all(
      sortedNumbers.map((blockNumber) =>
        limiter(() =>
          withRetry(async () => {
            const raw = await this.rpc.getBlock({ blockNumber });
            return {
              blockNumber: raw.number,
              blockHash: raw.hash.toLowerCase() as Hex,
              parentHash: raw.parentHash.toLowerCase() as Hex,
              timestamp: Number(raw.timestamp),
            } satisfies BlockRecord;
          }, this.retryOptions),
        ),
      ),
    );

    const byNumber = new Map<bigint, BlockRecord>();
    for (const header of headers) {
      byNumber.set(header.blockNumber, header);
    }
    return byNumber;
  }

  private async hydrateTokenMetadata(
    events: readonly DecodedPourEvent[],
  ): Promise<Map<Hex, TokenMetadataInput>> {
    const result = new Map<Hex, TokenMetadataInput>();
    if (!this.rpc.call) {
      return result;
    }

    const poolToToken = new Map<Hex, Address>();
    for (const event of events) {
      if (event.kind === 'PoolRegistered' || event.kind === 'TokenLaunched') {
        poolToToken.set(event.args.poolId.toLowerCase() as Hex, getAddress(event.args.token));
      }
    }
    if (poolToToken.size === 0) {
      return result;
    }

    const multicallClient: MulticallClient = { call: this.rpc.call };
    const poolIds = [...poolToToken.keys()];
    const tokenAddresses = [...new Set(poolToToken.values())];

    const [poolStates, tokenMeta] = await Promise.all([
      batchReadPoolStates(multicallClient, this.contracts.launchHook, poolIds, {
        retryOptions: this.retryOptions,
      }),
      batchReadTokenMetadata(multicallClient, tokenAddresses, {
        retryOptions: this.retryOptions,
      }),
    ]);

    for (const [poolId, tokenAddr] of poolToToken.entries()) {
      const poolState = poolStates.get(poolId);
      const meta = tokenMeta.get(tokenAddr);
      if (!poolState && !meta) continue;

      result.set(poolId, {
        poolId,
        name: meta?.name ?? 'POUR Token',
        symbol: meta?.symbol ?? 'POUR',
        dividendRewardAsset: poolState?.dividendRewardAsset,
        xHandleHash: poolState?.xHandleHash,
        antiSniperEnabled: poolState?.antiSniperEnabled,
        feeLocked: poolState?.feeLocked,
        isCto: poolState?.isCto,
      });
    }

    return result;
  }

  private async hydratePredictMarketMetadata(
    events: readonly DecodedPourEvent[],
  ): Promise<Map<string, PredictMarketMetadataInput>> {
    const result = new Map<string, PredictMarketMetadataInput>();
    if (!this.rpc.call || !this.contracts.pourPredict) {
      return result;
    }

    const createdMarketIds: bigint[] = [];
    const seen = new Set<string>();
    for (const event of events) {
      if (event.kind === 'MilestoneMarketCreated' || event.kind === 'DeathmatchMarketCreated') {
        const key = event.args.marketId.toString();
        if (!seen.has(key)) {
          seen.add(key);
          createdMarketIds.push(event.args.marketId);
        }
      }
    }
    if (createdMarketIds.length === 0) {
      return result;
    }

    const multicallClient: MulticallClient = { call: this.rpc.call };
    return batchReadPredictMarkets(multicallClient, this.contracts.pourPredict, createdMarketIds, {
      retryOptions: this.retryOptions,
    });
  }
}
