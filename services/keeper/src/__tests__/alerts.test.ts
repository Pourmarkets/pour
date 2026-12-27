import { describe, expect, it, vi } from 'vitest';
import { getAddress, parseEther } from 'viem';
import { LowGasAlerter } from '../alerts.js';

const KEEPER = getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');

describe('LowGasAlerter (< 0.25 HYPE Telegram ops alerts)', () => {
  it('sends alert below 0.25 HYPE, suppresses spam during cooldown, and sends single recovery alert', async () => {
    let now = 1_000_000;
    const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })));

    const alerter = new LowGasAlerter({
      chainId: 99901,
      cooldownMs: 30 * 60_000,
      telegramBotToken: 'bot-token',
      telegramChatId: '-100123',
      nowMs: () => now,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // Healthy balance -> ok
    const okRes = await alerter.checkBalance(KEEPER, parseEther('0.50'));
    expect(okRes.isLow).toBe(false);
    expect(okRes.alertStatus).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(0);

    // Drop below 0.25 HYPE -> sends alert
    const low1 = await alerter.checkBalance(KEEPER, parseEther('0.24'));
    expect(low1.isLow).toBe(true);
    expect(low1.alertStatus).toBe('sent_low_gas');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Next tick 15s later -> suppressed by cooldown
    now += 15_000;
    const low2 = await alerter.checkBalance(KEEPER, parseEther('0.20'));
    expect(low2.alertStatus).toBe('suppressed_cooldown');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After cooldown expires -> re-sends alert
    now += 30 * 60_000;
    const low3 = await alerter.checkBalance(KEEPER, parseEther('0.18'));
    expect(low3.alertStatus).toBe('sent_low_gas');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Top-up >= 0.25 HYPE -> sends single recovery alert
    now += 60_000;
    const rec = await alerter.checkBalance(KEEPER, parseEther('1.00'));
    expect(rec.isLow).toBe(false);
    expect(rec.alertStatus).toBe('sent_recovered');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Subsequent healthy check -> silent ok
    const rec2 = await alerter.checkBalance(KEEPER, parseEther('1.00'));
    expect(rec2.alertStatus).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries transient HTTP 500, never throws on Telegram outage, and skips in dryRun', async () => {
    let calls = 0;
    const flakyFetch = vi.fn(() => { return new Promise((resolve) => { resolve((() => {
      calls += 1;
      return calls === 1
        ? new Response('server error', { status: 500 })
        : new Response(JSON.stringify({ ok: true }), { status: 200 });
    })()); }); });

    const alerter = new LowGasAlerter({
      chainId: 99901,
      telegramBotToken: 'bot-token',
      telegramChatId: '-100123',
      fetchImpl: flakyFetch as unknown as typeof fetch,
    });
    const res = await alerter.checkBalance(KEEPER, parseEther('0.10'));
    expect(res.alertStatus).toBe('sent_low_gas');
    expect(calls).toBe(2);

    const deadAlerter = new LowGasAlerter({
      chainId: 99901,
      telegramBotToken: 'bot-token',
      telegramChatId: '-100123',
      fetchImpl: vi.fn(() => {
        return Promise.reject(new Error('network down'));
      }) as unknown as typeof fetch,
    });
    const failed = await deadAlerter.checkBalance(KEEPER, parseEther('0.05'));
    expect(failed.alertStatus).toBe('failed_delivery');

    const dryAlerter = new LowGasAlerter({
      chainId: 99901,
      telegramBotToken: 'bot-token',
      telegramChatId: '-100123',
      dryRun: true,
    });
    expect((await dryAlerter.checkBalance(KEEPER, parseEther('0.05'))).alertStatus).toBe('skipped_dry_run');
  });

  it('logs a clear low-balance warning even when Telegram is unconfigured and forwards ops alerts via sendOpsAlert', async () => {
    let now = 1_000_000;
    const warnMock = vi.fn();
    const logOnlyAlerter = new LowGasAlerter({
      chainId: 99901,
      cooldownMs: 30 * 60_000,
      nowMs: () => now,
      logger: { warn: warnMock },
    });

    const low = await logOnlyAlerter.checkBalance(KEEPER, parseEther('0.10'));
    expect(low.isLow).toBe(true);
    expect(low.alertStatus).toBe('skipped_unconfigured');
    expect(warnMock).toHaveBeenCalledTimes(1);
    expect(warnMock).toHaveBeenCalledWith(expect.stringContaining('LOW BALANCE WARNING'));

    // Second check inside cooldown does not spam logs
    now += 10_000;
    await logOnlyAlerter.checkBalance(KEEPER, parseEther('0.09'));
    expect(warnMock).toHaveBeenCalledTimes(1);

    // sendOpsAlert logs and returns false when Telegram is unconfigured
    expect(await logOnlyAlerter.sendOpsAlert('[keeper][arena] MISSED CHALLENGE WINDOW')).toBe(false);
    expect(warnMock).toHaveBeenCalledTimes(2);

    // sendOpsAlert dispatches to Telegram when configured
    const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })));
    const tgAlerter = new LowGasAlerter({
      chainId: 99901,
      telegramBotToken: 'bot-token',
      telegramChatId: '-100123',
      fetchImpl: fetchMock as unknown as typeof fetch,
      logger: { warn: warnMock },
    });
    expect(await tgAlerter.sendOpsAlert('[keeper][arena] MISSED CHALLENGE WINDOW', 'arena-missed:1')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rate-limits 1,000 repeated alerts per key to 1 per 15 min with exact held-back count, enforces global cap per minute, and sends a single resolved message', async () => {
    let now = 10_000_000;
    const sentBodies: string[] = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
      sentBodies.push(payload.text ?? '');
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    const alerter = new LowGasAlerter({
      chainId: 99901,
      opsCooldownMs: 15 * 60_000,
      maxAlertsPerMinute: 4,
      telegramBotToken: 'bot-token',
      telegramChatId: '-100123',
      nowMs: () => now,
      fetchImpl: fetchMock as unknown as typeof fetch,
      logger: { warn: vi.fn() },
    });

    // Fire the exact same alert 1,000 times inside one 15-minute window
    let delivered = 0;
    for (let i = 0; i < 1_000; i += 1) {
      now += 500; // 500s total (< 900s = 15 min)
      const ok = await alerter.sendOpsAlert('arena window missed', 'arena-missed:20440');
      if (ok) delivered += 1;
    }
    expect(delivered).toBe(1);
    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]).toContain('arena window missed');
    expect(sentBodies[0]).not.toContain('times in the last');

    // Advance past the 15-minute cooldown and fire once more -> reports exact 999 held-back count
    now += 15 * 60_000;
    expect(await alerter.sendOpsAlert('arena window missed', 'arena-missed:20440')).toBe(true);
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies[1]).toContain('arena window missed (999 times in the last 15 min)');

    // Condition clears -> sends exactly one RESOLVED message; repeated resolves are no-ops
    now += 10_000;
    expect(await alerter.resolveOpsAlert('arena-missed:20440', 'epoch 20440 finalized')).toBe(true);
    expect(await alerter.resolveOpsAlert('arena-missed:20440', 'epoch 20440 finalized')).toBe(false);
    expect(sentBodies).toHaveLength(3);
    expect(sentBodies[2]).toContain('RESOLVED [arena-missed:20440]: epoch 20440 finalized');

    // Global per-minute cap (maxAlertsPerMinute = 4): we already sent 2 messages inside the last 60s
    // (window summary at t and resolved at t+10s), so only 2 more distinct keys can send within this minute
    now += 1_000;
    expect(await alerter.sendOpsAlert('distinct alert A', 'key:a')).toBe(true);
    expect(await alerter.sendOpsAlert('distinct alert B', 'key:b')).toBe(true);
    expect(await alerter.sendOpsAlert('distinct alert C', 'key:c')).toBe(false);
    expect(sentBodies).toHaveLength(5);

    // After 60 seconds elapse, global window resets and another distinct key can deliver
    now += 61_000;
    expect(await alerter.sendOpsAlert('distinct alert D', 'key:d')).toBe(true);
    expect(sentBodies).toHaveLength(6);

    // Resolved keys are deleted from opsBuckets so long-running keepers do not leak unbounded map entries (BK-L6)
    await alerter.resolveOpsAlert('key:a', 'done');
    await alerter.resolveOpsAlert('key:b', 'done');
    await alerter.resolveOpsAlert('key:c', 'done');
    await alerter.resolveOpsAlert('key:d', 'done');
    const bucketMap = (alerter as unknown as { opsBuckets: Map<string, unknown> }).opsBuckets;
    expect(bucketMap.size).toBe(0);
  });

  it('retries failed sendOpsAlert after 60s failureBackoffMs instead of 15m cooldown and prunes opsBuckets above 500 entries', async () => {
    let now = 100_000_000;
    let shouldFail = true;
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        shouldFail
          ? new Response('bad gateway', { status: 502 })
          : new Response(JSON.stringify({ ok: true }), { status: 200 }),
      ),
    );

    const alerter = new LowGasAlerter({
      chainId: 99901,
      opsCooldownMs: 15 * 60_000,
      maxAlertsPerMinute: 1_000,
      telegramBotToken: 'bot-token',
      telegramChatId: '-100123',
      nowMs: () => now,
      fetchImpl: fetchMock as unknown as typeof fetch,
      logger: { warn: vi.fn() },
    });

    // Initial delivery fails (postTelegram retries twice internally -> 2 fetch calls)
    expect(await alerter.sendOpsAlert('tx stuck', 'tx-stuck:1')).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 30s later (< 60s failureBackoffMs): suppressed without hitting Telegram
    now += 30_000;
    expect(await alerter.sendOpsAlert('tx stuck', 'tx-stuck:1')).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 60s after failure (still well inside 15-minute cooldown): retries and succeeds
    now += 30_000;
    shouldFail = false;
    expect(await alerter.sendOpsAlert('tx stuck', 'tx-stuck:1')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Now that delivery succeeded, 60s later IS suppressed by the 15-minute cooldown
    now += 60_000;
    expect(await alerter.sendOpsAlert('tx stuck', 'tx-stuck:1')).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Map pruning: >500 stale buckets (>24h old) are pruned when size exceeds 500
    for (let i = 0; i < 500; i += 1) {
      await alerter.sendOpsAlert(`old alert ${i}`, `old-key:${i}`);
    }
    const bucketMap = (alerter as unknown as { opsBuckets: Map<string, unknown> }).opsBuckets;
    expect(bucketMap.size).toBeLessThanOrEqual(500);

    // Advance >24h and insert fresh alert -> stale >24h buckets drop cleanly
    now += 25 * 60 * 60_000;
    await alerter.sendOpsAlert('fresh alert', 'fresh-key');
    expect(bucketMap.has('fresh-key')).toBe(true);
    expect(bucketMap.size).toBeLessThanOrEqual(500);
  });
});
