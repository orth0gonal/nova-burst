import { tr } from "@/i18n";

import type { Micro } from "./money";

/** Economic footprint of one player in a finished match. */
export interface SettlementParticipant {
  readonly id: string;
  readonly stake: Micro;
  /** Total spent on micropayment item purchases during the match. */
  readonly itemSpend: Micro;
  /**
   * Wallet balance available to pay the loser bonus. When omitted the
   * player is assumed able to pay in full.
   */
  readonly available?: Micro;
}

/** Inputs to the settlement rule. */
export interface SettlementInput {
  readonly participants: readonly SettlementParticipant[];
  /** `undefined` for a draw (time-out or everyone eliminated together). */
  readonly winnerId?: string;
  /** Bonus = multiplier x total item spend of the match (game rule: 2). */
  readonly bonusMultiplier?: number;
  /** Account holding the locked stakes. */
  readonly escrowId: string;
}

/** A transfer the settlement agent must execute. */
export interface PlannedTransfer {
  readonly from: string;
  readonly to: string;
  readonly amount: Micro;
  readonly purpose: "pot-payout" | "bonus" | "refund";
  readonly memo: string;
}

/** Per-player outcome of a match, including item spending. */
export interface PlayerSettlement {
  readonly id: string;
  readonly stake: Micro;
  readonly itemSpend: Micro;
  /** Bonus owed (losers) or bonus received (winner). */
  readonly bonus: Micro;
  /** Part of the owed bonus the loser could not cover. */
  readonly shortfall: Micro;
  /** Net change of the wallet over the whole match (stake, items, settlement). */
  readonly net: Micro;
}

/** Full settlement result. */
export interface SettlementPlan {
  readonly outcome: "win" | "draw";
  readonly winnerId?: string;
  readonly pot: Micro;
  readonly totalItemSpend: Micro;
  /** Bonus the rule assigns to the winner (before shortfalls). */
  readonly bonusTotal: Micro;
  readonly transfers: readonly PlannedTransfer[];
  readonly players: readonly PlayerSettlement[];
}

export const DEFAULT_BONUS_MULTIPLIER = 2;

/**
 * Apply the match settlement rule.
 *
 * - Every player locked `stake` into escrow; the pot is the sum of stakes.
 * - Items bought mid-match were already paid to the treasury.
 * - Win: the winner receives the pot plus a bonus of
 *   `bonusMultiplier x (total item spend of all players)`, and the bonus is
 *   paid by the losers, split equally (remainder micro-units go to the
 *   first losers). A loser can never be charged more than `available`; the
 *   uncovered part is reported as `shortfall`.
 * - Draw: stakes are refunded, no bonus is charged.
 */
export function computeSettlement(input: SettlementInput): SettlementPlan {
  const { participants, winnerId, escrowId } = input;
  const multiplier = input.bonusMultiplier ?? DEFAULT_BONUS_MULTIPLIER;
  const pot = participants.reduce((sum, p) => sum + p.stake, 0);
  const totalItemSpend = participants.reduce((sum, p) => sum + p.itemSpend, 0);
  const winner = participants.find(p => p.id === winnerId);

  if (!winner) {
    return {
      outcome: "draw",
      pot,
      totalItemSpend,
      bonusTotal: 0,
      transfers: participants
        .filter(p => p.stake > 0)
        .map(p => ({
          from: escrowId,
          to: p.id,
          amount: p.stake,
          purpose: "refund" as const,
          memo: tr("무승부 — 판돈 환불", "Draw — stake refund"),
        })),
      players: participants.map(p => ({
        id: p.id,
        stake: p.stake,
        itemSpend: p.itemSpend,
        bonus: 0,
        shortfall: 0,
        net: 0 - p.itemSpend,
      })),
    };
  }

  const losers = participants.filter(p => p.id !== winner.id);
  const bonusTotal = Math.round(totalItemSpend * multiplier);
  const baseShare = losers.length > 0 ? Math.floor(bonusTotal / losers.length) : 0;
  let remainder = losers.length > 0 ? bonusTotal - baseShare * losers.length : 0;

  const transfers: PlannedTransfer[] = [];
  if (pot > 0) {
    transfers.push({
      from: escrowId,
      to: winner.id,
      amount: pot,
      purpose: "pot-payout",
      memo: tr("승리 — 기본 판돈 지급", "Win — pot payout"),
    });
  }

  let bonusReceived = 0;
  const loserResults: PlayerSettlement[] = losers.map(loser => {
    const owed = baseShare + (remainder > 0 ? 1 : 0);
    if (remainder > 0) {
      remainder -= 1;
    }
    const paid = Math.min(owed, Math.max(0, loser.available ?? owed));
    bonusReceived += paid;
    if (paid > 0) {
      transfers.push({
        from: loser.id,
        to: winner.id,
        amount: paid,
        purpose: "bonus",
        memo: tr(`패배 — 아이템 사용액 x${multiplier} 추가금 분담`, `Loss — share of the ${multiplier}× item-spend bonus`),
      });
    }
    return {
      id: loser.id,
      stake: loser.stake,
      itemSpend: loser.itemSpend,
      bonus: paid,
      shortfall: owed - paid,
      net: -loser.stake - loser.itemSpend - paid,
    };
  });

  const winnerResult: PlayerSettlement = {
    id: winner.id,
    stake: winner.stake,
    itemSpend: winner.itemSpend,
    bonus: bonusReceived,
    shortfall: 0,
    net: pot - winner.stake + bonusReceived - winner.itemSpend,
  };

  return {
    outcome: "win",
    winnerId: winner.id,
    pot,
    totalItemSpend,
    bonusTotal,
    transfers,
    players: participants.map(p =>
      p.id === winner.id ? winnerResult : (loserResults.find(r => r.id === p.id) as PlayerSettlement),
    ),
  };
}
