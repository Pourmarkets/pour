import { type Address, getAddress, zeroAddress } from 'viem';
import { z } from 'zod';
import { AddressSchema } from './schemas.js';

export const DEFAULT_DEPLOYMENT_ID = 'v4' as const;

export const DeploymentIdSchema = z
  .string()
  .trim()
  .min(1, 'Deployment id must be non-empty')
  .max(32, 'Deployment id must be at most 32 characters')
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'Deployment id must use lowercase alphanumeric characters and hyphens');

const OptionalAddressSchema = z
  .union([AddressSchema, z.literal(''), z.null(), z.undefined()])
  .transform((value): Address | null => {
    if (!value) return null;
    const normalized = getAddress(value);
    return normalized === zeroAddress ? null : normalized;
  });

const NonZeroAddressSchema = AddressSchema.refine(
  (addr) => getAddress(addr) !== zeroAddress,
  'Deployment contract address must be non-zero',
).transform((addr) => getAddress(addr));

const RawDeploymentContractsSchema = z.object({
  launchFactory: NonZeroAddressSchema,
  launchHook: NonZeroAddressSchema,
  zapRouter: NonZeroAddressSchema,
  dividendVault: NonZeroAddressSchema,
  socialFeeVault: NonZeroAddressSchema,
  referralVault: NonZeroAddressSchema,
  dailyArena: NonZeroAddressSchema,
  pourBuybackVault: OptionalAddressSchema.default(null),
  assetRegistry: OptionalAddressSchema.default(null),
  hardAssetFiller: OptionalAddressSchema.default(null),
  memeTokenImpl: OptionalAddressSchema.default(null),
  montraRegistry: OptionalAddressSchema.default(null),
  pourLens: OptionalAddressSchema.default(null),
  poolManager: OptionalAddressSchema.default(null),
  pourToken: OptionalAddressSchema.default(null),
  pourPredict: OptionalAddressSchema.default(null),
  pourAlphaVaultFactory: OptionalAddressSchema.default(null),
});

const RawStartBlockSchema = z
  .union([z.bigint(), z.number().int().nonnegative(), z.string().regex(/^\d+$/)])
  .default(0n)
  .transform((value) => BigInt(value));

const RawPourDeploymentSchema = z.object({
  id: DeploymentIdSchema,
  startBlock: RawStartBlockSchema,
  isDefault: z.boolean().optional(),
  supportsCto: z.boolean().default(false),
  supportsMultiAssetArena: z.boolean().default(false),
  supportsAutoPushTeamFees: z.boolean().default(false),
  contracts: RawDeploymentContractsSchema,
});

export interface PourDeploymentContracts {
  readonly launchFactory: Address;
  readonly launchHook: Address;
  readonly zapRouter: Address;
  readonly dividendVault: Address;
  readonly socialFeeVault: Address;
  readonly referralVault: Address;
  readonly dailyArena: Address;
  readonly pourBuybackVault: Address | null;
  readonly assetRegistry: Address | null;
  readonly hardAssetFiller: Address | null;
  readonly memeTokenImpl: Address | null;
  readonly montraRegistry: Address | null;
  readonly pourLens: Address | null;
  readonly poolManager: Address | null;
  readonly pourToken: Address | null;
  readonly pourPredict: Address | null;
  readonly pourAlphaVaultFactory?: Address | null;
}

export interface PourDeploymentConfig {
  readonly id: string;
  readonly startBlock: bigint;
  readonly isDefault: boolean;
  readonly supportsCto: boolean;
  readonly supportsMultiAssetArena: boolean;
  readonly supportsAutoPushTeamFees: boolean;
  readonly contracts: PourDeploymentContracts;
}

/**
 * Parses and validates `POUR_DEPLOYMENTS_JSON` / `NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON`.
 * Enforces unique deployment ids, unique factory/hook addresses, and exactly one default deployment.
 */
export function parsePourDeploymentsJson(
  rawJson: string,
  envVarName = 'POUR_DEPLOYMENTS_JSON',
): readonly PourDeploymentConfig[] {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawJson);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${envVarName} contains invalid JSON: ${detail}`);
  }

  const parsedList = z.array(RawPourDeploymentSchema).min(1, `${envVarName} must contain at least one deployment`).parse(decoded);

  const seenIds = new Set<string>();
  const seenHooks = new Set<string>();
  const seenFactories = new Set<string>();

  const normalized: PourDeploymentConfig[] = parsedList.map((entry) => {
    if (seenIds.has(entry.id)) {
      throw new Error(`${envVarName} contains duplicate deployment id "${entry.id}"`);
    }
    seenIds.add(entry.id);

    const hookKey = entry.contracts.launchHook.toLowerCase();
    if (seenHooks.has(hookKey)) {
      throw new Error(`${envVarName} contains duplicate launchHook address ${entry.contracts.launchHook}`);
    }
    seenHooks.add(hookKey);

    const factoryKey = entry.contracts.launchFactory.toLowerCase();
    if (seenFactories.has(factoryKey)) {
      throw new Error(`${envVarName} contains duplicate launchFactory address ${entry.contracts.launchFactory}`);
    }
    seenFactories.add(factoryKey);

    return {
      id: entry.id,
      startBlock: entry.startBlock,
      isDefault: entry.isDefault ?? (parsedList.length === 1),
      supportsCto: entry.supportsCto,
      supportsMultiAssetArena: entry.supportsMultiAssetArena,
      supportsAutoPushTeamFees: entry.supportsAutoPushTeamFees,
      contracts: entry.contracts,
    };
  });

  const defaults = normalized.filter((item) => item.isDefault);
  if (defaults.length !== 1) {
    throw new Error(
      `${envVarName} must specify exactly one deployment with isDefault=true (found ${defaults.length})`,
    );
  }

  return normalized;
}

/** Returns the default deployment (new launches & default protocol views). */
export function getDefaultDeployment<T extends { readonly isDefault: boolean }>(
  deployments: readonly T[],
): T {
  const found = deployments.find((entry) => entry.isDefault);
  if (!found) {
    throw new Error('No default deployment configured');
  }
  return found;
}

/** Finds a configured deployment by its internal id, returning `null` if unknown. */
export function getDeploymentById<T extends { readonly id: string }>(
  deployments: readonly T[],
  id: string | null | undefined,
): T | null {
  if (!id) return null;
  const trimmed = id.trim();
  return deployments.find((entry) => entry.id === trimmed) ?? null;
}

/** Resolves a deployment by id, falling back to the default deployment when absent or unknown. */
export function resolveDeployment<T extends { readonly id: string; readonly isDefault: boolean }>(
  deployments: readonly T[],
  id: string | null | undefined,
): T {
  return getDeploymentById(deployments, id) ?? getDefaultDeployment(deployments);
}
