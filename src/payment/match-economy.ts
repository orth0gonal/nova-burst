import type { ItemDef } from "@/config/items";
import { loc, tr } from "@/i18n";

import type { Micro } from "./money";
import { computeSettlement, type SettlementPlan } from "./settlement";
import type { MatchRecordProof, PaymentRail, PaymentReceipt, WalletAccount } from "./types";

/** System wallets of the game operator. */
export const ESCROW_ACCOUNT: WalletAccount = {
  id: "escrow",
  // Getter so the label follows a language switch made after module load.
  get label() {
    return tr("매치 에스크로", "Match escrow");
  },
  address: "0xE5C40000000000000000000000000000000E5C4",
  kind: "system",
};

export const TREASURY_ACCOUNT: WalletAccount = {
  id: "treasury",
  get label() {
    return tr("게임 트레저리", "Game treasury");
  },
  address: "0x7AEA5000000000000000000000000000007AEA5",
  kind: "system",
};

/** Outcome of the end-of-match settlement. */
export interface SettlementResult {
  readonly plan: SettlementPlan;
  readonly receipts: readonly PaymentReceipt[];
  /** On-chain rails: the settlement registry record, or why it failed. */
  readonly record?: MatchRecordProof;
  readonly recordError?: string;
}

/**
 * Per-match payment session: locks stakes, charges item micropayments and
 * runs settlement. It is the "settlement agent" every player (human or bot
 * agent) pays through, so all flows are agent-to-agent transfers on the rail.
 */
export class MatchEconomy {
  private readonly spend = new Map<string, Micro>();
  private readonly staked = new Map<string, Micro>();
  private readonly rewards = new Map<string, Micro>();
  private settled = false;
  /** Unique id used for on-chain allowlisting and the settlement record. */
  readonly matchId = `match-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  constructor(
    private readonly rail: PaymentRail,
    readonly players: readonly WalletAccount[],
    readonly stake: Micro,
  ) {
    for (const p of players) {
      this.spend.set(p.id, 0);
      this.staked.set(p.id, 0);
    }
  }

  /**
   * Lock every player's stake in escrow. On-chain rails wait until every
   * stake is mined, so a match never starts on a stake that later fails.
   * Rolls back (refunds the stakes that landed) on any failure.
   */
  async lockStakes(): Promise<void> {
    if (this.rail.openMatch) {
      await this.rail.openMatch(this.matchId, this.players.map(p => p.id));
    }
    if (this.stake <= 0) {
      return;
    }
    const sent: Array<{ player: WalletAccount; receipt: PaymentReceipt }> = [];
    let failure: string | undefined;
    for (const player of this.players) {
      const receipt = await this.rail.transfer({
        from: player.id,
        to: ESCROW_ACCOUNT.id,
        amount: this.stake,
        purpose: "stake",
        memo: tr(`${player.label} 판돈 예치`, `${player.label} stake`),
      });
      if (receipt.status !== "confirmed") {
        failure = `${player.label}: ${tr("판돈 예치 실패", "stake deposit failed")} (${receipt.error ?? "unknown"})`;
        break;
      }
      sent.push({ player, receipt });
    }
    const settled = await Promise.all(
      sent.map(async ({ player, receipt }) => ({
        player,
        receipt: this.rail.awaitSettled ? await this.rail.awaitSettled(receipt.txId) : receipt,
      })),
    );
    const landed = settled.filter(s => s.receipt.status === "confirmed").map(s => s.player);
    const lost = settled.find(s => s.receipt.status !== "confirmed");
    if (!failure && lost) {
      failure = `${lost.player.label}: ${tr("판돈 예치 실패", "stake deposit failed")} (${lost.receipt.error ?? "unknown"})`;
    }
    if (failure) {
      await this.refundLocked(landed);
      throw new Error(failure);
    }
    for (const player of landed) {
      this.staked.set(player.id, this.stake);
    }
  }

  /** Charge a micropayment for an item. Resolves to the receipt (check `status`). */
  async buyItem(playerId: string, item: ItemDef): Promise<PaymentReceipt> {
    const player = this.requirePlayer(playerId);
    const receipt = await this.rail.transfer({
      from: player.id,
      to: TREASURY_ACCOUNT.id,
      amount: item.price,
      purpose: "item",
      memo: `${player.label} → ${loc(item).name}`,
    });
    if (receipt.status === "confirmed") {
      this.spend.set(player.id, this.itemSpendOf(player.id) + item.price);
    }
    return receipt;
  }

  /** Pay a coin pickup from the treasury reward pool to the player. */
  async rewardPickup(playerId: string, amount: Micro): Promise<PaymentReceipt> {
    const player = this.requirePlayer(playerId);
    const receipt = await this.rail.transfer({
      from: TREASURY_ACCOUNT.id,
      to: player.id,
      amount,
      purpose: "reward",
      memo: tr(`${player.label} USDC 코인 획득`, `${player.label} picked up a USDC coin`),
    });
    if (receipt.status === "confirmed") {
      this.rewards.set(player.id, this.rewardOf(player.id) + amount);
    }
    return receipt;
  }

  /** Total coin pickups paid to a player this match (not part of settlement). */
  rewardOf(playerId: string): Micro {
    return this.rewards.get(playerId) ?? 0;
  }

  itemSpendOf(playerId: string): Micro {
    return this.spend.get(playerId) ?? 0;
  }

  totalItemSpend(): Micro {
    let total = 0;
    for (const v of this.spend.values()) {
      total += v;
    }
    return total;
  }

  /** Compute and execute settlement. `winnerId` undefined means a draw. */
  async settle(winnerId: string | undefined): Promise<SettlementResult> {
    if (this.settled) {
      throw new Error(tr("이미 정산된 매치입니다.", "This match is already settled."));
    }
    this.settled = true;
    const participants = await Promise.all(
      this.players.map(async p => ({
        id: p.id,
        stake: this.staked.get(p.id) ?? 0,
        itemSpend: this.itemSpendOf(p.id),
        available: await this.rail.getBalance(p.id),
      })),
    );
    const plan = computeSettlement({ participants, winnerId, escrowId: ESCROW_ACCOUNT.id });
    const receipts: PaymentReceipt[] = [];
    // Sequential so the feed shows payouts in a stable, readable order.
    for (const transfer of plan.transfers) {
      receipts.push(await this.rail.transfer(transfer));
    }
    if (!this.rail.recordMatch) {
      return { plan, receipts };
    }
    try {
      const record = await this.rail.recordMatch(this.matchId, plan, plan.winnerId);
      return { plan, receipts, record };
    } catch (err) {
      const recordError = err instanceof Error ? err.message : String(err);
      console.warn("Settlement registry write failed", { matchId: this.matchId, recordError });
      return { plan, receipts, recordError };
    }
  }

  private async refundLocked(locked: readonly WalletAccount[]): Promise<void> {
    for (const player of locked) {
      await this.rail.transfer({
        from: ESCROW_ACCOUNT.id,
        to: player.id,
        amount: this.stake,
        purpose: "refund",
        memo: tr("매치 시작 실패 — 판돈 환불", "Match start failed — stake refund"),
      });
      this.staked.set(player.id, 0);
    }
  }

  private requirePlayer(playerId: string): WalletAccount {
    const player = this.players.find(p => p.id === playerId);
    if (!player) {
      throw new Error(`Unknown player wallet: ${playerId}`);
    }
    return player;
  }
}
