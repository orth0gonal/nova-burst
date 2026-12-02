import { SHOP_ITEMS, type ItemId } from "@/config/items";

import type { PlayerInput } from "./types";

/** Key layout for one local human player. */
export interface KeyBindings {
  readonly up: readonly string[];
  readonly down: readonly string[];
  readonly left: readonly string[];
  readonly right: readonly string[];
  readonly place: readonly string[];
  readonly pin: readonly string[];
  /** Direct-buy keys, index-aligned with SHOP_ITEMS. */
  readonly buy: readonly string[];
  readonly cycleShop: readonly string[];
  readonly buySelected: readonly string[];
}

export const P1_KEYS: KeyBindings = {
  up: ["KeyW"],
  down: ["KeyS"],
  left: ["KeyA"],
  right: ["KeyD"],
  place: ["Space"],
  pin: ["KeyF"],
  buy: ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7"],
  cycleShop: ["KeyQ"],
  buySelected: ["KeyE"],
};

/** Single player: arrow keys (WASD still works), Space or Enter places a star. */
export const SOLO_KEYS: KeyBindings = {
  up: ["ArrowUp", "KeyW"],
  down: ["ArrowDown", "KeyS"],
  left: ["ArrowLeft", "KeyA"],
  right: ["ArrowRight", "KeyD"],
  place: ["Space", "Enter", "NumpadEnter"],
  pin: ["KeyF", "ShiftRight"],
  buy: ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7"],
  cycleShop: ["KeyQ"],
  buySelected: ["KeyE"],
};

export const P2_KEYS: KeyBindings = {
  up: ["ArrowUp"],
  down: ["ArrowDown"],
  left: ["ArrowLeft"],
  right: ["ArrowRight"],
  place: ["Enter", "NumpadEnter"],
  pin: ["ShiftRight"],
  buy: ["Numpad1", "Numpad2", "Numpad3", "Numpad4", "Numpad5", "Numpad6", "Numpad7"],
  cycleShop: ["Period"],
  buySelected: ["Slash"],
};

/** Shop intents emitted by keyboard players. */
export interface ShopIntent {
  readonly playerId: string;
  readonly itemId: ItemId;
}

interface LocalPlayer {
  readonly playerId: string;
  readonly keys: KeyBindings;
  shopIndex: number;
  /** Direction keys in press order so the most recent one wins. */
  dirStack: string[];
}

const GAME_KEYS = new Set(
  [P1_KEYS, P2_KEYS, SOLO_KEYS].flatMap(k => [
    ...k.up,
    ...k.down,
    ...k.left,
    ...k.right,
    ...k.place,
    ...k.pin,
    ...k.buy,
    ...k.cycleShop,
    ...k.buySelected,
  ]),
);

/**
 * Keyboard controller for up to two local players. Movement uses the most
 * recently pressed direction; place/pin/shop are edge-triggered.
 */
export class KeyboardController {
  private readonly pressed = new Set<string>();
  private readonly players: LocalPlayer[];
  private readonly shopIntents: ShopIntent[] = [];
  private readonly onDown = (e: KeyboardEvent): void => this.handleKeyDown(e);
  private readonly onUp = (e: KeyboardEvent): void => this.handleKeyUp(e);
  private readonly onBlur = (): void => this.handleBlur();

  constructor(bindings: ReadonlyArray<{ playerId: string; keys: KeyBindings }>) {
    this.players = bindings.map(b => ({ ...b, shopIndex: 0, dirStack: [] }));
    window.addEventListener("keydown", this.onDown);
    window.addEventListener("keyup", this.onUp);
    window.addEventListener("blur", this.onBlur);
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onDown);
    window.removeEventListener("keyup", this.onUp);
    window.removeEventListener("blur", this.onBlur);
  }

  /** Currently highlighted shop slot for a player. */
  shopIndexOf(playerId: string): number {
    return this.players.find(p => p.playerId === playerId)?.shopIndex ?? 0;
  }

  /** Collect this frame's inputs; clears edge-triggered presses. */
  poll(): Map<string, PlayerInput> {
    const out = new Map<string, PlayerInput>();
    for (const p of this.players) {
      const input: PlayerInput = { dx: 0, dy: 0, placeStar: false, usePin: false };
      const last = p.dirStack[p.dirStack.length - 1];
      if (last) {
        if (p.keys.up.includes(last)) {
          input.dy = -1;
        } else if (p.keys.down.includes(last)) {
          input.dy = 1;
        } else if (p.keys.left.includes(last)) {
          input.dx = -1;
        } else if (p.keys.right.includes(last)) {
          input.dx = 1;
        }
      }
      input.placeStar = p.keys.place.some(k => this.pressed.has(k));
      input.usePin = p.keys.pin.some(k => this.pressed.has(k));
      if (p.keys.cycleShop.some(k => this.pressed.has(k))) {
        p.shopIndex = (p.shopIndex + 1) % SHOP_ITEMS.length;
      }
      if (p.keys.buySelected.some(k => this.pressed.has(k))) {
        this.shopIntents.push({ playerId: p.playerId, itemId: SHOP_ITEMS[p.shopIndex].id });
      }
      p.keys.buy.forEach((code, i) => {
        if (this.pressed.has(code) && SHOP_ITEMS[i]) {
          this.shopIntents.push({ playerId: p.playerId, itemId: SHOP_ITEMS[i].id });
        }
      });
      out.set(p.playerId, input);
    }
    this.pressed.clear();
    return out;
  }

  /** Queue a purchase from the clickable shop UI. */
  requestPurchase(playerId: string, itemId: ItemId): void {
    this.shopIntents.push({ playerId, itemId });
  }

  drainShopIntents(): ShopIntent[] {
    return this.shopIntents.splice(0, this.shopIntents.length);
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const code = keyCodeOf(e);
    if (!GAME_KEYS.has(code)) {
      return;
    }
    e.preventDefault();
    if (e.repeat) {
      return;
    }
    this.pressed.add(code);
    for (const p of this.players) {
      const k = p.keys;
      if ([...k.up, ...k.down, ...k.left, ...k.right].includes(code)) {
        p.dirStack = p.dirStack.filter(c => c !== code);
        p.dirStack.push(code);
      }
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    const code = keyCodeOf(e);
    for (const p of this.players) {
      p.dirStack = p.dirStack.filter(c => c !== code);
    }
  }

  /** Release all directions when the window loses focus (keyup never arrives). */
  private handleBlur(): void {
    for (const p of this.players) {
      p.dirStack = [];
    }
  }
}

const KEY_TO_CODE: Record<string, string> = {
  " ": "Space",
  ".": "Period",
  "/": "Slash",
  Enter: "Enter",
  Shift: "ShiftRight",
};

/** Physical key code, derived from `key` when synthetic events omit `code`. */
function keyCodeOf(e: KeyboardEvent): string {
  if (e.code) {
    return e.code;
  }
  if (/^[a-z]$/i.test(e.key)) {
    return `Key${e.key.toUpperCase()}`;
  }
  if (/^[0-9]$/.test(e.key)) {
    return `Digit${e.key}`;
  }
  return KEY_TO_CODE[e.key] ?? e.key;
}
