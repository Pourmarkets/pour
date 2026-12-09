import { randomBytes } from 'node:crypto';
import type {} from '@fastify/rate-limit';
import {
  AddressSchema,
  type ConcurrencyLimiter,
  MAX_CLAIM_DEADLINE_WINDOW,
  buildSaltReservationTypedData,
  createConcurrencyLimiter,
  mineVanitySalt,
  predictCloneAddress,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { ApiError } from '../errors.js';
import type { PourApiRepository } from '../store.js';

export const SALT_RESERVATION_TTL_SECONDS = Number(MAX_CLAIM_DEADLINE_WINDOW);
const MAX_MINING_ITERATIONS = 2_000_000;

export interface SaltRouteDeps {
  readonly config: ApiConfig;
  readonly repo: PourApiRepository;
  readonly now: () => number;
  readonly miningLimiter?: ConcurrencyLimiter;
}

const ReserveSaltBodySchema = z.object({
  creator: AddressSchema,
});

function randomStartNonce(): bigint {
  return BigInt(`0x${randomBytes(16).toString('hex')}`);
}

/** Registers creator-bound `0x...901d` vanity salt reservation and pool stats routes. */
export function registerSaltRoutes(app: FastifyInstance, deps: SaltRouteDeps): void {
  const miningLimiter = deps.miningLimiter ?? createConcurrencyLimiter(3);

  app.post(
    '/v1/salts/reserve',
    {
      config: {
        rateLimit: {
          max: 20,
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

      const { launchFactory, memeTokenImplementation } = deps.config.contracts;
      if (!deps.config.saltSignerPrivateKey || launchFactory === zeroAddress || memeTokenImplementation === zeroAddress) {
        throw new ApiError(503, 'SALT_SIGNER_UNAVAILABLE', 'Vanity salt reservation signer is not configured');
      }

      const nowSeconds = deps.now();
      let userSalt: Hex | null = null;
      let predictedAddress: Address | null = null;
      let deadline = nowSeconds + SALT_RESERVATION_TTL_SECONDS;

      // 1. Idempotent reuse of an existing unexpired, unconsumed reservation for this creator
      const existing = await deps.repo.getReservedSaltForCreator(creator, nowSeconds);
      if (
        existing &&
        existing.reservationExpiresAt !== null &&
        existing.reservationExpiresAt > nowSeconds &&
        predictCloneAddress(memeTokenImplementation, existing.userSalt, launchFactory) === existing.predictedAddress
      ) {
        userSalt = existing.userSalt;
        predictedAddress = existing.predictedAddress;
        deadline = existing.reservationExpiresAt;
      }

      // 2. Claim an available pre-mined pool salt matching current LaunchFactory & MemeToken impl
      if (!userSalt || !predictedAddress) {
        const claimed = await deps.repo.claimAvailableSalt(creator, nowSeconds, deadline);
        if (
          claimed &&
          predictCloneAddress(memeTokenImplementation, claimed.userSalt, launchFactory) === claimed.predictedAddress
        ) {
          userSalt = claimed.userSalt;
          predictedAddress = claimed.predictedAddress;
        }
      }

      // 3. Otherwise mine a fresh 0x...901d EIP-1167 salt inside bounded concurrency (<= 3)
      // LaunchFactory._resolveEffectiveSalt verifies SaltReservation(userSalt, msg.sender, deadline)
      // and deploys Clones.cloneDeterministic(memeTokenImpl, userSalt).
      if (!userSalt || !predictedAddress) {
        const mined = await miningLimiter(async () =>
          mineVanitySalt({
            implementation: memeTokenImplementation,
            deployer: launchFactory,
            startNonce: randomStartNonce(),
            maxIterations: MAX_MINING_ITERATIONS,
          }),
        );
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

      const signer = privateKeyToAccount(deps.config.saltSignerPrivateKey);
      const signature = await signer.signTypedData(typedData);

      return reply.code(200).send({
        userSalt,
        predictedAddress,
        creator,
        deadline,
        signature,
        typedData: {
          domain: typedData.domain,
          types: typedData.types,
          primaryType: typedData.primaryType,
          message: {
            userSalt: typedData.message.userSalt,
            creator: typedData.message.creator,
            deadline: typedData.message.deadline.toString(),
          },
        },
      });
    },
  );

  app.get('/v1/salts/stats', async (_request, reply) => {
    const stats = await deps.repo.getSaltPoolStats(deps.now());
    return reply.code(200).send(stats);
  });
}
