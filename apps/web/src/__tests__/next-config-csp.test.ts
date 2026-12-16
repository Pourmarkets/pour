import { afterEach, describe, expect, it, vi } from 'vitest';

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

async function loadCspForEnv(nodeEnv: string): Promise<string> {
  vi.resetModules();
  (process.env as Record<string, string | undefined>).NODE_ENV = nodeEnv;
  const mod = await import('../../next.config');
  const nextConfig = mod.default;
  const rules = await nextConfig.headers?.();
  const rootRule = rules?.find((r) => r.source === '/(.*)');
  const cspHeader = rootRule?.headers.find((h) => h.key === 'Content-Security-Policy');
  return cspHeader?.value ?? '';
}

describe('Next.js Content-Security-Policy headers', () => {
  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = ORIGINAL_NODE_ENV;
    vi.resetModules();
  });

  it('keeps strict production CSP without unsafe-eval or loopback http origins', async () => {
    const csp = await loadCspForEnv('production');
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("connect-src 'self' https: wss:;");
    expect(csp).not.toContain('http://127.0.0.1:*');
  });

  it('allows loopback HTTP API/RPC connections and dev script evaluation outside production', async () => {
    const csp = await loadCspForEnv('development');
    expect(csp).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
    expect(csp).toContain("connect-src 'self' http://127.0.0.1:* http://localhost:* https: wss: ws:");
  });
});
