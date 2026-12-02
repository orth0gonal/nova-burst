import { tr } from "@/i18n";

import type { Micro } from "./money";
import type { PaymentRail, PaymentReceipt, PaymentRequest } from "./types";

/**
 * Placeholder for the on-chain rail backed by the OKX Wallet browser
 * extension (`window.okxwallet`). Wallet connection is intentionally deferred;
 * the game runs on `MockStablecoinRail` until this is implemented.
 *
 * Intended design:
 * - `connect()` requests accounts via `okxwallet.request({ method: "eth_requestAccounts" })`.
 * - Stakes are deposited into a match escrow contract before the round.
 * - Item purchases are signed stablecoin micropayments (x402-style
 *   pay-per-request) to the game treasury.
 * - Settlement is executed by the escrow contract from the plan produced by
 *   `computeSettlement()`; losers pre-authorize their maximum bonus liability.
 */
export class OkxWalletRail implements PaymentRail {
  readonly name = "OKX Wallet (on-chain)";

  /** Whether the OKX Wallet extension is injected into the page. */
  static isAvailable(): boolean {
    return typeof window !== "undefined" && "okxwallet" in window;
  }

  async connect(): Promise<string> {
    // TODO: request accounts from window.okxwallet and switch to the target chain.
    throw new Error(tr("OKX 지갑 연결은 아직 구현되지 않았습니다.", "OKX wallet rail is not implemented yet."));
  }

  async getBalance(_accountId: string): Promise<Micro> {
    // TODO: read the stablecoin ERC-20 balanceOf for the connected address.
    throw new Error(tr("OKX 지갑 연결은 아직 구현되지 않았습니다.", "OKX wallet rail is not implemented yet."));
  }

  onReceipt(): () => void {
    return () => undefined;
  }

  async transfer(_request: PaymentRequest): Promise<PaymentReceipt> {
    // TODO: sign an ERC-20 transfer / escrow call through window.okxwallet.
    throw new Error(tr("OKX 지갑 연결은 아직 구현되지 않았습니다.", "OKX wallet rail is not implemented yet."));
  }
}
