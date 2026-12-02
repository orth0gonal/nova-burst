import { getCharacter } from "@/config/characters";
import { ITEMS, MAX_PINS, SPEED_STEP, type ItemId } from "@/config/items";
import type { MapDef } from "@/maps/types";

import { createRng, type Rng } from "./rng";
import {
  FLAME_SECONDS,
  KICK_SPEED,
  MATCH_SECONDS,
  STAR_FUSE_SECONDS,
  TILE_ASTEROID,
  TILE_EMPTY,
  TILE_HULL,
  TRAP_SECONDS,
  type FieldItem,
  type GameEvent,
  type PlayerInput,
  type PlayerSetup,
  type PlayerState,
  type StarBomb,
} from "./types";

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const ALIGN_EPS = 0.02;
const POP_DISTANCE = 0.7;
const FREE_INVULN_SECONDS = 1.5;

/** Options for a new match simulation. */
export interface SimOptions {
  readonly map: MapDef;
  readonly players: readonly PlayerSetup[];
  readonly seed?: number;
  readonly timeLimit?: number;
}

/**
 * Deterministic, render-free match simulation. Rendering, audio and the
 * payment layer observe it through `state` and drained `events`.
 */
export class GameSim {
  readonly width: number;
  readonly height: number;
  readonly tiles: Uint8Array;
  /** Remaining flame time per tile (0 = no flame). */
  readonly flames: Float32Array;
  readonly players: PlayerState[];
  stars: StarBomb[] = [];
  items: FieldItem[] = [];
  timeLeft: number;
  elapsed = 0;
  over = false;
  winnerId: string | undefined;

  private readonly rng: Rng;
  private readonly itemDropChance: number;
  private pendingDrops: Array<{ x: number; y: number; delay: number; itemId: ItemId }> = [];
  private events: GameEvent[] = [];
  private nextId = 1;
  private outCount = 0;
  /** Which player's flame last touched each tile, to credit eliminations. */
  private readonly flameOwner: Array<string | undefined>;

  constructor(options: SimOptions) {
    const { map } = options;
    this.rng = createRng(options.seed ?? Date.now());
    this.height = map.layout.length;
    this.width = map.layout[0].length;
    this.tiles = new Uint8Array(this.width * this.height);
    this.flames = new Float32Array(this.width * this.height);
    this.flameOwner = new Array(this.width * this.height).fill(undefined);
    this.itemDropChance = map.itemDropChance;
    this.timeLeft = options.timeLimit ?? MATCH_SECONDS;

    const spawns: Array<[number, number]> = [];
    map.layout.forEach((row, y) => {
      if (row.length !== this.width) {
        throw new Error(`Map ${map.id}: row ${y} has width ${row.length}, expected ${this.width}`);
      }
      for (let x = 0; x < row.length; x++) {
        const ch = row[x];
        let tile = TILE_EMPTY;
        if (ch === "#") {
          tile = TILE_HULL;
        } else if (ch === "x" || (ch === "?" && this.rng() < map.softBlockChance)) {
          tile = TILE_ASTEROID;
        } else if (ch === "S") {
          spawns.push([x, y]);
        }
        this.tiles[this.idx(x, y)] = tile;
      }
    });
    if (spawns.length < options.players.length) {
      throw new Error(`Map ${map.id} has ${spawns.length} spawns for ${options.players.length} players`);
    }

    this.players = options.players.map((setup, i) => {
      const def = getCharacter(setup.characterId);
      const [sx, sy] = spawns[i];
      return {
        id: setup.id,
        name: setup.name,
        characterId: setup.characterId,
        isBot: setup.isBot,
        color: def.color,
        x: sx,
        y: sy,
        facingX: 0,
        facingY: 1,
        moving: false,
        maxStars: def.base.stars,
        range: def.base.range,
        speed: def.base.speed,
        maxRange: def.max.range,
        maxSpeed: def.max.speed,
        maxStarCap: def.max.stars,
        pins: 0,
        shield: false,
        kick: false,
        status: "alive",
        trappedTimer: 0,
        invulnTimer: 0,
        outOrder: 0,
      };
    });
  }

  idx(x: number, y: number): number {
    return y * this.width + x;
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  tileAt(x: number, y: number): number {
    return this.inBounds(x, y) ? this.tiles[this.idx(x, y)] : TILE_HULL;
  }

  starAt(x: number, y: number): StarBomb | undefined {
    return this.stars.find(s => s.x === x && s.y === y);
  }

  getPlayer(id: string): PlayerState | undefined {
    return this.players.find(p => p.id === id);
  }

  /** Drain and return all events produced since the last call. */
  drainEvents(): GameEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  /** Apply an item effect (from a field pickup or a paid shop purchase). */
  grantItem(playerId: string, itemId: ItemId, source: "field" | "shop"): boolean {
    const p = this.getPlayer(playerId);
    if (!p || p.status === "out" || this.over) {
      return false;
    }
    switch (itemId) {
      case "nova-shard":
        p.maxStars = Math.min(p.maxStarCap, p.maxStars + 1);
        break;
      case "flare-core":
        p.range = Math.min(p.maxRange, p.range + 1);
        break;
      case "comet-boots":
        p.speed = Math.min(p.maxSpeed, round2(p.speed + SPEED_STEP));
        break;
      case "supernova-core":
        p.range = p.maxRange;
        break;
      case "warp-drive":
        p.speed = p.maxSpeed;
        break;
      case "quantum-pin":
        p.pins = Math.min(MAX_PINS, p.pins + 1);
        break;
      case "graviton-shield":
        p.shield = true;
        break;
      case "pulse-boots":
        p.kick = true;
        break;
      case "usdc-coin":
        // No stat change; MatchController pays the reward on "item-granted".
        break;
    }
    this.events.push({ type: "item-granted", playerId, itemId, source });
    // Buying a pin while trapped is the "pay to escape" move: use it at once.
    if (itemId === "quantum-pin" && p.status === "trapped") {
      p.pins -= 1;
      this.usePin(p);
    }
    return true;
  }

  /** Advance the simulation by `dt` seconds. */
  step(dt: number, inputs: ReadonlyMap<string, PlayerInput>): void {
    if (this.over) {
      return;
    }
    this.elapsed += dt;
    this.timeLeft = Math.max(0, this.timeLeft - dt);

    for (const p of this.players) {
      if (p.status === "out") {
        continue;
      }
      p.invulnTimer = Math.max(0, p.invulnTimer - dt);
      const input = inputs.get(p.id);
      if (input) {
        this.applyInput(p, input, dt);
      } else {
        p.moving = false;
      }
    }

    this.updateStars(dt);
    this.updateFlames(dt);
    this.updateDrops(dt);
    this.resolveFlameHits();
    this.resolvePickups();
    this.resolveTraps(dt);
    this.checkGameOver();
  }

  private applyInput(p: PlayerState, input: PlayerInput, dt: number): void {
    if (input.usePin && p.status === "trapped" && p.pins > 0) {
      p.pins -= 1;
      this.usePin(p);
    }
    p.moving = input.dx !== 0 || input.dy !== 0;
    if (p.moving) {
      p.facingX = input.dx;
      p.facingY = input.dx !== 0 ? 0 : input.dy;
      const speed = p.status === "trapped" ? p.speed * 0.2 : p.speed;
      if (input.dx !== 0) {
        this.moveAxis(p, true, input.dx, speed * dt);
      } else {
        this.moveAxis(p, false, input.dy, speed * dt);
      }
    }
    if (input.placeStar && p.status === "alive") {
      this.placeStar(p);
    }
  }

  private usePin(p: PlayerState): void {
    p.status = "alive";
    p.trappedTimer = 0;
    p.invulnTimer = FREE_INVULN_SECONDS;
    this.events.push({ type: "player-freed", playerId: p.id });
  }

  /** Whether a player at tile (fromX, fromY) may step into (x, y). */
  private passable(x: number, y: number, fromX: number, fromY: number): boolean {
    if (this.tileAt(x, y) !== TILE_EMPTY) {
      return false;
    }
    if (x === fromX && y === fromY) {
      return true;
    }
    return !this.starAt(x, y);
  }

  /**
   * Grid movement with corner assist: moving along one axis first eases the
   * player onto the lane center of the other axis so corners feel forgiving.
   */
  private moveAxis(p: PlayerState, horizontal: boolean, sign: number, dist: number): void {
    const cx = Math.round(p.x);
    const cy = Math.round(p.y);
    const tx = horizontal ? cx + sign : cx;
    const ty = horizontal ? cy : cy + sign;
    const perp = horizontal ? p.y - cy : p.x - cx;
    let remaining = dist;
    const ahead = this.passable(tx, ty, cx, cy);

    if (Math.abs(perp) > ALIGN_EPS) {
      if (ahead) {
        const shift = Math.min(Math.abs(perp), remaining);
        if (horizontal) {
          p.y -= Math.sign(perp) * shift;
        } else {
          p.x -= Math.sign(perp) * shift;
        }
        remaining -= shift;
      }
    } else if (horizontal) {
      p.y = cy;
    } else {
      p.x = cx;
    }

    const aligned = Math.abs(horizontal ? p.y - cy : p.x - cx) <= ALIGN_EPS;
    const pos = horizontal ? p.x : p.y;
    const center = horizontal ? cx : cy;
    let next = pos + sign * remaining;
    if (!(aligned && ahead)) {
      next = sign > 0 ? Math.min(next, Math.max(pos, center)) : Math.max(next, Math.min(pos, center));
    }
    if (horizontal) {
      p.x = next;
    } else {
      p.y = next;
    }

    // Kick: pushing against a resting star sends it sliding.
    if (!ahead && p.kick && p.status === "alive") {
      const star = this.starAt(tx, ty);
      const atEdge = Math.abs(next - center) <= 0.05;
      if (star && star.slideX === 0 && star.slideY === 0 && atEdge) {
        const dx = horizontal ? sign : 0;
        const dy = horizontal ? 0 : sign;
        if (this.starCanEnter(star.x + dx, star.y + dy)) {
          star.slideX = dx;
          star.slideY = dy;
          star.slideT = 0;
          this.events.push({ type: "star-kicked", starId: star.id });
        }
      }
    }
  }

  private starCanEnter(x: number, y: number): boolean {
    if (this.tileAt(x, y) !== TILE_EMPTY || this.starAt(x, y)) {
      return false;
    }
    if (this.items.some(i => i.x === x && i.y === y)) {
      return false;
    }
    return !this.players.some(
      q => q.status !== "out" && Math.round(q.x) === x && Math.round(q.y) === y,
    );
  }

  private placeStar(p: PlayerState): void {
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    const owned = this.stars.filter(s => s.ownerId === p.id).length;
    if (owned >= p.maxStars || this.starAt(x, y) || this.tileAt(x, y) !== TILE_EMPTY) {
      return;
    }
    const star: StarBomb = {
      id: this.nextId++,
      ownerId: p.id,
      x,
      y,
      fuse: STAR_FUSE_SECONDS,
      range: p.range,
      slideX: 0,
      slideY: 0,
      slideT: 0,
    };
    this.stars.push(star);
    this.events.push({ type: "star-placed", star });
  }

  private updateStars(dt: number): void {
    for (const star of this.stars) {
      star.fuse -= dt;
      if (star.slideX !== 0 || star.slideY !== 0) {
        star.slideT += KICK_SPEED * dt;
        while (star.slideT >= 1) {
          star.slideT -= 1;
          star.x += star.slideX;
          star.y += star.slideY;
          if (!this.starCanEnter(star.x + star.slideX, star.y + star.slideY)) {
            star.slideX = 0;
            star.slideY = 0;
            star.slideT = 0;
            break;
          }
        }
      }
    }
    const queue = this.stars.filter(s => s.fuse <= 0 || this.flames[this.idx(s.x, s.y)] > 0);
    while (queue.length > 0) {
      const star = queue.shift() as StarBomb;
      if (!this.stars.includes(star)) {
        continue;
      }
      this.explode(star, queue);
    }
  }

  private explode(star: StarBomb, chain: StarBomb[]): void {
    this.stars = this.stars.filter(s => s !== star);
    const cells: Array<[number, number]> = [[star.x, star.y]];
    for (const [dx, dy] of DIRS) {
      for (let i = 1; i <= star.range; i++) {
        const x = star.x + dx * i;
        const y = star.y + dy * i;
        const tile = this.tileAt(x, y);
        if (tile === TILE_HULL) {
          break;
        }
        cells.push([x, y]);
        if (tile === TILE_ASTEROID) {
          this.destroyAsteroid(x, y);
          break;
        }
        const other = this.starAt(x, y);
        if (other && !chain.includes(other)) {
          chain.push(other);
        }
      }
    }
    for (const [x, y] of cells) {
      const i = this.idx(x, y);
      this.flames[i] = FLAME_SECONDS;
      this.flameOwner[i] = star.ownerId;
      const item = this.items.find(it => it.x === x && it.y === y);
      if (item) {
        this.removeItem(item, false);
      }
    }
    this.events.push({ type: "star-exploded", starId: star.id, ownerId: star.ownerId, cells });
  }

  private destroyAsteroid(x: number, y: number): void {
    this.tiles[this.idx(x, y)] = TILE_EMPTY;
    this.events.push({ type: "asteroid-destroyed", x, y });
    if (this.rng() < this.itemDropChance) {
      this.pendingDrops.push({ x, y, delay: FLAME_SECONDS + 0.05, itemId: this.rollItem() });
    }
  }

  private rollItem(): ItemId {
    const total = ITEMS.reduce((s, i) => s + i.dropWeight, 0);
    let r = this.rng() * total;
    for (const item of ITEMS) {
      r -= item.dropWeight;
      if (r < 0) {
        return item.id;
      }
    }
    return ITEMS[0].id;
  }

  private updateFlames(dt: number): void {
    for (let i = 0; i < this.flames.length; i++) {
      if (this.flames[i] > 0) {
        this.flames[i] = Math.max(0, this.flames[i] - dt);
      }
    }
  }

  private updateDrops(dt: number): void {
    const ready: typeof this.pendingDrops = [];
    this.pendingDrops = this.pendingDrops.filter(d => {
      d.delay -= dt;
      if (d.delay <= 0) {
        ready.push(d);
        return false;
      }
      return true;
    });
    for (const d of ready) {
      if (this.tileAt(d.x, d.y) !== TILE_EMPTY || this.starAt(d.x, d.y)) {
        continue;
      }
      const item: FieldItem = { id: this.nextId++, itemId: d.itemId, x: d.x, y: d.y };
      this.items.push(item);
      this.events.push({ type: "item-spawned", item });
    }
  }

  private removeItem(item: FieldItem, picked: boolean, playerId?: string): void {
    this.items = this.items.filter(i => i !== item);
    this.events.push({ type: "item-removed", itemId: item.id, picked, playerId });
  }

  private resolveFlameHits(): void {
    for (const p of this.players) {
      if (p.status !== "alive" || p.invulnTimer > 0) {
        continue;
      }
      const i = this.idx(Math.round(p.x), Math.round(p.y));
      if (this.flames[i] <= 0) {
        continue;
      }
      if (p.shield) {
        p.shield = false;
        p.invulnTimer = 1;
        this.events.push({ type: "shield-broken", playerId: p.id });
        continue;
      }
      p.status = "trapped";
      p.trappedTimer = TRAP_SECONDS;
      this.events.push({ type: "player-trapped", playerId: p.id });
    }
  }

  private resolvePickups(): void {
    for (const p of this.players) {
      if (p.status !== "alive") {
        continue;
      }
      const x = Math.round(p.x);
      const y = Math.round(p.y);
      const item = this.items.find(i => i.x === x && i.y === y);
      if (item) {
        this.removeItem(item, true, p.id);
        this.grantItem(p.id, item.itemId, "field");
      }
    }
  }

  private resolveTraps(dt: number): void {
    for (const p of this.players) {
      if (p.status !== "trapped") {
        continue;
      }
      // An opponent touching a stasis bubble pops it and knocks the player out.
      const popper = this.players.find(
        q => q !== p && q.status === "alive" && Math.hypot(q.x - p.x, q.y - p.y) < POP_DISTANCE,
      );
      if (popper) {
        this.knockOut(p, popper.id);
        continue;
      }
      p.trappedTimer -= dt;
      if (p.trappedTimer <= 0) {
        this.knockOut(p, this.flameOwner[this.idx(Math.round(p.x), Math.round(p.y))]);
      }
    }
  }

  private knockOut(p: PlayerState, byId: string | undefined): void {
    p.status = "out";
    p.moving = false;
    this.outCount += 1;
    p.outOrder = this.outCount;
    this.events.push({ type: "player-out", playerId: p.id, byId: byId === p.id ? undefined : byId });
  }

  private checkGameOver(): void {
    // Trapped players still count as standing: the match waits until their
    // bubble is popped, times out, or they escape with a pin.
    const standing = this.players.filter(p => p.status !== "out");
    if (standing.length <= 1) {
      this.finish(standing[0]?.id);
    } else if (this.timeLeft <= 0) {
      this.finish(undefined);
    }
  }

  private finish(winnerId: string | undefined): void {
    this.over = true;
    this.winnerId = winnerId;
    this.events.push({ type: "game-over", winnerId });
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
