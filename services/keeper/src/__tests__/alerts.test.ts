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
    expect(await tgAlerter.sendOpsAlert('[keeper][arena] MISSED CHALLENGE WINDOW')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
