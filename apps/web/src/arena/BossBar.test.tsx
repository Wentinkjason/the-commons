// @vitest-environment jsdom
// What: the arena boss in the page (2026-12-17, card #8): the boss bar's words and numbers (HP, the phase pips, the
// round of view.roundLimit, its effects, its marks), the MOVE cue only for my own hero in a mark; the FLAT map's layers
// (each pending mark's hexes as danger, a lane's stop apart, my lit moves into a mark `lit-danger` and out of it
// `lit-safe`, each with its words for a screen reader, no landing drawn under reduced motion); USE first in the action
// bar when legal.use is there (and the action `use` sent); START's BOSS switch, on by default and sent as `boss`.
// How to tell it works: `npx vitest run src/arena/BossBar.test.tsx` (from apps/web).
// What makes it stale: ArenaPanel's action bar, HexMap's boss hook, the engine lane's legal.use.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { hexKey, offsetToAxial, type ArenaActRequest, type ArenaStartRequest, type Room, type TableView } from "@commons/shared";

const calls = vi.hoisted(() => ({ start: [] as unknown[], act: [] as unknown[] }));
vi.mock("../model/rules", () => ({ webgl2Available: () => false }));
let tableNow: TableView;
vi.mock("../api/client", () => ({
  api: {
    startArena: async (_t: string, req: ArenaStartRequest) => { calls.start.push(req); return tableNow; },
    arenaAct: async (_t: string, req: ArenaActRequest) => { calls.act.push(req); return tableNow; },
  },
}));
const { ArenaPanel } = await import("./ArenaPanel");
const { BossBar } = await import("./BossBar");
const { HexMap } = await import("./HexMap");
const { bossFlat } = await import("./BossLayer");
const { FIXTURE_ME, fixtureByKey, fixtureLegal, fixtureView, PLAYS, playViews } = await import("./boss-fixtures");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); calls.start.length = 0; calls.act.length = 0; });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const render = (el: JSX.Element) => act(() => root.render(el));
const fx = (k: string) => { const f = fixtureByKey(k)!; const v = fixtureView(f); return { f, v, legal: fixtureLegal(f, v) }; };
const room = { id: "r1", name: "T", myRole: "owner" } as unknown as Room;
const tableOf = (v?: ReturnType<typeof fixtureView>, hero = "knight") => ({
  id: "t1", roomId: "r1", name: "T", visibility: "private", createdAt: "x", status: "open", order: [], round: 0, rev: 1, lastPlayedAt: "x",
  seats: [{ member: { type: "user", id: FIXTURE_ME }, characterName: "Mara", seatedAt: "x", hero }], ...(v ? { arena: v } : {}),
}) as unknown as TableView;

describe("the boss bar", () => {
  it("name, HP of max with the pips, the phases, the round of the clock it brought, its effects and the MOVE cue", () => {
    const { v, legal } = fx("cairnking-p1");
    render(<BossBar view={v} me={0} legal={legal!} />);
    const bar = host.querySelector("[data-boss-bar]")!;
    expect(bar.getAttribute("aria-label")).toBe("The Cairn-King: 26 of 30 HP");
    expect(bar.textContent).toContain("THE CAIRN-KING");
    expect(host.querySelector("[data-round]")?.textContent).toBe("ROUND 11/30");
    expect([...host.querySelectorAll("[data-pip]")].map((p) => (p as HTMLElement).style.left)).toEqual([`${(19 / 30) * 100}%`, `${(9 / 30) * 100}%`]);
    expect(host.querySelector(".boss-phases")?.textContent).toBe("Phase 2 at 19 HPPhase 3 at 9 HP");
    expect(host.querySelector('[data-effect="cracked"]')?.textContent).toMatch(/CRACKED.*its armour is down/); // ARENA_EFFECTS' words
    const cue = host.querySelector("[data-move-cue]")!;
    expect(cue.getAttribute("role")).toBe("alert");
    expect(cue.textContent).toMatch(/MOVE: THIS LANDS ON ITS NEXT TURN.*Cairnfall: 4 damage/);
    // The cue spells out the mark it covers: it isn't listed again.
    expect(host.querySelectorAll("[data-boss-mark]")).toHaveLength(0);
  });

  it("someone else in the mark: no cue, the mark listed with its damage and (opened) how to dodge, 44 px", () => {
    const { v } = fx("cairnking-p1");
    render(<BossBar view={v} me={2} />);
    expect(host.querySelector("[data-move-cue]")).toBeNull();
    const row = host.querySelector('[data-boss-mark="cairnfall"]')!;
    expect(row.querySelector("summary")?.textContent).toMatch(/CAIRNFALL.*4 damage, lands on its next turn/);
    expect(row.querySelector("details p")?.textContent).toMatch(/Dodge: Step off the lane/);
  });

  it("waiting: its name and when it comes, no HP", () => {
    render(<BossBar view={fx("cairnking-waiting").v} me={0} />);
    expect(host.querySelector("[data-boss-status]")?.getAttribute("data-boss-status")).toBe("waiting");
    expect(host.textContent).toContain("Comes when the last monster falls");
    expect(host.querySelector('[role="meter"]')).toBeNull();
  });

  it("no boss: nothing", () => {
    render(<BossBar view={{ ...fx("cairnking-p1").v, boss: undefined }} />);
    expect(host.innerHTML).toBe("");
  });
});

describe("the FLAT map's boss layers", () => {
  it("each danger hex drawn, the stop apart; my lit moves into the mark lit-danger, out of it lit-safe, in words too", () => {
    const { v, legal } = fx("cairnking-p1");
    render(<HexMap arena={v} legal={legal!} boss={bossFlat({ view: v, legal: legal!, me: 0, reduced: false })} />);
    expect(host.querySelectorAll(".boss-mark.mark-hit")).toHaveLength(7);
    expect(host.querySelector(".mark-stop")?.getAttribute("data-hex")).toBe(hexKey(offsetToAxial(8, 3)));
    const into = host.querySelector(`.lit[data-hex="${hexKey(offsetToAxial(2, 3))}"]`)!;
    expect(into.getAttribute("class")).toContain("lit-danger");
    expect(into.getAttribute("aria-label")).toMatch(/inside Cairnfall: it lands on its next turn$/);
    const out = host.querySelector(".lit.lit-safe")!;
    expect(out.getAttribute("aria-label")).toMatch(/, out of the danger$/);
    expect(host.querySelector("[data-alarm]")?.getAttribute("data-alarm")).toBe("0");
    // The layers take no taps: a lit hex under them is still the button.
    expect(host.querySelector(".boss-under")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("a landing is drawn in its special's look, and never under reduced motion", () => {
    const p = PLAYS.find((x) => x.key === "corvin-land")!;
    const { to } = playViews(p);
    const land = { kind: "stage" as const, n: 99, unit: 10, beat: "land" as const, boss: "corvin" as const, special: "shelffire", hexes: [offsetToAxial(7, 3), offsetToAxial(7, 4)] };
    render(<HexMap arena={to} boss={bossFlat({ view: to, reduced: false, landing: land })} />);
    expect(host.querySelector("[data-landing]")?.getAttribute("data-landing")).toBe("fire");
    render(<HexMap arena={to} boss={bossFlat({ view: to, reduced: true, landing: land })} />);
    expect(host.querySelector("[data-landing]")).toBeNull();
  });

  it("no boss: HexMap draws as before (no layers)", () => {
    const { v } = fx("cairnking-p1");
    render(<HexMap arena={{ ...v, boss: undefined }} boss={bossFlat({ view: { ...v, boss: undefined }, reduced: false })} />);
    expect(host.querySelector("[data-boss-layer]")).toBeNull();
  });
});

describe("the arena pane", () => {
  it("USE first in the action bar with the engine's label, and it sends the action `use`", async () => {
    const { f, v } = fx("bellfounder-p1");
    tableNow = tableOf(v);
    render(<ArenaPanel room={room} table={tableNow} take={() => undefined} reload={async () => undefined} meId={FIXTURE_ME} members={[]} options={(a) => fixtureLegal(f, a)} />);
    const first = host.querySelector(".arena-actions button")!;
    expect(first.getAttribute("data-act")).toBe("use");
    expect(first.textContent).toBe("USE: DAMP THE TOLL");
    await act(async () => { (first as HTMLButtonElement).click(); });
    expect(calls.act).toEqual([{ action: "use", expectTurn: v.turn!.number }]);
    // The bar is there, under the strip, above the board.
    const order = [...host.querySelectorAll("[data-strip], [data-boss-bar], .arena-board")].map((e) => e.className.split(" ")[0]);
    expect(order).toEqual(["arena-strip", "boss-bar", "arena-board"]);
  });

  it("no prop under me: no USE", () => {
    const { f, v } = fx("bellfounder-p2");
    tableNow = tableOf(v);
    render(<ArenaPanel room={room} table={tableNow} take={() => undefined} reload={async () => undefined} meId={FIXTURE_ME} members={[]} options={(a) => fixtureLegal(f, a)} />);
    expect(host.querySelector('[data-act="use"]')).toBeNull();
  });

  it("START: BOSS beside the map picker, on by default, naming the map's boss; START sends boss: true, or false when off", async () => {
    tableNow = tableOf(undefined);
    render(<ArenaPanel room={room} table={tableNow} take={() => undefined} reload={async () => undefined} meId={FIXTURE_ME} members={[]} />);
    const sw = host.querySelector("[data-boss-switch]") as HTMLButtonElement;
    expect(sw.getAttribute("aria-pressed")).toBe("true");
    expect(sw.textContent).toBe("BOSS: ON");
    expect(sw.closest(".boss-switch")?.textContent).toContain("The Undertow comes when the last monster falls.");
    expect(sw.closest(".boss-switch")?.nextElementSibling?.className).toContain("map-cards"); // beside (just over) the picker
    await act(async () => { (host.querySelector("[data-start]") as HTMLButtonElement).click(); });
    expect(calls.start.at(-1)).toMatchObject({ map: "flooded-hall", boss: true });
    await act(async () => { sw.click(); });
    expect(sw.textContent).toBe("BOSS: OFF");
    expect(sw.closest(".boss-switch")?.textContent).toContain("No boss");
    await act(async () => { (host.querySelector("[data-start]") as HTMLButtonElement).click(); });
    expect(calls.start.at(-1)).toMatchObject({ boss: false });
  });
});
