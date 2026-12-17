import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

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

const DISALLOWED_PATTERNS: ReadonlyArray<{ readonly label: string; readonly regex: RegExp }> = [
  { label: '25% Instant', regex: /25%\s+instant/i },
  { label: 'instant 25%', regex: /instant\s+25%/i },
  { label: '(25% Fee)', regex: /\(25%\s+fee\)/i },
  { label: '25% referral fees', regex: /25%\s+referral\s+fees/i },
  { label: 'in the exact same block', regex: /in the exact same block/i },
];

describe('Part 4: honest referral reward copy (audit M10)', () => {
  it('eliminates misleading 25% trade wording and same-block phrasing across production web source', () => {
    const srcDir = path.resolve(__dirname, '..');
    const files = walkSourceFiles(srcDir);
    expect(files.length).toBeGreaterThan(20);

    const violations: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(srcDir, file).replace(/\\/g, '/');
      for (const pattern of DISALLOWED_PATTERNS) {
        if (pattern.regex.test(content)) {
          violations.push(`${rel}: matched "${pattern.label}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('uses "0.10% of every trade (25% of the protocol fee)" across all 5 audit referral surfaces', () => {
    const surfaces = [
      'components/token/ReferralShareBox.tsx',
      'components/portfolio/PortfolioView.tsx',
      'components/layout/ReferralBanner.tsx',
      'components/token/ZapTradePanel.tsx',
      'components/arena/ArenaReferrerTable.tsx',
    ];
    const srcDir = path.resolve(__dirname, '..');
    for (const rel of surfaces) {
      const content = fs.readFileSync(path.join(srcDir, rel), 'utf8').replace(/\s+/g, ' ');
      expect(content, rel).toContain('0.10% of every trade (25% of the protocol fee)');
    }
    const portfolio = fs
      .readFileSync(path.join(srcDir, 'components/portfolio/PortfolioView.tsx'), 'utf8')
      .replace(/\s+/g, ' ');
    expect(portfolio).toContain('(0.10% of volume)');
    expect(portfolio).toContain('credited as the trade settles');
  });
});
