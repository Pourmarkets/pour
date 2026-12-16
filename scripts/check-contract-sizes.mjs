import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const MAX_RUNTIME_BYTES = 22_000;
const EIP170_LIMIT_BYTES = 24_576;
const REPO_ROOT = resolve(import.meta.dirname, '..');
const CONTRACTS_DIR = join(REPO_ROOT, 'contracts');
const SRC_DIR = join(CONTRACTS_DIR, 'src');
const OUT_DIR = join(CONTRACTS_DIR, 'out');

function listSolFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === 'interfaces') continue;
      results.push(...listSolFiles(full));
    } else if (entry.endsWith('.sol')) {
      results.push(full);
    }
  }
  return results;
}

function runtimeByteLength(deployedHex) {
  if (typeof deployedHex !== 'string') return 0;
  const body = deployedHex.startsWith('0x') ? deployedHex.slice(2) : deployedHex;
  if (body.length === 0) return 0;
  // Unlinked library placeholders (`__$<34-hex-chars>$__`, 40 chars) represent a 20-byte (40 hex char) address.
  return body.length / 2;
}

function main() {
  const solFiles = listSolFiles(SRC_DIR);
  const rows = [];

  for (const solPath of solFiles) {
    const fileName = solPath.split(/[\\/]/).pop();
    const artifactDir = join(OUT_DIR, fileName);
    let artifacts;
    try {
      artifacts = readdirSync(artifactDir).filter((f) => f.endsWith('.json'));
    } catch {
      continue;
    }

    for (const jsonFile of artifacts) {
      const name = jsonFile.replace(/\.json$/, '');
      if (name.includes('.')) continue;
      const artifact = JSON.parse(readFileSync(join(artifactDir, jsonFile), 'utf8'));
      const deployedObj = artifact?.deployedBytecode?.object;
      const bytes = runtimeByteLength(deployedObj);
      if (bytes === 0) continue;
      const relSource = relative(CONTRACTS_DIR, solPath).replace(/\\/g, '/');
      rows.push({
        name,
        source: relSource,
        bytes,
        marginEip170: EIP170_LIMIT_BYTES - bytes,
        marginGate: MAX_RUNTIME_BYTES - bytes,
      });
    }
  }

  if (rows.length === 0) {
    console.error('No compiled contract artifacts found under contracts/out. Run `forge build` first.');
    process.exit(1);
  }

  rows.sort((a, b) => b.bytes - a.bytes);
  console.log(`Contract runtime size gate (max ${MAX_RUNTIME_BYTES.toLocaleString()} bytes, EIP-170 ${EIP170_LIMIT_BYTES.toLocaleString()} bytes):`);
  let failed = false;
  for (const row of rows) {
    const status = row.bytes <= MAX_RUNTIME_BYTES ? 'OK  ' : 'FAIL';
    if (row.bytes > MAX_RUNTIME_BYTES) failed = true;
    console.log(
      `  [${status}] ${row.name.padEnd(28)} ${String(row.bytes).padStart(6)} B  (EIP-170 margin: ${String(row.marginEip170).padStart(6)} B)  ${row.source}`,
    );
  }

  if (failed) {
    console.error(`\nOne or more deployed contracts exceed the ${MAX_RUNTIME_BYTES}-byte runtime ceiling.`);
    process.exit(1);
  }
  console.log(`\nAll ${rows.length} contracts are within the ${MAX_RUNTIME_BYTES}-byte runtime ceiling.`);
}

main();
