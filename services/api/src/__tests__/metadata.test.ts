import {
  buildTokenMetadataMessage,
  computeTokenMetadataHash,
  normalizeTokenMetadataInput,
} from '@pour/shared';
import { getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { buildApiApp } from '../app.js';
import { loadApiConfig } from '../config.js';
import { InMemoryApiRepository } from '../store.js';

const CREATOR_ACCOUNT = privateKeyToAccount(
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
);
const ATTACKER_ACCOUNT = privateKeyToAccount(
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
);
const TOKEN_ADDR = getAddress('0x100000000000000000000000000000000000901d');

async function makeTestApp(nowSeconds: number) {
  const repo = new InMemoryApiRepository();
  repo.seedToken({
    address: TOKEN_ADDR,
    poolId: `0x${'11'.repeat(32)}`,
    name: 'Cat Fund',
    symbol: 'CATF',
    creator: CREATOR_ACCOUNT.address,
  });
  const config = loadApiConfig({
    NODE_ENV: 'test',
    CHAIN_ID: '99901',
    DATABASE_URL: 'postgres://localhost:5432/pour_test',
  });
  const built = await buildApiApp({
    config,
    repo,
    now: () => nowSeconds,
  });
  return { app: built.app, repo };
}

describe('PUT /v1/tokens/:addr/metadata & GET /v1/tokens/:addr', () => {
  it('persists creator-signed metadata with normalized links and serves it on token detail', async () => {
    const now = 1_797_700_000;
    const { app } = await makeTestApp(now);

    const payload = {
      description: 'Backed by real stocks.',
      xUrl: '@pourmarketsxyz',
      websiteUrl: 'pourmarkets.xyz',
      telegramUrl: '@pour_group',
    };
    const normalized = normalizeTokenMetadataInput(payload);
    const payloadHash = computeTokenMetadataHash(normalized);
    const signature = await CREATOR_ACCOUNT.signMessage({
      message: buildTokenMetadataMessage({
        chainId: 99901,
        tokenAddress: TOKEN_ADDR,
        payloadHash,
        timestamp: now,
      }),
    });

    const putRes = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_ADDR}/metadata`,
      headers: {
        'content-type': 'application/json',
        'x-pour-signature': signature,
        'x-pour-timestamp': String(now),
      },
      payload,
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json()).toEqual({
      token: TOKEN_ADDR,
      metadata: {
        description: 'Backed by real stocks.',
        xUrl: 'https://x.com/pourmarketsxyz',
        websiteUrl: 'https://pourmarkets.xyz/',
        telegramUrl: 'https://t.me/pour_group',
        updatedAt: now,
      },
    });

    const getRes = await app.inject({
      method: 'GET',
      url: `/v1/tokens/${TOKEN_ADDR}`,
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().metadata).toEqual({
      description: 'Backed by real stocks.',
      xUrl: 'https://x.com/pourmarketsxyz',
      websiteUrl: 'https://pourmarkets.xyz/',
      telegramUrl: 'https://t.me/pour_group',
      updatedAt: now,
    });

    // Replay with same or older timestamp rejected (409)
    const replayRes = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_ADDR}/metadata`,
      headers: {
        'content-type': 'application/json',
        'x-pour-signature': signature,
        'x-pour-timestamp': String(now),
      },
      payload,
    });
    expect(replayRes.statusCode).toBe(409);

    await app.close();
  });

  it('rejects non-creator signatures (403) and unsafe javascript: URLs (400)', async () => {
    const now = 1_797_700_000;
    const { app } = await makeTestApp(now);

    const payload = { websiteUrl: 'https://pourmarkets.xyz' };
    const payloadHash = computeTokenMetadataHash(normalizeTokenMetadataInput(payload));
    const attackerSig = await ATTACKER_ACCOUNT.signMessage({
      message: buildTokenMetadataMessage({
        chainId: 99901,
        tokenAddress: TOKEN_ADDR,
        payloadHash,
        timestamp: now,
      }),
    });

    const forbiddenRes = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_ADDR}/metadata`,
      headers: {
        'content-type': 'application/json',
        'x-pour-signature': attackerSig,
        'x-pour-timestamp': String(now),
      },
      payload,
    });
    expect(forbiddenRes.statusCode).toBe(403);

    const xssRes = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_ADDR}/metadata`,
      headers: {
        'content-type': 'application/json',
        'x-pour-signature': attackerSig,
        'x-pour-timestamp': String(now),
      },
      payload: { websiteUrl: 'javascript:alert(1)' },
    });
    expect(xssRes.statusCode).toBe(400);

    await app.close();
  });
});
