import {
  buildSaltReservationTypedData,
  createConcurrencyLimiter,
  hasVanitySuffix,
  mineVanitySalt,
  predictCloneAddress,
} from '@pour/shared';
import { describe, expect, it } from 'vitest';
import { type Address, type Hex, getAddress, verifyTypedData, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { buildApiApp } from '../app.js';
import { loadApiConfig } from '../config.js';
import { registerSaltRoutes } from '../routes/salts.js';
import { InMemoryApiRepository } from '../store.js';
import Fastify from 'fastify';
import { ApiError } from '../errors.js';

const SALT_SIGNER_PK = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d' as const;
const SALT_SIGNER_ACCOUNT = privateKeyToAccount(SALT_SIGNER_PK);
const LAUNCH_FACTORY = getAddress('0x1111111111111111111111111111111111111111');
const MEME_IMPL = getAddress('0x3333333333333333333333333333333333333333');
const CREATOR_A = getAddress('0x8888888888888888888888888888888888888888');
const CREATOR_B = getAddress('0x9999999999999999999999999999999999999999');

describe('0x...901d vanity salt reservation & stats routes', () => {
  it('mines/reserves creator-bound 0x...901d salt matching predictCloneAddress and EIP-712 verifyTypedData', async () => {
    let nowSeconds = 1_700_000_000;
    const now = () => nowSeconds;

    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      LAUNCH_FACTORY_ADDRESS: LAUNCH_FACTORY,
      MEME_TOKEN_IMPLEMENTATION_ADDRESS: MEME_IMPL,
      SALT_SIGNER_PRIVATE_KEY: SALT_SIGNER_PK,
    });
    const repo = new InMemoryApiRepository({ now });
    const { app } = buildApiApp({ config, repo, now });

    const res1 = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      payload: { creator: CREATOR_A },
    });
    expect(res1.statusCode).toBe(200);
    const body1 = res1.json<{
      userSalt: Hex;
      predictedAddress: Address;
      creator: Address;
      deadline: number;
      signature: Hex;
    }>();

    expect(hasVanitySuffix(body1.predictedAddress)).toBe(true);
    expect(body1.predictedAddress.toLowerCase().endsWith('901d')).toBe(true);
    expect(predictCloneAddress(MEME_IMPL, body1.userSalt, LAUNCH_FACTORY)).toBe(body1.predictedAddress);
    expect(body1.creator).toBe(CREATOR_A);
    expect(body1.deadline).toBe(1_700_000_285);

    const typedData = buildSaltReservationTypedData({
      chainId: 99901,
      verifyingContract: LAUNCH_FACTORY,
      userSalt: body1.userSalt,
      creator: CREATOR_A,
      deadline: BigInt(body1.deadline),
    });
    expect(
      await verifyTypedData({
        ...typedData,
        address: SALT_SIGNER_ACCOUNT.address,
        signature: body1.signature,
      }),
    ).toBe(true);

    // Idempotent reuse within TTL
    nowSeconds += 120;
    const res2 = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      payload: { creator: CREATOR_A },
    });
    expect(res2.statusCode).toBe(200);
    const body2 = res2.json<{ userSalt: Hex; predictedAddress: Address }>();
    expect(body2.userSalt).toBe(body1.userSalt);
    expect(body2.predictedAddress).toBe(body1.predictedAddress);

    // Different creator gets a distinct salt
    const resB = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      payload: { creator: CREATOR_B },
    });
    expect(resB.statusCode).toBe(200);
    const bodyB = resB.json<{ userSalt: Hex; predictedAddress: Address }>();
    expect(bodyB.userSalt).not.toBe(body1.userSalt);

    const stats1 = await app.inject({ method: 'GET', url: '/v1/salts/stats' });
    expect(stats1.statusCode).toBe(200);
    expect(stats1.json()).toEqual({ available: 0, reserved: 2, consumed: 0, suffix: '901d' });

    // After TTL + 30s clock-skew buffer expire, salts return to available pool
    nowSeconds += 340;
    const statsExpired = await app.inject({ method: 'GET', url: '/v1/salts/stats' });
    expect(statsExpired.statusCode).toBe(200);
    expect(statsExpired.json()).toEqual({ available: 2, reserved: 0, consumed: 0, suffix: '901d' });

    // Rejects zero-address creator cleanly
    const zeroRes = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      payload: { creator: zeroAddress },
    });
    expect(zeroRes.statusCode).toBe(400);

    await app.close();
  }, 20_000);

  it('deduplicates concurrent same-creator reservations and skips on-chain used or launched salts', async () => {
    let nowSeconds = 1_700_000_000;
    const now = () => nowSeconds;

    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      LAUNCH_FACTORY_ADDRESS: LAUNCH_FACTORY,
      MEME_TOKEN_IMPLEMENTATION_ADDRESS: MEME_IMPL,
      SALT_SIGNER_PRIVATE_KEY: SALT_SIGNER_PK,
    });
    const repo = new InMemoryApiRepository({ now });
    // Pre-seed two deterministic 0x...901d salts so pool-claim & dedup paths are flake-free
    const pre1 = mineVanitySalt({ implementation: MEME_IMPL, deployer: LAUNCH_FACTORY, startNonce: 1n });
    const pre2 = mineVanitySalt({
      implementation: MEME_IMPL,
      deployer: LAUNCH_FACTORY,
      startNonce: BigInt(pre1.iterations) + 1n,
    });
    await repo.upsertReservedSalt({
      userSalt: pre1.userSalt,
      predictedAddress: pre1.predictedAddress,
      creatorAddress: null,
      reservedAt: null,
      reservationExpiresAt: null,
      consumedTxHash: null,
      createdAt: nowSeconds - 10,
    });
    await repo.upsertReservedSalt({
      userSalt: pre2.userSalt,
      predictedAddress: pre2.predictedAddress,
      creatorAddress: null,
      reservedAt: null,
      reservationExpiresAt: null,
      consumedTxHash: null,
      createdAt: nowSeconds - 5,
    });

    const usedOnChain = new Set<string>();
    const { app } = buildApiApp({
      config,
      repo,
      now,
      usedSaltChecker: {
        isSaltUsed(salt) {
          return Promise.resolve(usedOnChain.has(salt.toLowerCase()));
        },
      },
    });

    // Concurrent same-creator requests deduplicate to the exact same reservation
    const [r1, r2] = await Promise.all([
      app.inject({ method: 'POST', url: '/v1/salts/reserve', payload: { creator: CREATOR_A } }),
      app.inject({ method: 'POST', url: '/v1/salts/reserve', payload: { creator: CREATOR_A } }),
    ]);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    const b1 = r1.json<{ userSalt: Hex; predictedAddress: Address }>();
    const b2 = r2.json<{ userSalt: Hex; predictedAddress: Address }>();
    expect(b1.userSalt).toBe(b2.userSalt);

    // Mark that salt used on-chain and advance past TTL + buffer: CREATOR_B must NEVER receive the spent salt
    usedOnChain.add(b1.userSalt.toLowerCase());
    nowSeconds += 350;
    const r3 = await app.inject({ method: 'POST', url: '/v1/salts/reserve', payload: { creator: CREATOR_B } });
    expect(r3.statusCode).toBe(200);
    const b3 = r3.json<{ userSalt: Hex; predictedAddress: Address }>();
    expect(b3.userSalt).not.toBe(b1.userSalt);
    expect(hasVanitySuffix(b3.predictedAddress)).toBe(true);

    const stats = await app.inject({ method: 'GET', url: '/v1/salts/stats' });
    expect(stats.json()).toEqual({ available: 0, reserved: 1, consumed: 1, suffix: '901d' });
    await app.close();
  }, 20_000);

  it('prevents cross-IP creator lockout, refreshes near-expiry salts (<60s), enforces 10 req/min limit, and returns 503 SALT_POOL_BUSY when mining queue is full (BK-H5, BK-M11)', async () => {
    let nowSeconds = 1_700_000_000;
    const now = () => nowSeconds;
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      LAUNCH_FACTORY_ADDRESS: LAUNCH_FACTORY,
      MEME_TOKEN_IMPLEMENTATION_ADDRESS: MEME_IMPL,
      SALT_SIGNER_PRIVATE_KEY: SALT_SIGNER_PK,
    });
    const repo = new InMemoryApiRepository({ now });
    const pre1 = mineVanitySalt({ implementation: MEME_IMPL, deployer: LAUNCH_FACTORY, startNonce: 1n });
    const pre2 = mineVanitySalt({
      implementation: MEME_IMPL,
      deployer: LAUNCH_FACTORY,
      startNonce: BigInt(pre1.iterations) + 1n,
    });
    await repo.upsertReservedSalt({
      userSalt: pre1.userSalt,
      predictedAddress: pre1.predictedAddress,
      creatorAddress: null,
      reservedAt: null,
      reservationExpiresAt: null,
      consumedTxHash: null,
      createdAt: nowSeconds - 10,
    });
    await repo.upsertReservedSalt({
      userSalt: pre2.userSalt,
      predictedAddress: pre2.predictedAddress,
      creatorAddress: null,
      reservedAt: null,
      reservationExpiresAt: null,
      consumedTxHash: null,
      createdAt: nowSeconds - 5,
    });

    const { app } = buildApiApp({ config, repo, now });

    // IP 1 reserves CREATOR_A's salt (e.g., attacker probing victim's creator address)
    const ip1Res = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      remoteAddress: '203.0.113.1',
      payload: { creator: CREATOR_A },
    });
    expect(ip1Res.statusCode).toBe(200);
    expect(ip1Res.headers['cache-control']).toBe('no-store');
    const ip1Body = ip1Res.json<{ userSalt: Hex; deadline: number }>();

    // Legitimate CREATOR_A at IP 2 is NOT 409-locked out (SaltReservation is EIP-712 bound to creator) (BK-H5)
    const ip2Res = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      remoteAddress: '203.0.113.2',
      payload: { creator: CREATOR_A },
    });
    expect(ip2Res.statusCode).toBe(200);
    expect(ip2Res.json<{ userSalt: Hex }>().userSalt).toBe(ip1Body.userSalt);

    // Near-expiry reservation (<= 60s remaining) is NOT reused; a fresh reservation is issued (BK-M11)
    nowSeconds = ip1Body.deadline - 60;
    const freshRes = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      remoteAddress: '203.0.113.2',
      payload: { creator: CREATOR_A },
    });
    expect(freshRes.statusCode).toBe(200);
    const freshBody = freshRes.json<{ userSalt: Hex; deadline: number }>();
    expect(freshBody.userSalt).not.toBe(ip1Body.userSalt);
    expect(freshBody.deadline).toBeGreaterThan(ip1Body.deadline);

    // Tightened per-IP rate limit (10 req/min): 9 more from IP 1 succeed, 11th returns 429
    for (let i = 0; i < 9; i += 1) {
      const ok = await app.inject({
        method: 'POST',
        url: '/v1/salts/reserve',
        remoteAddress: '203.0.113.1',
        payload: { creator: CREATOR_A },
      });
      expect(ok.statusCode).toBe(200);
    }
    const limited = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      remoteAddress: '203.0.113.1',
      payload: { creator: CREATOR_A },
    });
    expect(limited.statusCode).toBe(429);
    await app.close();

    // Bounded mining queue overload returns HTTP 503 SALT_POOL_BUSY
    const busyApp = Fastify();
    busyApp.setErrorHandler((err, _req, reply) => {
      if (err instanceof ApiError) {
        return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
      }
      throw err;
    });
    const busyLimiter = createConcurrencyLimiter(1, 0);
    let releaseBlocker!: () => void;
    const blockerPromise = busyLimiter(
      () =>
        new Promise<void>((resolve) => {
          releaseBlocker = resolve;
        }),
    );
    registerSaltRoutes(busyApp, {
      config,
      repo: new InMemoryApiRepository({ now }),
      now,
      miningLimiter: busyLimiter,
    });
    const busyRes = await busyApp.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      payload: { creator: CREATOR_B },
    });
    expect(busyRes.statusCode).toBe(503);
    expect(busyRes.json<{ error: { code: string } }>().error.code).toBe('SALT_POOL_BUSY');
    releaseBlocker();
    await blockerPromise;
    await busyApp.close();
  }, 20_000);

  it('returns 503 SALT_POOL_EMPTY when DISABLE_ONDEMAND_SALT_MINING=true and pool is exhausted (M-5)', async () => {
    const now = () => 1_700_000_000;
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      LAUNCH_FACTORY_ADDRESS: LAUNCH_FACTORY,
      MEME_TOKEN_IMPLEMENTATION_ADDRESS: MEME_IMPL,
      SALT_SIGNER_PRIVATE_KEY: SALT_SIGNER_PK,
      DISABLE_ONDEMAND_SALT_MINING: 'true',
    });
    expect(config.disableOndemandSaltMining).toBe(true);

    const repo = new InMemoryApiRepository({ now });
    const { app } = buildApiApp({ config, repo, now });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      payload: { creator: CREATOR_A },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('SALT_POOL_EMPTY');

    await app.close();
  });

  it('caps active unconsumed salt reservations to 3 per IP (429), frees slots when consumed, and enforces 4096-byte bodyLimit', async () => {
    const nowSeconds = 1_700_000_000;
    const now = () => nowSeconds;
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      LAUNCH_FACTORY_ADDRESS: LAUNCH_FACTORY,
      MEME_TOKEN_IMPLEMENTATION_ADDRESS: MEME_IMPL,
      SALT_SIGNER_PRIVATE_KEY: SALT_SIGNER_PK,
    });
    const repo = new InMemoryApiRepository({ now });

    // Pre-seed 5 deterministic salts so tests run fast without mining
    let nonce = 1n;
    for (let i = 0; i < 5; i += 1) {
      const mined = mineVanitySalt({ implementation: MEME_IMPL, deployer: LAUNCH_FACTORY, startNonce: nonce });
      nonce += BigInt(mined.iterations) + 1n;
      await repo.upsertReservedSalt({
        userSalt: mined.userSalt,
        predictedAddress: mined.predictedAddress,
        creatorAddress: null,
        reservedAt: null,
        reservationExpiresAt: null,
        consumedTxHash: null,
        createdAt: nowSeconds - 10 + i,
      });
    }

    const { app } = buildApiApp({ config, repo, now });

    const creators = [
      getAddress('0x1000000000000000000000000000000000000001'),
      getAddress('0x1000000000000000000000000000000000000002'),
      getAddress('0x1000000000000000000000000000000000000003'),
      getAddress('0x1000000000000000000000000000000000000004'),
    ];

    const reservedSalts: Hex[] = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/salts/reserve',
        remoteAddress: '198.51.100.77',
        payload: { creator: creators[i]! },
      });
      expect(res.statusCode).toBe(200);
      reservedSalts.push(res.json<{ userSalt: Hex }>().userSalt);
    }

    // 4th distinct creator from same IP is rejected with 429 SALT_IP_LIMIT_EXCEEDED
    const blocked = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      remoteAddress: '198.51.100.77',
      payload: { creator: creators[3]! },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json<{ error: { code: string } }>().error.code).toBe('SALT_IP_LIMIT_EXCEEDED');

    // Idempotent reuse of an already-reserved creator on the same IP still succeeds
    const reuse = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      remoteAddress: '198.51.100.77',
      payload: { creator: creators[0]! },
    });
    expect(reuse.statusCode).toBe(200);
    expect(reuse.json<{ userSalt: Hex }>().userSalt).toBe(reservedSalts[0]);

    // A different IP is unaffected by the first IP's cap
    const otherIp = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      remoteAddress: '198.51.100.88',
      payload: { creator: creators[3]! },
    });
    expect(otherIp.statusCode).toBe(200);

    // Consuming one of IP 1's salts on-chain immediately frees its IP slot
    await repo.markSaltConsumed(reservedSalts[0]!, `0x${'ab'.repeat(32)}`);
    const creator5 = getAddress('0x1000000000000000000000000000000000000005');
    const freed = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      remoteAddress: '198.51.100.77',
      payload: { creator: creator5 },
    });
    expect(freed.statusCode).toBe(200);

    // Oversized body (>4096 bytes) rejected with 413 PAYLOAD_TOO_LARGE
    const oversized = await app.inject({
      method: 'POST',
      url: '/v1/salts/reserve',
      remoteAddress: '198.51.100.99',
      payload: { creator: creator5, padding: 'a'.repeat(5000) },
    });
    expect(oversized.statusCode).toBe(413);

    await app.close();
  });
});
