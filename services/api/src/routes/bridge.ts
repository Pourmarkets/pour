import {
  BRIDGE_PREVIEW_QUOTE_ADDRESS,
  BridgeQuoteRequestSchema,
  BridgeQuoteResponseSchema,
  BridgeStatusResponseSchema,
  ELYSIUM_MAINNET,
  isAllowedBridgeSourceToken,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import { getAddress, isAddress, zeroAddress } from 'viem';
import { z } from 'zod';
import { SingleFlightTtlCache } from '../cache.js';
import type { ApiConfig } from '../config.js';
import { ApiError } from '../errors.js';

const RELAY_API_BASE = 'https://api.relay.link';
const RELAY_TIMEOUT_MS = 10_000;
const PREVIEW_BRIDGE_QUOTE_CACHE_TTL_MS = 60_000;
const ERC20_APPROVE_SELECTOR = '0x095ea7b3';

const BridgeStatusQuerySchema = z.object({
  requestId: z
    .string()
    .trim()
    .regex(/^(0x[0-9a-fA-F]{64}|[0-9a-zA-Z_-]{8,160})$/, 'Invalid bridge requestId'),
});

export interface BridgeRouteDeps {
  readonly config: ApiConfig;
  readonly bridgeFetch?: typeof fetch;
}

function asOptionalNumericString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function normalizeUintString(value: unknown, fallback = '0'): string {
  if (typeof value === 'bigint') return value >= 0n ? value.toString() : fallback;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value).toString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return trimmed;
    if (/^0x[0-9a-fA-F]+$/.test(trimmed)) return BigInt(trimmed).toString();
  }
  return fallback;
}

function decodeApproveCalldata(
  data: `0x${string}`,
): { readonly spender: `0x${string}`; readonly amount: bigint } | null {
  if (!data.toLowerCase().startsWith(ERC20_APPROVE_SELECTOR) || data.length !== 138) {
    return null;
  }
  const spenderHex = `0x${data.slice(34, 74)}`;
  const amountHex = `0x${data.slice(74, 138)}`;
  if (!isAddress(spenderHex)) return null;
  try {
    return { spender: getAddress(spenderHex), amount: BigInt(amountHex) };
  } catch {
    return null;
  }
}

interface RawRelayStepItem {
  readonly data?: {
    readonly to?: unknown;
    readonly data?: unknown;
    readonly value?: unknown;
    readonly chainId?: unknown;
    readonly gas?: unknown;
    readonly maxFeePerGas?: unknown;
    readonly maxPriorityFeePerGas?: unknown;
  };
  readonly check?: {
    readonly endpoint?: unknown;
  };
}

interface RawRelayStep {
  readonly id?: unknown;
  readonly kind?: unknown;
  readonly action?: unknown;
  readonly description?: unknown;
  readonly requestId?: unknown;
  readonly items?: readonly RawRelayStepItem[];
}

interface RawRelayQuotePayload {
  readonly steps?: readonly RawRelayStep[];
  readonly fees?: {
    readonly gas?: { readonly amountUsd?: unknown };
    readonly relayer?: { readonly amountUsd?: unknown };
  };
  readonly details?: {
    readonly currencyIn?: {
      readonly amount?: unknown;
      readonly amountFormatted?: unknown;
      readonly amountUsd?: unknown;
    };
    readonly currencyOut?: {
      readonly amount?: unknown;
      readonly amountFormatted?: unknown;
      readonly minimumAmount?: unknown;
      readonly amountUsd?: unknown;
    };
    readonly totalImpact?: { readonly percent?: unknown };
    readonly timeEstimate?: unknown;
  };
  readonly message?: unknown;
}

function extractRequestIdFromSteps(steps: readonly RawRelayStep[]): string | null {
  for (const step of steps) {
    if (typeof step.requestId === 'string' && step.requestId.trim().length > 0) {
      return step.requestId.trim();
    }
    for (const item of step.items ?? []) {
      const endpoint = typeof item.check?.endpoint === 'string' ? item.check.endpoint : '';
      const match = /requestId=([^&]+)/.exec(endpoint);
      if (match?.[1]) {
        return decodeURIComponent(match[1]);
      }
    }
  }
  return null;
}

/** Registers hardened server-side Relay cross-chain bridge quote and status routes (`/v1/bridge/*`). */
export function registerBridgeRoutes(app: FastifyInstance, deps: BridgeRouteDeps): void {
  const fetchFn: typeof fetch = deps.bridgeFetch ?? fetch;
  // Cache read-only preview quotes for 60s to protect global Relay quota; never cache executable user orderIds.
  const previewQuoteCache = new SingleFlightTtlCache({
    ttlMs: PREVIEW_BRIDGE_QUOTE_CACHE_TTL_MS,
    maxEntries: 200,
  });

  if (deps.config.nodeEnv === 'production' && !deps.config.relayApiKey) {
    app.log.warn(
      'RELAY_API_KEY is not configured; falling back to unkeyed Relay /quote endpoint with strict public rate limits.',
    );
  }

  function buildRelayHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (deps.config.relayApiKey) {
      headers['x-api-key'] = deps.config.relayApiKey;
    }
    return headers;
  }

  const relayQuoteEndpoint = deps.config.relayApiKey
    ? `${RELAY_API_BASE}/quote/v3`
    : `${RELAY_API_BASE}/quote`;

  app.post(
    '/v1/bridge/quote',
    {
      bodyLimit: 4_096,
      config: { rateLimit: { max: 30, timeWindow: 60_000 } },
    },
    async (request, reply) => {
      const body = BridgeQuoteRequestSchema.parse(request.body);
      const user = getAddress(body.user);
      const recipient = getAddress(body.recipient ?? body.user);
      if (recipient !== user) {
        throw new ApiError(
          400,
          'RECIPIENT_MISMATCH',
          'Cross-chain bridge recipient must match the connected wallet address.',
        );
      }
      const originCurrency = getAddress(body.originCurrency);
      const destinationCurrency = getAddress(body.destinationCurrency);
      const requestedAmountWei = BigInt(body.amount);

      if (!isAllowedBridgeSourceToken(body.originChainId, originCurrency)) {
        throw new ApiError(
          400,
          'UNSUPPORTED_SOURCE_TOKEN',
          'Selected source token is not supported on this bridge chain.',
        );
      }

      const loadFreshQuote = async () => {
        const relayPayload: Record<string, unknown> = {
          user,
          recipient,
          originChainId: body.originChainId,
          destinationChainId: ELYSIUM_MAINNET.id,
          originCurrency,
          destinationCurrency,
          amount: body.amount,
          tradeType: 'EXACT_INPUT',
        };
        if (body.slippageBps !== undefined) {
          relayPayload.slippageTolerance = String(body.slippageBps);
        }

        let res: Response;
        try {
          res = await fetchFn(relayQuoteEndpoint, {
            method: 'POST',
            headers: buildRelayHeaders(),
            body: JSON.stringify(relayPayload),
            signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
          });
        } catch {
          throw new ApiError(
            502,
            'BRIDGE_UPSTREAM_UNAVAILABLE',
            'Bridge quote provider is temporarily unreachable.',
          );
        }

        let raw: RawRelayQuotePayload;
        try {
          raw = (await res.json()) as RawRelayQuotePayload;
        } catch {
          throw new ApiError(502, 'BRIDGE_INVALID_RESPONSE', 'Bridge provider returned malformed JSON.');
        }

        if (res.status === 429) {
          throw new ApiError(
            429,
            'BRIDGE_RATE_LIMITED',
            'Bridge quotes are temporarily busy. Wait a few seconds and try again.',
          );
        }

        if (!res.ok) {
          const msg =
            typeof raw.message === 'string' && raw.message.trim().length > 0
              ? raw.message.trim().slice(0, 180)
              : 'No bridge route is available for this amount right now.';
          throw new ApiError(
            res.status >= 400 && res.status < 500 ? 400 : 502,
            'BRIDGE_QUOTE_FAILED',
            msg,
          );
        }

        const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
        const normalizedSteps: Array<{
          readonly id: string;
          readonly kind: 'transaction';
          readonly action: string;
          readonly description: string;
          readonly requestId?: string;
          readonly tx: {
            readonly to: `0x${string}`;
            readonly data: `0x${string}`;
            readonly value: string;
            readonly chainId: number;
            readonly gas?: string;
            readonly maxFeePerGas?: string;
            readonly maxPriorityFeePerGas?: string;
          };
        }> = [];

        for (const step of rawSteps) {
          if (step.kind !== 'transaction') {
            throw new ApiError(
              502,
              'BRIDGE_UNSUPPORTED_STEP',
              'Bridge route requires an unsupported off-chain step.',
            );
          }
          const items = Array.isArray(step.items) ? step.items : [];
          if (items.length === 0) {
            throw new ApiError(502, 'BRIDGE_INVALID_STEP', 'Bridge step contains no executable items.');
          }

          const stepBaseId =
            typeof step.id === 'string' && step.id.trim().length > 0
              ? step.id.trim()
              : `step-${normalizedSteps.length + 1}`;
          const stepReqId =
            typeof step.requestId === 'string' && step.requestId.trim().length > 0
              ? step.requestId.trim()
              : undefined;

          for (let itemIdx = 0; itemIdx < items.length; itemIdx += 1) {
            if (normalizedSteps.length >= 4) {
              throw new ApiError(502, 'BRIDGE_INVALID_STEP', 'Bridge route exceeds maximum step count.');
            }
            const item = items[itemIdx];
            const txData = item?.data;
            if (!txData || typeof txData.to !== 'string' || !isAddress(txData.to)) {
              throw new ApiError(
                502,
                'BRIDGE_INVALID_STEP',
                'Bridge route returned an invalid target address.',
              );
            }
            if (typeof txData.data !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(txData.data)) {
              throw new ApiError(502, 'BRIDGE_INVALID_STEP', 'Bridge route returned invalid calldata.');
            }
            const stepChainId = Number(txData.chainId);
            if (!Number.isInteger(stepChainId) || stepChainId !== body.originChainId) {
              throw new ApiError(
                502,
                'BRIDGE_CHAIN_MISMATCH',
                'Bridge step chainId does not match the selected source chain.',
              );
            }

            const itemId = items.length > 1 ? `${stepBaseId}-${itemIdx + 1}` : stepBaseId;
            normalizedSteps.push({
              id: itemId,
              kind: 'transaction',
              action:
                typeof step.action === 'string' && step.action.trim().length > 0
                  ? step.action.trim().slice(0, 120)
                  : 'Bridge transaction',
              description:
                typeof step.description === 'string' ? step.description.trim().slice(0, 280) : '',
              ...(stepReqId ? { requestId: stepReqId } : {}),
              tx: {
                to: getAddress(txData.to),
                data: txData.data as `0x${string}`,
                value: normalizeUintString(txData.value, '0'),
                chainId: stepChainId,
                ...(txData.gas !== undefined ? { gas: normalizeUintString(txData.gas) } : {}),
                ...(txData.maxFeePerGas !== undefined
                  ? { maxFeePerGas: normalizeUintString(txData.maxFeePerGas) }
                  : {}),
                ...(txData.maxPriorityFeePerGas !== undefined
                  ? { maxPriorityFeePerGas: normalizeUintString(txData.maxPriorityFeePerGas) }
                  : {}),
              },
            });
          }
        }

        if (normalizedSteps.length === 0) {
          throw new ApiError(502, 'BRIDGE_EMPTY_ROUTE', 'Bridge provider returned no executable steps.');
        }

        // Enforce strict step-level invariants so an upstream response can never drain extra value or approve arbitrary targets.
        const finalStep = normalizedSteps[normalizedSteps.length - 1]!;
        const isNativeOrigin = originCurrency === zeroAddress;
        for (let i = 0; i < normalizedSteps.length; i += 1) {
          const st = normalizedSteps[i]!;
          const txValue = BigInt(st.tx.value);
          const isApproveStep =
            st.id.startsWith('approve') || st.tx.data.toLowerCase().startsWith(ERC20_APPROVE_SELECTOR);

          if (isApproveStep) {
            if (isNativeOrigin || st.tx.to !== originCurrency || txValue !== 0n) {
              throw new ApiError(
                502,
                'BRIDGE_INVALID_STEP',
                'Bridge approval step targets an unexpected token or value.',
              );
            }
            const decodedApprove = decodeApproveCalldata(st.tx.data);
            if (
              !decodedApprove ||
              decodedApprove.spender !== finalStep.tx.to ||
              decodedApprove.amount > requestedAmountWei
            ) {
              throw new ApiError(
                502,
                'BRIDGE_INVALID_STEP',
                'Bridge approval calldata failed safety validation.',
              );
            }
          } else {
            if (isNativeOrigin && txValue !== requestedAmountWei) {
              throw new ApiError(
                502,
                'BRIDGE_INVALID_STEP',
                'Bridge deposit value does not match the requested input amount.',
              );
            }
            if (!isNativeOrigin && txValue !== 0n) {
              throw new ApiError(
                502,
                'BRIDGE_INVALID_STEP',
                'ERC-20 bridge deposit unexpectedly requested native value.',
              );
            }
          }
        }

        const timeEstimateRaw = Number(raw.details?.timeEstimate ?? 3);
        const timeEstimateSec =
          Number.isFinite(timeEstimateRaw) && timeEstimateRaw >= 0
            ? Math.min(3_600, Math.round(timeEstimateRaw))
            : 3;

        return BridgeQuoteResponseSchema.parse({
          requestId: extractRequestIdFromSteps(rawSteps),
          originChainId: body.originChainId,
          destinationChainId: ELYSIUM_MAINNET.id,
          originCurrency,
          destinationCurrency,
          amountIn: normalizeUintString(raw.details?.currencyIn?.amount, body.amount),
          amountInFormatted: asOptionalNumericString(raw.details?.currencyIn?.amountFormatted) ?? '0',
          amountInUsd: asOptionalNumericString(raw.details?.currencyIn?.amountUsd),
          amountOut: normalizeUintString(raw.details?.currencyOut?.amount, '0'),
          amountOutFormatted: asOptionalNumericString(raw.details?.currencyOut?.amountFormatted) ?? '0',
          amountOutMin: raw.details?.currencyOut?.minimumAmount
            ? normalizeUintString(raw.details.currencyOut.minimumAmount)
            : null,
          amountOutUsd: asOptionalNumericString(raw.details?.currencyOut?.amountUsd),
          gasFeeUsd: asOptionalNumericString(raw.fees?.gas?.amountUsd),
          relayerFeeUsd: asOptionalNumericString(raw.fees?.relayer?.amountUsd),
          priceImpactPct: asOptionalNumericString(raw.details?.totalImpact?.percent),
          timeEstimateSec,
          steps: normalizedSteps,
        });
      };

      const isPreviewQuote =
        user.toLowerCase() === BRIDGE_PREVIEW_QUOTE_ADDRESS.toLowerCase();
      const validated = isPreviewQuote
        ? await previewQuoteCache.getOrLoad(
            [
              body.originChainId,
              originCurrency,
              destinationCurrency,
              body.amount,
              body.slippageBps ?? '',
            ].join(':'),
            loadFreshQuote,
          )
        : await loadFreshQuote();

      reply.header('Cache-Control', 'no-store');
      return reply.code(200).send(validated);
    },
  );

  app.get(
    '/v1/bridge/status',
    { config: { rateLimit: { max: 60, timeWindow: 60_000 } } },
    async (request, reply) => {
      const query = BridgeStatusQuerySchema.parse(request.query);
      let res: Response;
      try {
        res = await fetchFn(
          `${RELAY_API_BASE}/intents/status/v3?requestId=${encodeURIComponent(query.requestId)}`,
          {
            method: 'GET',
            headers: buildRelayHeaders(),
            signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
          },
        );
      } catch {
        throw new ApiError(
          502,
          'BRIDGE_STATUS_UNAVAILABLE',
          'Unable to fetch bridge status right now.',
        );
      }

      if (!res.ok) {
        throw new ApiError(
          res.status === 429 ? 429 : 502,
          res.status === 429 ? 'BRIDGE_RATE_LIMITED' : 'BRIDGE_STATUS_FAILED',
          res.status === 429
            ? 'Bridge status checks are temporarily busy. Retrying shortly.'
            : 'Unable to read bridge delivery status.',
        );
      }

      let raw: {
        readonly status?: unknown;
        readonly inTxHashes?: unknown;
        readonly txHashes?: unknown;
        readonly originChainId?: unknown;
        readonly destinationChainId?: unknown;
        readonly details?: unknown;
        readonly revertReason?: unknown;
      };
      try {
        raw = (await res.json()) as typeof raw;
      } catch {
        throw new ApiError(
          502,
          'BRIDGE_INVALID_RESPONSE',
          'Bridge status provider returned malformed JSON.',
        );
      }

      const rawStatus = typeof raw.status === 'string' ? raw.status.toLowerCase() : 'waiting';
      const allowedStatuses = new Set([
        'waiting',
        'pending',
        'submitted',
        'success',
        'delayed',
        'refund',
        'failure',
      ]);
      const normalizedStatus = allowedStatuses.has(rawStatus)
        ? (rawStatus as
            | 'waiting'
            | 'pending'
            | 'submitted'
            | 'success'
            | 'delayed'
            | 'refund'
            | 'failure')
        : 'pending';

      const detailText =
        typeof raw.revertReason === 'string' && raw.revertReason.trim().length > 0
          ? raw.revertReason.trim().slice(0, 280)
          : typeof raw.details === 'string' && raw.details.trim().length > 0
            ? raw.details.trim().slice(0, 280)
            : null;

      const payload = BridgeStatusResponseSchema.parse({
        requestId: query.requestId,
        status: normalizedStatus,
        inTxHashes: Array.isArray(raw.inTxHashes)
          ? raw.inTxHashes.filter((h): h is string => typeof h === 'string')
          : [],
        txHashes: Array.isArray(raw.txHashes)
          ? raw.txHashes.filter((h): h is string => typeof h === 'string')
          : [],
        originChainId: typeof raw.originChainId === 'number' ? raw.originChainId : null,
        destinationChainId: typeof raw.destinationChainId === 'number' ? raw.destinationChainId : null,
        details: detailText,
      });

      reply.header('Cache-Control', 'no-store');
      return reply.code(200).send(payload);
    },
  );
}
