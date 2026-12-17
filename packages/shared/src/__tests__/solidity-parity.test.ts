import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getAddress, hashTypedData, keccak256, toBytes } from 'viem';
import {
  ANTI_WASH_CAP_BPS,
  ARENA_BPS,
  BPS_DENOMINATOR,
  CHALLENGE_WINDOW,
  EPOCH_DURATION,
  POUR_BUYBACK_BPS,
  POUR_SPLIT_BURN_BPS,
  POUR_SPLIT_DIVIDEND_BPS,
  POUR_SPLIT_MARKETING_BPS,
  POUR_SPLIT_TREASURY_BPS,
  PROTOCOL_FEE_BPS,
  REF_ANTI_WASH_CAP_BPS,
  REFERRAL_BPS,
  REFERRER_POT_BPS,
  TREASURY_BPS,
  WINNER_POT_BPS,
} from '../economics.js';
import {
  CLAIM_TYPEHASH,
  LAUNCH_FACTORY_EIP712_DOMAIN,
  MAX_CLAIM_DEADLINE_WINDOW,
  SALT_RESERVATION_TYPEHASH,
  SOCIAL_FEE_VAULT_EIP712_DOMAIN,
  buildClaimAttestationTypedData,
  buildSaltReservationTypedData,
} from '../eip712.js';
import {
  DEFAULT_VANITY_MASK,
  DEFAULT_VANITY_SUFFIX,
  computeCloneInitCodeHash,
  predictCloneAddress,
} from '../vanity.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../../..');

function readSoliditySource(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, 'contracts/src', relPath), 'utf8');
}

describe('Solidity <-> TypeScript cryptographic & constant parity', () => {
  it('matches SocialFeeVault.sol EIP-712 domain, CLAIM_TYPEHASH, and deadline constants verbatim', () => {
    const src = readSoliditySource('SocialFeeVault.sol');
    expect(src).toContain(`EIP712("${SOCIAL_FEE_VAULT_EIP712_DOMAIN.name}", "${SOCIAL_FEE_VAULT_EIP712_DOMAIN.version}")`);
    expect(src).toContain(`uint256 public constant MAX_CLAIM_DEADLINE_WINDOW = ${MAX_CLAIM_DEADLINE_WINDOW};`);

    const typeMatch = src.match(/CLAIM_TYPEHASH\s*=\s*keccak256\(\s*"([^"]+)"\s*\)/);
    expect(typeMatch?.[1]).toBe(
      'ClaimAttestation(address token,bytes32 handleHash,uint256 xUserId,address quoteAsset,address recipient,uint256 nonce,uint256 deadline)',
    );
    expect(keccak256(toBytes(typeMatch![1]!))).toBe(CLAIM_TYPEHASH);

    // Digest must compute deterministically with zero errors
    const digest = hashTypedData(
      buildClaimAttestationTypedData({
        chainId: 99901,
        verifyingContract: getAddress('0x1111111111111111111111111111111111111111'),
        token: getAddress('0x333333333333333333333333333333333333901d'),
        handleHash: keccak256(toBytes('pour')),
        xUserId: 123456n,
        quoteAsset: getAddress('0x0000000000000000000000000000000000000000'),
        recipient: getAddress('0x2222222222222222222222222222222222222222'),
        nonce: 0n,
        deadline: 1_700_000_285n,
      }),
    );
    expect(digest).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('matches LaunchFactory.sol EIP-712 domain and SALT_RESERVATION_TYPEHASH verbatim', () => {
    const src = readSoliditySource('LaunchFactory.sol');
    expect(src).toContain(`EIP712("${LAUNCH_FACTORY_EIP712_DOMAIN.name}", "${LAUNCH_FACTORY_EIP712_DOMAIN.version}")`);

    const typeMatch = src.match(/SALT_RESERVATION_TYPEHASH\s*=\s*keccak256\("([^"]+)"\)/);
    expect(typeMatch?.[1]).toBe('SaltReservation(bytes32 userSalt,address creator,uint256 deadline)');
    expect(keccak256(toBytes(typeMatch![1]!))).toBe(SALT_RESERVATION_TYPEHASH);

    const digest = hashTypedData(
      buildSaltReservationTypedData({
        chainId: 99901,
        verifyingContract: getAddress('0x1111111111111111111111111111111111111111'),
        userSalt: `0x${'01'.repeat(32)}`,
        creator: getAddress('0x2222222222222222222222222222222222222222'),
        deadline: 1_700_000_285n,
      }),
    );
    expect(digest).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('matches LaunchHook.sol & DailyArena.sol fee split, arena cap, and epoch constants verbatim', () => {
    const hookSrc = readSoliditySource('LaunchHook.sol');
    expect(hookSrc).toContain(`uint16 public constant PROTOCOL_FEE_BPS = ${PROTOCOL_FEE_BPS};`);
    expect(hookSrc).toContain(`uint16 public constant REFERRAL_BPS = ${REFERRAL_BPS};`);
    expect(hookSrc).toContain(`uint16 public constant ARENA_BPS = ${ARENA_BPS};`);
    expect(hookSrc).toContain(`uint16 public constant POUR_BUYBACK_BPS = ${POUR_BUYBACK_BPS};`);
    expect(hookSrc).toContain(`uint16 public constant TREASURY_BPS = ${TREASURY_BPS};`);

    const factorySrc = readSoliditySource('LaunchFactory.sol');
    const mathSrc = readSoliditySource('libraries/LaunchHookMath.sol');
    const parseSolUint16 = (src: string, name: string): bigint => {
      const m = src.match(new RegExp(`uint16\\s+(?:public|internal)\\s+constant\\s+${name}\\s*=\\s*([0-9_]+);`));
      expect(m, `${name} missing`).not.toBeNull();
      return BigInt(m![1]!.replaceAll('_', ''));
    };

    expect(parseSolUint16(mathSrc, 'POUR_SPLIT_BURN_BPS')).toBe(POUR_SPLIT_BURN_BPS);
    expect(parseSolUint16(mathSrc, 'POUR_SPLIT_DIVIDEND_BPS')).toBe(POUR_SPLIT_DIVIDEND_BPS);
    expect(parseSolUint16(mathSrc, 'POUR_SPLIT_MARKETING_BPS')).toBe(POUR_SPLIT_MARKETING_BPS);
    expect(parseSolUint16(mathSrc, 'POUR_SPLIT_TREASURY_BPS')).toBe(POUR_SPLIT_TREASURY_BPS);

    for (const src of [hookSrc, factorySrc]) {
      expect(src).toContain('uint16 public constant POUR_SPLIT_BURN_BPS = LaunchHookMath.POUR_SPLIT_BURN_BPS;');
      expect(src).toContain('uint16 public constant POUR_SPLIT_DIVIDEND_BPS = LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS;');
      expect(src).toContain('uint16 public constant POUR_SPLIT_MARKETING_BPS = LaunchHookMath.POUR_SPLIT_MARKETING_BPS;');
      expect(src).toContain('uint16 public constant POUR_SPLIT_TREASURY_BPS = LaunchHookMath.POUR_SPLIT_TREASURY_BPS;');
    }
    expect(
      POUR_SPLIT_BURN_BPS + POUR_SPLIT_DIVIDEND_BPS + POUR_SPLIT_MARKETING_BPS + POUR_SPLIT_TREASURY_BPS,
    ).toBe(BPS_DENOMINATOR);

    const arenaSrc = readSoliditySource('DailyArena.sol');
    expect(arenaSrc).toContain('uint256 public constant EPOCH_DURATION = 1 days;');
    expect(EPOCH_DURATION).toBe(86_400n);
    expect(arenaSrc).toContain('uint256 public constant CHALLENGE_WINDOW = 15 minutes;');
    expect(CHALLENGE_WINDOW).toBe(900n);
    expect(arenaSrc).toContain(`uint16 public constant WINNER_POT_BPS = ${WINNER_POT_BPS};`);
    expect(arenaSrc).toContain(`uint16 public constant REFERRER_POT_BPS = ${REFERRER_POT_BPS};`);
    expect(arenaSrc).toContain(`uint16 public constant ANTI_WASH_CAP_BPS = ${ANTI_WASH_CAP_BPS};`);
    expect(arenaSrc).toContain(`uint16 public constant REF_ANTI_WASH_CAP_BPS = ${REF_ANTI_WASH_CAP_BPS};`);
  });

  it('matches VanityCloneLib.sol EIP-1167 minimal proxy constants and CREATE2 prediction', () => {
    const vanitySrc = readSoliditySource('libraries/VanityCloneLib.sol');
    expect(vanitySrc).toContain(`DEFAULT_VANITY_SUFFIX = 0x${DEFAULT_VANITY_SUFFIX.toString(16)};`);
    expect(vanitySrc).toContain(`DEFAULT_VANITY_MASK = 0x${DEFAULT_VANITY_MASK.toString(16)};`);

    // Cross-check EIP-1167 initCode hash matches OpenZeppelin Clones.predictDeterministicAddress byte-for-byte
    const impl = getAddress('0x3333333333333333333333333333333333333333');
    const deployer = getAddress('0x1111111111111111111111111111111111111111');
    const salt = `0x${'00'.repeat(31)}01` as const;

    const expectedInitCode =
      `0x3d602d80600a3d3981f3363d3d373d3d3d363d73${impl.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3` as const;
    expect(computeCloneInitCodeHash(impl)).toBe(keccak256(expectedInitCode));

    const predicted = predictCloneAddress(impl, salt, deployer);
    const manualCreate2 = getAddress(
      `0x${keccak256(`0xff${deployer.slice(2).toLowerCase()}${salt.slice(2)}${keccak256(expectedInitCode).slice(2)}`).slice(26)}`,
    );
    expect(predicted).toBe(manualCreate2);
  });
});
