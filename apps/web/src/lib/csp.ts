import { ELYSIUM_MAINNET, ELYSIUM_TESTNET, HYPER_EVM_MAINNET } from '@pour/shared';

/** Explicit HTTPS RPC origins for supported cross-chain bridge source networks (kept static to avoid Edge bundle bloat). */
const BRIDGE_SOURCE_RPC_ORIGINS = [
  'https://mainnet.base.org',
  'https://arb1.arbitrum.io',
  'https://ethereum.reth.rs',
  HYPER_EVM_MAINNET.rpcUrls.default.http[0],
  'https://mainnet.optimism.io',
  'https://56.rpc.thirdweb.com',
  'https://polygon.drpc.org',
] as const;

export const CSP_NONCE_HEADER = 'x-nonce';

export interface BuildCspOptions {
  readonly nonce: string;
  readonly isProduction: boolean;
  readonly apiUrl?: string | null;
  readonly wsUrl?: string | null;
  readonly rpcUrl?: string | null;
}

function parseOrigin(raw: string | null | undefined, allowedProtocols: readonly string[]): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (!allowedProtocols.includes(parsed.protocol)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function deriveWsOriginFromHttp(httpOrigin: string): string | null {
  try {
    const parsed = new URL(httpOrigin);
    if (parsed.protocol === 'https:') {
      return `wss://${parsed.host}`;
    }
    if (parsed.protocol === 'http:') {
      return `ws://${parsed.host}`;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Builds the per-request Content-Security-Policy header.
 *
 * Production uses `'self' 'nonce-<nonce>' 'strict-dynamic'` with zero `'unsafe-inline'` or `'unsafe-eval'`
 * in `script-src`, and narrows `connect-src` exclusively to `'self'`, Elysium RPCs, and the configured API/WS origins
 * (injected browser wallets communicate via EIP-1193/EIP-6963 without remote relay hosts).
 */
export function buildContentSecurityPolicy(options: BuildCspOptions): string {
  const { nonce, isProduction, apiUrl, wsUrl, rpcUrl } = options;

  const connectSources: string[] = ["'self'"];
  const addConnect = (origin: string | null) => {
    if (origin && !connectSources.includes(origin)) {
      connectSources.push(origin);
    }
  };

  const httpProtocols = isProduction ? ['https:'] : ['https:', 'http:'];
  const wsProtocols = isProduction ? ['wss:'] : ['wss:', 'ws:'];

  // Canonical Elysium mainnet, testnet, and bridge source-chain RPC origins.
  addConnect(parseOrigin(ELYSIUM_MAINNET.rpcUrls.default.http[0], ['https:']));
  addConnect(parseOrigin(ELYSIUM_TESTNET.rpcUrls.default.http[0], ['https:']));
  for (const bridgeRpc of BRIDGE_SOURCE_RPC_ORIGINS) {
    addConnect(parseOrigin(bridgeRpc, ['https:']));
  }

  // Optional explicit RPC, API, and WebSocket origins from environment.
  addConnect(parseOrigin(rpcUrl, httpProtocols));

  const parsedApiOrigin = parseOrigin(apiUrl, httpProtocols);
  addConnect(parsedApiOrigin);
  if (parsedApiOrigin) {
    addConnect(deriveWsOriginFromHttp(parsedApiOrigin));
  }
  addConnect(parseOrigin(wsUrl, wsProtocols));

  if (!isProduction) {
    for (const devOrigin of [
      'http://127.0.0.1:*',
      'http://localhost:*',
      'ws://127.0.0.1:*',
      'ws://localhost:*',
    ]) {
      addConnect(devOrigin);
    }
  }

  const scriptSrc = isProduction
    ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`
    : `script-src 'self' 'nonce-${nonce}' 'unsafe-inline' 'unsafe-eval'`;

  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: blob: data:",
    "font-src 'self'",
    `connect-src ${connectSources.join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
