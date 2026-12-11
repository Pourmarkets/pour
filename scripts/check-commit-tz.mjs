import { execFileSync } from 'node:child_process';

const ZERO_SHA_PATTERN = /^0+$/;

function resolveRange() {
  const cliRange = process.argv[2]?.trim();
  if (cliRange) {
    return cliRange;
  }

  const base = process.env.COMMIT_TZ_BASE?.trim() ?? '';
  const head = process.env.COMMIT_TZ_HEAD?.trim() || 'HEAD';
  if (base.length > 0 && !ZERO_SHA_PATTERN.test(base)) {
    return `${base}..${head}`;
  }

  try {
    const upstream = execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (upstream.length > 0) {
      return `@{u}..${head}`;
    }
  } catch {
    // Fall back to origin/main when no upstream branch is configured.
  }
  return `origin/main..${head}`;
}

const range = resolveRange();
const output = execFileSync('git', ['log', '--format=%h %ad %cd', '--date=format:%z', range], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

if (output.length === 0) {
  process.exit(0);
}

const invalid = [];
for (const line of output.split(/\r?\n/)) {
  const trimmed = line.trim();
  if (trimmed.length === 0) continue;
  const [hash, authorOffset, committerOffset] = trimmed.split(/\s+/);
  if (authorOffset !== '+0000' || committerOffset !== '+0000') {
    invalid.push(hash);
  }
}

if (invalid.length > 0) {
  for (const hash of invalid) {
    console.error(hash);
  }
  console.error('commit timestamps must be UTC (+0000)');
  process.exit(1);
}

process.exit(0);
