import { tr } from "@/i18n";

import type { Micro } from "./money";
import type { PaymentRail, PaymentReceipt, PaymentRequest } from "./types";

type ReceiptListener = (receipt: PaymentReceipt) => void;

/**
 * In-memory stablecoin rail that mimics an x402-style micropayment flow:
 * each transfer is "signed", waits a short simulated confirmation latency and
 * yields a receipt with a pseudo tx hash. Used until OKX wallet is wired in.
 */
export class MockStablecoinRail implements PaymentRail {
  readonly name = "Mock USDC (off-chain simulation)";
  private readonly balances = new Map<string, Micro>();
  private readonly listeners = new Set<ReceiptListener>();
  private nonce = 0;

  constructor(private readonly latencyMs = 120) {}

  /** Mint test funds into an account (faucet). */
  fund(accountId: string, amount: Micro): PaymentReceipt {
    this.balances.set(accountId, this.balanceOf(accountId) + amount);
    const receipt = this.makeReceipt(
      { from: "faucet", to: accountId, amount, purpose: "faucet", memo: tr("테스트 지갑 충전", "Test wallet top-up") },
      "confirmed",
    );
    this.emit(receipt);
    return receipt;
  }

  /** Synchronous balance read, for UI rendering. */
  balanceOf(accountId: string): Micro {
    return this.balances.get(accountId) ?? 0;
  }

  async getBalance(accountId: string): Promise<Micro> {
    return this.balanceOf(accountId);
  }

  async transfer(request: PaymentRequest): Promise<PaymentReceipt> {
    if (this.latencyMs > 0) {
      await new Promise(resolve => setTimeout(resolve, this.latencyMs));
    }
    let receipt: PaymentReceipt;
    if (!Number.isInteger(request.amount) || request.amount <= 0) {
      receipt = this.makeReceipt(request, "failed", tr("잘못된 금액", "Invalid amount"));
    } else if (this.balanceOf(request.from) < request.amount) {
      receipt = this.makeReceipt(request, "failed", tr("잔액 부족", "Insufficient balance"));
    } else {
      this.balances.set(request.from, this.balanceOf(request.from) - request.amount);
      this.balances.set(request.to, this.balanceOf(request.to) + request.amount);
      receipt = this.makeReceipt(request, "confirmed");
    }
    this.emit(receipt);
    return receipt;
  }

  /** Subscribe to every receipt; returns an unsubscribe function. */
  onReceipt(listener: ReceiptListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(receipt: PaymentReceipt): void {
    for (const listener of this.listeners) {
      listener(receipt);
    }
  }

  private makeReceipt(
    request: PaymentRequest,
    status: PaymentReceipt["status"],
    error?: string,
  ): PaymentReceipt {
    this.nonce += 1;
    const seed = `${request.from}:${request.to}:${request.amount}:${this.nonce}`;
    return { ...request, txId: pseudoTxHash(seed), status, timestamp: Date.now(), error };
  }
}

function pseudoTxHash(seed: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const part = (n: number): string => (n >>> 0).toString(16).padStart(8, "0");
  return `0x${part(h1)}${part(h2)}${part(h1 ^ h2)}${part(Math.imul(h1, h2))}`;
}
