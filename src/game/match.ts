import type { Sfx } from "@/audio/sfx";
import type { CharacterId } from "@/config/characters";
import { getItem, type ItemId } from "@/config/items";
import { getMap } from "@/maps/registry";
import { MatchEconomy, type SettlementResult } from "@/payment/match-economy";
import type { Micro } from "@/payment/money";
import type { PaymentReceipt, WalletAccount } from "@/payment/types";
import type { Wallets } from "@/payment/types";
import { AGENT_WALLETS, HUMAN_WALLETS } from "@/payment/wallet-store";
import type { GameRenderer } from "@/render/game-renderer";

import { BotBrain, type Difficulty } from "./ai";
import { KeyboardController, P1_KEYS, P2_KEYS, SOLO_KEYS } from "./input";
import { createRng } from "./rng";
import { GameSim } from "./sim";
import type { GameEvent, PlayerInput, PlayerSetup } from "./types";

/** Single player vs AI agents, or local multiplayer on one keyboard. */
export type PlayMode = "single" | "multi";

/** Everything chosen on the setup screen. */
export interface MatchConfig {
  readonly mode: PlayMode;
  readonly difficulty: Difficulty;
  readonly mapId: string;
  readonly stake: Micro;
  /** Characters of the local humans (1 in single, 2 in multi). */
  readonly humans: readonly CharacterId[];
  /** Characters of the AI agents. */
  readonly bots: readonly CharacterId[];
}

/** Callbacks the UI layer provides to the match. */
export interface MatchHooks {
  onTick(controller: MatchController): void;
  onEvent(event: GameEvent, controller: MatchController): void;
  onPurchase(receipt: PaymentReceipt, itemId: ItemId): void;
  onSettled(result: SettlementResult, controller: MatchController): void;
}

const FIXED_DT = 1 / 60;
const RESULT_DELAY_MS = 1800;

/**
 * Runs one match: fixed-step simulation loop, local + bot input, mid-match
 * micropayment purchases and end-of-match settlement.
 */
export class MatchController {
  readonly sim: GameSim;
  readonly economy: MatchEconomy;
  readonly wallets: readonly WalletAccount[];
  readonly humanIds: readonly string[];
  readonly keyboard: KeyboardController;
  /** Every payment touching this match's wallets, latest state per payment id. */
  readonly paymentLog = new Map<string, PaymentReceipt>();
  private readonly unsubscribeLog: () => void;
  paused = false;
  private readonly bots: BotBrain[];
  private readonly pendingPurchase = new Set<string>();
  private rafId = 0;
  private lastTime = 0;
  private accumulator = 0;
  private finished = false;
  private disposed = false;

  constructor(
    readonly config: MatchConfig,
    private readonly store: Wallets,
    private readonly renderer: GameRenderer,
    private readonly sfx: Sfx,
    private readonly hooks: MatchHooks,
  ) {
    const map = getMap(config.mapId);
    const humans = config.humans.map((characterId, i) => ({
      wallet: HUMAN_WALLETS[i],
      setup: { id: HUMAN_WALLETS[i].id, name: `P${i + 1}`, characterId, isBot: false },
    }));
    const bots = config.bots.map((characterId, i) => ({
      wallet: AGENT_WALLETS[i],
      setup: { id: AGENT_WALLETS[i].id, name: AGENT_WALLETS[i].label, characterId, isBot: true },
    }));
    const seats = [...humans, ...bots];
    const setups: PlayerSetup[] = seats.map(s => s.setup);
    this.wallets = seats.map(s => s.wallet);
    this.humanIds = humans.map(h => h.setup.id);

    const seed = Math.floor(Math.random() * 2 ** 31);
    this.sim = new GameSim({ map, players: setups, seed });
    this.economy = new MatchEconomy(store.rail, this.wallets, config.stake);
    const logIds = new Set([...this.wallets.map(w => w.id), "escrow", "treasury"]);
    this.unsubscribeLog = store.rail.onReceipt(r => {
      if (logIds.has(r.from) || logIds.has(r.to)) {
        this.paymentLog.set(r.txId, r);
      }
    });
    const rng = createRng(seed ^ 0x5eed);
    this.bots = bots.map(b => new BotBrain(b.setup.id, config.difficulty, rng));
    this.keyboard = new KeyboardController(
      this.humanIds.map((id, i) => {
        if (this.humanIds.length === 1) {
          return { playerId: id, keys: SOLO_KEYS };
        }
        return { playerId: id, keys: i === 0 ? P1_KEYS : P2_KEYS };
      }),
    );
    renderer.loadMatch(this.sim, map);
  }

  /** Lock stakes and start the loop. Throws (and cleans up) if a stake cannot be paid. */
  async start(): Promise<void> {
    try {
      await this.economy.lockStakes();
    } catch (err) {
      this.dispose();
      throw err;
    }
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(t => this.frame(t));
  }

  togglePause(): void {
    if (!this.finished) {
      this.paused = !this.paused;
    }
  }

  /** Buy an item for a player through the micropayment rail. */
  async purchase(playerId: string, itemId: ItemId): Promise<void> {
    const player = this.sim.getPlayer(playerId);
    if (!player || this.finished || this.paused || this.pendingPurchase.has(playerId)) {
      return;
    }
    const item = getItem(itemId);
    const allowed = player.status === "alive" || (player.status === "trapped" && itemId === "quantum-pin");
    if (!allowed) {
      if (!player.isBot) {
        this.sfx.play("denied");
      }
      return;
    }
    this.pendingPurchase.add(playerId);
    try {
      const receipt = await this.economy.buyItem(playerId, item);
      if (receipt.status === "confirmed" && !this.disposed) {
        this.sim.grantItem(playerId, itemId, "shop");
        if (!player.isBot) {
          this.sfx.play("purchase");
        }
      } else if (!player.isBot) {
        this.sfx.play("denied");
      }
      this.hooks.onPurchase(receipt, itemId);
    } finally {
      this.pendingPurchase.delete(playerId);
    }
  }

  /** Current wallet balance of a seat. */
  balanceOf(playerId: string): Micro {
    return this.store.balanceOf(playerId);
  }

  isPurchasePending(playerId: string): boolean {
    return this.pendingPurchase.has(playerId);
  }

  /** Abort mid-match: stakes are refunded as a draw so nothing is stranded in escrow. */
  async abort(): Promise<void> {
    if (this.finished) {
      this.dispose();
      return;
    }
    this.finished = true;
    this.dispose();
    await this.economy.settle(undefined);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.keyboard.dispose();
    this.unsubscribeLog();
  }

  private frame(now: number): void {
    if (this.disposed) {
      return;
    }
    const dt = Math.min(0.1, (now - this.lastTime) / 1000);
    this.lastTime = now;
    if (!this.paused) {
      this.accumulator += dt;
      while (this.accumulator >= FIXED_DT) {
        this.accumulator -= FIXED_DT;
        this.tick(FIXED_DT);
      }
    }
    this.renderer.render(this.paused ? 0 : dt);
    this.hooks.onTick(this);
    this.rafId = requestAnimationFrame(t => this.frame(t));
  }

  private tick(dt: number): void {
    const inputs: Map<string, PlayerInput> = this.keyboard.poll();
    for (const bot of this.bots) {
      inputs.set(bot.playerId, bot.think(this.sim, dt));
      const want = bot.shopDecision(this.sim, dt, this.store.balanceOf(bot.playerId));
      if (want) {
        void this.purchase(bot.playerId, want);
      }
    }
    for (const intent of this.keyboard.drainShopIntents()) {
      void this.purchase(intent.playerId, intent.itemId);
    }

    this.sim.step(dt, inputs);
    const events = this.sim.drainEvents();
    if (events.length === 0) {
      return;
    }
    this.renderer.handleEvents(events);
    for (const e of events) {
      this.playSfx(e);
      if (e.type === "item-granted") {
        const reward = getItem(e.itemId).reward;
        if (reward) {
          void this.payReward(e.playerId, reward);
        }
      }
      this.hooks.onEvent(e, this);
      if (e.type === "game-over" && !this.finished) {
        this.finished = true;
        setTimeout(() => void this.settle(e.winnerId), RESULT_DELAY_MS);
      }
    }
  }

  private async payReward(playerId: string, amount: Micro): Promise<void> {
    const receipt = await this.economy.rewardPickup(playerId, amount);
    if (receipt.status !== "confirmed") {
      console.warn("Coin reward failed", { playerId, error: receipt.error });
    }
  }

  private async settle(winnerId: string | undefined): Promise<void> {
    const result = await this.economy.settle(winnerId);
    if (winnerId && this.humanIds.includes(winnerId)) {
      this.sfx.play("win");
    }
    this.hooks.onSettled(result, this);
  }

  private playSfx(e: GameEvent): void {
    switch (e.type) {
      case "star-placed":
        this.sfx.play("place");
        break;
      case "star-exploded":
        this.sfx.play("explode");
        break;
      case "item-granted":
        if (e.source === "field") {
          this.sfx.play("pickup");
        }
        break;
      case "player-trapped":
        this.sfx.play("trapped");
        break;
      case "player-out":
        this.sfx.play("pop");
        break;
      case "player-freed":
        this.sfx.play("freed");
        break;
      default:
        break;
    }
  }
}
