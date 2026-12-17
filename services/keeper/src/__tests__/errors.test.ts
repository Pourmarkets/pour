import { POUR_ERRORS_ABI } from '@pour/shared';
import { describe, expect, it } from 'vitest';
import { encodeErrorResult } from 'viem';
import { decodePourRevertError, formatKeeperError } from '../errors.js';

describe('keeper PourErrors revert decoding', () => {
  it('decodes ExceedsPending, ValueMismatch, and ExceedsMaxClip from raw revert data and nested causes', () => {
    const exceedsPendingData = encodeErrorResult({
      abi: POUR_ERRORS_ABI,
      errorName: 'ExceedsPending',
    });
    const valueMismatchData = encodeErrorResult({
      abi: POUR_ERRORS_ABI,
      errorName: 'ValueMismatch',
    });
    const exceedsMaxClipData = encodeErrorResult({
      abi: POUR_ERRORS_ABI,
      errorName: 'ExceedsMaxClip',
    });

    expect(decodePourRevertError({ data: exceedsPendingData })).toBe('ExceedsPending');
    expect(decodePourRevertError({ cause: { data: valueMismatchData } })).toBe('ValueMismatch');
    expect(
      decodePourRevertError(new Error(`execution reverted with custom error ${exceedsMaxClipData}`)),
    ).toBe('ExceedsMaxClip');
  });

  it('formats decoded errors with PourErrors prefix while preserving URL/key redaction', () => {
    const data = encodeErrorResult({
      abi: POUR_ERRORS_ABI,
      errorName: 'ExceedsPending',
    });
    const err = Object.assign(
      new Error('RPC https://secret-rpc.example/key123 reverted'),
      { cause: { data } },
    );

    const formatted = formatKeeperError(err);
    expect(formatted).toContain('PourErrors.ExceedsPending');
    expect(formatted).toContain('[redacted-url]');
    expect(formatted).not.toContain('secret-rpc');
  });

  it('returns null and falls back cleanly for unknown revert selectors', () => {
    expect(decodePourRevertError({ data: '0xdeadbeef' })).toBeNull();
    expect(formatKeeperError(new Error('network timeout'))).toBe('network timeout');
  });
});
