import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PourLogo } from '@/components/brand/PourLogo';
import { PourMark } from '@/components/brand/PourMark';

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
