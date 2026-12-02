import { getItem, type ItemId } from "@/config/items";
import type { Micro } from "@/payment/money";

import type { Rng } from "./rng";
import type { GameSim } from "./sim";
import { TILE_ASTEROID, TILE_EMPTY, TILE_HULL, type PlayerInput, type PlayerState } from "./types";

/** Single-player difficulty. */
export type Difficulty = "easy" | "medium" | "hard";

interface DifficultyProfile {
  /** Seconds between re-plans. */
  readonly reaction: number;
  /** Chance per re-plan to wander randomly instead of following the plan. */
  readonly mistakeChance: number;
  /** How much the bot values hunting players vs farming asteroids. */
  readonly aggression: number;
  /** Extra seconds of safety margin it demands before committing to a star. */
  readonly safetyMargin: number;
  /** Chance per shop check to buy an upgrade. */
  readonly upgradeBuyChance: number;
  /** Chance to pay for a pin when trapped. */
  readonly pinBuyChance: number;
  /** Wallet amount the bot never spends below. */
  readonly reserve: Micro;
}

export const DIFFICULTY_PROFILES: Record<Difficulty, DifficultyProfile> = {
  easy: {
    reaction: 0.45,
    mistakeChance: 0.18,
    aggression: 0.2,
    safetyMargin: 0.6,
    upgradeBuyChance: 0.05,
    pinBuyChance: 0,
    reserve: 4_000_000,
  },
  medium: {
    reaction: 0.22,
    mistakeChance: 0.06,
    aggression: 0.6,
    safetyMargin: 0.4,
    upgradeBuyChance: 0.15,
    pinBuyChance: 0.5,
    reserve: 2_000_000,
  },
  hard: {
    reaction: 0.08,
    mistakeChance: 0,
    aggression: 1,
    safetyMargin: 0.25,
    upgradeBuyChance: 0.3,
    pinBuyChance: 0.95,
    reserve: 500_000,
  },
};

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const SHOP_CHECK_SECONDS = 6;

/**
 * Per-bot controller: builds a danger map from live stars and flames, flees
 * with BFS, and picks targets (items, asteroids, trapped or live opponents).
 * Bots are agents with their own wallets and decide on their own purchases.
 */
export class BotBrain {
  private readonly profile: DifficultyProfile;
  private path: Array<[number, number]> = [];
  private replanIn = 0;
  private wantPlace = false;
  private shopIn = SHOP_CHECK_SECONDS;
  private consideredPinForTrap = false;

  constructor(
    readonly playerId: string,
    readonly difficulty: Difficulty,
    private readonly rng: Rng,
  ) {
    this.profile = DIFFICULTY_PROFILES[difficulty];
  }

  /** Decide this frame's input. */
  think(sim: GameSim, dt: number): PlayerInput {
    const input: PlayerInput = { dx: 0, dy: 0, placeStar: false, usePin: false };
    const me = sim.getPlayer(this.playerId);
    if (!me || me.status === "out") {
      return input;
    }
    if (me.status === "trapped") {
      input.usePin = me.pins > 0;
      this.path = [];
      return input;
    }

    this.replanIn -= dt;
    if (this.replanIn <= 0) {
      this.replanIn = this.profile.reaction * (0.75 + this.rng() * 0.5);
      this.plan(sim, me);
    }

    if (this.wantPlace) {
      input.placeStar = true;
      this.wantPlace = false;
      // Re-plan right away so the escape route accounts for the new star.
      this.replanIn = 0.02;
    }
    this.steer(me, input);
    return input;
  }

  /**
   * Shopping decision for this frame (called by the match loop, which pays
   * through the economy). Returns the item to buy, if any.
   */
  shopDecision(sim: GameSim, dt: number, balance: Micro): ItemId | undefined {
    const me = sim.getPlayer(this.playerId);
    if (!me || me.status === "out") {
      return undefined;
    }
    const canAfford = (id: ItemId): boolean => balance - getItem(id).price >= this.profile.reserve;

    if (me.status === "trapped") {
      if (!this.consideredPinForTrap && me.pins === 0) {
        this.consideredPinForTrap = true;
        if (this.rng() < this.profile.pinBuyChance && canAfford("quantum-pin")) {
          return "quantum-pin";
        }
      }
      return undefined;
    }
    this.consideredPinForTrap = false;

    this.shopIn -= dt;
    if (this.shopIn > 0) {
      return undefined;
    }
    this.shopIn = SHOP_CHECK_SECONDS * (0.7 + this.rng() * 0.6);
    if (this.rng() >= this.profile.upgradeBuyChance) {
      return undefined;
    }
    const wishlist: ItemId[] = [];
    if (me.maxStars < me.maxStarCap) {
      wishlist.push("nova-shard");
    }
    if (me.range < me.maxRange) {
      wishlist.push("flare-core");
    }
    if (me.speed < me.maxSpeed) {
      wishlist.push("comet-boots");
    }
    if (!me.shield && this.difficulty === "hard") {
      wishlist.push("graviton-shield");
    }
    const affordable = wishlist.filter(canAfford);
    if (affordable.length === 0) {
      return undefined;
    }
    return affordable[Math.floor(this.rng() * affordable.length)];
  }

  private plan(sim: GameSim, me: PlayerState): void {
    const cx = Math.round(me.x);
    const cy = Math.round(me.y);
    const danger = computeDanger(sim);
    const here = sim.idx(cx, cy);

    if (danger[here] < Infinity) {
      this.path = this.findSafePath(sim, me, cx, cy, danger) ?? [];
      return;
    }

    if (this.rng() < this.profile.mistakeChance) {
      this.path = this.randomStep(sim, cx, cy, danger);
      return;
    }

    if (this.shouldPlaceStar(sim, me, cx, cy)) {
      this.wantPlace = true;
      this.path = [];
      return;
    }

    this.path = this.findGoalPath(sim, me, cx, cy, danger);
  }

  private steer(me: PlayerState, input: PlayerInput): void {
    while (this.path.length > 0) {
      const [nx, ny] = this.path[0];
      const ddx = nx - me.x;
      const ddy = ny - me.y;
      if (Math.abs(ddx) < 0.08 && Math.abs(ddy) < 0.08) {
        this.path.shift();
        continue;
      }
      const cx = Math.round(me.x);
      const cy = Math.round(me.y);
      if (nx !== cx) {
        input.dx = nx > cx ? 1 : -1;
      } else if (ny !== cy) {
        input.dy = ny > cy ? 1 : -1;
      } else if (Math.abs(ddx) >= 0.08) {
        input.dx = ddx > 0 ? 1 : -1;
      } else {
        input.dy = ddy > 0 ? 1 : -1;
      }
      return;
    }
  }

  private shouldPlaceStar(sim: GameSim, me: PlayerState, cx: number, cy: number): boolean {
    const owned = sim.stars.filter(s => s.ownerId === me.id).length;
    if (owned >= me.maxStars || sim.starAt(cx, cy)) {
      return false;
    }
    let worth = false;
    for (const [dx, dy] of DIRS) {
      for (let i = 1; i <= me.range; i++) {
        const x = cx + dx * i;
        const y = cy + dy * i;
        const tile = sim.tileAt(x, y);
        if (tile === TILE_HULL) {
          break;
        }
        if (tile === TILE_ASTEROID) {
          // Farming: easier bots farm more, hard bots still clear lanes.
          worth = worth || i === 1 || this.rng() < 0.5;
          break;
        }
        const enemy = sim.players.find(
          p => p.id !== me.id && p.status === "alive" && Math.round(p.x) === x && Math.round(p.y) === y,
        );
        if (enemy && this.rng() < 0.3 + this.profile.aggression * 0.7) {
          worth = true;
        }
      }
    }
    if (!worth) {
      return false;
    }
    // Only commit if an escape route exists with the hypothetical star.
    const danger = computeDanger(sim, { x: cx, y: cy, range: me.range, fuse: 2.6 });
    const escape = this.findSafePath(sim, me, cx, cy, danger);
    if (!escape) {
      return false;
    }
    const travel = escape.length / me.speed;
    return travel + this.profile.safetyMargin < 2.4;
  }

  /** BFS to the nearest tile no blast will reach, avoiding tiles that burn before we pass. */
  private findSafePath(
    sim: GameSim,
    me: PlayerState,
    sx: number,
    sy: number,
    danger: Float32Array,
  ): Array<[number, number]> | undefined {
    const result = bfs(sim, sx, sy, (x, y, depth) => {
      const t = danger[sim.idx(x, y)];
      const arrive = depth / me.speed;
      return t === Infinity ? "goal" : t > arrive + 0.25 || depth === 0 ? "walk" : "block";
    });
    return result?.path;
  }

  private findGoalPath(
    sim: GameSim,
    me: PlayerState,
    sx: number,
    sy: number,
    danger: Float32Array,
  ): Array<[number, number]> {
    let best: { score: number; path: Array<[number, number]> } | undefined;
    const enemies = sim.players.filter(p => p.id !== me.id && p.status !== "out");
    bfsAll(sim, sx, sy, (x, y, path) => {
      if (danger[sim.idx(x, y)] < Infinity) {
        return false;
      }
      const dist = path.length;
      if (dist === 0) {
        // Standing still is never a goal; shouldPlaceStar already judged this tile.
        return true;
      }
      let value = 0;
      if (sim.items.some(i => i.x === x && i.y === y)) {
        value = Math.max(value, 9);
      }
      for (const e of enemies) {
        const ex = Math.round(e.x);
        const ey = Math.round(e.y);
        if (e.status === "trapped" && ex === x && ey === y) {
          value = Math.max(value, 20 + this.profile.aggression * 10);
        } else if (e.status === "alive") {
          const d = Math.abs(ex - x) + Math.abs(ey - y);
          if ((ex === x || ey === y) && d <= me.range && d > 0) {
            value = Math.max(value, 3 + this.profile.aggression * 6);
          }
        }
      }
      for (const [dx, dy] of DIRS) {
        if (sim.tileAt(x + dx, y + dy) === TILE_ASTEROID) {
          value = Math.max(value, 4);
          break;
        }
      }
      if (value <= 0) {
        return true;
      }
      const score = value - dist * 0.6 + this.rng() * 0.5;
      if (!best || score > best.score) {
        best = { score, path: path.slice() };
      }
      return true;
    });
    return best?.path ?? [];
  }

  private randomStep(
    sim: GameSim,
    cx: number,
    cy: number,
    danger: Float32Array,
  ): Array<[number, number]> {
    const options = DIRS.map(([dx, dy]) => [cx + dx, cy + dy] as [number, number]).filter(
      ([x, y]) => walkable(sim, x, y) && danger[sim.idx(x, y)] === Infinity,
    );
    if (options.length === 0) {
      return [];
    }
    return [options[Math.floor(this.rng() * options.length)]];
  }
}

function walkable(sim: GameSim, x: number, y: number): boolean {
  return sim.tileAt(x, y) === TILE_EMPTY && !sim.starAt(x, y);
}

/**
 * Seconds until each tile is hit by a blast (0 = burning now, Infinity =
 * safe). Accounts for chain reactions by relaxing fuse times.
 */
export function computeDanger(
  sim: GameSim,
  extra?: { x: number; y: number; range: number; fuse: number },
): Float32Array {
  const danger = new Float32Array(sim.width * sim.height).fill(Infinity);
  for (let i = 0; i < sim.flames.length; i++) {
    if (sim.flames[i] > 0) {
      danger[i] = 0;
    }
  }
  const bombs = sim.stars.map(s => ({ x: s.x, y: s.y, range: s.range, fuse: Math.max(0, s.fuse) }));
  if (extra) {
    bombs.push(extra);
  }
  const blast = bombs.map(b => blastCells(sim, b.x, b.y, b.range));
  // Chain reactions: a star caught in an earlier blast goes off with it.
  for (let pass = 0; pass < 3; pass++) {
    bombs.forEach((b, i) => {
      bombs.forEach((other, j) => {
        if (i !== j && other.fuse < b.fuse && blast[j].some(([x, y]) => x === b.x && y === b.y)) {
          b.fuse = other.fuse;
        }
      });
    });
  }
  bombs.forEach((b, i) => {
    for (const [x, y] of blast[i]) {
      const k = sim.idx(x, y);
      danger[k] = Math.min(danger[k], b.fuse);
    }
  });
  return danger;
}

function blastCells(sim: GameSim, sx: number, sy: number, range: number): Array<[number, number]> {
  const cells: Array<[number, number]> = [[sx, sy]];
  for (const [dx, dy] of DIRS) {
    for (let i = 1; i <= range; i++) {
      const x = sx + dx * i;
      const y = sy + dy * i;
      const tile = sim.tileAt(x, y);
      if (tile === TILE_HULL) {
        break;
      }
      cells.push([x, y]);
      if (tile === TILE_ASTEROID) {
        break;
      }
    }
  }
  return cells;
}

type Visit = "goal" | "walk" | "block";

function bfs(
  sim: GameSim,
  sx: number,
  sy: number,
  classify: (x: number, y: number, depth: number) => Visit,
): { path: Array<[number, number]> } | undefined {
  const prev = new Int32Array(sim.width * sim.height).fill(-2);
  const start = sim.idx(sx, sy);
  prev[start] = -1;
  const queue: Array<[number, number, number]> = [[sx, sy, 0]];
  while (queue.length > 0) {
    const [x, y, depth] = queue.shift() as [number, number, number];
    const verdict = classify(x, y, depth);
    if (verdict === "goal") {
      return { path: rebuild(sim, prev, sim.idx(x, y), start) };
    }
    if (verdict === "block") {
      continue;
    }
    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (!walkable(sim, nx, ny)) {
        continue;
      }
      const k = sim.idx(nx, ny);
      if (prev[k] !== -2) {
        continue;
      }
      prev[k] = sim.idx(x, y);
      queue.push([nx, ny, depth + 1]);
    }
  }
  return undefined;
}

/** Visit every reachable tile; `visit` returns false to stop expanding through a tile. */
function bfsAll(
  sim: GameSim,
  sx: number,
  sy: number,
  visit: (x: number, y: number, path: Array<[number, number]>) => boolean,
): void {
  const prev = new Int32Array(sim.width * sim.height).fill(-2);
  const start = sim.idx(sx, sy);
  prev[start] = -1;
  const queue: Array<[number, number]> = [[sx, sy]];
  let visited = 0;
  while (queue.length > 0 && visited < 200) {
    const [x, y] = queue.shift() as [number, number];
    visited += 1;
    if (!visit(x, y, rebuild(sim, prev, sim.idx(x, y), start))) {
      continue;
    }
    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (!walkable(sim, nx, ny)) {
        continue;
      }
      const k = sim.idx(nx, ny);
      if (prev[k] !== -2) {
        continue;
      }
      prev[k] = sim.idx(x, y);
      queue.push([nx, ny]);
    }
  }
}

function rebuild(sim: GameSim, prev: Int32Array, end: number, start: number): Array<[number, number]> {
  const path: Array<[number, number]> = [];
  let cur = end;
  while (cur !== start && cur >= 0) {
    path.push([cur % sim.width, Math.floor(cur / sim.width)]);
    cur = prev[cur];
  }
  return path.reverse();
}
