import { execFileSync, execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const EXCLUDED_PREFIXES = ['contracts/lib/'];
const EXCLUDED_FILES = new Set(['pnpm-lock.yaml', '.gitignore']);

const FORBIDDEN_PATTERNS = [
  new RegExp(`${['Co', 'Authored', 'By'].join('-')}\\b`, 'i'),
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
    `\\.(?:${['super', 'powers'].join('')}|${['ag', 'ents'].join('')}|${['gem', 'ini'].join('')}|${['cur', 'sor'].join('')}(?:rules|\\/)|${['co', 'dex'].join('')}\\/|${['wind', 'surf'].join('')}\\/)`,
    'i',
  ),
  new RegExp(
    `\\b(?:${['anth', 'ropic'].join('')}|${['clau', 'de'].join('')}|${['chat', 'gpt'].join('')}|${['open', 'ai'].join('')}|${['copi', 'lot'].join('')}|${['anti', 'gravity'].join('')}|${['gem', 'ini'].join('')}|${['gp', 't-'].join('')}[345]|${['co', 'dex'].join('')}|${['wind', 'surf'].join('')}|${['ai', 'der'].join('')}|${['roo', 'code'].join('')})\\b`,
    'i',
  ),
  new RegExp(`\\b\\d{8,10}:[A-Za-z0-9_-]{35}\\b`),
  new RegExp(
    `(?:^|[\\r\\n])\\s*[A-Z0-9_]*${['PRI', 'VATE'].join('')}_${['K', 'EY'].join('')}\\s*=\\s*['"]?(?:0x)?[0-9a-fA-F]{64}\\b`,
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

const POST_BASELINE_COMMIT = '68519b7';

function countCommitsInRange(range) {
  try {
    const out = execFileSync('git', ['rev-list', '--count', range], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const parsed = Number.parseInt(out, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function resolveCommitRange() {
  const envRange = process.env.OPSEC_COMMIT_RANGE?.trim();
  if (envRange) {
    return envRange;
  }

  try {
    const upstream = execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (upstream.length > 0 && countCommitsInRange('@{u}..HEAD') > 0) {
      return '@{u}..HEAD';
    }
  } catch {
    // Fall back to origin/main or post-baseline scan when no ahead commits exist on upstream.
  }

  if (countCommitsInRange('origin/main..HEAD') > 0) {
    return 'origin/main..HEAD';
  }

  if (countCommitsInRange(`${POST_BASELINE_COMMIT}..HEAD`) > 0) {
    return `${POST_BASELINE_COMMIT}..HEAD`;
  }

  if (countCommitsInRange('HEAD~1..HEAD') > 0) {
    return 'HEAD~1..HEAD';
  }

  return 'HEAD';
}

function scanCommitMessages() {
  const range = resolveCommitRange();
  if (!range) {
    return { checked: 0, violations: [] };
  }

  let output = '';
  try {
    const args =
      range === 'HEAD'
        ? ['log', '-n', '1', '--format=%h%x1f%an <%ae> | %cn <%ce>%n%B%x1e', 'HEAD']
        : ['log', '--format=%h%x1f%an <%ae> | %cn <%ce>%n%B%x1e', range];
    output = execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return { checked: 0, violations: [] };
  }

  const records = output
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const violations = [];
  for (const record of records) {
    const sep = record.indexOf('\x1f');
    const hash = sep === -1 ? 'unknown' : record.slice(0, sep);
    const body = sep === -1 ? record : record.slice(sep + 1);
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (pattern.test(body)) {
        violations.push({ commit: hash, pattern: pattern.source });
      }
    }
  }

  return { checked: records.length, violations };
}

const REQUIRED_IGNORED_PATHS = [
  '.design/',
  `.${['ag', 'ents'].join('')}/`,
  `.${['ag', 'ent'].join('')}/`,
  `.${['super', 'powers'].join('')}/`,
  `docs/${['super', 'powers'].join('')}/`,
  `.${['clau', 'de'].join('')}/`,
  `.${['cur', 'sor'].join('')}/`,
  `.${['cur', 'sor'].join('')}rules`,
  `.${['co', 'dex'].join('')}/`,
  `.${['gem', 'ini'].join('')}/`,
  `.${['wind', 'surf'].join('')}/`,
  'AGENTS.md',
  `${['CLAU', 'DE'].join('')}.md`,
  `${['GEM', 'INI'].join('')}.md`,
];

const FORBIDDEN_TRACKED_PATH_PATTERNS = [
  new RegExp(`(?:^|\\/)${['CLAU', 'DE'].join('')}\\.md$`, 'i'),
  new RegExp(`(?:^|\\/)${['GEM', 'INI'].join('')}\\.md$`, 'i'),
  new RegExp(`(?:^|\\/)\\.${['super', 'powers'].join('')}(?:\\/|$)`, 'i'),
  new RegExp(`(?:^|\\/)docs\\/${['super', 'powers'].join('')}(?:\\/|$)`, 'i'),
  /(?:^|\/)\.design(?:\/|$)/i,
  new RegExp(`(?:^|\\/)\\.${['ag', 'ent'].join('')}s?(?:\\/|$)`, 'i'),
  new RegExp(`(?:^|\\/)\\.${['cur', 'sor'].join('')}(?:rules|\\/)`, 'i'),
  new RegExp(`(?:^|\\/)\\.${['co', 'dex'].join('')}(?:\\/|$)`, 'i'),
  new RegExp(`(?:^|\\/)\\.${['gem', 'ini'].join('')}(?:\\/|$)`, 'i'),
  new RegExp(`(?:^|\\/)\\.${['wind', 'surf'].join('')}(?:\\/|$)`, 'i'),
  /(?:^|\/)AGENTS\.md$/i,
];

function checkRequiredGitIgnores() {
  const missing = [];
  for (const target of REQUIRED_IGNORED_PATHS) {
    try {
      execFileSync('git', ['check-ignore', '-q', target], {
        stdio: 'ignore',
      });
    } catch {
      missing.push({ ignoreCheck: target, reason: 'path is not ignored by git' });
    }
  }
  return missing;
}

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
violations.push(...checkRequiredGitIgnores());

for (const file of files) {
  for (const pathPattern of FORBIDDEN_TRACKED_PATH_PATTERNS) {
    if (pathPattern.test(file)) {
      violations.push({ file, pattern: `forbidden_path:${pathPattern.source}` });
    }
  }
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

const commitResult = scanCommitMessages();
violations.push(...commitResult.violations);

if (violations.length > 0) {
  console.error('OPSEC lint failed:', violations);
  process.exit(1);
}

console.log(`OPSEC lint passed (${files.length} files, ${commitResult.checked} commits checked).`);
