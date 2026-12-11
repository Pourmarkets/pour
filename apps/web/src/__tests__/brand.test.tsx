import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GoldenGooseMark } from '@/components/brand/GoldenGooseMark';
import { PourLogo } from '@/components/brand/PourLogo';

describe('PourLogo', () => {
  it('renders the wordmark, pourmarkets.xyz pill, and 36x36 crucible SVG by default', () => {
    const { container } = render(<PourLogo />);

    expect(screen.getByText('POUR')).toBeInTheDocument();
    expect(screen.getByText('pourmarkets.xyz')).toBeInTheDocument();

    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute('viewBox', '0 0 36 36');
    expect(svg).toHaveAttribute('width', '36');
    expect(svg).toHaveAttribute('height', '36');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
  });

  it('supports icon-only mode with accessible label and custom size', () => {
    render(<PourLogo size={40} showWordmark={false} />);

    expect(screen.queryByText('POUR')).not.toBeInTheDocument();
    expect(screen.queryByText('pourmarkets.xyz')).not.toBeInTheDocument();

    const icon = screen.getByRole('img', { name: 'POUR' });
    expect(icon).toHaveAttribute('width', '40');
    expect(icon).toHaveAttribute('height', '40');
  });

  it('supports hiding the domain pill while keeping the wordmark', () => {
    render(<PourLogo showDomainPill={false} />);

    expect(screen.getByText('POUR')).toBeInTheDocument();
    expect(screen.queryByText('pourmarkets.xyz')).not.toBeInTheDocument();
  });

  it('assigns unique gradient IDs across multiple instances', () => {
    const { container } = render(
      <div>
        <PourLogo />
        <PourLogo />
      </div>,
    );

    const gradients = Array.from(container.querySelectorAll('linearGradient'));
    const ids = gradients.map((node) => node.getAttribute('id'));
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('GoldenGooseMark', () => {
  it('renders a geometric editorial SVG emblem with accessible label and custom size', () => {
    const { container } = render(<GoldenGooseMark size={64} title="Daily Arena Golden Goose" />);

    const emblem = screen.getByRole('img', { name: 'Daily Arena Golden Goose' });
    expect(emblem).toHaveAttribute('viewBox', '0 0 64 64');
    expect(emblem).toHaveAttribute('width', '64');
    expect(emblem).toHaveAttribute('height', '64');
    expect(container.querySelectorAll('path').length).toBeGreaterThanOrEqual(4);
  });

  it('assigns unique gradient IDs when rendered multiple times', () => {
    const { container } = render(
      <div>
        <GoldenGooseMark />
        <GoldenGooseMark />
      </div>,
    );

    const gradients = Array.from(container.querySelectorAll('linearGradient'));
    const ids = gradients.map((node) => node.getAttribute('id'));
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
