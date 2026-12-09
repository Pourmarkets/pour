import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const EXCLUDED_PREFIXES = ['contracts/lib/', 'docs/'];
const FORBIDDEN_PATTERNS = [
  new RegExp(`${['Co', 'Authored', 'By'].join('-')}:`, 'i'),
  new RegExp(`-----BEGIN [A-Z ]*${['PRIVATE', 'KEY'].join(' ')}-----`),
  new RegExp(`(?:^|[\\s'"\`])(?:\\/${['Users'].join('')}\\/|\\/${['home'].join('')}\\/|[A-Za-z]:\\\\${['Users'].join('')}\\\\)`, 'i'),
  new RegExp(`\\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\\b`),
  new RegExp(`\\bsk-(?:ant|proj)-[A-Za-z0-9_-]{20,}\\b`),
];

const files = execSync('git ls-files', { encoding: 'utf8' })
  .trim()
  .split(/\r?\n/)
  .filter((file) => file.length > 0 && !EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix)));

const violations = [];
for (const file of files) {
  let content;
  try {
    content = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const pattern of FORBIDDEN_PATTERNS) {
    if (pattern.test(content)) {
      violations.push({ file, pattern: pattern.source });
    }
  }
}

if (violations.length > 0) {
  console.error('OPSEC lint failed:', violations);
  process.exit(1);
}

console.log(`OPSEC lint passed (${files.length} files checked).`);
