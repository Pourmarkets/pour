import { getAddress, zeroAddress } from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REFERRAL_STORAGE_KEY,
  buildReferralUrl,
  captureReferrerFromSearch,
  getStoredReferrer,
  parseReferrerParam,
  resolveEffectiveReferrer,
  saveReferrer,
} from '@/lib/referral';

const REF_LOWER = '0x1111111111111111111111111111111111111111';
const REF_ADDR = getAddress(REF_LOWER);
const OTHER_ADDR = getAddress('0x2222222222222222222222222222222222222222');

describe('referral attribution helpers', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('parses, checksums, and validates ?ref= addresses while rejecting zeroAddress and invalid strings', () => {
    expect(parseReferrerParam(REF_LOWER)).toBe(REF_ADDR);
    expect(parseReferrerParam(`  ${REF_LOWER}  `)).toBe(REF_ADDR);
    expect(parseReferrerParam(zeroAddress)).toBeNull();
    expect(parseReferrerParam('not-an-address')).toBeNull();
    expect(parseReferrerParam('')).toBeNull();
    expect(parseReferrerParam(null)).toBeNull();
  });

  it('persists and reads referrer in localStorage safely, including Safari private mode storage errors', () => {
    expect(getStoredReferrer()).toBeNull();
    expect(saveReferrer(REF_LOWER)).toBe(REF_ADDR);
    expect(window.localStorage.getItem(REFERRAL_STORAGE_KEY)).toBe(REF_ADDR);
    expect(getStoredReferrer()).toBe(REF_ADDR);

    // Invalid value does not overwrite valid stored referrer
    expect(saveReferrer('invalid')).toBeNull();
    expect(getStoredReferrer()).toBe(REF_ADDR);

    // Gracefully handles localStorage throwing SecurityError/QuotaExceededError
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('SecurityError');
      },
      setItem: () => {
        throw new DOMException('QuotaExceededError');
      },
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      length: 0,
    });

    try {
      expect(getStoredReferrer()).toBeNull();
      expect(saveReferrer(OTHER_ADDR)).toBe(OTHER_ADDR);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('captures ?ref= from search string or falls back to stored referrer', () => {
    expect(captureReferrerFromSearch(`?foo=1&ref=${REF_LOWER}`)).toBe(REF_ADDR);
    expect(getStoredReferrer()).toBe(REF_ADDR);

    // Non-ref search preserves previously captured referrer
    expect(captureReferrerFromSearch('?tab=arena')).toBe(REF_ADDR);

    // Invalid ?ref= preserves existing stored referrer
    expect(captureReferrerFromSearch('?ref=0xbad')).toBe(REF_ADDR);
  });

  it('enforces anti-self-referral parity with ZapRouter._normalizeReferrer', () => {
    expect(resolveEffectiveReferrer(null, OTHER_ADDR)).toBe(zeroAddress);
    expect(resolveEffectiveReferrer(zeroAddress, OTHER_ADDR)).toBe(zeroAddress);
    expect(resolveEffectiveReferrer(REF_ADDR, REF_ADDR)).toBe(zeroAddress);
    expect(resolveEffectiveReferrer(REF_LOWER as `0x${string}`, REF_ADDR)).toBe(zeroAddress);
    expect(resolveEffectiveReferrer(REF_ADDR, null)).toBe(REF_ADDR);
    expect(resolveEffectiveReferrer(REF_ADDR, OTHER_ADDR)).toBe(REF_ADDR);
  });

  it('builds shareable referral URLs only for valid non-zero EVM accounts and http(s) origins', () => {
    expect(buildReferralUrl('https://pourmarkets.xyz', '/', REF_LOWER as `0x${string}`)).toBe(
      `https://pourmarkets.xyz/?ref=${REF_ADDR}`,
    );
    expect(
      buildReferralUrl(
        'https://pourmarkets.xyz/',
        '/token/0x100000000000000000000000000000000000901d',
        REF_ADDR,
      ),
    ).toBe(`https://pourmarkets.xyz/token/0x100000000000000000000000000000000000901d?ref=${REF_ADDR}`);
    expect(buildReferralUrl('https://pourmarkets.xyz', '/', zeroAddress)).toBeNull();
    expect(buildReferralUrl('https://pourmarkets.xyz', '/', null)).toBeNull();
    expect(buildReferralUrl('javascript:alert(1)', '/', REF_ADDR)).toBeNull();
  });
});
