import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DocSectionPage, { generateStaticParams } from '@/app/docs/[slug]/page';
import DocsPage from '@/app/docs/page';
import FeesPage from '@/app/fees/page';
import { Providers } from '@/components/Providers';
import { DocsView } from '@/components/docs/DocsView';
import { Navbar } from '@/components/layout/Navbar';
import { ALL_DOC_SECTIONS, DOC_LEGACY_ID_TO_SLUG, getDocHref } from '@/lib/docs';

const navMock = vi.hoisted(() => ({
  pathname: '/fees',
  push: vi.fn(),
  replace: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => navMock.pathname,
  useRouter: () => ({
    push: navMock.push,
    replace: navMock.replace,
  }),
  notFound: () => navMock.notFound(),
}));

beforeEach(() => {
  navMock.pathname = '/fees';
  navMock.push.mockReset();
  navMock.replace.mockReset();
  navMock.notFound.mockClear();
  window.history.replaceState({}, '', '/docs');
});

function walkSourceFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      files.push(...walkSourceFiles(fullPath));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

describe('Part 1: clean URLs with /fees and /docs/[slug] (no # anywhere)', () => {
  it('links Fees to /fees in desktop and mobile nav and marks it active on /fees', () => {
    navMock.pathname = '/fees';
    render(
      <Providers>
        <Navbar />
      </Providers>,
    );

    const feesLink = screen.getByRole('link', { name: 'Fees' });
    expect(feesLink).toHaveAttribute('href', '/fees');
    expect(feesLink).toHaveAttribute('aria-current', 'page');

    const links = screen.getAllByRole('link');
    for (const link of links) {
      expect(link.getAttribute('href') ?? '').not.toContain('#');
    }
  });

  it('renders /fees page with FeesSection content', () => {
    render(<FeesPage />);
    expect(screen.getByRole('heading', { level: 1, name: /Where a 1% fee goes/i })).toBeInTheDocument();
    expect(screen.getByText(/0\.40 protocol part is fixed in the contract/i)).toBeInTheDocument();
  });

  it('exposes all 25 doc routes via generateStaticParams, renders /docs and /docs/[slug], and calls notFound on unknown slug', async () => {
    const params = generateStaticParams();
    expect(params).toHaveLength(25);
    expect(params).toContainEqual({ slug: 'pairs' });
    expect(params).toContainEqual({ slug: 'fees' });
    expect(params).toContainEqual({ slug: 'roadmap' });
    expect(params).toContainEqual({ slug: 'predict' });
    expect(params).toContainEqual({ slug: 'alpha-vaults' });

    const { unmount } = render(<DocsPage />);
    expect(screen.getByRole('heading', { name: 'What Pour is' })).toBeInTheDocument();
    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('href') ?? '').not.toContain('#');
    }
    unmount();

    const feesDocUi = await DocSectionPage({ params: Promise.resolve({ slug: 'fees' }) });
    render(feesDocUi);
    expect(screen.getByRole('heading', { name: 'Fees and where they go' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Fees and where they go' })).toHaveAttribute(
      'href',
      getDocHref('fees'),
    );
    expect(screen.getByRole('link', { name: 'Fees and where they go' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await expect(
      DocSectionPage({ params: Promise.resolve({ slug: 'not-a-real-section' }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(navMock.notFound).toHaveBeenCalledTimes(1);
  });

  it('redirects legacy /docs#d-... links to /docs/<slug> and searches across all 25 sections without hashes', () => {
    window.history.replaceState({}, '', '/docs#d-arena');
    render(<DocsView activeSlug="what" />);

    expect(navMock.replace).toHaveBeenCalledWith(getDocHref(DOC_LEGACY_ID_TO_SLUG['d-arena']!));

    const search = screen.getByPlaceholderText('Search the docs');
    fireEvent.change(search, { target: { value: 'wash trading' } });
    const arenaLink = screen.getByRole('link', { name: 'Daily Arena' });
    expect(arenaLink).toHaveAttribute('href', '/docs/arena');

    fireEvent.keyDown(search, { key: 'Enter' });
    expect(navMock.push).toHaveBeenCalledWith('/docs/arena');
  });

  it('has zero internal # hrefs or hash-writing replaceState calls across production web source', () => {
    const srcDir = path.resolve(__dirname, '..');
    const files = walkSourceFiles(srcDir);
    expect(files.length).toBeGreaterThan(20);
    expect(ALL_DOC_SECTIONS).toHaveLength(25);

    const violations: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(srcDir, file).replace(/\\/g, '/');
      if (/href\s*=\s*\{?\s*['"`][^'"`]*#/.test(content) || /href:\s*['"`][^'"`]*#/.test(content)) {
        violations.push(`${rel}: internal href contains #`);
      }
      if (/replaceState\([^)]*#/.test(content)) {
        violations.push(`${rel}: replaceState writes #`);
      }
    }
    expect(violations).toEqual([]);
  });
});
