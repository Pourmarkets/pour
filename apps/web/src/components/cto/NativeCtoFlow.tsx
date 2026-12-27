'use client';

import {
  CTO_BPS_DENOMINATOR,
  CTO_MAX_REASON_LENGTH,
  CTO_MAX_TEAM_SPLITS,
  CTO_MIN_APPLICANT_BALANCE_WEI,
  CTO_MIN_REASON_LENGTH,
  CTO_MIN_TOKEN_AGE_SECONDS,
  LAUNCH_HOOK_ABI,
  MEME_TOKEN_ABI,
  buildCtoApplicationMessage,
  computeCtoApplicationHash,
  formatSupplySharePct,
  getExplorerTxUrl,
  normalizeCtoApplicationInput,
} from '@pour/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { type Address, getAddress, isAddress, zeroAddress } from 'viem';
import { useAccount, useReadContracts, useSignMessage } from 'wagmi';
import { SegmentedPill } from '@/components/motion/MotionPrimitives';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { useMounted } from '@/hooks/useMounted';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import {
  ApiClientError,
  fetchTokenDetail,
  listCtoApplications,
  submitCtoApplication,
} from '@/lib/api';
import { getWebConfig, isDeploymentCtoSupported } from '@/lib/config';
import { formatCountdown, formatDaysHours, shortenAddress } from '@/lib/format';
import { formatWalletError } from '@/lib/walletError';
import {
  CTO_APPLICATIONS_QUERY_KEY,
  CTO_STATUS_META,
  type CtoSplitDraftRow,
  GovernanceCtoQueue,
  type OnChainPendingProposalSummary,
  computeDraftSplitTotalBps,
  safeHttpsUrl,
  validateTeamSplitRows,
} from './GovernanceCtoQueue';

type QueueFilter = '' | 'pending' | 'proposed' | 'executed' | 'vetoed' | 'rejected';

const QUEUE_FILTER_OPTIONS: readonly { readonly value: QueueFilter; readonly label: string }[] = [
  { value: '', label: 'All' },
  { value: 'pending', label: 'Pending' },
  { value: 'proposed', label: '48h Timelock' },
  { value: 'executed', label: 'Executed' },
  { value: 'vetoed', label: 'Vetoed' },
  { value: 'rejected', label: 'Rejected' },
];

const VAULT_MODE_DETAILS: Record<number, { readonly label: string; readonly scope: string }> = {
  0: {
    label: 'Holder dividends (Mode 0)',
    scope: 'Transfers profile and fee controls only; dividend routing stays unchanged.',
  },
  1: {
    label: 'X account vault (Mode 1)',
    scope: 'Transfers profile and fee controls only; X-handle vault routing stays unchanged.',
  },
  2: {
    label: 'Half and half (Mode 2)',
    scope: 'Transfers profile and fee controls only; fee split stays unchanged.',
  },
  3: {
    label: 'Buy back and burn (Mode 3)',
    scope: 'Transfers profile and fee controls only; buyback routing stays unchanged.',
  },
  4: {
    label: 'Team split (Mode 4)',
    scope: 'Redirects future team fees plus profile and fee controls to the approved team splits.',
  },
  5: {
    label: '$POUR Split (Mode 5)',
    scope: '$POUR Split pools are permanently ineligible for CTO takeovers.',
  },
};

function parsePendingTakeoverResult(
  raw: unknown,
  tokenAddress: Address,
): { proposal: OnChainPendingProposalSummary | null; cooldownUntil: number } {
  if (!raw || typeof raw !== 'object') {
    return { proposal: null, cooldownUntil: 0 };
  }
  const tuple = Array.isArray(raw) ? raw : null;
  const proposalRaw = (tuple ? tuple[0] : (raw as { proposal?: unknown }).proposal) as
    | {
        proposedLead?: unknown;
        executableAt?: unknown;
        active?: unknown;
      }
    | undefined;
  const splitsRaw = (tuple ? tuple[1] : (raw as { splits?: unknown }).splits) as
    | readonly { account?: unknown; bps?: unknown }[]
    | undefined;
  const cooldownRaw = tuple ? tuple[2] : (raw as { cooldownUntil?: unknown }).cooldownUntil;
  const cooldownUntil =
    typeof cooldownRaw === 'bigint' || typeof cooldownRaw === 'number' ? Number(cooldownRaw) : 0;

  if (!proposalRaw || proposalRaw.active !== true) {
    return { proposal: null, cooldownUntil };
  }
  const proposedLead =
    typeof proposalRaw.proposedLead === 'string' && isAddress(proposalRaw.proposedLead)
      ? getAddress(proposalRaw.proposedLead)
      : zeroAddress;
  const executableAt =
    typeof proposalRaw.executableAt === 'bigint' || typeof proposalRaw.executableAt === 'number'
      ? Number(proposalRaw.executableAt)
      : 0;
  const splits: Array<{ account: Address; bps: number }> = [];
  if (Array.isArray(splitsRaw)) {
    for (const item of splitsRaw) {
      if (item && typeof item.account === 'string' && isAddress(item.account)) {
        splits.push({ account: getAddress(item.account), bps: Number(item.bps ?? 0) });
      }
    }
  }
  return {
    proposal: { tokenAddress, proposedLead, executableAt, splits },
    cooldownUntil,
  };
}

export interface NativeCtoFlowProps {
  readonly initialToken?: string;
  readonly className?: string;
}

/** Native POUR community takeover hub: lookup, live on-chain eligibility, EIP-191 apply form, public queue, and governance review panel. */
export function NativeCtoFlow({ initialToken = '', className = '' }: NativeCtoFlowProps) {
  const mounted = useMounted();
  const { address: connectedAddress, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const queryClient = useQueryClient();
  const webConfig = getWebConfig();
  const hookAddress = webConfig.contracts.launchHook;
  const hookReady = hookAddress !== zeroAddress;

  const [rawToken, setRawToken] = useState(initialToken);
  const [reason, setReason] = useState('');
  const [proofUrl, setProofUrl] = useState('');
  const [xUrl, setXUrl] = useState('');
  const [telegramUrl, setTelegramUrl] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [teamSplitRows, setTeamSplitRows] = useState<CtoSplitDraftRow[]>([
    { account: connectedAddress ?? '', percent: '100' },
  ]);
  const [splitsCustomized, setSplitsCustomized] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusFilter, setStatusFilter] = useState<QueueFilter>('');
  const [nowSeconds, setNowSeconds] = useState<number>(0);

  useEffect(() => {
    if (!mounted) return;
    setNowSeconds(Math.floor(Date.now() / 1000));
  }, [mounted]);

  useEffect(() => {
    if (initialToken.trim().length > 0) {
      setRawToken(initialToken);
    }
  }, [initialToken]);

  useEffect(() => {
    if (!splitsCustomized && connectedAddress) {
      setTeamSplitRows([{ account: connectedAddress, percent: '100' }]);
    }
  }, [connectedAddress, splitsCustomized]);

  const trimmedToken = rawToken.trim();
  const validToken: Address | null = useMemo(() => {
    if (trimmedToken.length === 0 || !isAddress(trimmedToken)) return null;
    const checksummed = getAddress(trimmedToken);
    return checksummed === zeroAddress ? null : checksummed;
  }, [trimmedToken]);
  const invalidTokenInput = trimmedToken.length > 0 && validToken === null;

  const tokenDetailQuery = useQuery({
    queryKey: validToken ? pourQueryKeys.tokenDetail(validToken) : ['pour', 'token', 'none'],
    queryFn: () => fetchTokenDetail(validToken!),
    enabled: mounted && validToken !== null && Boolean(webConfig.apiUrl),
    staleTime: 30_000,
    retry: false,
    meta: { skipBlockRefresh: true },
  });

  const rawTokenSummary = tokenDetailQuery.data?.data?.token ?? null;
  const tokenCtoSupported =
    rawTokenSummary === null || isDeploymentCtoSupported(webConfig, rawTokenSummary.deployment);
  const tokenSummary = rawTokenSummary !== null && tokenCtoSupported ? rawTokenSummary : null;

  const chainContractsSpec = useMemo(() => {
    const contracts: Array<{
      readonly address: Address;
      readonly abi: typeof LAUNCH_HOOK_ABI | typeof MEME_TOKEN_ABI;
      readonly functionName:
        | 'governance'
        | 'activeCtoProposalCount'
        | 'getPendingCtoTakeover'
        | 'balanceOf';
      readonly args?: readonly Address[];
      readonly chainId: number;
    }> = [];
    let pendingIdx = -1;
    let applicantBalIdx = -1;
    let creatorBalIdx = -1;

    if (hookReady) {
      contracts.push({
        address: hookAddress,
        abi: LAUNCH_HOOK_ABI,
        functionName: 'governance',
        chainId: webConfig.chainId,
      });
      contracts.push({
        address: hookAddress,
        abi: LAUNCH_HOOK_ABI,
        functionName: 'activeCtoProposalCount',
        chainId: webConfig.chainId,
      });
      if (validToken && tokenCtoSupported) {
        pendingIdx = contracts.length;
        contracts.push({
          address: hookAddress,
          abi: LAUNCH_HOOK_ABI,
          functionName: 'getPendingCtoTakeover',
          args: [validToken],
          chainId: webConfig.chainId,
        });
        if (connectedAddress) {
          applicantBalIdx = contracts.length;
          contracts.push({
            address: validToken,
            abi: MEME_TOKEN_ABI,
            functionName: 'balanceOf',
            args: [connectedAddress],
            chainId: webConfig.chainId,
          });
        }
        if (tokenSummary?.creator) {
          creatorBalIdx = contracts.length;
          contracts.push({
            address: validToken,
            abi: MEME_TOKEN_ABI,
            functionName: 'balanceOf',
            args: [getAddress(tokenSummary.creator)],
            chainId: webConfig.chainId,
          });
        }
      }
    }
    return { contracts, pendingIdx, applicantBalIdx, creatorBalIdx };
  }, [
    connectedAddress,
    hookAddress,
    hookReady,
    tokenCtoSupported,
    tokenSummary?.creator,
    validToken,
    webConfig.chainId,
  ]);

  const chainQuery = useReadContracts({
    contracts: chainContractsSpec.contracts,
    query: {
      enabled: mounted && chainContractsSpec.contracts.length > 0,
      staleTime: 30_000,
      meta: { skipBlockRefresh: true },
    },
  });

  const refetchChain = chainQuery.refetch;
  const handleChainChanged = useCallback(() => {
    void refetchChain();
  }, [refetchChain]);

  const hookGovernance: Address = useMemo(() => {
    const raw = chainQuery.data?.[0];
    if (raw?.status === 'success' && typeof raw.result === 'string' && isAddress(raw.result)) {
      return getAddress(raw.result);
    }
    return zeroAddress;
  }, [chainQuery.data]);

  const activeProposalCount: number | null = useMemo(() => {
    const raw = chainQuery.data?.[1];
    if (raw?.status === 'success' && (typeof raw.result === 'bigint' || typeof raw.result === 'number')) {
      return Number(raw.result);
    }
    return null;
  }, [chainQuery.data]);

  const pendingOnChain = useMemo(() => {
    if (!validToken || chainContractsSpec.pendingIdx < 0) {
      return { proposal: null, cooldownUntil: 0 };
    }
    const raw = chainQuery.data?.[chainContractsSpec.pendingIdx];
    if (raw?.status !== 'success') {
      return { proposal: null, cooldownUntil: 0 };
    }
    return parsePendingTakeoverResult(raw.result, validToken);
  }, [chainContractsSpec.pendingIdx, chainQuery.data, validToken]);

  const applicantBalanceWei: bigint | null = useMemo(() => {
    if (chainContractsSpec.applicantBalIdx < 0) return null;
    const raw = chainQuery.data?.[chainContractsSpec.applicantBalIdx];
    return raw?.status === 'success' && typeof raw.result === 'bigint' ? raw.result : null;
  }, [chainContractsSpec.applicantBalIdx, chainQuery.data]);

  const creatorBalanceWei: bigint | null = useMemo(() => {
    if (chainContractsSpec.creatorBalIdx < 0) return null;
    const raw = chainQuery.data?.[chainContractsSpec.creatorBalIdx];
    return raw?.status === 'success' && typeof raw.result === 'bigint' ? raw.result : null;
  }, [chainContractsSpec.creatorBalIdx, chainQuery.data]);

  const publicQueueQuery = useQuery({
    queryKey: [...CTO_APPLICATIONS_QUERY_KEY, 'public', statusFilter],
    queryFn: () =>
      listCtoApplications({
        status: statusFilter || undefined,
        limit: 50,
      }),
    enabled: mounted && Boolean(webConfig.apiUrl),
    staleTime: 15_000,
    meta: { skipBlockRefresh: true },
  });

  const queueItems = useMemo(() => publicQueueQuery.data?.items ?? [], [publicQueueQuery.data]);
  const hasActiveCountdown =
    pendingOnChain.proposal !== null ||
    pendingOnChain.cooldownUntil > nowSeconds ||
    queueItems.some((item) => item.status === 'proposed' && item.executableAt !== null);

  useEffect(() => {
    if (!mounted || !hasActiveCountdown) return;
    const timer = setInterval(() => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    }, 1_000);
    return () => clearInterval(timer);
  }, [hasActiveCountdown, mounted]);

  const isGovernance =
    mounted &&
    isConnected &&
    Boolean(connectedAddress) &&
    hookGovernance !== zeroAddress &&
    connectedAddress!.toLowerCase() === hookGovernance.toLowerCase();

  const tokenAgeSeconds = tokenSummary ? Math.max(0, nowSeconds - tokenSummary.launchedAt) : 0;
  const ageEligible = tokenSummary !== null && tokenAgeSeconds >= CTO_MIN_TOKEN_AGE_SECONDS;
  const isCreatorWallet =
    tokenSummary !== null &&
    Boolean(connectedAddress) &&
    connectedAddress!.toLowerCase() === tokenSummary.creator.toLowerCase();
  const isMode4 = tokenSummary?.vaultMode === 4;
  const isMode5 = tokenSummary?.vaultMode === 5;
  const stakeEligible =
    applicantBalanceWei !== null && applicantBalanceWei >= CTO_MIN_APPLICANT_BALANCE_WEI;
  const cooldownActive = pendingOnChain.cooldownUntil > nowSeconds;
  const proposalActive = pendingOnChain.proposal !== null;

  const blockReason: string | null = useMemo(() => {
    if (!mounted || !isConnected || !connectedAddress) {
      return 'Connect your wallet to submit a CTO application.';
    }
    if (!hookReady) {
      return 'On-chain CTO verification is unavailable right now.';
    }
    if (rawTokenSummary !== null && !tokenCtoSupported) {
      return 'This token is not eligible for community takeover.';
    }
    if (!validToken || !tokenSummary) {
      return 'Enter a valid POUR token address to check eligibility.';
    }
    if (isMode5) {
      return '$POUR Split (Mode 5) pools are permanently ineligible for CTO takeovers.';
    }
    if (isCreatorWallet) {
      return 'The current creator wallet cannot apply for a CTO on its own token.';
    }
    if (!ageEligible) {
      return 'Token must be at least 7 days old before applying for a CTO.';
    }
    if (proposalActive) {
      return 'An active 48h CTO proposal is already pending on-chain for this token.';
    }
    if (cooldownActive) {
      return 'This token is currently in a 14-day post-veto cooldown period.';
    }
    if (applicantBalanceWei === null) {
      return chainQuery.isLoading
        ? 'Reading your live token balance on-chain...'
        : 'Could not verify your live token balance right now. Please retry.';
    }
    if (!stakeEligible) {
      return 'You must hold at least 0.10% of supply (1,000,000 tokens) to apply.';
    }
    return null;
  }, [
    ageEligible,
    applicantBalanceWei,
    chainQuery.isLoading,
    connectedAddress,
    cooldownActive,
    hookReady,
    isConnected,
    isCreatorWallet,
    isMode5,
    mounted,
    proposalActive,
    rawTokenSummary,
    stakeEligible,
    tokenCtoSupported,
    tokenSummary,
    validToken,
  ]);

  const splitTotalBps = computeDraftSplitTotalBps(teamSplitRows);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (isSubmitting || blockReason !== null || !tokenSummary || !connectedAddress) return;
    setFormError(null);
    setSubmitSuccess(false);

    let proposedSplitsInput: Array<{ account: Address; bps: number }> | undefined;
    if (isMode4) {
      const validated = validateTeamSplitRows(teamSplitRows);
      if (validated.error) {
        setFormError(validated.error);
        return;
      }
      proposedSplitsInput = validated.splits;
    }

    let normalized;
    try {
      normalized = normalizeCtoApplicationInput(
        {
          reason,
          proofUrl,
          xUrl,
          websiteUrl,
          telegramUrl,
          proposedTeamSplits: proposedSplitsInput,
        },
        tokenSummary.vaultMode,
      );
    } catch (validationError) {
      setFormError(
        validationError instanceof Error
          ? validationError.message
          : 'Check your application details and try again.',
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const payloadHash = computeCtoApplicationHash(normalized);
      const timestamp = Math.floor(Date.now() / 1000);
      const message = buildCtoApplicationMessage({
        chainId: webConfig.chainId,
        tokenAddress: tokenSummary.address,
        applicant: connectedAddress,
        payloadHash,
        timestamp,
      });
      const signature = await signMessageAsync({ message });
      await submitCtoApplication({
        body: {
          tokenAddress: tokenSummary.address,
          applicant: connectedAddress,
          reason: normalized.reason,
          proofUrl: normalized.proofUrl,
          xUrl: normalized.xUrl,
          websiteUrl: normalized.websiteUrl,
          telegramUrl: normalized.telegramUrl,
          ...(isMode4 ? { proposedTeamSplits: normalized.proposedTeamSplits } : {}),
        },
        signature,
        timestamp,
      });

      setSubmitSuccess(true);
      setReason('');
      setProofUrl('');
      setXUrl('');
      setTelegramUrl('');
      setWebsiteUrl('');
      void queryClient.invalidateQueries({ queryKey: CTO_APPLICATIONS_QUERY_KEY });
      void chainQuery.refetch();
    } catch (error) {
      if (error instanceof ApiClientError) {
        setFormError(error.message);
      } else {
        setFormError(formatWalletError(error, 'Could not submit CTO application.'));
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  const vaultMeta = tokenSummary
    ? VAULT_MODE_DETAILS[tokenSummary.vaultMode] ?? {
        label: `Mode ${tokenSummary.vaultMode}`,
        scope: 'Transfers profile and fee controls only.',
      }
    : null;

  return (
    <div className={`min-w-0 space-y-6 ${className}`.trim()}>
      <header className="pour-ph">
        <div>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="rounded-full border-[1.5px] border-[var(--line)] bg-[var(--raise)] px-3 py-1 font-mono text-xs font-semibold text-[var(--ink2)]">
              7d Min Age · 0.10% Stake · 48h Creator Veto
            </span>
          </div>
          <h1>Native POUR Community Takeover</h1>
        </div>
        <p>
          Apply to take over an abandoned POUR token with a gasless signed application. Approved
          requests enter a 48-hour on-chain timelock where the current creator retains a veto.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section
          aria-label="Native CTO lookup and application"
          className="pour-card-lg min-w-0 space-y-5 p-5 sm:p-6 lg:col-span-7"
        >
          <div>
            <label
              htmlFor="native-cto-token-input"
              className="block font-display text-base font-extrabold text-[var(--ink)]"
            >
              POUR Token Address
            </label>
            <p className="mt-0.5 text-xs text-[var(--ink2)]">
              Paste a token contract address (<code className="font-mono text-[var(--ink)]">0x...</code>) to check live on-chain eligibility.
            </p>
            <div className="relative mt-3">
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--ink2)]"
                aria-hidden="true"
              />
              <input
                id="native-cto-token-input"
                type="text"
                value={rawToken}
                onChange={(event) => {
                  setRawToken(event.target.value);
                  setSubmitSuccess(false);
                  setFormError(null);
                }}
                placeholder="0x..."
                className="w-full rounded-2xl border border-[var(--line)] bg-[var(--paper)] py-3 pr-4 pl-10 font-mono text-sm text-[var(--ink)] placeholder:text-[var(--ink2)]/70"
              />
            </div>
          </div>

          {invalidTokenInput && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-2xl border border-[var(--down)]/30 bg-[var(--down)]/10 p-3.5 text-xs font-medium text-[var(--down)]"
            >
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Enter a valid POUR token address starting with 0x.</span>
            </div>
          )}

          {validToken && tokenDetailQuery.isLoading && (
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4 text-xs font-semibold text-[var(--ink2)]">
              Loading token details and live on-chain eligibility...
            </div>
          )}

          {validToken &&
            !tokenDetailQuery.isLoading &&
            (tokenDetailQuery.isError || tokenDetailQuery.data?.data === null) && (
              <div
                role="alert"
                className="rounded-2xl border border-[var(--down)]/30 bg-[var(--down)]/10 p-4 text-xs font-medium text-[var(--down)]"
              >
                {tokenDetailQuery.isError
                  ? 'Could not load token details right now. Please try again.'
                  : 'No POUR token was found for this address.'}
              </div>
            )}

          {validToken &&
            !tokenDetailQuery.isLoading &&
            rawTokenSummary !== null &&
            !tokenCtoSupported && (
              <div
                role="alert"
                data-testid="cto-unsupported-token"
                className="rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4 text-xs font-medium text-[var(--ink2)]"
              >
                This token is not eligible for community takeover.
              </div>
            )}

          {validToken && tokenSummary && vaultMeta && (
            <div
              data-testid="cto-eligibility-card"
              className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-extrabold text-[var(--ink)]">
                    {tokenSummary.name}{' '}
                    <span className="font-mono text-sm font-semibold text-[var(--ink2)]">
                      ${tokenSummary.symbol}
                    </span>
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--ink2)]">
                    <span className="font-semibold text-[var(--ink)]">{vaultMeta.label}:</span>{' '}
                    {vaultMeta.scope}
                  </p>
                </div>
                <CopyAddress address={tokenSummary.address} />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-[var(--line)] bg-[var(--raise)] p-3 text-xs">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink2)]">
                    Token Age (Min 7 days)
                  </p>
                  <p className={`mt-1 font-mono font-bold ${ageEligible ? 'text-[var(--up)]' : 'text-[var(--down)]'}`}>
                    {mounted ? formatDaysHours(tokenAgeSeconds) : '—'} ·{' '}
                    {ageEligible ? 'Eligible' : 'Too young'}
                  </p>
                </div>

                <div className="rounded-xl border border-[var(--line)] bg-[var(--raise)] p-3 text-xs">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink2)]">
                    Your Supply Share (Min 0.10%)
                  </p>
                  <p
                    className={`mt-1 font-mono font-bold ${
                      !isConnected
                        ? 'text-[var(--ink2)]'
                        : stakeEligible
                          ? 'text-[var(--up)]'
                          : 'text-[var(--down)]'
                    }`}
                  >
                    {!isConnected
                      ? 'Connect wallet'
                      : applicantBalanceWei !== null
                        ? `${formatSupplySharePct(applicantBalanceWei)} · ${stakeEligible ? 'Eligible' : 'Below 0.10%'}`
                        : chainQuery.isLoading
                          ? 'Reading...'
                          : 'Unavailable'}
                  </p>
                </div>

                <div className="rounded-xl border border-[var(--line)] bg-[var(--raise)] p-3 text-xs">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink2)]">
                    Creator Current Supply
                  </p>
                  <p className="mt-1 font-mono font-bold text-[var(--ink)]">
                    {creatorBalanceWei !== null
                      ? formatSupplySharePct(creatorBalanceWei)
                      : chainQuery.isLoading
                        ? 'Reading...'
                        : 'Unavailable'}
                  </p>
                </div>

                <div className="rounded-xl border border-[var(--line)] bg-[var(--raise)] p-3 text-xs">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink2)]">
                    Timelock / Veto Cooldown
                  </p>
                  <p className="mt-1 font-mono font-bold text-[var(--ink)]">
                    {proposalActive && pendingOnChain.proposal
                      ? `48h Active (${formatCountdown(Math.max(0, pendingOnChain.proposal.executableAt - nowSeconds))})`
                      : cooldownActive
                        ? `Cooldown (${formatDaysHours(pendingOnChain.cooldownUntil - nowSeconds)})`
                        : 'Clear'}
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2 rounded-xl border border-[var(--m2)]/40 bg-[var(--pour-accent-soft)] p-3 text-xs leading-relaxed text-[var(--ink)]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--m1)]" aria-hidden="true" />
                <span>
                  0% creator supply alone does not prove abandonment. Active fair-launch creators
                  can veto any proposal during the 48h timelock.
                </span>
              </div>
            </div>
          )}

          <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4 border-t border-[var(--line)] pt-4">
            <h2 className="font-display text-lg font-extrabold text-[var(--ink)]">
              Apply for CTO
            </h2>

            {submitSuccess && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-xl border border-[var(--up)]/35 bg-[var(--up)]/12 p-3 text-xs font-medium text-[var(--up)]"
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  CTO application submitted. Governance will review your request before any 48h
                  on-chain proposal starts.
                </span>
              </div>
            )}

            {formError && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--down)]/30 bg-[var(--down)]/10 p-3 text-xs font-medium text-[var(--down)]"
              >
                {formError}
              </div>
            )}

            <div className="pour-fl !mb-0">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="cto-reason-input">Reason &amp; takeover plan</label>
                <span className="font-mono text-[11px] text-[var(--ink2)]">
                  {reason.length}/{CTO_MAX_REASON_LENGTH}
                </span>
              </div>
              <textarea
                id="cto-reason-input"
                minLength={CTO_MIN_REASON_LENGTH}
                maxLength={CTO_MAX_REASON_LENGTH}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  if (formError) setFormError(null);
                }}
                placeholder="Explain why the token is abandoned and share your takeover plan (50-1,000 characters)."
              />
            </div>

            <div className="pour-fl !mb-0">
              <label htmlFor="cto-proof-url-input">
                Public abandonment / community proof URL
              </label>
              <input
                id="cto-proof-url-input"
                type="url"
                value={proofUrl}
                onChange={(event) => {
                  setProofUrl(event.target.value);
                  if (formError) setFormError(null);
                }}
                placeholder="https://x.com/..."
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="pour-fl !mb-0">
                <label htmlFor="cto-x-url-input">X / Twitter</label>
                <input
                  id="cto-x-url-input"
                  type="text"
                  value={xUrl}
                  onChange={(event) => {
                    setXUrl(event.target.value);
                    if (formError) setFormError(null);
                  }}
                  placeholder="@handle or https://x.com/..."
                />
              </div>

              <div className="pour-fl !mb-0">
                <label htmlFor="cto-telegram-url-input">Telegram</label>
                <input
                  id="cto-telegram-url-input"
                  type="text"
                  value={telegramUrl}
                  onChange={(event) => {
                    setTelegramUrl(event.target.value);
                    if (formError) setFormError(null);
                  }}
                  placeholder="@group or https://t.me/..."
                />
              </div>
            </div>
            <p className="text-[11px] text-[var(--ink2)]">
              At least one of X or Telegram is required.
            </p>

            <div className="pour-fl !mb-0">
              <label htmlFor="cto-website-url-input">Website (optional)</label>
              <input
                id="cto-website-url-input"
                type="url"
                value={websiteUrl}
                onChange={(event) => {
                  setWebsiteUrl(event.target.value);
                  if (formError) setFormError(null);
                }}
                placeholder="https://example.com"
              />
            </div>

            {isMode4 && (
              <div className="space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-extrabold text-[var(--ink)]">
                      Proposed Team Splits
                    </h3>
                    <p className="text-[11px] text-[var(--ink2)]">
                      1 to {CTO_MAX_TEAM_SPLITS} wallets summing to 100.00% (10,000 bps).
                    </p>
                  </div>
                  <span
                    className={`font-mono text-xs font-bold ${
                      splitTotalBps === CTO_BPS_DENOMINATOR ? 'text-[var(--up)]' : 'text-[var(--down)]'
                    }`}
                  >
                    Total: {(splitTotalBps / 100).toFixed(2)}% ({splitTotalBps.toLocaleString('en-US')}{' '}
                    / {CTO_BPS_DENOMINATOR.toLocaleString('en-US')} bps)
                  </span>
                </div>

                {teamSplitRows.map((row, idx) => (
                  <div key={`apply-split-${idx}`} className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      aria-label={`Split recipient ${idx + 1} address`}
                      value={row.account}
                      onChange={(event) => {
                        setSplitsCustomized(true);
                        setTeamSplitRows((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, account: event.target.value } : item,
                          ),
                        );
                      }}
                      placeholder="0x..."
                      className="min-w-[200px] flex-1 rounded-xl border border-[var(--line)] bg-[var(--raise)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                    />
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`Split recipient ${idx + 1} percent`}
                        value={row.percent}
                        onChange={(event) => {
                          setSplitsCustomized(true);
                          setTeamSplitRows((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, percent: event.target.value } : item,
                            ),
                          );
                        }}
                        placeholder="50"
                        className="w-20 rounded-xl border border-[var(--line)] bg-[var(--raise)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                      />
                      <span className="text-xs text-[var(--ink2)]">%</span>
                    </div>
                    {teamSplitRows.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSplitsCustomized(true);
                          setTeamSplitRows((prev) => prev.filter((_, i) => i !== idx));
                        }}
                        aria-label={`Remove split recipient ${idx + 1}`}
                        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border border-[var(--line)] text-[var(--ink2)] hover:text-[var(--down)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}

                {teamSplitRows.length < CTO_MAX_TEAM_SPLITS && (
                  <button
                    type="button"
                    onClick={() => {
                      setSplitsCustomized(true);
                      setTeamSplitRows((prev) => [...prev, { account: '', percent: '' }]);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-[var(--pour-accent-text)] hover:underline"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Add recipient</span>
                  </button>
                )}
              </div>
            )}

            {blockReason && (
              <div
                data-testid="cto-block-reason"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--sand)] px-3 py-2 text-xs font-medium text-[var(--ink2)]"
              >
                <span>{blockReason}</span>
                {applicantBalanceWei === null &&
                  !chainQuery.isLoading &&
                  isConnected &&
                  hookReady &&
                  validToken &&
                  tokenSummary &&
                  !isMode5 &&
                  !isCreatorWallet &&
                  ageEligible &&
                  !proposalActive &&
                  !cooldownActive && (
                    <button
                      type="button"
                      onClick={() => void chainQuery.refetch()}
                      className="cursor-pointer font-semibold text-[var(--pour-accent-text)] underline"
                    >
                      Retry
                    </button>
                  )}
              </div>
            )}

            <button
              type="submit"
              disabled={blockReason !== null || isSubmitting}
              className="pour-btn pour-btn-solid w-full justify-center disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
            >
              {isSubmitting ? 'Signing & submitting...' : 'Submit CTO Application'}
            </button>
          </form>
        </section>

        <aside className="pour-card-lg min-w-0 space-y-4 p-5 sm:p-6 lg:col-span-5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[var(--m1)]" aria-hidden="true" />
            <h2 className="font-display text-2xl font-extrabold text-[var(--ink)]">
              How Native CTO Works
            </h2>
          </div>

          <ul className="space-y-3 text-xs leading-relaxed text-[var(--ink2)]">
            <li className="rounded-2xl border-[1.5px] border-[var(--line)] bg-[var(--paper)] p-3.5">
              <p className="font-display text-sm font-extrabold text-[var(--ink)]">
                1. Gasless Application
              </p>
              <p className="mt-1">
                Hold at least 0.10% of supply (1,000,000 tokens) on a token at least 7 days old and
                sign an EIP-191 message with public proof and social links.
              </p>
            </li>
            <li className="rounded-2xl border-[1.5px] border-[var(--line)] bg-[var(--paper)] p-3.5">
              <p className="font-display text-sm font-extrabold text-[var(--ink)]">
                2. 48-Hour Timelock &amp; Creator Veto
              </p>
              <p className="mt-1">
                If governance proposes the takeover on-chain, a 48-hour timelock begins. The active
                creator can veto at any point during that window, triggering a 14-day cooldown.
              </p>
            </li>
            <li className="rounded-2xl border-[1.5px] border-[var(--line)] bg-[var(--paper)] p-3.5">
              <p className="font-display text-sm font-extrabold text-[var(--ink)]">
                3. Scoped Handover
              </p>
              <p className="mt-1">
                Modes 0–3 transfer profile and fee controls only. Mode 4 also redirects future team
                fees to the approved splits. Mode 5 ($POUR Split) is permanently ineligible.
              </p>
            </li>
          </ul>
        </aside>
      </div>

      {isGovernance && connectedAddress && (
        <GovernanceCtoQueue
          connectedAddress={connectedAddress}
          hookGovernance={hookGovernance}
          activeProposalCount={activeProposalCount}
          activeProposalCountLoading={chainQuery.isLoading}
          nowSeconds={nowSeconds}
          lookupPendingProposal={pendingOnChain.proposal}
          onChainChanged={handleChainChanged}
        />
      )}

      <section aria-label="Public CTO queue" className="pour-card-lg min-w-0 space-y-5 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-extrabold text-[var(--ink)]">
              Public CTO Queue
            </h2>
            <p className="text-xs text-[var(--ink2)]">
              Transparent log of submitted, timelocked, executed, vetoed, and rejected applications.
            </p>
          </div>
          <SegmentedPill
            layoutId="cto-queue-filters"
            role="group"
            ariaLabel="Filter CTO applications by status"
            value={statusFilter}
            onChange={(next) => setStatusFilter(next)}
            options={QUEUE_FILTER_OPTIONS}
          />
        </div>

        {publicQueueQuery.isLoading && (
          <div className="space-y-3">
            {[0, 1].map((idx) => (
              <div
                key={`cto-skeleton-${idx}`}
                className="h-24 animate-pulse rounded-2xl border border-[var(--line)] bg-[var(--paper)]"
              />
            ))}
          </div>
        )}

        {publicQueueQuery.isError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--down)]/30 bg-[var(--down)]/10 p-4 text-xs text-[var(--down)]"
          >
            <span>Could not load CTO applications right now.</span>
            <button
              type="button"
              onClick={() => void publicQueueQuery.refetch()}
              className="cursor-pointer font-semibold underline"
            >
              Retry
            </button>
          </div>
        )}

        {!publicQueueQuery.isLoading && !publicQueueQuery.isError && queueItems.length === 0 && (
          <div className="rounded-2xl border border-dashed border-[var(--line)] bg-[var(--paper)] p-6 text-center text-xs text-[var(--ink2)]">
            No CTO applications match this filter yet.
          </div>
        )}

        {!publicQueueQuery.isLoading && !publicQueueQuery.isError && queueItems.length > 0 && (
          <div className="space-y-3">
            {queueItems.map((app) => {
              const badge = CTO_STATUS_META[app.status];
              const proofHref = safeHttpsUrl(app.proofUrl);
              const xHref = safeHttpsUrl(app.xUrl);
              const tgHref = safeHttpsUrl(app.telegramUrl);
              const webHref = safeHttpsUrl(app.websiteUrl);

              return (
                <article
                  key={app.id}
                  data-testid={`public-cto-app-${app.id}`}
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
                      <span className="text-[11px] text-[var(--ink2)]">by</span>
                      <CopyAddress address={app.applicant} />
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>

                    {app.status === 'proposed' && app.executableAt !== null && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--m1)]/40 bg-[var(--m1)]/12 px-2.5 py-0.5 font-mono text-[11px] font-bold text-[var(--m1)]">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        <span>
                          {nowSeconds >= app.executableAt
                            ? 'Ready to execute'
                            : formatCountdown(app.executableAt - nowSeconds)}
                        </span>
                      </span>
                    )}
                  </div>

                  <p className="text-xs leading-relaxed text-[var(--ink)]">{app.reason}</p>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[var(--ink2)]">
                    <span className="font-mono">
                      Applicant snapshot: {app.applicantBalancePct} · Creator snapshot:{' '}
                      {app.creatorBalancePct}
                    </span>
                    {proofHref && (
                      <a
                        href={proofHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-[var(--pour-accent-text)] hover:underline"
                      >
                        <span>Proof</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                    {xHref && (
                      <a
                        href={xHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-[var(--pour-accent-text)] hover:underline"
                      >
                        X
                      </a>
                    )}
                    {tgHref && (
                      <a
                        href={tgHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-[var(--pour-accent-text)] hover:underline"
                      >
                        Telegram
                      </a>
                    )}
                    {webHref && (
                      <a
                        href={webHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-[var(--pour-accent-text)] hover:underline"
                      >
                        Website
                      </a>
                    )}
                    {app.proposeTxHash && (
                      <a
                        href={getExplorerTxUrl(app.proposeTxHash, webConfig.chainId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono font-semibold text-[var(--pour-accent-text)] hover:underline"
                      >
                        <span>Propose tx</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                    {app.executeTxHash && (
                      <a
                        href={getExplorerTxUrl(app.executeTxHash, webConfig.chainId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono font-semibold text-[var(--up)] hover:underline"
                      >
                        <span>Execute tx</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>

                  {app.proposedSplits.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="font-semibold text-[var(--ink2)]">Proposed splits:</span>
                      {app.proposedSplits.map((split) => (
                        <span
                          key={`${app.id}-${split.account}`}
                          className="rounded-lg border border-[var(--line)] bg-[var(--raise)] px-2 py-0.5 font-mono text-[var(--ink)]"
                        >
                          {shortenAddress(split.account)}: {(split.bps / 100).toFixed(2)}%
                        </span>
                      ))}
                    </div>
                  )}

                  {app.reviewNote && (
                    <p className="rounded-xl border border-[var(--line)] bg-[var(--raise)] px-3 py-2 text-[11px] text-[var(--ink2)]">
                      <span className="font-semibold text-[var(--ink)]">Review note:</span>{' '}
                      {app.reviewNote}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
