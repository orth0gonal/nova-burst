import { VISIBLE_HUMAN_WALLETS } from "@/config/features";
import { tr } from "@/i18n";
import { ChainWallets } from "@/payment/chain-wallets";
import { formatAmount } from "@/payment/money";
import type { Wallets } from "@/payment/types";
import { AGENT_WALLETS, HUMAN_WALLETS } from "@/payment/wallet-store";

import { h } from "./dom";
import { walletIcon } from "./icons";

/** Payment backend the player chose on the title screen. */
export type RailMode = "mock" | "chain";

const REFRESH_MS = 3000;

/** `0x1234…abcd` form of an address. */
export function short(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/**
 * Wallet panel for menus. Mock mode shows faucet chips; on-chain mode shows
 * each seat's connected wallet and the balances of the server-side agents.
 * Refreshes itself while on screen.
 */
export function walletPanel(
  store: Wallets,
  actions: { onChange: () => void; onRailMode?: (mode: RailMode) => void },
): HTMLElement {
  const root = h("div", { class: "wallet-strip" });
  const toggle = actions.onRailMode
    ? h(
        "div",
        { class: "row", style: { justifyContent: "center", width: "100%" } },
        h(
          "button",
          { class: store.mode === "mock" ? "selected" : "", onclick: () => actions.onRailMode?.("mock") },
          tr("모의 레일 (오프라인)", "Mock rail (offline)"),
        ),
        h(
          "button",
          { class: store.mode === "chain" ? "selected" : "", onclick: () => actions.onRailMode?.("chain") },
          tr("온체인 · HSP (테스트넷 USDC)", "On-chain · HSP (testnet USDC)"),
        ),
      )
    : null;

  const render = (): void => {
    if (store instanceof ChainWallets) {
      root.replaceChildren(...[toggle, ...chainRows(store)].filter((n): n is HTMLElement => !!n));
    } else {
      root.replaceChildren(...[toggle, ...mockRows(store, actions.onChange)].filter((n): n is HTMLElement => !!n));
    }
  };
  render();
  if (store instanceof ChainWallets) {
    const timer = window.setInterval(() => {
      if (!root.isConnected) {
        window.clearInterval(timer);
        return;
      }
      render();
    }, REFRESH_MS);
  }
  return root;
}

function mockRows(store: Wallets, onChange: () => void): HTMLElement[] {
  const chips = VISIBLE_HUMAN_WALLETS.map(w =>
    h(
      "div",
      { class: "wallet-chip" },
      h("span", {}, w.label),
      h("b", {}, formatAmount(store.balanceOf(w.id))),
      h(
        "button",
        {
          title: tr("테스트용 모의 USDC 10 충전", "Add 10 mock USDC for testing"),
          onclick: () => {
            store.faucet(w.id);
            onChange();
          },
        },
        tr("+10 충전", "+10 top-up"),
      ),
    ),
  );
  return [
    ...chips,
    h("div", { class: "note", style: { width: "100%", textAlign: "center" } }, `${tr("결제 레일", "Payment rail")}: ${store.rail.name}`),
  ];
}

function chainRows(store: ChainWallets): HTMLElement[] {
  const cfg = store.rail.config;
  const seats = VISIBLE_HUMAN_WALLETS.map(w => {
    const wallet = store.walletOf(w.id);
    return wallet
      ? h(
          "div",
          { class: "wallet-chip" },
          walletIcon(),
          h("span", { title: wallet.address }, `${w.label} ${short(wallet.address)}`),
          h("b", {}, formatAmount(store.rail.walletBalanceOf(w.id))),
          store.rail.mandatesEnabled
            ? h(
                "span",
                { class: "note", title: tr("남은 지출 위임 한도", "Remaining spending mandate") },
                `${tr("위임 잔여", "Mandate left")} ${formatAmount(store.rail.mandateRemaining(w.id), false)}`,
              )
            : null,
        )
      : h(
          "div",
          { class: "wallet-chip" },
          h("span", {}, w.label),
          h("span", { class: "note" }, tr("지갑 미연결", "not connected")),
        );
  });
  const hint: HTMLElement | null = !store.walletOf(HUMAN_WALLETS[0].id)
    ? h(
        "div",
        { class: "note", style: { width: "100%", textAlign: "center" } },
        tr(
          "우상단 Connect Wallet으로 OKX 지갑을 연결하세요. 판돈·아이템·추가금은 OKX 서명으로 결제됩니다 (가스 없음).",
          "Connect your OKX wallet with Connect Wallet (top right). Stakes, items and bonuses are signed in OKX (no gas).",
        ),
      )
    : null;
  const bots = h(
    "div",
    { class: "note", style: { width: "100%", textAlign: "center" } },
    [
      ...AGENT_WALLETS.map(w => `${w.label} ${formatAmount(store.balanceOf(w.id), false)}`),
      `${tr("에스크로", "Escrow")} ${formatAmount(store.balanceOf("escrow"), false)}`,
      `${tr("트레저리", "Treasury")} ${formatAmount(store.balanceOf("treasury"), false)}`,
    ].join(" · "),
  );
  const railInfo = h(
    "div",
    { class: "note", style: { width: "100%", textAlign: "center" } },
    `${tr("결제 레일", "Payment rail")}: ${store.rail.name} · ${tr("머천트", "merchant")} "${cfg.merchantName}"`,
    cfg.registry ? " · " : "",
    cfg.registry
      ? h("a", { href: cfg.registry.explorer, target: "_blank", rel: "noreferrer" }, tr("HSK 정산 레지스트리", "HSK settlement registry"))
      : "",
  );
  return hint ? [...seats, hint, bots, railInfo] : [...seats, bots, railInfo];
}
