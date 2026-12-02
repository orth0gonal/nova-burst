/**
 * Map definition format.
 *
 * Layout legend (one character per tile, every row the same width):
 *   `#` indestructible hull block
 *   `x` asteroid (destructible), always present
 *   `?` asteroid placed with probability `softBlockChance`
 *   `.` empty floor (kept clear, e.g. around spawns)
 *   `S` spawn point (also empty floor); spawns are used in reading order
 */
/** Sky, light and post-processing mood of a map. */
export interface MapAtmosphere {
  /**
   * Sky dome gradient. The tilted camera only sees below the horizon, so
   * `skyTop` is the horizon glow and `skyBottom` the deep space straight down.
   */
  readonly skyTop: number;
  readonly skyBottom: number;
  readonly fog: number;
  readonly fogDensity: number;
  readonly hemiSky: number;
  readonly hemiGround: number;
  readonly hemiIntensity: number;
  readonly keyColor: number;
  readonly keyIntensity: number;
  readonly rimColors: readonly [number, number];
  readonly rimIntensity: number;
  readonly bloomStrength: number;
  readonly bloomThreshold: number;
  readonly starOpacity: number;
  readonly nebulaOpacity: number;
  readonly planet: { readonly color: number; readonly emissive: number; readonly ring: number };
  /** Optional big glowing star on the horizon. */
  readonly sun?: number;
}

/** Procedural background-music parameters (see `src/audio/music.ts`). */
export interface MapMusic {
  readonly bpm: number;
  /** MIDI note of the tonic (e.g. 45 = A2). */
  readonly rootMidi: number;
  /** Seven semitone offsets of the mode. */
  readonly scale: readonly number[];
  /** Scale degree (0-based) of each bar's chord; loops. */
  readonly progression: readonly number[];
  /** 16 steps; values index chord tones (0..5 across two octaves), -1 = rest. */
  readonly arpPattern: readonly number[];
  readonly padWave: OscillatorType;
  readonly arpWave: OscillatorType;
  /** Low-pass cutoff (Hz) for pads and arps: higher = brighter. */
  readonly brightness: number;
  readonly groove: "soft" | "driving";
  /** Chance per 16th step of a high bell sparkle. */
  readonly sparkle: number;
}

export interface MapTheme {
  readonly floorA: number;
  readonly floorB: number;
  readonly gridLine: number;
  readonly hull: number;
  readonly hullTrim: number;
  readonly asteroid: number;
  readonly nebula: readonly number[];
  readonly asteroidGlow: number;
  readonly hullMetalness: number;
  readonly atmosphere: MapAtmosphere;
}

/** A playable arena. */
export interface MapDef {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** English text overrides (see `loc()` in `@/i18n`). */
  readonly en?: Partial<Pick<MapDef, "name" | "description">>;
  readonly layout: readonly string[];
  readonly softBlockChance: number;
  /** Chance that a destroyed asteroid drops an item. */
  readonly itemDropChance: number;
  readonly theme: MapTheme;
  readonly music: MapMusic;
}
