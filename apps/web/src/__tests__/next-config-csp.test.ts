import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildContentSecurityPolicy } from '@/lib/csp';
import { middleware } from '@/middleware';

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const ORIGINAL_API_URL = process.env.NEXT_PUBLIC_API_URL;
const ORIGINAL_WS_URL = process.env.NEXT_PUBLIC_WS_URL;
const ORIGINAL_RPC_URL = process.env.NEXT_PUBLIC_RPC_URL;

describe('Nonce-based Content-Security-Policy & security headers (audit M11)', () => {
  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = ORIGINAL_NODE_ENV;
    if (ORIGINAL_API_URL === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = ORIGINAL_API_URL;
    if (ORIGINAL_WS_URL === undefined) delete process.env.NEXT_PUBLIC_WS_URL;
    else process.env.NEXT_PUBLIC_WS_URL = ORIGINAL_WS_URL;
    if (ORIGINAL_RPC_URL === undefined) delete process.env.NEXT_PUBLIC_RPC_URL;
    else process.env.NEXT_PUBLIC_RPC_URL = ORIGINAL_RPC_URL;
    vi.resetModules();
  });

  it('builds strict production CSP with nonce + strict-dynamic, no unsafe-inline/unsafe-eval in script-src, and narrowed connect-src', () => {
    const csp = buildContentSecurityPolicy({
      nonce: 'abc123Nonce==',
      isProduction: true,
      apiUrl: 'https://api.pourmarkets.xyz',
      rpcUrl: 'https://custom-rpc.elysium.example/v1',
    });

    expect(csp).toContain("script-src 'self' 'nonce-abc123Nonce==' 'strict-dynamic';");
    const scriptDirective = csp.split('; ').find((d) => d.startsWith('script-src')) ?? '';
    expect(scriptDirective).not.toContain("'unsafe-inline'");
    expect(scriptDirective).not.toContain("'unsafe-eval'");

    const connectDirective = csp.split('; ').find((d) => d.startsWith('connect-src')) ?? '';
    expect(connectDirective).toContain("'self'");
    expect(connectDirective).toContain('https://rpc.elysium.kinetiq.xyz');
    expect(connectDirective).toContain('https://testnet-rpc.elysium.kinetiq.xyz');
    expect(connectDirective).toContain('https://mainnet.base.org');
    expect(connectDirective).toContain('https://arb1.arbitrum.io');
    expect(connectDirective).toContain('https://ethereum.reth.rs');
    expect(connectDirective).toContain('https://rpc.hyperliquid.xyz');
    expect(connectDirective).toContain('https://mainnet.optimism.io');
    expect(connectDirective).toContain('https://56.rpc.thirdweb.com');
    expect(connectDirective).toContain('https://polygon.drpc.org');
    expect(connectDirective).toContain('https://api.pourmarkets.xyz');
    expect(connectDirective).toContain('wss://api.pourmarkets.xyz');
    expect(connectDirective).toContain('https://custom-rpc.elysium.example');
    expect(connectDirective).not.toMatch(/\bhttps:(?:\s|$)/);
    expect(connectDirective).not.toMatch(/\bwss:(?:\s|$)/);
    expect(connectDirective).not.toContain('http://127.0.0.1:*');
  });

  it('allows loopback connections and dev evaluation outside production', () => {
    const csp = buildContentSecurityPolicy({
      nonce: 'devNonce==',
      isProduction: false,
      apiUrl: 'http://127.0.0.1:4000',
    });
    expect(csp).toContain("script-src 'self' 'nonce-devNonce==' 'unsafe-inline' 'unsafe-eval';");
    expect(csp).toContain('http://127.0.0.1:*');
    expect(csp).toContain('ws://127.0.0.1:*');
  });

  it('generates a fresh cryptographic nonce per request in middleware and sets response CSP', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    process.env.NEXT_PUBLIC_API_URL = 'https://api.pourmarkets.xyz';
    delete process.env.NEXT_PUBLIC_WS_URL;
    delete process.env.NEXT_PUBLIC_RPC_URL;

    const req1 = new NextRequest('https://pourmarkets.xyz/');
    const req2 = new NextRequest('https://pourmarkets.xyz/fees');
    const res1 = middleware(req1);
    const res2 = middleware(req2);

    const csp1 = res1.headers.get('Content-Security-Policy') ?? '';
    const csp2 = res2.headers.get('Content-Security-Policy') ?? '';
    const nonceMatch1 = csp1.match(/'nonce-([^']+)'/);
    const nonceMatch2 = csp2.match(/'nonce-([^']+)'/);

    expect(nonceMatch1?.[1]).toBeTruthy();
    expect(nonceMatch2?.[1]).toBeTruthy();
    expect(nonceMatch1?.[1]).not.toBe(nonceMatch2?.[1]);
    expect(csp1).toContain("'strict-dynamic'");
    expect(csp1).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp1).toContain('https://api.pourmarkets.xyz');
    expect(csp1).toContain('wss://api.pourmarkets.xyz');
  });

  it('keeps baseline non-CSP security headers in next.config.ts without a duplicate static CSP', async () => {
    vi.resetModules();
    const mod = await import('../../next.config');
    const rules = await mod.default.headers?.();
    const rootRule = rules?.find((r) => r.source === '/(.*)');
    const keys = (rootRule?.headers ?? []).map((h) => h.key);

    expect(keys).toContain('X-Content-Type-Options');
    expect(keys).toContain('X-Frame-Options');
    expect(keys).toContain('Strict-Transport-Security');
    expect(keys).not.toContain('Content-Security-Policy');
  });
});
