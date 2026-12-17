import { type Address, type Hex, getAddress, keccak256, padHex, toBytes, zeroAddress, zeroHash } from 'viem';

export const SOCIAL_FEE_VAULT_EIP712_DOMAIN = {
  name: 'POUR SocialFeeVault',
  version: '1',
} as const;

export const LAUNCH_FACTORY_EIP712_DOMAIN = {
  name: 'POUR LaunchFactory',
  version: '1',
} as const;

export const MAX_CLAIM_DEADLINE_WINDOW = 300n;
const MAX_UINT256 = (1n << 256n) - 1n;

export const CLAIM_TYPEHASH: Hex = keccak256(
  toBytes(
    'ClaimAttestation(address token,bytes32 handleHash,uint256 xUserId,address quoteAsset,address recipient,uint256 nonce,uint256 deadline)',
  ),
);

export const SALT_RESERVATION_TYPEHASH: Hex = keccak256(
  toBytes('SaltReservation(bytes32 userSalt,address creator,uint256 deadline)'),
);

const X_HANDLE_PATTERN = /^[a-z0-9_]{1,15}$/;

export interface ClaimAttestationParams {
  readonly chainId: number;
  readonly verifyingContract: Address;
  readonly token: Address;
  readonly handleHash: Hex;
  readonly xUserId: bigint;
  readonly quoteAsset: Address;
  readonly recipient: Address;
  readonly nonce: bigint;
  readonly deadline: bigint;
}

export interface SaltReservationParams {
  readonly chainId: number;
  readonly verifyingContract: Address;
  readonly userSalt: Hex;
  readonly creator: Address;
  readonly deadline: bigint;
}

/** Normalizes an X/Twitter handle by trimming, stripping a single leading `@`, lowercasing, and validating format. */
export function normalizeXHandle(raw: string): string {
  const normalized = raw.trim().replace(/^@/, '').toLowerCase();
  if (!X_HANDLE_PATTERN.test(normalized)) {
    throw new Error(`Invalid X handle: "${raw}"`);
  }
  return normalized;
}

/** Computes `keccak256` of the normalized X handle matching `SocialFeeVault.sol`. */
export function hashXHandle(raw: string): Hex {
  return keccak256(toBytes(normalizeXHandle(raw)));
}

/** Builds EIP-712 typed data matching `SocialFeeVault.sol` `CLAIM_TYPEHASH` and domain `("POUR SocialFeeVault", "1")`. */
export function buildClaimAttestationTypedData(params: ClaimAttestationParams) {
  const { chainId, verifyingContract, token, handleHash, xUserId, quoteAsset, recipient, nonce, deadline } = params;
  if (!Number.isInteger(chainId) || chainId <= 0) {
    throw new RangeError('chainId must be a positive integer');
  }
  const normalizedContract = getAddress(verifyingContract);
  const normalizedToken = getAddress(token);
  const normalizedQuoteAsset = getAddress(quoteAsset);
  const normalizedRecipient = getAddress(recipient);
  if (
    normalizedContract === zeroAddress ||
    normalizedToken === zeroAddress ||
    normalizedRecipient === zeroAddress
  ) {
    throw new RangeError('verifyingContract, token, and recipient must be non-zero');
  }
  const normalizedHandleHash = padHex(handleHash, { size: 32 });
  if (normalizedHandleHash === zeroHash) {
    throw new RangeError('handleHash must be non-zero');
  }
  if (xUserId <= 0n || xUserId > MAX_UINT256 || nonce < 0n || nonce > MAX_UINT256 || deadline < 0n || deadline > MAX_UINT256) {
    throw new RangeError('xUserId must be a positive uint256 and nonce/deadline valid uint256 values');
  }

  return {
    domain: {
      name: SOCIAL_FEE_VAULT_EIP712_DOMAIN.name,
      version: SOCIAL_FEE_VAULT_EIP712_DOMAIN.version,
      chainId,
      verifyingContract: normalizedContract,
    },
    types: {
      ClaimAttestation: [
        { name: 'token', type: 'address' },
        { name: 'handleHash', type: 'bytes32' },
        { name: 'xUserId', type: 'uint256' },
        { name: 'quoteAsset', type: 'address' },
        { name: 'recipient', type: 'address' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'ClaimAttestation',
    message: {
      token: normalizedToken,
      handleHash: normalizedHandleHash,
      xUserId,
      quoteAsset: normalizedQuoteAsset,
      recipient: normalizedRecipient,
      nonce,
      deadline,
    },
  } as const;
}

/** Builds EIP-712 typed data matching `LaunchFactory.sol` `SALT_RESERVATION_TYPEHASH` and domain `("POUR LaunchFactory", "1")`. */
export function buildSaltReservationTypedData(params: SaltReservationParams) {
  const { chainId, verifyingContract, userSalt, creator, deadline } = params;
  if (!Number.isInteger(chainId) || chainId <= 0) {
    throw new RangeError('chainId must be a positive integer');
  }
  const normalizedContract = getAddress(verifyingContract);
  const normalizedCreator = getAddress(creator);
  if (normalizedContract === zeroAddress || normalizedCreator === zeroAddress) {
    throw new RangeError('verifyingContract and creator must be non-zero');
  }
  if (deadline < 0n || deadline > MAX_UINT256) {
    throw new RangeError('deadline must be a valid uint256');
  }

  return {
    domain: {
      name: LAUNCH_FACTORY_EIP712_DOMAIN.name,
      version: LAUNCH_FACTORY_EIP712_DOMAIN.version,
      chainId,
      verifyingContract: normalizedContract,
    },
    types: {
      SaltReservation: [
        { name: 'userSalt', type: 'bytes32' },
        { name: 'creator', type: 'address' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'SaltReservation',
    message: {
      userSalt: padHex(userSalt, { size: 32 }),
      creator: normalizedCreator,
      deadline,
    },
  } as const;
}
