import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  type Abi,
  decodeErrorResult,
  decodeEventLog,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionData,
  getAddress,
  keccak256,
  toBytes,
  toEventSelector,
  toFunctionSelector,
  zeroAddress,
  zeroHash,
} from 'viem';
import { POUR_ALPHA_VAULT_ABI, POUR_ALPHA_VAULT_FACTORY_ABI } from '../abis.js';
import { type PourDeploymentContracts, parsePourDeploymentsJson } from '../deployments.js';
import {
  ALPHA_VAULT_BURN_FEE_BPS,
  ALPHA_VAULT_EMERGENCY_EXIT_SECONDS,
  ALPHA_VAULT_KPI_MIN_TRADES,
  ALPHA_VAULT_KPI_MIN_TVL_KNTQ,
  ALPHA_VAULT_LOCKUP_SECONDS,
  ALPHA_VAULT_MANAGER_FEE_BPS,
  ALPHA_VAULT_MAX_EXTERNAL_MULTIPLIER,
  ALPHA_VAULT_MAX_OPEN_POSITIONS,
  ALPHA_VAULT_MIN_DEPOSIT_KNTQ,
  ALPHA_VAULT_MIN_MANAGER_SEED_KNTQ,
  ALPHA_VAULT_NAV_PRECISION,
  ALPHA_VAULT_TOTAL_PERF_FEE_BPS,
  ALPHA_VAULT_VIRTUAL_ASSETS,
  ALPHA_VAULT_VIRTUAL_SHARES,
  alphaVaultDetailResponseSchema,
  alphaVaultHumansVsAiKpiSchema,
  alphaVaultListResponseSchema,
  alphaVaultPositionSchema,
  alphaVaultSnapshotSchema,
  alphaVaultSummarySchema,
  alphaVaultTradeSchema,
  alphaVaultUserPositionSchema,
  alphaVaultUserResponseSchema,
  alphaVaultWsEventSchema,
  computeHwmFeePreview,
  computeVaultCapacityRemaining,
  computeVaultNavPerShare,
} from '../vaults.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../../..');

interface ForgeArtifact {
  readonly abi: Abi;
}

function loadCompiledAbi(relArtifactPath: string): Abi | null {
  const artifactPath = resolve(REPO_ROOT, 'contracts/out', relArtifactPath);
  if (!existsSync(artifactPath)) {
    return null;
  }
  const raw = JSON.parse(readFileSync(artifactPath, 'utf8')) as ForgeArtifact;
  return raw.abi;
}

function readSoliditySource(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, 'contracts/src', relPath), 'utf8');
}

function makeBaseDeploymentContracts(prefix: string) {
  return {
    launchFactory: `0x${prefix}00000000000000000000000000000000000001`,
    launchHook: `0x${prefix}00000000000000000000000000000000000002`,
    zapRouter: `0x${prefix}00000000000000000000000000000000000003`,
    dividendVault: `0x${prefix}00000000000000000000000000000000000004`,
    socialFeeVault: `0x${prefix}00000000000000000000000000000000000005`,
    referralVault: `0x${prefix}00000000000000000000000000000000000006`,
    dailyArena: `0x${prefix}00000000000000000000000000000000000007`,
  };
}

function assertCompiledAbiParity(sharedAbi: Abi, compiledAbi: Abi) {
  const compiledNonCtor = compiledAbi.filter((item) => item.type !== 'constructor');
  expect(sharedAbi.length).toBe(compiledNonCtor.length);

  const sharedFunctions = sharedAbi.filter((item) => item.type === 'function');
  const compiledFunctions = compiledNonCtor.filter((item) => item.type === 'function');
  expect(sharedFunctions.length).toBe(compiledFunctions.length);

  for (const fn of compiledFunctions) {
    const match = sharedFunctions.find((item) => item.name === fn.name);
    expect(match, `missing function ${fn.name}`).toBeDefined();
    expect(toFunctionSelector(match!)).toBe(toFunctionSelector(fn));
    expect(match!.stateMutability).toBe(fn.stateMutability);
    expect(match!.inputs.map((inp) => ({ name: inp.name, type: inp.type }))).toEqual(
      fn.inputs.map((inp) => ({ name: inp.name, type: inp.type })),
    );
    expect(match!.outputs.map((out) => ({ name: out.name, type: out.type }))).toEqual(
      fn.outputs.map((out) => ({ name: out.name, type: out.type })),
    );
  }

  const sharedEvents = sharedAbi.filter((item) => item.type === 'event');
  const compiledEvents = compiledNonCtor.filter((item) => item.type === 'event');
  expect(sharedEvents.length).toBe(compiledEvents.length);

  for (const ev of compiledEvents) {
    const match = sharedEvents.find((item) => item.name === ev.name);
    expect(match, `missing event ${ev.name}`).toBeDefined();
    expect(toEventSelector(match!)).toBe(toEventSelector(ev));
    expect(
      match!.inputs.map((inp) => ({ name: inp.name, type: inp.type, indexed: Boolean(inp.indexed) })),
    ).toEqual(ev.inputs.map((inp) => ({ name: inp.name, type: inp.type, indexed: Boolean(inp.indexed) })));
  }

  const sharedErrors = sharedAbi.filter((item) => item.type === 'error');
  const compiledErrors = compiledNonCtor.filter((item) => item.type === 'error');
  expect(sharedErrors.length).toBe(compiledErrors.length);

  for (const err of compiledErrors) {
    const match = sharedErrors.find((item) => item.name === err.name);
    expect(match, `missing error ${err.name}`).toBeDefined();
    const compiledSig = `${err.name}(${err.inputs.map((inp) => inp.type).join(',')})`;
    const sharedSig = `${match!.name}(${match!.inputs.map((inp) => inp.type).join(',')})`;
    expect(sharedSig).toBe(compiledSig);
    expect(keccak256(toBytes(sharedSig)).slice(0, 10)).toBe(keccak256(toBytes(compiledSig)).slice(0, 10));
  }
}

describe('POUR_ALPHA_VAULT_FACTORY_ABI and POUR_ALPHA_VAULT_ABI parity', () => {
  it('matches tracked IPourAlphaVault.sol functions, events, errors, and conditional Forge artifacts', () => {
    const ifaceSrc = readSoliditySource('interfaces/IPourAlphaVault.sol');
    const vaultSrc = readSoliditySource('PourAlphaVault.sol');
    const factorySrc = readSoliditySource('PourAlphaVaultFactory.sol');

    const factoryFunctions = POUR_ALPHA_VAULT_FACTORY_ABI.filter((item) => item.type === 'function');
    const factoryEvents = POUR_ALPHA_VAULT_FACTORY_ABI.filter((item) => item.type === 'event');
    const factoryErrors = POUR_ALPHA_VAULT_FACTORY_ABI.filter((item) => item.type === 'error');

    for (const fnName of [
      'createVault',
      'transferGovernance',
      'acceptGovernance',
      'setCreationPaused',
      'isVault',
      'vaultCount',
      'vaultAt',
    ]) {
      expect(ifaceSrc).toContain(`function ${fnName}(`);
      expect(factoryFunctions.some((item) => item.name === fnName)).toBe(true);
    }

    for (const evName of [
      'GovernanceTransferStarted',
      'GovernanceTransferred',
      'CreationPausedUpdated',
      'VaultCreated',
    ]) {
      expect(ifaceSrc).toContain(`event ${evName}(`);
      expect(factoryEvents.some((item) => item.name === evName)).toBe(true);
    }

    for (const errName of [
      'Unauthorized',
      'ZeroAddress',
      'InvalidParams',
      'InvalidAiOperator',
      'CreationPaused',
      'ExactTransferRequired',
    ]) {
      expect(ifaceSrc).toContain(`error ${errName}();`);
      expect(factoryErrors.some((item) => item.name === errName)).toBe(true);
    }

    const vaultFunctions = POUR_ALPHA_VAULT_ABI.filter((item) => item.type === 'function');
    const vaultEvents = POUR_ALPHA_VAULT_ABI.filter((item) => item.type === 'event');
    const vaultErrors = POUR_ALPHA_VAULT_ABI.filter((item) => item.type === 'error');

    for (const fnName of [
      'initialize',
      'requestDeposit',
      'cancelDeposit',
      'requestRedeem',
      'cancelRedeem',
      'settleEpoch',
      'claimRedeem',
      'claimManagerFees',
      'emergencyProRataRedeem',
      'trade',
      'harvestDividends',
      'setOperator',
      'resumeOperator',
      'getOpenPositions',
      'navPerShare',
      'canSettleEpoch',
      'pendingQueueLengths',
    ]) {
      expect(ifaceSrc).toContain(`function ${fnName}(`);
      expect(vaultFunctions.some((item) => item.name === fnName)).toBe(true);
    }

    for (const evName of [
      'VaultInitialized',
      'DepositRequested',
      'DepositCancelled',
      'RedeemRequested',
      'RedeemCancelled',
      'EpochSettled',
      'RedeemClaimed',
      'ManagerFeesClaimed',
      'EmergencyProRataRedeemed',
      'OperatorPausedByDrawdown',
      'VaultTradeExecuted',
      'DividendsHarvested',
      'OperatorUpdated',
      'OperatorResumed',
    ]) {
      expect(ifaceSrc).toContain(`event ${evName}(`);
      expect(vaultEvents.some((item) => item.name === evName)).toBe(true);
    }

    for (const errName of [
      'AlreadyInitialized',
      'Unauthorized',
      'ZeroAddress',
      'ZeroAmount',
      'InvalidAiOperator',
      'ExactTransferRequired',
      'DepositBelowMinimum',
      'NothingToCancel',
      'NothingToClaim',
      'NothingToRedeem',
      'InsufficientShares',
      'ZeroShares',
      'SharesLocked',
      'ManagerFloorViolated',
      'PositionsStillOpen',
      'EmergencyExitNotReady',
      'DeadlineExpired',
      'OperatorPaused',
      'PoolNotAuthorized',
      'UnsupportedQuoteAsset',
      'UnsupportedDividendAsset',
      'SelfCreatedTokenForbidden',
      'TokenTooYoung',
      'InsufficientTradingKntq',
      'InsufficientTokenBalance',
      'MaxOpenPositionsReached',
      'MaxTokenWeightExceeded',
      'SlippageExceeded',
      'InvalidPoolKey',
      'SwapSettlementMismatch',
    ]) {
      expect(ifaceSrc).toContain(`error ${errName}();`);
      expect(vaultErrors.some((item) => item.name === errName)).toBe(true);
    }

    // Verify public constants in Solidity match shared TypeScript constants verbatim
    expect(vaultSrc).toContain('uint256 public constant VIRTUAL_SHARES = 1e3;');
    expect(ALPHA_VAULT_VIRTUAL_SHARES).toBe(1_000n);
    expect(vaultSrc).toContain('uint256 public constant VIRTUAL_ASSETS = 1e3;');
    expect(ALPHA_VAULT_VIRTUAL_ASSETS).toBe(1_000n);
    expect(vaultSrc).toContain('uint256 private constant NAV_PRECISION = 1e18;');
    expect(ALPHA_VAULT_NAV_PRECISION).toBe(10n ** 18n);
    expect(vaultSrc).toContain(`uint256 private constant TOTAL_PERF_FEE_BPS = ${ALPHA_VAULT_TOTAL_PERF_FEE_BPS};`);
    expect(ALPHA_VAULT_MANAGER_FEE_BPS + ALPHA_VAULT_BURN_FEE_BPS).toBe(ALPHA_VAULT_TOTAL_PERF_FEE_BPS);
    expect(ALPHA_VAULT_MANAGER_FEE_BPS).toBe(1_500n);
    expect(ALPHA_VAULT_BURN_FEE_BPS).toBe(500n);
    expect(ALPHA_VAULT_MAX_EXTERNAL_MULTIPLIER).toBe(10n);
    expect(vaultSrc).toContain('uint256 public constant MIN_DEPOSIT_KNTQ = 10e18;');
    expect(ALPHA_VAULT_MIN_DEPOSIT_KNTQ).toBe(10n * 10n ** 18n);
    expect(vaultSrc).toContain('uint256 public constant LOCKUP_DURATION = 24 hours;');
    expect(ALPHA_VAULT_LOCKUP_SECONDS).toBe(86_400);
    expect(vaultSrc).toContain('uint256 public constant EMERGENCY_EXIT_DELAY = 48 hours;');
    expect(ALPHA_VAULT_EMERGENCY_EXIT_SECONDS).toBe(172_800);
    expect(vaultSrc).toContain(`uint256 public constant MAX_OPEN_POSITIONS = ${ALPHA_VAULT_MAX_OPEN_POSITIONS};`);
    expect(factorySrc).toContain('uint256 public constant MIN_MANAGER_SEED_KNTQ = 100e18;');
    expect(ALPHA_VAULT_MIN_MANAGER_SEED_KNTQ).toBe(100n * 10n ** 18n);
    expect(ALPHA_VAULT_KPI_MIN_TVL_KNTQ).toBe(5_000n * 10n ** 18n);
    expect(ALPHA_VAULT_KPI_MIN_TRADES).toBe(10);

    // Conditional Forge compiled artifact parity (runs locally when built; skipped in JS-only CI)
    const compiledFactory = loadCompiledAbi('PourAlphaVaultFactory.sol/PourAlphaVaultFactory.json');
    if (compiledFactory) {
      assertCompiledAbiParity(POUR_ALPHA_VAULT_FACTORY_ABI, compiledFactory);
    }

    const compiledVault = loadCompiledAbi('PourAlphaVault.sol/PourAlphaVault.json');
    if (compiledVault) {
      assertCompiledAbiParity(POUR_ALPHA_VAULT_ABI, compiledVault);
    }
  });

  it('encodes factory/vault calls and decodes key events and custom errors cleanly', () => {
    const operator = getAddress('0x2222222222222222222222222222222222222222');
    const token = getAddress('0x3333333333333333333333333333333333333333');

    const createCalldata = encodeFunctionData({
      abi: POUR_ALPHA_VAULT_FACTORY_ABI,
      functionName: 'createVault',
      args: ['Alpha Bot 01', true, operator, 100n * 10n ** 18n, 2_000, 1_500, 300],
    });
    expect(createCalldata.startsWith('0x')).toBe(true);

    const tradeCalldata = encodeFunctionData({
      abi: POUR_ALPHA_VAULT_ABI,
      functionName: 'trade',
      args: [token, true, 50n * 10n ** 18n, 1n, 1_800_000_000n],
    });
    expect(tradeCalldata.startsWith('0x')).toBe(true);

    const settledEv = POUR_ALPHA_VAULT_ABI.find((item) => item.type === 'event' && item.name === 'EpochSettled')!;
    const settledData = encodeAbiParameters(
      [
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
      ],
      [
        1_200_000_000_000_000_000n,
        1_160_000_000_000_000_000n,
        116n * 10n ** 18n,
        100n * 10n ** 18n,
        3n * 10n ** 18n,
        1n * 10n ** 18n,
        25n * 10n ** 18n,
        0n,
      ],
    );
    const decodedSettled = decodeEventLog({
      abi: POUR_ALPHA_VAULT_ABI,
      eventName: 'EpochSettled',
      data: settledData,
      topics: [toEventSelector(settledEv), `0x${(7n).toString(16).padStart(64, '0')}`],
    });
    expect(decodedSettled.args.epochId).toBe(7n);
    expect(decodedSettled.args.managerFeeKntq).toBe(3n * 10n ** 18n);
    expect(decodedSettled.args.burnFeeKntq).toBe(1n * 10n ** 18n);

    const floorErr = encodeErrorResult({
      abi: POUR_ALPHA_VAULT_ABI,
      errorName: 'ManagerFloorViolated',
    });
    expect(decodeErrorResult({ abi: POUR_ALPHA_VAULT_ABI, data: floorErr }).errorName).toBe('ManagerFloorViolated');

    const safeErr = encodeErrorResult({
      abi: POUR_ALPHA_VAULT_FACTORY_ABI,
      errorName: 'SafeERC20FailedOperation',
      args: [token],
    });
    const decodedSafe = decodeErrorResult({ abi: POUR_ALPHA_VAULT_FACTORY_ABI, data: safeErr });
    expect(decodedSafe.errorName).toBe('SafeERC20FailedOperation');
    expect(decodedSafe.args).toEqual([token]);
  });
});

describe('PourDeploymentContracts pourAlphaVaultFactory config field', () => {
  it('defaults pourAlphaVaultFactory to null for legacy gen-a/gen-b/empty/zeroAddress entries and checksums valid addresses', () => {
    const factoryRaw = '0xabcdef0123456789abcdef0123456789abcdef02';
    const raw = JSON.stringify([
      {
        id: 'gen-a',
        startBlock: 100,
        isDefault: false,
        contracts: makeBaseDeploymentContracts('11'),
      },
      {
        id: 'gen-b',
        startBlock: 200,
        isDefault: false,
        contracts: {
          ...makeBaseDeploymentContracts('22'),
          pourAlphaVaultFactory: '',
        },
      },
      {
        id: 'zero-factory',
        startBlock: 250,
        isDefault: false,
        contracts: {
          ...makeBaseDeploymentContracts('33'),
          pourAlphaVaultFactory: zeroAddress,
        },
      },
      {
        id: 'v5',
        startBlock: 300,
        isDefault: true,
        contracts: {
          ...makeBaseDeploymentContracts('44'),
          pourAlphaVaultFactory: factoryRaw,
        },
      },
    ]);

    const deployments = parsePourDeploymentsJson(raw);
    expect(deployments[0]!.contracts.pourAlphaVaultFactory).toBeNull();
    expect(deployments[1]!.contracts.pourAlphaVaultFactory).toBeNull();
    expect(deployments[2]!.contracts.pourAlphaVaultFactory).toBeNull();
    expect(deployments[3]!.contracts.pourAlphaVaultFactory).toBe(getAddress(factoryRaw));

    // Existing callers constructing PourDeploymentContracts without pourAlphaVaultFactory must typecheck cleanly
    const legacyLiteral: PourDeploymentContracts = {
      launchFactory: getAddress('0x1100000000000000000000000000000000000001'),
      launchHook: getAddress('0x1100000000000000000000000000000000000002'),
      zapRouter: getAddress('0x1100000000000000000000000000000000000003'),
      dividendVault: getAddress('0x1100000000000000000000000000000000000004'),
      socialFeeVault: getAddress('0x1100000000000000000000000000000000000005'),
      referralVault: getAddress('0x1100000000000000000000000000000000000006'),
      dailyArena: getAddress('0x1100000000000000000000000000000000000007'),
      pourBuybackVault: null,
      assetRegistry: null,
      hardAssetFiller: null,
      memeTokenImpl: null,
      montraRegistry: null,
      pourLens: null,
      poolManager: null,
      pourToken: null,
      pourPredict: null,
    };
    expect(legacyLiteral.pourAlphaVaultFactory).toBeUndefined();
  });
});

describe('Alpha Vault pure BigInt math helpers', () => {
  const E18 = 10n ** 18n;

  describe('computeVaultNavPerShare', () => {
    it('returns 1e18 on zero trading/shares and matches Solidity virtual-offset floor division', () => {
      expect(computeVaultNavPerShare(0n, 0n)).toBe(E18);
      expect(computeVaultNavPerShare(100n * E18, 100n * E18)).toBe(E18);

      const trading = 150n * E18;
      const shares = 100n * E18;
      const expected = ((trading + 1_000n) * E18) / (shares + 1_000n);
      expect(computeVaultNavPerShare(trading, shares)).toBe(expected);

      // Verify strict floor rounding on non-divisible ratio
      const oddTrading = 100n * E18 + 1n;
      const oddShares = 3n * E18;
      expect(computeVaultNavPerShare(oddTrading, oddShares)).toBe(
        ((oddTrading + 1_000n) * E18) / (oddShares + 1_000n),
      );
    });

    it('rejects negative inputs', () => {
      expect(() => computeVaultNavPerShare(-1n, 0n)).toThrow(RangeError);
      expect(() => computeVaultNavPerShare(0n, -1n)).toThrow(RangeError);
    });
  });

  describe('computeVaultCapacityRemaining', () => {
    it('computes 10x capacity across seed-only, partial, full, over-cap, and zero manager shares', () => {
      // Seed-only: 100 KNTQ manager equity => 1,000 KNTQ max TVL, 900 KNTQ remaining, 10% fill (1000 bps)
      const seedOnly = computeVaultCapacityRemaining(100n * E18, 100n * E18, 100n * E18);
      expect(seedOnly.managerEquityKntq).toBe(100n * E18);
      expect(seedOnly.maxTvlKntq).toBe(1_000n * E18);
      expect(seedOnly.remainingCapacityKntq).toBe(900n * E18);
      expect(seedOnly.fillBps).toBe(1_000);

      // Partial fill: 500 KNTQ trading, 500 shares, 100 manager active shares => 50% filled
      const partial = computeVaultCapacityRemaining(500n * E18, 500n * E18, 100n * E18);
      expect(partial.managerEquityKntq).toBe(100n * E18);
      expect(partial.maxTvlKntq).toBe(1_000n * E18);
      expect(partial.remainingCapacityKntq).toBe(500n * E18);
      expect(partial.fillBps).toBe(5_000);

      // Full 10x capacity
      const full = computeVaultCapacityRemaining(1_000n * E18, 1_000n * E18, 100n * E18);
      expect(full.remainingCapacityKntq).toBe(0n);
      expect(full.fillBps).toBe(10_000);

      // Over-capacity when manager active shares shrink (e.g., manager queued partial redeem)
      const overCap = computeVaultCapacityRemaining(1_000n * E18, 1_000n * E18, 80n * E18);
      expect(overCap.managerEquityKntq).toBe((80n * E18 * (1_000n * E18 + 1_000n)) / (1_000n * E18 + 1_000n));
      expect(overCap.maxTvlKntq).toBe(800n * E18);
      expect(overCap.remainingCapacityKntq).toBe(0n);
      expect(overCap.fillBps).toBe(10_000);

      // Zero manager shares with empty vault vs non-empty vault
      const zeroEmpty = computeVaultCapacityRemaining(0n, 0n, 0n);
      expect(zeroEmpty).toEqual({
        managerEquityKntq: 0n,
        maxTvlKntq: 0n,
        remainingCapacityKntq: 0n,
        fillBps: 0,
      });

      const zeroWithTvl = computeVaultCapacityRemaining(50n * E18, 50n * E18, 0n);
      expect(zeroWithTvl).toEqual({
        managerEquityKntq: 0n,
        maxTvlKntq: 0n,
        remainingCapacityKntq: 0n,
        fillBps: 10_000,
      });
    });

    it('rejects negative inputs', () => {
      expect(() => computeVaultCapacityRemaining(-1n, 100n, 100n)).toThrow(RangeError);
      expect(() => computeVaultCapacityRemaining(100n, -1n, 100n)).toThrow(RangeError);
      expect(() => computeVaultCapacityRemaining(100n, 100n, -1n)).toThrow(RangeError);
    });
  });

  describe('computeHwmFeePreview', () => {
    it('matches PourAlphaVault._crystallizePerformanceFee exactly when above HWM', () => {
      const trading = 150n * E18;
      const shares = 100n * E18;
      const hwm = E18;

      const preview = computeHwmFeePreview(trading, shares, hwm);
      const expectedNav = ((trading + 1_000n) * E18) / (shares + 1_000n);
      const expectedGrossProfit = ((expectedNav - hwm) * shares) / E18;
      const expectedTotalFee = (expectedGrossProfit * 2_000n) / 10_000n;
      const expectedBurnFee = expectedTotalFee / 4n;
      const expectedManagerFee = expectedTotalFee - expectedBurnFee;
      const expectedPostFeeNav = ((trading - expectedTotalFee + 1_000n) * E18) / (shares + 1_000n);

      expect(preview.navPerShare).toBe(expectedNav);
      expect(preview.grossProfitKntq).toBe(expectedGrossProfit);
      expect(preview.totalFeeKntq).toBe(expectedTotalFee);
      expect(preview.burnFeeKntq).toBe(expectedBurnFee);
      expect(preview.managerFeeKntq).toBe(expectedManagerFee);
      expect(preview.managerFeeKntq + preview.burnFeeKntq).toBe(preview.totalFeeKntq);
      expect(preview.postFeeNavPerShare).toBe(expectedPostFeeNav);
      expect(preview.postFeeNavPerShare).toBeGreaterThan(hwm);
      expect(preview.postFeeNavPerShare).toBeLessThan(preview.navPerShare);
    });

    it('routes indivisible totalFee remainder to managerFeeKntq identically to Solidity (burn = total / 4)', () => {
      const preview = computeHwmFeePreview(100_000_000_000_000_000_007n, 50_000_000_000_000_000_000n, E18);
      expect(preview.burnFeeKntq).toBe(preview.totalFeeKntq / 4n);
      expect(preview.managerFeeKntq).toBe(preview.totalFeeKntq - preview.burnFeeKntq);
    });

    it('returns zero fees when at HWM, below HWM, or when totalShares is zero', () => {
      const atHwm = computeHwmFeePreview(100n * E18, 100n * E18, E18);
      expect(atHwm).toEqual({
        navPerShare: E18,
        grossProfitKntq: 0n,
        totalFeeKntq: 0n,
        managerFeeKntq: 0n,
        burnFeeKntq: 0n,
        postFeeNavPerShare: E18,
      });

      const belowHwm = computeHwmFeePreview(80n * E18, 100n * E18, E18);
      expect(belowHwm.totalFeeKntq).toBe(0n);
      expect(belowHwm.managerFeeKntq).toBe(0n);
      expect(belowHwm.burnFeeKntq).toBe(0n);
      expect(belowHwm.grossProfitKntq).toBe(0n);
      expect(belowHwm.postFeeNavPerShare).toBe(belowHwm.navPerShare);

      const zeroShares = computeHwmFeePreview(50n * E18, 0n, E18);
      expect(zeroShares.totalFeeKntq).toBe(0n);
      expect(zeroShares.managerFeeKntq).toBe(0n);
      expect(zeroShares.burnFeeKntq).toBe(0n);
      expect(zeroShares.grossProfitKntq).toBe(0n);
      expect(zeroShares.postFeeNavPerShare).toBe(zeroShares.navPerShare);
    });

    it('rejects negative inputs', () => {
      expect(() => computeHwmFeePreview(-1n, 100n, E18)).toThrow(RangeError);
      expect(() => computeHwmFeePreview(100n, -1n, E18)).toThrow(RangeError);
      expect(() => computeHwmFeePreview(100n, 100n, -1n)).toThrow(RangeError);
    });
  });
});

describe('Alpha Vault Zod schemas', () => {
  const vaultAddr = '0x1111111111111111111111111111111111111111';
  const managerAddr = '0x2222222222222222222222222222222222222222';
  const operatorAddr = '0x3333333333333333333333333333333333333333';
  const tokenAddr = '0x4444444444444444444444444444444444444444';
  const userAddr = '0x5555555555555555555555555555555555555555';

  const validSummary = {
    deployment: 'v5',
    address: vaultAddr,
    name: 'KNTQ Alpha AI',
    manager: managerAddr,
    operator: operatorAddr,
    isAiAgent: true,
    managerSeedKntq: '1000000000000000000000',
    maxTokenWeightBps: 2000,
    dailyDrawdownLimitBps: 1500,
    minTokenAgeSec: 300,
    tradingKntq: '6000000000000000000000',
    totalOpenCostBasisKntq: '1500000000000000000000',
    tvlKntq: '7500000000000000000000',
    totalShares: '6000000000000000000000',
    managerShares: '1000000000000000000000',
    navPerShare: '1250000000000000000',
    highWaterMarkNavPerShare: '1200000000000000000',
    epochId: 4,
    tradeCount: 18,
    openPositionsCount: 2,
    operatorPaused: false,
    roiBps: 2500,
    roi7dBps: 1420,
    maxDrawdownBps: 450,
    capacityFillBps: 6000,
    sparkline: [1.0, 1.05, 1.12, 1.25],
    createdAt: 1_750_000_000,
    updatedAt: 1_750_100_000,
  };

  const validKpi = {
    minTvlKntq: '5000000000000000000000',
    minTrades: 10,
    ai: {
      qualifiedCount: 3,
      avgRoi7dBps: 1650,
      totalTvlKntq: '25000000000000000000000',
      totalTrades: 84,
    },
    human: {
      qualifiedCount: 4,
      avgRoi7dBps: -210,
      totalTvlKntq: '31000000000000000000000',
      totalTrades: 61,
    },
  };

  const validPosition = {
    token: tokenAddr,
    symbol: 'GOLD',
    name: 'Gold Bullion',
    tokenBalance: '50000000000000000000000',
    costBasisKntq: '1500000000000000000000',
    weightBps: 2000,
    updatedAt: 1_750_090_000,
  };

  const validTrade = {
    id: `${vaultAddr}:0x01:0`,
    vaultAddress: vaultAddr,
    caller: operatorAddr,
    token: tokenAddr,
    symbol: 'GOLD',
    isBuy: true,
    amountIn: '1500000000000000000000',
    amountOut: '50000000000000000000000',
    tradingKntqAfter: '6000000000000000000000',
    openPositionsCount: 2,
    txHash: zeroHash,
    blockNumber: 30_123_456,
    timestamp: 1_750_090_000,
  };

  const validSnapshot = {
    timestamp: 1_750_080_000,
    blockNumber: 30_120_000,
    epochId: 4,
    navPerShare: '1250000000000000000',
    tradingKntq: '6000000000000000000000',
    totalOpenCostBasisKntq: '1500000000000000000000',
    tvlKntq: '7500000000000000000000',
  };

  const validUserPosition = {
    vaultAddress: vaultAddr,
    vaultName: 'KNTQ Alpha AI',
    isAiAgent: true,
    deployment: 'v5',
    shares: '500000000000000000000',
    estimatedKntqValue: '625000000000000000000',
    shareUnlockAt: 1_750_186_400,
    pendingDepositKntq: '0',
    pendingRedeemShares: '100000000000000000000',
    redeemRequestedAt: 1_750_050_000,
    claimableRedeemKntq: '125000000000000000000',
    managerFeeClaimable: '0',
    emergencyExitReady: false,
    emergencyExitAt: 1_750_222_800,
  };

  it('parses valid list, detail, user positions, and WS events', () => {
    expect(alphaVaultSummarySchema.parse(validSummary).name).toBe('KNTQ Alpha AI');
    expect(alphaVaultHumansVsAiKpiSchema.parse(validKpi).human.avgRoi7dBps).toBe(-210);
    expect(
      alphaVaultListResponseSchema.parse({
        vaults: [validSummary],
        kpi: validKpi,
        total: 1,
      }).total,
    ).toBe(1);

    expect(alphaVaultPositionSchema.parse(validPosition).symbol).toBe('GOLD');
    expect(alphaVaultTradeSchema.parse(validTrade).isBuy).toBe(true);
    expect(alphaVaultSnapshotSchema.parse(validSnapshot).epochId).toBe(4);
    expect(
      alphaVaultDetailResponseSchema.parse({
        vault: validSummary,
        positions: [validPosition],
        trades: [validTrade],
        snapshots: [validSnapshot],
        pendingDepositsKntq: '250000000000000000000',
        pendingRedeemShares: '100000000000000000000',
      }).positions,
    ).toHaveLength(1);

    expect(alphaVaultUserPositionSchema.parse(validUserPosition).emergencyExitReady).toBe(false);
    expect(
      alphaVaultUserResponseSchema.parse({
        account: userAddr,
        positions: [validUserPosition],
        totalClaimableKntq: '125000000000000000000',
        totalEstimatedKntq: '625000000000000000000',
      }).positions,
    ).toHaveLength(1);

    for (const type of ['vault_trade', 'vault_settled', 'vault_paused'] as const) {
      expect(
        alphaVaultWsEventSchema.parse({
          type,
          deployment: 'v5',
          vaultAddress: vaultAddr,
          blockNumber: 30_123_456,
          timestamp: 1_750_090_000,
          payload: { epochId: 4 },
        }).type,
      ).toBe(type);
    }
  });

  it('rejects malformed addresses, negative uint strings, out-of-range fields, and unknown WS event types', () => {
    expect(() => alphaVaultSummarySchema.parse({ ...validSummary, address: 'not-an-address' })).toThrow();
    expect(() => alphaVaultSummarySchema.parse({ ...validSummary, tvlKntq: '-100' })).toThrow();
    expect(() => alphaVaultSummarySchema.parse({ ...validSummary, openPositionsCount: 9 })).toThrow();
    expect(() => alphaVaultSummarySchema.parse({ ...validSummary, capacityFillBps: 10_001 })).toThrow();
    expect(() => alphaVaultTradeSchema.parse({ ...validTrade, txHash: '0x1234' })).toThrow();
    expect(() => alphaVaultUserPositionSchema.parse({ ...validUserPosition, shares: '1.5' })).toThrow();
    expect(() =>
      alphaVaultWsEventSchema.parse({
        type: 'vault_created',
        deployment: 'v5',
        vaultAddress: vaultAddr,
        blockNumber: 1,
        timestamp: 1,
        payload: {},
      }),
    ).toThrow();
  });
});
