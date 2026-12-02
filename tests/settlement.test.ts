import { describe, expect, it } from "vitest";

import { getItem } from "@/config/items";
import { ESCROW_ACCOUNT, MatchEconomy, TREASURY_ACCOUNT } from "@/payment/match-economy";
import { MockStablecoinRail } from "@/payment/mock-rail";
import { formatAmount, toMicro } from "@/payment/money";
import { computeSettlement } from "@/payment/settlement";
import type { WalletAccount } from "@/payment/types";

const acct = (id: string): WalletAccount => ({ id, label: id, address: `0x${id}`, kind: "human" });

describe("computeSettlement", () => {
  it("matches the live Sepolia match: P&L equals each wallet's balance change", () => {
    // Real match settled on 2026-12-02 (HSK registry tx 0x0e7bb108…): four
    // players staked 1 USDC, Player 1 bought 0.75 of items, Agent γ 0.10.
    const plan = computeSettlement({
      escrowId: "escrow",
      winnerId: "p1",
      participants: [
        { id: "p1", stake: toMicro(1), itemSpend: toMicro(0.75) },
        { id: "bot1", stake: toMicro(1), itemSpend: 0 },
        { id: "bot2", stake: toMicro(1), itemSpend: 0 },
        { id: "bot3", stake: toMicro(1), itemSpend: toMicro(0.1) },
      ],
    });
    expect(plan.pot).toBe(toMicro(4));
    expect(plan.bonusTotal).toBe(toMicro(1.7));
    expect(plan.transfers.filter(t => t.purpose === "bonus").map(t => t.amount)).toEqual([
      566_667, 566_667, 566_666,
    ]);
    const net = (id: string): number => plan.players.find(p => p.id === id)?.net ?? Number.NaN;
    // On-chain: 2.916666 → 6.916666 USDC, including a 0.05 coin pickup.
    expect(net("p1") + toMicro(0.05)).toBe(toMicro(4));
    // A loser pays its stake, its own items and its bonus share.
    expect(net("bot3")).toBe(-(toMicro(1) + toMicro(0.1) + 566_666));
  });

  it("pays the winner the pot plus 2x total item spend, funded equally by losers", () => {
    const plan = computeSettlement({
      escrowId: "escrow",
      winnerId: "a",
      participants: [
        { id: "a", stake: toMicro(1), itemSpend: toMicro(0.3) },
        { id: "b", stake: toMicro(1), itemSpend: toMicro(0.5) },
        { id: "c", stake: toMicro(1), itemSpend: 0 },
      ],
    });
    expect(plan.outcome).toBe("win");
    expect(plan.pot).toBe(toMicro(3));
    expect(plan.totalItemSpend).toBe(toMicro(0.8));
    expect(plan.bonusTotal).toBe(toMicro(1.6));
    const bonusTransfers = plan.transfers.filter(t => t.purpose === "bonus");
    expect(bonusTransfers.map(t => [t.from, t.amount])).toEqual([
      ["b", toMicro(0.8)],
      ["c", toMicro(0.8)],
    ]);
    const winner = plan.players.find(p => p.id === "a");
    // +3 pot -1 own stake +1.6 bonus -0.3 own items
    expect(winner?.net).toBe(toMicro(3.3));
    expect(plan.players.find(p => p.id === "b")?.net).toBe(-toMicro(1 + 0.5 + 0.8));
    // Zero-sum across players + treasury (which received the item spend).
    const sumNet = plan.players.reduce((s, p) => s + p.net, 0);
    expect(sumNet + plan.totalItemSpend).toBe(0);
  });

  it("distributes indivisible remainders without losing micro-units", () => {
    const plan = computeSettlement({
      escrowId: "escrow",
      winnerId: "a",
      participants: [
        { id: "a", stake: 0, itemSpend: 1 },
        { id: "b", stake: 0, itemSpend: 0 },
        { id: "c", stake: 0, itemSpend: 0 },
        { id: "d", stake: 0, itemSpend: 0 },
      ],
    });
    // bonus = 2 micro split over 3 losers -> 1,1,0
    expect(plan.players.filter(p => p.id !== "a").map(p => p.bonus)).toEqual([1, 1, 0]);
    expect(plan.players.find(p => p.id === "a")?.bonus).toBe(2);
  });

  it("caps a loser's bonus at their available balance and reports the shortfall", () => {
    const plan = computeSettlement({
      escrowId: "escrow",
      winnerId: "a",
      participants: [
        { id: "a", stake: toMicro(1), itemSpend: toMicro(1) },
        { id: "b", stake: toMicro(1), itemSpend: 0, available: toMicro(0.5) },
      ],
    });
    const loser = plan.players.find(p => p.id === "b");
    expect(loser?.bonus).toBe(toMicro(0.5));
    expect(loser?.shortfall).toBe(toMicro(1.5));
    expect(plan.players.find(p => p.id === "a")?.bonus).toBe(toMicro(0.5));
  });

  it("refunds stakes and charges no bonus on a draw", () => {
    const plan = computeSettlement({
      escrowId: "escrow",
      participants: [
        { id: "a", stake: toMicro(2), itemSpend: toMicro(0.4) },
        { id: "b", stake: toMicro(2), itemSpend: 0 },
      ],
    });
    expect(plan.outcome).toBe("draw");
    expect(plan.transfers).toEqual([
      expect.objectContaining({ from: "escrow", to: "a", amount: toMicro(2), purpose: "refund" }),
      expect.objectContaining({ from: "escrow", to: "b", amount: toMicro(2), purpose: "refund" }),
    ]);
    expect(plan.players.map(p => p.net)).toEqual([-toMicro(0.4), 0]);
  });
});

describe("MatchEconomy on the mock rail", () => {
  it("locks stakes, charges items, and settles balances end to end", async () => {
    const rail = new MockStablecoinRail(0);
    const players = [acct("p1"), acct("bot1")];
    rail.fund("p1", toMicro(10));
    rail.fund("bot1", toMicro(10));
    const economy = new MatchEconomy(rail, players, toMicro(1));
    await economy.lockStakes();
    expect(rail.balanceOf(ESCROW_ACCOUNT.id)).toBe(toMicro(2));

    const pin = getItem("quantum-pin");
    const shard = getItem("nova-shard");
    expect((await economy.buyItem("p1", pin)).status).toBe("confirmed");
    expect((await economy.buyItem("bot1", shard)).status).toBe("confirmed");
    expect(rail.balanceOf(TREASURY_ACCOUNT.id)).toBe(pin.price + shard.price);

    const { plan, receipts } = await economy.settle("p1");
    expect(receipts.every(r => r.status === "confirmed")).toBe(true);
    const bonus = 2 * (pin.price + shard.price);
    expect(plan.bonusTotal).toBe(bonus);
    expect(rail.balanceOf("p1")).toBe(toMicro(10) - toMicro(1) - pin.price + toMicro(2) + bonus);
    expect(rail.balanceOf("bot1")).toBe(toMicro(10) - toMicro(1) - shard.price - bonus);
    expect(rail.balanceOf(ESCROW_ACCOUNT.id)).toBe(0);
    await expect(economy.settle("p1")).rejects.toThrow();
  });

  it("rejects purchases the wallet cannot afford", async () => {
    const rail = new MockStablecoinRail(0);
    rail.fund("p1", toMicro(0.05));
    const economy = new MatchEconomy(rail, [acct("p1")], 0);
    const receipt = await economy.buyItem("p1", getItem("graviton-shield"));
    expect(receipt.status).toBe("failed");
    expect(economy.itemSpendOf("p1")).toBe(0);
  });

  it("rolls back already-locked stakes when one player cannot pay", async () => {
    const rail = new MockStablecoinRail(0);
    rail.fund("p1", toMicro(5));
    const economy = new MatchEconomy(rail, [acct("p1"), acct("p2")], toMicro(1));
    await expect(economy.lockStakes()).rejects.toThrow(/p2/);
    expect(rail.balanceOf("p1")).toBe(toMicro(5));
    expect(rail.balanceOf(ESCROW_ACCOUNT.id)).toBe(0);
  });
});

describe("formatAmount", () => {
  it("formats micro-units", () => {
    expect(formatAmount(toMicro(1.25))).toBe("1.25 USDC");
    expect(formatAmount(toMicro(0.1), false)).toBe("0.10");
    expect(formatAmount(-toMicro(3))).toBe("-3.00 USDC");
    expect(formatAmount(1)).toBe("0.000001 USDC");
  });
});

describe("USDC coin pickups", () => {
  it("pays the coin reward from the treasury without touching settlement", async () => {
    const rail = new MockStablecoinRail(0);
    rail.fund("p1", toMicro(5));
    rail.fund("p2", toMicro(5));
    rail.fund(TREASURY_ACCOUNT.id, toMicro(1));
    const economy = new MatchEconomy(rail, [acct("p1"), acct("p2")], toMicro(1));
    await economy.lockStakes();
    const coin = getItem("usdc-coin");
    const receipt = await economy.rewardPickup("p1", coin.reward ?? 0);
    expect(receipt.status).toBe("confirmed");
    expect(receipt.purpose).toBe("reward");
    expect(rail.balanceOf("p1")).toBe(toMicro(4) + toMicro(0.05));
    expect(economy.rewardOf("p1")).toBe(toMicro(0.05));
    expect(economy.totalItemSpend()).toBe(0);
    const { plan } = await economy.settle("p1");
    expect(plan.bonusTotal).toBe(0);
  });
});
