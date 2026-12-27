import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import * as schema from '@pour/indexer/schema';
import {
  CTO_MIN_APPLICANT_BALANCE_WEI,
  CTO_MIN_TOKEN_AGE_SECONDS,
  CtoApplicationPageSchema,
  CtoApplicationSchema,
  TokenSummarySchema,
  buildCtoApplicationMessage,
  buildCtoReviewMessage,
  computeCtoApplicationHash,
  computeCtoNoteHash,
  normalizeCtoApplicationInput,
} from '@pour/shared';
import { type PgliteQueryResultHKT, drizzle } from 'drizzle-orm/pglite';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../app.js';
import { loadApiConfig } from '../config.js';
import { buildImageUploadMessage } from '../images.js';
import {
  type CtoApplicationChainCheck,
  type CtoOnChainReader,
  createViemCtoOnChainReader,
} from '../routes/cto.js';
import { InMemoryApiRepository, PostgresApiRepository } from '../store.js';

const require = createRequire(import.meta.url);
const { pushSchema } = require('drizzle-kit/api') as typeof import('drizzle-kit/api');

const CREATOR = privateKeyToAccount(
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
);
const APPLICANT = privateKeyToAccount(
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
);
const GOVERNANCE = privateKeyToAccount(
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
);
const OTHER_WALLET = privateKeyToAccount(
  '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
);

const TOKEN_MODE4 = getAddress('0x100000000000000000000000000000000000901d');
const TOKEN_MODE0 = getAddress('0x200000000000000000000000000000000000901d');
const TOKEN_MODE5 = getAddress('0x300000000000000000000000000000000000901d');
const TOKEN_YOUNG = getAddress('0x400000000000000000000000000000000000901d');
const LAUNCH_HOOK = getAddress('0x5555555555555555555555555555555555555555');

const CHAIN_ID = 99901;
const BASE_NOW = 1_800_000_000;
const OLD_LAUNCH = BASE_NOW - CTO_MIN_TOKEN_AGE_SECONDS - 60;

const VALID_REASON =
  'The original creator has been inactive for weeks and our community team has a funded roadmap ready to execute.';
const VALID_PROOF = 'https://x.com/pourcommunity/status/1234567890';
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function b32(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

function makeChainReader(
  overrides: Partial<CtoApplicationChainCheck> = {},
  governance: Address = GOVERNANCE.address,
): CtoOnChainReader {
  return {
    checkApplicationEligibility: vi.fn(() =>
      Promise.resolve({
        applicantBalanceWei: CTO_MIN_APPLICANT_BALANCE_WEI,
        creatorBalanceWei: 0n,
        pendingProposalActive: false,
        vetoCooldownUntil: 0,
        ...overrides,
      }),
    ),
    getHookGovernance: vi.fn(() => Promise.resolve(governance)),
  };
}

function makeTestApp(options?: {
  now?: () => number;
  reader?: CtoOnChainReader | null;
}) {
  const nowFn = options?.now ?? (() => BASE_NOW);
  const repo = new InMemoryApiRepository({ now: nowFn });
  repo.seedToken({
    address: TOKEN_MODE4,
    poolId: b32(1),
    name: 'Mode Four',
    symbol: 'MOD4',
    creator: CREATOR.address,
    vaultMode: 4,
    launchedAt: OLD_LAUNCH,
  });
  repo.seedToken({
    address: TOKEN_MODE0,
    poolId: b32(2),
    name: 'Mode Zero',
    symbol: 'MOD0',
    creator: CREATOR.address,
    vaultMode: 0,
    launchedAt: OLD_LAUNCH,
  });
  repo.seedToken({
    address: TOKEN_MODE5,
    poolId: b32(3),
    name: 'Mode Five',
    symbol: 'MOD5',
    creator: CREATOR.address,
    vaultMode: 5,
    launchedAt: OLD_LAUNCH,
  });
  repo.seedToken({
    address: TOKEN_YOUNG,
    poolId: b32(4),
    name: 'Young Token',
    symbol: 'YNG',
    creator: CREATOR.address,
    vaultMode: 0,
    launchedAt: BASE_NOW - CTO_MIN_TOKEN_AGE_SECONDS + 1,
  });

  const config = loadApiConfig({
    NODE_ENV: 'test',
    CHAIN_ID: String(CHAIN_ID),
    DATABASE_URL: 'postgres://localhost:5432/pour_test',
  });
  const ctoOnChainReader = options?.reader === undefined ? makeChainReader() : options.reader;
  const built = buildApiApp({
    config,
    repo,
    ctoOnChainReader,
    now: nowFn,
  });
  return { app: built.app, repo, reader: ctoOnChainReader };
}

async function signApplicationBody(params: {
  signer: typeof APPLICANT;
  tokenAddress: Address;
  applicant: Address;
  vaultMode: number;
  body: {
    reason: string;
    proofUrl: string;
    xUrl?: string | null;
    websiteUrl?: string | null;
    telegramUrl?: string | null;
    proposedTeamSplits?: Array<{ account: string; bps: number }>;
  };
  timestamp: number;
}) {
  const normalized = normalizeCtoApplicationInput(params.body, params.vaultMode);
  const payloadHash = computeCtoApplicationHash(normalized);
  const signature = await params.signer.signMessage({
    message: buildCtoApplicationMessage({
      chainId: CHAIN_ID,
      tokenAddress: params.tokenAddress,
      applicant: params.applicant,
      payloadHash,
      timestamp: params.timestamp,
    }),
  });
  return {
    payload: {
      tokenAddress: params.tokenAddress,
      applicant: params.applicant,
      ...params.body,
    },
    headers: {
      'content-type': 'application/json',
      'x-pour-signature': signature,
      'x-pour-timestamp': String(params.timestamp),
    },
  };
}

async function signRejectBody(params: {
  signer: typeof GOVERNANCE;
  applicationId: string;
  reviewNote?: string;
  timestamp: number;
}) {
  const note = (params.reviewNote ?? '').trim();
  const signature = await params.signer.signMessage({
    message: buildCtoReviewMessage({
      chainId: CHAIN_ID,
      applicationId: params.applicationId,
      action: 'reject',
      noteHash: computeCtoNoteHash(note),
      timestamp: params.timestamp,
    }),
  });
  return {
    payload: params.reviewNote !== undefined ? { reviewNote: params.reviewNote } : {},
    headers: {
      'content-type': 'application/json',
      'x-pour-signature': signature,
      'x-pour-timestamp': String(params.timestamp),
    },
  };
}

describe('CTO API routes (/v1/cto/applications)', () => {
  it('accepts valid Mode 4 application even when creator holds 0% supply', async () => {
    const reader = makeChainReader({
      applicantBalanceWei: CTO_MIN_APPLICANT_BALANCE_WEI,
      creatorBalanceWei: 0n,
    });
    const { app } = makeTestApp({ reader });

    const req = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_MODE4,
      applicant: APPLICANT.address,
      vaultMode: 4,
      timestamp: BASE_NOW,
      body: {
        reason: VALID_REASON,
        proofUrl: VALID_PROOF,
        xUrl: '@pour_cto_lead',
        websiteUrl: 'pourmarkets.xyz',
        telegramUrl: '@pour_cto',
        proposedTeamSplits: [
          { account: APPLICANT.address.toLowerCase(), bps: 6000 },
          { account: OTHER_WALLET.address, bps: 4000 },
        ],
      },
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: req.headers,
      payload: req.payload,
    });

    expect(res.statusCode).toBe(201);
    const body = res.json<{ application: unknown }>();
    const parsed = CtoApplicationSchema.parse(body.application);
    expect(parsed.status).toBe('pending');
    expect(parsed.tokenAddress).toBe(TOKEN_MODE4);
    expect(parsed.applicant).toBe(APPLICANT.address);
    expect(parsed.creatorBalanceWei).toBe('0');
    expect(parsed.creatorBalancePct).toBe('0.00%');
    expect(parsed.applicantBalanceWei).toBe(CTO_MIN_APPLICANT_BALANCE_WEI.toString());
    expect(parsed.applicantBalancePct).toBe('0.10%');
    expect(parsed.xUrl).toBe('https://x.com/pour_cto_lead');
    expect(parsed.websiteUrl).toBe('https://pourmarkets.xyz/');
    expect(parsed.telegramUrl).toBe('https://t.me/pour_cto');
    expect(parsed.proposedSplits).toEqual([
      { account: APPLICANT.address, bps: 6000 },
      { account: OTHER_WALLET.address, bps: 4000 },
    ]);
    await app.close();
  });

  it('accepts valid Mode 0 application without splits and records non-zero creator balance pct', async () => {
    const reader = makeChainReader({
      applicantBalanceWei: 25_500_000n * 10n ** 18n,
      creatorBalanceWei: 52_500_000n * 10n ** 18n,
    });
    const { app } = makeTestApp({ reader });

    const req = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_MODE0,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: BASE_NOW,
      body: {
        reason: VALID_REASON,
        proofUrl: VALID_PROOF,
        telegramUrl: 'https://t.me/pour_mode0',
      },
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: req.headers,
      payload: req.payload,
    });

    expect(res.statusCode).toBe(201);
    const parsed = CtoApplicationSchema.parse(res.json<{ application: unknown }>().application);
    expect(parsed.proposedSplits).toEqual([]);
    expect(parsed.creatorBalancePct).toBe('5.25%');
    expect(parsed.applicantBalancePct).toBe('2.55%');
    await app.close();
  });

  it('rejects insufficient stake, token age < 7d, vaultMode 5, creator self-application, and invalid payloads', async () => {
    // 1. Insufficient stake (< 0.10%)
    const lowStakeApp = makeTestApp({
      reader: makeChainReader({ applicantBalanceWei: CTO_MIN_APPLICANT_BALANCE_WEI - 1n }),
    });
    const lowStakeReq = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_MODE0,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: BASE_NOW,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@community' },
    });
    const lowStakeRes = await lowStakeApp.app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: lowStakeReq.headers,
      payload: lowStakeReq.payload,
    });
    expect(lowStakeRes.statusCode).toBe(400);
    expect(lowStakeRes.json().error.code).toBe('INSUFFICIENT_STAKE');
    await lowStakeApp.app.close();

    // 2. Token younger than 7 days
    const { app } = makeTestApp();
    const youngReq = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_YOUNG,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: BASE_NOW,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@community' },
    });
    const youngRes = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: youngReq.headers,
      payload: youngReq.payload,
    });
    expect(youngRes.statusCode).toBe(400);
    expect(youngRes.json().error.code).toBe('CTO_TOO_EARLY');

    // 3. vaultMode === 5
    const mode5Res = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: {
        'content-type': 'application/json',
        'x-pour-signature': '0x' + '11'.repeat(65),
        'x-pour-timestamp': String(BASE_NOW),
      },
      payload: {
        tokenAddress: TOKEN_MODE5,
        applicant: APPLICANT.address,
        reason: VALID_REASON,
        proofUrl: VALID_PROOF,
        xUrl: '@community',
      },
    });
    expect(mode5Res.statusCode).toBe(400);
    expect(mode5Res.json().error.code).toBe('INVALID_VAULT_MODE');

    // 4. applicant === token.creator
    const creatorReq = await signApplicationBody({
      signer: CREATOR,
      tokenAddress: TOKEN_MODE0,
      applicant: CREATOR.address,
      vaultMode: 0,
      timestamp: BASE_NOW,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@creator' },
    });
    const creatorRes = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: creatorReq.headers,
      payload: creatorReq.payload,
    });
    expect(creatorRes.statusCode).toBe(400);
    expect(creatorRes.json().error.code).toBe('CREATOR_CANNOT_APPLY');

    // 5. Invalid application payload (missing socials / bad splits)
    const badPayloadRes = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: {
        'content-type': 'application/json',
        'x-pour-signature': '0x' + '11'.repeat(65),
        'x-pour-timestamp': String(BASE_NOW),
      },
      payload: {
        tokenAddress: TOKEN_MODE0,
        applicant: APPLICANT.address,
        reason: VALID_REASON,
        proofUrl: VALID_PROOF,
      },
    });
    expect(badPayloadRes.statusCode).toBe(400);
    expect(badPayloadRes.json().error.code).toBe('INVALID_CTO_APPLICATION');

    await app.close();
  });

  it('rejects active on-chain proposal (409), active veto cooldown (409), and duplicate active application (409)', async () => {
    // Active on-chain proposal
    const pendingApp = makeTestApp({
      reader: makeChainReader({ pendingProposalActive: true }),
    });
    const req1 = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_MODE0,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: BASE_NOW,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@community' },
    });
    const pendingRes = await pendingApp.app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: req1.headers,
      payload: req1.payload,
    });
    expect(pendingRes.statusCode).toBe(409);
    expect(pendingRes.json().error.code).toBe('CTO_ALREADY_PENDING');
    await pendingApp.app.close();

    // Active veto cooldown
    const cooldownApp = makeTestApp({
      reader: makeChainReader({ vetoCooldownUntil: BASE_NOW + 3600 }),
    });
    const cooldownRes = await cooldownApp.app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: req1.headers,
      payload: req1.payload,
    });
    expect(cooldownRes.statusCode).toBe(409);
    expect(cooldownRes.json().error.code).toBe('CTO_VETO_COOLDOWN_ACTIVE');
    await cooldownApp.app.close();

    // Duplicate pending application
    const dupApp = makeTestApp();
    const first = await dupApp.app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: req1.headers,
      payload: req1.payload,
    });
    expect(first.statusCode).toBe(201);
    const second = await dupApp.app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: req1.headers,
      payload: req1.payload,
    });
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('DUPLICATE_APPLICATION');

    // Also blocks when existing row has status === 'proposed'
    const firstId = first.json<{ application: { id: string } }>().application.id;
    const stored = dupApp.repo.ctoApplicationsMap.get(firstId)!;
    dupApp.repo.ctoApplicationsMap.set(firstId, { ...stored, status: 'proposed' });
    const third = await dupApp.app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: req1.headers,
      payload: req1.payload,
    });
    expect(third.statusCode).toBe(409);
    expect(third.json().error.code).toBe('DUPLICATE_APPLICATION');
    await dupApp.app.close();
  });

  it('rejects expired, missing, malformed, and wrong-wallet EIP-191 signatures', async () => {
    const { app } = makeTestApp();

    const validReq = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_MODE0,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: BASE_NOW,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@community' },
    });

    // Missing headers
    const missingRes = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      payload: validReq.payload,
    });
    expect(missingRes.statusCode).toBe(401);

    // Expired (>300s)
    const staleReq = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_MODE0,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: BASE_NOW - 301,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@community' },
    });
    const staleRes = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: staleReq.headers,
      payload: staleReq.payload,
    });
    expect(staleRes.statusCode).toBe(401);

    // Malformed signature
    const malformedRes = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: {
        'content-type': 'application/json',
        'x-pour-signature': '0xdeadbeef',
        'x-pour-timestamp': String(BASE_NOW),
      },
      payload: validReq.payload,
    });
    expect(malformedRes.statusCode).toBe(401);

    // Wrong signer
    const wrongReq = await signApplicationBody({
      signer: OTHER_WALLET,
      tokenAddress: TOKEN_MODE0,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: BASE_NOW,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@community' },
    });
    const wrongRes = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: wrongReq.headers,
      payload: wrongReq.payload,
    });
    expect(wrongRes.statusCode).toBe(403);
    expect(wrongRes.json().error.code).toBe('INVALID_SIGNATURE');
    await app.close();
  });

  it('rate-limits POST /v1/cto/applications to 5 requests per 10 minutes per IP', async () => {
    const { app } = makeTestApp();
    for (let i = 0; i < 6; i += 1) {
      const req = await signApplicationBody({
        signer: APPLICANT,
        tokenAddress: TOKEN_MODE0,
        applicant: APPLICANT.address,
        vaultMode: 0,
        timestamp: BASE_NOW,
        body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@community' },
      });
      const res = await app.inject({
        method: 'POST',
        url: '/v1/cto/applications',
        headers: req.headers,
        payload: req.payload,
      });
      if (i < 5) {
        expect(res.statusCode).not.toBe(429);
      } else {
        expect(res.statusCode).toBe(429);
      }
    }
    await app.close();
  });

  it('filters GET /v1/cto/applications by token, status, and applicant with cursor pagination', async () => {
    let now = BASE_NOW;
    const { app, repo } = makeTestApp({ now: () => now });

    // Submit 3 applications across tokens and applicants
    const req1 = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_MODE0,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: now,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@app1' },
    });
    const r1 = await app.inject({ method: 'POST', url: '/v1/cto/applications', headers: req1.headers, payload: req1.payload });
    expect(r1.statusCode).toBe(201);
    const id1 = r1.json<{ application: { id: string } }>().application.id;

    now += 10;
    const req2 = await signApplicationBody({
      signer: OTHER_WALLET,
      tokenAddress: TOKEN_MODE0,
      applicant: OTHER_WALLET.address,
      vaultMode: 0,
      timestamp: now,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@app2' },
    });
    const r2 = await app.inject({ method: 'POST', url: '/v1/cto/applications', headers: req2.headers, payload: req2.payload });
    expect(r2.statusCode).toBe(201);
    const id2 = r2.json<{ application: { id: string } }>().application.id;

    now += 10;
    const req3 = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_MODE4,
      applicant: APPLICANT.address,
      vaultMode: 4,
      timestamp: now,
      body: {
        reason: VALID_REASON,
        proofUrl: VALID_PROOF,
        xUrl: '@app3',
        proposedTeamSplits: [{ account: APPLICANT.address, bps: 10_000 }],
      },
    });
    const r3 = await app.inject({ method: 'POST', url: '/v1/cto/applications', headers: req3.headers, payload: req3.payload });
    expect(r3.statusCode).toBe(201);
    const id3 = r3.json<{ application: { id: string } }>().application.id;

    // Mark id2 rejected directly for status filter check
    const row2 = repo.ctoApplicationsMap.get(id2)!;
    repo.ctoApplicationsMap.set(id2, { ...row2, status: 'rejected', reviewNote: 'Spam' });

    // Paginate limit=2 then cursor
    const p1 = await app.inject({ method: 'GET', url: '/v1/cto/applications?limit=2' });
    expect(p1.statusCode).toBe(200);
    const page1 = CtoApplicationPageSchema.parse(p1.json());
    expect(page1.items.map((i) => i.id)).toEqual([id3, id2]);
    expect(page1.nextCursor).not.toBeNull();

    const p2 = await app.inject({
      method: 'GET',
      url: `/v1/cto/applications?limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`,
    });
    expect(p2.statusCode).toBe(200);
    const page2 = CtoApplicationPageSchema.parse(p2.json());
    expect(page2.items.map((i) => i.id)).toEqual([id1]);
    expect(page2.nextCursor).toBeNull();

    // Filter by token (lowercase works)
    const byToken = await app.inject({
      method: 'GET',
      url: `/v1/cto/applications?token=${TOKEN_MODE0.toLowerCase()}`,
    });
    expect(CtoApplicationPageSchema.parse(byToken.json()).items.map((i) => i.id)).toEqual([id2, id1]);

    // Filter by status
    const byStatus = await app.inject({ method: 'GET', url: '/v1/cto/applications?status=rejected' });
    expect(CtoApplicationPageSchema.parse(byStatus.json()).items.map((i) => i.id)).toEqual([id2]);

    // Filter by applicant
    const byApplicant = await app.inject({
      method: 'GET',
      url: `/v1/cto/applications?applicant=${APPLICANT.address}`,
    });
    expect(CtoApplicationPageSchema.parse(byApplicant.json()).items.map((i) => i.id)).toEqual([id3, id1]);

    // Invalid query params return 400
    expect((await app.inject({ method: 'GET', url: '/v1/cto/applications?status=unknown' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/v1/cto/applications?token=0xbad' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/v1/cto/applications?limit=51' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/v1/cto/applications?cursor=bogus' })).statusCode).toBe(400);

    await app.close();
  });

  it('prevents concurrent duplicate active applications during the RPC check window (InMemory)', async () => {
    let release!: () => void;
    let resolveBoth!: () => void;
    let entered = 0;
    const bothEntered = new Promise<void>((resolve) => {
      resolveBoth = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reader: CtoOnChainReader = {
      checkApplicationEligibility: vi.fn(async () => {
        entered += 1;
        if (entered >= 2) resolveBoth();
        await gate;
        return {
          applicantBalanceWei: CTO_MIN_APPLICANT_BALANCE_WEI,
          creatorBalanceWei: 0n,
          pendingProposalActive: false,
          vetoCooldownUntil: 0,
        };
      }),
      getHookGovernance: vi.fn(() => Promise.resolve(GOVERNANCE.address)),
    };
    const { app, repo } = makeTestApp({ reader });
    const req = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_MODE0,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: BASE_NOW,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@community' },
    });

    const p1 = app.inject({ method: 'POST', url: '/v1/cto/applications', headers: req.headers, payload: req.payload });
    const p2 = app.inject({ method: 'POST', url: '/v1/cto/applications', headers: req.headers, payload: req.payload });
    await bothEntered;
    release();

    const [r1, r2] = await Promise.all([p1, p2]);
    const statuses = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
    const conflict = r1.statusCode === 409 ? r1 : r2;
    expect(conflict.json().error.code).toBe('DUPLICATE_APPLICATION');
    expect(repo.ctoApplicationsMap.size).toBe(1);
    await app.close();
  });

  it('allows governance wallet to reject pending application and blocks non-governance or non-pending', async () => {
    const { app } = makeTestApp();
    const createReq = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_MODE0,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: BASE_NOW,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@app' },
    });
    const created = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: createReq.headers,
      payload: createReq.payload,
    });
    const appId = created.json<{ application: { id: string } }>().application.id;

    // Missing app -> 404
    const missingSig = await signRejectBody({
      signer: GOVERNANCE,
      applicationId: 'non-existent-id',
      reviewNote: 'nope',
      timestamp: BASE_NOW,
    });
    const missingRes = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications/non-existent-id/reject',
      headers: missingSig.headers,
      payload: missingSig.payload,
    });
    expect(missingRes.statusCode).toBe(404);
    expect(missingRes.json().error.code).toBe('APPLICATION_NOT_FOUND');

    // Non-governance signer -> 403 UNAUTHORIZED_GOVERNANCE
    const nonGovSig = await signRejectBody({
      signer: OTHER_WALLET,
      applicationId: appId,
      reviewNote: 'Insufficient proof',
      timestamp: BASE_NOW,
    });
    const nonGovRes = await app.inject({
      method: 'POST',
      url: `/v1/cto/applications/${appId}/reject`,
      headers: nonGovSig.headers,
      payload: nonGovSig.payload,
    });
    expect(nonGovRes.statusCode).toBe(403);
    expect(nonGovRes.json().error.code).toBe('UNAUTHORIZED_GOVERNANCE');

    // Governance signer -> 200 rejected
    const govSig = await signRejectBody({
      signer: GOVERNANCE,
      applicationId: appId,
      reviewNote: '  Creator responded on X.  ',
      timestamp: BASE_NOW,
    });
    const okRes = await app.inject({
      method: 'POST',
      url: `/v1/cto/applications/${appId}/reject`,
      headers: govSig.headers,
      payload: govSig.payload,
    });
    expect(okRes.statusCode).toBe(200);
    const rejected = CtoApplicationSchema.parse(okRes.json<{ application: unknown }>().application);
    expect(rejected.status).toBe('rejected');
    expect(rejected.reviewNote).toBe('Creator responded on X.');

    // Rejecting again (non-pending) -> 409 APPLICATION_NOT_PENDING
    const againRes = await app.inject({
      method: 'POST',
      url: `/v1/cto/applications/${appId}/reject`,
      headers: govSig.headers,
      payload: govSig.payload,
    });
    expect(againRes.statusCode).toBe(409);
    expect(againRes.json().error.code).toBe('APPLICATION_NOT_PENDING');
    await app.close();
  });

  it('uses a single multicall in createViemCtoOnChainReader and reads governance()', async () => {
    const mockMulticall = vi.fn().mockResolvedValue([
      2_000_000n * 10n ** 18n,
      0n,
      [
        {
          proposedLead: APPLICANT.address,
          proposedAt: BASE_NOW - 100,
          executableAt: BASE_NOW + 172_700,
          active: true,
        },
        [{ account: APPLICANT.address, bps: 10_000 }],
        BASE_NOW + 500,
      ],
    ]);
    const mockReadContract = vi.fn().mockResolvedValue(GOVERNANCE.address.toLowerCase());

    const reader = createViemCtoOnChainReader(
      { multicall: mockMulticall, readContract: mockReadContract } as never,
      LAUNCH_HOOK,
    );

    const check = await reader.checkApplicationEligibility({
      tokenAddress: TOKEN_MODE4,
      applicant: APPLICANT.address,
      creator: CREATOR.address,
    });
    expect(mockMulticall).toHaveBeenCalledTimes(1);
    expect(mockMulticall.mock.calls[0]![0].allowFailure).toBe(false);
    expect(mockMulticall.mock.calls[0]![0].contracts).toHaveLength(3);
    expect(check).toEqual({
      applicantBalanceWei: 2_000_000n * 10n ** 18n,
      creatorBalanceWei: 0n,
      pendingProposalActive: true,
      vetoCooldownUntil: BASE_NOW + 500,
    });

    const gov = await reader.getHookGovernance();
    expect(mockReadContract).toHaveBeenCalledTimes(1);
    expect(gov).toBe(GOVERNANCE.address);
  });

  it('exposes pendingCto and ctoVetoCooldownUntil on /v1/tokens and /v1/tokens/:addr', async () => {
    const { app, repo } = makeTestApp();
    const tokenRow = repo.tokensMap.get(TOKEN_MODE4)!;
    repo.tokensMap.set(TOKEN_MODE4, {
      ...tokenRow,
      pendingCtoLead: APPLICANT.address,
      pendingCtoExecutableAt: BASE_NOW + 172_800,
      pendingCtoSplitsJson: JSON.stringify([{ account: APPLICANT.address.toLowerCase(), bps: 10_000 }]),
      ctoVetoCooldownUntil: BASE_NOW + 1_209_600,
    });

    const listRes = await app.inject({ method: 'GET', url: '/v1/tokens' });
    expect(listRes.statusCode).toBe(200);
    const items = listRes.json<{ items: unknown[] }>().items.map((item) => TokenSummarySchema.parse(item));
    const mode4Summary = items.find((i) => i.address === TOKEN_MODE4)!;
    expect(mode4Summary.pendingCto).toEqual({
      proposedLead: APPLICANT.address,
      executableAt: BASE_NOW + 172_800,
      proposedSplits: [{ account: APPLICANT.address, bps: 10_000 }],
    });
    expect(mode4Summary.ctoVetoCooldownUntil).toBe(BASE_NOW + 1_209_600);

    const mode0Summary = items.find((i) => i.address === TOKEN_MODE0)!;
    expect(mode0Summary.pendingCto).toBeNull();
    expect(mode0Summary.ctoVetoCooldownUntil).toBeNull();

    const detailRes = await app.inject({ method: 'GET', url: `/v1/tokens/${TOKEN_MODE4}` });
    expect(detailRes.statusCode).toBe(200);
    const detailToken = TokenSummarySchema.parse(detailRes.json<{ token: unknown }>().token);
    expect(detailToken.pendingCto).toEqual(mode4Summary.pendingCto);
    expect(detailToken.ctoVetoCooldownUntil).toBe(BASE_NOW + 1_209_600);
    await app.close();
  });

  it('authenticates new CTO lead and rejects previous creator on metadata and image PUT after tokens.creator updates', async () => {
    const { app, repo } = makeTestApp();
    // Simulate CtoTakeoverExecuted updating tokens.creator to APPLICANT
    const row = repo.tokensMap.get(TOKEN_MODE0)!;
    repo.tokensMap.set(TOKEN_MODE0, { ...row, creator: APPLICANT.address, isCto: true });

    const { createHash } = await import('node:crypto');
    const sha256 = createHash('sha256').update(VALID_PNG).digest('hex');
    const imgMsg = buildImageUploadMessage({
      chainId: CHAIN_ID,
      tokenAddress: TOKEN_MODE0,
      sha256,
      timestamp: BASE_NOW,
    });

    // Old creator rejected on image PUT
    const oldCreatorImg = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_MODE0}/image`,
      headers: {
        'content-type': 'image/png',
        'x-pour-signature': await CREATOR.signMessage({ message: imgMsg }),
        'x-pour-timestamp': String(BASE_NOW),
      },
      payload: VALID_PNG,
    });
    expect(oldCreatorImg.statusCode).toBe(403);

    // New CTO lead succeeds on image PUT
    const newLeadImg = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_MODE0}/image`,
      headers: {
        'content-type': 'image/png',
        'x-pour-signature': await APPLICANT.signMessage({ message: imgMsg }),
        'x-pour-timestamp': String(BASE_NOW),
      },
      payload: VALID_PNG,
    });
    expect(newLeadImg.statusCode).toBe(200);

    // Old creator rejected on metadata PUT
    const { buildTokenMetadataMessage, computeTokenMetadataHash, normalizeTokenMetadataInput } =
      await import('@pour/shared');
    const metaPayload = { description: 'Taken over by community.' };
    const metaHash = computeTokenMetadataHash(normalizeTokenMetadataInput(metaPayload));
    const metaMsg = buildTokenMetadataMessage({
      chainId: CHAIN_ID,
      tokenAddress: TOKEN_MODE0,
      payloadHash: metaHash,
      timestamp: BASE_NOW,
    });

    const oldCreatorMeta = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_MODE0}/metadata`,
      headers: {
        'content-type': 'application/json',
        'x-pour-signature': await CREATOR.signMessage({ message: metaMsg }),
        'x-pour-timestamp': String(BASE_NOW),
      },
      payload: metaPayload,
    });
    expect(oldCreatorMeta.statusCode).toBe(403);

    // New CTO lead succeeds on metadata PUT
    const newLeadMeta = await app.inject({
      method: 'PUT',
      url: `/v1/tokens/${TOKEN_MODE0}/metadata`,
      headers: {
        'content-type': 'application/json',
        'x-pour-signature': await APPLICANT.signMessage({ message: metaMsg }),
        'x-pour-timestamp': String(BASE_NOW),
      },
      payload: metaPayload,
    });
    expect(newLeadMeta.statusCode).toBe(200);
    await app.close();
  });
});

describe('PostgresApiRepository CTO persistence against real PostgreSQL (PGlite)', () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: PostgresApiRepository<PgliteQueryResultHKT>;

  beforeAll(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema });
    const { apply } = await pushSchema(schema, drizzle(pg));
    await apply();
    repo = new PostgresApiRepository(db, { now: () => BASE_NOW });
  });

  afterAll(async () => {
    await pg.close();
  });

  beforeEach(async () => {
    await pg.exec('TRUNCATE TABLE tokens, cto_applications RESTART IDENTITY;');
  });

  it('stores lowercase cto_applications keys, returns checksummed addresses, paginates, and rejects atomically', async () => {
    await db.insert(schema.tokens).values({
      address: TOKEN_MODE4,
      poolId: b32(10),
      name: 'PG CTO',
      symbol: 'PCTO',
      creator: CREATOR.address,
      quoteAsset: zeroAddress,
      vaultMode: 4,
      dividendRewardAsset: zeroAddress,
      xHandleHash: b32(0),
      xHandle: null,
      isCto: false,
      ctoOriginAddress: null,
      totalFeeBps: 200,
      feeLocked: false,
      antiSniperEnabled: false,
      tokenIsCurrency0: true,
      launchedAt: OLD_LAUNCH,
      launchBlock: 10n,
      launchTxHash: b32(11),
      pendingCtoLead: APPLICANT.address,
      pendingCtoExecutableAt: BASE_NOW + 172_800,
      pendingCtoSplitsJson: JSON.stringify([{ account: APPLICANT.address, bps: 10_000 }]),
      ctoVetoCooldownUntil: BASE_NOW + 1_209_600,
    });

    const detail = await repo.getTokenDetail(TOKEN_MODE4);
    expect(detail?.token.pendingCto).toEqual({
      proposedLead: APPLICANT.address,
      executableAt: BASE_NOW + 172_800,
      proposedSplits: [{ account: APPLICANT.address, bps: 10_000 }],
    });
    expect(detail?.token.ctoVetoCooldownUntil).toBe(BASE_NOW + 1_209_600);

    await repo.createCtoApplication({
      id: 'app-1',
      tokenAddress: TOKEN_MODE4,
      applicant: APPLICANT.address,
      status: 'pending',
      reason: VALID_REASON,
      proofUrl: VALID_PROOF,
      xUrl: 'https://x.com/first',
      websiteUrl: null,
      telegramUrl: null,
      proposedSplits: [{ account: APPLICANT.address, bps: 10_000 }],
      creatorBalanceWei: '0',
      applicantBalanceWei: CTO_MIN_APPLICANT_BALANCE_WEI.toString(),
      reviewNote: null,
      proposeTxHash: null,
      executeTxHash: null,
      executableAt: null,
      createdAt: BASE_NOW,
      updatedAt: BASE_NOW,
    });
    await repo.createCtoApplication({
      id: 'app-2',
      tokenAddress: TOKEN_MODE4,
      applicant: OTHER_WALLET.address,
      status: 'pending',
      reason: VALID_REASON,
      proofUrl: VALID_PROOF,
      xUrl: 'https://x.com/second',
      websiteUrl: null,
      telegramUrl: null,
      proposedSplits: [{ account: OTHER_WALLET.address, bps: 10_000 }],
      creatorBalanceWei: '0',
      applicantBalanceWei: CTO_MIN_APPLICANT_BALANCE_WEI.toString(),
      reviewNote: null,
      proposeTxHash: null,
      executeTxHash: null,
      executableAt: null,
      createdAt: BASE_NOW + 5,
      updatedAt: BASE_NOW + 5,
    });

    // Duplicate check matches regardless of casing
    expect(await repo.hasActiveCtoApplication(TOKEN_MODE4, APPLICANT.address)).toBe(true);
    expect(await repo.hasActiveCtoApplication(TOKEN_MODE4, CREATOR.address)).toBe(false);

    // Raw DB stores lowercase tokenAddress & applicant (Task 3 convention)
    const rawRows = await db.select().from(schema.ctoApplications);
    expect(rawRows.every((r) => r.tokenAddress === TOKEN_MODE4.toLowerCase())).toBe(true);

    // Cursor pagination newest first with checksummed addresses
    const page1 = await repo.listCtoApplications({ token: TOKEN_MODE4, limit: 1 });
    expect(page1.items.map((i) => i.id)).toEqual(['app-2']);
    expect(page1.items[0]?.tokenAddress).toBe(TOKEN_MODE4);
    expect(page1.items[0]?.applicant).toBe(OTHER_WALLET.address);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await repo.listCtoApplications({
      token: TOKEN_MODE4,
      cursor: page1.nextCursor!,
      limit: 1,
    });
    expect(page2.items.map((i) => i.id)).toEqual(['app-1']);
    expect(page2.nextCursor).toBeNull();

    // Conditional reject transitions once and returns null on second call
    const rejected = await repo.rejectCtoApplication('app-1', 'Duplicate', BASE_NOW + 10);
    expect(rejected?.status).toBe('rejected');
    expect(rejected?.reviewNote).toBe('Duplicate');
    expect(await repo.rejectCtoApplication('app-1', 'Again', BASE_NOW + 11)).toBeNull();
  });

  it('serializes concurrent POST /v1/cto/applications via advisory lock in Postgres (PGlite)', async () => {
    await db.insert(schema.tokens).values({
      address: TOKEN_MODE0,
      poolId: b32(20),
      name: 'PG Race',
      symbol: 'RACE',
      creator: CREATOR.address,
      quoteAsset: zeroAddress,
      vaultMode: 0,
      dividendRewardAsset: zeroAddress,
      xHandleHash: b32(0),
      xHandle: null,
      isCto: false,
      ctoOriginAddress: null,
      totalFeeBps: 200,
      feeLocked: false,
      antiSniperEnabled: false,
      tokenIsCurrency0: true,
      launchedAt: OLD_LAUNCH,
      launchBlock: 10n,
      launchTxHash: b32(21),
    });

    let release!: () => void;
    let resolveBoth!: () => void;
    let entered = 0;
    const bothEntered = new Promise<void>((resolve) => {
      resolveBoth = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reader: CtoOnChainReader = {
      checkApplicationEligibility: vi.fn(async () => {
        entered += 1;
        if (entered >= 2) resolveBoth();
        await gate;
        return {
          applicantBalanceWei: CTO_MIN_APPLICANT_BALANCE_WEI,
          creatorBalanceWei: 0n,
          pendingProposalActive: false,
          vetoCooldownUntil: 0,
        };
      }),
      getHookGovernance: vi.fn(() => Promise.resolve(GOVERNANCE.address)),
    };
    const config = loadApiConfig({
      NODE_ENV: 'test',
      CHAIN_ID: String(CHAIN_ID),
      DATABASE_URL: 'postgres://localhost:5432/pour_test',
    });
    const { app } = buildApiApp({ config, repo, ctoOnChainReader: reader, now: () => BASE_NOW });
    const req = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: TOKEN_MODE0,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: BASE_NOW,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@race' },
    });

    const p1 = app.inject({ method: 'POST', url: '/v1/cto/applications', headers: req.headers, payload: req.payload });
    const p2 = app.inject({ method: 'POST', url: '/v1/cto/applications', headers: req.headers, payload: req.payload });
    await bothEntered;
    release();

    const [r1, r2] = await Promise.all([p1, p2]);
    const statuses = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
    const conflict = r1.statusCode === 409 ? r1 : r2;
    expect(conflict.json().error.code).toBe('DUPLICATE_APPLICATION');
    const rows = await db.select().from(schema.ctoApplications);
    expect(rows).toHaveLength(1);
    await app.close();
  });

  it('passes per-deployment launchHook to ctoOnChainReader on eligibility check and governance reject', async () => {
    const hookV4 = getAddress('0x11111111111111111111111111111111111120cc');
    const hookV5 = getAddress('0x22222222222222222222222222222222222220cc');
    const tokenV5 = getAddress('0x777777777777777777777777777777777777901d');

    const config = loadApiConfig({
      NODE_ENV: 'test',
      CHAIN_ID: String(CHAIN_ID),
      DATABASE_URL: 'postgres://localhost:5432/pour_test',
      LAUNCH_HOOK_ADDRESS: hookV4,
      POUR_DEPLOYMENTS_JSON: JSON.stringify([
        {
          id: 'v4',
          isDefault: true,
          startBlock: 100,
          supportsCto: true,
          contracts: {
            launchFactory: getAddress('0x1000000000000000000000000000000000000001'),
            launchHook: hookV4,
            zapRouter: getAddress('0x1000000000000000000000000000000000000003'),
            dividendVault: getAddress('0x1000000000000000000000000000000000000004'),
            socialFeeVault: getAddress('0x1000000000000000000000000000000000000005'),
            referralVault: getAddress('0x1000000000000000000000000000000000000006'),
            dailyArena: getAddress('0x1000000000000000000000000000000000000007'),
          },
        },
        {
          id: 'v5',
          isDefault: false,
          startBlock: 200,
          supportsCto: true,
          contracts: {
            launchFactory: getAddress('0x2000000000000000000000000000000000000001'),
            launchHook: hookV5,
            zapRouter: getAddress('0x2000000000000000000000000000000000000003'),
            dividendVault: getAddress('0x2000000000000000000000000000000000000004'),
            socialFeeVault: getAddress('0x2000000000000000000000000000000000000005'),
            referralVault: getAddress('0x2000000000000000000000000000000000000006'),
            dailyArena: getAddress('0x2000000000000000000000000000000000000007'),
          },
        },
      ]),
    });

    const repo = new InMemoryApiRepository({ deployments: config.deployments, now: () => BASE_NOW });
    repo.seedToken({
      address: tokenV5,
      deployment: 'v5',
      poolId: b32(95),
      name: 'V5 CTO Token',
      symbol: 'V5CTO',
      creator: CREATOR.address,
      vaultMode: 0,
      launchedAt: OLD_LAUNCH,
    });

    const checkEligibilitySpy = vi.fn().mockResolvedValue({
      applicantBalanceWei: CTO_MIN_APPLICANT_BALANCE_WEI,
      creatorBalanceWei: 0n,
      pendingProposalActive: false,
      vetoCooldownUntil: 0,
    });
    const getGovernanceSpy = vi.fn().mockResolvedValue(GOVERNANCE.address);
    const reader: CtoOnChainReader = {
      checkApplicationEligibility: checkEligibilitySpy,
      getHookGovernance: getGovernanceSpy,
    };

    const { app } = buildApiApp({ config, repo, ctoOnChainReader: reader, now: () => BASE_NOW });

    const req = await signApplicationBody({
      signer: APPLICANT,
      tokenAddress: tokenV5,
      applicant: APPLICANT.address,
      vaultMode: 0,
      timestamp: BASE_NOW,
      body: { reason: VALID_REASON, proofUrl: VALID_PROOF, xUrl: '@v5cto' },
    });
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: req.headers,
      payload: req.payload,
    });
    expect(createRes.statusCode).toBe(201);
    expect(checkEligibilitySpy).toHaveBeenCalledWith({
      tokenAddress: tokenV5,
      applicant: APPLICANT.address,
      creator: CREATOR.address,
      launchHook: hookV5,
    });

    const appId = createRes.json<{ application: { id: string } }>().application.id;
    const rejectMsg = buildCtoReviewMessage({
      chainId: CHAIN_ID,
      applicationId: appId,
      action: 'reject',
      noteHash: computeCtoNoteHash('Insufficient proof'),
      timestamp: BASE_NOW,
    });
    const rejectSig = await GOVERNANCE.signMessage({ message: rejectMsg });
    const rejectRes = await app.inject({
      method: 'POST',
      url: `/v1/cto/applications/${appId}/reject`,
      headers: {
        'x-pour-signature': rejectSig,
        'x-pour-timestamp': String(BASE_NOW),
      },
      payload: { reviewNote: 'Insufficient proof' },
    });
    expect(rejectRes.statusCode).toBe(200);
    expect(getGovernanceSpy).toHaveBeenCalledWith(hookV5);

    // Also verify createViemCtoOnChainReader forwards the per-deployment launchHook into viem calls
    const multicall = vi.fn().mockResolvedValue([
      CTO_MIN_APPLICANT_BALANCE_WEI,
      0n,
      [{ proposedLead: zeroAddress, proposedAt: 0, executableAt: 0, active: false }, [], 0],
    ]);
    const readContract = vi.fn().mockResolvedValue(GOVERNANCE.address);
    const viemReader = createViemCtoOnChainReader(
      { multicall, readContract } as unknown as Parameters<typeof createViemCtoOnChainReader>[0],
      hookV4,
    );
    await viemReader.checkApplicationEligibility({
      tokenAddress: tokenV5,
      applicant: APPLICANT.address,
      creator: CREATOR.address,
      launchHook: hookV5,
    });
    expect(multicall.mock.calls[0]![0].contracts[2].address).toBe(hookV5);
    await viemReader.getHookGovernance(hookV5);
    expect(readContract.mock.calls[0]![0].address).toBe(hookV5);

    await app.close();
  });
});
