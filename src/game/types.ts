import type { CharacterId } from "@/config/characters";
import type { ItemId } from "@/config/items";

export const TILE_EMPTY = 0;
export const TILE_HULL = 1;
export const TILE_ASTEROID = 2;

export type TileKind = typeof TILE_EMPTY | typeof TILE_HULL | typeof TILE_ASTEROID;

/** One frame of player intent, produced by keyboard or AI. */
export interface PlayerInput {
  dx: -1 | 0 | 1;
  dy: -1 | 0 | 1;
  placeStar: boolean;
  usePin: boolean;
}

export type PlayerStatus = "alive" | "trapped" | "out";

/** Mutable per-player match state. Positions are in tiles; tile centers are integers. */
export interface PlayerState {
  readonly id: string;
  readonly name: string;
  readonly characterId: CharacterId;
  readonly isBot: boolean;
  readonly color: number;
  x: number;
  y: number;
  facingX: number;
  facingY: number;
  moving: boolean;
  maxStars: number;
  range: number;
  speed: number;
  readonly maxRange: number;
  readonly maxSpeed: number;
  readonly maxStarCap: number;
  pins: number;
  shield: boolean;
  kick: boolean;
  status: PlayerStatus;
  trappedTimer: number;
  invulnTimer: number;
  /** Order in which the player was knocked out (1 = first). */
  outOrder: number;
}

/** A placed star (the bomb). */
export interface StarBomb {
  readonly id: number;
  readonly ownerId: string;
  x: number;
  y: number;
  fuse: number;
  readonly range: number;
  /** Kick slide direction, or zero when resting. */
  slideX: number;
  slideY: number;
  /** Progress (0..1) towards the next tile while sliding. */
  slideT: number;
}

/** An item lying on the floor. */
export interface FieldItem {
  readonly id: number;
  readonly itemId: ItemId;
  readonly x: number;
  readonly y: number;
}

/** Discrete things that happened during a step, consumed by renderer/audio/UI. */
export type GameEvent =
  | { type: "star-placed"; star: StarBomb }
  | { type: "star-exploded"; starId: number; ownerId: string; cells: Array<[number, number]> }
  | { type: "asteroid-destroyed"; x: number; y: number }
  | { type: "item-spawned"; item: FieldItem }
  | { type: "item-removed"; itemId: number; picked: boolean; playerId?: string }
  | { type: "item-granted"; playerId: string; itemId: ItemId; source: "field" | "shop" }
  | { type: "player-trapped"; playerId: string }
  | { type: "player-freed"; playerId: string }
  | { type: "shield-broken"; playerId: string }
  | { type: "player-out"; playerId: string; byId?: string }
  | { type: "star-kicked"; starId: number }
  | { type: "game-over"; winnerId?: string };

/** Static setup for one player slot. */
export interface PlayerSetup {
  readonly id: string;
  readonly name: string;
  readonly characterId: CharacterId;
  readonly isBot: boolean;
}

export const STAR_FUSE_SECONDS = 2.6;
export const FLAME_SECONDS = 0.5;
export const TRAP_SECONDS = 4;
export const KICK_SPEED = 9;
export const MATCH_SECONDS = 180;
