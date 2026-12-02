import { getCharacter } from "@/config/characters";
import { SHOP_ITEMS, getItem, type ItemId } from "@/config/items";
import type { MatchController } from "@/game/match";
import type { GameEvent } from "@/game/types";
import { loc, tr } from "@/i18n";
import { formatAmount } from "@/payment/money";
import type { PaymentReceipt } from "@/payment/types";
import type { Wallets } from "@/payment/types";

import { cssColor, h } from "./dom";
import { flowChips, purposeLabel } from "./entity-chip";

const P1_KEY_HINTS = ["1", "2", "3", "4", "5", "6", "7"];
const P2_KEY_HINTS = ["N1", "N2", "N3", "N4", "N5", "N6", "N7"];
const FEED_LIMIT = 6;
const HSP_STATE_TEXT: Record<string, readonly [string, string]> = {
  "payment-required": ["결제 대기", "awaiting payment"],
  "payment-submitted": ["맨데이트 제출", "mandate submitted"],
  "payment-verified": ["서명 검증됨", "signature verified"],
  "payment-processing": ["온체인 전송 중", "sending on-chain"],
  "payment-included": ["블록 포함", "in block"],
  "payment-safe": ["확정(safe)", "safe"],
  "payment-finalized": ["최종 확정", "finalized"],
  "payment-failed": ["실패", "failed"],
};

/** Short label for an HSP payment lifecycle state in the UI language. */
export function hspStateLabel(state: string | undefined): string {
  const text = state ? HSP_STATE_TEXT[state] : undefined;
  return text ? tr(...text) : state ?? "";
}



/**
 * In-match overlay: player cards, timer, per-human shop bars, a live
 * payment feed and short toasts. Rebuilt at a throttled rate from state.
 */
export class Hud {
  readonly root = h("div", { class: "hud" });
  private readonly top = h("div", { class: "hud-top" });
  private readonly shops = h("div", { class: "shops" });
  private readonly feed = h("div", { class: "feed" }, h("div", { class: "title" }, "A2A PAYMENT FEED"));
  private readonly toasts = h("div", { class: "toast-wrap" });
  private lastRender = 0;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly store: Wallets,
    private readonly match: MatchController,
  ) {
    const help = h("div", {
      class: "help",
      html: `${
        match.humanIds.length > 1
          ? tr(
              "<b>P1</b> WASD · Space 별 · F 핀<br>상점 1~7 / Q·E<br><b>P2</b> 방향키 · Enter 별<br>R-Shift 핀 · 상점 N1~7 / . /<br>",
              "<b>P1</b> WASD · Space star · F pin<br>shop 1–7 / Q·E<br><b>P2</b> Arrows · Enter star<br>R-Shift pin · shop N1–7 / . /<br>",
            )
          : tr(
              "<b>이동</b> 방향키 (WASD도 가능)<br><b>별</b> Space / Enter · <b>핀</b> F<br>상점 1~7 / Q·E<br>",
              "<b>Move</b> Arrows (WASD too)<br><b>Star</b> Space / Enter · <b>Pin</b> F<br>shop 1–7 / Q·E<br>",
            )
      }${tr("Esc 일시정지", "Esc pause")}`,
    });
    this.root.append(this.top, this.shops, this.feed, this.toasts, help);
    const ids = new Set(match.wallets.map(w => w.id));
    this.unsubscribe = store.rail.onReceipt(r => {
      if (ids.has(r.from) || ids.has(r.to)) {
        this.pushReceipt(r);
      }
    });
  }

  dispose(): void {
    this.unsubscribe();
    this.root.remove();
  }

  update(force = false): void {
    const now = performance.now();
    if (!force && now - this.lastRender < 100) {
      return;
    }
    this.lastRender = now;
    this.renderTop();
    this.renderShops();
  }

  handleEvent(e: GameEvent): void {
    const sim = this.match.sim;
    const name = (id?: string): string => (id ? sim.getPlayer(id)?.name ?? id : "");
    switch (e.type) {
      case "player-out":
        this.toast(
          e.byId
            ? `💥 ${name(e.byId)} → ${name(e.playerId)} ${tr("탈락!", "is out!")}`
            : `💥 ${name(e.playerId)} ${tr("탈락!", "is out!")}`,
        );
        break;
      case "player-trapped":
        this.toast(`🫧 ${name(e.playerId)} ${tr("정지장에 갇힘!", "is trapped!")}`);
        break;
      case "player-freed":
        this.toast(`📌 ${name(e.playerId)} ${tr("탈출 핀으로 탈출", "escaped with a pin")}`);
        break;
      case "item-granted": {
        const player = sim.getPlayer(e.playerId);
        if (e.source === "field" && player && !player.isBot) {
          const item = loc(getItem(e.itemId));
          this.toast(`${item.icon} ${player.name} ${tr("획득", "got")} ${item.name} — ${item.effect}`);
        }
        break;
      }
      case "shield-broken":
        this.toast(`🛡️ ${name(e.playerId)} ${tr("실드가 폭발을 막음", "shield blocked a burst")}`);
        break;
      case "game-over":
        this.toast(e.winnerId
            ? `🏆 ${name(e.winnerId)} ${tr("승리! 정산 중…", "wins! Settling…")}`
            : tr("⏱️ 무승부 — 정산 중…", "⏱️ Draw — settling…"));
        break;
      default:
        break;
    }
  }

  /** Feedback after a shop purchase attempt. */
  handlePurchase(receipt: PaymentReceipt, itemId: ItemId): void {
    const player = this.match.sim.getPlayer(receipt.from);
    const item = loc(getItem(itemId));
    if (receipt.status === "confirmed") {
      const who = player?.name ?? receipt.from;
      const cost = formatAmount(receipt.amount);
      this.toast(`🛒 ${who} ${tr("구매", "bought")} ${item.icon} ${item.name} — ${item.effect} (-${cost})`);
    } else if (player && !player.isBot) {
      const reason = receipt.error ?? tr("알 수 없음", "unknown");
      this.toast(`❌ ${player.name} ${tr("결제 실패", "payment failed")}: ${reason}`);
    }
  }

  toast(text: string): void {
    const el = h("div", { class: "toast" }, text);
    this.toasts.prepend(el);
    while (this.toasts.childElementCount > 4) {
      this.toasts.lastElementChild?.remove();
    }
    setTimeout(() => el.remove(), 2600);
  }

  private renderTop(): void {
    const { sim, economy } = this.match;
    const cards = sim.players.map(p => {
      const def = getCharacter(p.characterId);
      const perks = [
        p.pins > 0 ? `📌 ${tr("핀", "pin")}×${p.pins}` : "",
        p.shield ? tr("🛡️ 실드", "🛡️ shield") : "",
        p.kick ? tr("🦶 킥", "🦶 kick") : "",
        p.status === "trapped" ? `🫧 ${p.trappedTimer.toFixed(1)}s` : "",
      ]
        .filter(Boolean)
        .join(" ");
      return h(
        "div",
        { class: `pcard ${p.status}`, style: { "--c": cssColor(p.color) } },
        h(
          "div",
          { class: "top" },
          h("span", { style: { color: cssColor(p.color) } }, `${p.name} · ${def.name}`),
          h("span", {}, p.isBot ? "🤖" : "🧑"),
        ),
        h(
          "div",
          { class: "stats" },
          h("span", { title: tr("동시에 놓을 수 있는 별 개수", "Stars you can place at once") }, `⭐ ${tr("별", "stars")} ${p.maxStars}`),
          h("span", { title: tr("폭발 줄기 길이", "Burst range") }, `💥 ${tr("줄기", "range")} ${p.range}`),
          h("span", { title: tr("이동 속도", "Move speed") }, `👟 ${p.speed.toFixed(1)}`),
        ),
        h(
          "div",
          { class: "money" },
          h("span", {}, `${tr("지갑", "Wallet")} `, h("b", {}, formatAmount(this.store.balanceOf(p.id), false))),
          h("span", {}, `${tr("사용", "Spent")} `, h("b", {}, formatAmount(economy.itemSpendOf(p.id), false))),
        ),
        h("div", { class: "perks" }, perks),
      );
    });
    const secs = Math.ceil(sim.timeLeft);
    const timer = h(
      "div",
      { class: secs <= 30 ? "timer low" : "timer" },
      `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`,
      h("small", {}, `${tr("판돈 풀", "Pot")} ${formatAmount(economy.stake * economy.players.length)}`),
      h("small", {}, `${tr("보너스", "Bonus")} ${formatAmount(economy.totalItemSpend() * 2)}`),
    );
    const half = Math.ceil(cards.length / 2);
    this.top.replaceChildren(...cards.slice(0, half), timer, ...cards.slice(half));
  }

  private renderShops(): void {
    const bars = this.match.humanIds.map((id, seat) => {
      const player = this.match.sim.getPlayer(id);
      const cursor = this.match.keyboard.shopIndexOf(id);
      const hints = seat === 0 ? P1_KEY_HINTS : P2_KEY_HINTS;
      const pending = this.match.isPurchasePending(id);
      const balance = this.store.balanceOf(id);
      const buttons = SHOP_ITEMS.map(loc).map((item, i) => {
        const blocked =
          !player ||
          player.status === "out" ||
          (player.status === "trapped" && item.id !== "quantum-pin") ||
          balance < item.price;
        const btn = h(
          "button",
          {
            class: i === cursor ? "cursor" : "",
            disabled: blocked,
            title: `${item.name} — ${item.description}`,
            style: { "--c": cssColor(item.color) },
            // pointerdown (not click): the bar is rebuilt every 100ms, and
            // preventDefault keeps focus off the button so Space can't click it.
            onpointerdown: (e: PointerEvent) => {
              e.preventDefault();
              this.match.keyboard.requestPurchase(id, item.id);
            },
          },
          h("span", { class: "k" }, hints[i]),
          h("span", { class: "ic" }, item.icon),
          h("span", { class: "eff" }, item.effect),
          h("span", { class: "nm" }, item.name),
          h("span", { class: "p" }, formatAmount(item.price, false)),
        );
        return btn;
      });
      return h(
        "div",
        { class: pending ? "shop pending" : "shop" },
        h(
          "div",
          { class: "head" },
          h("span", {}, h("b", {}, tr(`P${seat + 1} 상점`, `P${seat + 1} shop`)), tr(" · USDC 마이크로페이먼트", " · USDC micropayments")),
          h("span", {}, pending ? tr("결제 서명 중…", "Signing payment…") : `${tr("잔액", "Balance")} ${formatAmount(balance)}`),
        ),
        h("div", { class: "items" }, ...buttons),
      );
    });
    this.shops.replaceChildren(...bars);
  }

  private pushReceipt(r: PaymentReceipt): void {
    let detail: string;
    if (r.status !== "confirmed") {
      detail = `${tr("실패", "failed")}: ${r.error ?? ""}`;
    } else if (r.hspState) {
      // On-chain rail: show where the HSP payment is in its lifecycle.
      const state = hspStateLabel(r.hspState);
      detail = `HSP ${state}${r.chainTx ? ` · ${r.chainTx.slice(0, 12)}…` : ""}`;
    } else {
      detail = `${r.txId.slice(0, 18)}…`;
    }
    const el = h(
      "div",
      { class: r.status === "confirmed" ? "tx" : "tx failed", "data-tx": r.txId },
      h("span", { class: "amt" }, formatAmount(r.amount, false)),
      h("div", { class: "tx-label" }, flowChips(r.from, r.to, this.match)),
      h("div", { class: "hash" }, `${purposeLabel(r.purpose)} · ${detail}`),
    );
    // Status updates for the same payment replace its row instead of stacking.
    const existing = [...this.feed.children].find(c => (c as HTMLElement).dataset.tx === r.txId);
    if (existing) {
      existing.replaceWith(el);
      return;
    }
    this.feed.insertBefore(el, this.feed.children[1] ?? null);
    while (this.feed.childElementCount > FEED_LIMIT + 1) {
      this.feed.lastElementChild?.remove();
    }
  }
}
