import { toMicro, type Micro } from "@/payment/money";

/** Item identifiers. */
export type ItemId =
  | "nova-shard"
  | "flare-core"
  | "comet-boots"
  | "supernova-core"
  | "warp-drive"
  | "quantum-pin"
  | "graviton-shield"
  | "pulse-boots"
  | "usdc-coin";

/** Static definition of an item that can drop in the arena or be bought in the shop. */
export interface ItemDef {
  readonly id: ItemId;
  readonly name: string;
  readonly description: string;
  /** Emoji shown on the field badge, shop button and HUD (same icon = same stat). */
  readonly icon: string;
  /** Very short effect label, e.g. "별 +1". */
  readonly effect: string;
  readonly color: number;
  /** Price in stablecoin micro-units when bought mid-match. */
  readonly price: Micro;
  /** Relative weight when an asteroid drops an item (0 = never drops). */
  readonly dropWeight: number;
  /** Whether it appears in the micropayment shop. */
  readonly inShop: boolean;
  /** Stablecoin paid from the treasury to whoever picks it up (coin drops). */
  readonly reward?: Micro;
  /** English text overrides (see `loc()` in `@/i18n`). */
  readonly en?: Partial<Pick<ItemDef, "name" | "description" | "effect">>;
}

export const ITEMS: readonly ItemDef[] = [
  {
    id: "nova-shard",
    name: "별 주머니",
    description: "동시에 놓을 수 있는 별 개수 +1",
    icon: "⭐",
    effect: "별 +1",
    en: { name: "Star Pouch", description: "Hold one more star at a time", effect: "Stars +1" },
    color: 0xffe066,
    price: toMicro(0.1),
    dropWeight: 30,
    inShop: true,
  },
  {
    id: "flare-core",
    name: "화력 코어",
    description: "별 폭발 줄기 길이 +1칸",
    icon: "💥",
    effect: "줄기 +1",
    en: { name: "Flare Core", description: "Burst range +1 tile", effect: "Range +1" },
    color: 0xff6b3d,
    price: toMicro(0.1),
    dropWeight: 30,
    inShop: true,
  },
  {
    id: "comet-boots",
    name: "스피드 부스터",
    description: "이동 속도 +0.4",
    icon: "👟",
    effect: "속도 +",
    en: { name: "Speed Booster", description: "Move speed +0.4", effect: "Speed +" },
    color: 0x5cf2c2,
    price: toMicro(0.1),
    dropWeight: 25,
    inShop: true,
  },
  {
    id: "supernova-core",
    name: "슈퍼노바 코어",
    description: "별 폭발 줄기 길이를 최대치로",
    icon: "🔥",
    effect: "줄기 MAX",
    en: { name: "Supernova Core", description: "Burst range to maximum", effect: "Range MAX" },
    color: 0xff3d7f,
    price: toMicro(0.5),
    dropWeight: 4,
    inShop: true,
  },
  {
    id: "warp-drive",
    name: "워프 드라이브",
    description: "이동 속도를 최대치로",
    icon: "⚡",
    effect: "속도 MAX",
    en: { name: "Warp Drive", description: "Move speed to maximum", effect: "Speed MAX" },
    color: 0x9d7bff,
    price: toMicro(0.5),
    dropWeight: 4,
    inShop: false,
  },
  {
    id: "quantum-pin",
    name: "탈출 핀",
    description: "버블에 갇혔을 때 F키로 탈출 (갇힌 상태에서 사면 즉시 사용)",
    icon: "📌",
    effect: "버블 탈출",
    en: { name: "Escape Pin", description: "Press F to escape a bubble (bought while trapped: used at once)", effect: "Escape" },
    color: 0x7df9ff,
    price: toMicro(0.25),
    dropWeight: 6,
    inShop: true,
  },
  {
    id: "graviton-shield",
    name: "방어 실드",
    description: "별 폭발을 1번 막아줌",
    icon: "🛡️",
    effect: "1회 방어",
    en: { name: "Shield", description: "Blocks one star burst", effect: "Block ×1" },
    color: 0x6ea8ff,
    price: toMicro(0.3),
    dropWeight: 5,
    inShop: true,
  },
  {
    id: "pulse-boots",
    name: "킥 부츠",
    description: "놓인 별을 걸어서 밀면 미끄러져 날아감",
    icon: "🦶",
    effect: "별 차기",
    en: { name: "Kick Boots", description: "Walk into a placed star to kick it sliding", effect: "Kick stars" },
    color: 0xc4ff5c,
    price: toMicro(0.2),
    dropWeight: 6,
    inShop: true,
  },
  {
    id: "usdc-coin",
    name: "USDC 코인",
    description: "먹으면 트레저리 보상 풀에서 지갑으로 0.05 USDC 즉시 입금",
    icon: "💵",
    effect: "+0.05 USDC",
    en: { name: "USDC Coin", description: "Pays 0.05 USDC from the treasury reward pool to your wallet", effect: "+0.05 USDC" },
    color: 0x2fa8ff,
    price: 0,
    dropWeight: 14,
    inShop: false,
    reward: toMicro(0.05),
  },
];

export const SHOP_ITEMS: readonly ItemDef[] = ITEMS.filter(i => i.inShop);

/** Look up an item definition by id. */
export function getItem(id: ItemId): ItemDef {
  const def = ITEMS.find(i => i.id === id);
  if (!def) {
    throw new Error(`Unknown item: ${id}`);
  }
  return def;
}

/** Quantum pins a player can hold at once. */
export const MAX_PINS = 3;
/** Speed added by a single comet booster. */
export const SPEED_STEP = 0.4;
