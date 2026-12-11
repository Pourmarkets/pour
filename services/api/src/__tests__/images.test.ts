import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { buildApiApp } from '../app.js';
import { loadApiConfig } from '../config.js';
import {
  MAX_TOKEN_IMAGE_BYTES,
  buildImageUploadMessage,
  validateImageBuffer,
  verifyImageUploadSignature,
} from '../images.js';
import { InMemoryApiRepository } from '../store.js';

const CREATOR_ACCOUNT = privateKeyToAccount(
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
);
const ATTACKER_ACCOUNT = privateKeyToAccount(
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
);
const TOKEN_ADDR = getAddress('0x100000000000000000000000000000000000901d');

// Valid 1x1 transparent PNG (67 bytes)
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

// Minimal valid JPEG with APP0 + SOF0 (1x1) + EOI
const VALID_JPEG = Buffer.from([
  0xff, 0xd8, // SOI
  0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, // APP0
  0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, // SOF0: 1x1
  0xff, 0xd9, // EOI
]);

// Minimal valid WebP RIFF/WEBP/VP8 keyframe (1x1, 30 bytes)
const VALID_WEBP = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x16, 0x00, 0x00, 0x00, // RIFF + size 22
  0x57, 0x45, 0x42, 0x50, // WEBP
  0x56, 0x50, 0x38, 0x20, // VP8
  0x0a, 0x00, 0x00, 0x00, // chunk size 10
  0x00, 0x00, 0x00, // frame tag (keyframe)
  0x9d, 0x01, 0x2a, // VP8 start code
  0x01, 0x00, // width = 1
  0x01, 0x00, // height = 1
]);

describe('Magic-byte image guard & EIP-191 creator upload auth', () => {
  it('accepts valid PNG, JPEG, and WebP buffers and computes deterministic sha256', () => {
    const png = validateImageBuffer(VALID_PNG);
    expect(png.mimeType).toBe('image/png');
    expect(png.byteSize).toBe(VALID_PNG.length);
    expect(png.sha256).toBe(createHash('sha256').update(VALID_PNG).digest('hex'));

    expect(validateImageBuffer(VALID_JPEG).mimeType).toBe('image/jpeg');
    expect(validateImageBuffer(VALID_WEBP).mimeType).toBe('image/webp');
  });

  it('blocks decompression bombs (> 2048x2048) across PNG, JPEG, and WebP VP8/VP8L/VP8X', () => {
    // PNG with 2049x1 dimensions
    const bigPng = Buffer.from(VALID_PNG);
    bigPng.writeUInt32BE(2049, 16);
    expect(() => validateImageBuffer(bigPng)).toThrowError(/2048x2048/);

    // JPEG SOF0 with 2049x10 dimensions
    const bigJpeg = Buffer.from(VALID_JPEG);
    bigJpeg.writeUInt16BE(10, 25); // height
    bigJpeg.writeUInt16BE(2049, 27); // width
    expect(() => validateImageBuffer(bigJpeg)).toThrowError(/2048x2048/);

    // WebP VP8 with 4096x4096 dimensions
    const bigVp8 = Buffer.from(VALID_WEBP);
    bigVp8.writeUInt16LE(4096, 26);
    bigVp8.writeUInt16LE(4096, 28);
    expect(() => validateImageBuffer(bigVp8)).toThrowError(/2048x2048/);

    // WebP VP8L with 2049x1 dimensions: (width-1)=2048, (height-1)=0
    const bigVp8l = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x11, 0x00, 0x00, 0x00,
      0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
      0x05, 0x00, 0x00, 0x00, 0x2f,
      0x00, 0x08, 0x00, 0x00, // bits = 2048 -> width = 2049, height = 1
    ]);
    expect(() => validateImageBuffer(bigVp8l)).toThrowError(/2048x2048/);

    // WebP VP8X with 3000x3000 dimensions
    const bigVp8x = Buffer.alloc(30);
    bigVp8x.write('RIFF', 0, 'ascii');
    bigVp8x.writeUInt32LE(22, 4);
    bigVp8x.write('WEBPVP8X', 8, 'ascii');
    bigVp8x.writeUInt32LE(10, 16);
    const dimMinus1 = 2999;
    bigVp8x[24] = dimMinus1 & 0xff;
    bigVp8x[25] = (dimMinus1 >> 8) & 0xff;
    bigVp8x[26] = (dimMinus1 >> 16) & 0xff;
    bigVp8x[27] = dimMinus1 & 0xff;
    bigVp8x[28] = (dimMinus1 >> 8) & 0xff;
    bigVp8x[29] = (dimMinus1 >> 16) & 0xff;
    expect(() => validateImageBuffer(bigVp8x)).toThrowError(/2048x2048/);
  });

  it('rejects empty buffers (400) and > 2 MB payloads (413)', () => {
    expect(() => validateImageBuffer(Buffer.alloc(0))).toThrowError(/empty/i);
    try {
      validateImageBuffer(Buffer.alloc(0));
    } catch (err) {
      expect((err as { statusCode: number }).statusCode).toBe(400);
    }

    const oversized = Buffer.concat([VALID_PNG, Buffer.alloc(MAX_TOKEN_IMAGE_BYTES + 1 - VALID_PNG.length)]);
    try {
      validateImageBuffer(oversized);
      expect.unreachable('should have thrown 413');
    } catch (err) {
      expect((err as { statusCode: number }).statusCode).toBe(413);
    }
  });

  it('rejects SVG, HTML, XML, GIF, arbitrary text, and spoofed PNG headers with 415', () => {
    const payloads = [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'),
      Buffer.from('<!doctype html><html><script>alert(1)</script></html>'),
      Buffer.from('<html><body><script>fetch("/steal")</script></body></html>'),
      Buffer.from('<?xml version="1.0"?><svg></svg>'),
      Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;'),
      Buffer.from('plain text masquerading as an image'),
      Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('<script>alert(1)</script>')]),
      Buffer.concat([VALID_PNG, Buffer.from('<script>alert(1)</script>')]),
      // Wrong PNG IHDR chunk length (!== 13)
      Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x05, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      ]),
      // Truncated JPEG missing EOI FF D9
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01]),
      // Malformed WebP chunk tag & RIFF length exceeding buffer
      Buffer.from([
        0x52, 0x49, 0x46, 0x46, 0xff, 0x00, 0x00, 0x00,
        0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x3f,
        0x00, 0x00, 0x00, 0x00,
      ]),
    ];

    for (const payload of payloads) {
      try {
        validateImageBuffer(payload);
        expect.unreachable('should have thrown 415');
      } catch (err) {
        expect((err as { statusCode: number }).statusCode).toBe(415);
      }
    }
  });

  it('verifies EIP-191 creator signature and rejects wrong signer or expired timestamp', async () => {
    const now = 1_700_000_000;
    const { sha256 } = validateImageBuffer(VALID_PNG);
    const message = buildImageUploadMessage({
      chainId: 99901,
      tokenAddress: TOKEN_ADDR,
      sha256,
      timestamp: now,
    });
    expect(message).toBe(
      `POUR:IMAGE_UPLOAD:99901:${TOKEN_ADDR.toLowerCase()}:${sha256}:${now}`,
    );

    const validSig = await CREATOR_ACCOUNT.signMessage({ message });
    await expect(
      verifyImageUploadSignature({
        chainId: 99901,
        tokenAddress: TOKEN_ADDR,
        expectedCreator: CREATOR_ACCOUNT.address,
        sha256,
        signature: validSig,
        timestamp: now,
        nowSeconds: now + 299,
      }),
    ).resolves.toBeUndefined();

    // Expired timestamp (> 300s)
    await expect(
      verifyImageUploadSignature({
        chainId: 99901,
        tokenAddress: TOKEN_ADDR,
        expectedCreator: CREATOR_ACCOUNT.address,
        sha256,
        signature: validSig,
        timestamp: now,
        nowSeconds: now + 301,
      }),
    ).rejects.toMatchObject({ statusCode: 401 });

    // Wrong signer
    const attackerSig = await ATTACKER_ACCOUNT.signMessage({ message });
    await expect(
      verifyImageUploadSignature({
        chainId: 99901,
        tokenAddress: TOKEN_ADDR,
        expectedCreator: CREATOR_ACCOUNT.address,
        sha256,
        signature: attackerSig,
        timestamp: now,
        nowSeconds: now,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('PUT/GET /v1/tokens/:addr/image HTTP routes', () => {
  function createImageApp(nowSeconds: number = 1_700_000_000) {
    let ts = nowSeconds;
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    });
    const repo = new InMemoryApiRepository({ now: () => ts });
    repo.seedToken({
      address: TOKEN_ADDR,
      poolId: `0x${'01'.repeat(32)}`,
      name: 'Pour Gold',
      symbol: 'PGOLD',
      creator: CREATOR_ACCOUNT.address,
    });
    const { app } = buildApiApp({ config, repo, now: () => ts });
    return {
      app,
      setNow: (next: number) => {
        ts = next;
      },
    };
  }

  it('uploads PNG/JPEG/WebP with monotonic EIP-191 creator sig, versioned immutable cache, and rejects rollback replay', async () => {
    const now = 1_700_000_000;
    const { app } = createImageApp(now);

    let lastSha256 = '';
    const uploads = [
      ['png', VALID_PNG, 'image/png', now],
      ['jpeg', VALID_JPEG, 'image/jpeg', now + 1],
      ['webp', VALID_WEBP, 'image/webp', now + 2],
    ] as const;

    for (const [label, buf, expectedMime, uploadTs] of uploads) {
      const sha256 = createHash('sha256').update(buf).digest('hex');
      lastSha256 = sha256;
      const versionTag = sha256.slice(0, 12);
      const message = buildImageUploadMessage({
        chainId: 99901,
        tokenAddress: TOKEN_ADDR,
        sha256,
        timestamp: uploadTs,
      });
      const sig = await CREATOR_ACCOUNT.signMessage({ message });

      const putRes = await app.inject({
        method: 'PUT',
        url: `/v1/tokens/${TOKEN_ADDR}/image`,
        headers: {
          'content-type': 'application/octet-stream',
          'x-pour-signature': sig,
          'x-pour-timestamp': String(uploadTs),
        },
        payload: buf,
      });
      expect(putRes.statusCode, label).toBe(200);
      expect(putRes.json()).toEqual({
        token: TOKEN_ADDR,
        imageUrl: `/v1/tokens/${TOKEN_ADDR}/image?v=${versionTag}`,
        mimeType: expectedMime,
        sha256,
        byteSize: buf.length,
      });

      // Versioned URL serves immutable 1-year cache
      const versionedGet = await app.inject({
        method: 'GET',
        url: `/v1/tokens/${TOKEN_ADDR}/image?v=${versionTag}`,
      });
      expect(versionedGet.statusCode).toBe(200);
      expect(versionedGet.headers['content-type']).toBe(expectedMime);
      expect(versionedGet.headers['x-content-type-options']).toBe('nosniff');
      expect(versionedGet.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(versionedGet.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(versionedGet.headers['etag']).toBe(`"${sha256}"`);
      expect(Buffer.from(versionedGet.rawPayload).equals(buf)).toBe(true);

      // Unversioned URL serves must-revalidate so updated images are never pinned stale
      const unversionedGet = await app.inject({
        method: 'GET',
        url: `/v1/tokens/${TOKEN_ADDR}/image`,
      });
      expect(unversionedGet.statusCode).toBe(200);
      expect(unversionedGet.headers['cache-control']).toBe('public, max-age=60, must-revalidate');

      const notModified = await app.inject({
        method: 'GET',
        url: `/v1/tokens/${TOKEN_ADDR}/image?v=${versionTag}`,
        headers: { 'if-none-match': `"${sha256}"` },
      });
      expect(notModified.statusCode).toBe(304);
      expect(notModified.rawPayload.length).toBe(0);
    }

    // Intra-window replay rollback to older signed PNG upload is rejected with 409
    const oldPngSha = createHash('sha256').update(VALID_PNG).digest('hex');
    const oldSig = await CREATOR_ACCOUNT.signMessage({
      message: buildImageUploadMessage({
        chainId: 99901,
        tokenAddress: TOKEN_ADDR,
        sha256: oldPngSha,
        timestamp: now,
      }),
    });
    const rollbackRes = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_ADDR}/image`,
      headers: {
        'content-type': 'image/png',
        'x-pour-signature': oldSig,
        'x-pour-timestamp': String(now),
      },
      payload: VALID_PNG,
    });
    expect(rollbackRes.statusCode).toBe(409);

    const detail = await app.inject({ method: 'GET', url: `/v1/tokens/${TOKEN_ADDR}` });
    expect(detail.json<{ token: { imageUrl: string | null } }>().token.imageUrl).toBe(
      `/v1/tokens/${TOKEN_ADDR}/image?v=${lastSha256.slice(0, 12)}`,
    );
    await app.close();
  });

  it('rejects SVG/HTML XSS, spoofed PNG headers, > 2MB, and missing/wrong/expired signatures', async () => {
    const now = 1_700_000_000;
    const { app, setNow } = createImageApp(now);

    const xssCases = [
      { contentType: 'image/svg+xml', buf: Buffer.from('<svg onload="alert(1)"></svg>') },
      { contentType: 'image/png', buf: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') },
      { contentType: 'text/html', buf: Buffer.from('<!doctype html><script>alert(1)</script>') },
      { contentType: 'application/octet-stream', buf: Buffer.from('<html><script>alert(1)</script></html>') },
      {
        contentType: 'image/png',
        buf: Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.from('<script>alert(1)</script>'),
        ]),
      },
    ];

    for (const c of xssCases) {
      const sha256 = createHash('sha256').update(c.buf).digest('hex');
      const sig = await CREATOR_ACCOUNT.signMessage({
        message: buildImageUploadMessage({
          chainId: 99901,
          tokenAddress: TOKEN_ADDR,
          sha256,
          timestamp: now,
        }),
      });
      const res = await app.inject({
        method: 'PUT',
        url: `/v1/tokens/${TOKEN_ADDR}/image`,
        headers: {
          'content-type': c.contentType,
          'x-pour-signature': sig,
          'x-pour-timestamp': String(now),
        },
        payload: c.buf,
      });
      expect(res.statusCode).toBe(415);
    }

    // JSON payload rejected with 415
    const jsonRes = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_ADDR}/image`,
      headers: { 'content-type': 'application/json' },
      payload: { svg: '<svg onload=alert(1)>' },
    });
    expect(jsonRes.statusCode).toBe(415);

    // > 2 MB rejected with 413
    const oversized = Buffer.concat([VALID_PNG, Buffer.alloc(MAX_TOKEN_IMAGE_BYTES + 1 - VALID_PNG.length)]);
    const overRes = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_ADDR}/image`,
      headers: { 'content-type': 'image/png' },
      payload: oversized,
    });
    expect(overRes.statusCode).toBe(413);

    // Missing signature -> 401
    const missingSig = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_ADDR}/image`,
      headers: { 'content-type': 'image/png' },
      payload: VALID_PNG,
    });
    expect(missingSig.statusCode).toBe(401);

    // Wrong signer -> 403
    const pngHash = createHash('sha256').update(VALID_PNG).digest('hex');
    const msg = buildImageUploadMessage({
      chainId: 99901,
      tokenAddress: TOKEN_ADDR,
      sha256: pngHash,
      timestamp: now,
    });
    const wrongSig = await ATTACKER_ACCOUNT.signMessage({ message: msg });
    const wrongRes = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_ADDR}/image`,
      headers: {
        'content-type': 'image/png',
        'x-pour-signature': wrongSig,
        'x-pour-timestamp': String(now),
      },
      payload: VALID_PNG,
    });
    expect(wrongRes.statusCode).toBe(403);

    // Expired signature (> 300s) -> 401
    const validSig = await CREATOR_ACCOUNT.signMessage({ message: msg });
    setNow(now + 305);
    const expiredRes = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_ADDR}/image`,
      headers: {
        'content-type': 'image/png',
        'x-pour-signature': validSig,
        'x-pour-timestamp': String(now),
      },
      payload: VALID_PNG,
    });
    expect(expiredRes.statusCode).toBe(401);

    // Auth header check runs BEFORE image parsing/hashing (invalid bytes without signature -> 401, not 415)
    const unauthInvalidBytes = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_ADDR}/image`,
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from('not-an-image'),
    });
    expect(unauthInvalidBytes.statusCode).toBe(401);

    await app.close();
  });
});
