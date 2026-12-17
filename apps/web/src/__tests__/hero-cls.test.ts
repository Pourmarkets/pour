import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(__dirname, '..');

function walkTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      out.push(...walkTsxFiles(full));
    } else if (entry.name.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

describe('Task 34 Part 2: Hero & above-the-fold CLS regression guards', () => {
  it('loads next/font faces with display optional, preload, and fallback metric adjustment', () => {
    const fontsSrc = fs.readFileSync(path.join(SRC_ROOT, 'app/fonts.ts'), 'utf8');
    expect(fontsSrc).toContain("display: 'optional'");
    expect(fontsSrc).toContain('preload: true');
    expect(fontsSrc).toContain("adjustFontFallback: 'Arial'");
    expect(fontsSrc).not.toContain("display: 'swap'");
  });

  it('keeps @keyframes pour-drop compositor-only and reserves hero headline height', () => {
    const css = fs.readFileSync(path.join(SRC_ROOT, 'app/globals.css'), 'utf8');
    const heroH1Block = css.match(/\.pour-hero-h1\s*\{[^}]*\}/)?.[0] ?? '';
    expect(heroH1Block).toContain('min-height:');

    const dropBlock = css.match(/@keyframes pour-drop\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(dropBlock.length).toBeGreaterThan(0);
    expect(dropBlock).not.toContain('font-variation-settings');
  });

  it('gives every production <img> element explicit width and height attributes', () => {
    const files = walkTsxFiles(path.join(SRC_ROOT, 'components'));
    const missing: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const imgTags = content.match(/<img\b[\s\S]*?\/>/g) ?? [];
      for (const tag of imgTags) {
        if (!/\bwidth=/.test(tag) || !/\bheight=/.test(tag)) {
          missing.push(`${path.relative(SRC_ROOT, file)}: ${tag.slice(0, 80)}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
