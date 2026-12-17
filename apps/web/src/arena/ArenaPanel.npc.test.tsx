// @vitest-environment jsdom
// What: NPC heroes on the web (2026-12-10, the owner: "choose a party of NPCs to play with you"): the START seat picker
// (one select an empty hero seat beside the seated heroes, up to five; the class list from the classes themselves; FILL
// a balanced party; CLEAR; START sends `npcs`; the last arena's NPCs picked to start with, a newcomer taking one's seat),
// the NPC seats on AT THE TABLE for someone who can't start (tagged NPC, TAKE THIS SEAT picks that class), and the NPC
// label everywhere a unit is named (arena-model unitLabel: the strip, the units, the unit card, the summary).
// How to tell it works: `npm test -w apps/web`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  ARENA_HEROES, arenaView, npcHeroes, npcRole, startArena, type ArenaStartRequest, type HeroKind, type Room, type TableView,
} from "@commons/shared";
import { fillNpcSeats, npcSeats, npcsToSend, summaryOf, turnStrip, unitCard, unitLabel } from "./arena-model";

const calls = vi.hoisted(() => ({ start: [] as unknown[] }));
vi.mock("../model/rules", () => ({ webgl2Available: () => false }));
let tableNow: TableView;
vi.mock("../api/client", () => ({ api: { startArena: async (_tid: string, req: ArenaStartRequest) => { calls.start.push(req); return tableNow; } } }));
const { ArenaPanel } = await import("./ArenaPanel");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} };

const ME = "u1";
const BO = "u2";
const seat = (id: string, name: string, hero?: HeroKind) => ({ member: { type: "user" as const, id }, characterName: name, seatedAt: "2026-12-10T00:00:00Z", ...(hero ? { hero } : {}) });

function table(seats: ReturnType<typeof seat>[], lastNpcs?: HeroKind[], lastSeated: ReturnType<typeof seat>[] = seats): TableView {
  const t = {
    id: "t1", roomId: "r1", name: "Table", visibility: "private", createdAt: "2026-12-10T00:00:00Z", status: "playing",
    seats, order: [], round: 0, rev: 1, lastPlayedAt: "2026-12-10T00:00:00Z",
  } as unknown as TableView;
  if (lastNpcs) {
    const s = startArena([...lastSeated.map((x) => ({ kind: x.hero!, name: x.characterName, member: x.member })), ...npcHeroes(lastNpcs)], (n) => 7 % n);
    s.status = "won";
    s.reason = "cleared";
    t.arena = arenaView(s, { id: "a1", turnNumber: 9, startedBy: { type: "user", id: ME }, startedAt: "2026-12-10T00:00:00Z", finishedAt: "2026-12-10T00:10:00Z" });
  }
  return t;
}

describe("the picker's rules (arena-model)", () => {
  it("one NPC seat an empty hero seat beside the seated heroes, five in all; my draft, else the last arena's NPCs", () => {
    expect(npcSeats(table([seat(ME, "Mara", "knight")]), undefined)).toEqual(["", "", "", ""]);
    expect(npcSeats(table([seat(ME, "Mara", "knight"), seat(BO, "Bo")]), undefined)).toHaveLength(4); // Bo has no hero: not a hero seat
    expect(npcSeats(table([seat(ME, "Mara", "knight")], ["cleric", "wizard"]), undefined)).toEqual(["cleric", "wizard", "", ""]);
    expect(npcSeats(table([seat(ME, "Mara", "knight")], ["cleric"]), ["rogue", ""])).toEqual(["rogue", "", "", ""]);
    // Bo sat down as the cleric since: he takes the cleric NPC's seat.
    const t = table([seat(ME, "Mara", "knight"), seat(BO, "Bo", "cleric")], ["cleric", "wizard"], [seat(ME, "Mara", "knight")]);
    expect(npcSeats(t, undefined)).toEqual(["wizard", "", ""]);
    expect(npcsToSend(["", "rogue", "", "cleric"])).toEqual(["rogue", "cleric"]);
  });

  it("FILL fills the empty seats for a balanced party and keeps the picked ones", () => {
    const t = table([seat(ME, "Mara", "knight")]);
    const got = fillNpcSeats(t, ["", "ranger", "", ""], (n) => 0);
    expect(got[1]).toBe("ranger");
    expect(got.every(Boolean)).toBe(true);
    expect(got.map((k) => npcRole(k as HeroKind))).toContain("healer");
  });

  it("an NPC reads \"NPC <Class>\" wherever a unit is named: the label, the strip, the unit card, the summary", () => {
    const s = startArena([{ kind: "knight", name: "Mara", member: { type: "user", id: ME } }, ...npcHeroes(["cleric"])], (n) => 7 % n);
    const v = arenaView(s, { id: "a1", turnNumber: 1, startedBy: { type: "user", id: ME }, startedAt: "x" });
    const player = () => "Jason";
    expect(unitLabel(v, 1, player)).toBe("NPC Cleric");
    expect(unitLabel(v, 0, player)).toBe("Mara (Jason)");
    expect(unitCard(v, 1, player)!.name).toBe("NPC Cleric");
    expect(summaryOf(v, player).heroes.map((h) => h.label)).toEqual(["Mara (Jason)", "NPC Cleric"]);
    const strip = turnStrip({ ...v, turn: { unit: 1, number: 1, moved: false } }, player);
    expect(strip).toContain("NOW: NPC Cleric");
  });
});

let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => {
  calls.start = [];
  localStorage.clear();
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

async function mount(t: TableView, role = "member") {
  tableNow = t;
  const room = { id: "r1", name: "Room", myRole: role } as unknown as Room;
  await act(async () => { root!.render(<ArenaPanel room={room} table={t} take={() => {}} reload={async () => {}} meId={ME} members={[]} />); });
}
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const click = async (el: HTMLElement | null) => { await act(async () => { el!.click(); }); };

describe("the START seat picker", () => {
  it("solo: four empty NPC seats, each a select of every class (from the class list), labelled NPC; START sends none", async () => {
    await mount(table([seat(ME, "Mara", "knight")]));
    const rows = $$("[data-npc-pick]");
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.querySelector("label")!.textContent)).toEqual(["Seat 2 NPC", "Seat 3 NPC", "Seat 4 NPC", "Seat 5 NPC"]);
    const options = [...rows[0].querySelectorAll("option")].map((o) => o.value);
    expect(options).toEqual(["", ...ARENA_HEROES]);
    await click($("[data-start]"));
    expect(calls.start).toEqual([{ map: "flooded-hall", npcs: [], boss: true }]); // 2026-12-17: START sends the BOSS switch too (on by default)
  });

  it("FILL picks a balanced party in every seat; the button counts them; START sends them; CLEAR empties", async () => {
    await mount(table([seat(ME, "Mara", "knight")]));
    await click($("[data-npc-fill]"));
    const picked = $$("[data-npc-pick] select").map((s) => (s as HTMLSelectElement).value);
    expect(picked.every(Boolean)).toBe(true);
    expect(picked.map((k) => npcRole(k as HeroKind))).toContain("healer");
    expect($("[data-npc-count]")!.textContent).toContain("with 4 NPCs");
    expect(($("[data-npc-fill]") as HTMLButtonElement).disabled).toBe(true); // nothing left to fill
    await click($("[data-start]"));
    expect(calls.start).toEqual([{ map: "flooded-hall", npcs: picked, boss: true }]); // 2026-12-17: START sends the BOSS switch too (on by default)
    await click($("[data-npc-clear]"));
    expect($$("[data-npc-pick] select").map((s) => (s as HTMLSelectElement).value)).toEqual(["", "", "", ""]);
  });

  it("a class picked by hand in one seat (a change event), sent alone", async () => {
    await mount(table([seat(ME, "Mara", "knight")]));
    const sel = $$("[data-npc-pick] select")[1] as HTMLSelectElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
      setter.call(sel, "cleric");
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click($("[data-start]"));
    expect(calls.start).toEqual([{ map: "flooded-hall", npcs: ["cleric"], boss: true }]); // 2026-12-17: START sends the BOSS switch too (on by default)
  });

  it("PLAY AGAIN starts from the last arena's NPCs", async () => {
    await mount(table([seat(ME, "Mara", "knight")], ["cleric", "rogue"]));
    expect($$("[data-npc-pick] select").map((s) => (s as HTMLSelectElement).value)).toEqual(["cleric", "rogue", "", ""]);
    await click($("[data-start]"));
    expect(calls.start).toEqual([{ map: "flooded-hall", npcs: ["cleric", "rogue"], boss: true }]); // 2026-12-17: START sends the BOSS switch too (on by default)
  });

  it("five heroes seated: no room for NPCs, said so", async () => {
    const five = [seat(ME, "Mara", "knight"), ...["u2", "u3", "u4", "u5"].map((id, i) => seat(id, `P${i}`, "rogue"))];
    await mount(table(five));
    expect($$("[data-npc-pick]")).toHaveLength(0);
    expect($("[data-npcs]")!.textContent).toContain("no room for NPCs");
  });
});

describe("the NPC seats for someone who can't start", () => {
  it("on AT THE TABLE, tagged NPC; TAKE THIS SEAT picks that class's card for me to sit as", async () => {
    // I'm not seated and not the owner: I can't start; Bo is seated; the last arena had a cleric and a wizard NPC.
    await mount(table([seat(BO, "Bo", "knight")], ["cleric", "wizard"]));
    expect($("[data-npcs]")).toBeNull();
    const rows = $$("[data-npc-seat]");
    expect(rows.map((r) => r.dataset.npcSeat)).toEqual(["cleric", "wizard"]);
    expect(rows[0].textContent).toContain("NPC");
    expect(rows[0].textContent).toContain("Cleric");
    await click(rows[1].querySelector("[data-take-npc]"));
    expect($('[data-hero="wizard"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement?.id).toBe("arena-name");
  });
});
