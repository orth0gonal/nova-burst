import { ENABLE_LOCAL_2P, VISIBLE_HUMAN_WALLETS } from "@/config/features";
import { getLang, tr } from "@/i18n";
import { ChainWallets } from "@/payment/chain-wallets";
import { formatAmount, toMicro } from "@/payment/money";
import type { Wallets } from "@/payment/types";
import { HUMAN_WALLETS } from "@/payment/wallet-store";

import { h } from "./dom";
import { walletIcon } from "./icons";
import { short } from "./wallet-panel";

const REFRESH_MS = 3000;

/** Where players get test USDC for each payment network. */
const FAUCETS: Record<string, string> = {
  sepolia: "https://faucet.circle.com",
  "hashkey-testnet": "https://faucet.hsk.xyz/faucet",
};

const CHAIN_NAMES: Record<number, string> = { 11155111: "Sepolia", 133: "HashKey Chain Testnet" };

/** Budgets offered for a spending mandate, and how long it lasts. */
const MANDATE_BUDGETS = [2, 5, 10].map(toMicro);
const MANDATE_TTL_SECONDS = 2 * 60 * 60;

/** Hooks the button needs from the app shell. */
export interface WalletButtonActions {
  readonly getStore: () => Wallets;
  /** Switch to the on-chain rail if needed; undefined when the server is down. */
  readonly ensureChain: () => Promise<ChainWallets | undefined>;
  /** A seat was connected or disconnected. */
  readonly onChange: () => void;
}

/**
 * Top-right "Connect Wallet" control. Binds the player's OKX wallet to a
 * seat (Player 1 first, Player 2 for local multiplayer) on the on-chain rail.
 */
export class WalletButton {
  readonly root = h("div", { class: "wallet-corner" });
  private menuOpen = false;
  private busy = false;
  private status = "";
  private statusTone: "info" | "error" = "error";
  /** Chain P1's wallet is on; undefined until first checked. */
  private walletChain: number | undefined;
  private mandateBudget = MANDATE_BUDGETS[1];

  constructor(private readonly actions: WalletButtonActions) {
    this.render();
    window.setInterval(() => {
      void this.checkChain();
      this.render();
    }, REFRESH_MS);
  }

  setHidden(hidden: boolean): void {
    this.root.hidden = hidden;
    if (hidden) {
      this.menuOpen = false;
    }
    this.render();
  }

  render(): void {
    const store = this.actions.getStore();
    const chain = store instanceof ChainWallets ? store : undefined;
    const p1 = chain?.walletOf(HUMAN_WALLETS[0].id);
    const p1Id = HUMAN_WALLETS[0].id;
    const mandateLeft = chain?.rail.mandatesEnabled ? chain.rail.mandateRemaining(p1Id) : undefined;
    const main = p1
      ? h(
          "button",
          { class: "wallet-main connected", onclick: () => this.toggleMenu() },
          walletIcon(),
          h("span", { class: "addr" }, short(p1.address)),
          h("b", { class: "amount", title: tr("지갑 USDC 잔액", "Wallet USDC balance") }, formatAmount(chain?.rail.walletBalanceOf(p1Id) ?? 0)),
          mandateLeft !== undefined
            ? h(
                "span",
                {
                  class: "wallet-mandate",
                  title: tr(
                    "지출 위임 잔여: 한 번 서명한 위임 한도 중 결제 에이전트가 팝업 없이 더 쓸 수 있는 금액",
                    "Mandate left: how much your payment agent can still spend without a pop-up under the mandate you signed",
                  ),
                },
                `${tr("위임 잔여", "Mandate left")} ${formatAmount(mandateLeft, false)}`,
              )
            : null,
        )
      : h(
          "button",
          { class: "wallet-main primary", disabled: this.busy, onclick: () => void this.connect(HUMAN_WALLETS[0].id) },
          walletIcon(),
          this.busy ? tr("연결 중…", "Connecting…") : "Connect Wallet",
        );
    const status = this.status ? h("div", { class: `wallet-status ${this.statusTone}` }, this.status) : null;
    const target = chain?.rail.config.usdc;
    const wrongChain = p1 && target && this.walletChain !== undefined && this.walletChain !== target.chainId;
    const switchButton = wrongChain
      ? h(
          "button",
          { class: "wallet-warn", onclick: () => void this.switchChain(chain) },
          tr(
            `⚠ ${CHAIN_NAMES[target.chainId] ?? target.network}로 네트워크 전환`,
            `⚠ Switch network to ${CHAIN_NAMES[target.chainId] ?? target.network}`,
          ),
        )
      : null;
    // Prompt for the one-time mandate signature until the player has one.
    const mandateButton =
      p1 && chain && !wrongChain && mandateLeft === 0 && !this.menuOpen
        ? h(
            "button",
            { class: "wallet-mandate-cta", disabled: this.busy, onclick: () => void this.openMandate(chain, p1Id) },
            this.busy
              ? tr("서명 대기 중…", "Waiting for signature…")
              : tr(
                  `✍ 지출 위임 서명 (${formatAmount(this.mandateBudget)} · 2시간)`,
                  `✍ Sign spending mandate (${formatAmount(this.mandateBudget)} · 2 h)`,
                ),
          )
        : null;
    const faucetUrl = target ? FAUCETS[target.network] : undefined;
    const faucetButton =
      p1 && faucetUrl
        ? h(
            "button",
            {
              class: "wallet-faucet",
              title: tr("주소를 복사하고 테스트 USDC 파우셋을 엽니다", "Copies your address and opens the test USDC faucet"),
              onclick: () => void this.openFaucet(faucetUrl, p1.address),
            },
            tr("💧 Faucet", "💧 Faucet"),
          )
        : null;
    const row = h("div", { class: "wallet-row" }, ...[faucetButton, main].filter((n): n is HTMLButtonElement => !!n));
    const extra = this.menuOpen && chain ? this.menu(chain) : status;
    this.root.replaceChildren(...[row, switchButton, mandateButton, extra].filter((n): n is HTMLElement => !!n));
  }

  private menu(chain: ChainWallets): HTMLElement {
    const rows = VISIBLE_HUMAN_WALLETS.map(w => {
      const wallet = chain.walletOf(w.id);
      const seat = h(
        "div",
        { class: "wallet-seat" },
        h("span", {}, w.label),
        h("b", { title: wallet?.address ?? "" }, wallet ? short(wallet.address) : tr("미연결", "not connected")),
        wallet
          ? h(
              "button",
              {
                onclick: () => {
                  chain.disconnectSeat(w.id);
                  this.changed();
                },
              },
              tr("연결 해제", "Disconnect"),
            )
          : h("button", { disabled: this.busy, onclick: () => void this.connect(w.id) }, tr("연결", "Connect")),
      );
      return wallet && chain.rail.mandatesEnabled ? h("div", {}, seat, this.mandateRow(chain, w.id)) : seat;
    });
    return h(
      "div",
      { class: "wallet-menu" },
      ...rows,
      ENABLE_LOCAL_2P
        ? h(
            "div",
            { class: "note" },
            tr(
              "로컬 2P는 OKX에서 다른 계정으로 바꾼 뒤 Player 2를 연결하세요.",
              "For local 2P, switch to another account in OKX, then connect Player 2.",
            ),
          )
        : null,
      this.status ? h("div", { class: `wallet-status ${this.statusTone}` }, this.status) : null,
    );
  }

  /** Mandate status of one seat with sign / revoke controls. */
  private mandateRow(chain: ChainWallets, seatId: string): HTMLElement {
    const mandate = chain.rail.mandateOf(seatId);
    const left = chain.rail.mandateRemaining(seatId);
    const until = mandate && left > 0 ? new Date(mandate.expiry * 1000).toLocaleTimeString(getLang() === "en" ? "en-US" : "ko-KR") : "";
    const info =
      left > 0
        ? tr(
            `✍ 지출 위임 ${formatAmount(left, false)} / ${formatAmount(Number(mandate?.budget ?? 0), false)} USDC · ${until}까지`,
            `✍ Mandate ${formatAmount(left, false)} / ${formatAmount(Number(mandate?.budget ?? 0), false)} USDC · until ${until}`,
          )
        : tr("✍ 지출 위임 없음 — 경기 전 1회 서명", "✍ No mandate — sign once before playing");
    const select = h(
      "select",
      {
        class: "mini-select",
        onchange: (e: Event) => {
          this.mandateBudget = Number((e.target as HTMLSelectElement).value);
        },
      },
      ...MANDATE_BUDGETS.map(v => h("option", { value: String(v), selected: v === this.mandateBudget }, formatAmount(v))),
    );
    return h(
      "div",
      { class: "wallet-mandate-row" },
      h("span", {}, info),
      select,
      h(
        "button",
        { disabled: this.busy, onclick: () => void this.openMandate(chain, seatId) },
        left > 0 ? tr("다시 서명", "Re-sign") : tr("위임 서명", "Sign"),
      ),
      left > 0
        ? h("button", { disabled: this.busy, onclick: () => void this.revokeMandate(chain, seatId) }, tr("취소", "Revoke"))
        : null,
    );
  }

  private async openMandate(chain: ChainWallets, seatId: string): Promise<void> {
    await this.runBusy(async () => {
      await chain.rail.openMandate(seatId, this.mandateBudget, MANDATE_TTL_SECONDS);
      this.statusTone = "info";
      this.status = tr("지출 위임 완료 — 이제 경기 중 팝업 없이 결제됩니다.", "Mandate signed — in-match payments need no pop-ups now.");
    });
  }

  private async revokeMandate(chain: ChainWallets, seatId: string): Promise<void> {
    await this.runBusy(async () => {
      await chain.rail.revokeMandate(seatId);
      this.statusTone = "info";
      this.status = tr("지출 위임을 취소했습니다.", "Mandate revoked.");
    });
  }

  private async runBusy(task: () => Promise<void>): Promise<void> {
    this.busy = true;
    this.status = "";
    this.render();
    try {
      await task();
    } catch (err) {
      console.warn("Wallet action failed", err);
      this.statusTone = "error";
      this.status = err instanceof Error ? err.message.split("\n")[0] : String(err);
    } finally {
      this.busy = false;
      this.changed();
    }
  }

  private async checkChain(): Promise<void> {
    const store = this.actions.getStore();
    const wallet = store instanceof ChainWallets ? store.walletOf(HUMAN_WALLETS[0].id) : undefined;
    if (!wallet) {
      this.walletChain = undefined;
      return;
    }
    try {
      this.walletChain = await wallet.chainId();
    } catch (err) {
      console.warn("Could not read the wallet network", err);
    }
  }

  private async switchChain(chain: ChainWallets): Promise<void> {
    const wallet = chain.walletOf(HUMAN_WALLETS[0].id);
    if (!wallet) {
      return;
    }
    try {
      await wallet.switchChain(chain.rail.config.usdc);
      this.status = "";
    } catch (err) {
      console.warn("Network switch failed", err);
      this.statusTone = "error";
      this.status = err instanceof Error ? err.message.split("\n")[0] : String(err);
    }
    await this.checkChain();
    this.render();
  }

  private async openFaucet(url: string, address: string): Promise<void> {
    window.open(url, "_blank", "noopener");
    try {
      await navigator.clipboard.writeText(address);
      this.statusTone = "info";
      this.status = tr("지갑 주소를 복사했습니다 — 파우셋에 붙여넣으세요.", "Address copied — paste it into the faucet.");
    } catch (err) {
      console.warn("Clipboard unavailable", err);
      this.statusTone = "info";
      this.status = address;
    }
    this.render();
  }

  private toggleMenu(): void {
    this.menuOpen = !this.menuOpen;
    this.status = "";
    this.render();
  }

  private async connect(seatId: string): Promise<void> {
    this.busy = true;
    this.status = "";
    this.render();
    try {
      const chain = await this.actions.ensureChain();
      if (chain) {
        await chain.connectSeat(seatId);
        await this.checkChain();
      }
    } catch (err) {
      console.warn("Wallet connection failed", err);
      this.statusTone = "error";
      this.status = err instanceof Error ? err.message.split("\n")[0] : String(err);
    } finally {
      this.busy = false;
      this.changed();
    }
  }

  private changed(): void {
    this.render();
    this.actions.onChange();
  }
}
