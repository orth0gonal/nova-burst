import { CHARACTERS, type CharacterDef, type CharacterId } from "@/config/characters";
import { ITEMS } from "@/config/items";
import type { Difficulty } from "@/game/ai";
import type { MatchConfig, PlayMode } from "@/game/match";
import { ENABLE_LOCAL_2P } from "@/config/features";
import { getLang, loc, tr, type Lang } from "@/i18n";
import { DEFAULT_MAP_ID, MAPS } from "@/maps/registry";
import { formatAmount, toMicro } from "@/payment/money";
import { ChainWallets } from "@/payment/chain-wallets";
import type { Wallets } from "@/payment/types";
import { HUMAN_WALLETS } from "@/payment/wallet-store";

import { cssColor, h } from "./dom";
import { getPortraits } from "./portraits";
import { walletPanel, type RailMode } from "./wallet-panel";

const STAKES = [0, 0.5, 1, 2, 5].map(toMicro);
const DIFFICULTIES: ReadonlyArray<{ id: Difficulty; label: string; hint: () => string }> = [
  {
    id: "easy",
    label: "Easy",
    hint: () => tr("느린 반응, 실수 잦음, 아이템 거의 안 삼", "Slow reactions, frequent mistakes, rarely buys items"),
  },
  {
    id: "medium",
    label: "Medium",
    hint: () => tr("적당히 공격적, 갇히면 50% 확률로 핀 구매", "Moderately aggressive, buys a pin 50% of the time when trapped"),
  },
  {
    id: "hard",
    label: "Hard",
    hint: () => tr("즉각 반응, 적극 사냥, 업그레이드·핀 적극 구매", "Instant reactions, hunts actively, buys upgrades and pins"),
  },
];

/** Title screen. */
export function titleScreen(
  store: Wallets,
  actions: {
    onMode: (mode: PlayMode) => void;
    onRules: () => void;
    refresh: () => void;
    onRailMode: (mode: RailMode) => void;
    onLang: (lang: Lang) => void;
  },
): HTMLElement {
  const langButton = (lang: Lang, label: string): HTMLElement =>
    h("button", { class: getLang() === lang ? "selected" : "", onclick: () => actions.onLang(lang) }, label);
  return h(
    "div",
    { class: "screen" },
    h("h1", { class: "logo" }, "NOVA BURST"),
    h("p", { class: "tagline" }, tr(
        "우주 정거장에서 별을 터뜨려라 — 스테이블코인 마이크로페이먼트 아레나",
        "Burst stars on a space station — a stablecoin micropayment arena",
      )),
    h(
      "div",
      { class: "menu" },
      h("button", { class: "primary", onclick: () => actions.onMode("single") }, tr("싱글 플레이 · vs AI 에이전트", "Single player · vs AI agents")),
      ENABLE_LOCAL_2P &&
        h("button", { onclick: () => actions.onMode("multi") }, tr("멀티 플레이 · 로컬 2P", "Multiplayer · local 2P")),
      h("button", { onclick: actions.onRules }, tr("게임 규칙 & 정산 방식", "Rules & settlement")),
    ),
    walletPanel(store, { onChange: actions.refresh, onRailMode: actions.onRailMode }),
    h("div", { class: "row lang-toggle" }, langButton("ko", "한국어"), langButton("en", "English")),
  );
}

/** Rules page explaining controls, items and settlement. */
export function rulesScreen(onBack: () => void): HTMLElement {
  const items = ITEMS.map(loc).map(i =>
    h(
      "div",
      { class: "row", style: { gap: "8px" } },
      h("span", { style: { fontSize: "18px", width: "24px", textAlign: "center" } }, i.icon),
      h("b", { style: { color: cssColor(i.color), minWidth: "92px" } }, i.name),
      h("span", { style: { fontWeight: "700", minWidth: "70px" } }, i.effect),
      h("span", { class: "note" }, `${i.description} · ${i.inShop ? formatAmount(i.price) : tr("필드 드롭 전용 (구매 불가)", "field drop only (not for sale)")}`),
    ),
  );
  return h(
    "div",
    { class: "screen scroll" },
    h(
      "div",
      { class: "setup" },
      h("h2", {}, tr("게임 규칙", "Rules")),
      h(
        "div",
        { class: "grid-2" },
        h(
          "div",
          { class: "panel rules" },
          h("h3", {}, tr("기본", "Basics")),
          h(
            "div",
            {
              html: tr(
                `별(폭탄)을 놓으면 약 2.6초 뒤 <b>십자 모양 별줄기</b>로 폭발합니다.<br>
별줄기에 맞으면 <b>정지장 버블</b>에 갇히고, 4초 안에 탈출하지 못하거나
상대가 버블을 건드리면 탈락합니다. 마지막까지 남은 1명이 승리합니다.<br>
3분이 지나면 무승부입니다. 소행성은 부서지며 아이템을 떨어뜨립니다.`,
                `A placed star bursts after about 2.6 s into a <b>cross-shaped star stream</b>.<br>
A hit traps you in a <b>stasis bubble</b>; if you don't escape within 4 s, or a rival
touches the bubble, you're out. The last one standing wins.<br>
After 3 minutes the match is a draw. Asteroids break and drop items.`,
              ),
            },
          ),
          h("h3", { style: { marginTop: "14px" } }, tr("조작", "Controls")),
          h(
            "div",
            {
              html: tr(
                `<b>이동</b> <code>방향키</code>(WASD도 가능) · 별 <code>Space</code>/<code>Enter</code> · 핀 <code>F</code> · 상점 <code>1~7</code><br>
${ENABLE_LOCAL_2P ? "" : "<!--"}<b>멀티 P1</b> 이동 <code>WASD</code> · 별 <code>Space</code> · 핀 <code>F</code> · 상점 <code>1~7</code> 또는 <code>Q</code>(선택) <code>E</code>(구매)<br>
<b>P2</b> 이동 <code>방향키</code> · 별 <code>Enter</code> · 핀 <code>오른쪽 Shift</code> · 상점 <code>Numpad 1~7</code> 또는 <code>.</code>(선택) <code>/</code>(구매)<br>
${ENABLE_LOCAL_2P ? "" : "-->"}<code>Esc</code> 일시정지. 상점 버튼은 마우스로도 클릭할 수 있습니다.`,
                `<b>Move</b> <code>Arrows</code> (WASD too) · star <code>Space</code>/<code>Enter</code> · pin <code>F</code> · shop <code>1–7</code><br>
${ENABLE_LOCAL_2P ? "" : "<!--"}<b>Multi P1</b> move <code>WASD</code> · star <code>Space</code> · pin <code>F</code> · shop <code>1–7</code> or <code>Q</code> (select) <code>E</code> (buy)<br>
<b>P2</b> move <code>Arrows</code> · star <code>Enter</code> · pin <code>Right Shift</code> · shop <code>Numpad 1–7</code> or <code>.</code> (select) <code>/</code> (buy)<br>
${ENABLE_LOCAL_2P ? "" : "-->"}<code>Esc</code> pauses. Shop buttons can also be clicked.`,
              ),
            },
          ),
        ),
        h(
          "div",
          { class: "panel rules" },
          h("h3", {}, tr("마이크로페이먼트 & 정산 (a2a)", "Micropayments & settlement (A2A)")),
          h(
            "div",
            {
              html: tr(
                `모든 참가자(사람·AI 에이전트)는 각자 지갑을 갖고 매치 시작 시 <b>기본 판돈</b>을 에스크로에 예치합니다.<br>
경기 중 상점 아이템은 <b>스테이블코인 마이크로페이먼트</b>로 즉시 결제되어 트레저리로 차감됩니다. AI 에이전트도 스스로 판단해 결제합니다.`,
                `Every participant (human or AI agent) has its own wallet and deposits the <b>base stake</b> into escrow when the match starts.<br>
Shop items are paid instantly mid-match with <b>stablecoin micropayments</b> to the treasury. AI agents decide and pay on their own.`,
              ),
            },
          ),
          h(
            "div",
            { class: "formula", style: { margin: "10px 0" } },
            tr("승자 수령 = 판돈 합계 + 2 × (전원 아이템 사용액 합계)", "Winner receives = total stakes + 2 × (everyone's total item spend)"),
          ),
          h(
            "div",
            {
              html: tr(
                `추가금(2 × 아이템 사용액)은 <b>패자들이 균등 분담</b>해 지갑에서 승자에게 직접 송금합니다.
잔액이 모자라면 낼 수 있는 만큼만 내고 부족분이 기록됩니다.<br>
무승부(시간 초과·동시 탈락·중도 종료)는 판돈을 환불하고 추가금이 없습니다.<br>
<span class="note">모의 레일은 오프라인 장부로, 온체인 · HSP 모드는 테스트넷 USDC로 같은 규칙을 정산합니다.</span>`,
                `The bonus (2 × item spend) is <b>split equally among the losers</b> and paid from their wallets straight to the winner.
A loser short on funds pays what it can and the shortfall is recorded.<br>
A draw (time-out, simultaneous knock-out, or quitting) refunds the stakes with no bonus.<br>
<span class="note">The mock rail settles on an offline ledger; On-chain · HSP mode settles the same rule in testnet USDC.</span>`,
              ),
            },
          ),
        ),
      ),
      h("div", { class: "panel rules" }, h("h3", {}, tr("아이템", "Items")), ...items),
      h("div", { class: "row" }, h("button", { onclick: onBack }, tr("← 돌아가기", "← Back"))),
    ),
  );
}

function statBar(label: string, base: number, max: number, scale: number, color: string): HTMLElement {
  return h(
    "div",
    { class: "stat" },
    h("span", {}, label),
    h(
      "div",
      { class: "bar", style: { "--c": color } },
      h("i", { class: "max", style: { width: `${(max / scale) * 100}%` } }),
      h("i", { class: "base", style: { width: `${(base / scale) * 100}%` } }),
    ),
  );
}

function characterCard(
  source: CharacterDef,
  selected: boolean,
  takenBy: string | undefined,
  onPick: () => void,
): HTMLElement {
  const def = loc(source);
  const color = cssColor(def.color);
  const card = h(
    "button",
    { class: selected ? "char-card selected" : "char-card", onclick: onPick },
    h("img", { src: getPortraits().get(def.id), alt: def.name }),
    h("div", { class: "name", style: { color } }, def.name),
    h("div", { class: "title" }, def.title),
    statBar(tr("별", "Stars"), def.base.stars, def.max.stars, 8, color),
    statBar(tr("줄기", "Range"), def.base.range, def.max.range, 8, color),
    statBar(tr("속도", "Speed"), def.base.speed, def.max.speed, 6.4, color),
    h("div", { class: "desc" }, def.description),
    takenBy ? h("div", { class: "taken" }, takenBy) : null,
  );
  card.style.setProperty("--c", color);
  return card;
}

interface SetupState {
  humans: CharacterId[];
  editing: number;
  difficulty: Difficulty;
  botCount: number;
  mapId: string;
  stake: number;
}

/** Last choices per mode, so redraws and rematches keep the selection. */
const lastSetup: Partial<Record<PlayMode, SetupState>> = {};

/** Match setup screen: characters, difficulty, bots, map and stake. */
export function setupScreen(
  mode: PlayMode,
  store: Wallets,
  actions: {
    onStart: (config: MatchConfig) => void;
    onBack: () => void;
    /** Preview a map's sky and music while choosing. */
    onMapPreview: (mapId: string) => void;
  },
): HTMLElement {
  const humanCount = mode === "single" ? 1 : 2;
  const state: SetupState = lastSetup[mode] ?? {
    humans: mode === "single" ? ["lumi"] : ["lumi", "vexa"],
    editing: 0,
    difficulty: "medium",
    botCount: mode === "single" ? 3 : 0,
    mapId: DEFAULT_MAP_ID,
    stake: toMicro(1),
  };
  state.editing = 0;
  lastSetup[mode] = state;
  const root = h("div", { class: "screen scroll" });

  const render = (): void => {
    const takenLabel = (id: CharacterId): string | undefined => {
      const seats = state.humans.map((c, i) => (c === id ? `P${i + 1}` : "")).filter(Boolean);
      return seats.length ? `${tr("선택", "Picked")}: ${seats.join(", ")}` : undefined;
    };
    const seatTabs =
      humanCount > 1
        ? h(
            "div",
            { class: "row" },
            ...state.humans.map((_, i) =>
              h(
                "button",
                {
                  class: state.editing === i ? "selected" : "",
                  onclick: () => {
                    state.editing = i;
                    render();
                  },
                },
                tr(`P${i + 1} 캐릭터 고르기`, `Pick P${i + 1}`),
              ),
            ),
          )
        : null;
    const chars = h(
      "div",
      { class: "char-grid" },
      ...CHARACTERS.map(def =>
        characterCard(def, state.humans[state.editing] === def.id, takenLabel(def.id), () => {
          state.humans[state.editing] = def.id;
          if (humanCount > 1 && state.editing === 0) {
            state.editing = 1;
          }
          render();
        }),
      ),
    );

    const maxBots = mode === "single" ? 3 : 2;
    const minBots = mode === "single" ? 1 : 0;
    const botButtons = Array.from({ length: maxBots - minBots + 1 }, (_, k) => minBots + k).map(n =>
      h(
        "button",
        {
          class: state.botCount === n ? "selected" : "",
          onclick: () => {
            state.botCount = n;
            render();
          },
        },
        tr(`${n}명`, String(n)),
      ),
    );
    const showDifficulty = state.botCount > 0;
    const diffButtons = DIFFICULTIES.map(d =>
      h(
        "button",
        {
          class: state.difficulty === d.id ? "selected" : "",
          title: d.hint(),
          onclick: () => {
            state.difficulty = d.id;
            render();
          },
        },
        d.label,
      ),
    );
    const stakeButtons = STAKES.map(s =>
      h(
        "button",
        {
          class: state.stake === s ? "selected" : "",
          onclick: () => {
            state.stake = s;
            render();
          },
        },
        s === 0 ? tr("무료", "Free") : formatAmount(s),
      ),
    );
    const mapSelect = h(
      "select",
      {
        style: {
          background: "#141846",
          color: "inherit",
          border: "1px solid var(--line)",
          borderRadius: "10px",
          padding: "10px",
          font: "inherit",
          width: "100%",
        },
        onchange: (e: Event) => {
          state.mapId = (e.target as HTMLSelectElement).value;
          actions.onMapPreview(state.mapId);
        },
      },
      ...MAPS.map(loc).map(m => h("option", { value: m.id, selected: m.id === state.mapId }, `${m.name} — ${m.description}`)),
    );

    const seats = state.humans.map((_, i) => HUMAN_WALLETS[i]);
    const unconnected =
      store instanceof ChainWallets ? seats.filter(w => !store.walletOf(w.id)).map(w => w.label) : [];
    const chainRail = store instanceof ChainWallets && store.rail.mandatesEnabled ? store.rail : undefined;
    const noMandate = chainRail
      ? seats.filter(w => !unconnected.includes(w.label) && chainRail.mandateRemaining(w.id) <= 0).map(w => w.label)
      : [];
    const lacking = seats
      .filter(w => !unconnected.includes(w.label) && !noMandate.includes(w.label) && store.balanceOf(w.id) < state.stake)
      .map(w => w.label);
    const blocked = unconnected.length > 0 || noMandate.length > 0 || lacking.length > 0;

    root.replaceChildren(
      h(
        "div",
        { class: "setup" },
        h("h2", {}, mode === "single" ? tr("싱글 플레이 설정", "Single player setup") : tr("로컬 멀티플레이 설정", "Local multiplayer setup")),
        h("div", { class: "panel" }, h("h3", {}, tr("캐릭터", "Character")), seatTabs, seatTabs && h("div", { style: { height: "10px" } }), chars),
        h(
          "div",
          { class: "grid-2" },
          h(
            "div",
            { class: "panel" },
            h("h3", {}, mode === "single" ? tr("AI 에이전트 수", "AI agents") : tr("AI 에이전트 추가 (선택)", "Add AI agents (optional)")),
            h("div", { class: "row" }, ...botButtons),
            showDifficulty && h("h3", { style: { marginTop: "14px" } }, tr("AI 난이도", "AI difficulty")),
            showDifficulty && h("div", { class: "row" }, ...diffButtons),
            showDifficulty &&
              h("div", { class: "note", style: { marginTop: "6px" } }, DIFFICULTIES.find(d => d.id === state.difficulty)?.hint()),
            h("h3", { style: { marginTop: "14px" } }, tr("맵", "Map")),
            mapSelect,
          ),
          h(
            "div",
            { class: "panel" },
            h("h3", {}, tr("기본 판돈 (1인당, 에스크로 예치)", "Base stake (per player, held in escrow)")),
            h("div", { class: "row" }, ...stakeButtons),
            h(
              "div",
              { class: "formula", style: { marginTop: "12px" } },
              tr(
                "승자 = 판돈 합계 + 2 × 아이템 사용액 합계 (추가금은 패자 분담)",
                "Winner = total stakes + 2 × total item spend (bonus paid by the losers)",
              ),
            ),
            unconnected.length > 0 &&
              h(
                "div",
                { class: "note", style: { color: "var(--bad)", marginTop: "8px" } },
                tr(
                  `${unconnected.join(", ")} 지갑 미연결 — 우상단 Connect Wallet로 OKX 지갑을 연결하세요.`,
                  `${unconnected.join(", ")}: no wallet — connect OKX with Connect Wallet (top right).`,
                ),
              ),
            noMandate.length > 0 &&
              h(
                "div",
                { class: "note", style: { color: "var(--bad)", marginTop: "8px" } },
                tr(
                  `${noMandate.join(", ")} 지출 위임 필요 — 우상단에서 1회 서명하면 경기 중 팝업 없이 결제됩니다.`,
                  `${noMandate.join(", ")}: sign a spending mandate (top right) once — then no pop-ups mid-match.`,
                ),
              ),
            lacking.length > 0 &&
              h("div", { class: "note", style: { color: "var(--bad)", marginTop: "8px" } }, store instanceof ChainWallets
                  ? tr(
                      `${lacking.join(", ")} USDC 부족 — Circle 파우셋에서 Sepolia USDC를 받으세요.`,
                      `${lacking.join(", ")}: not enough USDC — get Sepolia USDC from the Circle faucet.`,
                    )
                  : tr(`${lacking.join(", ")} 잔액 부족 — 충전하세요.`, `${lacking.join(", ")}: not enough balance — top up first.`),),
            walletPanel(store, { onChange: render }),
          ),
        ),
        h(
          "div",
          { class: "row", style: { justifyContent: "space-between" } },
          h("button", { onclick: actions.onBack }, tr("← 메뉴", "← Menu")),
          h(
            "button",
            {
              class: "primary",
              disabled: blocked,
              onclick: () => actions.onStart(buildConfig(mode, state)),
            },
            tr("매치 시작 ▶", "Start match ▶"),
          ),
        ),
      ),
    );
  };
  render();
  return root;
}

function buildConfig(mode: PlayMode, state: SetupState): MatchConfig {
  const pool = CHARACTERS.map(c => c.id).filter(id => !state.humans.includes(id));
  const bots: CharacterId[] = [];
  for (let i = 0; i < state.botCount; i++) {
    const source = pool.length > 0 ? pool : CHARACTERS.map(c => c.id);
    const pick = source.splice(Math.floor(Math.random() * source.length), 1)[0] ?? "lumi";
    bots.push(pick);
  }
  return {
    mode,
    difficulty: state.difficulty,
    mapId: state.mapId,
    stake: state.stake,
    humans: state.humans.slice(),
    bots,
  };
}
