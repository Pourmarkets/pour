import { describe, expect, it } from 'vitest';
import { createConcurrencyLimiter, defaultShouldRetry, withRetry } from '../retry.js';

class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

describe('bounded concurrency limiter & 429/5xx exponential retry', () => {
  it('enforces default <= 3 concurrent workers and drains queued tasks even after rejections', async () => {
    const limit = createConcurrencyLimiter();
    let active = 0;
    let peak = 0;

    const tasks = Array.from({ length: 10 }, (_, idx) =>
      limit(async () => {
        active += 1;
        if (active > peak) {
          peak = active;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        if (idx === 3) {
          throw new Error('simulated worker error');
        }
        return idx * 2;
      }),
    );

    const settled = await Promise.allSettled(tasks);
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBe(3);
    expect(settled[3]?.status).toBe('rejected');
    expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(9);
  });

  it('rejects concurrency limits outside [1, 3]', () => {
    expect(() => createConcurrencyLimiter(0)).toThrow(RangeError);
    expect(() => createConcurrencyLimiter(4)).toThrow(RangeError);
    expect(() => createConcurrencyLimiter(1.5)).toThrow(RangeError);
  });

  it('retries 429 and 5xx errors with exponential backoff until success', async () => {
    let attempts = 0;
    const result = await withRetry(
      async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new HttpStatusError(429, 'Too Many Requests');
        }
        if (attempts === 2) {
          throw new HttpStatusError(503, 'Service Unavailable');
        }
        return 'ok';
      },
      { maxAttempts: 4, baseDelayMs: 5, maxDelayMs: 20 },
    );

    expect(result).toBe('ok');
    expect(attempts).toBe(3);
  });

  it('fails immediately on non-retryable 400 client errors without retrying', async () => {
    let attempts = 0;
    await expect(
      withRetry(
        async () => {
          attempts += 1;
          throw new HttpStatusError(400, 'Bad Request');
        },
        { maxAttempts: 4, baseDelayMs: 5, maxDelayMs: 20 },
      ),
    ).rejects.toThrow('Bad Request');

    expect(attempts).toBe(1);
    expect(defaultShouldRetry(new HttpStatusError(404, 'Not Found'))).toBe(false);
    expect(defaultShouldRetry(new HttpStatusError(429, 'Rate limit'))).toBe(true);
    expect(defaultShouldRetry(new HttpStatusError(502, 'Bad Gateway'))).toBe(true);
  });

  it('throws the final error once maxAttempts is exhausted', async () => {
    let attempts = 0;
    await expect(
      withRetry(
        async () => {
          attempts += 1;
          throw new HttpStatusError(500, `fail-${attempts}`);
        },
        { maxAttempts: 3, baseDelayMs: 2, maxDelayMs: 5 },
      ),
    ).rejects.toThrow('fail-3');

    expect(attempts).toBe(3);
  });

  it('recurses into viem-style nested error.cause for HTTP 500 retry and HTTP 400 fail-fast', async () => {
    let attempts = 0;
    const retried = await withRetry(
      async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('RpcRequestError', { cause: new HttpStatusError(500, 'Upstream 500') });
        }
        return 'recovered';
      },
      { maxAttempts: 3, baseDelayMs: 2, maxDelayMs: 5 },
    );
    expect(retried).toBe('recovered');
    expect(attempts).toBe(2);

    let failFastAttempts = 0;
    await expect(
      withRetry(
        async () => {
          failFastAttempts += 1;
          throw new Error('ContractFunctionExecutionError', {
            cause: new Error('RpcRequestError', { cause: new HttpStatusError(400, 'Invalid params') }),
          });
        },
        { maxAttempts: 4, baseDelayMs: 2, maxDelayMs: 5 },
      ),
    ).rejects.toThrow('ContractFunctionExecutionError');
    expect(failFastAttempts).toBe(1);
  });

  it('handles circular error.cause graphs safely without stack overflow and retries -32017 RPC code', () => {
    const circular: Error & { cause?: unknown } = new Error('Circular RPC failure');
    circular.cause = circular;
    expect(defaultShouldRetry(circular)).toBe(false);

    const rateLimited = Object.assign(new Error('Wrapped Elysium rate limit'), {
      cause: { code: -32017 },
    });
    expect(defaultShouldRetry(rateLimited)).toBe(true);
  });

  it('rejects NaN and Infinity delay bounds in withRetry', async () => {
    await expect(withRetry(async () => 'x', { baseDelayMs: Number.NaN })).rejects.toThrow(RangeError);
    await expect(
      withRetry(async () => 'x', { maxDelayMs: Number.POSITIVE_INFINITY }),
    ).rejects.toThrow(RangeError);
  });
});
