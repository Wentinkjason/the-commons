// What: a boss fight's animations as data (arena/boss-anim.ts, through arena-anim.ts eventsFromLog), from the plays in
// boss-fixtures.ts (one view, then the next with the log entries between): an event from each new entry and none
// guessed; the rise is a stage beat and then the board's own raise (the boss not drawn before it); a landing carries
// its special, its hexes and its lane's way; a mark's roll on a hero is a splash (the boss never lunges across the
// board); a charge and a shove walk a straight line; a crash, a phase and the fall; the fall kept past the backlog;
// each landing's look by its special (an unknown key: its boss's element); the voxels at mid-beat, under the board's
// caps; reduced motion near instant; a harm's HP held back until it plays.
// How to tell it works: `npx vitest run src/arena/boss-anim.test.ts` (from apps/web).
// What makes it stale: the engine lane's entries differing from the fixtures' (then these follow the recorded games).
import { describe, expect, it } from "vitest";
import { HEX_DIRECTIONS, hexKey, offsetToAxial } from "@commons/shared";
import { REDUCED_MS, drawnState, durationOf, eventsFromLog, type AnimEvent } from "./arena-anim";
import { BELL_HEX, STAGE_MS, hexLine, landingColour, landingStyle, stageFocus, stageVoxels, type StageEvent } from "./boss-anim";
import { PLAYS, playViews } from "./boss-fixtures";

/** The events a play's second view adds, as ArenaBoard hands them to the board. */
function played(key: string): AnimEvent[] {
  const p = PLAYS.find((x) => x.key === key)!;
  const { from, to } = playViews(p);
  return eventsFromLog(to.log, from.log[from.log.length - 1].n, to.units, to.map);
}
const stages = (ev: AnimEvent[]) => ev.filter((e): e is StageEvent => e.kind === "stage");

describe("events from the boss's log entries", () => {
  it("the rise: a stage beat at the anchor with its line, then the raise of the boss unit; the ring's shove a straight walk", () => {
    const ev = played("cairnking-rise");
    expect(ev.map((e) => e.kind)).toEqual(["stage", "raise", "walk"]);
    const rise = ev[0] as StageEvent;
    expect(rise).toMatchObject({ beat: "rise", boss: "cairnking", at: offsetToAxial(8, 4), unit: 10, text: "Stone grinds on stone. The cairn stands up." });
    expect(ev[1]).toMatchObject({ kind: "raise", unit: 10, by: 10, at: offsetToAxial(8, 4) });
    expect(ev[2]).toMatchObject({ kind: "walk", unit: 0, how: "shove", path: [offsetToAxial(7, 4), offsetToAxial(6, 4)] });
    // Before the raise plays, the risen boss isn't drawn; while it plays, it is (arena3d lifts it out of the floor).
    const units = playViews(PLAYS.find((p) => p.key === "cairnking-rise")!).to.units;
    expect(drawnState(units, { event: ev[0], t: 0.5 }, ev.slice(1)).units[10].out).toBe(true);
    expect(drawnState(units, { event: ev[1], t: 0.5 }, ev.slice(2)).units[10].out).toBe(false);
  });

  it("a landing: its special, its hexes, its lane's way and who it hit; the roll on Wren a splash, never the boss's lunge", () => {
    const ev = played("cairnking-land");
    const land = stages(ev).find((e) => e.beat === "land")!;
    expect(land).toMatchObject({ special: "cairnfall", boss: "cairnking", dir: 0, hit: [1] });
    expect(land.hexes!.map(hexKey)).toEqual([1, 2, 3, 4, 5, 6, 7].map((c) => hexKey(offsetToAxial(c, 3))));
    const roll = ev.find((e) => (e.kind === "shot" || e.kind === "melee") && e.target === 1)!;
    expect(roll.kind).toBe("shot");
    expect("look" in roll && roll.look.style).toBe("splash");
    expect(ev.at(-1)).toMatchObject({ kind: "walk", unit: 1, how: "shove" });
    // The order the server wrote: Pip's own walk, the landing, the roll, the shove.
    expect(ev.map((e) => (e.kind === "stage" ? `stage:${e.beat}` : e.kind))).toEqual(["walk", "stage:land", "shot", "walk"]);
  });

  it("the charge runs his whole line at once and he crashes: a crash beat on him with its HP, the daze in words", () => {
    const ev = played("cairnking-crash");
    const charge = ev.find((e) => e.kind === "walk" && e.how === "charge");
    expect(charge && charge.kind === "walk" && charge.path.map(hexKey)).toEqual([5, 6, 7, 8, 9].map((c) => hexKey(offsetToAxial(c, 5))));
    expect(stages(ev).find((e) => e.beat === "crash")).toMatchObject({ target: 10, amount: 2, hp: 15, special: "crash" });
    expect(stages(ev).find((e) => e.beat === "say")?.text).toMatch(/dazed/);
    expect(stages(ev).find((e) => e.beat === "land")).toMatchObject({ special: "charge", crash: true });
  });

  it("a phase: its number and its line", () => {
    expect(stages(played("cairnking-phase"))).toEqual([expect.objectContaining({ beat: "phase", phase: 2, text: "The Cairn-King roars. The field shakes." })]);
  });

  it("the fall: the last blow, the boss down and its line all kept past the backlog", () => {
    const ev = played("cairnking-fall");
    expect(ev.map((e) => e.kind)).toEqual(["melee", "down", "stage"]);
    expect(ev.every((e) => e.keep)).toBe(true);
    expect(ev[2]).toMatchObject({ beat: "fall", text: expect.stringMatching(/stone by stone/) });
  });

  it("a burn on a hero holds back its HP until it plays", () => {
    const ev = played("corvin-land");
    const burn = stages(ev).find((e) => e.beat === "harm")!;
    expect(burn).toMatchObject({ target: 1, special: "burning", amount: 3, hp: 6 });
    const units = playViews(PLAYS.find((p) => p.key === "corvin-land")!).to.units;
    const i = ev.indexOf(burn);
    expect(drawnState(units, { event: burn, t: 0.1 }, ev.slice(i + 1)).units[1].hp).toBe(9);
    expect(drawnState(units, { event: burn, t: 0.6 }, ev.slice(i + 1)).units[1].hp).toBe(6);
  });
});

describe("the looks", () => {
  it("each special lands in its own look; a key nobody named takes its boss's element", () => {
    expect(["cairnfall", "twinfall", "charge", "tide", "lanterntide", "pull", "ticket", "lownote", "swing", "shelffire", "crossdraft"].map((k) => landingStyle(undefined, k)))
      .toEqual(["stone", "stone", "rush", "surge", "surge", "drag", "lamp", "bell", "fan", "fire", "fire"]);
    expect(landingStyle("conductor", "brakes")).toBe("lamp");
    expect(landingStyle("undertow", undefined)).toBe("surge");
    // The headlamp by its phase: amber, hot orange, then white.
    expect(new Set([landingColour("lamp", "ticket"), landingColour("lamp", "platform"), landingColour("lamp", "finalcall")]).size).toBe(3);
  });

  it("every play's beats draw voxels at mid-beat, under the board's caps (500 solid, 1200 glow)", () => {
    const f = (q: number, r: number): [number, number, number] => [q * 19, 0, r * 16];
    for (const p of PLAYS) {
      for (const e of stages(played(p.key))) {
        if (e.beat === "say") continue;
        const v = stageVoxels(e, 0.5, {
          floors: (e.hexes ?? []).map((h) => f(h.q, h.r)), hex: 19, at: e.at ? f(e.at.q, e.at.r) : f(BELL_HEX.q, BELL_HEX.r),
          chest: [0, 12, 0], bossFloor: [0, 0, 0], target: [10, 12, 10],
        });
        expect(v.length, `${p.key} ${e.beat}`).toBeGreaterThan(0);
        expect(v.filter((x) => !x.glow).length, `${p.key} ${e.beat} solid`).toBeLessThanOrEqual(500);
        expect(v.filter((x) => x.glow).length, `${p.key} ${e.beat} glow`).toBeLessThanOrEqual(1200);
      }
    }
  });

  it("the camera leans in on a rise, a phase and a landing's middle; never on words alone", () => {
    const ev = stages(played("cairnking-land"));
    const land = ev.find((e) => e.beat === "land")!;
    expect(stageFocus(land, [])).toMatchObject({ center: land.hexes![3] });
    expect(stageFocus({ kind: "stage", n: 1, unit: -1, beat: "say", text: "x" }, [])).toBeUndefined();
    expect(stageFocus(stages(played("cairnking-rise"))[0], [])?.center).toEqual(offsetToAxial(8, 4));
  });

  it("reduced motion: every beat near instant; a boss's words take no time on the board", () => {
    const e = stages(played("cairnking-phase"))[0];
    expect(durationOf(e, true)).toBe(REDUCED_MS);
    expect(durationOf(e, false)).toBe(STAGE_MS.phase);
    expect(durationOf({ kind: "stage", n: 1, unit: 1, beat: "say", text: "x" }, false)).toBe(0);
  });

  it("a forced move's line is straight, hex by hex", () => {
    const a = offsetToAxial(5, 5), b = offsetToAxial(9, 5);
    const line = hexLine(a, b);
    expect(line).toHaveLength(5);
    for (let i = 1; i < line.length; i++) expect(HEX_DIRECTIONS.some((d) => d.q === line[i].q - line[i - 1].q && d.r === line[i].r - line[i - 1].r)).toBe(true);
  });
});
