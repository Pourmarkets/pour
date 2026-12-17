import { withRetry } from '@pour/shared';
import { type Address, formatEther } from 'viem';
import { DEFAULT_LOW_GAS_ALERT_COOLDOWN_MS, DEFAULT_LOW_GAS_THRESHOLD_WEI } from './config.js';

export interface AlerterLogger {
  warn(message: string): void;
}

export interface LowGasAlerterOptions {
  readonly chainId: number;
  readonly thresholdWei?: bigint;
  readonly cooldownMs?: number;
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

function createHttpError(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

/** Rate-limited internal ops Telegram alerter when keeper native HYPE drops below 0.25 HYPE. */
export class LowGasAlerter {
  private readonly chainId: number;
  private readonly thresholdWei: bigint;
  private readonly cooldownMs: number;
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

  constructor(options: LowGasAlerterOptions) {
    this.chainId = options.chainId;
    this.thresholdWei = options.thresholdWei ?? DEFAULT_LOW_GAS_THRESHOLD_WEI;
    this.cooldownMs = options.cooldownMs ?? DEFAULT_LOW_GAS_ALERT_COOLDOWN_MS;
    this.telegramBotToken = options.telegramBotToken ?? null;
    this.telegramChatId = options.telegramChatId ?? null;
    this.dryRun = options.dryRun ?? false;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.logger = options.logger ?? console;
  }

  /** Logs a clear operational alert and dispatches it to Telegram when configured. */
  async sendOpsAlert(message: string): Promise<boolean> {
    this.logger.warn(message);
    if (this.dryRun || !this.telegramBotToken || !this.telegramChatId) {
      return false;
    }
    return this.postTelegram(`[POUR Keeper Ops] ${message}`);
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
