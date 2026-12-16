import { randomBytes } from 'node:crypto';
import type {} from '@fastify/rate-limit';
import {
  AddressSchema,
  type ConcurrencyLimiter,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  LAUNCH_FACTORY_ABI,
  MAX_CLAIM_DEADLINE_WINDOW,
  QueueFullError,
  buildSaltReservationTypedData,
  createConcurrencyLimiter,
  hasVanitySuffix,
  predictCloneAddress,
  withRetry,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import {
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  getAddress,
  http,
  toHex,
  zeroAddress,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { ApiError } from '../errors.js';
import type { PourApiRepository } from '../store.js';

export const SALT_RESERVATION_TTL_SECONDS = Number(MAX_CLAIM_DEADLINE_WINDOW);
export const SALT_RESERVATION_CLOCK_SKEW_BUFFER_SECONDS = 15;
export const SALT_RESERVATION_DEADLINE_SECONDS =
  SALT_RESERVATION_TTL_SECONDS - SALT_RESERVATION_CLOCK_SKEW_BUFFER_SECONDS;

const MAX_MINING_ITERATIONS = 2_000_000;
const MINING_YIELD_CHUNK = 2_048;
const MAX_POOL_CLAIM_ATTEMPTS = 8;
const MAX_MINING_QUEUE = 6;
const MAX_TRACKED_RESERVATION_IPS = 10_000;
const ONCHAIN_CONSUMED_SENTINEL: Hex = `0x${'ff'.repeat(32)}`;

export interface UsedSaltChecker {
  isSaltUsed(userSalt: Hex): Promise<boolean>;
}

/** Creates a `viem`-backed `LaunchFactory.usedSalts(userSalt)` checker with retry protection. */
export function createViemUsedSaltChecker(params: {
  readonly chainId: 99901 | 99801;
  readonly rpcUrl: string;
  readonly launchFactory: Address;
  readonly publicClient?: PublicClient;
}): UsedSaltChecker {
  const chain = params.chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const client =
    params.publicClient ??
    createPublicClient({
      chain,
      transport: http(params.rpcUrl, { timeout: 10_000 }),
    });

  return {
    async isSaltUsed(userSalt: Hex): Promise<boolean> {
      return withRetry(() =>
        client.readContract({
          address: params.launchFactory,
          abi: LAUNCH_FACTORY_ABI,
          functionName: 'usedSalts',
          args: [userSalt],
        }),
      );
    },
  };
}

export interface SaltRouteDeps {
  readonly config: ApiConfig;
  readonly repo: PourApiRepository;
  readonly now: () => number;
  readonly miningLimiter?: ConcurrencyLimiter;
  readonly usedSaltChecker?: UsedSaltChecker | null;
}

export interface SaltReservationResponse {
  readonly userSalt: Hex;
  readonly predictedAddress: Address;
  readonly creator: Address;
  readonly deadline: number;
  readonly signature: Hex;
  readonly typedData: {
    readonly domain: Record<string, unknown>;
    readonly types: Record<string, unknown>;
    readonly primaryType: 'SaltReservation';
    readonly message: {
      readonly userSalt: Hex;
      readonly creator: Address;
      readonly deadline: string;
    };
  };
}

const ReserveSaltBodySchema = z.object({
  creator: AddressSchema,
});

function randomStartNonce(): bigint {
  return BigInt(`0x${randomBytes(16).toString('hex')}`);
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Non-blocking EIP-1167 `0x...901d` vanity miner that yields every 2,048 hashes to keep HTTP/WS responsive. */
export async function mineVanitySaltAsync(params: {
  readonly implementation: Address;
  readonly deployer: Address;
  readonly startNonce: bigint;
  readonly maxIterations?: number;
}): Promise<{ readonly userSalt: Hex; readonly predictedAddress: Address; readonly iterations: number }> {
  const maxIterations = params.maxIterations ?? MAX_MINING_ITERATIONS;
  const implementation = getAddress(params.implementation);
  const deployer = getAddress(params.deployer);

  for (let i = 0; i < maxIterations; i += 1) {
    if (i > 0 && i % MINING_YIELD_CHUNK === 0) {
      await yieldToEventLoop();
    }
    const userSalt = toHex(params.startNonce + BigInt(i), { size: 32 });
    const predictedAddress = predictCloneAddress(implementation, userSalt, deployer);
    if (hasVanitySuffix(predictedAddress)) {
      return { userSalt, predictedAddress, iterations: i + 1 };
    }
  }

  throw new ApiError(503, 'SALT_MINING_EXHAUSTED', 'Failed to mine 0x...901d vanity salt within iteration budget');
}

function isSaltValidForFactory(params: {
  readonly userSalt: Hex;
  readonly predictedAddress: Address;
  readonly implementation: Address;
  readonly launchFactory: Address;
}): boolean {
  if (!hasVanitySuffix(params.predictedAddress)) return false;
  return (
    predictCloneAddress(params.implementation, params.userSalt, params.launchFactory) ===
    getAddress(params.predictedAddress)
  );
}

/** Registers creator-bound `0x...901d` vanity salt reservation and pool stats routes. */
export function registerSaltRoutes(app: FastifyInstance, deps: SaltRouteDeps): void {
  const miningLimiter = deps.miningLimiter ?? createConcurrencyLimiter(3, MAX_MINING_QUEUE);
  const inFlightByCreator = new Map<
    Address,
    { readonly ip: string; readonly promise: Promise<SaltReservationResponse> }
  >();
  const reservedByIp = new Map<
    Address,
    { readonly userSalt: Hex; readonly ip: string; readonly expiresAt: number }
  >();

  function trackReservationOwner(creator: Address, userSalt: Hex, ip: string, expiresAt: number, nowSeconds: number): void {
    if (reservedByIp.size >= MAX_TRACKED_RESERVATION_IPS) {
      for (const [key, entry] of reservedByIp.entries()) {
        if (entry.expiresAt <= nowSeconds) {
          reservedByIp.delete(key);
        }
      }
      if (reservedByIp.size >= MAX_TRACKED_RESERVATION_IPS) {
        const oldestKey = reservedByIp.keys().next().value;
        if (oldestKey !== undefined) {
          reservedByIp.delete(oldestKey);
        }
      }
    }
    reservedByIp.set(creator, { userSalt, ip, expiresAt });
  }

  async function isUsedOnChain(userSalt: Hex): Promise<boolean> {
    if (!deps.usedSaltChecker) return false;
    try {
      return await deps.usedSaltChecker.isSaltUsed(userSalt);
    } catch {
      throw new ApiError(503, 'SALT_VERIFICATION_UNAVAILABLE', 'Failed to verify vanity salt availability on-chain');
    }
  }

  async function reserveForCreator(creator: Address, requestIp: string): Promise<SaltReservationResponse> {
    const { launchFactory, memeTokenImplementation } = deps.config.contracts;
    const signerPrivateKey = deps.config.saltSignerPrivateKey;
    if (!signerPrivateKey || launchFactory === zeroAddress || memeTokenImplementation === zeroAddress) {
      throw new ApiError(503, 'SALT_SIGNER_UNAVAILABLE', 'Vanity salt reservation signer is not configured');
    }

    const nowSeconds = deps.now();
    let userSalt: Hex | null = null;
    let predictedAddress: Address | null = null;
    let deadline = nowSeconds + SALT_RESERVATION_DEADLINE_SECONDS;

    // 1. Idempotent reuse of an existing unexpired, unconsumed reservation for this creator
    const existing = await deps.repo.getReservedSaltForCreator(creator, nowSeconds);
    if (existing && existing.reservationExpiresAt !== null && existing.reservationExpiresAt > nowSeconds) {
      const owner = reservedByIp.get(creator);
      if (
        owner &&
        owner.userSalt === existing.userSalt &&
        owner.expiresAt > nowSeconds &&
        owner.ip !== requestIp
      ) {
        throw new ApiError(
          409,
          'SALT_RESERVATION_CONFLICT',
          'Active vanity salt reservation belongs to another session',
        );
      }

      const valid = isSaltValidForFactory({
        userSalt: existing.userSalt,
        predictedAddress: existing.predictedAddress,
        implementation: memeTokenImplementation,
        launchFactory,
      });
      if (!valid) {
        await deps.repo.deleteSalt(existing.userSalt);
      } else if (await isUsedOnChain(existing.userSalt)) {
        await deps.repo.markSaltConsumed(existing.userSalt, ONCHAIN_CONSUMED_SENTINEL);
      } else {
        userSalt = existing.userSalt;
        predictedAddress = existing.predictedAddress;
        deadline = existing.reservationExpiresAt;
      }
    }

    // 2. Atomically claim an available pre-mined pool salt matching current LaunchFactory & MemeToken impl
    if (!userSalt || !predictedAddress) {
      for (let attempt = 0; attempt < MAX_POOL_CLAIM_ATTEMPTS; attempt += 1) {
        const claimed = await deps.repo.claimAvailableSalt(creator, nowSeconds, deadline);
        if (!claimed) break;

        const valid = isSaltValidForFactory({
          userSalt: claimed.userSalt,
          predictedAddress: claimed.predictedAddress,
          implementation: memeTokenImplementation,
          launchFactory,
        });
        if (!valid) {
          await deps.repo.deleteSalt(claimed.userSalt);
          continue;
        }
        if (await isUsedOnChain(claimed.userSalt)) {
          await deps.repo.markSaltConsumed(claimed.userSalt, ONCHAIN_CONSUMED_SENTINEL);
          continue;
        }

        userSalt = claimed.userSalt;
        predictedAddress = claimed.predictedAddress;
        break;
      }
    }

    // 3. Otherwise mine a fresh 0x...901d EIP-1167 salt without blocking the event loop
    // LaunchFactory._resolveEffectiveSalt verifies SaltReservation(userSalt, msg.sender, deadline)
    // and deploys Clones.cloneDeterministic(memeTokenImpl, userSalt).
    if (!userSalt || !predictedAddress) {
      let mined: { readonly userSalt: Hex; readonly predictedAddress: Address; readonly iterations: number };
      try {
        mined = await miningLimiter(async () =>
          mineVanitySaltAsync({
            implementation: memeTokenImplementation,
            deployer: launchFactory,
            startNonce: randomStartNonce(),
            maxIterations: MAX_MINING_ITERATIONS,
          }),
        );
      } catch (error: unknown) {
        if (
          error instanceof QueueFullError ||
          (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'QUEUE_FULL')
        ) {
          throw new ApiError(503, 'SALT_POOL_BUSY', 'Vanity salt mining pool is busy; retry shortly');
        }
        throw error;
      }
      if (await isUsedOnChain(mined.userSalt)) {
        throw new ApiError(503, 'SALT_COLLISION', 'Mined salt was already consumed on-chain; retry reservation');
      }

      userSalt = mined.userSalt;
      predictedAddress = mined.predictedAddress;

      await deps.repo.upsertReservedSalt({
        userSalt,
        predictedAddress,
        creatorAddress: creator,
        reservedAt: nowSeconds,
        reservationExpiresAt: deadline,
        consumedTxHash: null,
        createdAt: nowSeconds,
      });
    }

    trackReservationOwner(creator, userSalt, requestIp, deadline, nowSeconds);

    const typedData = buildSaltReservationTypedData({
      chainId: deps.config.chainId,
      verifyingContract: launchFactory,
      userSalt,
      creator,
      deadline: BigInt(deadline),
    });

    const signer = privateKeyToAccount(signerPrivateKey);
    const signature = await signer.signTypedData(typedData);

    return {
      userSalt,
      predictedAddress,
      creator,
      deadline,
      signature,
      typedData: {
        domain: typedData.domain as Record<string, unknown>,
        types: typedData.types as unknown as Record<string, unknown>,
        primaryType: typedData.primaryType,
        message: {
          userSalt: typedData.message.userSalt,
          creator: typedData.message.creator,
          deadline: typedData.message.deadline.toString(),
        },
      },
    };
  }

  app.post(
    '/v1/salts/reserve',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: 60_000,
        },
      },
    },
    async (request, reply) => {
      const body = ReserveSaltBodySchema.parse(request.body);
      const creator = getAddress(body.creator);
      if (creator === zeroAddress) {
        throw new ApiError(400, 'INVALID_CREATOR', 'Creator cannot be the zero address');
      }

      const requestIp = request.ip;
      const existingInFlight = inFlightByCreator.get(creator);
      if (existingInFlight) {
        if (existingInFlight.ip !== requestIp) {
          throw new ApiError(
            409,
            'SALT_RESERVATION_CONFLICT',
            'Active vanity salt reservation belongs to another session',
          );
        }
        return reply.code(200).send(await existingInFlight.promise);
      }

      const pending = reserveForCreator(creator, requestIp);
      const entry = { ip: requestIp, promise: pending };
      inFlightByCreator.set(creator, entry);
      try {
        const result = await pending;
        return reply.code(200).send(result);
      } finally {
        if (inFlightByCreator.get(creator) === entry) {
          inFlightByCreator.delete(creator);
        }
      }
    },
  );

  app.get('/v1/salts/stats', async (_request, reply) => {
    const stats = await deps.repo.getSaltPoolStats(deps.now());
    return reply.code(200).send(stats);
  });
}
