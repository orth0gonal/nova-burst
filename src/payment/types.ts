import type { Micro } from "./money";

/** Who owns a wallet. Bots are autonomous agents paying on their own (a2a). */
export type AccountKind = "human" | "agent" | "system";

/** A wallet participating in the match economy. */
export interface WalletAccount {
  readonly id: string;
  readonly label: string;
  readonly address: string;
  readonly kind: AccountKind;
}

/** Why money moved; shown in the transaction feed and the settlement report. */
export type PaymentPurpose =
  | "stake"
  | "item"
  | "pot-payout"
  | "bonus"
  | "refund"
  | "faucet"
  | "reward"
  | "fund-agent"
  | "withdraw";

/** A single transfer request sent to a payment rail. */
export interface PaymentRequest {
  readonly from: string;
  readonly to: string;
  readonly amount: Micro;
  readonly purpose: PaymentPurpose;
  readonly memo: string;
}

/** Result of a transfer attempt. */
export interface PaymentReceipt extends PaymentRequest {
  readonly txId: string;
  readonly status: "confirmed" | "failed";
  readonly timestamp: number;
  readonly error?: string;
  /** On-chain rails: HSP lifecycle state, settlement tx and explorer link. */
  readonly hspState?: string;
  readonly chainTx?: string;
  readonly explorerUrl?: string;
}

/** Proof that a match settlement was recorded in the on-chain registry. */
export interface MatchRecordProof {
  readonly txHash: string;
  readonly explorerUrl: string;
  readonly paymentTxCount: number;
}

/**
 * Abstraction over the settlement layer. The mock rail keeps balances in
 * memory; an on-chain rail (OKX Wallet) implements the same contract.
 */
export interface PaymentRail {
  readonly name: string;
  getBalance(accountId: string): Promise<Micro>;
  transfer(request: PaymentRequest): Promise<PaymentReceipt>;
  /** Live receipt stream; on-chain rails re-emit a receipt as its state advances. */
  onReceipt(listener: (receipt: PaymentReceipt) => void): () => void;
  /**
   * On-chain rails: resolve once a payment is mined (status "confirmed") or
   * has failed. Rails that settle instantly don't implement it.
   */
  awaitSettled?(txId: string): Promise<PaymentReceipt>;
  /** On-chain rails: register a match (allowlists its participants). */
  openMatch?(matchId: string, accountIds: readonly string[]): Promise<void>;
  /** On-chain rails: record the settlement in the on-chain registry. */
  recordMatch?(matchId: string, plan: unknown, winnerId: string | undefined): Promise<MatchRecordProof>;
}

/** Wallet backend used by the UI and match loop (mock ledger or on-chain agents). */
export interface Wallets {
  readonly mode: "mock" | "chain";
  readonly rail: PaymentRail;
  balanceOf(accountId: string): Micro;
  /** Mock only: mint test funds. */
  readonly canFaucet: boolean;
  faucet(accountId: string): void;
  /** Mock only: keep bot agents solvent. */
  ensureAgentFloat(minimum: Micro): void;
}
