import { describe, expect, it } from 'vitest';
import {
  buildTokenMetadataMessage,
  computeTokenMetadataHash,
  hasAnyTokenMetadata,
  normalizeTelegramUrl,
  normalizeTokenDescription,
  normalizeTokenMetadataInput,
  normalizeWebsiteUrl,
  normalizeXUrl,
} from '../metadata.js';

describe('token metadata normalization and signing helpers', () => {
  it('normalizes @handles, bare domains, and descriptions canonically', () => {
    const normalized = normalizeTokenMetadataInput({
      description: '  Backed by real stocks.\r\n\r\n\r\nHold to earn.  ',
      xUrl: '@pourmarketsxyz',
      websiteUrl: 'pourmarkets.xyz/launch',
      telegramUrl: '@pour_community',
    });

    expect(normalized).toEqual({
      description: 'Backed by real stocks.\n\nHold to earn.',
      xUrl: 'https://x.com/pourmarketsxyz',
      websiteUrl: 'https://pourmarkets.xyz/launch',
      telegramUrl: 'https://t.me/pour_community',
    });
    expect(hasAnyTokenMetadata(normalized)).toBe(true);
    expect(
      hasAnyTokenMetadata(
        normalizeTokenMetadataInput({ description: '   ', xUrl: '', websiteUrl: null, telegramUrl: undefined }),
      ),
    ).toBe(false);
  });

  it('normalizes twitter.com and t.me invite links cleanly', () => {
    expect(normalizeXUrl('https://twitter.com/pourmarketsxyz/')).toBe('https://x.com/pourmarketsxyz');
    expect(normalizeTelegramUrl('https://t.me/+AbCdEf12345/')).toBe('https://t.me/+AbCdEf12345');
    expect(normalizeWebsiteUrl('https://example.com')).toBe('https://example.com/');
  });

  it('rejects javascript:, data:, http:, localhost, non-X hosts, and >280 char descriptions', () => {
    expect(() => normalizeWebsiteUrl('javascript:alert(1)')).toThrow(/https/i);
    expect(() => normalizeWebsiteUrl('data:text/html,hi')).toThrow(/https/i);
    expect(() => normalizeWebsiteUrl('http://example.com')).toThrow(/https/i);
    expect(() => normalizeWebsiteUrl('https://localhost/test')).toThrow(/public/i);
    expect(() => normalizeWebsiteUrl('https://127.0.0.1/test')).toThrow(/public/i);
    expect(() => normalizeXUrl('https://evil.com/pourmarketsxyz')).toThrow(/x\.com/i);
    expect(() => normalizeTelegramUrl('https://evil.com/group')).toThrow(/t\.me/i);
    expect(() => normalizeTokenDescription('a'.repeat(281))).toThrow(/280/);
  });

  it('produces deterministic payload hashes and canonical EIP-191 messages', () => {
    const meta = normalizeTokenMetadataInput({
      description: 'Real yield meme',
      xUrl: '@pourmarketsxyz',
      websiteUrl: 'https://pourmarkets.xyz',
      telegramUrl: 'https://t.me/pourmarkets',
    });
    const h1 = computeTokenMetadataHash(meta);
    const h2 = computeTokenMetadataHash({ ...meta });
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^0x[0-9a-f]{64}$/);

    const msg = buildTokenMetadataMessage({
      chainId: 99901,
      tokenAddress: '0xe27f84db40C26849d03d1E17802071F596EA901D',
      payloadHash: h1,
      timestamp: 1_797_700_000,
    });
    expect(msg).toBe(
      `POUR:TOKEN_METADATA:99901:0xe27f84db40c26849d03d1e17802071f596ea901d:${h1}:1797700000`,
    );
  });
});
