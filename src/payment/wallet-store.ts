import { TREASURY_ACCOUNT } from "./match-economy";
import { MockStablecoinRail } from "./mock-rail";
import { toMicro, type Micro } from "./money";
import type { AccountKind, WalletAccount, Wallets } from "./types";

const STORAGE_KEY = "nova-burst.mock-balances.v1";
const LOCKED_KEY = "nova-burst.locked-stakes.v1";
const STARTING_HUMAN_BALANCE = toMicro(20);
const STARTING_AGENT_BALANCE = toMicro(15);
export const FAUCET_AMOUNT = toMicro(10);
/** Mock reward pool the treasury pays coin pickups from. */
const TREASURY_POOL = toMicro(100);

/** Fixed local wallets: two human seats and three bot agents. */
export const HUMAN_WALLETS: readonly WalletAccount[] = [
  makeAccount("p1", "Player 1", "human"),
  makeAccount("p2", "Player 2", "human"),
];

export const AGENT_WALLETS: readonly WalletAccount[] = [
  makeAccount("bot1", "Agent α", "agent"),
  makeAccount("bot2", "Agent β", "agent"),
  makeAccount("bot3", "Agent γ", "agent"),
];

function makeAccount(id: string, label: string, kind: AccountKind): WalletAccount {
  let h = 0;
  for (const ch of id) {
    h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  }
  const hex = (h.toString(16) + "a3f9c1e7b5d2".repeat(4)).slice(0, 40);
  return { id, label, address: `0x${hex}`, kind };
}

/**
 * Owns the mock rail and its wallets. Balances persist in localStorage so
 * winnings and losses carry over between matches in the same browser.
 */
export class WalletStore implements Wallets {
  readonly mode = "mock";
  readonly canFaucet = true;
  readonly rail = new MockStablecoinRail(90);
  /** Stakes sitting in escrow for a match that has not settled yet. */
  private locked: Record<string, Micro> = {};

  constructor() {
    const saved = this.load(STORAGE_KEY);
    // A match interrupted by a reload never settled; return its stakes.
    const stranded = this.load(LOCKED_KEY) ?? {};
    for (const acct of [...HUMAN_WALLETS, ...AGENT_WALLETS]) {
      const start = acct.kind === "human" ? STARTING_HUMAN_BALANCE : STARTING_AGENT_BALANCE;
      const amount = (saved?.[acct.id] ?? start) + (stranded[acct.id] ?? 0);
      if (amount > 0) {
        this.rail.fund(acct.id, amount);
      }
    }
    this.rail.fund(TREASURY_ACCOUNT.id, TREASURY_POOL);
    this.rail.onReceipt(r => {
      this.trackLocks(r.purpose, r.from, r.to, r.amount, r.status === "confirmed");
      this.save();
    });
    this.save();
  }

  balanceOf(id: string): Micro {
    return this.rail.balanceOf(id);
  }

  /** Top up a wallet with test funds. */
  faucet(id: string, amount: Micro = FAUCET_AMOUNT): void {
    this.rail.fund(id, amount);
  }

  /** Bots refill themselves when they run low so single-player never stalls. */
  ensureAgentFloat(minimum: Micro): void {
    for (const acct of AGENT_WALLETS) {
      const balance = this.balanceOf(acct.id);
      if (balance < minimum) {
        this.rail.fund(acct.id, STARTING_AGENT_BALANCE - balance);
      }
    }
  }

  private trackLocks(purpose: string, from: string, to: string, amount: Micro, ok: boolean): void {
    if (!ok) {
      return;
    }
    if (purpose === "stake") {
      this.locked[from] = (this.locked[from] ?? 0) + amount;
    } else if (purpose === "refund") {
      this.locked[to] = Math.max(0, (this.locked[to] ?? 0) - amount);
    } else if (purpose === "pot-payout") {
      this.locked = {};
    }
  }

  private load(key: string): Record<string, Micro> | undefined {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) {
        return undefined;
      }
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        return parsed as Record<string, Micro>;
      }
    } catch (err) {
      console.warn("Ignoring unreadable saved balances", err);
    }
    return undefined;
  }

  private save(): void {
    const data: Record<string, Micro> = {};
    for (const acct of [...HUMAN_WALLETS, ...AGENT_WALLETS]) {
      data[acct.id] = this.balanceOf(acct.id);
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      localStorage.setItem(LOCKED_KEY, JSON.stringify(this.locked));
    } catch (err) {
      console.warn("Could not persist balances", err);
    }
  }
}
