// What: the cutscene rules (home/cutscene-rules.ts): when a move between pages shows a space's cutscene (a space
// change by a followed link only: never the first page, never under the load screen, never back/forward or a replaced
// address, never into Home or an unbuilt space, never within a space; Home counts as WORK; a space's room with its own
// picture, GAMES' chess room, shows its own when entered from outside it, its lobby included), how long it stays (the
// load gate with the cutscene's times: under two seconds when the page is ready (under one until 2026-12-05), held while it loads, a cap, the still
// under reduced motion held the same and cut with no fade), and the count of pages still loading.
// Why: the owner's cutscenes (TG 37039) must show exactly on a space change and never trap anyone behind a picture.
// How to tell it works: `npm test -w apps/web`. Stale when: a space goes live (the live cases below read the registry),
// the router's navigation types change, or the owner asks for back/forward to show it.
import { describe, expect, it } from "vitest";
import { SPACES, type Space } from "@commons/shared";
import { FADE_MS } from "./load-gate";
import { CUT_CAP_MS, CUT_MIN_MS, createCutGate, createLoadingCount, cutRoomOf, cutSpaceOf, cutsceneFor, type CutsceneAsk } from "./cutscene-rules";

/** A move followed by a link, signed in, the load screen gone. */
const push = (from: string | undefined, to: string, more: Partial<CutsceneAsk> = {}): CutsceneAsk => ({ from, to, nav: "PUSH", loadScreenUp: false, ...more });
/** The space whose cutscene the move shows (undefined: none). */
const sp = (ask: CutsceneAsk, spaces?: readonly Space[]) => cutsceneFor(ask, spaces)?.space;
/** The art registry place the move's cutscene shows. */
const place = (ask: CutsceneAsk, spaces?: readonly Space[]) => cutsceneFor(ask, spaces)?.place;
/** GAMES as it will be once G2 puts it on the spine. */
const gamesLive: Space[] = SPACES.map((s) => (s.id === "games" || s.id === "forums" ? { ...s, live: true } : s));

/** A clock the test moves by hand (as in load-gate.test.ts). */
function clock() {
  let now = 0;
  const due: { at: number; fn: () => void; live: boolean }[] = [];
  return {
    setTimer: (fn: () => void, ms: number) => {
      const t = { at: now + ms, fn, live: true };
      due.push(t);
      return () => { t.live = false; };
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = due.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        next.live = false;
        next.fn();
      }
      now = end;
    },
  };
}

describe("when a cutscene shows: a change of space", () => {
  it("entering a space from another shows that space's", () => {
    expect(sp(push("/r/abc", "/library"))).toBe("library"); // WORK -> LIBRARY
    expect(sp(push("/workspace", "/tabletop"))).toBe("tables");
    expect(sp(push("/library/mine", "/r/abc/board"))).toBe("work");
    expect(sp(push("/tabletop/ABCDEFGH", "/library/W1/v2"))).toBe("library");
    expect(sp(push("/library", "/browse"))).toBe("work"); // BROWSE is WORK's
  });

  it("moving within a space never shows one", () => {
    expect(sp(push("/library", "/library/mine"))).toBeUndefined();
    expect(sp(push("/library/mine", "/library/W1/edit"))).toBeUndefined();
    expect(sp(push("/r/a", "/r/b"))).toBeUndefined();
    expect(sp(push("/r/a", "/r/a/board"))).toBeUndefined();
    expect(sp(push("/r/a/docs/d1", "/workspace"))).toBeUndefined();
    expect(sp(push("/tabletop", "/tabletop/ABCDEFGH"))).toBeUndefined();
    expect(sp(push("/library", "/library"))).toBeUndefined(); // the same link again
  });

  it("Home counts as WORK: Home to a room shows none, Home to another space shows that space's, back to Home none", () => {
    expect(cutSpaceOf("/")).toBe("work");
    expect(sp(push("/", "/r/abc"))).toBeUndefined();
    expect(sp(push("/", "/workspace"))).toBeUndefined();
    expect(sp(push("/", "/library"))).toBe("library");
    expect(sp(push("/", "/tabletop"))).toBe("tables");
    expect(sp(push("/library", "/"))).toBeUndefined(); // Home is never a destination
  });

  it("from a page that is no space (a profile, My agents) into a space shows it; into a personal page none", () => {
    expect(sp(push("/profile", "/library"))).toBe("library");
    expect(sp(push("/u/u1", "/r/abc"))).toBe("work");
    expect(sp(push("/library", "/u/u1/library"))).toBeUndefined(); // the profile hub's LIBRARY tab is no space
    expect(sp(push("/r/abc", "/agents"))).toBeUndefined();
  });

  it("an unbuilt space's address shows none; once it is live it does (GAMES' lobby the tavern, FORUMS the notice board)", () => {
    // G2 (2026-12-04) put GAMES live on the spine: its lobby shows the tavern with the real SPACES list now.
    expect(SPACES.find((s) => s.id === "games")?.live).toBe(true);
    expect(place(push("/r/abc", "/games"))).toBe("cut-games");
    // F2 (2026-12-04) put FORUMS live: the notice board with the real list; with it off again, none.
    expect(SPACES.find((s) => s.id === "forums")?.live).toBe(true);
    expect(place(push("/r/abc", "/forums"))).toBe("cut-forums");
    const forumsOff: Space[] = SPACES.map((s) => (s.id === "forums" ? { ...s, live: false } : s));
    expect(sp(push("/r/abc", "/forums"), forumsOff)).toBeUndefined();
    expect(place(push("/r/abc", "/games"), gamesLive)).toBe("cut-games");
    expect(place(push("/library", "/forums/t/T1"), gamesLive)).toBe("cut-forums");
    expect(sp(push("/forums", "/forums/c/general"), gamesLive)).toBeUndefined();
  });

  it("each target names its art registry place: a space's cut-<space>", () => {
    expect(place(push("/r/abc", "/library"))).toBe("cut-library");
    expect(place(push("/", "/tabletop/ABCDEFGH"))).toBe("cut-tables");
    expect(place(push("/library", "/workspace"))).toBe("cut-work");
  });
});

describe("a room of a space with its own cutscene: GAMES' chess room", () => {
  it("entering a chess match or the chess lobby from another space shows the chess room's picture", () => {
    const t = cutsceneFor(push("/r/abc", "/games/m/M1"), gamesLive)!;
    expect(t.space).toBe("games");
    expect(t.room?.label).toBe("CHESS");
    expect(t.place).toBe("cut-games-chess");
    expect(place(push("/library", "/games/chess"), gamesLive)).toBe("cut-games-chess");
  });

  it("from GAMES' own lobby into a match too (the owner: 'If you click on chess it shows the people playing chess')", () => {
    expect(place(push("/games", "/games/m/M1"), gamesLive)).toBe("cut-games-chess");
    expect(place(push("/games", "/games/chess"), gamesLive)).toBe("cut-games-chess");
  });

  it("within the chess room none; back out to the lobby none", () => {
    expect(sp(push("/games/chess", "/games/m/M1"), gamesLive)).toBeUndefined();
    expect(sp(push("/games/m/M1", "/games/m/M2"), gamesLive)).toBeUndefined();
    expect(sp(push("/games/m/M1", "/games"), gamesLive)).toBeUndefined();
  });

  it("an address only starting like the room's is not in it", () => {
    expect(cutRoomOf("/games/chessboard", "games")).toBeUndefined();
    expect(cutRoomOf("/games/m", "games")).toBeUndefined(); // "/games/m/" is everything under it, not itself
    expect(cutRoomOf("/games/chess/new", "games")?.place).toBe("cut-games-chess");
    expect(cutRoomOf("/games/m/M1", "work")).toBeUndefined();
  });
});

describe("when a cutscene never shows: the first load, the load screen, back and forward", () => {
  it("never on the first page of a page load (the load screen has it)", () => {
    expect(sp(push(undefined, "/library"))).toBeUndefined();
    expect(sp({ to: "/tabletop", nav: "POP", loadScreenUp: true })).toBeUndefined(); // a cold load reads as POP
  });

  it("never while the load screen is up or fading (sign-in to home and the first room are the load screen's)", () => {
    expect(sp(push("/signin", "/library", { loadScreenUp: true }))).toBeUndefined();
    expect(sp(push("/r/a", "/library", { loadScreenUp: true }))).toBeUndefined();
  });

  it("never on back or forward (POP), nor on an address the app replaced (REPLACE)", () => {
    expect(sp(push("/r/a", "/library", { nav: "POP" }))).toBeUndefined();
    expect(sp(push("/library", "/r/a", { nav: "POP" }))).toBeUndefined();
    expect(sp(push("/r/tableroom", "/tabletop/ABCDEFGH", { nav: "REPLACE" }))).toBeUndefined();
  });
});

describe("how long it stays (the load gate with the cutscene's times)", () => {
  it("with the page ready, it leaves after CUT_MIN_MS and is gone under two seconds", () => {
    expect(CUT_MIN_MS + FADE_MS).toBeLessThan(2000);
    const c = clock();
    const g = createCutGate({ setTimer: c.setTimer, reducedMotion: () => false });
    g.start(true);
    g.dataReady(); // the page was ready at once
    expect(g.state().phase).toBe("showing");
    c.advance(CUT_MIN_MS - 1);
    expect(g.state().phase).toBe("showing");
    c.advance(1);
    expect(g.state().phase).toBe("leaving"); // the load screen's fade
    c.advance(FADE_MS);
    expect(g.state().phase).toBe("gone");
  });

  it("holds while the page is loading and leaves the moment it is in", () => {
    const c = clock();
    const g = createCutGate({ setTimer: c.setTimer, reducedMotion: () => false });
    g.start(true);
    c.advance(1500);
    expect(g.state().phase).toBe("showing");
    g.dataReady();
    expect(g.state().phase).toBe("leaving");
  });

  it("never holds longer than CUT_CAP_MS, whatever is still loading", () => {
    const c = clock();
    const g = createCutGate({ setTimer: c.setTimer, reducedMotion: () => false });
    g.start(true);
    c.advance(CUT_CAP_MS - 1);
    expect(g.state().phase).toBe("showing");
    c.advance(1);
    expect(g.state().phase).toBe("leaving");
    c.advance(FADE_MS);
    expect(g.state().phase).toBe("gone");
  });

  it("under prefers-reduced-motion: the still holds CUT_MIN_MS too, then goes at once (no fade)", () => {
    const c = clock();
    const g = createCutGate({ setTimer: c.setTimer, reducedMotion: () => true });
    g.start(true);
    g.dataReady();
    c.advance(CUT_MIN_MS - 1);
    expect(g.state().phase).toBe("showing"); // no one-frame flash of a picture
    c.advance(1);
    expect(g.state().phase).toBe("gone");
  });

  it("a move elsewhere while it is up ends it at once (cut), the hold aside", () => {
    const c = clock();
    const g = createCutGate({ setTimer: c.setTimer, reducedMotion: () => false });
    g.start(true);
    g.cut();
    expect(g.state().phase).toBe("leaving");
    c.advance(FADE_MS);
    expect(g.state().phase).toBe("gone");
  });

  it("a second space change while one is up starts it again for the new space", () => {
    const c = clock();
    const g = createCutGate({ setTimer: c.setTimer, reducedMotion: () => false });
    g.start(true);
    c.advance(400);
    g.start(true);
    g.dataReady();
    c.advance(CUT_MIN_MS - 1);
    expect(g.state().phase).toBe("showing");
    c.advance(1);
    expect(g.state().phase).toBe("leaving");
  });
});

describe("the pages still loading", () => {
  /** A microtask queue the test runs by hand. */
  function later() {
    const q: (() => void)[] = [];
    return { schedule: (fn: () => void) => { q.push(fn); }, run: () => { while (q.length) q.shift()!(); } };
  }

  it("settles when the last loading page stops, not before", () => {
    const l = later();
    let settled = 0;
    const count = createLoadingCount(() => { settled++; }, l.schedule);
    const a = count.add();
    const b = count.add();
    a();
    l.run();
    expect(settled).toBe(0);
    b();
    l.run();
    expect(settled).toBe(1);
    expect(count.pending()).toBe(0);
  });

  it("a page that stops and starts again in one step (StrictMode's double effect) does not settle it", () => {
    const l = later();
    let settled = 0;
    const count = createLoadingCount(() => { settled++; }, l.schedule);
    const first = count.add();
    first();
    const again = count.add();
    l.run();
    expect(settled).toBe(0);
    again();
    l.run();
    expect(settled).toBe(1);
  });

  it("a stop said twice counts once; check() settles when nothing is loading", () => {
    const l = later();
    let settled = 0;
    const count = createLoadingCount(() => { settled++; }, l.schedule);
    const a = count.add();
    const b = count.add();
    a();
    a();
    expect(count.pending()).toBe(1);
    l.run();
    expect(settled).toBe(0);
    b();
    l.run();
    expect(settled).toBe(1);
    count.check();
    l.run();
    expect(settled).toBe(2);
  });
});
