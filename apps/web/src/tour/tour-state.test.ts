// What: the first-time tour's pure rules (tour-state.ts): which page has which tour, when one may start (never under the
// load screen or a cutscene, a dialog, another tour, the checks' switch; never again once ended, here or on the server),
// the steps on the page (renumbered), what DONE and SKIP write, the keyboard (Escape, Tab held in the card past a
// disabled BACK), and where the light and the card go at 344, 390, 768 and 1440 px.
// How to tell it works: `npm test -w apps/web -- tour-state`.
// What makes it stale: the shell's drawer widths, a fourth tour, or the owner changing what SKIP ends.
import { describe, expect, it } from "vitest";
import type { Me } from "@commons/shared";
import {
  cardPlace, drawerFor, endPatch, inertWhile, keyAction, lightBox, overlaps, presentSteps, primaryWord, shouldStart, tourForPath,
  trapTab, worthShowing, type Box, type StartAsk,
} from "./tour-state";
import { SKIP_ENDS, TOURS } from "./tours";

const me = (tours: Me["tours"] = {}): Pick<Me, "id" | "tours"> => ({ id: "u1", tours });
const ask = (over: Partial<StartAsk> = {}): StartAsk => ({
  tour: "home", me: me(), loadGone: true, cutGone: true, ready: true, endedHere: new Set(), switchedOff: false, dialogOpen: false, open: false, ...over,
});

describe("tourForPath", () => {
  it("home on /, the room tour on a room's chat only, My agents on /agents", () => {
    expect(tourForPath("/")).toBe("home");
    expect(tourForPath("/r/abc")).toBe("room");
    expect(tourForPath("/r/abc/")).toBe("room");
    expect(tourForPath("/r/abc/board")).toBeUndefined();
    expect(tourForPath("/r/abc/docs")).toBeUndefined();
    expect(tourForPath("/agents")).toBe("agents");
    expect(tourForPath("/agents/connect")).toBeUndefined();
    for (const p of ["/signin", "/signup", "/profile", "/browse", "/workspace", "/invite/X", "/admin", "/admin/invites", "/u/1", "/tabletop/abc"]) {
      expect(tourForPath(p), p).toBeUndefined();
    }
  });
});

describe("shouldStart", () => {
  it("starts when everything is ready and the tour isn't ended", () => {
    expect(shouldStart(ask())).toBe(true);
  });
  it("never: under the load screen or a cutscene, before the page's data, over a dialog, beside another tour", () => {
    expect(shouldStart(ask({ loadGone: false }))).toBe(false);
    expect(shouldStart(ask({ cutGone: false }))).toBe(false);
    expect(shouldStart(ask({ ready: false }))).toBe(false);
    expect(shouldStart(ask({ dialogOpen: true }))).toBe(false);
    expect(shouldStart(ask({ open: true }))).toBe(false);
  });
  it("never: ended on any device (the server's flag), ended in this tab (a failed save), the checks' switch, nobody signed in", () => {
    expect(shouldStart(ask({ me: me({ home: { how: "done", at: "2026-12-05T10:00:00.000Z" } }) }))).toBe(false);
    expect(shouldStart(ask({ me: me({ home: { how: "skipped", at: "2026-12-05T10:00:00.000Z" } }) }))).toBe(false);
    expect(shouldStart(ask({ endedHere: new Set(["home"]) }))).toBe(false);
    expect(shouldStart(ask({ switchedOff: true }))).toBe(false);
    expect(shouldStart(ask({ me: undefined }))).toBe(false);
    expect(shouldStart(ask({ tour: undefined }))).toBe(false);
  });
  it("never once the person has pressed or typed on the page (card #41: it took the first click on + NEW AGENT)", () => {
    expect(shouldStart(ask({ tour: "agents", acted: true }))).toBe(false);
    expect(shouldStart(ask({ tour: "agents", acted: false }))).toBe(true);
  });
  it("one tour ended does not stop another (DONE ends only its own)", () => {
    expect(shouldStart(ask({ tour: "room", me: me({ home: { how: "done", at: "x" } }) }))).toBe(true);
    expect(shouldStart(ask({ tour: "room", endedHere: new Set(["home"]) }))).toBe(true);
  });
});

describe("presentSteps", () => {
  it("leaves out a step whose control isn't on the page and keeps the centred ones (renumbered by the caller)", () => {
    const shown = new Set(["room.title", "room.composer", "room.members", "room.options"]);
    const steps = presentSteps(TOURS.room, (m) => shown.has(m));
    expect(steps.map((s) => s.id)).toEqual(["title", "composer", "members", "menu"]);
    expect(steps[3].variant.mark).toBe("room.options");
    expect(worthShowing(steps)).toBe(true);
  });
  it("the owner gets ⚙, everyone else ⋯; a guest (no invite) and mock mode (no CHAT | BOARD) have fewer steps", () => {
    const owner = presentSteps(TOURS.room, (m) => m !== "room.options");
    expect(owner.find((s) => s.id === "menu")?.variant.mark).toBe("room.settings");
    expect(owner).toHaveLength(6);
    const guest = presentSteps(TOURS.room, (m) => !["room.invite", "room.settings"].includes(m));
    expect(guest.map((s) => s.id)).not.toContain("invite");
    expect(guest).toHaveLength(5);
  });
  it("home: with no rooms the centre's buttons are lit, with rooms the list's", () => {
    const empty = presentSteps(TOURS.home, () => true);
    expect(empty.find((s) => s.id === "rooms")?.variant.mark).toBe("home.rooms.empty");
    expect(empty.find((s) => s.id === "newroom")?.variant.mark).toBe("home.newroom.here");
    const withRooms = presentSteps(TOURS.home, (m) => !m.endsWith(".here") && m !== "home.rooms.empty");
    expect(withRooms.find((s) => s.id === "rooms")?.variant.mark).toBe("home.rooms");
    expect(withRooms.find((s) => s.id === "newroom")?.variant).toMatchObject({ mark: "home.newroom", drawer: "rooms" });
    expect(withRooms.find((s) => s.id === "browse")?.variant).toMatchObject({ mark: "home.browse", drawer: "rooms" });
  });
  it("nothing lit at all is not worth a tour", () => {
    expect(worthShowing(presentSteps(TOURS.home, () => false))).toBe(false);
    expect(worthShowing(presentSteps(TOURS.agents, () => false))).toBe(false);
  });
});

describe("endPatch: DONE ends its own tour, SKIP every tour in SKIP_ENDS", () => {
  it("as the owner decided: one SKIP ends all three", () => {
    expect([...SKIP_ENDS]).toEqual(["home", "room", "agents"]);
    expect(endPatch("room", "done")).toEqual({ room: "done" });
    expect(endPatch("room", "skipped")).toEqual({ room: "skipped", home: "skipped", agents: "skipped" });
  });
  it("with each tour asking on its own, a SKIP ends only its tour", () => {
    expect(endPatch("agents", "skipped", [])).toEqual({ agents: "skipped" });
  });
});

describe("the card's words and keys", () => {
  it("SHOW ME on a centred first step, NEXT between, DONE on the last", () => {
    expect(primaryWord(0, 12, true)).toBe("SHOW ME");
    expect(primaryWord(0, 6, false)).toBe("NEXT");
    expect(primaryWord(3, 6, false)).toBe("NEXT");
    expect(primaryWord(5, 6, false)).toBe("DONE");
    expect(primaryWord(0, 1, true)).toBe("DONE");
  });
  it("Escape skips; Tab and Shift+Tab are the card's; other keys are the page's", () => {
    expect(keyAction("Escape", false)).toBe("skip");
    expect(keyAction("Tab", false)).toBe("tab");
    expect(keyAction("Tab", true)).toBe("tab-back");
    expect(keyAction("Enter", false)).toBeNull();
    expect(keyAction("a", false)).toBeNull();
  });
  it("trapTab wraps both ways and steps past a disabled BACK (SKIP 0, BACK 1, NEXT 2)", () => {
    expect(trapTab(3, 2, false)).toBe(0);
    expect(trapTab(3, 0, true)).toBe(2);
    expect(trapTab(3, 0, false, [false, true, false])).toBe(2);
    expect(trapTab(3, 2, true, [false, true, false])).toBe(0);
    expect(trapTab(3, -1, false)).toBe(0);
    expect(trapTab(3, -1, true)).toBe(2);
    expect(trapTab(3, 1, false, [true, true, true])).toBe(-1);
  });
  it("the page is inert while a card shows, and only then", () => {
    expect(inertWhile(true)).toBe(true);
    expect(inertWhile(false)).toBe(false);
  });
});

describe("the light and the card", () => {
  const card = { width: 340, height: 190 };
  const at = (left: number, top: number, width: number, height: number): Box => ({ left, top, width, height });
  const view = (width: number, height: number) => ({ width, height });
  const cardBox = (p: ReturnType<typeof cardPlace>, h = card.height): Box => ({ left: p.left, top: p.top, width: p.width, height: h });
  const inside = (b: Box, v: { width: number; height: number }) => b.left >= 0 && b.top >= 0 && b.left + b.width <= v.width && b.top + b.height <= v.height;

  it("the light is the control plus 6 px, kept on the screen", () => {
    expect(lightBox(at(100, 100, 40, 40), view(1440, 900))).toEqual(at(94, 94, 52, 52));
    expect(lightBox(at(0, 0, 40, 40), view(390, 844))).toEqual(at(2, 2, 44, 44));
    expect(lightBox(at(300, 800, 100, 100), view(390, 844))).toEqual(at(294, 794, 94, 48));
  });

  it("nothing lit: the middle of the screen", () => {
    const p = cardPlace(null, view(1440, 900), card);
    expect(p.kind).toBe("centre");
    expect(p.left).toBe(550);
    const phone = cardPlace(null, view(344, 700), card);
    expect(phone.width).toBe(328);
    expect(inside(cardBox(phone), view(344, 700))).toBe(true);
  });

  for (const [w, h] of [[344, 700], [390, 844]] as const) {
    it(`a phone (${w} x ${h}): a sheet at the bottom for a control up top, at the top for one in the lower part, never over it`, () => {
      const v = view(w, h);
      const top = cardPlace(at(10, 10, 40, 40), v, card);
      expect(top.kind).toBe("sheet-bottom");
      expect(overlaps(cardBox(top), lightBox(at(10, 10, 40, 40), v))).toBe(false);
      const middle = cardPlace(at(10, h * 0.4, 200, 44), v, card);
      expect(middle.kind).toBe("sheet-bottom");
      expect(overlaps(cardBox(middle), lightBox(at(10, h * 0.4, 200, 44), v))).toBe(false);
      const low = cardPlace(at(10, h - 120, 300, 60), v, card); // the box you type in
      expect(low.kind).toBe("sheet-top");
      expect(overlaps(cardBox(low), lightBox(at(10, h - 120, 300, 60), v))).toBe(false);
      const foot = cardPlace(at(4, h - 56, 56, 52), v, card); // ME at the foot of the drawer's spine
      expect(foot.kind).toBe("sheet-top");
      for (const p of [top, middle, low, foot]) {
        expect(p.width).toBe(w - 16);
        expect(inside(cardBox(p), v)).toBe(true);
      }
    });
  }

  it("a phone: a control too tall for either side keeps its start in view (the sheet covers its end)", () => {
    const v = view(390, 844);
    expect(cardPlace(at(0, 100, 280, 700), v, card).kind).toBe("sheet-bottom"); // YOUR ROOMS with eight rooms
    expect(cardPlace(at(0, 0, 280, 844), v, card).kind).toBe("sheet-bottom"); // the members drawer
    expect(cardPlace(at(0, 500, 280, 700), v, card).kind).toBe("sheet-top");
  });

  for (const [w, h] of [[768, 1024], [1024, 768], [1440, 900]] as const) {
    it(`wider (${w} x ${h}): beside the control, inside the screen, not over it`, () => {
      const v = view(w, h);
      const cases: Box[] = [
        at(8, 120, 48, 48), // a space on the spine
        at(w - 52, 10, 40, 40), // the bell, top right
        at(300, 80, Math.min(700, w - 320), 260), // YOUR ROOMS
        at(300, h - 90, Math.min(700, w - 320), 70), // the box you type in
        at(w - 240, 60, 236, 400), // the member panel
      ];
      for (const c of cases) {
        const p = cardPlace(c, v, card);
        expect(inside(cardBox(p), v), JSON.stringify({ c, p })).toBe(true);
        expect(overlaps(cardBox(p), lightBox(c, v)), JSON.stringify({ c, p })).toBe(false);
      }
      expect(cardPlace(cases[0], v, card).kind).toBe("right");
      expect(cardPlace(cases[1], v, card).kind).toBe("below");
      expect(cardPlace(cases[3], v, card).kind).toBe("above");
    });
  }

  it("which drawer a step needs: the left one at 760 px and below, the members one at 1100 px and below", () => {
    const left = { title: "x", text: "y", mark: "spine.work", drawer: "rooms" as const };
    const right = { title: "x", text: "y", mark: "room.members", drawer: "members" as const };
    expect(drawerFor(left, 344)).toBe("rooms");
    expect(drawerFor(left, 760)).toBe("rooms");
    expect(drawerFor(left, 768)).toBeNull();
    expect(drawerFor(right, 1024)).toBe("members");
    expect(drawerFor(right, 1100)).toBe("members");
    expect(drawerFor(right, 1440)).toBeNull();
    expect(drawerFor({ title: "x", text: "y", mark: "bell" }, 344)).toBeNull();
  });
});
