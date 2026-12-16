'use client';

import { normalizeXHandle } from '@pour/shared';
import { useEffect, useMemo, useState } from 'react';
import { type Address, getAddress } from 'viem';
import {
  DIVIDEND_CHECKING_MESSAGE,
  type LaunchDividendRewardOption,
  type TeamSplitRowInput,
  type VaultModeId,
  formatTeamSplitsTextarea,
  getLaunchDividendRewardOptions,
  groupLaunchDividendRewardOptions,
  parseTeamSplitsTextarea,
  validateTeamSplits,
} from '@/lib/launch';

const LAUNCH_VAULT_MODES: readonly {
  readonly id: 0 | 1 | 2 | 3 | 4;
  readonly title: string;
  readonly subtitle: string;
}[] = [
  {
    id: 0,
    title: 'Holder dividends',
    subtitle: 'Paid in a real asset',
  },
  {
    id: 1,
    title: 'X account vault',
    subtitle: 'An X account claims it',
  },
  {
    id: 2,
    title: 'Half and half',
    subtitle: 'Holders and an X account',
  },
  {
    id: 3,
    title: 'Buy back and burn',
    subtitle: 'Burns the token',
  },
  {
    id: 4,
    title: 'Team split',
    subtitle: 'Up to 5 wallets',
  },
] as const;

export interface VaultModeSelectorProps {
  readonly vaultMode: VaultModeId;
  readonly onVaultModeChange: (mode: VaultModeId) => void;
  readonly quoteAsset: Address;
  readonly dividendRewardAsset: Address | null;
  readonly onDividendRewardAssetChange: (asset: Address) => void;
  readonly rewardOptions?: readonly LaunchDividendRewardOption[];
  readonly enabledRewardAddresses?: ReadonlySet<string> | null;
  readonly payableRewardAddresses?: ReadonlySet<string> | null;
  readonly availabilityReady?: boolean;
  readonly isCheckingAvailability?: boolean;
  readonly onRetryAvailability?: () => void;
  readonly rewardUnavailableMessage?: string | null;
  readonly xHandle: string;
  readonly onXHandleChange: (raw: string) => void;
  readonly teamSplits: readonly TeamSplitRowInput[];
  readonly onTeamSplitsChange: (rows: readonly TeamSplitRowInput[]) => void;
  readonly className?: string;
}

/** Reference-matched fee routing selector (modes 0–4) with pair-scoped dividend rewards, X vault, and team split textarea. */
export function VaultModeSelector({
  vaultMode,
  onVaultModeChange,
  quoteAsset,
  dividendRewardAsset,
  onDividendRewardAssetChange,
  rewardOptions: rewardOptionsProp,
  enabledRewardAddresses,
  payableRewardAddresses,
  availabilityReady,
  isCheckingAvailability = false,
  onRetryAvailability,
  rewardUnavailableMessage,
  xHandle,
  onXHandleChange,
  teamSplits,
  onTeamSplitsChange,
  className = '',
}: VaultModeSelectorProps) {
  const [teamText, setTeamText] = useState<string>(() => formatTeamSplitsTextarea(teamSplits));

  useEffect(() => {
    const formatted = formatTeamSplitsTextarea(teamSplits);
    if (formatted.length === 0 && teamText.trim().length > 0) {
      return;
    }
    const parsedCurrent = parseTeamSplitsTextarea(teamText);
    const sameLength = parsedCurrent.length === teamSplits.length;
    const sameValues =
      sameLength &&
      parsedCurrent.every(
        (row, idx) =>
          row.account === teamSplits[idx]?.account && row.bps === teamSplits[idx]?.bps,
      );
    if (!sameValues && formatted.length > 0 && teamText.trim().length === 0) {
      setTeamText(formatted);
    }
  }, [teamSplits, teamText]);

  const usesDividends = vaultMode === 0 || vaultMode === 2;
  const usesXEscrow = vaultMode === 1 || vaultMode === 2;
  const usesTeamSplits = vaultMode === 4;

  const isAvailabilityReady =
    availabilityReady ??
    (rewardOptionsProp !== undefined
      ? true
      : enabledRewardAddresses != null && payableRewardAddresses != null);

  const rewardOptions = useMemo(() => {
    if (!isAvailabilityReady) {
      return [];
    }
    return (
      rewardOptionsProp ??
      getLaunchDividendRewardOptions(
        quoteAsset,
        enabledRewardAddresses,
        payableRewardAddresses,
      )
    );
  }, [
    enabledRewardAddresses,
    isAvailabilityReady,
    payableRewardAddresses,
    quoteAsset,
    rewardOptionsProp,
  ]);

  const rewardGroups = useMemo(
    () => groupLaunchDividendRewardOptions(rewardOptions),
    [rewardOptions],
  );

  const selectedReward = useMemo(() => {
    if (!dividendRewardAsset) return null;
    const normalizedReward = getAddress(dividendRewardAsset);
    return (
      rewardOptions.find((option) => getAddress(option.address) === normalizedReward) ?? null
    );
  }, [dividendRewardAsset, rewardOptions]);

  const xValidation = useMemo(() => {
    const trimmed = xHandle.trim();
    if (trimmed.length === 0) {
      return { valid: false, normalized: '', error: null as string | null };
    }
    try {
      const normalized = normalizeXHandle(trimmed);
      return { valid: true, normalized, error: null };
    } catch {
      return {
        valid: false,
        normalized: '',
        error: 'Enter 1–15 letters, numbers, or underscores.',
      };
    }
  }, [xHandle]);

  const teamValidation = useMemo(() => {
    if (teamText.trim().length === 0) {
      return { valid: false, error: null as string | null };
    }
    const result = validateTeamSplits(teamSplits);
    return { valid: result.valid, error: result.error };
  }, [teamSplits, teamText]);

  function handleTeamTextChange(nextText: string): void {
    setTeamText(nextText);
    onTeamSplitsChange(parseTeamSplitsTextarea(nextText));
  }

  return (
    <div className={className}>
      <div className="pour-opts" role="radiogroup" aria-label="Fee destination mode">
        {LAUNCH_VAULT_MODES.map((mode) => {
          const checked = vaultMode === mode.id;
          return (
            <label key={mode.id} className="pour-opt">
              <input
                type="radio"
                name="mode"
                value={String(mode.id)}
                checked={checked}
                onChange={() => onVaultModeChange(mode.id)}
              />
              <span>
                {mode.title}
                <small>{mode.subtitle}</small>
              </span>
            </label>
          );
        })}
      </div>

      {usesDividends && (
        <div
          className={`pour-fl mt-4 ${!isAvailabilityReady ? 'opacity-70' : ''}`.trim()}
          aria-disabled={!isAvailabilityReady || undefined}
        >
          <span className="pour-lb" id="launch-reward-asset-label">
            Pay holders in
          </span>
          {!isAvailabilityReady ? (
            <div
              role="status"
              data-testid="dividend-availability-checking"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3.5 py-3 text-xs text-[var(--ink2)]"
            >
              <span>{DIVIDEND_CHECKING_MESSAGE}</span>
              {onRetryAvailability && (
                <button
                  type="button"
                  onClick={onRetryAvailability}
                  disabled={isCheckingAvailability}
                  className="pour-btn pour-btn-sm disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isCheckingAvailability ? 'Checking…' : 'Retry'}
                </button>
              )}
            </div>
          ) : rewardOptions.length === 0 ? (
            <small>No dividend reward assets are enabled on this network yet.</small>
          ) : (
            <>
              <div
                className="pour-pairs"
                role="radiogroup"
                aria-labelledby="launch-reward-asset-label"
              >
                {rewardGroups.map((group) => (
                  <div key={group.label} className="pour-pairs-grp">
                    <span>{group.label}</span>
                    <div className="pour-opts">
                      {group.items.map((option) => {
                        const checked =
                          selectedReward !== null &&
                          getAddress(selectedReward.address) === getAddress(option.address);
                        return (
                          <label key={option.address} className="pour-opt">
                            <input
                              type="radio"
                              name="asset"
                              value={option.address}
                              checked={checked}
                              onChange={() =>
                                onDividendRewardAssetChange(getAddress(option.address))
                              }
                            />
                            <span>
                              {option.label}
                              <small className="font-mono">{option.sublabel}</small>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
              {rewardUnavailableMessage ? (
                <p role="alert" className="text-xs font-semibold text-[var(--down)]">
                  {rewardUnavailableMessage}
                </p>
              ) : selectedReward ? (
                <small>
                  {selectedReward.isSameAsPair
                    ? 'Paid in the pair asset, so the fees go straight to holders with no swap.'
                    : `The fees buy ${selectedReward.label} first, then it goes to holders.`}
                </small>
              ) : (
                <small>Pick an asset to pay holders in.</small>
              )}
            </>
          )}
        </div>
      )}

      {usesXEscrow && (
        <div className="pour-fl mt-4">
          <label htmlFor="xh">X account that receives the fees</label>
          <input
            id="xh"
            type="text"
            value={xHandle}
            onChange={(event) => onXHandleChange(event.target.value)}
            placeholder="@handle"
            maxLength={16}
            autoComplete="off"
          />
          <small>
            {xValidation.valid
              ? `Locked for @${xValidation.normalized}. They claim it by proving they own the account.`
              : 'They claim it by proving they own the account.'}
          </small>
          {xValidation.error && (
            <p role="alert" className="text-xs font-semibold text-[var(--down)]">
              {xValidation.error}
            </p>
          )}
        </div>
      )}

      {usesTeamSplits && (
        <div className="pour-fl mt-4">
          <label htmlFor="tw">Wallets and shares</label>
          <textarea
            id="tw"
            value={teamText}
            onChange={(event) => handleTeamTextChange(event.target.value)}
            placeholder={'0x... 50\n0x... 50'}
            spellCheck={false}
          />
          <small>One wallet per line with its share. Shares must add up to 100.</small>
          {teamValidation.error && (
            <p role="alert" className="text-xs font-semibold text-[var(--down)]">
              {teamValidation.error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
