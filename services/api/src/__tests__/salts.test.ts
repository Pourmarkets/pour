import {
  buildSaltReservationTypedData,
  hasVanitySuffix,
  predictCloneAddress,
} from '@pour/shared';
import { describe, expect, it } from 'vitest';
import { type Address, type Hex, getAddress, verifyTypedData, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { buildApiApp } from '../app.js';
import { loadApiConfig } from '../config.js';
import { InMemoryApiRepository } from '../store.js';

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
    expect(body1.deadline).toBe(1_700_000_300);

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

    // After TTL expires, salts return to available pool
    nowSeconds += 310;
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
  });
});
