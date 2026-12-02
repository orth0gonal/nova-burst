import type { MatchController } from "@/game/match";
import { tr } from "@/i18n";
import type { PaymentReceipt } from "@/payment/types";

import { cssColor, h } from "./dom";

/** How a payment participant is drawn as a chip. */
interface EntityStyle {
  readonly label: string;
  readonly color: string;
  readonly icon: string;
}

const SYSTEM_STYLES: Record<string, () => EntityStyle> = {
  escrow: () => ({ label: tr("에스크로", "Escrow"), color: "#ffd84a", icon: "🔒" }),
  treasury: () => ({ label: tr("트레저리", "Treasury"), color: "#5ad1ff", icon: "🏦" }),
};

const PURPOSE_TEXT: Record<PaymentReceipt["purpose"], readonly [string, string]> = {
  stake: ["판돈 예치", "Stake"],
  item: ["아이템", "Item"],
  "pot-payout": ["판돈 지급", "Pot payout"],
  bonus: ["추가금", "Bonus"],
  refund: ["환불", "Refund"],
  faucet: ["충전", "Faucet"],
  reward: ["코인 보상", "Coin reward"],
  "fund-agent": ["에이전트 충전", "Fund agent"],
  withdraw: ["회수", "Withdraw"],
};

/** Short label for why a payment happened, in the UI language. */
export function purposeLabel(purpose: PaymentReceipt["purpose"]): string {
  return tr(...PURPOSE_TEXT[purpose]);
}

function styleOf(id: string, match: MatchController): EntityStyle {
  const system = SYSTEM_STYLES[id];
  if (system) {
    return system();
  }
  const player = match.sim.getPlayer(id);
  const wallet = match.wallets.find(w => w.id === id);
  if (player) {
    return {
      label: wallet?.label ?? player.name,
      color: cssColor(player.color),
      icon: player.isBot ? "🤖" : "🧑",
    };
  }
  const label = /^0x[0-9a-fA-F]{40}$/.test(id) ? `${id.slice(0, 6)}…${id.slice(-4)}` : wallet?.label ?? id;
  return { label, color: "#8f97c9", icon: "👛" };
}

/** A colored chip naming one payment participant (player, agent, escrow…). */
export function entityChip(id: string, match: MatchController): HTMLElement {
  const style = styleOf(id, match);
  return h("span", { class: "entity-chip", style: { "--c": style.color } }, h("i", {}, style.icon), style.label);
}

/** `from → to` as two chips. */
export function flowChips(from: string, to: string, match: MatchController): HTMLElement {
  return h("span", { class: "flow" }, entityChip(from, match), h("span", { class: "arrow" }, "→"), entityChip(to, match));
}

/** What was bought, for item payments (the memo ends with "→ item name"). */
export function itemNameOf(receipt: PaymentReceipt): string {
  return receipt.purpose === "item" ? receipt.memo.split("→").pop()?.trim() ?? "" : "";
}
