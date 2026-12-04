import { tr } from "@/i18n";

import { BrowserWallet } from "./browser-wallet";
import {
  authorizationTypedData,
  permitTypedData,
  type PermitFields,
  type TransferAuthorization,
  type UsdcDeployment,
} from "./eip3009";
import { ESCROW_ACCOUNT, TREASURY_ACCOUNT } from "./match-economy";
import type { Micro } from "./money";
import type {
  MatchRecordProof,
  PaymentRail,
  PaymentReceipt,
  PaymentRequest,
  Wallets,
} from "./types";
import { AGENT_WALLETS } from "./wallet-store";

/** `/api/config` response of the settlement agent server. */
export interface SettlementConfig {
  readonly network: string;
  readonly chainId: number;
  readonly usdc: UsdcDeployment;
  readonly merchantName: string;
  readonly hspGateway: {
    readonly url: string;
    readonly live: boolean;
    /** `gateway`/`mcp`: signed payments are executed by HSP (pay-mandate). */
    readonly execution?: "gateway" | "mcp" | "relay";
  };
  readonly agents: {
    readonly escrow: `0x${string}`;
    readonly treasury: `0x${string}`;
    readonly bots: readonly `0x${string}`[];
    readonly relayer: `0x${string}`;
  };
  readonly registry?: { readonly address: string; readonly chainId: number; readonly explorer: string };
  /** NovaMandate contract; when absent, players sign every payment instead. */
  readonly mandate?: { readonly address: `0x${string}`; readonly explorer: string };
}

/** A player's one-signature spending mandate (base units as strings). */
export interface MandateState {
  readonly contract: `0x${string}`;
  readonly budget: string;
  readonly spent: string;
  readonly remaining: string;
  readonly expiry: number;
  readonly active: boolean;
  readonly allowance: string;
}

/** Payment record as returned by the server. */
interface PaymentView {
  readonly id: string;
  readonly state: string;
  readonly txHash?: string;
  readonly explorerUrl?: string;
  readonly error?: string;
  readonly authorization: TransferAuthorization;
}

type Account =
  | { readonly kind: "server"; readonly agent: string; readonly address: `0x${string}` }
  | { readonly kind: "wallet"; readonly wallet: BrowserWallet; readonly address: `0x${string}` };

const TERMINAL = new Set(["payment-safe", "payment-finalized", "payment-failed"]);
const SETTLED = new Set(["payment-included", "payment-safe", "payment-finalized"]);
const POLL_MS = 2500;
const BALANCE_MS = 6000;

/** Settlement agent the hosted game looks for on the player's own machine. */
export const LOCAL_AGENT_URL = "http://localhost:8787";

/**
 * Settlement agent base URL. `VITE_API_BASE` wins; on localhost it is the
 * same origin (the Vite dev proxy); a hosted build calls the agent the
 * player runs locally with `npm run server`.
 */
function apiBase(): string {
  const configured = import.meta.env.VITE_API_BASE;
  if (configured) {
    return configured.replace(/\/$/, "");
  }
  const host = typeof window === "undefined" ? "localhost" : window.location.hostname;
  return host === "localhost" || host === "127.0.0.1" ? "" : LOCAL_AGENT_URL;
}

const API_BASE = apiBase();


async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? `HTTP ${response.status}`);
  }
  return data;
}

/**
 * HSP rail: every transfer is a Cart Mandate issued for the receiver plus an
 * EIP-3009 Payment Mandate signed by the paying agent, settled on-chain by the
 * settlement agent (or the HSP gateway when credentials are configured).
 */
export class ChainRail implements PaymentRail {
  readonly name: string;
  private readonly accounts = new Map<string, Account>();
  private readonly balances = new Map<string, bigint>();
  /** Spending mandates of wallet-bound seats, by seat id. */
  private readonly mandates = new Map<string, MandateState>();
  private readonly pendingOut = new Map<string, { from: string; amount: bigint }>();
  private readonly tracked = new Map<string, PaymentReceipt>();
  private readonly listeners = new Set<(r: PaymentReceipt) => void>();
  /** Latest receipt per payment, for awaitSettled() after tracking ends. */
  private readonly lastSeen = new Map<string, PaymentReceipt>();
  private matchId: string | undefined;
  private pollTimer: number | undefined;
  private balanceTimer: number | undefined;

  constructor(readonly config: SettlementConfig) {
    const executor =
      config.hspGateway.execution === "mcp"
        ? "HSP Agentic Payment (MCP) · items on mandate"
        : config.hspGateway.execution === "gateway"
        ? "HSP gateway (pay-mandate) · items on mandate"
        : config.hspGateway.live
          ? "HSP gateway orders · agent relay"
          : "HSP mandate · agent relay";
    this.name = `${executor} · ${config.network} USDC`;
    this.accounts.set(ESCROW_ACCOUNT.id, { kind: "server", agent: "settlement", address: config.agents.escrow });
    this.accounts.set(TREASURY_ACCOUNT.id, { kind: "server", agent: "treasury", address: config.agents.treasury });
    AGENT_WALLETS.forEach((w, i) => {
      const address = config.agents.bots[i];
      if (address) {
        this.accounts.set(w.id, { kind: "server", agent: `bot${i + 1}`, address });
      }
    });
    this.pollTimer = window.setInterval(() => void this.poll(), POLL_MS);
    this.balanceTimer = window.setInterval(() => void this.refreshBalances(), BALANCE_MS);
    void this.refreshBalances();
  }

  dispose(): void {
    window.clearInterval(this.pollTimer);
    window.clearInterval(this.balanceTimer);
  }

  /**
   * Bind a player seat to the player's own wallet. That wallet signs every
   * payment of the seat (stake, items, bonus) and receives its winnings.
   */
  bindSeat(seatId: string, wallet: BrowserWallet): void {
    const address = wallet.address.toLowerCase();
    for (const [id, account] of this.accounts) {
      if (id !== seatId && account.kind === "wallet" && account.address.toLowerCase() === address) {
        throw new Error(
          tr(
            `이 지갑은 이미 ${id}에 연결되어 있습니다. OKX에서 다른 계정으로 바꾼 뒤 연결하세요.`,
            `This wallet is already connected to ${id}. Switch to another account in OKX first.`,
          ),
        );
      }
    }
    this.accounts.set(seatId, { kind: "wallet", wallet, address: wallet.address });
    void this.refreshBalances();
  }

  unbindSeat(seatId: string): void {
    if (this.accounts.get(seatId)?.kind === "wallet") {
      this.accounts.delete(seatId);
      this.mandates.delete(seatId);
    }
  }

  /**
   * Mixed mode with the HSP gateway: stakes and bonuses are signed per payment
   * and executed by the gateway; mid-match items stay on the mandate so play
   * has no pop-ups.
   */
  signsPerPayment(purpose: PaymentRequest["purpose"]): boolean {
    const viaHsp = this.config.hspGateway.execution === "gateway" || this.config.hspGateway.execution === "mcp";
    return viaHsp && (purpose === "stake" || purpose === "bonus");
  }

  /** True when the server runs NovaMandate (one signature per session). */
  get mandatesEnabled(): boolean {
    return this.config.mandate !== undefined;
  }

  mandateOf(seatId: string): MandateState | undefined {
    return this.mandates.get(seatId);
  }

  /** Mandate budget still usable right now (0 if none, expired or revoked). */
  mandateRemaining(seatId: string): Micro {
    const m = this.mandates.get(seatId);
    if (!m || !m.active || m.expiry * 1000 <= Date.now()) {
      return 0;
    }
    return Math.min(Number(m.remaining), Number(m.allowance));
  }

  /** On-chain USDC of the address behind an account (ignores the mandate). */
  walletBalanceOf(accountId: string): Micro {
    const address = this.addressOf(accountId);
    return address ? Number(this.balances.get(address.toLowerCase()) ?? 0n) : 0;
  }

  /**
   * Open a spending mandate: the seat's wallet signs one gasless EIP-2612
   * permit for NovaMandate; afterwards its payments need no pop-ups.
   */
  async openMandate(seatId: string, budget: Micro, ttlSeconds: number): Promise<MandateState> {
    const wallet = this.walletOf(seatId);
    if (!wallet) {
      throw new Error(`seat ${seatId} has no wallet`);
    }
    const { permit } = await api<{ permit: PermitFields }>("/api/mandates/terms", {
      owner: wallet.address,
      budget: String(budget),
      ttlSeconds: String(ttlSeconds),
    });
    const signature = await wallet.signTypedData(permitTypedData(this.config.usdc, permit));
    const { mandate } = await api<{ mandate: MandateState }>("/api/mandates", { permit, signature });
    this.mandates.set(seatId, mandate);
    return mandate;
  }

  /** Revoke the seat's mandate with a value-0 permit (also gasless). */
  async revokeMandate(seatId: string): Promise<MandateState> {
    const wallet = this.walletOf(seatId);
    if (!wallet) {
      throw new Error(`seat ${seatId} has no wallet`);
    }
    const { permit } = await api<{ permit: PermitFields }>("/api/mandates/revoke-terms", { owner: wallet.address });
    const signature = await wallet.signTypedData(permitTypedData(this.config.usdc, permit));
    const { mandate } = await api<{ mandate: MandateState }>("/api/mandates/revoke", { permit, signature });
    this.mandates.set(seatId, mandate);
    return mandate;
  }

  /** The player wallet bound to a seat, if any. */
  walletOf(seatId: string): BrowserWallet | undefined {
    const account = this.accounts.get(seatId);
    return account?.kind === "wallet" ? account.wallet : undefined;
  }

  addressOf(accountId: string): `0x${string}` | undefined {
    return this.accounts.get(accountId)?.address;
  }

  /**
   * Spendable balance: on-chain USDC minus outgoing payments not yet mined,
   * further capped by the remaining spending mandate for wallet seats.
   */
  balanceOf(accountId: string): Micro {
    const address = this.addressOf(accountId);
    if (!address) {
      return 0;
    }
    let pending = 0n;
    for (const p of this.pendingOut.values()) {
      if (p.from === accountId) {
        pending += p.amount;
      }
    }
    let value = (this.balances.get(address.toLowerCase()) ?? 0n) - pending;
    if (this.accounts.get(accountId)?.kind === "wallet" && this.mandatesEnabled) {
      // The mandate's remaining figure already counts mined pulls only.
      const mandateLeft = BigInt(this.mandateRemaining(accountId)) - pending;
      value = mandateLeft < value ? mandateLeft : value;
    }
    return Number(value > 0n ? value : 0n);
  }

  async getBalance(accountId: string): Promise<Micro> {
    await this.refreshBalances();
    return this.balanceOf(accountId);
  }

  onReceipt(listener: (receipt: PaymentReceipt) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  awaitSettled(txId: string, timeoutMs = 180_000): Promise<PaymentReceipt> {
    const current = this.tracked.get(txId);
    if (!current) {
      // Not tracked any more: it already reached a terminal state.
      return Promise.resolve(this.lastSeen.get(txId) ?? failedReceipt(txId, "unknown payment"));
    }
    return new Promise(resolve => {
      const timer = window.setTimeout(() => {
        stop();
        resolve({ ...current, status: "failed", error: "timed out waiting for the block" });
      }, timeoutMs);
      const stop = this.onReceipt(r => {
        if (r.txId !== txId) {
          return;
        }
        if (r.status === "failed" || SETTLED.has(r.hspState ?? "")) {
          window.clearTimeout(timer);
          stop();
          resolve(r);
        }
      });
    });
  }

  async openMatch(matchId: string, accountIds: readonly string[]): Promise<void> {
    this.matchId = matchId;
    const participants = accountIds.map(id => this.addressOf(id)).filter((a): a is `0x${string}` => !!a);
    await api("/api/matches", { matchId, participants });
  }

  async recordMatch(matchId: string, plan: unknown, winnerId: string | undefined): Promise<MatchRecordProof> {
    const p = plan as { pot: number; totalItemSpend: number; players: Array<{ id: string; bonus: number }> };
    const bonus = winnerId ? p.players.find(x => x.id === winnerId)?.bonus ?? 0 : 0;
    return api<MatchRecordProof>(`/api/matches/${matchId}/record`, {
      winner: winnerId ? this.addressOf(winnerId) : undefined,
      plan,
      pot: String(p.pot),
      bonus: String(bonus),
      totalItemSpend: String(p.totalItemSpend),
    });
  }

  async transfer(request: PaymentRequest): Promise<PaymentReceipt> {
    const from = this.accounts.get(request.from);
    const to = this.accounts.get(request.to);
    let receipt: PaymentReceipt;
    try {
      if (!from || !to) {
        throw new Error(`unknown account ${!from ? request.from : request.to}`);
      }
      let view: PaymentView;
      const common = {
        to: to.address,
        amount: String(request.amount),
        purpose: request.purpose,
        memo: request.memo,
        matchId: this.matchId,
      };
      if (from.kind === "server") {
        view = await api<PaymentView>("/api/agents/pay", { ...common, agent: from.agent });
      } else if (this.mandatesEnabled && !this.signsPerPayment(request.purpose)) {
        // The player's payment agent pays under the standing mandate: no pop-up.
        view = await api<PaymentView>("/api/mandates/pay", { ...common, owner: from.address });
      } else {
        const terms = await api<PaymentView>("/api/terms", { ...common, from: from.address });
        // The player's own wallet (OKX) signs the Payment Mandate: one pop-up.
        const signature = await from.wallet.signTypedData(
          authorizationTypedData(this.config.usdc, terms.authorization),
        );
        view = await api<PaymentView>(`/api/payments/${terms.id}/mandate`, { signature });
      }
      receipt = this.toReceipt(request, view);
    } catch (err) {
      receipt = {
        ...request,
        txId: `failed-${Date.now()}`,
        status: "failed",
        timestamp: Date.now(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
    if (receipt.status === "confirmed" && !TERMINAL.has(receipt.hspState ?? "")) {
      this.tracked.set(receipt.txId, receipt);
      this.pendingOut.set(receipt.txId, { from: request.from, amount: BigInt(request.amount) });
    }
    this.emit(receipt);
    return receipt;
  }

  private toReceipt(request: PaymentRequest, view: PaymentView): PaymentReceipt {
    return {
      ...request,
      txId: view.id,
      status: view.state === "payment-failed" ? "failed" : "confirmed",
      timestamp: Date.now(),
      error: view.error,
      hspState: view.state,
      chainTx: view.txHash,
      explorerUrl: view.explorerUrl,
    };
  }

  private async poll(): Promise<void> {
    if (this.tracked.size === 0) {
      return;
    }
    const ids = [...this.tracked.keys()].join(",");
    try {
      const { payments } = await api<{ payments: PaymentView[] }>(`/api/payments?ids=${ids}`);
      let mined = false;
      for (const view of payments) {
        const prev = this.tracked.get(view.id);
        if (!prev || (prev.hspState === view.state && prev.chainTx === view.txHash)) {
          continue;
        }
        const next: PaymentReceipt = {
          ...prev,
          status: view.state === "payment-failed" ? "failed" : "confirmed",
          error: view.error,
          hspState: view.state,
          chainTx: view.txHash,
          explorerUrl: view.explorerUrl,
        };
        if (SETTLED.has(view.state) || view.state === "payment-failed") {
          this.pendingOut.delete(view.id);
          mined = true;
        }
        if (TERMINAL.has(view.state)) {
          this.tracked.delete(view.id);
        } else {
          this.tracked.set(view.id, next);
        }
        this.emit(next);
      }
      if (mined) {
        void this.refreshBalances();
      }
    } catch (err) {
      console.warn("Payment status poll failed", err);
    }
  }

  private async refreshBalances(): Promise<void> {
    void this.refreshMandates();
    const addresses = [...new Set([...this.accounts.values()].map(a => a.address))];
    try {
      const { balances } = await api<{ balances: Record<string, string> }>(
        `/api/balances?addresses=${addresses.join(",")}`,
      );
      for (const [address, value] of Object.entries(balances)) {
        this.balances.set(address.toLowerCase(), BigInt(value));
      }
    } catch (err) {
      console.warn("Balance refresh failed", err);
    }
  }

  private async refreshMandates(): Promise<void> {
    if (!this.mandatesEnabled) {
      return;
    }
    const seats = [...this.accounts].filter(([, a]) => a.kind === "wallet");
    await Promise.allSettled(
      seats.map(async ([seatId, account]) => {
        this.mandates.set(seatId, await api<MandateState>(`/api/mandates/${account.address}`));
      }),
    );
  }

  private emit(receipt: PaymentReceipt): void {
    this.lastSeen.set(receipt.txId, receipt);
    for (const listener of this.listeners) {
      listener(receipt);
    }
  }
}

function failedReceipt(txId: string, error: string): PaymentReceipt {
  return { from: "", to: "", amount: 0, purpose: "stake", memo: "", txId, status: "failed", timestamp: Date.now(), error };
}

/** On-chain wallet backend: players' own wallets (OKX) for humans, server agents for bots. */
export class ChainWallets implements Wallets {
  readonly mode = "chain";
  readonly canFaucet = false;

  private constructor(readonly rail: ChainRail) {}

  /**
   * Connect to the settlement agent server; throws if it is not running.
   * Re-binds Player 1 to an already-authorized wallet without a pop-up.
   */
  static async connect(): Promise<ChainWallets> {
    const config = await api<SettlementConfig>("/api/config");
    const wallets = new ChainWallets(new ChainRail(config));
    try {
      const restored = await BrowserWallet.restore();
      if (restored) {
        wallets.rail.bindSeat("p1", restored);
      }
    } catch (err) {
      console.warn("Could not restore the wallet connection", err);
    }
    return wallets;
  }

  /** Ask the wallet extension for an account and bind it to a seat. */
  async connectSeat(seatId: string): Promise<BrowserWallet> {
    const wallet = await BrowserWallet.connect(this.rail.config.usdc);
    this.rail.bindSeat(seatId, wallet);
    return wallet;
  }

  disconnectSeat(seatId: string): void {
    this.rail.unbindSeat(seatId);
  }

  walletOf(seatId: string): BrowserWallet | undefined {
    return this.rail.walletOf(seatId);
  }

  balanceOf(accountId: string): Micro {
    return this.rail.balanceOf(accountId);
  }

  faucet(): void {
    // Real testnet USDC comes from the Circle faucet, not from the game.
  }

  ensureAgentFloat(): void {
    // Bot agents hold real testnet USDC; they are topped up by the operator.
  }

  dispose(): void {
    this.rail.dispose();
  }
}
