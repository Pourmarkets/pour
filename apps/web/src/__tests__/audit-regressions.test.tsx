import { describe, expect, it } from 'vitest';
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
});
