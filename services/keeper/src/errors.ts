import {
  POUR_ALPHA_VAULT_ABI,
  POUR_ALPHA_VAULT_FACTORY_ABI,
  POUR_ERRORS_ABI,
  POUR_PREDICT_ABI,
  sanitizeErrorMessage,
} from '@pour/shared';
import { type Hex, decodeErrorResult } from 'viem';

const EXTRA_ERROR_ABIS = [
  ...POUR_PREDICT_ABI,
  ...POUR_ALPHA_VAULT_ABI,
  ...POUR_ALPHA_VAULT_FACTORY_ABI,
] as const;

const seenErrorNames = new Set<string>(POUR_ERRORS_ABI.map((entry) => entry.name));
const DEDUPED_EXTRA_ERRORS = EXTRA_ERROR_ABIS.filter((entry) => {
  if (entry.type !== 'error' || seenErrorNames.has(entry.name)) {
    return false;
  }
  seenErrorNames.add(entry.name);
  return true;
});

const COMBINED_ERROR_ABI = [...POUR_ERRORS_ABI, ...DEDUPED_EXTRA_ERRORS] as const;

const HEX_SELECTOR_PATTERN = /\b0x[0-9a-fA-F]{8}(?:[0-9a-fA-F]{64})*\b/g;

function extractHexCandidates(error: unknown, seen: Set<unknown> = new Set(), out: Hex[] = []): Hex[] {
  if (error === null || error === undefined || seen.has(error)) {
    return out;
  }

  if (typeof error === 'string') {
    const matches = error.match(HEX_SELECTOR_PATTERN);
    if (matches) {
      for (const m of matches) {
        out.push(m as Hex);
      }
    }
    return out;
  }

  if (typeof error !== 'object') {
    return out;
  }
  seen.add(error);

  const record = error as Record<string, unknown>;
  for (const key of ['data', 'raw', 'revertData']) {
    const val = record[key];
    if (typeof val === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(val)) {
      out.push(val as Hex);
    } else if (typeof val === 'object' && val !== null) {
      extractHexCandidates(val, seen, out);
    }
  }

  if (typeof record.shortMessage === 'string') {
    extractHexCandidates(record.shortMessage, seen, out);
  }
  if (typeof record.message === 'string') {
    extractHexCandidates(record.message, seen, out);
  }
  if (record.cause !== undefined) {
    extractHexCandidates(record.cause, seen, out);
  }

  return out;
}

/** Decodes custom Solidity revert data against `POUR_ERRORS_ABI` and `POUR_PREDICT_ABI`. */
export function decodePourRevertError(error: unknown): string | null {
  if (typeof error === 'object' && error !== null) {
    const record = error as Record<string, unknown>;
    if (typeof record.errorName === 'string' && record.errorName.length > 0) {
      const matched = COMBINED_ERROR_ABI.some((entry) => entry.name === record.errorName);
      if (matched) return record.errorName;
    }
  }

  for (const candidate of extractHexCandidates(error)) {
    try {
      const decoded = decodeErrorResult({
        abi: COMBINED_ERROR_ABI,
        data: candidate,
      });
      if (decoded.errorName) {
        return decoded.errorName;
      }
    } catch {
      // Candidate hex did not match a known custom error selector
    }
  }

  return null;
}

/** Formats keeper errors with decoded `PourErrors.<name>` prefix when revert data matches, always sanitized. */
export function formatKeeperError(error: unknown): string {
  const sanitized = sanitizeErrorMessage(error);
  const decodedName = decodePourRevertError(error);
  if (!decodedName) {
    return sanitized;
  }
  if (sanitized.includes(decodedName)) {
    return sanitized;
  }
  return `PourErrors.${decodedName}: ${sanitized}`;
}
