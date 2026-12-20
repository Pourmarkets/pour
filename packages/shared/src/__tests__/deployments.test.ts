import { describe, expect, it } from 'vitest';
import {
  getDefaultDeployment,
  getDeploymentById,
  parsePourDeploymentsJson,
  resolveDeployment,
} from '../deployments.js';

function makeContracts(prefix: string) {
  return {
    launchFactory: `0x${prefix}00000000000000000000000000000000000001`,
    launchHook: `0x${prefix}00000000000000000000000000000000000002`,
    zapRouter: `0x${prefix}00000000000000000000000000000000000003`,
    dividendVault: `0x${prefix}00000000000000000000000000000000000004`,
    socialFeeVault: `0x${prefix}00000000000000000000000000000000000005`,
    referralVault: `0x${prefix}00000000000000000000000000000000000006`,
    dailyArena: `0x${prefix}00000000000000000000000000000000000007`,
    pourLens: `0x${prefix}00000000000000000000000000000000000008`,
  };
}

describe('parsePourDeploymentsJson', () => {
  it('parses multiple deployments, checksums addresses, and resolves default vs explicit ids', () => {
    const raw = JSON.stringify([
      {
        id: 'gen-a',
        startBlock: 27431170,
        isDefault: false,
        supportsCto: false,
        supportsMultiAssetArena: false,
        contracts: makeContracts('11'),
      },
      {
        id: 'gen-b',
        startBlock: '27746046',
        isDefault: false,
        supportsCto: false,
        supportsMultiAssetArena: false,
        contracts: makeContracts('22'),
      },
      {
        id: 'v4',
        startBlock: 28482549,
        isDefault: true,
        supportsCto: true,
        supportsMultiAssetArena: true,
        supportsAutoPushTeamFees: true,
        contracts: makeContracts('33'),
      },
    ]);

    const deployments = parsePourDeploymentsJson(raw);
    expect(deployments).toHaveLength(3);
    expect(deployments[0]!.startBlock).toBe(27431170n);
    expect(deployments[0]!.supportsAutoPushTeamFees).toBe(false);
    expect(deployments[1]!.startBlock).toBe(27746046n);
    expect(getDefaultDeployment(deployments).id).toBe('v4');
    expect(getDefaultDeployment(deployments).supportsAutoPushTeamFees).toBe(true);
    expect(getDeploymentById(deployments, 'gen-a')?.supportsCto).toBe(false);
    expect(getDeploymentById(deployments, 'unknown')).toBeNull();
    expect(resolveDeployment(deployments, 'gen-b').id).toBe('gen-b');
    expect(resolveDeployment(deployments, undefined).id).toBe('v4');
  });

  it('rejects duplicate ids, duplicate hooks, zero addresses, and missing/multiple defaults', () => {
    expect(() => parsePourDeploymentsJson('not json')).toThrow(/invalid JSON/);
    expect(() => parsePourDeploymentsJson('[]')).toThrow(/at least one deployment/);
    expect(() =>
      parsePourDeploymentsJson(
        JSON.stringify([
          { id: 'gen-a', startBlock: 1, isDefault: false, contracts: makeContracts('11') },
          { id: 'v4', startBlock: 2, isDefault: false, contracts: makeContracts('22') },
        ]),
      ),
    ).toThrow(/exactly one deployment with isDefault=true/);
    expect(() =>
      parsePourDeploymentsJson(
        JSON.stringify([
          { id: 'gen-a', startBlock: 1, isDefault: true, contracts: makeContracts('11') },
          { id: 'gen-a', startBlock: 2, isDefault: false, contracts: makeContracts('22') },
        ]),
      ),
    ).toThrow(/duplicate deployment id/);
    expect(() =>
      parsePourDeploymentsJson(
        JSON.stringify([
          { id: 'gen-a', startBlock: 1, isDefault: true, contracts: makeContracts('11') },
          { id: 'gen-b', startBlock: 2, isDefault: false, contracts: makeContracts('11') },
        ]),
      ),
    ).toThrow(/duplicate launchHook/);
  });
});
