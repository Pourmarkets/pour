'use client';

import {
  ALPHA_VAULT_MIN_MANAGER_SEED_KNTQ,
  ELYSIUM_ADDRESSES,
  ERC20_ABI,
  POUR_ALPHA_VAULT_FACTORY_ABI,
  getExplorerTxUrl,
} from '@pour/shared';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, ShieldCheck, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  type Address,
  type Hex,
  decodeEventLog,
  getAddress,
  isAddress,
  parseUnits,
  zeroAddress,
} from 'viem';
import {
  useAccount,
  useChainId,
  useReadContracts,
  useSwitchChain,
  useWriteContract,
} from 'wagmi';
import { WalletModal, switchOrAddElysiumChain } from '@/components/layout/WalletModal';
import { EditorialModal } from '@/components/motion/MotionPrimitives';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { getWebConfig } from '@/lib/config';
import { decodeAlphaVaultError, formatKntq } from '@/lib/vaults';

const KNTQ_ADDRESS = getAddress(ELYSIUM_ADDRESSES.KNTQ);
const WALLET_POLL_MS = 18_000;

export interface LaunchVaultModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly factoryAddress: Address;
}

/** Modal flow to approve KNTQ seed capital and deploy a new Human or AI Agent Alpha Vault. */
export function LaunchVaultModal({ open, onClose, factoryAddress }: LaunchVaultModalProps) {
  const titleId = useId();
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const webConfig = getWebConfig();
  const { address, isConnected, chainId: accountChainId, connector: activeConnector } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const { switchChainAsync, isPending: isSwitchingChain } = useSwitchChain();

  const [name, setName] = useState('');
  const [isAiAgent, setIsAiAgent] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [operatorInput, setOperatorInput] = useState('');
  const [seedInput, setSeedInput] = useState('100');
  const [maxWeightPct, setMaxWeightPct] = useState('25');
  const [drawdownPct, setDrawdownPct] = useState('15');
  const [minTokenAgeSec, setMinTokenAgeSec] = useState('900');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [createdVaultAddress, setCreatedVaultAddress] = useState<Address | null>(null);
  const submittingRef = useRef(false);
  const handledApproveHashRef = useRef<Hex | null>(null);
  const handledCreateHashRef = useRef<Hex | null>(null);

  const factoryConfigured = factoryAddress !== zeroAddress;
  const walletReady = mounted && isConnected && Boolean(address);
  const onConfiguredChain = chainId === webConfig.chainId;

  const walletContracts = useMemo(() => {
    if (!open || !walletReady || !address || !factoryConfigured) return [];
    return [
      {
        address: KNTQ_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'balanceOf' as const,
        args: [address] as const,
        chainId: webConfig.chainId,
      },
      {
        address: KNTQ_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'allowance' as const,
        args: [address, factoryAddress] as const,
        chainId: webConfig.chainId,
      },
    ];
  }, [address, factoryAddress, factoryConfigured, open, walletReady, webConfig.chainId]);

  const walletReads = useReadContracts({
    contracts: walletContracts as never,
    query: {
      enabled: walletContracts.length > 0,
      placeholderData: keepPreviousData,
      refetchInterval: walletContracts.length > 0 && isVisible ? WALLET_POLL_MS : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const walletBatch = walletReads.data as
    | readonly { readonly status?: string; readonly result?: unknown }[]
    | undefined;
  const balanceLoaded =
    walletBatch?.[0]?.status === 'success' && typeof walletBatch[0].result === 'bigint';
  const kntqBalanceWei = balanceLoaded ? (walletBatch[0]!.result as bigint) : 0n;
  const allowanceLoaded =
    walletBatch?.[1]?.status === 'success' && typeof walletBatch[1].result === 'bigint';
  const currentAllowanceWei = allowanceLoaded ? (walletBatch[1]!.result as bigint) : 0n;

  const {
    writeContractAsync: writeApproveAsync,
    data: approveTxHash,
    isPending: isApproveWriting,
    reset: resetApprove,
  } = useWriteContract();
  const approveReceipt = useWalletFirstReceipt({
    hash: approveTxHash,
    chainId: webConfig.chainId,
  });

  const {
    writeContractAsync: writeCreateAsync,
    data: createTxHash,
    isPending: isCreateWriting,
    reset: resetCreate,
  } = useWriteContract();
  const createReceipt = useWalletFirstReceipt({
    hash: createTxHash,
    chainId: webConfig.chainId,
  });

  const approveFailed = approveReceipt.isError || approveReceipt.data?.status === 'reverted';
  const approveConfirmed = approveReceipt.isSuccess && !approveFailed;
  const createFailed = createReceipt.isError || createReceipt.data?.status === 'reverted';
  const createConfirmed = createReceipt.isSuccess && !createFailed;

  useEffect(() => {
    if (!approveConfirmed || !approveTxHash || handledApproveHashRef.current === approveTxHash) {
      return;
    }
    handledApproveHashRef.current = approveTxHash;
    void walletReads.refetch();
  }, [approveConfirmed, approveTxHash, walletReads]);

  useEffect(() => {
    if (!createConfirmed || !createTxHash || handledCreateHashRef.current === createTxHash) {
      return;
    }
    handledCreateHashRef.current = createTxHash;
    const logs = createReceipt.data?.logs ?? [];
    for (const log of logs) {
      try {
        const decoded = decodeEventLog({
          abi: POUR_ALPHA_VAULT_FACTORY_ABI,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === 'VaultCreated') {
          setCreatedVaultAddress(decoded.args.vault);
          break;
        }
      } catch {
        // Ignore unrelated logs in the same transaction receipt.
      }
    }
    resetApprove?.();
    void walletReads.refetch();
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.vaultsAll() });
  }, [createConfirmed, createReceipt.data?.logs, createTxHash, queryClient, resetApprove, walletReads]);

  function clearTransientState(): void {
    setFeedback(null);
    setCreatedVaultAddress(null);
    if (!isApproveWriting && !approveReceipt.isLoading) resetApprove?.();
    if (!isCreateWriting && !createReceipt.isLoading) resetCreate?.();
  }

  const trimmedName = name.trim();
  const nameBytes = new TextEncoder().encode(trimmedName).length;
  const nameValid = nameBytes >= 1 && nameBytes <= 48;

  const seedWei = useMemo(() => {
    const trimmed = seedInput.trim();
    if (!trimmed) return 0n;
    try {
      const parsed = parseUnits(trimmed, 18);
      return parsed > 0n ? parsed : 0n;
    } catch {
      return 0n;
    }
  }, [seedInput]);
  const seedValid = seedWei >= ALPHA_VAULT_MIN_MANAGER_SEED_KNTQ;

  const maxWeightBps = useMemo(() => {
    const num = Number.parseFloat(maxWeightPct);
    if (!Number.isFinite(num)) return 0;
    return Math.round(num * 100);
  }, [maxWeightPct]);
  const maxWeightValid = maxWeightBps >= 500 && maxWeightBps <= 2500;

  const drawdownBps = useMemo(() => {
    const num = Number.parseFloat(drawdownPct);
    if (!Number.isFinite(num)) return 0;
    return Math.round(num * 100);
  }, [drawdownPct]);
  const drawdownValid = drawdownBps >= 500 && drawdownBps <= 3000;

  const parsedMinAgeSec = useMemo(() => {
    const trimmed = minTokenAgeSec.trim();
    if (!/^\d+$/.test(trimmed)) return -1;
    const val = Number(trimmed);
    return Number.isSafeInteger(val) ? val : -1;
  }, [minTokenAgeSec]);
  const minAgeValid = parsedMinAgeSec >= 60 && parsedMinAgeSec <= 4_294_967_295;

  const resolvedOperator: Address | null = useMemo(() => {
    if (!isAiAgent) {
      const trimmed = operatorInput.trim();
      if (!trimmed) return address ? getAddress(address) : null;
      if (!isAddress(trimmed)) return null;
      const addr = getAddress(trimmed);
      return addr === zeroAddress ? null : addr;
    }
    const trimmed = operatorInput.trim();
    if (!trimmed || !isAddress(trimmed)) return null;
    const addr = getAddress(trimmed);
    if (addr === zeroAddress) return null;
    if (address && addr.toLowerCase() === address.toLowerCase()) return null;
    return addr;
  }, [address, isAiAgent, operatorInput]);

  const aiOperatorError: string | null = useMemo(() => {
    if (!isAiAgent) return null;
    const trimmed = operatorInput.trim();
    if (!trimmed) {
      return 'AI Agent vaults require a separate operator address.';
    }
    if (!isAddress(trimmed) || getAddress(trimmed) === zeroAddress) {
      return 'Enter a valid non-zero operator wallet address.';
    }
    if (address && getAddress(trimmed).toLowerCase() === address.toLowerCase()) {
      return 'AI Agent vaults require a separate operator address different from your connected wallet.';
    }
    return null;
  }, [address, isAiAgent, operatorInput]);

  const exceedsBalance = walletReady && onConfiguredChain && balanceLoaded && seedWei > kntqBalanceWei;
  const checkingWalletAllowance =
    walletReady && onConfiguredChain && factoryConfigured && (!allowanceLoaded || !balanceLoaded);
  const formValid =
    nameValid &&
    seedValid &&
    maxWeightValid &&
    drawdownValid &&
    minAgeValid &&
    resolvedOperator !== null &&
    !exceedsBalance;
  const needsApproval =
    walletReady &&
    onConfiguredChain &&
    factoryConfigured &&
    formValid &&
    allowanceLoaded &&
    currentAllowanceWei < seedWei;

  const isApproving = isApproveWriting || approveReceipt.isLoading;
  const isCreating = isCreateWriting || createReceipt.isLoading;
  const txBusy = isApproving || isCreating;

  async function handleApprove(): Promise<void> {
    if (submittingRef.current || txBusy || !needsApproval || !factoryConfigured) return;
    clearTransientState();
    submittingRef.current = true;
    try {
      await writeApproveAsync({
        address: KNTQ_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [factoryAddress, seedWei],
      });
    } catch (error) {
      setFeedback(decodeAlphaVaultError(error, 'KNTQ approval failed.'));
    } finally {
      submittingRef.current = false;
    }
  }

  async function handleCreate(): Promise<void> {
    if (submittingRef.current || txBusy) return;
    clearTransientState();
    if (!factoryConfigured) {
      setFeedback('Alpha Vault factory is not configured for this network.');
      return;
    }
    if (!walletReady || !address) {
      setFeedback('Connect your wallet to launch an Alpha Vault.');
      return;
    }
    if (!onConfiguredChain) {
      const switchErr = await switchOrAddElysiumChain({ switchChainAsync, activeConnector });
      if (switchErr) setFeedback(switchErr);
      return;
    }
    if (!formValid || !resolvedOperator) {
      setFeedback(aiOperatorError ?? 'Fix the highlighted vault parameters before launching.');
      return;
    }
    if (checkingWalletAllowance) {
      setFeedback('Checking KNTQ allowance...');
      return;
    }
    if (needsApproval) {
      setFeedback('Approve KNTQ seed capital before creating the vault.');
      return;
    }

    submittingRef.current = true;
    try {
      await writeCreateAsync({
        address: factoryAddress,
        abi: POUR_ALPHA_VAULT_FACTORY_ABI,
        functionName: 'createVault',
        args: [
          trimmedName,
          isAiAgent,
          resolvedOperator,
          seedWei,
          maxWeightBps,
          drawdownBps,
          parsedMinAgeSec,
        ],
      });
    } catch (error) {
      setFeedback(decodeAlphaVaultError(error, 'Vault creation failed.'));
    } finally {
      submittingRef.current = false;
    }
  }

  return (
    <>
    <EditorialModal
      open={open}
      onClose={onClose}
      ariaLabelledBy={titleId}
      maxWidthClass="max-w-xl"
      className="max-h-[90vh] overflow-y-auto rounded-[24px] border-[1.5px] border-[var(--line)] bg-[var(--raise)] p-6 text-[var(--ink)] shadow-2xl"
    >
      <div className="flex items-start justify-between gap-4 border-b border-[var(--line)] pb-4">
        <div>
          <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--pour-accent-text)]">
            KNTQ Alpha Vault Factory
          </p>
          <h2 id={titleId} className="mt-1 font-display text-2xl font-extrabold text-[var(--ink)]">
            Launch Alpha Vault
          </h2>
          <p className="mt-1 text-xs text-[var(--ink2)]">
            Seed at least 100 KNTQ (10% skin-in-the-game unlocks up to 10× external TVL).
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close modal"
          className="pour-wm-close"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {!factoryConfigured ? (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_10%,var(--paper))] p-4 text-xs font-medium text-[var(--down)]"
        >
          Alpha Vault deployment is unavailable until the factory contract is configured on this
          network.
        </div>
      ) : (
        <div className="mt-5 space-y-4">
          {/* Vault Name */}
          <div className="pour-inp">
            <label htmlFor="vault-name-input">Vault Name</label>
            <input
              id="vault-name-input"
              aria-label="Vault Name"
              type="text"
              maxLength={48}
              value={name}
              onChange={(event) => {
                clearTransientState();
                setName(event.target.value);
              }}
              placeholder="e.g. Vortex Quant v2"
            />
          </div>

          {/* Mode Toggle */}
          <div className="space-y-1.5">
            <span className="font-mono text-[11px] font-bold uppercase tracking-wide text-[var(--ink2)]">
              Vault Mode
            </span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={!isAiAgent}
                onClick={() => {
                  clearTransientState();
                  setIsAiAgent(false);
                }}
                className={`cursor-pointer rounded-xl border px-3 py-2.5 text-xs font-bold transition-colors ${
                  !isAiAgent
                    ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--paper)]'
                    : 'border-[var(--line)] bg-[var(--paper)] text-[var(--ink2)] hover:text-[var(--ink)]'
                }`}
              >
                Human Managed
              </button>
              <button
                type="button"
                aria-pressed={isAiAgent}
                onClick={() => {
                  clearTransientState();
                  setIsAiAgent(true);
                }}
                className={`cursor-pointer rounded-xl border px-3 py-2.5 text-xs font-bold transition-colors ${
                  isAiAgent
                    ? 'border-[var(--gold)] bg-[color-mix(in_srgb,var(--gold)_18%,var(--paper))] text-[var(--ink)]'
                    : 'border-[var(--line)] bg-[var(--paper)] text-[var(--ink2)] hover:text-[var(--ink)]'
                }`}
              >
                AI Agent
              </button>
            </div>
          </div>

          {/* Operator Address */}
          <div className="pour-inp">
            <label htmlFor="vault-operator-input">
              {isAiAgent ? 'Operator Address (Required · Separate Bot Key)' : 'Operator Address (Optional)'}
            </label>
            <input
              id="vault-operator-input"
              aria-label="Operator Address"
              type="text"
              value={operatorInput}
              onChange={(event) => {
                clearTransientState();
                setOperatorInput(event.target.value);
              }}
              placeholder={isAiAgent ? '0x... (must differ from manager wallet)' : 'Defaults to your wallet'}
              className="font-mono text-sm"
            />
          </div>
          {aiOperatorError && (
            <p
              data-testid="ai-operator-error"
              role="alert"
              className="text-xs font-semibold text-[var(--down)]"
            >
              {aiOperatorError}
            </p>
          )}

          {/* Seed KNTQ + Risk Params */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="pour-inp">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="vault-seed-input">Manager Seed (KNTQ)</label>
                {walletReady && balanceLoaded && (
                  <span className="font-mono text-[10px] tabular-nums text-[var(--ink2)]">
                    Bal: {formatKntq(kntqBalanceWei, 2)}
                  </span>
                )}
              </div>
              <input
                id="vault-seed-input"
                aria-label="Manager Seed (KNTQ)"
                type="text"
                inputMode="decimal"
                value={seedInput}
                onChange={(event) => {
                  clearTransientState();
                  setSeedInput(event.target.value);
                }}
                placeholder="100"
              />
            </div>

            <div className="pour-inp">
              <label htmlFor="vault-weight-input">Max Weight / Token (%)</label>
              <input
                id="vault-weight-input"
                aria-label="Max Weight per Token (%)"
                type="number"
                min={5}
                max={25}
                step={1}
                value={maxWeightPct}
                onChange={(event) => {
                  clearTransientState();
                  setMaxWeightPct(event.target.value);
                }}
              />
            </div>

            <div className="pour-inp">
              <label htmlFor="vault-dd-input">Daily Drawdown Limit (%)</label>
              <input
                id="vault-dd-input"
                aria-label="Daily Drawdown Breaker (%)"
                type="number"
                min={5}
                max={30}
                step={1}
                value={drawdownPct}
                onChange={(event) => {
                  clearTransientState();
                  setDrawdownPct(event.target.value);
                }}
              />
            </div>

            <div className="pour-inp">
              <label htmlFor="vault-age-input">Min Token Age (sec)</label>
              <input
                id="vault-age-input"
                aria-label="Min Token Age (sec)"
                type="number"
                min={60}
                step={60}
                value={minTokenAgeSec}
                onChange={(event) => {
                  clearTransientState();
                  setMinTokenAgeSec(event.target.value);
                }}
              />
            </div>
          </div>

          {trimmedName.length > 0 && nameBytes > 48 && (
            <p role="alert" className="text-xs font-semibold text-[var(--down)]">
              Vault name must be 48 UTF-8 bytes or fewer ({nameBytes}/48 bytes).
            </p>
          )}
          {!seedValid && (
            <p role="alert" className="text-xs font-semibold text-[var(--down)]">
              Manager seed must be at least 100 KNTQ.
            </p>
          )}
          {exceedsBalance && (
            <p role="alert" className="text-xs font-semibold text-[var(--down)]">
              Insufficient KNTQ balance for this manager seed.
            </p>
          )}
          {(!maxWeightValid || !drawdownValid || !minAgeValid) && (
            <p role="alert" className="text-xs font-semibold text-[var(--down)]">
              Guardrails must stay within 5%-25% token weight, 5%-30% daily drawdown, and an
              integer 60s to 4,294,967,295s token age.
            </p>
          )}

          {/* Feedback & Receipts */}
          {feedback && (
            <div
              role="alert"
              className="rounded-xl border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
            >
              {feedback}
            </div>
          )}

          {approveTxHash &&
            (approveFailed ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{approveReceipt.error?.message ?? 'KNTQ approval reverted on-chain.'}</span>
                </span>
                <a
                  href={getExplorerTxUrl(approveTxHash, webConfig.chainId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline"
                >
                  <span>Explorer</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            ) : (
              <div
                role="status"
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--up)]/30 bg-[color-mix(in_srgb,var(--up)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--up)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{approveConfirmed ? 'KNTQ approved!' : 'Approving KNTQ...'}</span>
                </span>
                <a
                  href={getExplorerTxUrl(approveTxHash, webConfig.chainId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline"
                >
                  <span>Explorer</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            ))}

          {createTxHash &&
            (createFailed ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{createReceipt.error?.message ?? 'Vault creation reverted on-chain.'}</span>
                </span>
                <a
                  href={getExplorerTxUrl(createTxHash, webConfig.chainId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline"
                >
                  <span>Explorer</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            ) : (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--up)]/30 bg-[color-mix(in_srgb,var(--up)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--up)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{createConfirmed ? 'Alpha Vault launched!' : 'Launching Alpha Vault...'}</span>
                </span>
                <div className="flex items-center gap-3 font-mono">
                  {createdVaultAddress && (
                    <Link
                      href={`/vaults/${createdVaultAddress}`}
                      onClick={onClose}
                      className="underline"
                    >
                      Open vault
                    </Link>
                  )}
                  <a
                    href={getExplorerTxUrl(createTxHash, webConfig.chainId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 underline"
                  >
                    <span>Explorer</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              </div>
            ))}

          {/* Actions */}
          <div className="flex flex-col gap-2 pt-2">
            {needsApproval && (
              <button
                type="button"
                disabled={txBusy}
                onClick={() => {
                  void handleApprove();
                }}
                className="pour-btn pour-btn-sm w-full disabled:cursor-not-allowed disabled:opacity-60"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>{isApproving ? 'Approving KNTQ...' : 'Approve KNTQ'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={
                !factoryConfigured ||
                isSwitchingChain ||
                (walletReady &&
                  onConfiguredChain &&
                  (txBusy || checkingWalletAllowance || !formValid || needsApproval))
              }
              onClick={() => {
                if (!walletReady) {
                  setWalletOpen(true);
                  return;
                }
                void handleCreate();
              }}
              className="pour-btn pour-btn-solid w-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>
                {!walletReady
                  ? 'Connect wallet to launch'
                  : !onConfiguredChain
                    ? isSwitchingChain
                      ? 'Check your wallet...'
                      : 'Switch to Elysium'
                    : checkingWalletAllowance
                      ? 'Checking KNTQ allowance...'
                      : isCreating
                        ? 'Creating Vault...'
                        : 'Create Vault'}
              </span>
            </button>
          </div>
        </div>
      )}
    </EditorialModal>
    <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
