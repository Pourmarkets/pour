import { execFileSync } from 'node:child_process';

function resolveRange() {
  try {
    const upstream = execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (upstream.length > 0) {
      return '@{u}..HEAD';
    }
  } catch {
    // Fall back to origin/main when no upstream branch is configured.
  }
  return 'origin/main..HEAD';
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
