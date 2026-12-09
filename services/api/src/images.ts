import { createHash } from 'node:crypto';
import { type Address, type Hex, getAddress, recoverMessageAddress } from 'viem';
import { ApiError } from './errors.js';

export const MAX_TOKEN_IMAGE_BYTES = 2 * 1024 * 1024;
export const IMAGE_UPLOAD_SIGNATURE_TTL_SECONDS = 300;

export type AllowedImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp';

export interface ValidatedImage {
  readonly mimeType: AllowedImageMimeType;
  readonly sha256: string;
  readonly byteSize: number;
  readonly data: Buffer;
}

export interface ImageUploadMessageInput {
  readonly chainId: number;
  readonly tokenAddress: Address;
  readonly sha256: string;
  readonly timestamp: number;
}

export interface VerifyImageUploadSignatureInput {
  readonly chainId: number;
  readonly tokenAddress: Address;
  readonly expectedCreator: Address;
  readonly sha256: string;
  readonly signature: string;
  readonly timestamp: number;
  readonly nowSeconds?: number;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HEX_SIGNATURE_PATTERN = /^0x[0-9a-fA-F]+$/;
const XSS_POLYGLOT_PATTERN = /<(?:svg|script|html|iframe|object|embed|foreignobject)\b|<!doctype\b|<\?xml\b/i;

function isPngBuffer(buf: Buffer): boolean {
  if (buf.length < 33) return false;
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) return false;
  if (buf.readUInt32BE(8) !== 13) return false;
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return false;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return width > 0 && height > 0;
}

function isJpegBuffer(buf: Buffer): boolean {
  if (buf.length < 16) return false;
  if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff || (buf[3] ?? 0) < 0xc0) {
    return false;
  }
  return buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9;
}

function isWebpBuffer(buf: Buffer): boolean {
  if (buf.length < 20) return false;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return false;
  const riffSize = buf.readUInt32LE(4);
  if (riffSize < 12 || riffSize > buf.length - 8) return false;
  if (buf.subarray(8, 12).toString('ascii') !== 'WEBP') return false;
  const chunkTag = buf.subarray(12, 16).toString('ascii');
  return chunkTag === 'VP8 ' || chunkTag === 'VP8L' || chunkTag === 'VP8X';
}

/** Validates raw binary bytes as PNG, JPEG, or WebP while rejecting XSS polyglots and >2MB payloads. */
export function validateImageBuffer(data: Buffer): ValidatedImage {
  if (data.length === 0) {
    throw new ApiError(400, 'EMPTY_IMAGE', 'Image payload cannot be empty');
  }
  if (data.length > MAX_TOKEN_IMAGE_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Image payload exceeds ${MAX_TOKEN_IMAGE_BYTES} byte limit`);
  }

  let mimeType: AllowedImageMimeType | null = null;
  if (isPngBuffer(data)) {
    mimeType = 'image/png';
  } else if (isJpegBuffer(data)) {
    mimeType = 'image/jpeg';
  } else if (isWebpBuffer(data)) {
    mimeType = 'image/webp';
  }

  if (mimeType === null) {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Only valid PNG, JPEG, and WebP images are allowed');
  }

  const latin1 = data.toString('latin1');
  if (XSS_POLYGLOT_PATTERN.test(latin1)) {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Image payload contains forbidden markup or script tags');
  }

  const sha256 = createHash('sha256').update(data).digest('hex');
  return {
    mimeType,
    sha256,
    byteSize: data.length,
    data,
  };
}

/** Builds canonical EIP-191 upload authorization message signed by `token.creator`. */
export function buildImageUploadMessage(input: ImageUploadMessageInput): string {
  const tokenLower = getAddress(input.tokenAddress).toLowerCase();
  return `POUR:IMAGE_UPLOAD:${input.chainId}:${tokenLower}:${input.sha256.toLowerCase()}:${input.timestamp}`;
}

/** Verifies fresh EIP-191 creator signature for a token image upload. */
export async function verifyImageUploadSignature(input: VerifyImageUploadSignatureInput): Promise<void> {
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(input.timestamp) || input.timestamp < 0) {
    throw new ApiError(401, 'INVALID_SIGNATURE_TIMESTAMP', 'Upload timestamp must be a safe non-negative integer');
  }
  if (Math.abs(nowSeconds - input.timestamp) > IMAGE_UPLOAD_SIGNATURE_TTL_SECONDS) {
    throw new ApiError(401, 'STALE_UPLOAD_SIGNATURE', 'Image upload signature timestamp is expired');
  }
  if (!HEX_SIGNATURE_PATTERN.test(input.signature)) {
    throw new ApiError(401, 'INVALID_SIGNATURE', 'Malformed EIP-191 upload signature');
  }

  const message = buildImageUploadMessage({
    chainId: input.chainId,
    tokenAddress: input.tokenAddress,
    sha256: input.sha256,
    timestamp: input.timestamp,
  });

  let recovered: Address;
  try {
    recovered = await recoverMessageAddress({
      message,
      signature: input.signature as Hex,
    });
  } catch {
    throw new ApiError(401, 'INVALID_SIGNATURE', 'Invalid EIP-191 upload signature');
  }

  if (getAddress(recovered) !== getAddress(input.expectedCreator)) {
    throw new ApiError(403, 'UNAUTHORIZED_CREATOR', 'Image upload must be signed by token creator');
  }
}
