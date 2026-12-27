'use client';

import {
  CTO_BPS_DENOMINATOR,
  CTO_MAX_ACTIVE_PROPOSALS,
  CTO_MAX_TEAM_SPLITS,
  CTO_MIN_APPLICANT_BALANCE_WEI,
  LAUNCH_HOOK_ABI,
  MEME_TOKEN_ABI,
  buildCtoReviewMessage,
  computeCtoNoteHash,
  formatSupplySharePct,
  getExplorerTxUrl,
} from '@pour/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type Address, type Hex, getAddress, isAddress, zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useReadContracts,
  useSignMessage,
  useWriteContract,
} from 'wagmi';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { ApiClientError, listCtoApplications, rejectCtoApplication } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { formatCountdown, shortenAddress } from '@/lib/format';
import type { CtoApplication, CtoApplicationStatus } from '@/lib/schemas';
import { formatWalletError } from '@/lib/walletError';

export const CTO_APPLICATIONS_QUERY_KEY = ['pour', 'cto', 'applications'] as const;
const MAX_REVIEW_NOTE_LENGTH = 500;

export interface CtoSplitDraftRow {
  readonly account: string;
  readonly percent: string;
}

export interface OnChainPendingProposalSummary {
  readonly tokenAddress: Address;
  readonly proposedLead: Address;
  readonly executableAt: number;
  readonly splits: readonly { readonly account: Address; readonly bps: number }[];
}

export const CTO_STATUS_META: Record<
  CtoApplicationStatus,
  { readonly label: string; readonly className: string }
> = {
  pending: {
    label: 'Pending',
    className: 'border-[var(--m2)]/40 bg-[var(--m2)]/12 text-[var(--pour-accent-text)]',
  },
  proposed: {
    label: '48h Timelock',
    className: 'border-[var(--m1)]/40 bg-[var(--m1)]/12 text-[var(--m1)]',
  },
  executed: {
    label: 'Executed',
    className: 'border-[var(--up)]/35 bg-[var(--up)]/12 text-[var(--up)]',
  },
  vetoed: {
    label: 'Vetoed',
    className: 'border-[var(--down)]/35 bg-[var(--down)]/10 text-[var(--down)]',
  },
  rejected: {
    label: 'Rejected',
    className: 'border-[var(--line)] bg-[var(--sand)] text-[var(--ink2)]',
  },
  superseded: {
    label: 'Superseded',
    className: 'border-[var(--line)] bg-[var(--sand)] text-[var(--ink2)]',
  },
};

export function safeHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith('https://') || /\s/.test(trimmed)) return null;
  return trimmed;
}

export function parsePercentToBps(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [wholeStr = '0', fracStr = ''] = trimmed.split('.');
  const bps = Number(wholeStr) * 100 + Number(fracStr.padEnd(2, '0'));
  return Number.isInteger(bps) && bps > 0 && bps <= CTO_BPS_DENOMINATOR ? bps : null;
}

export function formatBpsToPercentInput(bps: number): string {
  const whole = Math.floor(bps / 100);
  const frac = bps % 100;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(2, '0').replace(/0+$/, '')}`;
}

export function computeDraftSplitTotalBps(rows: readonly CtoSplitDraftRow[]): number {
  let total = 0;
  for (const row of rows) {
    const bps = parsePercentToBps(row.percent);
    if (bps !== null) total += bps;
  }
  return total;
}

export function validateTeamSplitRows(rows: readonly CtoSplitDraftRow[]): {
  splits: Array<{ account: Address; bps: number }>;
  error: string | null;
  totalBps: number;
} {
  const totalBps = computeDraftSplitTotalBps(rows);
  if (rows.length === 0 || rows.length > CTO_MAX_TEAM_SPLITS) {
    return {
      splits: [],
      error: `Provide between 1 and ${CTO_MAX_TEAM_SPLITS} recipients.`,
      totalBps,
    };
  }
  const seen = new Set<string>();
  const splits: Array<{ account: Address; bps: number }> = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const rawAccount = row.account.trim();
    if (!isAddress(rawAccount)) {
      return {
        splits: [],
        error: `Recipient #${i + 1} must be a valid EVM address.`,
        totalBps,
      };
    }
    const account = getAddress(rawAccount);
    if (account === zeroAddress) {
      return {
        splits: [],
        error: `Recipient #${i + 1} cannot be the zero address.`,
        totalBps,
      };
    }
    const lower = account.toLowerCase();
    if (seen.has(lower)) {
      return {
        splits: [],
        error: `Recipient #${i + 1} is a duplicate address.`,
        totalBps,
      };
    }
    seen.add(lower);
    const bps = parsePercentToBps(row.percent);
    if (bps === null) {
      return {
        splits: [],
        error: `Recipient #${i + 1} share must be between 0.01% and 100% (up to 2 decimals).`,
        totalBps,
      };
    }
    splits.push({ account, bps });
  }
  if (totalBps !== CTO_BPS_DENOMINATOR) {
    return {
      splits,
      error: `Team splits must sum to 100.00% (${CTO_BPS_DENOMINATOR.toLocaleString('en-US')} bps).`,
      totalBps,
    };
  }
  return { splits, error: null, totalBps };
}

function formatActionError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.message;
  }
  return formatWalletError(error, fallback);
}

export interface GovernanceCtoQueueProps {
  readonly connectedAddress: Address;
  readonly hookGovernance: Address;
  readonly activeProposalCount: number | null;
  readonly activeProposalCountLoading?: boolean;
  readonly nowSeconds: number;
  readonly lookupPendingProposal?: OnChainPendingProposalSummary | null;
  readonly onChainChanged?: () => void;
}

type PendingTxInfo = {
  readonly key: string;
  readonly action: 'propose' | 'cancel' | 'execute';
  readonly hash: Hex;
};

/** Governance-only review queue for proposing, rejecting, cancelling, and executing native CTO takeovers. */
export function GovernanceCtoQueue({
  connectedAddress,
  hookGovernance,
  activeProposalCount,
  activeProposalCountLoading = false,
  nowSeconds,
  lookupPendingProposal = null,
  onChainChanged,
}: GovernanceCtoQueueProps) {
  const isAuthorizedGovernance =
    hookGovernance !== zeroAddress &&
    connectedAddress.toLowerCase() === hookGovernance.toLowerCase();

  const webConfig = getWebConfig();
  const hookAddress = webConfig.contracts.launchHook;
  const { chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const activeChainId = accountChainId ?? fallbackChainId;
  const onConfiguredChain = activeChainId === webConfig.chainId;
  const queryClient = useQueryClient();
  const { signMessageAsync } = useSignMessage();
  const { writeContractAsync } = useWriteContract();

  const [splitsByApp, setSplitsByApp] = useState<Record<string, CtoSplitDraftRow[]>>({});
  const [notesByApp, setNotesByApp] = useState<Record<string, string>>({});
  const [errorByKey, setErrorByKey] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pendingTx, setPendingTx] = useState<PendingTxInfo | null>(null);
  const [confirmedTxKey, setConfirmedTxKey] = useState<string | null>(null);
  const [localNowSeconds, setLocalNowSeconds] = useState<number>(0);
  const handledConfirmedHashRef = useRef<Hex | null>(null);

  const txReceipt = useWalletFirstReceipt({
    hash: pendingTx?.hash,
    chainId: webConfig.chainId,
    enabled: Boolean(pendingTx?.hash),
  });

  const pendingTxReverted = txReceipt.data?.status === 'reverted';
  const pendingTxFailed = txReceipt.isError || pendingTxReverted;

  useEffect(() => {
    if (!pendingTx || !txReceipt.isSuccess || pendingTxReverted) return;
    if (handledConfirmedHashRef.current === pendingTx.hash) return;
    handledConfirmedHashRef.current = pendingTx.hash;
    setConfirmedTxKey(pendingTx.key);
    void queryClient.invalidateQueries({ queryKey: CTO_APPLICATIONS_QUERY_KEY });
    onChainChanged?.();
  }, [onChainChanged, pendingTx, pendingTxReverted, queryClient, txReceipt.isSuccess]);

  const pendingQuery = useQuery({
    queryKey: [...CTO_APPLICATIONS_QUERY_KEY, 'gov', 'pending'],
    queryFn: () => listCtoApplications({ status: 'pending', limit: 50 }),
    enabled: isAuthorizedGovernance && Boolean(webConfig.apiUrl),
    staleTime: 15_000,
    meta: { skipBlockRefresh: true },
  });

  const proposedQuery = useQuery({
    queryKey: [...CTO_APPLICATIONS_QUERY_KEY, 'gov', 'proposed'],
    queryFn: () => listCtoApplications({ status: 'proposed', limit: 50 }),
    enabled: isAuthorizedGovernance && Boolean(webConfig.apiUrl),
    staleTime: 15_000,
    meta: { skipBlockRefresh: true },
  });

  const pendingApps = useMemo(() => pendingQuery.data?.items ?? [], [pendingQuery.data]);
  const proposedApps = useMemo(() => proposedQuery.data?.items ?? [], [proposedQuery.data]);

  const liveBalanceContracts = useMemo(
    () =>
      pendingApps.map((app) => ({
        address: getAddress(app.tokenAddress),
        abi: MEME_TOKEN_ABI,
        functionName: 'balanceOf' as const,
        args: [getAddress(app.applicant)] as const,
        chainId: webConfig.chainId,
      })),
    [pendingApps, webConfig.chainId],
  );

  const liveBalancesQuery = useReadContracts({
    contracts: liveBalanceContracts,
    query: {
      enabled: isAuthorizedGovernance && liveBalanceContracts.length > 0,
      staleTime: 15_000,
      meta: { skipBlockRefresh: true },
    },
  });

  const hasGovCountdown = proposedApps.length > 0 || lookupPendingProposal !== null;
  useEffect(() => {
    setLocalNowSeconds(Math.floor(Date.now() / 1000));
    if (!hasGovCountdown) return;
    const timer = setInterval(() => {
      setLocalNowSeconds(Math.floor(Date.now() / 1000));
    }, 1_000);
    return () => clearInterval(timer);
  }, [hasGovCountdown]);

  if (!isAuthorizedGovernance) {
    return null;
  }

  const effectiveNowSeconds = Math.max(nowSeconds, localNowSeconds);
  const countUnavailable = activeProposalCount === null;
  const capReached =
    activeProposalCount !== null && activeProposalCount >= CTO_MAX_ACTIVE_PROPOSALS;

  function renderTxStatus(txForRow: PendingTxInfo | null, key: string) {
    if (!txForRow) return null;
    if (pendingTxFailed) {
      return (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--down)]/30 bg-[var(--down)]/10 px-3 py-2 text-xs font-medium text-[var(--down)]"
        >
          <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Transaction failed or reverted on-chain.</span>
          <a
            href={getExplorerTxUrl(txForRow.hash, webConfig.chainId)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-mono underline"
          >
            <span>Explorer</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      );
    }
    const confirmed = confirmedTxKey === key;
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink2)]">
        {confirmed ? (
          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--up)]" aria-hidden="true" />
        ) : (
          <Clock className="h-3.5 w-3.5 text-[var(--m1)]" aria-hidden="true" />
        )}
        <span>{confirmed ? 'Confirmed on-chain.' : 'Transaction submitted.'}</span>
        <a
          href={getExplorerTxUrl(txForRow.hash, webConfig.chainId)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-mono text-[var(--pour-accent-text)] hover:underline"
        >
          <span>Explorer</span>
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      </div>
    );
  }

  function getAppSplits(app: CtoApplication): CtoSplitDraftRow[] {
    return (
      splitsByApp[app.id] ??
      app.proposedSplits.map((split) => ({
        account: getAddress(split.account),
        percent: formatBpsToPercentInput(split.bps),
      }))
    );
  }

  function setAppSplits(appId: string, nextRows: CtoSplitDraftRow[]) {
    setSplitsByApp((prev) => ({ ...prev, [appId]: nextRows }));
    setErrorByKey((prev) => {
      if (!(appId in prev)) return prev;
      const copy = { ...prev };
      delete copy[appId];
      return copy;
    });
  }

  async function handlePropose(app: CtoApplication): Promise<void> {
    if (capReached || countUnavailable || busyKey !== null) return;
    setErrorByKey((prev) => {
      const copy = { ...prev };
      delete copy[app.id];
      return copy;
    });
    if (hookAddress === zeroAddress) {
      setErrorByKey((prev) => ({
        ...prev,
        [app.id]: 'LaunchHook contract is not configured for this deployment.',
      }));
      return;
    }
    if (!onConfiguredChain) {
      setErrorByKey((prev) => ({
        ...prev,
        [app.id]: `Switch your wallet to ${webConfig.chain.name} (${webConfig.chainId}) first.`,
      }));
      return;
    }

    const isMode4 = app.proposedSplits.length > 0;
    let confirmedSplits: Array<{ account: Address; bps: number }> = [];
    if (isMode4) {
      const validated = validateTeamSplitRows(getAppSplits(app));
      if (validated.error) {
        setErrorByKey((prev) => ({ ...prev, [app.id]: validated.error! }));
        return;
      }
      confirmedSplits = validated.splits;
    }

    setBusyKey(app.id);
    try {
      const hash = await writeContractAsync({
        address: hookAddress,
        abi: LAUNCH_HOOK_ABI,
        functionName: 'proposeCtoTakeover',
        args: [getAddress(app.tokenAddress), getAddress(app.applicant), confirmedSplits],
        chainId: webConfig.chainId,
      });
      setPendingTx({ key: app.id, action: 'propose', hash });
      setConfirmedTxKey(null);
      onChainChanged?.();
      void queryClient.invalidateQueries({ queryKey: CTO_APPLICATIONS_QUERY_KEY });
    } catch (error) {
      setErrorByKey((prev) => ({
        ...prev,
        [app.id]: formatActionError(error, 'Could not propose CTO takeover on-chain.'),
      }));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleReject(app: CtoApplication): Promise<void> {
    if (busyKey !== null) return;
    setErrorByKey((prev) => {
      const copy = { ...prev };
      delete copy[app.id];
      return copy;
    });

    const reviewNote = (notesByApp[app.id] ?? '').trim();
    setBusyKey(app.id);
    try {
      const timestamp = Math.floor(Date.now() / 1000);
      const noteHash = computeCtoNoteHash(reviewNote);
      const message = buildCtoReviewMessage({
        chainId: webConfig.chainId,
        applicationId: app.id,
        action: 'reject',
        noteHash,
        timestamp,
      });
      const signature = await signMessageAsync({ message });
      await rejectCtoApplication({
        applicationId: app.id,
        reviewNote: reviewNote.length > 0 ? reviewNote : undefined,
        signature,
        timestamp,
      });
      void queryClient.invalidateQueries({ queryKey: CTO_APPLICATIONS_QUERY_KEY });
    } catch (error) {
      setErrorByKey((prev) => ({
        ...prev,
        [app.id]: formatActionError(error, 'Could not reject CTO application.'),
      }));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCancel(key: string, tokenAddress: Address): Promise<void> {
    if (busyKey !== null) return;
    setErrorByKey((prev) => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
    if (hookAddress === zeroAddress) {
      setErrorByKey((prev) => ({
        ...prev,
        [key]: 'LaunchHook contract is not configured for this deployment.',
      }));
      return;
    }
    if (!onConfiguredChain) {
      setErrorByKey((prev) => ({
        ...prev,
        [key]: `Switch your wallet to ${webConfig.chain.name} (${webConfig.chainId}) first.`,
      }));
      return;
    }
    setBusyKey(key);
    try {
      const hash = await writeContractAsync({
        address: hookAddress,
        abi: LAUNCH_HOOK_ABI,
        functionName: 'cancelCtoTakeover',
        args: [getAddress(tokenAddress)],
        chainId: webConfig.chainId,
      });
      setPendingTx({ key, action: 'cancel', hash });
      setConfirmedTxKey(null);
      onChainChanged?.();
      void queryClient.invalidateQueries({ queryKey: CTO_APPLICATIONS_QUERY_KEY });
    } catch (error) {
      setErrorByKey((prev) => ({
        ...prev,
        [key]: formatActionError(error, 'Could not cancel CTO proposal.'),
      }));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleExecute(key: string, tokenAddress: Address): Promise<void> {
    if (busyKey !== null) return;
    setErrorByKey((prev) => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
    if (hookAddress === zeroAddress) {
      setErrorByKey((prev) => ({
        ...prev,
        [key]: 'LaunchHook contract is not configured for this deployment.',
      }));
      return;
    }
    if (!onConfiguredChain) {
      setErrorByKey((prev) => ({
        ...prev,
        [key]: `Switch your wallet to ${webConfig.chain.name} (${webConfig.chainId}) first.`,
      }));
      return;
    }
    setBusyKey(key);
    try {
      const hash = await writeContractAsync({
        address: hookAddress,
        abi: LAUNCH_HOOK_ABI,
        functionName: 'executeCtoTakeover',
        args: [getAddress(tokenAddress)],
        chainId: webConfig.chainId,
      });
      setPendingTx({ key, action: 'execute', hash });
      setConfirmedTxKey(null);
      onChainChanged?.();
      void queryClient.invalidateQueries({ queryKey: CTO_APPLICATIONS_QUERY_KEY });
    } catch (error) {
      setErrorByKey((prev) => ({
        ...prev,
        [key]: formatActionError(error, 'Could not execute CTO takeover.'),
      }));
    } finally {
      setBusyKey(null);
    }
  }

  const showOrphanOnChainProposal =
    lookupPendingProposal !== null &&
    !proposedApps.some(
      (app) => app.tokenAddress.toLowerCase() === lookupPendingProposal.tokenAddress.toLowerCase(),
    );

  return (
    <section
      data-testid="governance-cto-panel"
      aria-label="Governance CTO review panel"
      className="pour-card-lg min-w-0 space-y-5 border-[var(--m1)]/45 p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--line)] pb-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--m1)]/40 bg-[var(--m1)]/12 px-2.5 py-0.5 text-[11px] font-bold text-[var(--m1)]">
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Governance Review Panel</span>
          </div>
          <h2 className="font-display text-2xl font-extrabold text-[var(--ink)]">
            CTO Review Queue
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded-full border px-3 py-1 font-mono text-xs font-bold ${
              capReached || (countUnavailable && !activeProposalCountLoading)
                ? 'border-[var(--down)]/40 bg-[var(--down)]/10 text-[var(--down)]'
                : 'border-[var(--line)] bg-[var(--paper)] text-[var(--ink)]'
            }`}
          >
            Active Proposals:{' '}
            {activeProposalCount !== null
              ? `${activeProposalCount} / ${CTO_MAX_ACTIVE_PROPOSALS}`
              : activeProposalCountLoading
                ? 'Reading...'
                : 'Unavailable'}
          </span>
          <button
            type="button"
            onClick={() => {
              void pendingQuery.refetch();
              void proposedQuery.refetch();
              void liveBalancesQuery.refetch();
              onChainChanged?.();
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--paper)] px-3 py-1 text-xs font-semibold text-[var(--ink2)] transition-colors hover:border-[var(--ink)] hover:text-[var(--ink)]"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <div className="space-y-2 rounded-2xl border border-[var(--m2)]/40 bg-[var(--pour-accent-soft)] p-4 text-xs leading-relaxed text-[var(--ink)]">
        <p className="flex items-start gap-2 font-medium">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--m1)]" aria-hidden="true" />
          <span>
            0% creator supply alone does NOT prove abandonment; verify off-chain inactivity before
            proposing; creator retains a 48h on-chain veto.
          </span>
        </p>
        <p className="flex items-start gap-2 font-medium">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--m1)]" aria-hidden="true" />
          <span>
            0.10% applicant stake is checked at submission time and could be moved afterward; verify
            current live balance below before proposing.
          </span>
        </p>
      </div>

      <div className="space-y-3">
        <h3 className="font-display text-lg font-extrabold text-[var(--ink)]">
          Pending Applications ({pendingApps.length})
        </h3>

        {pendingQuery.isLoading && (
          <p className="text-xs text-[var(--ink2)]">Loading pending CTO applications...</p>
        )}

        {pendingQuery.isError && (
          <div
            role="alert"
            className="rounded-xl border border-[var(--down)]/30 bg-[var(--down)]/10 p-3 text-xs text-[var(--down)]"
          >
            Could not load pending applications from the API.
          </div>
        )}

        {!pendingQuery.isLoading && !pendingQuery.isError && pendingApps.length === 0 && (
          <p className="rounded-2xl border border-dashed border-[var(--line)] bg-[var(--paper)] p-4 text-xs text-[var(--ink2)]">
            No pending CTO applications awaiting governance review.
          </p>
        )}

        {pendingApps.map((app, index) => {
          const liveEntry = liveBalancesQuery.data?.[index];
          const liveBalanceWei =
            liveEntry?.status === 'success' && typeof liveEntry.result === 'bigint'
              ? liveEntry.result
              : null;
          const livePct =
            liveBalanceWei !== null ? formatSupplySharePct(liveBalanceWei) : null;
          const stakeDropped =
            liveBalanceWei !== null && liveBalanceWei < CTO_MIN_APPLICANT_BALANCE_WEI;
          const draftSplits = getAppSplits(app);
          const isMode4 = app.proposedSplits.length > 0;
          const splitTotalBps = computeDraftSplitTotalBps(draftSplits);
          const rowError = errorByKey[app.id];
          const txForRow = pendingTx?.key === app.id ? pendingTx : null;
          const isBusy = busyKey === app.id;
          const proofHref = safeHttpsUrl(app.proofUrl);

          return (
            <article
              key={app.id}
              data-testid={`gov-app-${app.id}`}
              className="space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/token/${app.tokenAddress}`}
                    className="font-mono text-xs font-bold text-[var(--ink)] underline-offset-2 hover:underline"
                  >
                    {shortenAddress(app.tokenAddress)}
                  </Link>
                  <CopyAddress address={app.applicant} />
                  {stakeDropped && (
                    <span className="rounded-full border border-[var(--down)]/40 bg-[var(--down)]/10 px-2 py-0.5 text-[11px] font-bold text-[var(--down)]">
                      Warning: Live stake below 0.10%
                    </span>
                  )}
                </div>
                <span className="font-mono text-[11px] text-[var(--ink2)]">
                  Snapshot: {app.applicantBalancePct} · Live now:{' '}
                  {liveBalancesQuery.isLoading
                    ? 'Reading...'
                    : livePct ?? 'Unavailable'}
                </span>
              </div>

              <p className="text-xs leading-relaxed text-[var(--ink)]">{app.reason}</p>

              <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-[var(--ink2)]">
                <span>Creator snapshot: {app.creatorBalancePct}</span>
                {proofHref && (
                  <a
                    href={proofHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[var(--pour-accent-text)] hover:underline"
                  >
                    <span>Proof</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>

              {isMode4 && (
                <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--raise)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wide text-[var(--ink2)]">
                      Confirm Team Splits (Mode 4)
                    </span>
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        splitTotalBps === CTO_BPS_DENOMINATOR ? 'text-[var(--up)]' : 'text-[var(--down)]'
                      }`}
                    >
                      {(splitTotalBps / 100).toFixed(2)}% ({splitTotalBps.toLocaleString('en-US')} /{' '}
                      {CTO_BPS_DENOMINATOR.toLocaleString('en-US')} bps)
                    </span>
                  </div>

                  {draftSplits.map((row, rowIdx) => (
                    <div key={`${app.id}-split-${rowIdx}`} className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        aria-label={`Gov split ${rowIdx + 1} address for ${app.id}`}
                        value={row.account}
                        onChange={(event) => {
                          const next = draftSplits.map((item, i) =>
                            i === rowIdx ? { ...item, account: event.target.value } : item,
                          );
                          setAppSplits(app.id, next);
                        }}
                        placeholder="0x..."
                        className="min-w-[200px] flex-1 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink)]"
                      />
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label={`Gov split ${rowIdx + 1} percent for ${app.id}`}
                          value={row.percent}
                          onChange={(event) => {
                            const next = draftSplits.map((item, i) =>
                              i === rowIdx ? { ...item, percent: event.target.value } : item,
                            );
                            setAppSplits(app.id, next);
                          }}
                          className="w-20 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink)]"
                        />
                        <span className="text-xs text-[var(--ink2)]">%</span>
                      </div>
                      {draftSplits.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setAppSplits(app.id, draftSplits.filter((_, i) => i !== rowIdx))}
                          aria-label={`Remove gov split ${rowIdx + 1} for ${app.id}`}
                          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--line)] text-[var(--ink2)] hover:text-[var(--down)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  ))}

                  {draftSplits.length < CTO_MAX_TEAM_SPLITS && (
                    <button
                      type="button"
                      onClick={() => setAppSplits(app.id, [...draftSplits, { account: '', percent: '' }])}
                      className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-[var(--pour-accent-text)] hover:underline"
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      <span>Add recipient</span>
                    </button>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex-1 space-y-1">
                  <label
                    htmlFor={`gov-note-${app.id}`}
                    className="block text-[11px] font-semibold text-[var(--ink2)]"
                  >
                    Review note (optional, used if rejecting)
                  </label>
                  <input
                    id={`gov-note-${app.id}`}
                    type="text"
                    maxLength={MAX_REVIEW_NOTE_LENGTH}
                    aria-label={`Review note for ${app.id}`}
                    value={notesByApp[app.id] ?? ''}
                    onChange={(event) =>
                      setNotesByApp((prev) => ({ ...prev, [app.id]: event.target.value }))
                    }
                    placeholder="Reason for rejecting (optional)"
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--raise)] px-3 py-2 text-xs text-[var(--ink)] placeholder:text-[var(--ink2)]/70"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={capReached || countUnavailable || busyKey !== null}
                    onClick={() => void handlePropose(app)}
                    className="pour-btn pour-btn-solid pour-btn-sm disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isBusy ? 'Working...' : 'Propose On-Chain (48h Timelock)'}
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleReject(app)}
                    className="pour-btn pour-btn-sm border-[var(--down)]/60 text-[var(--down)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Reject
                  </button>
                </div>
              </div>

              {rowError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--down)]/30 bg-[var(--down)]/10 px-3 py-2 text-xs font-medium text-[var(--down)]"
                >
                  {rowError}
                </div>
              )}

              {renderTxStatus(txForRow, app.id)}
            </article>
          );
        })}
      </div>

      <div className="space-y-3 border-t border-[var(--line)] pt-4">
        <h3 className="font-display text-lg font-extrabold text-[var(--ink)]">
          Active 48h Timelock Proposals ({proposedApps.length + (showOrphanOnChainProposal ? 1 : 0)})
        </h3>

        {proposedQuery.isLoading && (
          <p className="text-xs text-[var(--ink2)]">Loading active proposals...</p>
        )}

        {proposedQuery.isError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--down)]/30 bg-[var(--down)]/10 p-3 text-xs text-[var(--down)]"
          >
            <span>Could not load active proposals from the API.</span>
            <button
              type="button"
              onClick={() => void proposedQuery.refetch()}
              className="cursor-pointer font-semibold underline"
            >
              Retry
            </button>
          </div>
        )}

        {!proposedQuery.isLoading &&
          !proposedQuery.isError &&
          proposedApps.length === 0 &&
          !showOrphanOnChainProposal && (
            <p className="rounded-2xl border border-dashed border-[var(--line)] bg-[var(--paper)] p-4 text-xs text-[var(--ink2)]">
              No active on-chain CTO proposals right now.
            </p>
          )}

        {proposedApps.map((app) => {
          const remainingSeconds =
            app.executableAt !== null ? Math.max(0, app.executableAt - effectiveNowSeconds) : null;
          const canExecute = app.executableAt !== null && effectiveNowSeconds >= app.executableAt;
          const rowError = errorByKey[app.id];
          const txForRow = pendingTx?.key === app.id ? pendingTx : null;

          return (
            <article
              key={app.id}
              data-testid={`gov-app-${app.id}`}
              className="space-y-3 rounded-2xl border border-[var(--m1)]/35 bg-[var(--paper)] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/token/${app.tokenAddress}`}
                    className="font-mono text-xs font-bold text-[var(--ink)] hover:underline"
                  >
                    {shortenAddress(app.tokenAddress)}
                  </Link>
                  <CopyAddress address={app.applicant} />
                </div>
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--m1)]/40 bg-[var(--m1)]/12 px-2.5 py-0.5 font-mono text-[11px] font-bold text-[var(--m1)]">
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  <span>
                    {canExecute
                      ? 'Ready to execute'
                      : remainingSeconds !== null
                        ? formatCountdown(remainingSeconds)
                        : 'Pending timestamp'}
                  </span>
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!canExecute || busyKey !== null}
                  onClick={() => void handleExecute(app.id, getAddress(app.tokenAddress))}
                  className="pour-btn pour-btn-solid pour-btn-sm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Execute CTO Takeover
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleCancel(app.id, getAddress(app.tokenAddress))}
                  className="pour-btn pour-btn-sm border-[var(--down)]/60 text-[var(--down)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Cancel Proposal
                </button>
                {app.proposeTxHash && (
                  <a
                    href={getExplorerTxUrl(app.proposeTxHash, webConfig.chainId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--pour-accent-text)] hover:underline"
                  >
                    <span>Propose tx</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>

              {rowError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--down)]/30 bg-[var(--down)]/10 px-3 py-2 text-xs font-medium text-[var(--down)]"
                >
                  {rowError}
                </div>
              )}

              {renderTxStatus(txForRow, app.id)}
            </article>
          );
        })}

        {showOrphanOnChainProposal && lookupPendingProposal && (() => {
          const orphanKey = `onchain-${lookupPendingProposal.tokenAddress.toLowerCase()}`;
          const canExecute = effectiveNowSeconds >= lookupPendingProposal.executableAt;
          const remainingSeconds = Math.max(
            0,
            lookupPendingProposal.executableAt - effectiveNowSeconds,
          );
          const rowError = errorByKey[orphanKey];
          const txForRow = pendingTx?.key === orphanKey ? pendingTx : null;
          return (
            <article
              key={orphanKey}
              data-testid={`gov-app-${orphanKey}`}
              className="space-y-3 rounded-2xl border border-[var(--m1)]/35 bg-[var(--paper)] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/token/${lookupPendingProposal.tokenAddress}`}
                    className="font-mono text-xs font-bold text-[var(--ink)] hover:underline"
                  >
                    {shortenAddress(lookupPendingProposal.tokenAddress)}
                  </Link>
                  <CopyAddress address={lookupPendingProposal.proposedLead} />
                </div>
                <span className="font-mono text-[11px] font-bold text-[var(--m1)]">
                  {canExecute ? 'Ready to execute' : formatCountdown(remainingSeconds)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!canExecute || busyKey !== null}
                  onClick={() => void handleExecute(orphanKey, lookupPendingProposal.tokenAddress)}
                  className="pour-btn pour-btn-solid pour-btn-sm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Execute CTO Takeover
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleCancel(orphanKey, lookupPendingProposal.tokenAddress)}
                  className="pour-btn pour-btn-sm border-[var(--down)]/60 text-[var(--down)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Cancel Proposal
                </button>
              </div>
              {rowError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--down)]/30 bg-[var(--down)]/10 px-3 py-2 text-xs font-medium text-[var(--down)]"
                >
                  {rowError}
                </div>
              )}
              {renderTxStatus(txForRow, orphanKey)}
            </article>
          );
        })()}
      </div>
    </section>
  );
}
