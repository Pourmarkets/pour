import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const EXCLUDED_PREFIXES = ['contracts/lib/'];
const EXCLUDED_FILES = new Set(['pnpm-lock.yaml', '.gitignore']);

const FORBIDDEN_PATTERNS = [
  new RegExp(`${['Co', 'Authored', 'By'].join('-')}:\\s*`, 'i'),
  new RegExp(`-----BEGIN [A-Z ]*${['PRI', 'VATE'].join('')} ${['K', 'EY'].join('')}-----`),
  new RegExp(
    `(?:^|[\\s'"\`])(?:\\/${['Us', 'ers'].join('')}\\/|\\/${['ho', 'me'].join('')}\\/|[A-Za-z]:\\\\${['Us', 'ers'].join('')}\\\\)`,
    'i',
  ),
  new RegExp(`\\b(?:${['gh', 'p'].join('')}|${['git', 'hub_pat'].join('')})_[A-Za-z0-9_]{20,}\\b`),
  new RegExp(`\\b${['s', 'k-'].join('')}(?:${['an', 't'].join('')}|${['pr', 'oj'].join('')})-[A-Za-z0-9_-]{20,}\\b`),
  new RegExp(`\\b${['S', 'E', 'N', 'T'].join('')}\\b`),
  new RegExp(`\\b${['RA', 'DE', 'MA'].join('')}\\b`, 'i'),
  new RegExp(
    `\\.(?:${['super', 'powers'].join('')}|${['ag', 'ents'].join('')}|${['gem', 'ini'].join('')}|${['cur', 'sor'].join('')}(?:rules|\\/))`,
    'i',
  ),
  new RegExp(
    `\\b(?:${['anth', 'ropic'].join('')}|${['clau', 'de'].join('')}|${['chat', 'gpt'].join('')}|${['open', 'ai'].join('')}|${['copi', 'lot'].join('')}|${['anti', 'gravity'].join('')}|${['gem', 'ini'].join('')}|${['gp', 't-'].join('')}[345]|${['co', 'dex'].join('')})\\b`,
    'i',
  ),
  new RegExp(
    `@(?:${['gm', 'ail'].join('')}\\.com|${['pro', 'ton'].join('')}\\.me|${['yah', 'oo'].join('')}\\.com|${['out', 'look'].join('')}\\.com|${['icl', 'oud'].join('')}\\.com)\\b`,
    'i',
  ),
  new RegExp(
    `${['post', 'gres'].join('')}(?:ql)?:\\/\\/[^:\\s'"\`]+:[^@\\s'"\`]+@(?!localhost\\b|127\\.0\\.0\\.1\\b|postgres\\b|\\[::1\\]|0\\.0\\.0\\.0\\b)[^\\s'"\`]+`,
    'i',
  ),
];

const files = execSync('git ls-files', { encoding: 'utf8' })
  .trim()
  .split(/\r?\n/)
  .filter(
    (file) =>
      file.length > 0 &&
      !EXCLUDED_FILES.has(file) &&
      !EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix)),
  );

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
