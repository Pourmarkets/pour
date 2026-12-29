import {
  BRIDGE_SOURCE_CHAINS,
  type BridgeQuoteRequest,
  type BridgeQuoteResponse,
  BridgeQuoteResponseSchema,
  type BridgeStatusResponse,
  BridgeStatusResponseSchema,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
} from '@pour/shared';
import { ApiClientError, type ApiClientOptions } from './api';
import { getWebConfig } from './config';
import { ApiErrorPayloadSchema } from './schemas';
import { isUserRejectedError } from './walletError';

const BRIDGE_TIMEOUT_MS = 12_000;

function resolveBridgeApiBase(options?: ApiClientOptions): string {
  const raw = options?.apiUrl !== undefined ? options.apiUrl : getWebConfig().apiUrl;
  if (!raw) {
    throw new ApiClientError(503, 'API_UNAVAILABLE', 'Bridge service is unavailable right now.');
  }
  return raw.replace(/\/+$/, '');
}

/** Requests a validated cross-chain Relay bridge quote via Pour's server-side `/v1/bridge/quote` proxy. */
export async function requestBridgeQuote(
  body: BridgeQuoteRequest,
  options?: ApiClientOptions,
): Promise<BridgeQuoteResponse> {
  const baseUrl = resolveBridgeApiBase(options);
  const fetchFn: typeof fetch = (input, init) => (options?.fetchImpl ?? fetch)(input, init);

  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}/v1/bridge/quote`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(BRIDGE_TIMEOUT_MS),
    });
  } catch {
    throw new ApiClientError(503, 'NETWORK_ERROR', 'Unable to reach bridge quote service.');
  }

  if (!res.ok) {
    try {
      const json: unknown = await res.json();
      const parsedErr = ApiErrorPayloadSchema.safeParse(json);
      if (parsedErr.success) {
        throw new ApiClientError(res.status, parsedErr.data.error.code, parsedErr.data.error.message);
      }
    } catch (err) {
      if (err instanceof ApiClientError) throw err;
    }
    throw new ApiClientError(
      res.status,
      `HTTP_${res.status}`,
      res.status === 429
        ? 'Bridge quotes are temporarily busy. Wait a few seconds and try again.'
        : 'Unable to fetch a bridge quote for this amount.',
    );
  }

  const json: unknown = await res.json();
  const parsed = BridgeQuoteResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new ApiClientError(502, 'INVALID_API_RESPONSE', 'Malformed bridge quote response.');
  }
  return parsed.data;
}

/** Polls live cross-chain bridge delivery status via Pour's `/v1/bridge/status` proxy. */
export async function fetchBridgeStatus(
  requestId: string,
  options?: ApiClientOptions,
): Promise<BridgeStatusResponse> {
  const baseUrl = resolveBridgeApiBase(options);
  const fetchFn: typeof fetch = (input, init) => (options?.fetchImpl ?? fetch)(input, init);

  let res: Response;
  try {
    res = await fetchFn(
      `${baseUrl}/v1/bridge/status?requestId=${encodeURIComponent(requestId)}`,
      {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(BRIDGE_TIMEOUT_MS),
      },
    );
  } catch {
    throw new ApiClientError(503, 'NETWORK_ERROR', 'Unable to check bridge delivery status.');
  }

  if (!res.ok) {
    throw new ApiClientError(res.status, `HTTP_${res.status}`, 'Unable to read bridge status.');
  }

  const json: unknown = await res.json();
  const parsed = BridgeStatusResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new ApiClientError(502, 'INVALID_API_RESPONSE', 'Malformed bridge status response.');
  }
  return parsed.data;
}

interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

interface AddEthereumChainParameter {
  readonly chainId: string;
  readonly chainName: string;
  readonly nativeCurrency: { readonly name: string; readonly symbol: string; readonly decimals: number };
  readonly rpcUrls: readonly string[];
  readonly blockExplorerUrls: readonly string[];
}

function buildAddChainParams(chainId: number): AddEthereumChainParameter | null {
  if (chainId === ELYSIUM_MAINNET.id) {
    return {
      chainId: `0x${ELYSIUM_MAINNET.id.toString(16)}`,
      chainName: ELYSIUM_MAINNET.name,
      nativeCurrency: ELYSIUM_MAINNET.nativeCurrency,
      rpcUrls: [...ELYSIUM_MAINNET.rpcUrls.default.http],
      blockExplorerUrls: [ELYSIUM_MAINNET.blockExplorers!.default.url],
    };
  }
  if (chainId === ELYSIUM_TESTNET.id) {
    return {
      chainId: `0x${ELYSIUM_TESTNET.id.toString(16)}`,
      chainName: ELYSIUM_TESTNET.name,
      nativeCurrency: ELYSIUM_TESTNET.nativeCurrency,
      rpcUrls: [...ELYSIUM_TESTNET.rpcUrls.default.http],
      blockExplorerUrls: [ELYSIUM_TESTNET.blockExplorers!.default.url],
    };
  }
  const source = BRIDGE_SOURCE_CHAINS.find((c) => c.id === chainId);
  if (!source) return null;
  return {
    chainId: `0x${source.id.toString(16)}`,
    chainName: source.name,
    nativeCurrency: { name: source.nativeSymbol, symbol: source.nativeSymbol, decimals: 18 },
    rpcUrls: [source.rpcUrl],
    blockExplorerUrls: [source.explorerUrl],
  };
}

/** Switches the user's connected wallet to any supported bridge source chain or Elysium (auto-adding missing chains). */
export async function switchOrAddBridgeChain(params: {
  readonly chainId: number;
  readonly switchChainAsync: (args: { chainId: number }) => Promise<unknown>;
  readonly activeConnector?: { getProvider?: () => Promise<unknown> } | null;
}): Promise<string | null> {
  try {
    await params.switchChainAsync({ chainId: params.chainId });
    return null;
  } catch (err) {
    if (isUserRejectedError(err)) {
      return 'Network switch cancelled in your wallet.';
    }
    const addCfg = buildAddChainParams(params.chainId);
    if (addCfg) {
      try {
        const provider = (
          params.activeConnector?.getProvider
            ? await params.activeConnector.getProvider()
            : typeof window !== 'undefined'
              ? (window as Window & { ethereum?: unknown }).ethereum
              : undefined
        ) as Eip1193Provider | undefined;
        if (provider && typeof provider.request === 'function') {
          await provider.request({
            method: 'wallet_addEthereumChain',
            params: [addCfg],
          });
          return null;
        }
      } catch (addErr) {
        if (isUserRejectedError(addErr)) {
          return 'Network switch cancelled in your wallet.';
        }
      }
    }
    return `Switch your wallet to chain ${params.chainId} to continue.`;
  }
}
