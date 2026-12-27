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
export const SALT_RESERVATION_MIN_REUSE_REMAINING_SECONDS = 60;
export const MAX_ACTIVE_SALT_RESERVATIONS_PER_IP = 3;

const MAX_TRACKED_SALT_IPS = 10_000;
const MAX_MINING_ITERATIONS = 2_000_000;
const MINING_YIELD_CHUNK = 2_048;
const MAX_POOL_CLAIM_ATTEMPTS = 8;
const MAX_MINING_CONCURRENCY = 1;
const MAX_MINING_QUEUE = 3;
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
  readonly maxActivePerIp?: number;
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
  const miningLimiter =
    deps.miningLimiter ?? createConcurrencyLimiter(MAX_MINING_CONCURRENCY, MAX_MINING_QUEUE);
  const maxActivePerIp = deps.maxActivePerIp ?? MAX_ACTIVE_SALT_RESERVATIONS_PER_IP;
  const inFlightByCreator = new Map<Address, Promise<SaltReservationResponse>>();
  const activeReservationsByIp = new Map<string, Map<Address, number>>();

  function pruneIpReservations(ip: string, nowSeconds: number): Map<Address, number> {
    let ipMap = activeReservationsByIp.get(ip);
    if (!ipMap) {
      if (activeReservationsByIp.size >= MAX_TRACKED_SALT_IPS) {
        for (const [trackedIp, entries] of activeReservationsByIp.entries()) {
          for (const [addr, exp] of entries.entries()) {
            if (exp <= nowSeconds) entries.delete(addr);
          }
          if (entries.size === 0) activeReservationsByIp.delete(trackedIp);
        }
        if (activeReservationsByIp.size >= MAX_TRACKED_SALT_IPS) {
          const oldestIp = activeReservationsByIp.keys().next().value;
          if (oldestIp !== undefined) activeReservationsByIp.delete(oldestIp);
        }
      }
      ipMap = new Map<Address, number>();
      activeReservationsByIp.set(ip, ipMap);
      return ipMap;
    }
    for (const [addr, exp] of ipMap.entries()) {
      if (exp <= nowSeconds) {
        ipMap.delete(addr);
      }
    }
    return ipMap;
  }

  async function enforceIpReservationCap(ip: string, creator: Address, nowSeconds: number): Promise<void> {
    if (maxActivePerIp <= 0) return;
    const ipMap = pruneIpReservations(ip, nowSeconds);
    if (ipMap.has(creator)) {
      return;
    }
    if (ipMap.size >= maxActivePerIp) {
      // Re-check against repo so salts already consumed on-chain immediately release their IP slot.
      for (const trackedCreator of [...ipMap.keys()]) {
        if (inFlightByCreator.has(trackedCreator)) continue;
        const active = await deps.repo.getReservedSaltForCreator(trackedCreator, nowSeconds);
        if (!active) {
          ipMap.delete(trackedCreator);
        }
      }
    }
    if (ipMap.size >= maxActivePerIp) {
      throw new ApiError(
        429,
        'SALT_IP_LIMIT_EXCEEDED',
        `Maximum ${maxActivePerIp} active vanity salt reservations per IP`,
      );
    }
    // Hold an in-flight placeholder so parallel bursts from the same IP cannot bypass the cap.
    ipMap.set(creator, nowSeconds + SALT_RESERVATION_DEADLINE_SECONDS);
  }

  async function isUsedOnChain(userSalt: Hex): Promise<boolean> {
    if (!deps.usedSaltChecker) return false;
    try {
      return await deps.usedSaltChecker.isSaltUsed(userSalt);
    } catch {
      throw new ApiError(503, 'SALT_VERIFICATION_UNAVAILABLE', 'Failed to verify vanity salt availability on-chain');
    }
  }

  async function reserveForCreator(creator: Address): Promise<SaltReservationResponse> {
    const { launchFactory, memeTokenImplementation } = deps.config.contracts;
    const signerPrivateKey = deps.config.saltSignerPrivateKey;
    if (!signerPrivateKey || launchFactory === zeroAddress || memeTokenImplementation === zeroAddress) {
      throw new ApiError(503, 'SALT_SIGNER_UNAVAILABLE', 'Vanity salt reservation signer is not configured');
    }

    const nowSeconds = deps.now();
    let userSalt: Hex | null = null;
    let predictedAddress: Address | null = null;
    let deadline = nowSeconds + SALT_RESERVATION_DEADLINE_SECONDS;

    // 1. Idempotent reuse of an existing reservation with > 60s remaining TTL (EIP-712 bound to creator, so safe across IPs)
    const existing = await deps.repo.getReservedSaltForCreator(creator, nowSeconds);
    if (
      existing &&
      existing.reservationExpiresAt !== null &&
      existing.reservationExpiresAt > nowSeconds + SALT_RESERVATION_MIN_REUSE_REMAINING_SECONDS
    ) {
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
      if (deps.config.disableOndemandSaltMining) {
        throw new ApiError(503, 'SALT_POOL_EMPTY', 'Pre-mined vanity salt pool is exhausted; retry shortly');
      }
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
      bodyLimit: 4096,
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

      const clientIp = request.ip?.trim() || 'unknown';
      const nowSeconds = deps.now();

      const existingInFlight = inFlightByCreator.get(creator);
      if (existingInFlight) {
        return reply.code(200).send(await existingInFlight);
      }

      const hadExistingIpSlot = activeReservationsByIp.get(clientIp)?.has(creator) ?? false;
      await enforceIpReservationCap(clientIp, creator, nowSeconds);

      const pending = reserveForCreator(creator);
      inFlightByCreator.set(creator, pending);
      try {
        const result = await pending;
        const ipMap = pruneIpReservations(clientIp, deps.now());
        ipMap.set(creator, result.deadline);
        return reply.code(200).send(result);
      } catch (error) {
        if (!hadExistingIpSlot) {
          activeReservationsByIp.get(clientIp)?.delete(creator);
        }
        throw error;
      } finally {
        if (inFlightByCreator.get(creator) === pending) {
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
