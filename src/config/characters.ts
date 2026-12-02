/**
 * Playable roster. All five characters are original designs made for this
 * game; their meshes are built procedurally in `src/render/character-mesh.ts`.
 */

/** Character identifiers. */
export type CharacterId = "lumi" | "zippo" | "gorbo" | "vexa" | "nebby";

/** Star capacity (how many stars at once), blast range in tiles, speed in tiles/s. */
export interface CharacterStats {
  readonly stars: number;
  readonly range: number;
  readonly speed: number;
}

/** Static definition of a playable character. */
export interface CharacterDef {
  readonly id: CharacterId;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** Primary color (hex) used for the mesh, the HUD and the character's stars. */
  readonly color: number;
  readonly accent: number;
  readonly base: CharacterStats;
  readonly max: CharacterStats;
  /** English text overrides (see `loc()` in `@/i18n`). */
  readonly en?: Partial<Pick<CharacterDef, "title" | "description">>;
}

export const CHARACTERS: readonly CharacterDef[] = [
  {
    id: "lumi",
    name: "Lumi",
    title: "별빛 항해사",
    description: "균형 잡힌 별 요정 파일럿. 무난하게 모든 상황에 대응한다.",
    en: { title: "Starlight Navigator", description: "A balanced star-sprite pilot. Handles any situation." },
    color: 0xffd84a,
    accent: 0xfff6c8,
    base: { stars: 1, range: 2, speed: 3.4 },
    max: { stars: 6, range: 6, speed: 5.6 },
  },
  {
    id: "zippo",
    name: "Zippo",
    title: "궤도 택배 로봇",
    description: "가장 빠른 발. 대신 별줄기가 짧아 근접전에 강하다.",
    en: { title: "Orbital Courier Bot", description: "Fastest feet, short bursts — strong up close." },
    color: 0x3fe0ff,
    accent: 0xd8faff,
    base: { stars: 1, range: 1, speed: 4.2 },
    max: { stars: 5, range: 5, speed: 6.4 },
  },
  {
    id: "gorbo",
    name: "Gorbo",
    title: "달 골렘",
    description: "느리지만 처음부터 별을 2개 들고 시작하는 묵직한 골렘.",
    en: { title: "Moon Golem", description: "Slow, but a heavy golem that starts with 2 stars." },
    color: 0xa58bff,
    accent: 0xe2d9ff,
    base: { stars: 2, range: 1, speed: 2.9 },
    max: { stars: 8, range: 6, speed: 5.0 },
  },
  {
    id: "vexa",
    name: "Vexa",
    title: "혜성 여우",
    description: "긴 별줄기를 쏘는 저격수. 별 개수는 적게 시작한다.",
    en: { title: "Comet Fox", description: "A sniper with long bursts. Starts with few stars." },
    color: 0xff8a3d,
    accent: 0xffe0c7,
    base: { stars: 1, range: 3, speed: 3.2 },
    max: { stars: 5, range: 8, speed: 5.4 },
  },
  {
    id: "nebby",
    name: "Nebby",
    title: "성운 해파리",
    description: "시작은 느리지만 성장 한계가 가장 높은 대기만성형.",
    en: { title: "Nebula Jellyfish", description: "Starts slow, but has the highest growth ceiling." },
    color: 0xff5fc8,
    accent: 0xffd6f1,
    base: { stars: 2, range: 2, speed: 3.0 },
    max: { stars: 7, range: 7, speed: 5.2 },
  },
];

/** Look up a character definition by id. */
export function getCharacter(id: CharacterId): CharacterDef {
  const def = CHARACTERS.find(c => c.id === id);
  if (!def) {
    throw new Error(`Unknown character: ${id}`);
  }
  return def;
}
