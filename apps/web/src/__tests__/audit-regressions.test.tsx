import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { zeroAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { deriveHypeUsdPrice, getAssetDecimals } from '@/lib/pool';
import { OAuthStartResponseSchema } from '@/lib/schemas';

describe('Whole-branch audit regressions', () => {
  describe('[M3] OAuthStartResponseSchema authorizeUrl origin validation', () => {
    const basePayload = {
      state: 'oauth_state_1234567890abcdef',
      expiresAt: 1_765_383_000,
    };

    it('accepts official https://x.com/ and https://twitter.com/ OAuth URLs', () => {
      expect(
        OAuthStartResponseSchema.safeParse({
          ...basePayload,
          authorizeUrl: 'https://x.com/i/oauth2/authorize?client_id=pour',
        }).success,
      ).toBe(true);

      expect(
        OAuthStartResponseSchema.safeParse({
          ...basePayload,
          authorizeUrl: 'https://twitter.com/i/oauth2/authorize?client_id=pour',
        }).success,
      ).toBe(true);
    });

    it('rejects non-X origins, lookalike subdomains, and non-HTTPS schemes', () => {
      const maliciousUrls = [
        'https://evil.com/phish',
        'https://x.com.evil.com/i/oauth2/authorize',
        'https://twitter.com.attacker.tld/login',
        'http://x.com/i/oauth2/authorize',
        'https://user@x.com/i/oauth2/authorize',
        'javascript:alert(1)',
      ];

      for (const authorizeUrl of maliciousUrls) {
        expect(
          OAuthStartResponseSchema.safeParse({
            ...basePayload,
            authorizeUrl,
          }).success,
          `expected ${authorizeUrl} to be rejected`,
        ).toBe(false);
      }
    });
  });

  describe('[C3 helper] getAssetDecimals and deriveHypeUsdPrice', () => {
    it('resolves exact decimals for USDC (6), UBTC/EQSPCX/EQTSLA (8), and HYPE/kHYPE/wNVDAx (18)', () => {
      expect(getAssetDecimals(zeroAddress)).toBe(18);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.USDC)).toBe(6);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.USDC.toLowerCase())).toBe(6);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.UBTC)).toBe(8);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.EQSPCX)).toBe(8);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.EQTSLA)).toBe(8);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.KHYPE)).toBe(18);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.WNVDAX)).toBe(18);
      expect(getAssetDecimals('0x1234567890123456789012345678901234567890')).toBe(18);
    });

    it('derives live HYPE USD price from /v1/stats dailyPotUsd / dailyPotHype and falls back to 25 when unavailable', () => {
      expect(
        deriveHypeUsdPrice({
          dailyPotUsd: '7200.00',
          dailyPotHype: (200n * 10n ** 18n).toString(),
        }),
      ).toBe(36);

      expect(deriveHypeUsdPrice(undefined)).toBe(25);
      expect(deriveHypeUsdPrice({ dailyPotUsd: '0', dailyPotHype: '0' })).toBe(25);
      expect(deriveHypeUsdPrice({ dailyPotUsd: '100', dailyPotHype: '0' })).toBe(25);
      expect(deriveHypeUsdPrice({ dailyPotUsd: 'NaN', dailyPotHype: '1000000000000000000' })).toBe(25);
    });
  });
});
