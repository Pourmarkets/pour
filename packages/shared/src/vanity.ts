import {
  type Address,
  type Hex,
  bytesToBigInt,
  bytesToHex,
  encodePacked,
  getAddress,
  getCreate2Address,
  hexToBytes,
  keccak256,
  padHex,
  zeroAddress,
} from 'viem';

export const DEFAULT_VANITY_SUFFIX = 0x901dn;
export const DEFAULT_VANITY_MASK = 0xffffn;

const EIP1167_PREFIX = '0x3d602d80600a3d3981f3363d3d373d3d3d363d73' as const;
const EIP1167_SUFFIX = '5af43d82803e903d91602b57fd5bf3' as const;
const MAX_ADDRESS_MASK = (1n << 160n) - 1n;
const DEFAULT_MAX_ITERATIONS = 1_000_000;

export interface VanityMineParams {
  readonly implementation: Address;
  readonly deployer: Address;
  readonly creator?: Address;
  readonly suffix?: bigint;
  readonly mask?: bigint;
  readonly maxIterations?: number;
  readonly startNonce?: bigint;
}

export interface VanityMineResult {
  readonly userSalt: Hex;
  readonly effectiveSalt: Hex;
  readonly predictedAddress: Address;
  readonly iterations: number;
}

/** Builds the 55-byte OpenZeppelin Clones EIP-1167 creation bytecode and hashes it. */
export function computeCloneInitCodeHash(implementation: Address): Hex {
  const normalizedImpl = getAddress(implementation);
  if (normalizedImpl === zeroAddress) {
    throw new RangeError('implementation cannot be the zero address');
  }
  const initCode = `${EIP1167_PREFIX}${normalizedImpl.slice(2).toLowerCase()}${EIP1167_SUFFIX}` as Hex;
  return keccak256(initCode);
}

/** Matches `VanityCloneLib.predictClone` / OpenZeppelin `Clones.predictDeterministicAddress`. */
export function predictCloneAddress(implementation: Address, salt: Hex, deployer: Address): Address {
  const normalizedDeployer = getAddress(deployer);
  if (normalizedDeployer === zeroAddress) {
    throw new RangeError('deployer cannot be the zero address');
  }
  const bytecodeHash = computeCloneInitCodeHash(implementation);
  const paddedSalt = padHex(salt, { size: 32 });
  return getCreate2Address({
    from: normalizedDeployer,
    salt: paddedSalt,
    bytecodeHash,
  });
}

/** Matches `LaunchFactory._resolveEffectiveSalt`: `keccak256(abi.encodePacked(creator, userSalt))`. */
export function deriveCreatorBoundSalt(creator: Address, userSalt: Hex): Hex {
  const normalizedCreator = getAddress(creator);
  if (normalizedCreator === zeroAddress) {
    throw new RangeError('creator cannot be the zero address');
  }
  const paddedSalt = padHex(userSalt, { size: 32 });
  return keccak256(encodePacked(['address', 'bytes32'], [normalizedCreator, paddedSalt]));
}

/** Matches `VanityCloneLib.hasSuffix`: `(uint160(addr) & mask) == (suffix & mask)`. */
export function hasVanitySuffix(
  addr: Address,
  suffix: bigint = DEFAULT_VANITY_SUFFIX,
  mask: bigint = DEFAULT_VANITY_MASK,
): boolean {
  const normalized = getAddress(addr);
  return (BigInt(normalized) & mask) === (suffix & mask);
}

function writeUint256BigEndian(target: Uint8Array, offset: number, value: bigint): void {
  target.fill(0, offset, offset + 32);
  let remaining = value;
  for (let pos = offset + 31; pos >= offset && remaining > 0n; pos -= 1) {
    target[pos] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
}

function incrementUint256BigEndian(buf: Uint8Array, offset: number): void {
  for (let pos = offset + 31; pos >= offset; pos -= 1) {
    const next = ((buf[pos] ?? 0) + 1) & 0xff;
    buf[pos] = next;
    if (next !== 0) {
      return;
    }
  }
}

/** Deterministically mines a raw or creator-bound EIP-1167 vanity clone salt. */
export function mineVanitySalt(params: VanityMineParams): VanityMineResult {
  const {
    implementation,
    deployer,
    creator,
    suffix = DEFAULT_VANITY_SUFFIX,
    mask = DEFAULT_VANITY_MASK,
    maxIterations = DEFAULT_MAX_ITERATIONS,
    startNonce = 0n,
  } = params;

  if (mask <= 0n || mask > MAX_ADDRESS_MASK) {
    throw new RangeError('mask must be in [1, 2^160 - 1]');
  }
  if (!Number.isInteger(maxIterations) || maxIterations < 1) {
    throw new RangeError('maxIterations must be a positive integer');
  }
  if (startNonce < 0n) {
    throw new RangeError('startNonce must be non-negative');
  }

  const normalizedImpl = getAddress(implementation);
  const normalizedDeployer = getAddress(deployer);
  if (normalizedDeployer === zeroAddress) {
    throw new RangeError('deployer cannot be the zero address');
  }
  const normalizedCreator = creator !== undefined ? getAddress(creator) : undefined;
  if (normalizedCreator === zeroAddress) {
    throw new RangeError('creator cannot be the zero address');
  }
  const initCodeHashBytes = hexToBytes(computeCloneInitCodeHash(normalizedImpl));
  const deployerBytes = hexToBytes(normalizedDeployer);
  const targetSuffix = suffix & mask;

  // CREATE2 preimage: 0xff (1) || deployer (20) || salt (32) || initCodeHash (32) = 85 bytes
  const create2Buf = new Uint8Array(85);
  create2Buf[0] = 0xff;
  create2Buf.set(deployerBytes, 1);
  create2Buf.set(initCodeHashBytes, 53);

  // Creator-bound salt preimage: creator (20) || userSalt (32) = 52 bytes
  const creatorSaltBuf = new Uint8Array(52);
  if (normalizedCreator !== undefined) {
    creatorSaltBuf.set(hexToBytes(normalizedCreator), 0);
  }
  const userSaltBuf = creatorSaltBuf.subarray(20, 52);
  writeUint256BigEndian(userSaltBuf, 0, startNonce);

  const useFast32BitCheck = mask <= 0xffffffffn;
  const mask32 = useFast32BitCheck ? Number(mask) >>> 0 : 0;
  const target32 = useFast32BitCheck ? Number(targetSuffix) >>> 0 : 0;

  for (let i = 0; i < maxIterations; i += 1) {
    if (normalizedCreator !== undefined) {
      const effectiveBytes = keccak256(creatorSaltBuf, 'bytes');
      create2Buf.set(effectiveBytes, 21);
    } else {
      create2Buf.set(userSaltBuf, 21);
    }

    const digest = keccak256(create2Buf, 'bytes');

    let matched = false;
    if (useFast32BitCheck) {
      const low32 =
        (((digest[28] ?? 0) << 24) |
          ((digest[29] ?? 0) << 16) |
          ((digest[30] ?? 0) << 8) |
          (digest[31] ?? 0)) >>>
        0;
      matched = ((low32 & mask32) >>> 0) === target32;
    } else {
      const addrValue = bytesToBigInt(digest.subarray(12, 32));
      matched = (addrValue & mask) === targetSuffix;
    }

    if (matched) {
      const userSalt = bytesToHex(userSaltBuf);
      const effectiveSalt = bytesToHex(create2Buf.subarray(21, 53));
      const predictedAddress = getAddress(bytesToHex(digest.subarray(12, 32)));
      return {
        userSalt,
        effectiveSalt,
        predictedAddress,
        iterations: i + 1,
      };
    }

    incrementUint256BigEndian(userSaltBuf, 0);
  }

  throw new Error(`Vanity salt matching 0x${targetSuffix.toString(16)} not found within ${maxIterations} iterations`);
}
