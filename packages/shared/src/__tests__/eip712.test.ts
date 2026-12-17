import { describe, expect, it } from 'vitest';
import {
  concat,
  encodeAbiParameters,
  hashTypedData,
  keccak256,
  recoverAddress,
  recoverTypedDataAddress,
  toBytes,
  toHex,
  verifyTypedData,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  CLAIM_TYPEHASH,
  MAX_CLAIM_DEADLINE_WINDOW,
  SALT_RESERVATION_TYPEHASH,
  buildClaimAttestationTypedData,
  buildSaltReservationTypedData,
  hashXHandle,
  normalizeXHandle,
} from '../eip712.js';

describe('X handle normalization & EIP-712 typed data parity', () => {
  const signer = privateKeyToAccount(
    '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  );
  const socialVault = '0x4444444444444444444444444444444444444444';
  const launchFactory = '0x5555555555555555555555555555555555555555';
  const recipient = '0x6666666666666666666666666666666666666666';
  const tokenA = '0x777777777777777777777777777777777777901d';
  const tokenB = '0x888888888888888888888888888888888888901d';
  const nativeHype = '0x0000000000000000000000000000000000000000';

  it('normalizes valid X handles and rejects invalid formats', () => {
    expect(normalizeXHandle('  @Pour_Creator_A  ')).toBe('pour_creator_a');
    expect(normalizeXHandle('ElOn_123')).toBe('elon_123');
    expect(normalizeXHandle('a')).toBe('a');
    expect(normalizeXHandle('a'.repeat(15))).toBe('a'.repeat(15));

    const invalid = ['', '   ', '@', '@@double', 'bad-handle', 'bad.handle', 'has space', 'a'.repeat(16)];
    for (const raw of invalid) {
      expect(() => normalizeXHandle(raw)).toThrow();
    }
  });

  it('hashes normalized X handles matching SocialFeeVault.t.sol HANDLE_A verbatim', () => {
    expect(hashXHandle('@Pour_Creator_A')).toBe(keccak256(toBytes('pour_creator_a')));
    expect(MAX_CLAIM_DEADLINE_WINDOW).toBe(300n);
  });

  it('signs and recovers ClaimAttestation matching SocialFeeVault.sol byte-for-byte', async () => {
    const handleHash = hashXHandle('@Pour_Creator_A');
    const xUserId = 144_291_883_101n;
    const nonce = 0n;
    const deadline = 1_700_000_300n;

    const typedData = buildClaimAttestationTypedData({
      chainId: 99_901,
      verifyingContract: socialVault,
      token: tokenA,
      handleHash,
      xUserId,
      quoteAsset: nativeHype,
      recipient,
      nonce,
      deadline,
    });

    const signature = await signer.signTypedData(typedData);
    const recovered = await recoverTypedDataAddress({ ...typedData, signature });
    const verified = await verifyTypedData({ ...typedData, address: signer.address, signature });

    expect(recovered).toBe(signer.address);
    expect(verified).toBe(true);

    // Signature minted for tokenA must fail verification for tokenB
    const otherTokenTypedData = buildClaimAttestationTypedData({
      chainId: 99_901,
      verifyingContract: socialVault,
      token: tokenB,
      handleHash,
      xUserId,
      quoteAsset: nativeHype,
      recipient,
      nonce,
      deadline,
    });
    expect(await verifyTypedData({ ...otherTokenTypedData, address: signer.address, signature })).toBe(false);

    // Cross-verify raw EIP-712 digest against SocialFeeVault.sol EIP712("POUR SocialFeeVault", "1")
    const eip712DomainTypehash = keccak256(
      toBytes('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'),
    );
    const domainSeparator = keccak256(
      encodeAbiParameters(
        [
          { type: 'bytes32' },
          { type: 'bytes32' },
          { type: 'bytes32' },
          { type: 'uint256' },
          { type: 'address' },
        ],
        [
          eip712DomainTypehash,
          keccak256(toBytes('POUR SocialFeeVault')),
          keccak256(toBytes('1')),
          99_901n,
          socialVault,
        ],
      ),
    );
    const structHash = keccak256(
      encodeAbiParameters(
        [
          { type: 'bytes32' },
          { type: 'address' },
          { type: 'bytes32' },
          { type: 'uint256' },
          { type: 'address' },
          { type: 'address' },
          { type: 'uint256' },
          { type: 'uint256' },
        ],
        [CLAIM_TYPEHASH, tokenA, handleHash, xUserId, nativeHype, recipient, nonce, deadline],
      ),
    );
    const solidityDigest = keccak256(concat(['0x1901', domainSeparator, structHash]));
    expect(hashTypedData(typedData)).toBe(solidityDigest);
    expect(await recoverAddress({ hash: solidityDigest, signature })).toBe(signer.address);
  });

  it('signs and recovers SaltReservation matching LaunchFactory.sol byte-for-byte', async () => {
    const userSalt = toHex(777n, { size: 32 });
    const deadline = 1_700_000_600n;

    const typedData = buildSaltReservationTypedData({
      chainId: 99_901,
      verifyingContract: launchFactory,
      userSalt,
      creator: recipient,
      deadline,
    });

    const signature = await signer.signTypedData(typedData);
    const recovered = await recoverTypedDataAddress({ ...typedData, signature });
    const verified = await verifyTypedData({ ...typedData, address: signer.address, signature });

    expect(recovered).toBe(signer.address);
    expect(verified).toBe(true);

    const eip712DomainTypehash = keccak256(
      toBytes('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'),
    );
    const domainSeparator = keccak256(
      encodeAbiParameters(
        [
          { type: 'bytes32' },
          { type: 'bytes32' },
          { type: 'bytes32' },
          { type: 'uint256' },
          { type: 'address' },
        ],
        [
          eip712DomainTypehash,
          keccak256(toBytes('POUR LaunchFactory')),
          keccak256(toBytes('1')),
          99_901n,
          launchFactory,
        ],
      ),
    );
    const structHash = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }],
        [SALT_RESERVATION_TYPEHASH, userSalt, recipient, deadline],
      ),
    );
    const solidityDigest = keccak256(concat(['0x1901', domainSeparator, structHash]));
    expect(hashTypedData(typedData)).toBe(solidityDigest);
    expect(await recoverAddress({ hash: solidityDigest, signature })).toBe(signer.address);
  });

  it('rejects out-of-range uint256 xUserId, nonce, or deadline in EIP-712 builders', () => {
    const tooLarge = 1n << 256n;
    const handleHash = hashXHandle('pour_creator_a');

    expect(() =>
      buildClaimAttestationTypedData({
        chainId: 99_901,
        verifyingContract: socialVault,
        token: tokenA,
        handleHash,
        xUserId: tooLarge,
        quoteAsset: nativeHype,
        recipient,
        nonce: 0n,
        deadline: 1_700_000_300n,
      }),
    ).toThrow(RangeError);

    expect(() =>
      buildClaimAttestationTypedData({
        chainId: 99_901,
        verifyingContract: socialVault,
        token: tokenA,
        handleHash,
        xUserId: 1n,
        quoteAsset: nativeHype,
        recipient,
        nonce: tooLarge,
        deadline: 1_700_000_300n,
      }),
    ).toThrow(RangeError);

    expect(() =>
      buildClaimAttestationTypedData({
        chainId: 99_901,
        verifyingContract: socialVault,
        token: nativeHype,
        handleHash,
        xUserId: 1n,
        quoteAsset: nativeHype,
        recipient,
        nonce: 0n,
        deadline: 1_700_000_300n,
      }),
    ).toThrow(RangeError);

    expect(() =>
      buildSaltReservationTypedData({
        chainId: 99_901,
        verifyingContract: launchFactory,
        userSalt: toHex(1n, { size: 32 }),
        creator: recipient,
        deadline: tooLarge,
      }),
    ).toThrow(RangeError);
  });
});
