import fs from 'node:fs';
import path from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PourLogo } from '@/components/brand/PourLogo';
import { PourMark } from '@/components/brand/PourMark';

vi.mock('next/font/local', () => ({
  default: () => ({ variable: 'mock-font' }),
}));

describe('PourLogo', () => {
  it('renders light/dark brandkit lockup SVGs at 337:100 aspect ratio and the domain pill by default', () => {
    const { container } = render(<PourLogo size={32} />);

    expect(screen.getByRole('img', { name: 'POUR' })).toBeInTheDocument();
    expect(screen.getByText('pourmarkets.xyz')).toBeInTheDocument();

    const imgs = Array.from(container.querySelectorAll('img'));
    expect(imgs).toHaveLength(2);
    expect(imgs[0]).toHaveAttribute('src', '/brand/pour-lockup-light.svg');
    expect(imgs[0]).toHaveAttribute('width', '108');
    expect(imgs[0]).toHaveAttribute('height', '32');
    expect(imgs[1]).toHaveAttribute('src', '/brand/pour-lockup-dark.svg');
    expect(imgs[1]).toHaveAttribute('width', '108');
    expect(imgs[1]).toHaveAttribute('height', '32');
  });

  it('supports icon-only mode using PourMark at 1:1 aspect ratio', () => {
    const { container } = render(<PourLogo size={40} showWordmark={false} />);

    expect(screen.queryByText('pourmarkets.xyz')).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'POUR' })).toBeInTheDocument();

    const imgs = Array.from(container.querySelectorAll('img'));
    expect(imgs).toHaveLength(2);
    expect(imgs[0]).toHaveAttribute('src', '/brand/pour-mark-molten.svg');
    expect(imgs[0]).toHaveAttribute('width', '40');
    expect(imgs[0]).toHaveAttribute('height', '40');
    expect(imgs[1]).toHaveAttribute('src', '/brand/pour-mark-molten-dark.svg');
  });

  it('supports hiding the domain pill while keeping the lockup', () => {
    render(<PourLogo showDomainPill={false} />);

    expect(screen.getByRole('img', { name: 'POUR' })).toBeInTheDocument();
    expect(screen.queryByText('pourmarkets.xyz')).not.toBeInTheDocument();
  });
});

describe('PourMark', () => {
  it('renders light and dark molten brandkit marks with accessible label', () => {
    const { container } = render(<PourMark size={64} title="Daily HYPE Buyback Arena" />);

    expect(screen.getByRole('img', { name: 'Daily HYPE Buyback Arena' })).toBeInTheDocument();

    const imgs = Array.from(container.querySelectorAll('img'));
    expect(imgs).toHaveLength(2);
    expect(imgs[0]).toHaveAttribute('src', '/brand/pour-mark-molten.svg');
    expect(imgs[0]).toHaveAttribute('width', '64');
    expect(imgs[0]).toHaveAttribute('height', '64');
    expect(imgs[1]).toHaveAttribute('src', '/brand/pour-mark-molten-dark.svg');
    expect(imgs[1]).toHaveAttribute('width', '64');
    expect(imgs[1]).toHaveAttribute('height', '64');
  });

  it.each([
    ['sleep', '/brand/pour-cat-sleep.svg', 'Page not found'],
    ['win', '/brand/pour-cat-win.svg', 'Rank 1 Arena winner'],
    ['coin', '/brand/pour-cat-coin.svg', 'Claimable hard-asset dividends'],
  ] as const)('renders mascot expression %s from %s', (expression, expectedSrc, label) => {
    render(<PourMark size={48} expression={expression} title={label} />);

    const img = screen.getByRole('img', { name: label });
    expect(img).toHaveAttribute('src', expectedSrc);
    expect(img).toHaveAttribute('width', '48');
    expect(img).toHaveAttribute('height', '48');
  });
});

describe('RootLayout social share metadata', () => {
  it('configures absolute 1200x630 Open Graph and summary_large_image Twitter metadata and preserves brand assets', async () => {
    const { metadata } = await import('@/app/layout');
    const expectedUrl = 'https://pourmarkets.xyz/brand/pour-og-1200x630.png';
    const expectedAlt = 'POUR: Memes with something real inside.';

    const ogImages = Array.isArray(metadata.openGraph?.images)
      ? metadata.openGraph.images
      : metadata.openGraph?.images
        ? [metadata.openGraph.images]
        : [];
    expect(ogImages).toHaveLength(1);
    expect(ogImages[0]).toEqual({
      url: expectedUrl,
      width: 1200,
      height: 630,
      alt: expectedAlt,
    });

    const twitter = metadata.twitter as {
      card?: string;
      site?: string;
      creator?: string;
      images?: unknown;
    };
    expect(twitter?.card).toBe('summary_large_image');
    expect(twitter?.site).toBe('@pourmarketsxyz');
    expect(twitter?.creator).toBe('@pourmarketsxyz');
    const twImages = Array.isArray(twitter?.images) ? twitter.images : [twitter?.images];
    expect(twImages).toEqual([{ url: expectedUrl, alt: expectedAlt }]);

    const ogPath = path.resolve(process.cwd(), 'public/brand/pour-og-1200x630.png');
    const png = fs.readFileSync(ogPath);
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
    expect(png.length).toBeLessThan(300 * 1024);

    // Keep the 1500x500 X header banner intact in public/brand.
    const bannerPath = path.resolve(process.cwd(), 'public/brand/pour-banner-x-cream-1500x500.png');
    expect(fs.existsSync(bannerPath)).toBe(true);
  });
});
