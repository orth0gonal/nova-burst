import "./ui/styles.css";

import { MusicPlayer } from "./audio/music";
import { Sfx } from "./audio/sfx";
import { getLang, setLang, tr } from "./i18n";
import { MatchController, type MatchConfig, type PlayMode } from "./game/match";
import { DEFAULT_MAP_ID, getMap } from "./maps/registry";
import { toMicro } from "./payment/money";
import { ChainWallets } from "./payment/chain-wallets";
import type { Wallets } from "./payment/types";
import { WalletStore } from "./payment/wallet-store";
import { GameRenderer } from "./render/game-renderer";
import { h } from "./ui/dom";
import { Hud } from "./ui/hud";
import { resultScreen } from "./ui/result";
import { rulesScreen, setupScreen, titleScreen } from "./ui/screens";
import { WalletButton } from "./ui/wallet-button";
import type { RailMode } from "./ui/wallet-panel";

const RAIL_MODE_KEY = "nova-burst.rail-mode.v1";

/** Menu screen currently shown, so wallet changes can redraw it. */
type MenuScreen = { kind: "title" } | { kind: "setup"; mode: PlayMode } | { kind: "other" };

/** Top-level screen flow: title → setup → match → settlement result. */
class App {
  private readonly stage = document.getElementById("stage") as HTMLElement;
  private readonly ui = document.getElementById("ui") as HTMLElement;
  private readonly mockStore = new WalletStore();
  private store: Wallets = this.mockStore;
  private chainStore: ChainWallets | undefined;
  private readonly sfx = new Sfx();
  private readonly music = new MusicPlayer();
  private readonly soundButton = h("button", { class: "sound-toggle", title: tr("배경음악 켜기/끄기 (M)", "Toggle music (M)") });
  private readonly renderer = new GameRenderer(this.stage);
  private match: MatchController | undefined;
  private hud: Hud | undefined;
  private idleRaf = 0;
  private pauseOverlay: HTMLElement | undefined;
  private screen: MenuScreen = { kind: "other" };
  private readonly walletButton = new WalletButton({
    getStore: () => this.store,
    ensureChain: () => this.ensureChain(),
    onChange: () => this.refreshMenu(),
  });

  constructor() {
    window.addEventListener("keydown", e => this.handleGlobalKey(e));
    window.addEventListener("pointerdown", () => this.unlockAudio());
    window.addEventListener("keydown", () => this.unlockAudio());
    this.soundButton.addEventListener("click", () => this.toggleMusic());
    this.updateSoundButton();
    document.body.append(this.soundButton, this.walletButton.root);
    document.documentElement.lang = getLang();
    this.music.play(getMap(DEFAULT_MAP_ID).music, "menu");
    this.showTitle();
    if (readRailMode() === "chain") {
      void this.setRailMode("chain");
    }
  }

  /** Switch between the offline mock ledger and on-chain HSP payments. */
  private async setRailMode(mode: RailMode): Promise<void> {
    if (mode === "mock") {
      this.store = this.mockStore;
    } else {
      try {
        this.chainStore ??= await ChainWallets.connect();
        this.store = this.chainStore;
      } catch (err) {
        console.warn("Settlement agent unreachable", err);
        this.showOnchainHelp();
        this.store = this.mockStore;
        mode = "mock";
      }
    }
    try {
      localStorage.setItem(RAIL_MODE_KEY, mode);
    } catch (err) {
      console.warn("Could not save rail mode", err);
    }
    this.walletButton.render();
    this.refreshMenu();
  }

  /** Explain how to use on-chain mode when no settlement agent answers. */
  private showOnchainHelp(): void {
    document.querySelector(".onchain-help")?.remove();
    const close = (): void => panel.remove();
    const link = (href: string, label: string): HTMLElement =>
      h("a", { class: "button-link", href, target: "_blank", rel: "noreferrer" }, label);
    const panel = h(
      "div",
      { class: "overlay onchain-help", onclick: (e: Event) => e.target === panel && close() },
      h(
        "div",
        { class: "panel", style: { maxWidth: "560px" } },
        h("h2", { style: { fontFamily: "var(--display)", marginTop: "0" } }, tr("온체인 모드", "On-chain mode")),
        h(
          "p",
          {},
          tr(
            "온체인 모드는 Sepolia USDC로 실제 결제합니다. 에이전트 키를 가진 정산 에이전트가 필요해서, 이 사이트는 내 컴퓨터에서 실행 중인 정산 에이전트(localhost:8787)에 연결합니다.",
            "On-chain mode makes real Sepolia USDC payments. It needs the settlement agent, which holds the agent keys, so this site connects to an agent running on your own machine (localhost:8787).",
          ),
        ),
        h(
          "p",
          { class: "note" },
          tr(
            "저장소를 받아 .env를 채우고 `npm run server`를 실행한 뒤 다시 누르세요. 오프라인 모의 레일은 지금 바로 플레이할 수 있습니다.",
            "Clone the repo, fill in .env and run `npm run server`, then try again. The offline mock rail works right away.",
          ),
        ),
        h(
          "div",
          { class: "row", style: { justifyContent: "center", flexWrap: "wrap" } },
          link("https://youtu.be/U3ZMQk9iHcY", tr("▶ 온체인 데모 영상", "▶ Watch the on-chain demo")),
          link("https://github.com/orth0gonal/nova-burst#run-it", tr("실행 방법 (README)", "How to run it (README)")),
          h("button", { class: "primary", onclick: close }, tr("모의 레일로 플레이", "Play on the mock rail")),
        ),
      ),
    );
    document.body.append(panel);
  }

  /** On-chain store for the Connect Wallet button, switching rails if needed. */
  private async ensureChain(): Promise<ChainWallets | undefined> {
    if (this.store.mode !== "chain") {
      await this.setRailMode("chain");
    }
    return this.store instanceof ChainWallets ? this.store : undefined;
  }

  /** Redraw the menu screen on show after the wallets changed. */
  private refreshMenu(): void {
    if (this.match) {
      return;
    }
    if (this.screen.kind === "title") {
      this.showTitle();
    } else if (this.screen.kind === "setup") {
      this.showSetup(this.screen.mode);
    }
  }

  private show(screen: HTMLElement, kind: MenuScreen = { kind: "other" }): void {
    this.screen = kind;
    this.ui.replaceChildren(screen);
  }

  private showTitle(): void {
    this.startIdleRender();
    this.music.setMood("menu");
    this.show(
      titleScreen(this.store, {
        onMode: mode => this.showSetup(mode),
        onRules: () => this.show(rulesScreen(() => this.showTitle())),
        refresh: () => this.showTitle(),
        onRailMode: mode => void this.setRailMode(mode),
        onLang: lang => {
          setLang(lang);
          this.soundButton.title = tr("배경음악 켜기/끄기 (M)", "Toggle music (M)");
          this.showTitle();
        },
      }),
      { kind: "title" },
    );
    this.walletButton.setHidden(false);
  }

  private unlockAudio(): void {
    this.sfx.unlock();
    const ctx = this.sfx.context;
    if (ctx) {
      this.music.attach(ctx);
    }
  }

  private toggleMusic(): void {
    this.music.toggleMute();
    this.updateSoundButton();
  }

  private updateSoundButton(): void {
    this.soundButton.textContent = this.music.isMuted ? "🔇 BGM" : "🔊 BGM";
  }

  private showSetup(mode: PlayMode): void {
    this.startIdleRender();
    this.music.setMood("menu");
    this.show(
      setupScreen(mode, this.store, {
        onStart: config => void this.startMatch(config),
        onBack: () => this.showTitle(),
        onMapPreview: mapId => {
          const map = getMap(mapId);
          this.renderer.applyTheme(map);
          this.music.play(map.music, "menu");
        },
      }),
      { kind: "setup", mode },
    );
    this.walletButton.setHidden(false);
  }

  /** Keep the space backdrop animating behind menus. */
  private startIdleRender(): void {
    cancelAnimationFrame(this.idleRaf);
    let last = performance.now();
    const loop = (now: number): void => {
      if (this.match) {
        return;
      }
      this.renderer.render(Math.min(0.1, (now - last) / 1000));
      last = now;
      this.idleRaf = requestAnimationFrame(loop);
    };
    this.idleRaf = requestAnimationFrame(loop);
  }

  private async startMatch(config: MatchConfig): Promise<void> {
    this.sfx.unlock();
    this.teardownMatch();
    // Bot agents top themselves up so single-player can always be played.
    this.store.ensureAgentFloat(config.stake + toMicro(3));
    cancelAnimationFrame(this.idleRaf);

    const match = new MatchController(config, this.store, this.renderer, this.sfx, {
      onTick: m => {
        this.hud?.update();
        if (!m.sim.over) {
          this.music.setMood(m.sim.timeLeft <= 30 ? "climax" : "match");
        }
      },
      onEvent: e => this.hud?.handleEvent(e),
      onPurchase: (receipt, itemId) => this.hud?.handlePurchase(receipt, itemId),
      onSettled: (result, m) => {
        this.music.setMood("menu");
        this.walletButton.setHidden(false);
        this.hud?.update(true);
        this.show(
          resultScreen(result, m, {
            onRematch: () => void this.startMatch(config),
            onMenu: () => {
              this.teardownMatch();
              this.showTitle();
            },
          }),
        );
      },
    });
    this.match = match;
    if (import.meta.env.DEV) {
      // Dev-only handle for poking the live sim from the browser console.
      (window as unknown as { __nova: unknown }).__nova = { match };
    }
    this.hud = new Hud(this.store, match);
    // The top-right corner belongs to the payment feed during a match.
    this.walletButton.setHidden(true);
    this.show(this.hud.root);
    this.music.play(getMap(config.mapId).music, "match");
    this.hud.update(true);
    if (this.store.mode === "chain" && config.stake > 0) {
      this.hud.toast(tr("⏳ 판돈 예치 중 — 블록 확정까지 약 15초", "⏳ Locking stakes — about 15 s until mined"));
    }
    try {
      await match.start();
      this.hud.toast(tr("🌌 판돈 예치 완료 — 매치 시작!", "🌌 Stakes locked — match on!"));
    } catch (err) {
      console.error("Match start failed", err);
      this.teardownMatch();
      this.showSetup(config.mode);
      window.alert(err instanceof Error ? err.message : String(err));
    }
  }

  private teardownMatch(): void {
    this.match?.dispose();
    this.match = undefined;
    this.hud?.dispose();
    this.hud = undefined;
    this.pauseOverlay = undefined;
  }

  private handleGlobalKey(e: KeyboardEvent): void {
    if (e.code === "KeyM" || (!e.code && e.key.toLowerCase() === "m")) {
      this.toggleMusic();
      return;
    }
    if (e.code !== "Escape" || !this.match || !this.hud) {
      return;
    }
    this.match.togglePause();
    if (this.match.paused) {
      this.pauseOverlay = h(
        "div",
        { class: "overlay" },
        h(
          "div",
          { class: "panel", style: { textAlign: "center", minWidth: "280px" } },
          h("h2", { style: { fontFamily: "var(--display)", marginTop: "0" } }, "PAUSED"),
          h("p", { class: "note" }, tr(
              "중도 종료하면 무승부로 처리되어 판돈이 환불됩니다. 아이템 결제액은 환불되지 않습니다.",
              "Quitting counts as a draw: stakes are refunded, item payments are not.",
            )),
          h(
            "div",
            { class: "row", style: { justifyContent: "center" } },
            h(
              "button",
              {
                onclick: () => {
                  this.match?.togglePause();
                  this.pauseOverlay?.remove();
                },
              },
              tr("계속하기", "Resume"),
            ),
            h("button", { onclick: () => void this.quitMatch() }, tr("매치 종료", "Quit match")),
          ),
        ),
      );
      this.hud.root.append(this.pauseOverlay);
    } else {
      this.pauseOverlay?.remove();
    }
  }

  private async quitMatch(): Promise<void> {
    const match = this.match;
    if (!match) {
      return;
    }
    this.match = undefined;
    this.hud?.dispose();
    this.hud = undefined;
    await match.abort();
    this.showTitle();
  }
}

function readRailMode(): RailMode {
  try {
    return localStorage.getItem(RAIL_MODE_KEY) === "chain" ? "chain" : "mock";
  } catch (err) {
    console.warn("Could not read rail mode", err);
    return "mock";
  }
}

new App();
