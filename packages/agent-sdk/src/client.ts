import {
  ALPHA_VAULT_MAX_OPEN_POSITIONS,
  ELYSIUM_MAINNET,
  POUR_ALPHA_VAULT_ABI,
} from '@pour/shared';
import {
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export const DEFAULT_POUR_API_BASE_URL = 'https://api.pourmarkets.xyz';
export const DEFAULT_POUR_WS_URL = 'wss://api.pourmarkets.xyz/ws';
const BPS_DENOMINATOR = 10_000n;
const DEFAULT_DEADLINE_SECONDS = 120;
const DEFAULT_RECONNECT_BASE_DELAY_MS = 500;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 30_000;
const MAX_RECONNECT_EXPONENT = 30;
const WS_OPEN_READY_STATE = 1;

export interface AgentWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type AgentWsEvent = Record<string, unknown>;

export interface PourAlphaAgentClientOptions {
  readonly vaultAddress: Address;
  readonly rpcUrl?: string;
  readonly chain?: Chain;
  readonly apiBaseUrl?: string;
  readonly wsUrl?: string;
  readonly operatorPrivateKey?: Hex;
  readonly walletClient?: WalletClient;
  readonly publicClient?: PublicClient;
  readonly webSocketFactory?: (url: string) => AgentWebSocketLike;
  readonly reconnectBaseDelayMs?: number;
  readonly reconnectMaxDelayMs?: number;
}

export interface AlphaVaultOnChainState {
  readonly manager: Address;
  readonly operator: Address;
  readonly isAiAgent: boolean;
  readonly operatorPaused: boolean;
  readonly tradingKntq: bigint;
  readonly totalOpenCostBasisKntq: bigint;
  readonly totalShares: bigint;
  readonly navPerShare: bigint;
  readonly highWaterMarkNavPerShare: bigint;
  readonly maxTokenWeightBps: number;
  readonly dailyDrawdownLimitBps: number;
  readonly minTokenAgeSec: number;
  readonly openPositions: readonly Address[];
}

export type CanBuyResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export interface VaultTradeParams {
  readonly token: Address;
  readonly isBuy: boolean;
  readonly amountIn: bigint;
  readonly minOut: bigint;
  readonly deadlineSeconds?: number;
}

export interface VaultTxResult {
  readonly hash: Hex;
  waitForReceipt(): Promise<TransactionReceipt>;
}

/**
 * Operator SDK client for interacting with a deployed `PourAlphaVault` clone and live Pour WebSocket feeds.
 */
export class PourAlphaAgentClient {
  readonly vaultAddress: Address;
  readonly apiBaseUrl: string;
  readonly wsUrl: string;
  private readonly chain: Chain;
  private readonly publicClient: PublicClient;
  private readonly walletClient: WalletClient | null;
  private readonly account: Account | null;
  private readonly webSocketFactory: (url: string) => AgentWebSocketLike;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;

  constructor(options: PourAlphaAgentClientOptions) {
    this.vaultAddress = getAddress(options.vaultAddress);
    this.chain = options.chain ?? ELYSIUM_MAINNET;
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_POUR_API_BASE_URL).replace(/\/+$/, '');
    this.wsUrl = options.wsUrl ?? DEFAULT_POUR_WS_URL;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;

    const resolvedRpcUrl = options.rpcUrl?.trim() || this.chain.rpcUrls.default.http[0]!;
    this.publicClient =
      options.publicClient ??
      createPublicClient({
        chain: this.chain,
        transport: http(resolvedRpcUrl, { timeout: 15_000 }),
      });

    const derivedAccount = options.operatorPrivateKey
      ? privateKeyToAccount(options.operatorPrivateKey)
      : null;

    this.walletClient =
      options.walletClient ??
      (derivedAccount
        ? createWalletClient({
            account: derivedAccount,
            chain: this.chain,
            transport: http(resolvedRpcUrl, { timeout: 15_000 }),
          })
        : null);

    this.account = derivedAccount ?? this.walletClient?.account ?? null;

    this.webSocketFactory =
      options.webSocketFactory ??
      ((url: string) => {
        const WebSocketCtor = (globalThis as { WebSocket?: new (url: string) => AgentWebSocketLike })
          .WebSocket;
        if (!WebSocketCtor) {
          throw new Error('Global WebSocket is unavailable; provide webSocketFactory in options');
        }
        return new WebSocketCtor(url);
      });
  }

  /** Reads all core vault risk parameters and accounting state in a single Multicall3 round-trip. */
  async getVaultState(): Promise<AlphaVaultOnChainState> {
    const [
      manager,
      operator,
      isAiAgent,
      operatorPaused,
      tradingKntq,
      totalOpenCostBasisKntq,
      totalShares,
      navPerShare,
      highWaterMarkNavPerShare,
      maxTokenWeightBps,
      dailyDrawdownLimitBps,
      minTokenAgeSec,
      openPositions,
    ] = await this.publicClient.multicall({
      allowFailure: false,
      contracts: [
        { address: this.vaultAddress, abi: POUR_ALPHA_VAULT_ABI, functionName: 'manager' },
        { address: this.vaultAddress, abi: POUR_ALPHA_VAULT_ABI, functionName: 'operator' },
        { address: this.vaultAddress, abi: POUR_ALPHA_VAULT_ABI, functionName: 'isAiAgent' },
        { address: this.vaultAddress, abi: POUR_ALPHA_VAULT_ABI, functionName: 'operatorPaused' },
        { address: this.vaultAddress, abi: POUR_ALPHA_VAULT_ABI, functionName: 'tradingKntq' },
        {
          address: this.vaultAddress,
          abi: POUR_ALPHA_VAULT_ABI,
          functionName: 'totalOpenCostBasisKntq',
        },
        { address: this.vaultAddress, abi: POUR_ALPHA_VAULT_ABI, functionName: 'totalShares' },
        { address: this.vaultAddress, abi: POUR_ALPHA_VAULT_ABI, functionName: 'navPerShare' },
        {
          address: this.vaultAddress,
          abi: POUR_ALPHA_VAULT_ABI,
          functionName: 'highWaterMarkNavPerShare',
        },
        {
          address: this.vaultAddress,
          abi: POUR_ALPHA_VAULT_ABI,
          functionName: 'maxTokenWeightBps',
        },
        {
          address: this.vaultAddress,
          abi: POUR_ALPHA_VAULT_ABI,
          functionName: 'dailyDrawdownLimitBps',
        },
        { address: this.vaultAddress, abi: POUR_ALPHA_VAULT_ABI, functionName: 'minTokenAgeSec' },
        {
          address: this.vaultAddress,
          abi: POUR_ALPHA_VAULT_ABI,
          functionName: 'getOpenPositions',
        },
      ],
    });

    return {
      manager: getAddress(manager),
      operator: getAddress(operator),
      isAiAgent,
      operatorPaused,
      tradingKntq,
      totalOpenCostBasisKntq,
      totalShares,
      navPerShare,
      highWaterMarkNavPerShare,
      maxTokenWeightBps: Number(maxTokenWeightBps),
      dailyDrawdownLimitBps: Number(dailyDrawdownLimitBps),
      minTokenAgeSec: Number(minTokenAgeSec),
      openPositions: openPositions.map((addr) => getAddress(addr)),
    };
  }

  /** Evaluates on-chain buy guardrails locally before submitting a transaction. */
  async canBuy(
    token: Address,
    amountKntq: bigint,
    cachedState?: AlphaVaultOnChainState,
  ): Promise<CanBuyResult> {
    if (amountKntq <= 0n) {
      return { ok: false, reason: 'amountKntq must be greater than 0' };
    }

    const state = cachedState ?? (await this.getVaultState());
    if (state.operatorPaused) {
      return { ok: false, reason: 'operator is paused by daily drawdown limit' };
    }
    if (amountKntq > state.tradingKntq) {
      return { ok: false, reason: 'insufficient tradingKntq balance for buy amount' };
    }

    const normalizedToken = getAddress(token);
    const isAlreadyOpen = state.openPositions.some(
      (pos) => pos.toLowerCase() === normalizedToken.toLowerCase(),
    );

    if (!isAlreadyOpen && state.openPositions.length >= ALPHA_VAULT_MAX_OPEN_POSITIONS) {
      return {
        ok: false,
        reason: `max open positions reached (${ALPHA_VAULT_MAX_OPEN_POSITIONS})`,
      };
    }

    const existingCostBasis = isAlreadyOpen
      ? await this.publicClient.readContract({
          address: this.vaultAddress,
          abi: POUR_ALPHA_VAULT_ABI,
          functionName: 'positionCostBasisKntq',
          args: [normalizedToken],
        })
      : 0n;

    const totalBookKntq = state.tradingKntq + state.totalOpenCostBasisKntq;
    const maxWeightKntq = (totalBookKntq * BigInt(state.maxTokenWeightBps)) / BPS_DENOMINATOR;
    if (existingCostBasis + amountKntq > maxWeightKntq) {
      return {
        ok: false,
        reason: `buy exceeds max token weight (${state.maxTokenWeightBps} bps)`,
      };
    }

    return { ok: true };
  }

  private requireSigner(): { readonly walletClient: WalletClient; readonly account: Account } {
    if (!this.walletClient || !this.account) {
      throw new Error('Operator walletClient or operatorPrivateKey is required for write actions');
    }
    return { walletClient: this.walletClient, account: this.account };
  }

  private wrapTx(hash: Hex): VaultTxResult {
    return {
      hash,
      waitForReceipt: () => this.publicClient.waitForTransactionReceipt({ hash }),
    };
  }

  /** Submits a scoped `PourAlphaVault.trade(...)` call after local pre-flight guardrail checks on buys. */
  async trade(params: VaultTradeParams): Promise<VaultTxResult> {
    if (params.amountIn <= 0n) {
      throw new Error('amountIn must be greater than 0');
    }

    const normalizedToken = getAddress(params.token);
    if (params.isBuy) {
      const preflight = await this.canBuy(normalizedToken, params.amountIn);
      if (!preflight.ok) {
        throw new Error(`Trade pre-flight rejected: ${preflight.reason}`);
      }
    }

    const { walletClient, account } = this.requireSigner();
    const deadlineSeconds = params.deadlineSeconds ?? DEFAULT_DEADLINE_SECONDS;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + deadlineSeconds);

    const hash = await walletClient.writeContract({
      account,
      chain: this.chain,
      address: this.vaultAddress,
      abi: POUR_ALPHA_VAULT_ABI,
      functionName: 'trade',
      args: [normalizedToken, params.isBuy, params.amountIn, params.minOut, deadline],
    });

    return this.wrapTx(hash);
  }

  /** Harvests accrued KNTQ hard-asset dividends for an open vault position. */
  async harvestDividends(token: Address): Promise<VaultTxResult> {
    const { walletClient, account } = this.requireSigner();
    const hash = await walletClient.writeContract({
      account,
      chain: this.chain,
      address: this.vaultAddress,
      abi: POUR_ALPHA_VAULT_ABI,
      functionName: 'harvestDividends',
      args: [getAddress(token)],
    });
    return this.wrapTx(hash);
  }

  /** Settles a flat vault epoch (processes pending deposits/redeems and crystallizes HWM fees). */
  async settleEpoch(): Promise<VaultTxResult> {
    const { walletClient, account } = this.requireSigner();
    const hash = await walletClient.writeContract({
      account,
      chain: this.chain,
      address: this.vaultAddress,
      abi: POUR_ALPHA_VAULT_ABI,
      functionName: 'settleEpoch',
    });
    return this.wrapTx(hash);
  }

  /**
   * Subscribes to live Pour WebSocket channels with capped exponential backoff reconnects.
   * Returns a cleanup function that unsubscribes and closes the socket permanently.
   */
  subscribe(channels: readonly string[], onEvent: (event: AgentWsEvent) => void): () => void {
    const uniqueChannels = [...new Set(channels.map((ch) => ch.trim()).filter((ch) => ch.length > 0))];
    let closed = false;
    let attempt = 0;
    let socket: AgentWebSocketLike | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleReconnect = (): void => {
      if (closed || reconnectTimer !== null) return;
      const delay = Math.min(
        this.reconnectBaseDelayMs * 2 ** Math.min(attempt, MAX_RECONNECT_EXPONENT),
        this.reconnectMaxDelayMs,
      );
      attempt = Math.min(attempt + 1, MAX_RECONNECT_EXPONENT);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!closed) {
          connect();
        }
      }, delay);
    };

    const connect = (): void => {
      if (closed) return;
      let ws: AgentWebSocketLike;
      try {
        ws = this.webSocketFactory(this.wsUrl);
      } catch {
        scheduleReconnect();
        return;
      }
      socket = ws;

      ws.onopen = () => {
        if (closed) {
          ws.close();
          return;
        }
        attempt = 0;
        for (const channel of uniqueChannels) {
          ws.send(JSON.stringify({ type: 'subscribe', channel }));
        }
      };

      ws.onmessage = (event) => {
        if (closed) return;
        const raw = typeof event.data === 'string' ? event.data : String(event.data);
        try {
          const parsed: unknown = JSON.parse(raw);
          if (typeof parsed === 'object' && parsed !== null) {
            onEvent(parsed as AgentWsEvent);
          }
        } catch {
          // Ignore malformed non-JSON frames
        }
      };

      ws.onerror = () => {
        // Reconnect is driven from onclose to avoid duplicate timers
      };

      ws.onclose = () => {
        if (socket === ws) {
          socket = null;
        }
        if (!closed) {
          scheduleReconnect();
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (socket) {
        const active = socket;
        socket = null;
        if (active.readyState === WS_OPEN_READY_STATE) {
          for (const channel of uniqueChannels) {
            try {
              active.send(JSON.stringify({ type: 'unsubscribe', channel }));
            } catch {
              // Ignore teardown send errors
            }
          }
        }
        try {
          active.close();
        } catch {
          // Ignore already-closed sockets
        }
      }
    };
  }
}
