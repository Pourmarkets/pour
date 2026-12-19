import { createHash } from 'node:crypto';
import { buildTokenMetadataMessage } from '@pour/shared';
import { type Address, type Hex, getAddress, recoverMessageAddress } from 'viem';
import { ApiError } from './errors.js';

export const MAX_TOKEN_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_TOKEN_IMAGE_DIMENSION = 2048;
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

interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

function parsePngDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 33) return null;
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) return null;
  if (buf.readUInt32BE(8) !== 13) return null;
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width === 0 || height === 0) return null;
  return { width, height };
}

function parseJpegDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 16) return null;
  if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff || (buf[3] ?? 0) < 0xc0) {
    return null;
  }
  if (buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) {
    return null;
  }

  let offset = 2;
  while (offset + 1 < buf.length) {
    if (buf[offset] !== 0xff) return null;
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) return null;
    const marker = buf[offset]!;
    offset += 1;

    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }
    if (offset + 2 > buf.length) return null;
    const segmentLength = buf.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buf.length) return null;

    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (segmentLength < 7) return null;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width === 0 || height === 0) return null;
      return { width, height };
    }

    offset += segmentLength;
  }
  return null;
}

function parseWebpDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 25) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return null;
  const riffSize = buf.readUInt32LE(4);
  if (riffSize < 12 || riffSize > buf.length - 8) return null;
  if (buf.subarray(8, 12).toString('ascii') !== 'WEBP') return null;

  const chunkTag = buf.subarray(12, 16).toString('ascii');
  if (chunkTag === 'VP8 ') {
    if (buf.length < 30) return null;
    if ((buf[20]! & 0x01) !== 0) return null;
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    if (width === 0 || height === 0) return null;
    return { width, height };
  }
  if (chunkTag === 'VP8L') {
    if (buf.length < 25 || buf[20] !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return { width, height };
  }
  if (chunkTag === 'VP8X') {
    if (buf.length < 30 || buf.readUInt32LE(16) < 10) return null;
    const width = (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16)) + 1;
    const height = (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16)) + 1;
    return { width, height };
  }
  return null;
}

/** Validates raw binary bytes as PNG, JPEG, or WebP while rejecting XSS polyglots, decompression bombs, and >2MB payloads. */
export function validateImageBuffer(data: Buffer): ValidatedImage {
  if (data.length === 0) {
    throw new ApiError(400, 'EMPTY_IMAGE', 'Image payload cannot be empty');
  }
  if (data.length > MAX_TOKEN_IMAGE_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Image payload exceeds ${MAX_TOKEN_IMAGE_BYTES} byte limit`);
  }

  let mimeType: AllowedImageMimeType | null = null;
  let dimensions: ImageDimensions | null = null;
  const pngDims = parsePngDimensions(data);
  if (pngDims) {
    mimeType = 'image/png';
    dimensions = pngDims;
  } else {
    const jpegDims = parseJpegDimensions(data);
    if (jpegDims) {
      mimeType = 'image/jpeg';
      dimensions = jpegDims;
    } else {
      const webpDims = parseWebpDimensions(data);
      if (webpDims) {
        mimeType = 'image/webp';
        dimensions = webpDims;
      }
    }
  }

  if (mimeType === null || dimensions === null) {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Only valid PNG, JPEG, and WebP images are allowed');
  }

  if (dimensions.width > MAX_TOKEN_IMAGE_DIMENSION || dimensions.height > MAX_TOKEN_IMAGE_DIMENSION) {
    throw new ApiError(
      400,
      'IMAGE_DIMENSIONS_EXCEEDED',
      `Image dimensions exceed ${MAX_TOKEN_IMAGE_DIMENSION}x${MAX_TOKEN_IMAGE_DIMENSION} limit`,
    );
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

export interface VerifyMetadataUpdateSignatureInput {
  readonly chainId: number;
  readonly tokenAddress: Address;
  readonly expectedCreator: Address;
  readonly payloadHash: Hex;
  readonly signature: string;
  readonly timestamp: number;
  readonly nowSeconds?: number;
}

/** Verifies fresh EIP-191 creator signature for a token metadata update. */
export async function verifyMetadataUpdateSignature(
  input: VerifyMetadataUpdateSignatureInput,
): Promise<void> {
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(input.timestamp) || input.timestamp < 0) {
    throw new ApiError(401, 'INVALID_SIGNATURE_TIMESTAMP', 'Metadata timestamp must be a safe non-negative integer');
  }
  if (Math.abs(nowSeconds - input.timestamp) > IMAGE_UPLOAD_SIGNATURE_TTL_SECONDS) {
    throw new ApiError(401, 'STALE_UPLOAD_SIGNATURE', 'Metadata signature timestamp is expired');
  }
  if (!HEX_SIGNATURE_PATTERN.test(input.signature)) {
    throw new ApiError(401, 'INVALID_SIGNATURE', 'Malformed EIP-191 metadata signature');
  }

  const message = buildTokenMetadataMessage({
    chainId: input.chainId,
    tokenAddress: input.tokenAddress,
    payloadHash: input.payloadHash,
    timestamp: input.timestamp,
  });

  let recovered: Address;
  try {
    recovered = await recoverMessageAddress({
      message,
      signature: input.signature as Hex,
    });
  } catch {
    throw new ApiError(401, 'INVALID_SIGNATURE', 'Invalid EIP-191 metadata signature');
  }

  if (getAddress(recovered) !== getAddress(input.expectedCreator)) {
    throw new ApiError(403, 'UNAUTHORIZED_CREATOR', 'Token metadata update must be signed by token creator');
  }
}
