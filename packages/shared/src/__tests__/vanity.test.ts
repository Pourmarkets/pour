import { describe, expect, it } from 'vitest';
import {
  concat,
  encodePacked,
  getAddress,
  getCreate2Address,
  keccak256,
  padHex,
  toHex,
} from 'viem';
import {
  DEFAULT_VANITY_MASK,
  DEFAULT_VANITY_SUFFIX,
  computeCloneInitCodeHash,
  deriveCreatorBoundSalt,
  hasVanitySuffix,
  mineVanitySalt,
  predictCloneAddress,
} from '../vanity.js';

describe('EIP-1167 CREATE2 vanity predictor & salt miner', () => {
  const implementation = '0x1111111111111111111111111111111111111111';
  const deployer = '0x2222222222222222222222222222222222222222';
  const creator = '0x3333333333333333333333333333333333333333';

  it('computes exact OpenZeppelin Clones EIP-1167 initCodeHash and predictCloneAddress', () => {
    const expectedInitCode = concat([
      '0x3d602d80600a3d3981f3363d3d373d3d3d363d73',
      implementation.toLowerCase() as `0x${string}`,
      '0x5af43d82803e903d91602b57fd5bf3',
    ]);
    const expectedHash = keccak256(expectedInitCode);
    expect(computeCloneInitCodeHash(implementation)).toBe(expectedHash);

    const salt = padHex('0x1234', { size: 32 });
    const expectedAddr = getCreate2Address({
      from: deployer,
      salt,
      bytecodeHash: expectedHash,
    });
    expect(predictCloneAddress(implementation, salt, deployer)).toBe(expectedAddr);
  });

  it('derives creator-bound salt matching LaunchFactory.sol keccak256(abi.encodePacked(creator, userSalt))', () => {
    const userSalt = toHex(42n, { size: 32 });
    const expectedEffective = keccak256(encodePacked(['address', 'bytes32'], [creator, userSalt]));
    expect(deriveCreatorBoundSalt(creator, userSalt)).toBe(expectedEffective);
  });

  it('validates trailing bit patterns via hasVanitySuffix', () => {
    expect(DEFAULT_VANITY_SUFFIX).toBe(0x901dn);
    expect(DEFAULT_VANITY_MASK).toBe(0xffffn);
    expect(hasVanitySuffix('0x1234567890abcdef1234567890abcdef1234901d')).toBe(true);
    expect(hasVanitySuffix('0x1234567890abcdef1234567890abcdef1234901e')).toBe(false);
    expect(hasVanitySuffix('0x1234567890abcdef1234567890abcdef1239901d', 0x9901dn, 0xfffffn)).toBe(
      true,
    );
  });

  it('mines a real raw 0x...901d vanity salt matching predictCloneAddress byte-for-byte', () => {
    const result = mineVanitySalt({
      implementation,
      deployer,
      maxIterations: 500_000,
    });

    expect(result.effectiveSalt).toBe(result.userSalt);
    expect(result.iterations).toBeGreaterThanOrEqual(1);
    expect(hasVanitySuffix(result.predictedAddress)).toBe(true);
    expect(result.predictedAddress.toLowerCase().endsWith('901d')).toBe(true);
    expect(predictCloneAddress(implementation, result.effectiveSalt, deployer)).toBe(
      getAddress(result.predictedAddress),
    );
  });

  it('mines a real creator-bound 0x...901d vanity salt matching LaunchFactory effectiveSalt', () => {
    const result = mineVanitySalt({
      implementation,
      deployer,
      creator,
      startNonce: 10n,
      maxIterations: 500_000,
    });

    expect(result.effectiveSalt).toBe(deriveCreatorBoundSalt(creator, result.userSalt));
    expect(hasVanitySuffix(result.predictedAddress)).toBe(true);
    expect(predictCloneAddress(implementation, result.effectiveSalt, deployer)).toBe(
      result.predictedAddress,
    );
  });

  it('throws cleanly when maxIterations is exhausted or mask is invalid', () => {
    expect(() =>
      mineVanitySalt({
        implementation,
        deployer,
        maxIterations: 1,
        // Impossible 160-bit match in 1 iteration unless astronomical collision; check mask=0 validation too
        suffix: 0xffffffffn,
        mask: 0xffffffffn,
      }),
    ).toThrow();

    expect(() =>
      mineVanitySalt({
        implementation,
        deployer,
        mask: 0n,
      }),
    ).toThrow(RangeError);

    const zeroAddr = '0x0000000000000000000000000000000000000000';
    expect(() => predictCloneAddress(implementation, toHex(1n, { size: 32 }), zeroAddr)).toThrow(RangeError);
    expect(() => deriveCreatorBoundSalt(zeroAddr, toHex(1n, { size: 32 }))).toThrow(RangeError);
    expect(() =>
      mineVanitySalt({
        implementation,
        deployer: zeroAddr,
      }),
    ).toThrow(RangeError);
    expect(() =>
      mineVanitySalt({
        implementation,
        deployer,
        creator: zeroAddr,
      }),
    ).toThrow(RangeError);
  });
});
