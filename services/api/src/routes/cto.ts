import { randomUUID } from 'node:crypto';
import type {} from '@fastify/rate-limit';
import {
  AddressSchema,
  CTO_MIN_APPLICANT_BALANCE_WEI,
  CTO_MIN_TOKEN_AGE_SECONDS,
  CtoApplicationPageSchema,
  CtoApplicationSchema,
  CtoApplicationStatusSchema,
  CursorStringSchema,
  LAUNCH_HOOK_ABI,
  MEME_TOKEN_ABI,
  buildCtoApplicationMessage,
  buildCtoReviewMessage,
  computeCtoApplicationHash,
  computeCtoNoteHash,
  formatSupplySharePct,
  getDeploymentById,
  normalizeCtoApplicationInput,
  withRetry,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import {
  type Address,
  type Hex,
  type PublicClient,
  getAddress,
  recoverMessageAddress,
  zeroAddress,
} from 'viem';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { ApiError } from '../errors.js';
import type { CtoApplicationRecord, PourApiRepository } from '../store.js';

export const CTO_SIGNATURE_TTL_SECONDS = 300;
export const CTO_MAX_REVIEW_NOTE_LENGTH = 500;
const UINT_HEADER_PATTERN = /^\d+$/;
const HEX_SIGNATURE_PATTERN = /^0x[0-9a-fA-F]+$/;

export interface CtoApplicationChainCheck {
  applicantBalanceWei: bigint;
  creatorBalanceWei: bigint;
  pendingProposalActive: boolean;
  vetoCooldownUntil: number;
}

export interface CtoOnChainReader {
  checkApplicationEligibility(params: {
    tokenAddress: `0x${string}`;
    applicant: `0x${string}`;
    creator: `0x${string}`;
    launchHook?: `0x${string}`;
  }): Promise<CtoApplicationChainCheck>;
  getHookGovernance(launchHook?: `0x${string}`): Promise<`0x${string}`>;
}

/** Creates a viem reader that batches CTO eligibility checks in one multicall against `LaunchHook` and `MemeToken`. */
export function createViemCtoOnChainReader(
  publicClient: PublicClient,
  launchHookAddress: Address,
): CtoOnChainReader {
  const defaultHook = getAddress(launchHookAddress);

  return {
    async checkApplicationEligibility({ tokenAddress, applicant, creator, launchHook }) {
      const token = getAddress(tokenAddress);
      const applicantAddr = getAddress(applicant);
      const creatorAddr = getAddress(creator);
      const targetHook = launchHook ? getAddress(launchHook) : defaultHook;

      const [applicantBalanceWei, creatorBalanceWei, pendingResult] = await withRetry(() =>
        publicClient.multicall({
          allowFailure: false,
          contracts: [
            {
              address: token,
              abi: MEME_TOKEN_ABI,
              functionName: 'balanceOf',
              args: [applicantAddr],
            },
            {
              address: token,
              abi: MEME_TOKEN_ABI,
              functionName: 'balanceOf',
              args: [creatorAddr],
            },
            {
              address: targetHook,
              abi: LAUNCH_HOOK_ABI,
              functionName: 'getPendingCtoTakeover',
              args: [token],
            },
          ],
        }),
      );

      const [proposal, , cooldownUntil] = pendingResult;
      return {
        applicantBalanceWei,
        creatorBalanceWei,
        pendingProposalActive: proposal.active,
        vetoCooldownUntil: Number(cooldownUntil),
      };
    },

    async getHookGovernance(launchHook) {
      const targetHook = launchHook ? getAddress(launchHook) : defaultHook;
      const governance = await withRetry(() =>
        publicClient.readContract({
          address: targetHook,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'governance',
        }),
      );
      return getAddress(governance);
    },
  };
}

export interface CtoRouteDeps {
  readonly config: ApiConfig;
  readonly repo: PourApiRepository;
  readonly ctoOnChainReader: CtoOnChainReader | null;
  readonly now: () => number;
}

const CtoApplicationBodySchema = z.object({
  tokenAddress: z.string(),
  applicant: z.string(),
  reason: z.string(),
  proofUrl: z.string(),
  xUrl: z.string().nullable().optional(),
  websiteUrl: z.string().nullable().optional(),
  telegramUrl: z.string().nullable().optional(),
  proposedTeamSplits: z
    .array(
      z.object({
        account: z.string(),
        bps: z.number(),
      }),
    )
    .optional(),
});

const ListCtoApplicationsQuerySchema = z.object({
  token: AddressSchema.optional(),
  status: CtoApplicationStatusSchema.optional(),
  applicant: AddressSchema.optional(),
  cursor: CursorStringSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const RejectCtoBodySchema = z.object({
  reviewNote: z.string().max(CTO_MAX_REVIEW_NOTE_LENGTH).optional(),
});

function parseAuthHeaders(
  headers: Record<string, string | string[] | undefined>,
  nowSeconds: number,
): { readonly signature: Hex; readonly timestamp: number } {
  const rawSignature = headers['x-pour-signature'];
  const rawTimestamp = headers['x-pour-timestamp'];

  if (typeof rawSignature !== 'string' || rawSignature.trim().length === 0) {
    throw new ApiError(401, 'MISSING_SIGNATURE', 'Missing x-pour-signature header');
  }
  const signature = rawSignature.trim();
  if (!HEX_SIGNATURE_PATTERN.test(signature)) {
    throw new ApiError(401, 'INVALID_SIGNATURE', 'Malformed EIP-191 signature');
  }

  if (typeof rawTimestamp !== 'string' || !UINT_HEADER_PATTERN.test(rawTimestamp.trim())) {
    throw new ApiError(401, 'MISSING_TIMESTAMP', 'Missing or invalid x-pour-timestamp header');
  }
  const timestamp = Number(rawTimestamp.trim());
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new ApiError(401, 'INVALID_SIGNATURE_TIMESTAMP', 'Signature timestamp must be a safe non-negative integer');
  }
  if (Math.abs(nowSeconds - timestamp) > CTO_SIGNATURE_TTL_SECONDS) {
    throw new ApiError(401, 'STALE_SIGNATURE', 'Signature timestamp is expired');
  }

  return { signature: signature as Hex, timestamp };
}

function parseNonZeroAddress(raw: string, fieldName: string): Address {
  const parsed = AddressSchema.safeParse(raw.trim());
  if (!parsed.success) {
    throw new ApiError(400, 'INVALID_ADDRESS', `Invalid EVM ${fieldName}`);
  }
  const address = getAddress(parsed.data);
  if (address === zeroAddress) {
    throw new ApiError(400, 'INVALID_ADDRESS', `${fieldName} cannot be the zero address`);
  }
  return address;
}

async function recoverSignerOrThrow(message: string, signature: Hex): Promise<Address> {
  try {
    const recovered = await recoverMessageAddress({ message, signature });
    return getAddress(recovered);
  } catch {
    throw new ApiError(401, 'INVALID_SIGNATURE', 'Invalid EIP-191 signature');
  }
}

function formatCtoApplicationResponse(record: CtoApplicationRecord) {
  return CtoApplicationSchema.parse({
    id: record.id,
    tokenAddress: getAddress(record.tokenAddress),
    applicant: getAddress(record.applicant),
    status: record.status,
    reason: record.reason,
    proofUrl: record.proofUrl,
    xUrl: record.xUrl,
    websiteUrl: record.websiteUrl,
    telegramUrl: record.telegramUrl,
    proposedSplits: record.proposedSplits.map((split) => ({
      account: getAddress(split.account),
      bps: split.bps,
    })),
    creatorBalanceWei: record.creatorBalanceWei,
    applicantBalanceWei: record.applicantBalanceWei,
    creatorBalancePct: formatSupplySharePct(record.creatorBalanceWei),
    applicantBalancePct: formatSupplySharePct(record.applicantBalanceWei),
    reviewNote: record.reviewNote,
    proposeTxHash: record.proposeTxHash,
    executeTxHash: record.executeTxHash,
    executableAt: record.executableAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

function requireCtoReader(reader: CtoOnChainReader | null): CtoOnChainReader {
  if (!reader) {
    throw new ApiError(503, 'CTO_UNAVAILABLE', 'On-chain CTO verification is not configured');
  }
  return reader;
}

/** Registers native CTO application submission, public feed, and governance reject routes. */
export function registerCtoRoutes(app: FastifyInstance, deps: CtoRouteDeps): void {
  app.post(
    '/v1/cto/applications',
    {
      bodyLimit: 8192,
      config: {
        rateLimit: {
          max: 5,
          timeWindow: 600_000,
        },
      },
    },
    async (request, reply) => {
      const nowSeconds = deps.now();
      const { signature, timestamp } = parseAuthHeaders(request.headers, nowSeconds);
      const body = CtoApplicationBodySchema.parse(request.body ?? {});

      const tokenAddress = parseNonZeroAddress(body.tokenAddress, 'tokenAddress');
      const applicant = parseNonZeroAddress(body.applicant, 'applicant');

      const token = await deps.repo.getTokenCtoMeta(tokenAddress);
      if (!token) {
        throw new ApiError(404, 'TOKEN_NOT_FOUND', `Token ${tokenAddress} was not found`);
      }
      const tokenDeployment = getDeploymentById(deps.config.deployments, token.deployment);
      if (!tokenDeployment || !tokenDeployment.supportsCto) {
        throw new ApiError(
          400,
          'CTO_NOT_SUPPORTED',
          'Community takeovers are not supported for this token deployment',
        );
      }
      if (token.vaultMode === 5) {
        throw new ApiError(400, 'INVALID_VAULT_MODE', 'POUR_SPLIT pools do not support CTO takeovers');
      }
      if (applicant.toLowerCase() === token.creator.toLowerCase()) {
        throw new ApiError(400, 'CREATOR_CANNOT_APPLY', 'Current token creator cannot apply for CTO');
      }
      if (nowSeconds - token.launchedAt < CTO_MIN_TOKEN_AGE_SECONDS) {
        throw new ApiError(400, 'CTO_TOO_EARLY', 'Token must be at least 7 days old for a CTO application');
      }

      let normalized;
      try {
        normalized = normalizeCtoApplicationInput(
          {
            reason: body.reason,
            proofUrl: body.proofUrl,
            xUrl: body.xUrl,
            websiteUrl: body.websiteUrl,
            telegramUrl: body.telegramUrl,
            proposedTeamSplits: body.proposedTeamSplits,
          },
          token.vaultMode,
        );
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Invalid CTO application payload';
        throw new ApiError(400, 'INVALID_CTO_APPLICATION', message);
      }

      const payloadHash = computeCtoApplicationHash(normalized);
      const message = buildCtoApplicationMessage({
        chainId: deps.config.chainId,
        tokenAddress,
        applicant,
        payloadHash,
        timestamp,
      });
      const recovered = await recoverSignerOrThrow(message, signature);
      if (recovered.toLowerCase() !== applicant.toLowerCase()) {
        throw new ApiError(403, 'INVALID_SIGNATURE', 'CTO application must be signed by applicant wallet');
      }

      if (await deps.repo.hasActiveCtoApplication(tokenAddress, applicant)) {
        throw new ApiError(409, 'DUPLICATE_APPLICATION', 'An active CTO application already exists for this wallet and token');
      }

      const reader = requireCtoReader(deps.ctoOnChainReader);
      const targetLaunchHook =
        tokenDeployment.contracts.launchHook !== zeroAddress
          ? getAddress(tokenDeployment.contracts.launchHook)
          : undefined;
      let chainCheck: CtoApplicationChainCheck;
      try {
        chainCheck = await reader.checkApplicationEligibility({
          tokenAddress,
          applicant,
          creator: token.creator,
          ...(targetLaunchHook ? { launchHook: targetLaunchHook } : {}),
        });
      } catch {
        throw new ApiError(503, 'CTO_ONCHAIN_UNAVAILABLE', 'Failed to verify CTO eligibility on-chain');
      }

      if (chainCheck.applicantBalanceWei < CTO_MIN_APPLICANT_BALANCE_WEI) {
        throw new ApiError(
          400,
          'INSUFFICIENT_STAKE',
          'Applicant must hold at least 0.10% of total token supply',
        );
      }
      if (chainCheck.pendingProposalActive) {
        throw new ApiError(409, 'CTO_ALREADY_PENDING', 'Token already has an active on-chain CTO proposal');
      }
      if (nowSeconds < chainCheck.vetoCooldownUntil) {
        throw new ApiError(409, 'CTO_VETO_COOLDOWN_ACTIVE', 'Token is currently in a post-veto cooldown period');
      }

      const record: CtoApplicationRecord = {
        id: randomUUID(),
        tokenAddress,
        applicant,
        status: 'pending',
        reason: normalized.reason,
        proofUrl: normalized.proofUrl,
        xUrl: normalized.xUrl,
        websiteUrl: normalized.websiteUrl,
        telegramUrl: normalized.telegramUrl,
        proposedSplits: normalized.proposedTeamSplits,
        // Recorded strictly as an informational warning snapshot; 0n creator balance is allowed.
        creatorBalanceWei: chainCheck.creatorBalanceWei.toString(),
        applicantBalanceWei: chainCheck.applicantBalanceWei.toString(),
        reviewNote: null,
        proposeTxHash: null,
        executeTxHash: null,
        executableAt: null,
        createdAt: nowSeconds,
        updatedAt: nowSeconds,
      };

      const created = await deps.repo.createCtoApplication(record);
      if (!created) {
        throw new ApiError(
          409,
          'DUPLICATE_APPLICATION',
          'An active CTO application already exists for this wallet and token',
        );
      }
      return reply.code(201).send({
        application: formatCtoApplicationResponse(record),
      });
    },
  );

  app.get('/v1/cto/applications', async (request, reply) => {
    const query = ListCtoApplicationsQuerySchema.parse(request.query);
    const allowedDeployments = deps.config.deployments.filter((d) => d.supportsCto).map((d) => d.id);
    const page = await deps.repo.listCtoApplications({
      token: query.token ? getAddress(query.token) : undefined,
      status: query.status,
      applicant: query.applicant ? getAddress(query.applicant) : undefined,
      cursor: query.cursor,
      limit: query.limit,
      allowedDeployments,
    });

    return reply.code(200).send(
      CtoApplicationPageSchema.parse({
        items: page.items.map(formatCtoApplicationResponse),
        nextCursor: page.nextCursor,
      }),
    );
  });

  app.post<{ Params: { id: string } }>(
    '/v1/cto/applications/:id/reject',
    {
      bodyLimit: 4096,
      config: {
        rateLimit: {
          max: 20,
          timeWindow: 60_000,
        },
      },
    },
    async (request, reply) => {
      const nowSeconds = deps.now();
      const { signature, timestamp } = parseAuthHeaders(request.headers, nowSeconds);
      const id = request.params.id.trim();
      if (id.length === 0 || id.length > 128) {
        throw new ApiError(400, 'INVALID_APPLICATION_ID', 'Invalid CTO application id');
      }

      const body = RejectCtoBodySchema.parse(request.body ?? {});
      const trimmedNote = (body.reviewNote ?? '').trim();

      const existing = await deps.repo.getCtoApplicationById(id);
      if (!existing) {
        throw new ApiError(404, 'APPLICATION_NOT_FOUND', `CTO application ${id} was not found`);
      }
      if (existing.status !== 'pending') {
        throw new ApiError(409, 'APPLICATION_NOT_PENDING', 'Only pending CTO applications can be rejected');
      }

      const reader = requireCtoReader(deps.ctoOnChainReader);
      const tokenMeta = await deps.repo.getTokenCtoMeta(existing.tokenAddress);
      const tokenDeployment = tokenMeta
        ? getDeploymentById(deps.config.deployments, tokenMeta.deployment)
        : undefined;
      const targetLaunchHook =
        tokenDeployment && tokenDeployment.contracts.launchHook !== zeroAddress
          ? getAddress(tokenDeployment.contracts.launchHook)
          : undefined;
      let governance: Address;
      try {
        governance = getAddress(await reader.getHookGovernance(targetLaunchHook));
      } catch {
        throw new ApiError(503, 'CTO_ONCHAIN_UNAVAILABLE', 'Failed to verify governance authority on-chain');
      }

      const message = buildCtoReviewMessage({
        chainId: deps.config.chainId,
        applicationId: id,
        action: 'reject',
        noteHash: computeCtoNoteHash(trimmedNote),
        timestamp,
      });
      const recovered = await recoverSignerOrThrow(message, signature);
      if (recovered.toLowerCase() !== governance.toLowerCase()) {
        throw new ApiError(403, 'UNAUTHORIZED_GOVERNANCE', 'Reject action must be signed by LaunchHook governance');
      }

      const updated = await deps.repo.rejectCtoApplication(
        id,
        trimmedNote.length > 0 ? trimmedNote : null,
        nowSeconds,
      );
      if (!updated) {
        throw new ApiError(409, 'APPLICATION_NOT_PENDING', 'Only pending CTO applications can be rejected');
      }

      return reply.code(200).send({
        application: formatCtoApplicationResponse(updated),
      });
    },
  );
}
