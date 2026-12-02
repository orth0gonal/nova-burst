import type { MapDef } from "./types";

/**
 * Bright arena: a crystal docking ring on the day side of a young star.
 * Same space concept as Orion, but sunlit — pale hull plating, pastel ice
 * asteroids and a dawn-colored sky around a blazing sun.
 */
export const SOLARIS_DOCK: MapDef = {
  id: "solaris-dock",
  name: "솔라리스 정박지",
  description: "젊은 항성 바로 옆, 햇빛이 쏟아지는 크리스탈 정박지. 중앙을 얼음 소행성 고리가 감싼다.",
  en: { name: "Solaris Dock", description: "A sunlit crystal dock beside a young star, ringed by icy asteroids." },
  layout: [
    "###############",
    "#S..??...??..S#",
    "#.#?#?#?#?#?#.#",
    "#.??x?...?x??.#",
    "#?#?#.#?#.#?#?#",
    "#??.?x???x?.??#",
    "#.#?#?#.#?#?#.#",
    "#??.?x???x?.??#",
    "#?#?#.#?#.#?#?#",
    "#.??x?...?x??.#",
    "#.#?#?#?#?#?#.#",
    "#S..??...??..S#",
    "###############",
  ],
  softBlockChance: 0.72,
  itemDropChance: 0.45,
  theme: {
    floorA: 0xf3f1ff,
    floorB: 0xe3e6fb,
    gridLine: 0x9aa6ff,
    hull: 0xfdfbff,
    hullTrim: 0xffb836,
    asteroid: 0x9c8ae6,
    nebula: [0xffb3de, 0x8fd8ff, 0xfff0a8],
    asteroidGlow: 0xff7ac8,
    hullMetalness: 0.25,
    atmosphere: {
      skyTop: 0xff9ccf,
      skyBottom: 0x1a2266,
      fog: 0x8f8fd8,
      fogDensity: 0.0012,
      hemiSky: 0xfff4e0,
      hemiGround: 0x9a8fd8,
      hemiIntensity: 1.15,
      keyColor: 0xfff1d6,
      keyIntensity: 2.1,
      rimColors: [0xffa8d8, 0x8fe3ff],
      rimIntensity: 8,
      bloomStrength: 0.4,
      bloomThreshold: 0.97,
      starOpacity: 0.7,
      nebulaOpacity: 0.06,
      planet: { color: 0x8fd0ff, emissive: 0x2a5a9a, ring: 0xfff2b0 },
      sun: 0xfff1b8,
    },
  },
  // D-major, sunny and bouncy: I - V - vi - IV.
  music: {
    bpm: 118,
    rootMidi: 50,
    scale: [0, 2, 4, 5, 7, 9, 11],
    progression: [0, 4, 5, 3],
    arpPattern: [0, 2, 4, 2, 5, 4, 2, 4, 0, 2, 4, 5, 4, 2, 3, 2],
    padWave: "triangle",
    arpWave: "square",
    brightness: 2600,
    groove: "driving",
    sparkle: 0.12,
  },
};
