import { describe, expect, it } from "vitest";

import { BotBrain, computeDanger } from "@/game/ai";
import { createRng } from "@/game/rng";
import { GameSim } from "@/game/sim";
import { STAR_FUSE_SECONDS, TILE_ASTEROID, type PlayerInput } from "@/game/types";
import { ORION_STATION } from "@/maps/orion-station";
import { MAPS } from "@/maps/registry";
import type { MapDef } from "@/maps/types";

const idle: PlayerInput = { dx: 0, dy: 0, placeStar: false, usePin: false };

const OPEN_MAP: MapDef = {
  ...ORION_STATION,
  id: "test-open",
  layout: ["#######", "#S...S#", "#.....#", "#..x..#", "#######"],
  itemDropChance: 0,
};

function run(sim: GameSim, seconds: number, inputs: Map<string, PlayerInput> = new Map()): void {
  const dt = 1 / 60;
  for (let t = 0; t < seconds; t += dt) {
    sim.step(dt, inputs);
  }
}

describe("GameSim", () => {
  const players = [
    { id: "a", name: "A", characterId: "lumi" as const, isBot: false },
    { id: "b", name: "B", characterId: "zippo" as const, isBot: false },
  ];

  it("loads the default map with spawns and character stats", () => {
    const sim = new GameSim({ map: ORION_STATION, players, seed: 1 });
    expect(sim.width).toBe(15);
    expect(sim.height).toBe(13);
    expect([sim.players[0].x, sim.players[0].y]).toEqual([1, 1]);
    expect(sim.players[1].speed).toBe(4.2);
  });

  it("explodes a star after its fuse, destroys asteroids and traps players in range", () => {
    const sim = new GameSim({ map: OPEN_MAP, players, seed: 1 });
    const a = sim.players[0];
    a.x = 3;
    a.y = 2;
    sim.step(1 / 60, new Map([["a", { ...idle, placeStar: true }]]));
    expect(sim.stars).toHaveLength(1);
    run(sim, STAR_FUSE_SECONDS + 0.1);
    expect(sim.stars).toHaveLength(0);
    expect(sim.tileAt(3, 3)).not.toBe(TILE_ASTEROID);
    expect(a.status).toBe("trapped");
  });

  it("knocks out a trapped player when an opponent touches the bubble and declares a winner", () => {
    const sim = new GameSim({ map: OPEN_MAP, players, seed: 1 });
    const [a, b] = sim.players;
    a.status = "trapped";
    a.trappedTimer = 4;
    b.x = a.x + 0.5;
    b.y = a.y;
    sim.step(1 / 60, new Map());
    expect(a.status).toBe("out");
    expect(sim.over).toBe(true);
    expect(sim.winnerId).toBe("b");
  });

  it("frees a trapped player instantly when a pin is bought mid-trap", () => {
    const sim = new GameSim({ map: OPEN_MAP, players, seed: 1 });
    const a = sim.players[0];
    a.status = "trapped";
    a.trappedTimer = 3;
    sim.grantItem("a", "quantum-pin", "shop");
    expect(a.status).toBe("alive");
    expect(a.pins).toBe(0);
  });

  it("shield absorbs one blast", () => {
    const sim = new GameSim({ map: OPEN_MAP, players, seed: 1 });
    const a = sim.players[0];
    sim.grantItem("a", "graviton-shield", "shop");
    sim.step(1 / 60, new Map([["a", { ...idle, placeStar: true }]]));
    run(sim, STAR_FUSE_SECONDS + 0.1);
    expect(a.status).toBe("alive");
    expect(a.shield).toBe(false);
  });

  it("caps stat upgrades at the character maximum", () => {
    const sim = new GameSim({ map: OPEN_MAP, players, seed: 1 });
    for (let i = 0; i < 20; i++) {
      sim.grantItem("a", "flare-core", "shop");
      sim.grantItem("a", "comet-boots", "shop");
    }
    expect(sim.players[0].range).toBe(6);
    expect(sim.players[0].speed).toBe(5.6);
  });

  it("grants a coin pickup event without changing stats", () => {
    const sim = new GameSim({ map: OPEN_MAP, players, seed: 1 });
    const before = { ...sim.players[0] };
    expect(sim.grantItem("a", "usdc-coin", "field")).toBe(true);
    expect(sim.drainEvents()).toContainEqual({ type: "item-granted", playerId: "a", itemId: "usdc-coin", source: "field" });
    expect(sim.players[0].range).toBe(before.range);
    expect(sim.players[0].maxStars).toBe(before.maxStars);
  });

  it("ends in a draw when time runs out", () => {
    const sim = new GameSim({ map: OPEN_MAP, players, seed: 1, timeLimit: 0.5 });
    run(sim, 0.6);
    expect(sim.over).toBe(true);
    expect(sim.winnerId).toBeUndefined();
  });

  it("blocks walking through hull blocks", () => {
    const sim = new GameSim({ map: OPEN_MAP, players, seed: 1 });
    run(sim, 1, new Map([["a", { ...idle, dy: -1 }]]));
    expect(sim.players[0].y).toBe(1);
  });
});

describe("BotBrain", () => {
  it("flees from its own star instead of standing in the blast", () => {
    const sim = new GameSim({
      map: OPEN_MAP,
      players: [
        { id: "bot", name: "Bot", characterId: "zippo", isBot: true },
        { id: "dummy", name: "D", characterId: "lumi", isBot: false },
      ],
      seed: 3,
    });
    const bot = sim.players[0];
    bot.x = 3;
    bot.y = 2;
    sim.step(1 / 60, new Map([["bot", { ...idle, placeStar: true }]]));
    const brain = new BotBrain("bot", "hard", createRng(1));
    const dt = 1 / 60;
    for (let t = 0; t < STAR_FUSE_SECONDS + 0.3; t += dt) {
      sim.step(dt, new Map([["bot", { ...brain.think(sim, dt), placeStar: false }]]));
    }
    expect(bot.status).toBe("alive");
  });

  it("computes danger including chain reactions", () => {
    const sim = new GameSim({ map: OPEN_MAP, players: [{ id: "a", name: "A", characterId: "vexa", isBot: false }, { id: "b", name: "B", characterId: "lumi", isBot: false }], seed: 1 });
    sim.stars.push({ id: 1, ownerId: "a", x: 1, y: 2, fuse: 0.5, range: 2, slideX: 0, slideY: 0, slideT: 0 });
    sim.stars.push({ id: 2, ownerId: "a", x: 3, y: 2, fuse: 2.5, range: 2, slideX: 0, slideY: 0, slideT: 0 });
    const danger = computeDanger(sim);
    // Star 2 is caught by star 1 so its blast (reaching x=5) happens at 0.5s.
    expect(danger[sim.idx(5, 2)]).toBeCloseTo(0.5);
  });

  it("plays full bot-vs-bot matches to completion without errors", () => {
    for (const difficulty of ["easy", "medium", "hard"] as const) {
      const sim = new GameSim({
        map: ORION_STATION,
        players: [
          { id: "b1", name: "1", characterId: "lumi", isBot: true },
          { id: "b2", name: "2", characterId: "zippo", isBot: true },
          { id: "b3", name: "3", characterId: "gorbo", isBot: true },
          { id: "b4", name: "4", characterId: "nebby", isBot: true },
        ],
        seed: 42,
      });
      const rng = createRng(7);
      const brains = sim.players.map(p => new BotBrain(p.id, difficulty, rng));
      const dt = 1 / 60;
      let exploded = 0;
      while (!sim.over) {
        const inputs = new Map(brains.map(b => [b.playerId, b.think(sim, dt)]));
        sim.step(dt, inputs);
        exploded += sim.drainEvents().filter(e => e.type === "star-exploded").length;
      }
      expect(exploded).toBeGreaterThan(5);
    }
  });

  it("every registered map loads 4 spawns and finishes a bot match", () => {
    for (const map of MAPS) {
      const sim = new GameSim({
        map,
        players: (["lumi", "zippo", "vexa", "nebby"] as const).map((c, i) => ({
          id: `b${i}`,
          name: `${i}`,
          characterId: c,
          isBot: true,
        })),
        seed: 9,
      });
      const brains = sim.players.map(p => new BotBrain(p.id, "hard", createRng(3)));
      while (!sim.over) {
        sim.step(1 / 60, new Map(brains.map(b => [b.playerId, b.think(sim, 1 / 60)])));
      }
      expect(sim.elapsed).toBeGreaterThan(5);
    }
  });
});
