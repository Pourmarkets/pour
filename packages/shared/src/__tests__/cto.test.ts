import { describe, expect, it } from 'vitest';
import {
  encodeErrorResult,
  encodeFunctionData,
  getAddress,
  toEventSelector,
  zeroAddress,
} from 'viem';
import {
  CTO_BPS_DENOMINATOR,
  CTO_MAX_ACTIVE_PROPOSALS,
  CTO_MAX_REASON_LENGTH,
  CTO_MAX_TEAM_SPLITS,
  CTO_MIN_APPLICANT_BALANCE_WEI,
  CTO_MIN_REASON_LENGTH,
  CTO_MIN_TOKEN_AGE_SECONDS,
  CTO_TAKEOVER_TIMELOCK_SECONDS,
  CTO_TOKEN_TOTAL_SUPPLY_WEI,
  CTO_VETO_COOLDOWN_SECONDS,
  buildCtoApplicationMessage,
  buildCtoReviewMessage,
  computeCtoApplicationHash,
  computeCtoNoteHash,
  formatSupplySharePct,
  normalizeCtoApplicationInput,
} from '../cto.js';
import { LAUNCH_HOOK_ABI, POUR_ERRORS_ABI, POUR_LENS_ABI } from '../abis.js';
import {
  CtoApplicationPageSchema,
  CtoApplicationSchema,
  PendingCtoTakeoverSchema,
  TokenSummarySchema,
} from '../schemas.js';

const VALID_REASON =
  'The original deployer abandoned social channels and community members are taking over growth and treasury coordination.';
const VALID_PROOF = 'https://x.com/pourcommunity/status/1899999999999999999';
const LEAD_A = '0x1111111111111111111111111111111111111111';
const LEAD_B = '0x2222222222222222222222222222222222222222';
const TOKEN_ADDR = '0xe27f84db40C26849d03d1E17802071F596EA901D';
const BYTES32 = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('CTO constants, normalization, and EIP-191 helpers', () => {
  it('exports exact CTO protocol constants matching LaunchHook.sol', () => {
    expect(CTO_MIN_TOKEN_AGE_SECONDS).toBe(604_800);
    expect(CTO_TAKEOVER_TIMELOCK_SECONDS).toBe(172_800);
    expect(CTO_VETO_COOLDOWN_SECONDS).toBe(1_209_600);
    expect(CTO_MIN_APPLICANT_BALANCE_WEI).toBe(1_000_000n * 10n ** 18n);
    expect(CTO_TOKEN_TOTAL_SUPPLY_WEI).toBe(1_000_000_000n * 10n ** 18n);
    expect(CTO_MAX_ACTIVE_PROPOSALS).toBe(3);
    expect(CTO_MIN_REASON_LENGTH).toBe(50);
    expect(CTO_MAX_REASON_LENGTH).toBe(1000);
    expect(CTO_MAX_TEAM_SPLITS).toBe(5);
    expect(CTO_BPS_DENOMINATOR).toBe(10_000);
  });

  it('normalizes valid Mode 4 (TEAM_CTO_SPLIT) and Mode 0 applications', () => {
    const mode4 = normalizeCtoApplicationInput(
      {
        reason: `  ${VALID_REASON}\r\n\r\n\r\nReady to execute.  `,
        proofUrl: `  ${VALID_PROOF}  `,
        xUrl: '@pourcommunity',
        websiteUrl: 'pourcommunity.xyz',
        telegramUrl: '   ',
        proposedTeamSplits: [
          { account: LEAD_A.toLowerCase(), bps: 6_000 },
          { account: LEAD_B, bps: 4_000 },
        ],
      },
      4,
    );

    expect(mode4).toEqual({
      reason: `${VALID_REASON}\n\nReady to execute.`,
      proofUrl: VALID_PROOF,
      xUrl: 'https://x.com/pourcommunity',
      websiteUrl: 'https://pourcommunity.xyz/',
      telegramUrl: null,
      proposedTeamSplits: [
        { account: getAddress(LEAD_A), bps: 6_000 },
        { account: getAddress(LEAD_B), bps: 4_000 },
      ],
    });

    const mode0 = normalizeCtoApplicationInput(
      {
        reason: VALID_REASON,
        proofUrl: VALID_PROOF,
        telegramUrl: '@pour_tg',
      },
      0,
    );

    expect(mode0).toEqual({
      reason: VALID_REASON,
      proofUrl: VALID_PROOF,
      xUrl: null,
      websiteUrl: null,
      telegramUrl: 'https://t.me/pour_tg',
      proposedTeamSplits: [],
    });
  });

  it('rejects reason shorter than 50 or longer than 1000 characters after trimming', () => {
    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: `   ${'a'.repeat(49)}   `,
          proofUrl: VALID_PROOF,
          xUrl: '@pourcommunity',
        },
        0,
      ),
    ).toThrow(/50/);

    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: 'a'.repeat(1001),
          proofUrl: VALID_PROOF,
          xUrl: '@pourcommunity',
        },
        0,
      ),
    ).toThrow(/1000/);
  });

  it('rejects missing proofUrl or non-https proofUrl', () => {
    for (const badProof of ['', '   ', 'http://x.com/post/1', 'javascript:alert(1)', 'not-a-url', 'https://localhost/proof']) {
      expect(() =>
        normalizeCtoApplicationInput(
          {
            reason: VALID_REASON,
            proofUrl: badProof,
            xUrl: '@pourcommunity',
          },
          0,
        ),
      ).toThrow();
    }

    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: VALID_REASON,
          proofUrl: `https://x.com/${'a'.repeat(490)}`,
          xUrl: '@pourcommunity',
        },
        0,
      ),
    ).toThrow(/500/);
  });

  it('rejects applications missing both xUrl and telegramUrl', () => {
    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: VALID_REASON,
          proofUrl: VALID_PROOF,
          websiteUrl: 'https://pourcommunity.xyz',
          xUrl: '   ',
          telegramUrl: null,
        },
        0,
      ),
    ).toThrow(/x|telegram/i);
  });

  it('validates Mode 4 team splits strictly (sum, >0 bps, max 5, non-zero, unique)', () => {
    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: VALID_REASON,
          proofUrl: VALID_PROOF,
          xUrl: '@pourcommunity',
          proposedTeamSplits: [],
        },
        4,
      ),
    ).toThrow();

    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: VALID_REASON,
          proofUrl: VALID_PROOF,
          xUrl: '@pourcommunity',
          proposedTeamSplits: [
            { account: LEAD_A, bps: 5_000 },
            { account: LEAD_B, bps: 4_000 },
          ],
        },
        4,
      ),
    ).toThrow(/10,?000/);

    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: VALID_REASON,
          proofUrl: VALID_PROOF,
          xUrl: '@pourcommunity',
          proposedTeamSplits: [
            { account: LEAD_A, bps: 10_000 },
            { account: LEAD_B, bps: 0 },
          ],
        },
        4,
      ),
    ).toThrow();

    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: VALID_REASON,
          proofUrl: VALID_PROOF,
          xUrl: '@pourcommunity',
          proposedTeamSplits: [
            { account: '0x1111111111111111111111111111111111111111', bps: 2_000 },
            { account: '0x2222222222222222222222222222222222222222', bps: 2_000 },
            { account: '0x3333333333333333333333333333333333333333', bps: 2_000 },
            { account: '0x4444444444444444444444444444444444444444', bps: 2_000 },
            { account: '0x5555555555555555555555555555555555555555', bps: 1_000 },
            { account: '0x6666666666666666666666666666666666666666', bps: 1_000 },
          ],
        },
        4,
      ),
    ).toThrow(/5/);

    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: VALID_REASON,
          proofUrl: VALID_PROOF,
          xUrl: '@pourcommunity',
          proposedTeamSplits: [{ account: zeroAddress, bps: 10_000 }],
        },
        4,
      ),
    ).toThrow(/zero/i);

    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: VALID_REASON,
          proofUrl: VALID_PROOF,
          xUrl: '@pourcommunity',
          proposedTeamSplits: [
            { account: LEAD_A.toLowerCase(), bps: 5_000 },
            { account: LEAD_A, bps: 5_000 },
          ],
        },
        4,
      ),
    ).toThrow(/duplicate/i);
  });

  it('rejects non-empty splits on Modes 0-3 and rejects Mode 5 or unknown modes', () => {
    for (const mode of [0, 1, 2, 3]) {
      expect(() =>
        normalizeCtoApplicationInput(
          {
            reason: VALID_REASON,
            proofUrl: VALID_PROOF,
            xUrl: '@pourcommunity',
            proposedTeamSplits: [{ account: LEAD_A, bps: 10_000 }],
          },
          mode,
        ),
      ).toThrow();
    }

    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: VALID_REASON,
          proofUrl: VALID_PROOF,
          xUrl: '@pourcommunity',
        },
        5,
      ),
    ).toThrow(/POUR_SPLIT pools do not support CTO takeovers/);

    expect(() =>
      normalizeCtoApplicationInput(
        {
          reason: VALID_REASON,
          proofUrl: VALID_PROOF,
          xUrl: '@pourcommunity',
        },
        99,
      ),
    ).toThrow();
  });

  it('computes deterministic hashes, EIP-191 messages, and supply share percentages', () => {
    const normalized = normalizeCtoApplicationInput(
      {
        reason: VALID_REASON,
        proofUrl: VALID_PROOF,
        xUrl: '@pourcommunity',
        proposedTeamSplits: [{ account: LEAD_A, bps: 10_000 }],
      },
      4,
    );

    const h1 = computeCtoApplicationHash(normalized);
    const h2 = computeCtoApplicationHash({
      ...normalized,
      proposedTeamSplits: [...normalized.proposedTeamSplits],
    });
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^0x[0-9a-f]{64}$/);

    const appMsg = buildCtoApplicationMessage({
      chainId: 99901,
      tokenAddress: TOKEN_ADDR,
      applicant: '0xAbCdEf0123456789AbCdEf0123456789AbCdEf01',
      payloadHash: h1,
      timestamp: 1_797_700_000,
    });
    expect(appMsg).toBe(
      `POUR:CTO_APPLICATION:99901:${TOKEN_ADDR.toLowerCase()}:0xabcdef0123456789abcdef0123456789abcdef01:${h1.toLowerCase()}:1797700000`,
    );

    const noteHash = computeCtoNoteHash('  Insufficient community consensus  ');
    expect(noteHash).toBe(computeCtoNoteHash('Insufficient community consensus'));
    expect(noteHash).toMatch(/^0x[0-9a-f]{64}$/);

    const reviewMsg = buildCtoReviewMessage({
      chainId: 99901,
      applicationId: 'app_123',
      action: 'reject',
      noteHash,
      timestamp: 1_797_700_123,
    });
    expect(reviewMsg).toBe(
      `POUR:CTO_REVIEW:99901:app_123:reject:${noteHash.toLowerCase()}:1797700123`,
    );

    expect(formatSupplySharePct(1_000_000n * 10n ** 18n)).toBe('0.10%');
    expect(formatSupplySharePct('0')).toBe('0.00%');
    expect(formatSupplySharePct(12_345_678n * 10n ** 18n)).toBe('1.23%');
    expect(formatSupplySharePct(CTO_TOKEN_TOTAL_SUPPLY_WEI)).toBe('100.00%');
  });
});

describe('LAUNCH_HOOK_ABI CTO additions', () => {
  it('contains all 4 CTO constants, 3 getters, 5 functions, 4 events, and 7 custom errors', () => {
    const fnNames = new Set<string>(
      LAUNCH_HOOK_ABI.filter((item) => item.type === 'function').map((item) => item.name),
    );
    const eventNames = new Set<string>(
      LAUNCH_HOOK_ABI.filter((item) => item.type === 'event').map((item) => item.name),
    );
    const errorNames = new Set<string>(
      LAUNCH_HOOK_ABI.filter((item) => item.type === 'error').map((item) => item.name),
    );

    for (const constantFn of [
      'CTO_MIN_TOKEN_AGE',
      'CTO_TAKEOVER_TIMELOCK',
      'CTO_VETO_COOLDOWN',
      'MAX_ACTIVE_CTO_PROPOSALS',
    ]) {
      expect(fnNames.has(constantFn)).toBe(true);
    }

    for (const getterFn of [
      'activeCtoProposalCount',
      'pendingCtoTakeovers',
      'ctoVetoCooldownUntil',
    ]) {
      expect(fnNames.has(getterFn)).toBe(true);
    }

    for (const extFn of [
      'proposeCtoTakeover',
      'vetoCtoTakeover',
      'cancelCtoTakeover',
      'executeCtoTakeover',
      'getPendingCtoTakeover',
    ]) {
      expect(fnNames.has(extFn)).toBe(true);
    }

    for (const evt of [
      'CtoTakeoverProposed',
      'CtoTakeoverVetoed',
      'CtoTakeoverCancelled',
      'CtoTakeoverExecuted',
    ]) {
      expect(eventNames.has(evt)).toBe(true);
    }

    for (const err of [
      'CtoTooEarly',
      'CtoVetoCooldownActive',
      'CtoAlreadyPending',
      'NoPendingCto',
      'CtoProposalLimitReached',
      'InvalidTeamSplit',
      'TimelockNotElapsed',
    ]) {
      expect(errorNames.has(err)).toBe(true);
      expect(POUR_ERRORS_ABI.some((e) => e.type === 'error' && e.name === err)).toBe(true);
    }

    const calldata = encodeFunctionData({
      abi: LAUNCH_HOOK_ABI,
      functionName: 'proposeCtoTakeover',
      args: [TOKEN_ADDR, LEAD_A, [{ account: LEAD_A, bps: 10_000 }]],
    });
    expect(calldata.startsWith('0x')).toBe(true);

    const proposedEvent = LAUNCH_HOOK_ABI.find(
      (item) => item.type === 'event' && item.name === 'CtoTakeoverProposed',
    );
    expect(toEventSelector(proposedEvent!)).toBe(
      toEventSelector('CtoTakeoverProposed(bytes32,address,address,address,uint40,(address,uint16)[])'),
    );

    expect(encodeErrorResult({ abi: LAUNCH_HOOK_ABI, errorName: 'CtoTooEarly' }).startsWith('0x')).toBe(true);
    const lensFnNames = new Set<string>(POUR_LENS_ABI.map((item) => item.name));
    expect(lensFnNames.has('proposeCtoTakeover')).toBe(false);
  });
});

describe('CTO Zod schemas', () => {
  it('parses CtoApplicationSchema, CtoApplicationPageSchema, PendingCtoTakeoverSchema, and TokenSummarySchema', () => {
    const pendingCto = {
      proposedLead: LEAD_A,
      executableAt: 1_797_872_800,
      proposedSplits: [{ account: LEAD_A, bps: 10_000 }],
    };
    expect(PendingCtoTakeoverSchema.parse(pendingCto)).toEqual(pendingCto);

    const application = {
      id: 'cto_1',
      tokenAddress: TOKEN_ADDR,
      applicant: LEAD_A,
      status: 'proposed',
      reason: VALID_REASON,
      proofUrl: VALID_PROOF,
      xUrl: 'https://x.com/pourcommunity',
      websiteUrl: null,
      telegramUrl: null,
      proposedSplits: [{ account: LEAD_A, bps: 10_000 }],
      creatorBalanceWei: '0',
      applicantBalanceWei: (1_000_000n * 10n ** 18n).toString(),
      creatorBalancePct: '0.00%',
      applicantBalancePct: '0.10%',
      reviewNote: null,
      proposeTxHash: BYTES32,
      executeTxHash: null,
      executableAt: 1_797_872_800,
      createdAt: 1_797_700_000,
      updatedAt: 1_797_700_000,
    };

    expect(CtoApplicationSchema.parse(application)).toEqual(application);
    expect(
      CtoApplicationPageSchema.parse({
        items: [application],
        nextCursor: null,
      }).items,
    ).toHaveLength(1);

    const summaryWithCto = {
      address: TOKEN_ADDR,
      poolId: BYTES32,
      name: 'Gold Bullion',
      symbol: 'GOLD',
      creator: LEAD_B,
      quoteAsset: zeroAddress,
      vaultMode: 4,
      dividendRewardAsset: zeroAddress,
      xHandleHash: BYTES32,
      xHandle: null,
      isCto: false,
      ctoOriginAddress: null,
      totalFeeBps: 200,
      feeLocked: false,
      antiSniperEnabled: true,
      launchedAt: 1_700_000_000,
      priceUsd: '0.00125',
      marketCapUsd: '1250000',
      volume24hUsd: '85000',
      totalDividendsUsd: '1420',
      imageUrl: `/v1/tokens/${TOKEN_ADDR}/image`,
      pendingCto,
      ctoVetoCooldownUntil: 1_798_909_600,
    };
    expect(TokenSummarySchema.parse(summaryWithCto)).toEqual(summaryWithCto);
  });
});
