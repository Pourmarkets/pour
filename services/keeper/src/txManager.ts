import { type Address, type Hex } from 'viem';

export type KeeperTxPriority = 'arena' | 'routine';

export const DEFAULT_TX_RECEIPT_TIMEOUT_MS = 20_000;
export const DEFAULT_TX_FEE_BUMP_BPS = 12_500n;
export const DEFAULT_TX_MAX_REPLACEMENTS = 3;
export const DEFAULT_TX_POLL_INTERVAL_MS = 1_000;

export interface KeeperTxReceipt {
  readonly transactionHash: Hex;
  readonly status: 'success' | 'reverted';
}

export interface KeeperTxSubmitParams {
  readonly nonce: number;
  readonly gasPrice: bigint;
  readonly attempt: number;
}

export interface KeeperTxManagerLogger {
  warn(message: string): void;
}

export interface KeeperTxManagerOptions {
  readonly accountAddress: Address;
  readonly maxFeePerGasWei: bigint;
  readonly getPendingNonce: (address: Address) => Promise<number>;
  readonly getGasPrice: () => Promise<bigint>;
  readonly getTransactionReceipt: (hash: Hex) => Promise<KeeperTxReceipt | null>;
  readonly receiptTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly feeBumpBps?: bigint;
  readonly maxReplacements?: number;
  readonly logger?: KeeperTxManagerLogger;
  readonly onAlert?: (message: string, key?: string) => void | Promise<void>;
  readonly onResolveAlert?: (key: string, message?: string) => void | Promise<void>;
  readonly sleep?: (ms: number) => Promise<void>;
}

interface QueuedTxJob {
  readonly priority: KeeperTxPriority;
  readonly label: string;
  readonly submit: (params: KeeperTxSubmitParams) => Promise<Hex>;
  readonly resolve: (hash: Hex) => void;
  readonly reject: (err: unknown) => void;
}

function isNonceError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    msg.includes('nonce too low') ||
    msg.includes('nonce has already been used') ||
    msg.includes('invalid nonce') ||
    msg.includes('replacement transaction underpriced')
  );
}

/**
 * Single-key keeper transaction manager providing:
 * - Local nonce tracking synced from pending chain nonce with automatic resync on nonce errors
 * - Strict priority queue (`arena` jobs always run ahead of `routine` jobs)
 * - Same-nonce fee-bump replacement when a transaction is not mined within ~20 s (bounded bump, capped total)
 * - Rate-limited ops alert notifications whenever a replacement happens
 */
export class KeeperTxManager {
  private readonly accountAddress: Address;
  private readonly maxFeePerGasWei: bigint;
  private readonly getPendingNonce: (address: Address) => Promise<number>;
  private readonly getGasPrice: () => Promise<bigint>;
  private readonly getTransactionReceipt: (hash: Hex) => Promise<KeeperTxReceipt | null>;
  private readonly receiptTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly feeBumpBps: bigint;
  private readonly maxReplacements: number;
  private readonly logger: KeeperTxManagerLogger;
  private readonly onAlert?: (message: string, key?: string) => void | Promise<void>;
  private readonly onResolveAlert?: (key: string, message?: string) => void | Promise<void>;
  private readonly sleepFn: (ms: number) => Promise<void>;

  private readonly arenaQueue: QueuedTxJob[] = [];
  private readonly routineQueue: QueuedTxJob[] = [];
  private draining = false;
  private localNonce: number | null = null;

  constructor(options: KeeperTxManagerOptions) {
    this.accountAddress = options.accountAddress;
    this.maxFeePerGasWei = options.maxFeePerGasWei;
    this.getPendingNonce = options.getPendingNonce;
    this.getGasPrice = options.getGasPrice;
    this.getTransactionReceipt = options.getTransactionReceipt;
    this.receiptTimeoutMs = Math.max(50, options.receiptTimeoutMs ?? DEFAULT_TX_RECEIPT_TIMEOUT_MS);
    this.pollIntervalMs = Math.max(10, Math.min(options.pollIntervalMs ?? DEFAULT_TX_POLL_INTERVAL_MS, this.receiptTimeoutMs));
    this.feeBumpBps = options.feeBumpBps ?? DEFAULT_TX_FEE_BUMP_BPS;
    this.maxReplacements = Math.max(0, options.maxReplacements ?? DEFAULT_TX_MAX_REPLACEMENTS);
    this.logger = options.logger ?? console;
    this.onAlert = options.onAlert;
    this.onResolveAlert = options.onResolveAlert;
    this.sleepFn = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Enqueues a transaction for single-key execution; `'arena'` jobs always dequeue before `'routine'` jobs. */
  enqueue(
    priority: KeeperTxPriority,
    label: string,
    submit: (params: KeeperTxSubmitParams) => Promise<Hex>,
  ): Promise<Hex> {
    return new Promise<Hex>((resolve, reject) => {
      const job: QueuedTxJob = { priority, label, submit, resolve, reject };
      if (priority === 'arena') {
        this.arenaQueue.push(job);
      } else {
        this.routineQueue.push(job);
      }
      if (!this.draining) {
        void this.drain();
      }
    });
  }

  /** Returns the current locally tracked nonce (for inspection/testing). */
  getTrackedNonce(): number | null {
    return this.localNonce;
  }

  /** Forces a fresh nonce read from the chain on the next transaction. */
  resetNonce(): void {
    this.localNonce = null;
  }

  private nextJob(): QueuedTxJob | undefined {
    if (this.arenaQueue.length > 0) {
      return this.arenaQueue.shift();
    }
    return this.routineQueue.shift();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (true) {
        const job = this.nextJob();
        if (!job) break;
        try {
          const hash = await this.executeJob(job);
          job.resolve(hash);
        } catch (error: unknown) {
          job.reject(error);
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private async allocateNonce(): Promise<number> {
    if (this.localNonce === null) {
      this.localNonce = await this.getPendingNonce(this.accountAddress);
    }
    return this.localNonce;
  }

  private computeBumpedFee(previousGasPrice: bigint, freshGasPrice: bigint): bigint {
    const bumpedFromPrev = (previousGasPrice * this.feeBumpBps + 9_999n) / 10_000n;
    const minNext = bumpedFromPrev > previousGasPrice ? bumpedFromPrev : previousGasPrice + 1n;
    const candidate = freshGasPrice > minNext ? freshGasPrice : minNext;
    return candidate > this.maxFeePerGasWei ? this.maxFeePerGasWei : candidate;
  }

  private async waitForAnyReceipt(
    hashes: readonly Hex[],
    timeoutMs: number,
  ): Promise<KeeperTxReceipt | null> {
    const started = Date.now();
    while (true) {
      for (const hash of hashes) {
        try {
          const receipt = await this.getTransactionReceipt(hash);
          if (receipt) return receipt;
        } catch {
          // Transient RPC poll error; keep polling within attempt window
        }
      }
      if (Date.now() - started >= timeoutMs) {
        return null;
      }
      const remaining = Math.max(0, timeoutMs - (Date.now() - started));
      await this.sleepFn(Math.min(this.pollIntervalMs, Math.max(1, remaining)));
    }
  }

  private async executeJob(job: QueuedTxJob): Promise<Hex> {
    const baseGasPrice = await this.getGasPrice();
    if (baseGasPrice > this.maxFeePerGasWei) {
      throw new Error(
        `Gas price ${baseGasPrice.toString()} wei exceeds KEEPER_MAX_FEE_PER_GAS_GWEI ceiling (${this.maxFeePerGasWei.toString()} wei)`,
      );
    }

    let nonce = await this.allocateNonce();
    let gasPrice = baseGasPrice > 0n ? baseGasPrice : 1n;
    const submittedHashes: Hex[] = [];
    const alertKey = `tx-replaced:${job.priority}:${nonce}`;
    let replaced = false;

    for (let attempt = 0; attempt <= this.maxReplacements; attempt += 1) {
      if (attempt > 0) {
        let freshGas = gasPrice;
        try {
          freshGas = await this.getGasPrice();
        } catch {
          // Keep previous gas price if fresh read transiently fails
        }
        const nextGasPrice = this.computeBumpedFee(gasPrice, freshGas);
        if (nextGasPrice <= gasPrice) {
          if (submittedHashes.length > 0) {
            const racedReceipt = await this.waitForAnyReceipt(submittedHashes, this.pollIntervalMs);
            if (racedReceipt) {
              this.localNonce = nonce + 1;
              if (replaced && this.onResolveAlert) {
                try {
                  const outcome = racedReceipt.status === 'success' ? 'confirmed' : 'reverted';
                  await this.onResolveAlert(
                    alertKey,
                    `${job.priority} tx ${job.label} (nonce ${nonce}) ${outcome} in ${racedReceipt.transactionHash}`,
                  );
                } catch {
                  // Ignore resolve errors
                }
              }
              if (racedReceipt.status !== 'success') {
                throw new Error(`Transaction ${racedReceipt.transactionHash} reverted on-chain`);
              }
              return racedReceipt.transactionHash;
            }
          }
          this.localNonce = null;
          throw new Error(
            `Stuck ${job.priority} tx (${job.label}, nonce ${nonce}) reached fee ceiling ${this.maxFeePerGasWei.toString()} wei without confirming`,
          );
        }
        const prevHash = submittedHashes[submittedHashes.length - 1] ?? '0x';
        const msg = `[keeper][tx] REPLACING stuck ${job.priority} tx ${prevHash} (${job.label}, nonce ${nonce}, attempt ${attempt}/${this.maxReplacements}): fee ${gasPrice.toString()} -> ${nextGasPrice.toString()} wei`;
        this.logger.warn(msg);
        if (this.onAlert) {
          try {
            await this.onAlert(msg, alertKey);
          } catch {
            // Never let ops alerts block replacement submission
          }
        }
        gasPrice = nextGasPrice;
        replaced = true;
      }

      let txHash: Hex;
      try {
        txHash = await job.submit({ nonce, gasPrice, attempt });
      } catch (error: unknown) {
        if (attempt === 0 && isNonceError(error)) {
          // Re-sync local nonce from chain once before failing
          this.localNonce = await this.getPendingNonce(this.accountAddress);
          nonce = this.localNonce;
          txHash = await job.submit({ nonce, gasPrice, attempt });
        } else {
          // A prior attempt with the same nonce may have mined while we tried to replace
          if (submittedHashes.length > 0) {
            const racedReceipt = await this.waitForAnyReceipt(submittedHashes, this.pollIntervalMs);
            if (racedReceipt) {
              this.localNonce = nonce + 1;
              if (replaced && this.onResolveAlert) {
                try {
                  const outcome = racedReceipt.status === 'success' ? 'confirmed' : 'reverted';
                  await this.onResolveAlert(
                    alertKey,
                    `${job.priority} tx ${job.label} (nonce ${nonce}) ${outcome} in ${racedReceipt.transactionHash}`,
                  );
                } catch {
                  // Ignore resolve errors
                }
              }
              if (racedReceipt.status !== 'success') {
                throw new Error(`Transaction ${racedReceipt.transactionHash} reverted on-chain`);
              }
              return racedReceipt.transactionHash;
            }
          }
          this.localNonce = null;
          throw error;
        }
      }

      submittedHashes.push(txHash);
      const receipt = await this.waitForAnyReceipt(submittedHashes, this.receiptTimeoutMs);
      if (receipt) {
        this.localNonce = nonce + 1;
        if (replaced && this.onResolveAlert) {
          try {
            const outcome = receipt.status === 'success' ? 'confirmed' : 'reverted';
            await this.onResolveAlert(
              alertKey,
              `${job.priority} tx ${job.label} (nonce ${nonce}) ${outcome} in ${receipt.transactionHash}`,
            );
          } catch {
            // Ignore resolve errors
          }
        }
        if (receipt.status !== 'success') {
          throw new Error(`Transaction ${receipt.transactionHash} reverted on-chain`);
        }
        return receipt.transactionHash;
      }
    }

    this.localNonce = null;
    throw new Error(
      `Transaction ${submittedHashes[submittedHashes.length - 1] ?? 'unknown'} (${job.label}, nonce ${nonce}) did not confirm after ${this.maxReplacements} fee-bump replacements`,
    );
  }
}
