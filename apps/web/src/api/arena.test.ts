// What: HEX-ARENA-SPEC's web calls (api/arena.ts): each route's method, path and body through client.ts's request.
// Why: the real half has no other check before the browser.
// How to tell it works: `npm test -w apps/web`. What makes it stale: an arena route changing (apps/api tabletop/routes.ts).
import { describe, expect, it } from "vitest";
import { httpArena } from "./arena";

describe("httpArena", () => {
  it("sends each call to the API's arena routes", async () => {
    const calls: unknown[][] = [];
    const a = httpArena((async (...x: unknown[]) => { calls.push(x); return {}; }) as never);
    await a.takeSeat("7KQ2M9AB", { characterName: "Mara", hero: "knight" });
    await a.updateMySeat("7KQ2M9AB", { hero: "wizard" });
    await a.getArena("7KQ2M9AB");
    await a.startArena("7KQ2M9AB");
    await a.startArena("7KQ2M9AB", { map: "cairn-field" });
    await a.startArena("7KQ2M9AB", { map: "last-stop", npcs: ["cleric", "auto"] }); // 2026-12-10: NPC heroes
    await a.startArena("7KQ2M9AB", { npcs: [] });
    await a.startArena("7KQ2M9AB", { boss: false }); // 2026-12-17: the fight without the map's boss
    await a.arenaMove("7KQ2M9AB", { to: { q: 1, r: 3 }, expectTurn: 4 });
    await a.arenaAct("7KQ2M9AB", { action: "attack", target: 2, expectTurn: 4 });
    await a.endArena("7KQ2M9AB");
    expect(calls).toEqual([
      ["POST", "/tables/7KQ2M9AB/seats", { characterName: "Mara", hero: "knight" }],
      ["PATCH", "/tables/7KQ2M9AB/seats/me", { hero: "wizard" }],
      ["GET", "/tables/7KQ2M9AB/arena"],
      ["POST", "/tables/7KQ2M9AB/arena", {}],
      ["POST", "/tables/7KQ2M9AB/arena", { map: "cairn-field" }],
      ["POST", "/tables/7KQ2M9AB/arena", { map: "last-stop", npcs: ["cleric", "auto"] }],
      ["POST", "/tables/7KQ2M9AB/arena", { npcs: [] }],
      ["POST", "/tables/7KQ2M9AB/arena", { boss: false }],
      ["POST", "/tables/7KQ2M9AB/arena/move", { to: { q: 1, r: 3 }, expectTurn: 4 }],
      ["POST", "/tables/7KQ2M9AB/arena/act", { action: "attack", target: 2, expectTurn: 4 }],
      ["POST", "/tables/7KQ2M9AB/arena/end", {}],
    ]);
  });
});
