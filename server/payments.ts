import { randomBytes } from "node:crypto";

import { keccak256, recoverTypedDataAddress, toHex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

import {
  authorizationTypedData,
  type HspPaymentState,
  type TransferAuthorization,
} from "../src/payment/eip3009";
import { Relayer, type NetworkClients } from "./chain";
import type { ServerConfig } from "./config";
import { createCartMandate, formatUsd, type CartMandate } from "./hsp/cart-mandate";
import { HspMcpClient, type McpPrepared } from "./hsp/mcp-client";
import { HspMerchantClient, type GatewayPayment } from "./hsp/merchant-client";
import {
  buildPaymentMandate,
  buildPaymentPayload,
  flowIdFromPaymentUrl,
  gatewayAuthorization,
} from "./hsp/payment-mandate";
import { MandateService } from "./mandate";

/** Why money moves; mirrors the game's PaymentPurpose. */
export type Purpose = "stake" | "item" | "pot-payout" | "bonus" | "refund" | "reward" | "fund-agent" | "withdraw";

/** One HSP payment: Cart Mandate (terms) → Payment Mandate (signature) → on-chain settlement. */
export interface PaymentRecord {
  readonly id: string;
  readonly cartMandateId: string;
  readonly matchId: string | undefined;
  readonly purpose: Purpose;
  readonly memo: string;
  readonly from: `0x${string}`;
  readonly to: `0x${string}`;
  readonly amount: string;
  readonly cartMandate: CartMandate;
  /**
   * How the payer authorized it: a per-payment EIP-3009 signature (agents),
   * or the payer's standing spending mandate (players, signed once).
   */
  readonly kind: "eip3009" | "mandate";
  /** EIP-3009 authorization to sign; absent for mandate pulls. */
  readonly authorization: TransferAuthorization | undefined;
  signature: `0x${string}` | undefined;
  state: HspPaymentState;
  txHash: `0x${string}` | undefined;
  error: string | undefined;
  /** Gateway order registration result when HSP credentials are configured. */
  gateway:
    | {
        readonly paymentUrl?: string;
        /** Checkout flow id (ID3), needed by pay-mandate. */
        readonly flowId?: string;
        /** Amount the gateway quoted for authorization (base units, incl. fees). */
        readonly quote?: string;
        readonly error?: string;
      }
    | undefined;
  readonly executor: string;
  readonly createdAt: number;
  updatedAt: number;
}

/** Server-held agent wallets. */
export interface AgentBook {
  readonly settlement: PrivateKeyAccount;
  readonly treasury: PrivateKeyAccount;
  readonly bots: readonly PrivateKeyAccount[];
}

/** Bot spending policy, modelled on HSP's SpendGuard (per-tx cap, per-match cap, allowlist). */
export interface SpendPolicy {
  readonly perTxCap: bigint;
  readonly perMatchCap: bigint;
}

export const BOT_POLICY: SpendPolicy = { perTxCap: 1_000_000n, perMatchCap: 8_000_000n };
const TREASURY_REWARD_CAP = 100_000n;
const AUTH_TTL_SECONDS = 3600n;
const GATEWAY_STATES = new Set<HspPaymentState>([
  "payment-required",
  "payment-submitted",
  "payment-verified",
  "payment-processing",
  "payment-included",
  "payment-safe",
  "payment-finalized",
  "payment-failed",
]);
const GATEWAY_POLL_MS = 2000;
const GATEWAY_TIMEOUT_MS = 240_000;
/** Largest gateway fee we accept on top of the cart amount (0.10 USDC). */
const MAX_GATEWAY_FEE = 100_000n;

interface MatchState {
  readonly participants: Set<string>;
  escrowIn: bigint;
  escrowOut: bigint;
  readonly spentBy: Map<string, bigint>;
  readonly paymentIds: string[];
}

/** Core of the settlement agent: issues terms, verifies mandates, executes and tracks payments. */
export class PaymentEngine {
  readonly agents: AgentBook;
  private readonly records = new Map<string, PaymentRecord>();
  private readonly matches = new Map<string, MatchState>();
  private readonly relayer: Relayer;
  private readonly gateway: HspMerchantClient | undefined;
  /** HSP Agentic Payment MCP, when it executes signed payments. */
  private readonly mcp: HspMcpClient | undefined;
  /** Locked quotes awaiting the payer's signature, per payment id. */
  private readonly mcpPrepared = new Map<string, McpPrepared>();
  /** Spending mandates (NovaMandate), when deployed. */
  readonly mandates: MandateService | undefined;
  /** Mandate pulls broadcast but not yet mined, per owner. */
  private readonly pendingPulls = new Map<string, bigint>();

  constructor(
    private readonly config: ServerConfig,
    private readonly net: NetworkClients,
  ) {
    this.agents = {
      settlement: privateKeyToAccount(config.keys.settlement),
      treasury: privateKeyToAccount(config.keys.treasury),
      bots: config.keys.bots.map(k => privateKeyToAccount(k)),
    };
    this.relayer = new Relayer(net, config.keys.settlement, config.rpc[net.network]);
    this.mandates = config.mandateAddress
      ? new MandateService(net, this.relayer, config.mandateAddress)
      : undefined;
    this.gateway = config.hsp.live
      ? new HspMerchantClient(config.hsp.gatewayUrl, config.hsp.appKey, config.hsp.appSecret)
      : undefined;
    this.mcp =
      config.hsp.execution === "mcp" ? new HspMcpClient(config.hsp.mcpUrl, config.hsp.merchantName) : undefined;
  }

  /** True when signed payments are executed by the HSP gateway (pay-mandate). */
  get viaGateway(): boolean {
    return this.config.hsp.execution === "gateway" && this.gateway !== undefined;
  }

  get relayerAddress(): `0x${string}` {
    return this.relayer.account.address;
  }

  /**
   * Register a match so agent policies can allowlist its participants, and
   * allowlist them on-chain for mandate pulls.
   */
  async openMatch(matchId: string, participants: readonly `0x${string}`[]): Promise<void> {
    if (this.mandates && participants.length > 0) {
      await this.mandates.registerMatch(matchId, participants);
    }
    this.matches.set(matchId, {
      participants: new Set(participants.map(p => p.toLowerCase())),
      escrowIn: 0n,
      escrowOut: 0n,
      spentBy: new Map(),
      paymentIds: [],
    });
  }

  matchPaymentIds(matchId: string): readonly string[] {
    return this.matches.get(matchId)?.paymentIds ?? [];
  }

  /** Wait until every payment of a match has left the pre-broadcast states (or time out). */
  async awaitBroadcast(matchId: string, timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const waiting = new Set<HspPaymentState>(["payment-required", "payment-submitted", "payment-verified"]);
    while (Date.now() < deadline) {
      const pending = this.getRecords(this.matchPaymentIds(matchId)).filter(
        r => waiting.has(r.state) && (r.signature !== undefined || r.kind === "mandate"),
      );
      if (pending.length === 0) {
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  getRecords(ids: readonly string[]): PaymentRecord[] {
    return ids.map(id => this.records.get(id)).filter((r): r is PaymentRecord => r !== undefined);
  }

  /**
   * Receiving agent publishes payment terms: a signed HSP Cart Mandate with
   * `pay_to` = the receiver, plus the EIP-3009 authorization the payer must sign.
   */
  async issueTerms(input: {
    readonly from: `0x${string}`;
    readonly to: `0x${string}`;
    readonly amount: bigint;
    readonly purpose: Purpose;
    readonly memo: string;
    readonly matchId?: string;
    readonly kind?: PaymentRecord["kind"];
  }): Promise<PaymentRecord> {
    const kind = input.kind ?? "eip3009";
    if (input.amount <= 0n) {
      throw new Error("amount must be positive");
    }
    if (!this.config.hsp.merchantKeyPem) {
      throw new Error("merchant key missing: cannot sign Cart Mandates");
    }
    const id = `NB-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const cartMandate = createCartMandate(
      {
        cartMandateId: `CART-${id}`,
        paymentRequestId: id,
        payTo: input.to,
        amount: input.amount,
        label: `${input.purpose}: ${input.memo}`.slice(0, 120),
        merchantName: this.config.hsp.merchantName,
        usdc: this.net.usdc,
      },
      this.config.hsp.merchantKeyPem,
    );
    const gatewayRun = this.viaGateway && kind === "eip3009";
    const now = BigInt(Math.floor(Date.now() / 1000));
    let authorization: TransferAuthorization = gatewayRun
      ? // The gateway checks the authorization the way its own checkout builds it.
        gatewayAuthorization(input.from, input.to, input.amount)
      : {
          from: input.from,
          to: input.to,
          value: input.amount.toString(),
          validAfter: "0",
          validBefore: (now + AUTH_TTL_SECONDS).toString(),
          // Binding the EIP-3009 nonce to the payment request id links mandate and transfer.
          nonce: keccak256(toHex(`${id}:${randomBytes(8).toString("hex")}`)),
        };
    let gateway: PaymentRecord["gateway"];
    const mcpRun = this.mcp !== undefined && kind === "eip3009";
    if (mcpRun && this.mcp) {
      // HSP signs the order for the team and locks a quote; the payer signs
      // exactly the EIP-3009 message it returns.
      const { merchant_name: _serverSets, ...contents } = cartMandate.contents;
      const order = await this.mcp.createOrder(input.to, { contents });
      const prepared = await this.mcp.preparePayment(order.flow_id, input.from);
      authorization = checkPrepared(prepared, input.from, input.to, input.amount);
      this.mcpPrepared.set(id, prepared);
      gateway = { paymentUrl: order.payment_url, flowId: order.flow_id, quote: authorization.value };
    }
    if (gatewayRun && this.gateway) {
      // Register the order (Cart Mandate) and get the amount to authorize.
      const order = await this.gateway.createOrder(cartMandate);
      const flowId = flowIdFromPaymentUrl(order.payment_url);
      const unsigned = buildPaymentPayload({
        usdc: this.net.usdc,
        payTo: input.to,
        amount: input.amount,
        authorization,
        signature: "",
        description: this.config.hsp.merchantName,
        resourceUrl: order.payment_url,
      });
      const quote = await this.gateway.estimateFee(unsigned, id);
      const quoted = BigInt(quote.token_total_raw || "0");
      const value = quoted > input.amount ? quoted : input.amount;
      authorization = { ...authorization, value: value.toString() };
      gateway = { paymentUrl: order.payment_url, flowId, quote: value.toString() };
    }
    const record: PaymentRecord = {
      id,
      cartMandateId: cartMandate.contents.id,
      matchId: input.matchId,
      purpose: input.purpose,
      memo: input.memo,
      from: input.from,
      to: input.to,
      amount: input.amount.toString(),
      cartMandate,
      kind,
      authorization: kind === "eip3009" ? authorization : undefined,
      signature: undefined,
      state: "payment-required",
      txHash: undefined,
      error: undefined,
      gateway,
      executor: mcpRun
        ? "hsp-agentic-payment-mcp"
        : gatewayRun
        ? "hsp-gateway"
        : `${this.gateway ? "hsp-gateway-order+" : ""}${kind === "mandate" ? "mandate-pull" : "agent-relay"}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.records.set(id, record);
    if (input.matchId) {
      this.matches.get(input.matchId)?.paymentIds.push(id);
    }
    if (this.gateway && !gatewayRun && kind === "eip3009") {
      // Relay mode with credentials: still register every order with HSP.
      try {
        const order = await this.gateway.createOrder(cartMandate);
        record.gateway = { paymentUrl: order.payment_url };
      } catch (err) {
        record.gateway = { error: (err as Error).message };
        console.warn(JSON.stringify({ level: "warn", msg: "HSP order registration failed", id, err: (err as Error).message }));
      }
    }
    return record;
  }

  /** Accept the payer's Payment Mandate signature, verify it, and settle on-chain. */
  async submitMandate(id: string, signature: `0x${string}`): Promise<PaymentRecord> {
    const record = this.records.get(id);
    if (!record) {
      throw new Error(`unknown payment ${id}`);
    }
    if (record.state !== "payment-required") {
      return record;
    }
    if (!record.authorization) {
      throw new Error(`payment ${id} is settled under a spending mandate, not a signature`);
    }
    record.signature = signature;
    this.touch(record, "payment-submitted");
    const signer = await recoverTypedDataAddress({
      ...authorizationTypedData(this.net.usdc, record.authorization),
      signature,
    });
    if (signer.toLowerCase() !== record.from.toLowerCase()) {
      record.error = `mandate signed by ${signer}, expected ${record.from}`;
      this.touch(record, "payment-failed");
      return record;
    }
    this.touch(record, "payment-verified");
    this.trackMatchFlows(record);
    if (this.mcpPrepared.has(record.id)) {
      void this.executeViaMcp(record);
    } else {
      void (record.gateway?.flowId ? this.executeViaGateway(record) : this.execute(record));
    }
    return record;
  }

  /**
   * A server-held agent (bot, escrow, treasury) pays: issue terms, apply its
   * policy, sign the mandate with its own key, then settle.
   */
  async agentPay(input: {
    readonly agent: "settlement" | "treasury" | `bot${number}`;
    readonly to: `0x${string}`;
    readonly amount: bigint;
    readonly purpose: Purpose;
    readonly memo: string;
    readonly matchId?: string;
  }): Promise<PaymentRecord> {
    const account = this.resolveAgent(input.agent);
    this.enforcePolicy(input.agent, account.address, input.to, input.amount, input.purpose, input.matchId);
    const record = await this.issueTerms({ ...input, from: account.address });
    const authorization = record.authorization as TransferAuthorization;
    const signature = await account.signTypedData(authorizationTypedData(this.net.usdc, authorization));
    return this.submitMandate(record.id, signature);
  }

  /**
   * A player's payment agent pays under the player's standing spending
   * mandate: the receiver's Cart Mandate is issued as usual, the server checks
   * the mandate's remaining budget, and NovaMandate pulls the USDC (the
   * contract enforces budget, expiry and the match allowlist on-chain).
   */
  async mandatePay(input: {
    readonly owner: `0x${string}`;
    readonly to: `0x${string}`;
    readonly amount: bigint;
    readonly purpose: Purpose;
    readonly memo: string;
    readonly matchId: string;
  }): Promise<PaymentRecord> {
    const mandates = this.mandates;
    if (!mandates) {
      throw new Error("spending mandates are not enabled (MANDATE_ADDRESS empty)");
    }
    const match = this.matches.get(input.matchId);
    if (!match || !match.participants.has(input.owner.toLowerCase())) {
      throw new Error("payer is not a participant of this match");
    }
    const owner = input.owner.toLowerCase();
    const view = await mandates.view(input.owner);
    const pending = this.pendingPulls.get(owner) ?? 0n;
    if (!view.active || BigInt(view.remaining) - pending < input.amount) {
      throw new Error("spending mandate budget exceeded or expired");
    }
    const record = await this.issueTerms({ ...input, from: input.owner, kind: "mandate" });
    this.pendingPulls.set(owner, pending + input.amount);
    // The standing mandate replaces a per-payment signature: verified by the
    // budget check here and again by the contract when the pull executes.
    this.touch(record, "payment-submitted");
    this.touch(record, "payment-verified");
    this.trackMatchFlows(record);
    void this.execute(record);
    return record;
  }

  private resolveAgent(agent: string): PrivateKeyAccount {
    if (agent === "settlement") {
      return this.agents.settlement;
    }
    if (agent === "treasury") {
      return this.agents.treasury;
    }
    const match = /^bot(\d)$/.exec(agent);
    const bot = match ? this.agents.bots[Number(match[1]) - 1] : undefined;
    if (!bot) {
      throw new Error(`unknown agent ${agent}`);
    }
    return bot;
  }

  private enforcePolicy(
    agent: string,
    from: `0x${string}`,
    to: `0x${string}`,
    amount: bigint,
    purpose: Purpose,
    matchId: string | undefined,
  ): void {
    const match = matchId ? this.matches.get(matchId) : undefined;
    if (!match) {
      throw new Error("agent payments require an open match");
    }
    const recipientKnown =
      match.participants.has(to.toLowerCase()) ||
      to.toLowerCase() === this.agents.settlement.address.toLowerCase() ||
      to.toLowerCase() === this.agents.treasury.address.toLowerCase();
    if (!recipientKnown) {
      throw new Error(`SpendGuard: recipient ${to} is not on the match allowlist`);
    }
    if (agent === "settlement") {
      // Escrow can only pay out what this match deposited.
      if (match.escrowOut + amount > match.escrowIn) {
        throw new Error("escrow payout exceeds stakes held for this match");
      }
      return;
    }
    if (agent === "treasury") {
      if (purpose !== "reward" || amount > TREASURY_REWARD_CAP) {
        throw new Error("treasury may only pay small coin rewards");
      }
      return;
    }
    const spent = match.spentBy.get(from.toLowerCase()) ?? 0n;
    if (amount > BOT_POLICY.perTxCap && purpose === "item") {
      throw new Error("SpendGuard: per-transaction cap exceeded");
    }
    if (spent + amount > BOT_POLICY.perMatchCap) {
      throw new Error("SpendGuard: per-match cap exceeded");
    }
  }

  private trackMatchFlows(record: PaymentRecord): void {
    const match = record.matchId ? this.matches.get(record.matchId) : undefined;
    if (!match) {
      return;
    }
    const amount = BigInt(record.amount);
    const escrow = this.agents.settlement.address.toLowerCase();
    // Inflows count only once mined (see creditEscrow); outflows are reserved
    // now so concurrent payouts can't overspend.
    if (record.from.toLowerCase() === escrow) {
      match.escrowOut += amount;
    }
    const key = record.from.toLowerCase();
    match.spentBy.set(key, (match.spentBy.get(key) ?? 0n) + amount);
  }

  private async execute(record: PaymentRecord): Promise<void> {
    try {
      const hash = await this.broadcast(record);
      record.txHash = hash;
      this.touch(record, "payment-processing");
      const receipt = await this.net.publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
      this.settlePull(record);
      if (receipt.status !== "success") {
        record.error = "transaction reverted";
        this.touch(record, "payment-failed");
        return;
      }
      this.touch(record, "payment-included");
      this.creditEscrow(record);
      await this.net.publicClient.waitForTransactionReceipt({ hash, confirmations: 3, timeout: 180_000 });
      this.touch(record, "payment-safe");
    } catch (err) {
      if (record.state !== "payment-included") {
        this.settlePull(record);
      }
      record.error = shortError(err);
      this.touch(record, "payment-failed");
      console.error(JSON.stringify({ level: "error", msg: "payment execution failed", id: record.id, err: record.error }));
    }
  }

  /**
   * Hand the signed payment to the HSP gateway (`pay-mandate`) exactly as the
   * official checkout does, then follow its state machine via the merchant
   * payments API until a terminal state.
   */
  private async executeViaGateway(record: PaymentRecord): Promise<void> {
    const gateway = this.gateway;
    const authorization = record.authorization;
    const flowId = record.gateway?.flowId;
    if (!gateway || !authorization || !flowId || !record.signature) {
      record.error = "gateway payment is missing its flow, authorization or signature";
      this.touch(record, "payment-failed");
      return;
    }
    try {
      const payload = buildPaymentPayload({
        usdc: this.net.usdc,
        payTo: record.to,
        amount: BigInt(authorization.value),
        authorization,
        signature: record.signature,
        description: this.config.hsp.merchantName,
        resourceUrl: record.gateway?.paymentUrl ?? "",
      });
      const mandate = buildPaymentMandate({
        cartContents: record.cartMandate.contents,
        payer: record.from,
        paymentPayload: payload,
        totalValue: formatUsd(BigInt(authorization.value)),
      });
      const submitted = await gateway.payMandate(flowId, mandate);
      this.applyGatewayState(record, submitted.metadata?.status ?? "payment-submitted", undefined);
      await this.followGateway(record);
    } catch (err) {
      record.error = shortError(err);
      this.touch(record, "payment-failed");
      console.error(JSON.stringify({ level: "error", msg: "gateway payment failed", id: record.id, err: record.error }));
    }
  }

  /** finalize_payment, submit_payment, then follow query_payment to a terminal state. */
  private async executeViaMcp(record: PaymentRecord): Promise<void> {
    const mcp = this.mcp;
    const prepared = this.mcpPrepared.get(record.id);
    this.mcpPrepared.delete(record.id);
    if (!mcp || !prepared || !record.signature) {
      record.error = "MCP payment is missing its quote or signature";
      this.touch(record, "payment-failed");
      return;
    }
    try {
      const mandateJson = await mcp.finalizePayment(prepared, record.signature);
      await mcp.submitPayment(mandateJson);
      const deadline = Date.now() + GATEWAY_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, GATEWAY_POLL_MS));
        let status;
        try {
          status = await mcp.queryPayment(record.id);
        } catch (err) {
          console.warn(JSON.stringify({ level: "warn", msg: "MCP status poll failed", id: record.id, err: shortError(err) }));
          continue;
        }
        const payment = status.payment ?? {};
        this.applyGatewayState(
          record,
          status.status,
          payment.tx_signature ?? undefined,
          payment.status_reason ?? undefined,
        );
        if (["payment-safe", "payment-finalized", "payment-failed"].includes(record.state)) {
          return;
        }
      }
      record.error = "timed out waiting for HSP";
      this.touch(record, "payment-failed");
    } catch (err) {
      record.error = shortError(err);
      this.touch(record, "payment-failed");
      console.error(JSON.stringify({ level: "error", msg: "MCP payment failed", id: record.id, err: record.error }));
    }
  }

  private async followGateway(record: PaymentRecord): Promise<void> {
    const gateway = this.gateway;
    if (!gateway) {
      return;
    }
    const deadline = Date.now() + GATEWAY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, GATEWAY_POLL_MS));
      let payment: GatewayPayment;
      try {
        payment = await gateway.queryPayment(record.id);
      } catch (err) {
        console.warn(JSON.stringify({ level: "warn", msg: "gateway status poll failed", id: record.id, err: shortError(err) }));
        continue;
      }
      this.applyGatewayState(record, payment.status, payment.tx_signature, payment.status_reason ?? undefined);
      if (record.state === "payment-safe" || record.state === "payment-finalized" || record.state === "payment-failed") {
        return;
      }
    }
    record.error = "timed out waiting for the HSP gateway";
    this.touch(record, "payment-failed");
  }

  private applyGatewayState(record: PaymentRecord, status: string, txHash: string | undefined, reason?: string): void {
    if (txHash && /^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      record.txHash = txHash as `0x${string}`;
    }
    if (!GATEWAY_STATES.has(status as HspPaymentState)) {
      return;
    }
    const state = status as HspPaymentState;
    const wasIncluded = ["payment-included", "payment-safe", "payment-finalized"].includes(record.state);
    if (state === "payment-failed") {
      record.error = reason || "rejected by the HSP gateway";
    }
    this.touch(record, state);
    if (!wasIncluded && ["payment-included", "payment-safe", "payment-finalized"].includes(state)) {
      this.creditEscrow(record);
    }
  }

  private broadcast(record: PaymentRecord): Promise<`0x${string}`> {
    if (record.kind === "mandate") {
      if (!this.mandates || !record.matchId) {
        throw new Error("mandate pull without mandate contract or match");
      }
      return this.mandates.pull(record.from, record.to, BigInt(record.amount), record.matchId, record.id);
    }
    return this.relayer.relayTransfer(record.authorization as TransferAuthorization, record.signature as `0x${string}`);
  }

  /** A stake reached escrow on-chain: only now can the escrow pay it out. */
  private creditEscrow(record: PaymentRecord): void {
    const match = record.matchId ? this.matches.get(record.matchId) : undefined;
    if (match && record.to.toLowerCase() === this.agents.settlement.address.toLowerCase()) {
      match.escrowIn += BigInt(record.amount);
    }
  }

  /** A mandate pull left the pending set (mined or failed). */
  private settlePull(record: PaymentRecord): void {
    if (record.kind !== "mandate") {
      return;
    }
    const owner = record.from.toLowerCase();
    const left = (this.pendingPulls.get(owner) ?? 0n) - BigInt(record.amount);
    if (left > 0n) {
      this.pendingPulls.set(owner, left);
    } else {
      this.pendingPulls.delete(owner);
    }
  }

  private touch(record: PaymentRecord, state: HspPaymentState): void {
    record.state = state;
    record.updatedAt = Date.now();
  }
}

/**
 * Take the EIP-3009 message HSP prepared and check it matches what we asked
 * for: same payer and payee, and at most a small fee on top of the amount.
 */
export function checkPrepared(
  prepared: McpPrepared,
  from: `0x${string}`,
  to: `0x${string}`,
  amount: bigint,
): TransferAuthorization {
  const message = prepared.eip712.message as Record<string, string>;
  const value = BigInt(prepared.token_total_raw);
  if (
    String(message.from).toLowerCase() !== from.toLowerCase() ||
    String(message.to).toLowerCase() !== to.toLowerCase() ||
    BigInt(message.value) !== value
  ) {
    throw new Error("HSP prepared a transfer that does not match the order");
  }
  if (value < amount || value > amount + MAX_GATEWAY_FEE) {
    throw new Error(`HSP quote ${value} is outside the expected range for ${amount}`);
  }
  return {
    from,
    to,
    value: value.toString(),
    validAfter: String(BigInt(message.validAfter)),
    validBefore: String(BigInt(message.validBefore)),
    nonce: message.nonce as `0x${string}`,
  };
}

function shortError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  const first = text.split("\n").find(line => line.trim().length > 0) ?? text;
  return first.slice(0, 200);
}
