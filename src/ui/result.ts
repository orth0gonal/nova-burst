import type { MatchController } from "@/game/match";
import type { SettlementResult } from "@/payment/match-economy";
import { tr } from "@/i18n";
import { formatAmount } from "@/payment/money";
import type { PaymentReceipt } from "@/payment/types";

import { h } from "./dom";
import { entityChip, flowChips, itemNameOf, purposeLabel } from "./entity-chip";
import { hspStateLabel } from "./hud";

/** Post-match settlement report. */
export function resultScreen(
  result: SettlementResult,
  match: MatchController,
  actions: { onRematch: () => void; onMenu: () => void },
): HTMLElement {
  const { plan, receipts } = result;
  const { sim } = match;
  const humanWon = plan.winnerId !== undefined && match.humanIds.includes(plan.winnerId);
  let banner: HTMLElement;
  if (plan.outcome === "draw") {
    banner = h("h1", { class: "banner draw" }, tr("DRAW — 판돈 환불", "DRAW — stakes refunded"));
  } else {
    const winner = sim.getPlayer(plan.winnerId ?? "");
    banner = h(
      "h1",
      { class: humanWon ? "banner win" : "banner lose" },
      `${winner?.name ?? "?"} WINS!`,
    );
  }

  const losers = plan.players.filter(p => p.id !== plan.winnerId).length;
  const explain =
    plan.outcome === "win"
      ? tr(
          `보너스 = 2 × 아이템 사용액 합계 ${formatAmount(plan.totalItemSpend)} = ${formatAmount(plan.bonusTotal)} → 패자 ${losers}명 균등 분담`,
          `Bonus = 2 × total item spend ${formatAmount(plan.totalItemSpend)} = ${formatAmount(plan.bonusTotal)} → split by ${losers} loser(s)`,
        )
      : tr(
          `무승부: 판돈 ${formatAmount(plan.pot)} 전액 환불, 아이템 사용액 ${formatAmount(plan.totalItemSpend)}은 트레저리 귀속`,
          `Draw: pot ${formatAmount(plan.pot)} fully refunded, item spend ${formatAmount(plan.totalItemSpend)} stays with the treasury`,
        );

  const signed = (v: number): HTMLElement =>
    h("td", { class: v > 0 ? "pos" : v < 0 ? "neg" : "" }, `${v > 0 ? "+" : ""}${formatAmount(v, false)}`);

  const rows = plan.players.map(p => {
    const isWinner = p.id === plan.winnerId;
    return h(
      "tr",
      {},
      h("td", {}, isWinner ? "🏆 " : "", entityChip(p.id, match)),
      h("td", {}, formatAmount(p.stake, false)),
      h("td", {}, formatAmount(p.itemSpend, false)),
      h("td", {}, plan.outcome === "draw" ? "—" : `${isWinner ? "+" : "-"}${formatAmount(p.bonus, false)}`),
      h("td", {}, p.shortfall > 0 ? formatAmount(p.shortfall, false) : "—"),
      h("td", {}, match.economy.rewardOf(p.id) > 0 ? `+${formatAmount(match.economy.rewardOf(p.id), false)}` : "—"),
      signed(p.net + match.economy.rewardOf(p.id)),
      h("td", {}, formatAmount(match.balanceOf(p.id), false)),
    );
  });

  const transfers = receipts.map(r =>
    h(
      "div",
      {},
      paymentLabel(r, match),
      h(
        "span",
        { class: "tx-meta" },
        h("b", { style: { color: r.status === "confirmed" ? "var(--accent)" : "var(--bad)" } }, formatAmount(r.amount)),
        " ",
        h("span", { class: "hash" }, r.status === "confirmed" ? r.txId.slice(0, 14) + "…" : r.error ?? "failed"),
      ),
    ),
  );

  return h(
    "div",
    { class: "screen scroll" },
    h(
      "div",
      { class: "result" },
      banner,
      h("div", { class: "formula" }, explain),
      h(
        "div",
        { class: "panel table-wrap" },
        h(
          "table",
          {},
          h(
            "thead",
            {},
            h(
              "tr",
              {},
              ...[
                tr("플레이어", "Player"),
                tr("판돈", "Stake"),
                tr("아이템 사용", "Item spend"),
                tr("추가금", "Bonus"),
                tr("미납", "Shortfall"),
                tr("💵 코인", "💵 Coins"),
                tr("매치 손익", "Match P&L"),
                tr("현재 잔액", "Balance"),
              ].map(t => h("th", {}, t)),
            ),
          ),
          h("tbody", {}, ...rows),
        ),
        h(
          "div",
          { class: "note", style: { marginTop: "8px" } },
          tr(
            "매치 손익 = (승자: 판돈 합계 + 추가금 수령) − 내 판돈 − 내 아이템 사용 − (패자: 추가금 분담) + 코인 — 경기 전후 지갑 잔액 변화와 같습니다.",
            "Match P&L = (winner: pot + bonus received) − own stake − own item spend − (loser: bonus share) + coins — equal to the wallet's balance change over the match.",
          ),
        ),
      ),
      h(
        "div",
        { class: "panel" },
        h("h3", { style: { margin: "0 0 8px", fontSize: "14px", color: "var(--muted)" } }, tr("정산 트랜잭션 (settlement agent → rail)", "Settlement transactions (settlement agent → rail)")),
        h("div", { class: "transfers" }, ...(transfers.length ? transfers : [h("div", {}, tr("정산할 금액 없음", "Nothing to settle"))])),
      ),
      match.paymentLog.size > 0 && [...match.paymentLog.values()].some(r => r.hspState) ? proofPanel(result, match) : null,
      h(
        "div",
        { class: "row", style: { justifyContent: "center" } },
        h("button", { onclick: actions.onMenu }, tr("메뉴로", "Menu")),
        h("button", { class: "primary", onclick: actions.onRematch }, tr("같은 설정으로 재대결", "Rematch with same setup")),
      ),
    ),
  );
}

const PROOF_REFRESH_MS = 2000;

/** Purpose, payer → payee chips and (for items) what was bought. */
function paymentLabel(r: PaymentReceipt, match: MatchController): HTMLElement {
  const item = itemNameOf(r);
  return h(
    "span",
    { class: "tx-label" },
    h("span", { class: "purpose" }, purposeLabel(r.purpose)),
    flowChips(r.from, r.to, match),
    item ? h("span", { class: "item" }, item) : null,
  );
}

/**
 * On-chain evidence for judges: every HSP payment of the match with its live
 * state and explorer link, plus the HashKey Chain registry record.
 */
function proofPanel(result: SettlementResult, match: MatchController): HTMLElement {
  const body = h("div", { class: "transfers" });
  const render = (): void => {
    const rows = [...match.paymentLog.values()].sort((a, b) => a.timestamp - b.timestamp);
    body.replaceChildren(
      ...rows.map(r =>
        h(
          "div",
          {},
          paymentLabel(r, match),
          h(
            "span",
            { class: "tx-meta" },
            h("b", { style: { color: r.status === "confirmed" ? "var(--accent)" : "var(--bad)" } }, formatAmount(r.amount)),
            " ",
            h("span", { class: "hash" }, hspStateLabel(r.hspState)),
            " ",
            r.explorerUrl
              ? h("a", { href: r.explorerUrl, target: "_blank", rel: "noreferrer", class: "hash" }, "tx ↗")
              : h("span", { class: "hash" }, r.error ? r.error.slice(0, 40) : tr("대기", "pending")),
          ),
        ),
      ),
    );
  };
  render();
  const timer = window.setInterval(() => {
    if (!body.isConnected) {
      window.clearInterval(timer);
      return;
    }
    render();
  }, PROOF_REFRESH_MS);

  let registry: HTMLElement;
  if (result.record) {
    registry = h(
      "div",
      { class: "formula" },
      tr(
        `✅ HashKey Chain 정산 레지스트리에 기록됨 (결제 tx ${result.record.paymentTxCount}건) `,
        `✅ Recorded in the HashKey Chain settlement registry (${result.record.paymentTxCount} payment txs) `,
      ),
      h("a", { href: result.record.explorerUrl, target: "_blank", rel: "noreferrer" }, tr("기록 tx ↗", "record tx ↗")),
    );
  } else {
    registry = h("div", { class: "note" }, `${tr("정산 레지스트리 기록 안 됨", "Not recorded in the registry")}: ${result.recordError ?? tr("레일 미지원", "rail does not support it")}`);
  }
  return h(
    "div",
    { class: "panel" },
    h(
      "h3",
      { style: { margin: "0 0 8px", fontSize: "14px", color: "var(--muted)" } },
      tr(
        `온체인 증빙 — HSP 결제 ${match.paymentLog.size}건 (Cart Mandate → 지출 위임 / EIP-3009 Payment Mandate → 정산)`,
        `On-chain proof — ${match.paymentLog.size} HSP payments (Cart Mandate → spending mandate / EIP-3009 Payment Mandate → settlement)`,
      ),
    ),
    registry,
    h("div", { style: { height: "8px" } }),
    body,
  );
}
