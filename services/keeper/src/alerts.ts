import { withRetry } from '@pour/shared';
import { type Address, formatEther } from 'viem';
import { DEFAULT_LOW_GAS_ALERT_COOLDOWN_MS, DEFAULT_LOW_GAS_THRESHOLD_WEI } from './config.js';

export const DEFAULT_OPS_ALERT_COOLDOWN_MS = 15 * 60_000;
export const DEFAULT_MAX_ALERTS_PER_MINUTE = 10;
const GLOBAL_RATE_WINDOW_MS = 60_000;
const MAX_OPS_BUCKETS = 500;
const STALE_OPS_BUCKET_MS = 24 * 60 * 60_000;

export interface AlerterLogger {
  warn(message: string): void;
}

export interface LowGasAlerterOptions {
  readonly chainId: number;
  readonly thresholdWei?: bigint;
  readonly cooldownMs?: number;
  readonly opsCooldownMs?: number;
  readonly maxAlertsPerMinute?: number;
  readonly telegramBotToken?: string | null;
  readonly telegramChatId?: string | null;
  readonly dryRun?: boolean;
  readonly nowMs?: () => number;
  readonly fetchImpl?: typeof fetch;
  readonly logger?: AlerterLogger;
}

export interface GasCheckResult {
  readonly keeperAddress: Address;
  readonly balanceWei: bigint;
  readonly balanceHype: string;
  readonly thresholdWei: bigint;
  readonly isLow: boolean;
  readonly alertStatus:
    | 'ok'
    | 'sent_low_gas'
    | 'sent_recovered'
    | 'suppressed_cooldown'
    | 'skipped_dry_run'
    | 'skipped_unconfigured'
    | 'failed_delivery';
}

interface OpsAlertBucket {
  active: boolean;
  lastSentAtMs: number | null;
  lastFailedAtMs: number | null;
  lastSeenAtMs: number;
  suppressedCount: number;
  lastMessage: string;
}

function createHttpError(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

function deriveFallbackKey(message: string): string {
  return `ops:${message.trim().slice(0, 64)}`;
}

/** Rate-limited internal ops Telegram alerter with per-key 15-minute cooldowns, held-back counts, global per-minute cap, and single resolved notifications. */
export class LowGasAlerter {
  private readonly chainId: number;
  private readonly thresholdWei: bigint;
  private readonly cooldownMs: number;
  private readonly opsCooldownMs: number;
  private readonly maxAlertsPerMinute: number;
  private readonly telegramBotToken: string | null;
  private readonly telegramChatId: string | null;
  private readonly dryRun: boolean;
  private readonly nowMs: () => number;
  private readonly fetchImpl: typeof fetch;
  private readonly logger: AlerterLogger;

  private lastAlertSentAtMs: number | null = null;
  private lastLogWarnAtMs: number | null = null;
  private lastAttemptFailedAtMs: number | null = null;
  private inLowGasState = false;
  private readonly failureBackoffMs = 60_000;
  private readonly opsBuckets = new Map<string, OpsAlertBucket>();
  private readonly globalSendTimestamps: number[] = [];

  constructor(options: LowGasAlerterOptions) {
    this.chainId = options.chainId;
    this.thresholdWei = options.thresholdWei ?? DEFAULT_LOW_GAS_THRESHOLD_WEI;
    this.cooldownMs = options.cooldownMs ?? DEFAULT_LOW_GAS_ALERT_COOLDOWN_MS;
    this.opsCooldownMs = options.opsCooldownMs ?? DEFAULT_OPS_ALERT_COOLDOWN_MS;
    this.maxAlertsPerMinute = Math.max(1, options.maxAlertsPerMinute ?? DEFAULT_MAX_ALERTS_PER_MINUTE);
    this.telegramBotToken = options.telegramBotToken ?? null;
    this.telegramChatId = options.telegramChatId ?? null;
    this.dryRun = options.dryRun ?? false;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.logger = options.logger ?? console;
  }

  private pruneGlobalWindow(now: number): void {
    const cutoff = now - GLOBAL_RATE_WINDOW_MS;
    while (this.globalSendTimestamps.length > 0 && this.globalSendTimestamps[0]! <= cutoff) {
      this.globalSendTimestamps.shift();
    }
  }

  private isGlobalCapReached(now: number): boolean {
    this.pruneGlobalWindow(now);
    return this.globalSendTimestamps.length >= this.maxAlertsPerMinute;
  }

  private recordGlobalSend(now: number): void {
    this.pruneGlobalWindow(now);
    this.globalSendTimestamps.push(now);
  }

  private pruneOpsBuckets(now: number): void {
    if (this.opsBuckets.size <= MAX_OPS_BUCKETS) return;
    const staleCutoff = now - STALE_OPS_BUCKET_MS;
    for (const [k, bucket] of this.opsBuckets) {
      if (!bucket.active || bucket.lastSeenAtMs < staleCutoff) {
        this.opsBuckets.delete(k);
      }
    }
    if (this.opsBuckets.size > MAX_OPS_BUCKETS) {
      for (const k of this.opsBuckets.keys()) {
        if (this.opsBuckets.size <= MAX_OPS_BUCKETS) break;
        this.opsBuckets.delete(k);
      }
    }
  }

  /**
   * Keyed rate-limited operational alert:
   * - Sends the first occurrence for `key` immediately (subject to global per-minute cap).
   * - Suppresses repeat alerts for `key` within `opsCooldownMs` (default 15 minutes), counting held-back events.
   * - On failed Telegram delivery, retries after `failureBackoffMs` (60s) instead of waiting the full cooldown.
   * - Includes the held-back summary count on the next alert after the cooldown window elapses.
   */
  async sendOpsAlert(message: string, key?: string): Promise<boolean> {
    const resolvedKey = key && key.trim().length > 0 ? key.trim() : deriveFallbackKey(message);
    const now = this.nowMs();
    const existing = this.opsBuckets.get(resolvedKey);

    if (existing && existing.active) {
      existing.lastSeenAtMs = now;
      if (existing.lastSentAtMs !== null && now - existing.lastSentAtMs < this.opsCooldownMs) {
        existing.suppressedCount += 1;
        existing.lastMessage = message;
        return false;
      }
      if (existing.lastFailedAtMs !== null && now - existing.lastFailedAtMs < this.failureBackoffMs) {
        existing.suppressedCount += 1;
        existing.lastMessage = message;
        return false;
      }
      if (this.isGlobalCapReached(now)) {
        existing.suppressedCount += 1;
        existing.lastMessage = message;
        return false;
      }
      const windowMin = Math.max(1, Math.round(this.opsCooldownMs / 60_000));
      const summary =
        existing.suppressedCount > 0
          ? `${message} (${existing.suppressedCount} times in the last ${windowMin} min)`
          : message;

      this.logger.warn(summary);
      existing.lastMessage = message;

      if (this.dryRun || !this.telegramBotToken || !this.telegramChatId) {
        existing.lastSentAtMs = now;
        existing.lastFailedAtMs = null;
        existing.suppressedCount = 0;
        return false;
      }
      this.recordGlobalSend(now);
      const ok = await this.postTelegram(`[POUR Keeper Ops] ${summary}`);
      if (ok) {
        existing.lastSentAtMs = now;
        existing.lastFailedAtMs = null;
        existing.suppressedCount = 0;
      } else {
        existing.lastFailedAtMs = now;
      }
      return ok;
    }

    if (this.isGlobalCapReached(now)) {
      this.opsBuckets.set(resolvedKey, {
        active: true,
        lastSentAtMs: null,
        lastFailedAtMs: null,
        lastSeenAtMs: now,
        suppressedCount: 1,
        lastMessage: message,
      });
      this.pruneOpsBuckets(now);
      return false;
    }

    this.logger.warn(message);
    if (this.dryRun || !this.telegramBotToken || !this.telegramChatId) {
      this.opsBuckets.set(resolvedKey, {
        active: true,
        lastSentAtMs: now,
        lastFailedAtMs: null,
        lastSeenAtMs: now,
        suppressedCount: 0,
        lastMessage: message,
      });
      this.pruneOpsBuckets(now);
      return false;
    }

    const bucket: OpsAlertBucket = {
      active: true,
      lastSentAtMs: null,
      lastFailedAtMs: null,
      lastSeenAtMs: now,
      suppressedCount: 0,
      lastMessage: message,
    };
    this.opsBuckets.set(resolvedKey, bucket);
    this.pruneOpsBuckets(now);
    this.recordGlobalSend(now);
    const ok = await this.postTelegram(`[POUR Keeper Ops] ${message}`);
    if (ok) {
      bucket.lastSentAtMs = now;
      bucket.lastFailedAtMs = null;
    } else {
      bucket.lastFailedAtMs = now;
    }
    return ok;
  }

  /** Emits a single "resolved" notification when an active keyed alert condition clears. */
  async resolveOpsAlert(key: string, message?: string): Promise<boolean> {
    const resolvedKey = key.trim();
    const existing = this.opsBuckets.get(resolvedKey);
    if (!existing || !existing.active) {
      return false;
    }

    const now = this.nowMs();
    const suppressedBeforeClear = existing.suppressedCount;
    this.opsBuckets.delete(resolvedKey);

    const baseDetail = message ?? existing.lastMessage;
    const summary =
      suppressedBeforeClear > 0
        ? `RESOLVED [${resolvedKey}]: ${baseDetail} (${suppressedBeforeClear} suppressed before recovery)`
        : `RESOLVED [${resolvedKey}]: ${baseDetail}`;

    this.logger.warn(summary);
    if (this.dryRun || !this.telegramBotToken || !this.telegramChatId) {
      return false;
    }
    if (this.isGlobalCapReached(now)) {
      return false;
    }
    this.recordGlobalSend(now);
    return this.postTelegram(`[POUR Keeper Ops] ${summary}`);
  }

  private async postTelegram(text: string): Promise<boolean> {
    if (!this.telegramBotToken || !this.telegramChatId) {
      return false;
    }
    const url = `https://api.telegram.org/bot${this.telegramBotToken}/sendMessage`;
    try {
      await withRetry(
        async () => {
          const res = await this.fetchImpl(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: this.telegramChatId,
              text,
              disable_web_page_preview: true,
            }),
            signal: AbortSignal.timeout(3_000),
          });
          if (!res.ok) {
            throw createHttpError(`Telegram ops alert failed with HTTP ${res.status}`, res.status);
          }
        },
        { maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 500 },
      );
      return true;
    } catch {
      // Ops alerting must never crash keeper settlement loops
      return false;
    }
  }

  async checkBalance(keeperAddress: Address, balanceWei: bigint): Promise<GasCheckResult> {
    const balanceHype = formatEther(balanceWei);
    const thresholdHype = formatEther(this.thresholdWei);
    const isLow = balanceWei < this.thresholdWei;
    const now = this.nowMs();

    if (!isLow) {
      if (this.inLowGasState) {
        this.inLowGasState = false;
        this.lastAlertSentAtMs = null;
        this.lastLogWarnAtMs = null;
        this.lastAttemptFailedAtMs = null;
        if (!this.dryRun && this.telegramBotToken && this.telegramChatId) {
          this.recordGlobalSend(now);
          const ok = await this.postTelegram(
            `[POUR Keeper Ops] RECOVERED on chain ${this.chainId}: ${keeperAddress} balance is ${balanceHype} HYPE (>= ${thresholdHype} HYPE).`,
          );
          return {
            keeperAddress,
            balanceWei,
            balanceHype,
            thresholdWei: this.thresholdWei,
            isLow: false,
            alertStatus: ok ? 'sent_recovered' : 'failed_delivery',
          };
        }
      }
      return {
        keeperAddress,
        balanceWei,
        balanceHype,
        thresholdWei: this.thresholdWei,
        isLow: false,
        alertStatus: 'ok',
      };
    }

    this.inLowGasState = true;

    if (this.lastLogWarnAtMs === null || now - this.lastLogWarnAtMs >= this.cooldownMs) {
      this.lastLogWarnAtMs = now;
      this.logger.warn(
        `[keeper][gas] LOW BALANCE WARNING on chain ${this.chainId}: ${keeperAddress} balance is ${balanceHype} HYPE (below ${thresholdHype} HYPE threshold).`,
      );
    }

    if (this.dryRun) {
      return {
        keeperAddress,
        balanceWei,
        balanceHype,
        thresholdWei: this.thresholdWei,
        isLow: true,
        alertStatus: 'skipped_dry_run',
      };
    }

    if (!this.telegramBotToken || !this.telegramChatId) {
      return {
        keeperAddress,
        balanceWei,
        balanceHype,
        thresholdWei: this.thresholdWei,
        isLow: true,
        alertStatus: 'skipped_unconfigured',
      };
    }

    if (this.lastAlertSentAtMs !== null && now - this.lastAlertSentAtMs < this.cooldownMs) {
      return {
        keeperAddress,
        balanceWei,
        balanceHype,
        thresholdWei: this.thresholdWei,
        isLow: true,
        alertStatus: 'suppressed_cooldown',
      };
    }

    if (this.lastAttemptFailedAtMs !== null && now - this.lastAttemptFailedAtMs < this.failureBackoffMs) {
      return {
        keeperAddress,
        balanceWei,
        balanceHype,
        thresholdWei: this.thresholdWei,
        isLow: true,
        alertStatus: 'suppressed_cooldown',
      };
    }

    if (this.isGlobalCapReached(now)) {
      return {
        keeperAddress,
        balanceWei,
        balanceHype,
        thresholdWei: this.thresholdWei,
        isLow: true,
        alertStatus: 'suppressed_cooldown',
      };
    }

    this.recordGlobalSend(now);
    const ok = await this.postTelegram(
      `[POUR Keeper Ops] LOW GAS WARNING on chain ${this.chainId}: ${keeperAddress} has ${balanceHype} HYPE (< ${thresholdHype} HYPE). Refill keeper gas wallet immediately.`,
    );
    if (ok) {
      this.lastAlertSentAtMs = now;
      this.lastAttemptFailedAtMs = null;
    } else {
      this.lastAttemptFailedAtMs = now;
    }

    return {
      keeperAddress,
      balanceWei,
      balanceHype,
      thresholdWei: this.thresholdWei,
      isLow: true,
      alertStatus: ok ? 'sent_low_gas' : 'failed_delivery',
    };
  }
}
