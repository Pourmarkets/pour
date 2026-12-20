import {
  ArenaLeaderboardSchema,
  CanonicalStatsSchema,
  ELYSIUM_ADDRESSES,
  EPOCH_DURATION,
  computeArenaPayouts,
} from '@pour/shared';
import { describe, expect, it, vi } from 'vitest';
import { getAddress, zeroAddress } from 'viem';
import { buildApiApp } from '../app.js';
import { loadApiConfig } from '../config.js';
import { API_LOGGER_REDACT_PATHS, createApiLoggerOptions } from '../index.js';
import { InMemoryApiRepository } from '../store.js';

const TOKEN_A = getAddress('0x100000000000000000000000000000000000901d');
const TOKEN_B = getAddress('0x200000000000000000000000000000000000901d');
const REF_1 = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const REF_2 = getAddress('0xcccccccccccccccccccccccccccccccccccccccc');

describe('Stats, Daily Arena, Health, Version, and CORS routes', () => {
  it('returns canonical KPIs on /v1/stats and anti-wash-capped payouts on /v1/arena/*', async () => {
    const now = 1_700_000_100;
    const activeEpoch = Math.floor(now / Number(EPOCH_DURATION));
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      CORS_ORIGINS: 'https://pourmarkets.xyz',
      APP_VERSION: '1.2.3',
      GIT_SHA: 'abc1234',
    });

    const repo = new InMemoryApiRepository({ hypeUsdPrice: '25', now: () => now });
    repo.indexedBlock = 42_000;
    repo.freshnessState = 'live';
    repo.totalPourBurnedWei = (500n * 10n ** 18n).toString();
    repo.seedToken({
      address: TOKEN_A,
      poolId: `0x${'01'.repeat(32)}`,
      name: 'Alpha',
      symbol: 'ALPH',
      volume24hUsd: '12000',
      totalDividendsUsd: '450',
    });
    repo.xVaults.push({
      handleHash: `0x${'aa'.repeat(32)}`,
      xHandle: 'creator',
      boundWallet: null,
      boundXUserId: null,
      tokenAddress: TOKEN_A,
      quoteAsset: zeroAddress,
      unclaimedAmount: (4n * 10n ** 18n).toString(),
      firstAccruedAt: now - 100,
      expiresAt: now + 50_000,
    });

    const potHype = 100n * 10n ** 18n;
    repo.arenaEpochs.set(activeEpoch, {
      epoch: activeEpoch,
      potHype: potHype.toString(),
      finalized: false,
      leadingToken: TOKEN_A,
      leadingTokenScore: (480n * 10n ** 18n).toString(),
      winnerToken: null,
      tokens: [
        {
          address: TOKEN_A,
          symbol: 'ALPH',
          feesHype: (40n * 10n ** 18n).toString(), // 50% cap = 20 HYPE (< 70 HYPE)
          uniqueParticipants: 16,
          isCtoBoost: true,
          score: (192n * 10n ** 18n).toString(),
        },
        {
          address: TOKEN_B,
          symbol: 'BETA',
          feesHype: (10n * 10n ** 18n).toString(),
          uniqueParticipants: 8, // < 15 buyers => ineligible
          isCtoBoost: false,
          score: '0',
        },
      ],
      referrers: [
        {
          address: REF_1,
          feesHype: (25n * 10n ** 18n).toString(), // 20% cap = 5 HYPE (< 12 HYPE)
          uniqueParticipants: 256,
          score: (400n * 10n ** 18n).toString(),
          proposedRank: 0,
        },
        {
          address: REF_2,
          feesHype: (100n * 10n ** 18n).toString(), // slot share 7.5 HYPE (< 20% * 100 = 20 HYPE)
          uniqueParticipants: 9,
          score: (300n * 10n ** 18n).toString(),
          proposedRank: 1,
        },
      ],
    });

    const { app } = buildApiApp({ config, repo, now: () => now });

    const statsRes = await app.inject({
      method: 'GET',
      url: '/v1/stats',
      headers: { origin: 'https://pourmarkets.xyz' },
    });
    expect(statsRes.statusCode).toBe(200);
    expect(statsRes.headers['access-control-allow-origin']).toBe('https://pourmarkets.xyz');
    const stats = CanonicalStatsSchema.parse(statsRes.json());
    expect(stats).toEqual({
      dailyPotUsd: '2500',
      dailyPotHype: potHype.toString(),
      totalUnclaimedXUsd: '100',
      totalDividendsPaidUsd: '450',
      totalPourBurned: '500',
      totalLaunches: 1,
      totalVolume24hUsd: '12000',
      hypeUsdPrice: '25',
      hypeUsdAsOf: now,
      quoteUsdPrices: {
        [zeroAddress]: '25',
        [ELYSIUM_ADDRESSES.WHYPE]: '25',
        [ELYSIUM_ADDRESSES.USDC]: '1',
      },
      freshnessState: 'live',
      indexedBlock: 42_000,
    });

    // Disallowed origin does not receive ACAO header
    const disallowedCors = await app.inject({
      method: 'GET',
      url: '/v1/stats',
      headers: { origin: 'https://evil.invalid' },
    });
    expect(disallowedCors.headers['access-control-allow-origin']).toBeUndefined();

    const currentArena = await app.inject({ method: 'GET', url: '/v1/arena/current' });
    expect(currentArena.statusCode).toBe(200);
    const board = ArenaLeaderboardSchema.parse(currentArena.json());
    const expectedPayout = computeArenaPayouts({
      epochPot: potHype,
      winningTokenFees: 40n * 10n ** 18n,
      topReferrers: [
        { referrer: REF_1, epochRefFees: 25n * 10n ** 18n },
        { referrer: REF_2, epochRefFees: 100n * 10n ** 18n },
      ],
    });
    expect(board.tokens[0]?.projectedBuybackHype).toBe(expectedPayout.buybackAmount.toString());
    expect(board.tokens[1]?.projectedBuybackHype).toBe('0');
    expect(board.referrers.map((r) => r.projectedPrizeHype)).toEqual(
      expectedPayout.referrerAwards.map((a) => a.award.toString()),
    );

    const byEpoch = await app.inject({ method: 'GET', url: `/v1/arena/${activeEpoch}` });
    expect(byEpoch.statusCode).toBe(200);
    expect(byEpoch.json()).toEqual(board);

    const badEpoch = await app.inject({ method: 'GET', url: '/v1/arena/-1' });
    expect(badEpoch.statusCode).toBe(400);

    const badEpochStr = await app.inject({ method: 'GET', url: '/v1/arena/abc' });
    expect(badEpochStr.statusCode).toBe(400);

    const hugeEpoch = await app.inject({ method: 'GET', url: '/v1/arena/999999999999999' });
    expect(hugeEpoch.statusCode).toBe(400);

    // /health (200 & 503) and /version
    const healthy = await app.inject({ method: 'GET', url: '/health' });
    expect(healthy.statusCode).toBe(200);
    expect(healthy.json()).toEqual({
      ok: true,
      db: 'up',
      freshnessState: 'live',
      indexedBlock: 42_000,
    });

    repo.dbDown = true;
    const unhealthy = await app.inject({ method: 'GET', url: '/health' });
    expect(unhealthy.statusCode).toBe(503);
    expect(unhealthy.json()).toEqual({
      ok: false,
      db: 'down',
      freshnessState: 'stale',
      indexedBlock: 0,
    });

    const versionRes = await app.inject({ method: 'GET', url: '/version' });
    expect(versionRes.statusCode).toBe(200);
    expect(versionRes.json()).toEqual({
      name: 'pour-api',
      version: '1.2.3',
      gitSha: 'abc1234',
      chainId: 99901,
    });

    await app.close();
  });

  it('enforces global rate limit ignoring spoofed X-Forwarded-For by default and exempts /health', async () => {
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      RATE_LIMIT_MAX: '2',
      RATE_LIMIT_WINDOW_MS: '60000',
    });
    const repo = new InMemoryApiRepository();
    const { app } = buildApiApp({ config, repo });

    expect(
      (await app.inject({ method: 'GET', url: '/version', headers: { 'x-forwarded-for': '1.2.3.4' } })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/version', headers: { 'x-forwarded-for': '5.6.7.8' } })).statusCode,
    ).toBe(200);
    // Rotating X-Forwarded-For does NOT bypass rate limit when trustProxy defaults to false
    const limited = await app.inject({
      method: 'GET',
      url: '/version',
      headers: { 'x-forwarded-for': '9.10.11.12' },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json<{ error: { code: string } }>().error.code).toBe('RATE_LIMIT_EXCEEDED');

    // /health remains exempt from global rate limiting
    for (let i = 0; i < 4; i += 1) {
      expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
    }

    await app.close();
  });

  it('zeros projectedPrizeHype for unproposed referrers on finalized arena epochs', async () => {
    const now = 1_700_000_000;
    const epoch = Math.floor(now / Number(EPOCH_DURATION));
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    });
    const repo = new InMemoryApiRepository({ now: () => now });
    repo.arenaEpochs.set(epoch, {
      epoch,
      potHype: (100n * 10n ** 18n).toString(),
      finalized: true,
      leadingToken: TOKEN_A,
      leadingTokenScore: (100n * 10n ** 18n).toString(),
      winnerToken: TOKEN_A,
      tokens: [
        {
          address: TOKEN_A,
          symbol: 'GOLDM',
          feesHype: (40n * 10n ** 18n).toString(),
          uniqueParticipants: 20,
          isCtoBoost: false,
          score: (40n * 10n ** 18n).toString(),
        },
      ],
      referrers: [
        {
          address: REF_1,
          feesHype: (25n * 10n ** 18n).toString(),
          uniqueParticipants: 8,
          score: (25n * 10n ** 18n).toString(),
          proposedRank: null,
        },
      ],
    });
    const { app } = buildApiApp({ config, repo, now: () => now });
    const res = await app.inject({ method: 'GET', url: `/v1/arena/${epoch}` });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ referrers: Array<{ projectedPrizeHype: string }> }>().referrers[0]?.projectedPrizeHype).toBe('0');
    await app.close();
  });

  it('sets global security headers, Cache-Control: no-store on sensitive routes, and strips IPs/query strings in logger', async () => {
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    });
    const repo = new InMemoryApiRepository();
    const { app } = buildApiApp({ config, repo });

    const statsRes = await app.inject({ method: 'GET', url: '/v1/stats' });
    expect(statsRes.statusCode).toBe(200);
    expect(statsRes.headers['x-content-type-options']).toBe('nosniff');
    expect(statsRes.headers['x-frame-options']).toBe('DENY');
    expect(statsRes.headers['referrer-policy']).toBe('no-referrer');
    expect(statsRes.headers['strict-transport-security']).toBe('max-age=63072000; includeSubDomains; preload');
    expect(statsRes.headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'");

    const socialRes = await app.inject({ method: 'GET', url: '/v1/social/unclaimed' });
    expect(socialRes.headers['cache-control']).toBe('no-store');

    const saltsRes = await app.inject({ method: 'GET', url: '/v1/salts/stats' });
    expect(saltsRes.headers['cache-control']).toBe('no-store');

    const loggerOpts = createApiLoggerOptions();
    expect(loggerOpts.redact).toEqual(expect.arrayContaining([...API_LOGGER_REDACT_PATHS]));
    const serializedReq = loggerOpts.serializers.req({
      method: 'GET',
      url: '/v1/social/unclaimed?q=sensitive_handle&cursor=abc',
      hostname: 'api.pourmarkets.xyz',
    });
    expect(serializedReq).toEqual({
      method: 'GET',
      url: '/v1/social/unclaimed',
      hostname: 'api.pourmarkets.xyz',
    });
    expect('remoteAddress' in serializedReq).toBe(false);
    expect('remotePort' in serializedReq).toBe(false);

    await app.close();
  });

  it('returns 200 on /healthz only when both DB and RPC are reachable, otherwise 503', async () => {
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    });
    const repo = new InMemoryApiRepository();
    let rpcOk = true;
    const { app } = buildApiApp({
      config,
      repo,
      rpcHealthCheck: () => Promise.resolve(rpcOk ? { ok: true, blockNumber: '12345' } : { ok: false }),
    });

    const okRes = await app.inject({ method: 'GET', url: '/healthz' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toMatchObject({
      ok: true,
      db: { ok: true },
      rpc: { ok: true, blockNumber: '12345' },
    });

    rpcOk = false;
    const rpcDownRes = await app.inject({ method: 'GET', url: '/healthz' });
    expect(rpcDownRes.statusCode).toBe(503);
    expect(rpcDownRes.json()).toMatchObject({ ok: false, db: { ok: true }, rpc: { ok: false } });

    rpcOk = true;
    repo.dbDown = true;
    const dbDownRes = await app.inject({ method: 'GET', url: '/healthz' });
    expect(dbDownRes.statusCode).toBe(503);
    expect(dbDownRes.json()).toMatchObject({ ok: false, db: { ok: false }, rpc: { ok: true } });

    await app.close();
  });

  it('caches /healthz DB+RPC checks for 5s with single-flight coalescing (BK-M5)', async () => {
    let nowSeconds = 1_750_000_000;
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    });
    const repo = new InMemoryApiRepository({ now: () => nowSeconds });
    const healthSpy = vi.spyOn(repo, 'healthCheck');
    const rpcHealthCheck = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return { ok: true, blockNumber: '555' };
    });

    const { app } = buildApiApp({
      config,
      repo,
      rpcHealthCheck,
      healthzCacheTtlMs: 5_000,
      now: () => nowSeconds,
    });

    // Concurrent probes coalesce into 1 DB check + 1 RPC check
    const [r1, r2] = await Promise.all([
      app.inject({ method: 'GET', url: '/healthz' }),
      app.inject({ method: 'GET', url: '/healthz' }),
    ]);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(healthSpy).toHaveBeenCalledTimes(1);
    expect(rpcHealthCheck).toHaveBeenCalledTimes(1);

    // Within 5s window: served from cache
    nowSeconds += 4;
    const r3 = await app.inject({ method: 'GET', url: '/healthz' });
    expect(r3.statusCode).toBe(200);
    expect(healthSpy).toHaveBeenCalledTimes(1);
    expect(rpcHealthCheck).toHaveBeenCalledTimes(1);

    // After 5s TTL expires: re-checks DB & RPC
    nowSeconds += 2;
    const r4 = await app.inject({ method: 'GET', url: '/healthz' });
    expect(r4.statusCode).toBe(200);
    expect(healthSpy).toHaveBeenCalledTimes(2);
    expect(rpcHealthCheck).toHaveBeenCalledTimes(2);

    await app.close();
  });

  it('caches /health DB check for 5s with single-flight coalescing (M-4) and omits gitSha on /version in production (L-4)', async () => {
    let nowSeconds = 1_750_000_000;
    const config = loadApiConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      RPC_URL: 'https://elysium-rpc.pourmarkets.xyz/v1/live',
      CORS_ORIGINS: 'https://pourmarkets.xyz',
      ALLOW_UNCONFIGURED_CONTRACTS: 'true',
      APP_VERSION: '1.2.3',
      GIT_SHA: 'deadbeef',
    });
    const repo = new InMemoryApiRepository({ now: () => nowSeconds });
    const healthSpy = vi.spyOn(repo, 'healthCheck');
    const { app } = buildApiApp({
      config,
      repo,
      healthCacheTtlMs: 5_000,
      now: () => nowSeconds,
    });

    const [h1, h2] = await Promise.all([
      app.inject({ method: 'GET', url: '/health' }),
      app.inject({ method: 'GET', url: '/health' }),
    ]);
    expect(h1.statusCode).toBe(200);
    expect(h2.statusCode).toBe(200);
    expect(healthSpy).toHaveBeenCalledTimes(1);

    nowSeconds += 4;
    const h3 = await app.inject({ method: 'GET', url: '/health' });
    expect(h3.statusCode).toBe(200);
    expect(healthSpy).toHaveBeenCalledTimes(1);

    nowSeconds += 2;
    const h4 = await app.inject({ method: 'GET', url: '/health' });
    expect(h4.statusCode).toBe(200);
    expect(healthSpy).toHaveBeenCalledTimes(2);

    const prodVersion = await app.inject({ method: 'GET', url: '/version' });
    expect(prodVersion.statusCode).toBe(200);
    const body = prodVersion.json<Record<string, unknown>>();
    expect(body).toEqual({ name: 'pour-api', version: '1.2.3', chainId: 99901 });
    expect('gitSha' in body).toBe(false);

    await app.close();
  });
});
