// What: the tour's module store (tour-store.ts): the pages' ready marks, the drawer HomePage lends (taken back on
// unmount, a later lender wins), the tours this tab ended (and SHOW ME AROUND AGAIN clearing them), every change telling
// its readers; and the browser checks' switch.
// How to tell it works: `npm test -w apps/web -- tour-store`.
// What makes it stale: a fourth tour's page, or the drawers leaving HomePage.
import { describe, expect, it } from "vitest";
import { createTourStore, toursSwitchedOff, type DrawerName } from "./tour-store";

describe("the tour store", () => {
  it("ready marks: home, the room on screen (with whether it is a DM), My agents; each change tells its readers", () => {
    const s = createTourStore();
    let told = 0;
    const off = s.subscribe(() => { told++; });
    expect(s.ready()).toEqual({ home: false, agents: false });
    s.homeReady(true);
    s.homeReady(true); // the same: nobody told
    s.roomReady({ id: "r1", dm: false });
    s.agentsReady(true);
    expect(s.ready()).toEqual({ home: true, room: { id: "r1", dm: false }, agents: true });
    expect(told).toBe(3);
    s.roomReady(null);
    expect(s.ready().room).toBeUndefined();
    off();
    s.homeReady(false);
    expect(told).toBe(4);
  });

  it("the drawer HomePage lends: read, set, taken back on unmount (a later lender wins)", () => {
    const s = createTourStore();
    expect(s.hasDrawers()).toBe(false);
    expect(s.drawer()).toBeNull();
    s.setDrawer("rooms"); // no lender: nothing happens
    let a: DrawerName | null = null;
    const back = s.lendDrawer((d) => { a = d; }, () => a);
    s.setDrawer("rooms");
    expect(a).toBe("rooms");
    expect(s.drawer()).toBe("rooms");
    let b: DrawerName | null = "members";
    const backB = s.lendDrawer((d) => { b = d; }, () => b);
    back(); // the first lender's unmount after the second mounted takes nothing away
    expect(s.drawer()).toBe("members");
    backB();
    expect(s.hasDrawers()).toBe(false);
  });

  it("the tours this tab ended, and clearing them (SHOW ME AROUND AGAIN); the version moves each time", () => {
    const s = createTourStore();
    const v0 = s.version();
    s.endInTab(["home", "room"]);
    expect([...s.endedHere()]).toEqual(["home", "room"]);
    expect(s.version()).toBeGreaterThan(v0);
    s.clearEnded();
    expect(s.endedHere().size).toBe(0);
  });

  it("the switch: only window.__COMMONS_NO_TOURS__ === true turns the tours off", () => {
    expect(toursSwitchedOff({ __COMMONS_NO_TOURS__: true })).toBe(true);
    expect(toursSwitchedOff({ __COMMONS_NO_TOURS__: "true" })).toBe(false);
    expect(toursSwitchedOff({})).toBe(false);
    expect(toursSwitchedOff(undefined)).toBe(false);
  });
});
