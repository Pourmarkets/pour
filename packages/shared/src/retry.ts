export const MAX_CONCURRENCY_LIMIT = 3;

export interface RetryOptions {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly shouldRetry?: (error: unknown, attempt: number) => boolean;
}

export type ConcurrencyLimiter = <T>(task: () => Promise<T>) => Promise<T>;

export class QueueFullError extends Error {
  readonly code = 'QUEUE_FULL';

  constructor(message: string = 'Concurrency limiter queue is full') {
    super(message);
    this.name = 'QueueFullError';
  }
}

const POSTGRES_URL_PATTERN = /postgres(?:ql)?:\/\/[^\s"'<>]+/gi;
const HTTP_OR_WS_URL_PATTERN = /(?:https?|wss?):\/\/[^\s"'<>]+/gi;
const HEX_64_KEY_PATTERN = /(?<![0-9a-fA-F])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/g;

/** Redacts keyed RPC/WS URLs, PostgreSQL credentials, and 64-hex private keys before logging errors. */
export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(POSTGRES_URL_PATTERN, '[redacted-db-url]')
    .replace(HTTP_OR_WS_URL_PATTERN, '[redacted-url]')
    .replace(HEX_64_KEY_PATTERN, '[redacted-key]');
}

const TRANSIENT_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function extractHttpStatus(error: unknown, seen: Set<unknown> = new Set()): number | undefined {
  if (typeof error !== 'object' || error === null || seen.has(error)) {
    return undefined;
  }
  seen.add(error);

  const record = error as Record<string, unknown>;
  if (typeof record.status === 'number' && Number.isFinite(record.status)) {
    return record.status;
  }
  if (typeof record.statusCode === 'number' && Number.isFinite(record.statusCode)) {
    return record.statusCode;
  }
  if (typeof record.response === 'object' && record.response !== null) {
    const response = record.response as Record<string, unknown>;
    if (typeof response.status === 'number' && Number.isFinite(response.status)) {
      return response.status;
    }
  }
  if (record.cause !== undefined) {
    return extractHttpStatus(record.cause, seen);
  }
  return undefined;
}

function extractErrorCode(error: unknown, seen: Set<unknown> = new Set()): string | undefined {
  if (typeof error !== 'object' || error === null || seen.has(error)) {
    return undefined;
  }
  seen.add(error);

  const record = error as Record<string, unknown>;
  if (typeof record.code === 'string') {
    return record.code;
  }
  if (typeof record.code === 'number' && Number.isFinite(record.code)) {
    return String(record.code);
  }
  if (record.cause !== undefined) {
    return extractErrorCode(record.cause, seen);
  }
  return undefined;
}

/** Returns true for HTTP 429/408/5xx, RPC rate-limit (-32005/-32017), and transient socket errors; false for 4xx client errors. */
export function defaultShouldRetry(error: unknown): boolean {
  const status = extractHttpStatus(error);
  if (status !== undefined) {
    if (status === 429 || status === 408) {
      return true;
    }
    if (status >= 500 && status < 600) {
      return true;
    }
    if (status >= 400 && status < 500) {
      return false;
    }
  }

  const code = extractErrorCode(error);
  if (code !== undefined && (TRANSIENT_ERROR_CODES.has(code) || code === '-32005' || code === '-32017')) {
    return true;
  }

  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    if (
      msg.includes('429') ||
      msg.includes('rate limit') ||
      msg.includes('too many requests') ||
      msg.includes('502') ||
      msg.includes('503') ||
      msg.includes('504') ||
      msg.includes('-32005') ||
      msg.includes('-32017') ||
      msg.includes('timeout')
    ) {
      return true;
    }
  }

  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Executes `fn` with bounded exponential backoff and jitter on retryable failures. */
export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const {
    maxAttempts = 4,
    baseDelayMs = 200,
    maxDelayMs = 5_000,
    shouldRetry = defaultShouldRetry,
  } = options;

  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError('maxAttempts must be an integer >= 1');
  }
  if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0 || !Number.isFinite(maxDelayMs) || maxDelayMs < 0) {
    throw new RangeError('delay bounds must be finite non-negative numbers');
  }

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !shouldRetry(error, attempt)) {
        throw error;
      }

      const rawDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      const jitteredDelay = rawDelay === 0 ? 0 : Math.min(maxDelayMs, Math.round(rawDelay * (0.5 + Math.random() * 0.5)));
      if (jitteredDelay > 0) {
        await sleep(jitteredDelay);
      }
    }
  }

  throw lastError;
}

/** Creates a FIFO worker queue strictly bounded to `<= 3` concurrent executions and an optional max pending queue. */
export function createConcurrencyLimiter(
  maxConcurrent: number = MAX_CONCURRENCY_LIMIT,
  maxQueue?: number,
): ConcurrencyLimiter {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > MAX_CONCURRENCY_LIMIT) {
    throw new RangeError(`maxConcurrent must be an integer in [1, ${MAX_CONCURRENCY_LIMIT}]`);
  }
  if (maxQueue !== undefined && (!Number.isInteger(maxQueue) || maxQueue < 0)) {
    throw new RangeError('maxQueue must be a non-negative integer');
  }

  let active = 0;
  const queue: Array<() => void> = [];

  const release = (): void => {
    active -= 1;
    const next = queue.shift();
    if (next) {
      next();
    }
  };

  return <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= maxConcurrent && maxQueue !== undefined && queue.length >= maxQueue) {
      return Promise.reject(new QueueFullError(`Concurrency queue limit (${maxQueue}) exceeded`));
    }

    return new Promise<T>((resolve, reject) => {
      const run = (): void => {
        active += 1;
        Promise.resolve()
          .then(task)
          .then(
            (value) => {
              release();
              resolve(value);
            },
            (error: unknown) => {
              release();
              reject(error);
            },
          );
      };

      if (active < maxConcurrent) {
        run();
      } else {
        queue.push(run);
      }
    });
  };
}
