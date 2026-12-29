import { zeroAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sitemap from '@/app/sitemap';
import TokenDetailPage from '@/app/token/[address]/page';
import { ALL_DOC_SECTIONS, getDocHref } from '@/lib/docs';

const notFoundMock = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
);

vi.mock('next/navigation', () => ({
  notFound: () => notFoundMock(),
}));

const ORIGINAL_APP_LIVE = process.env.NEXT_PUBLIC_APP_LIVE;

beforeEach(() => {
  notFoundMock.mockClear();
});

afterEach(() => {
  if (ORIGINAL_APP_LIVE === undefined) delete process.env.NEXT_PUBLIC_APP_LIVE;
  else process.env.NEXT_PUBLIC_APP_LIVE = ORIGINAL_APP_LIVE;
});

describe('Part 6: sitemap routes and non-zero token 404 (audit M15, M16)', () => {
  it('includes /markets, /vaults, /fees, /claim, and all 25 /docs/<slug> routes while excluding wallet-only /portfolio', () => {
    const entries = sitemap();
    const urls = entries.map((entry) => entry.url);

    expect(urls).toContain('https://pourmarkets.xyz');
    expect(urls).toContain('https://pourmarkets.xyz/markets');
    expect(urls).toContain('https://pourmarkets.xyz/swap');
    expect(urls).toContain('https://pourmarkets.xyz/fees');
    expect(urls).toContain('https://pourmarkets.xyz/launch');
    expect(urls).toContain('https://pourmarkets.xyz/arena');
    expect(urls).toContain('https://pourmarkets.xyz/vaults');
    expect(urls).toContain('https://pourmarkets.xyz/claim');
    expect(urls).toContain('https://pourmarkets.xyz/cto');
    expect(urls).toContain('https://pourmarkets.xyz/docs');
    expect(urls).toContain('https://pourmarkets.xyz/docs/roadmap');
    expect(urls).toContain('https://pourmarkets.xyz/docs/predict');
    expect(urls).toContain('https://pourmarkets.xyz/docs/alpha-vaults');

    for (const section of ALL_DOC_SECTIONS) {
      expect(urls).toContain(`https://pourmarkets.xyz${getDocHref(section.slug)}`);
    }

    expect(urls).not.toContain('https://pourmarkets.xyz/portfolio');
    for (const url of urls) {
      expect(url).not.toContain('#');
    }
  });

  it('calls notFound() for zero address and malformed token addresses under both appLive=false and appLive=true', async () => {
    const invalidInputs = [
      zeroAddress,
      '0x0000000000000000000000000000000000000000',
      'not-an-address',
      '0x1234',
      '',
    ];

    for (const appLive of ['false', 'true'] as const) {
      process.env.NEXT_PUBLIC_APP_LIVE = appLive;
      for (const bad of invalidInputs) {
        notFoundMock.mockClear();
        await expect(
          TokenDetailPage({ params: Promise.resolve({ address: bad }) }),
        ).rejects.toThrow('NEXT_NOT_FOUND');
        expect(notFoundMock).toHaveBeenCalledTimes(1);
      }

      notFoundMock.mockClear();
      const validResult = await TokenDetailPage({
        params: Promise.resolve({ address: '0x111100000000000000000000000000000000901d' }),
      });
      expect(validResult).toBeTruthy();
      expect(notFoundMock).not.toHaveBeenCalled();
    }
  });
});
