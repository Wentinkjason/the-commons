// What: SPACES-SPEC S1's registry and the spine's pure rules (src/spaces.ts): the owner's order, WORK, LIBRARY (L1b), FORUMS
// (F2), TABLES (TT1) and GAMES (G2) live,
// every address mapped to its space, every notification kind shipped today mapped to WORK and the later spaces' kinds
// to theirs, the marks (a count for WORK capped "99+", a word or a dot for the others, live spaces only), the phone ☰'s
// dot, and what a tap on a spine entry does in the drawer.
// Why: the spine, its marks and the browser check all read this one list; a space appearing before it is built would
// be a dead button (spec 1.2, 1.4, critic finding 13).
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a space going live (its slice flips `live` and changes the "only WORK" case here), or a new
// notification kind (add it to NOTIFICATION_KINDS; the WORK case below then covers it, or map its prefix).
import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_KINDS, SPACES, badgeText, liveSpaces, otherSpacesUnread, spaceMarks, spaceOfNotification, spaceOfPath,
  spineTapAction, type Space,
} from "../src/index.js";

describe("SPACES registry", () => {
  it("holds the seven spaces in the owner's order, WORK, LIBRARY, FORUMS, GLOSSARY, TABLES, GAMES, then PEOPLE (2026-12-06)", () => {
    expect([...SPACES].sort((a, b) => a.order - b.order).map((s) => s.label)).toEqual(["WORKSPACE", "LIBRARY", "FORUMS", "GLOSSARY", "TABLES", "GAMES", "PEOPLE"]);
    expect(new Set(SPACES.map((s) => s.id)).size).toBe(7);
  });

  it("no space appears before it is built: WORK (S1), LIBRARY (L1b), FORUMS (F2), GLOSSARY (2026-12-06), TABLES (TT1), GAMES (G2) and PEOPLE (2026-12-06) are live", () => {
    const live = liveSpaces().map((s) => s.id);
    expect(live).toEqual(["work", "library", "forums", "glossary", "tables", "games", "people"]);
    expect(SPACES.every((s) => s.live)).toBe(true);
  });

  it("every icon is 12 rows of 12 pixels of '#' and '.'", () => {
    for (const s of SPACES) {
      expect(s.icon).toHaveLength(12);
      for (const row of s.icon) expect(row).toMatch(/^[#.]{12}$/);
    }
  });

  it("liveSpaces sorts by order and drops the unbuilt", () => {
    const fake: Space[] = SPACES.map((s) => ({ ...s, live: s.id !== "forums" }));
    expect(liveSpaces([...fake].reverse()).map((s) => s.id)).toEqual(["work", "library", "glossary", "tables", "games", "people"]);
  });
});

describe("spaceOfPath", () => {
  it("rooms, their views, /browse and /workspace are WORK", () => {
    for (const p of ["/workspace", "/r/abc", "/r/abc/board", "/r/abc/board/b1", "/r/abc/card/c1", "/r/abc/docs/d1", "/browse"]) {
      expect(spaceOfPath(p)).toBe("work");
    }
  });
  it("the later spaces' roots", () => {
    expect(spaceOfPath("/library/7KQ2M9/v2")).toBe("library");
    expect(spaceOfPath("/forums/t/9F3KQ2W1/14")).toBe("forums");
    expect(spaceOfPath("/tabletop/AB12CD34")).toBe("tables");
    expect(spaceOfPath("/games/m/XY")).toBe("games");
    expect(spaceOfPath("/people")).toBe("people");
    expect(spaceOfPath("/people/agents")).toBe("people");
  });
  it("Home and the personal pages are no space; a look-alike prefix is not a space", () => {
    for (const p of ["/", "/profile", "/agents", "/u/1", "/agent/2", "/rooms", "/browsers", "/workspaces", "/librarything"]) {
      expect(spaceOfPath(p)).toBeUndefined();
    }
  });
});

describe("spaceOfNotification", () => {
  it("every kind shipped today belongs to WORK, except the Library's own (L1a shipped library.publish_request), GAMES' (G1 shipped match.*), TABLES' (T2a shipped table.turn) and FORUMS' (F1 shipped forum.reply and forum.mention)", () => {
    for (const k of NOTIFICATION_KINDS) {
      const want = k.startsWith("library.") ? "library" : k.startsWith("match.") ? "games" : k.startsWith("table.") ? "tables"
        : k.startsWith("forum.") ? "forums" : "work";
      expect(spaceOfNotification(k), k).toBe(want);
    }
    expect(spaceOfNotification("library.publish_request")).toBe("library");
  });
  it("the later spaces' kinds go to their spaces; an unknown kind is WORK", () => {
    expect(spaceOfNotification("library.review_request")).toBe("library");
    expect(spaceOfNotification("forum.reply")).toBe("forums");
    expect(spaceOfNotification("forum.mention")).toBe("forums");
    expect(spaceOfNotification("table.turn")).toBe("tables");
    expect(spaceOfNotification("match.turn")).toBe("games");
    expect(spaceOfNotification("match.challenge")).toBe("games");
    expect(spaceOfNotification("something.new")).toBe("work");
    expect(spaceOfNotification("")).toBe("work");
  });
});

describe("spaceMarks", () => {
  it("WORK counts rooms and DMs unread, with the count in its accessible name", () => {
    expect(spaceMarks({ roomUnread: [0, 2, 1] }).work).toEqual({ space: "work", count: 3, label: "Work, 3 unread" });
  });
  it("nothing unread is no mark", () => {
    expect(spaceMarks({ roomUnread: [0, 0] })).toEqual({});
    expect(spaceMarks({ roomUnread: [] })).toEqual({});
  });
  it("caps the name at 99+, as the room list does", () => {
    expect(spaceMarks({ roomUnread: [90, 20] }).work?.label).toBe("Work, 99+ unread");
    expect(badgeText(99)).toBe("99");
    expect(badgeText(100)).toBe("99+");
  });
  it("WORK's notifications never add to its number (they are in its rooms already)", () => {
    expect(spaceMarks({ roomUnread: [1], unreadKinds: ["mention", "card.assigned"] }).work?.count).toBe(1);
    expect(spaceMarks({ roomUnread: [0], unreadKinds: ["mention"] })).toEqual({});
  });
  it("a space that isn't live gets no mark, even with unread of its own; TABLES (live since TT1) reads TURN, GAMES (G2) MOVE", () => {
    const m = spaceMarks({ roomUnread: [], unreadKinds: ["forum.reply", "table.turn", "match.turn", "library.review_request"] });
    for (const s of SPACES.filter((x) => !x.live)) expect(m[s.id], s.id).toBeUndefined();
    expect(m.tables).toEqual({ space: "tables", word: "TURN", label: "Tables, your turn" });
    expect(m.games).toEqual({ space: "games", word: "MOVE", label: "Games, your move" }); // G2
    expect(spaceMarks({ roomUnread: [], unreadKinds: ["match.challenge"] }).games?.label).toBe("Games, your move");
    expect(m.library).toEqual({ space: "library", word: undefined, label: "Library, unread" }); // L1b
  });
  it("once built, the others read a word or a dot, never colour alone", () => {
    const all = SPACES.map((s) => ({ ...s, live: true }));
    const m = spaceMarks({ roomUnread: [], unreadKinds: ["forum.reply", "table.turn", "match.turn", "library.review_request"] }, all);
    expect(m.tables).toEqual({ space: "tables", word: "TURN", label: "Tables, your turn" });
    expect(m.games).toEqual({ space: "games", word: "MOVE", label: "Games, your move" });
    expect(m.forums).toEqual({ space: "forums", word: undefined, label: "Forums, unread" });
    expect(m.library).toEqual({ space: "library", word: undefined, label: "Library, unread" });
    expect(m.work).toBeUndefined();
  });
});

describe("the phone ☰ dot and a tap on the spine", () => {
  it("the dot means unread in a space whose list the drawer isn't showing", () => {
    expect(otherSpacesUnread(spaceMarks({ roomUnread: [4] }), "work")).toBe(false);
    expect(otherSpacesUnread(spaceMarks({ roomUnread: [4] }), "library")).toBe(true);
    expect(otherSpacesUnread({}, "work")).toBe(false);
  });
  it("in the drawer, another space switches the list; the shown one, or any tap outside the drawer, navigates", () => {
    expect(spineTapAction({ inDrawer: true, tapped: "tables", listSpace: "work" })).toBe("switch");
    expect(spineTapAction({ inDrawer: true, tapped: "work", listSpace: "work" })).toBe("navigate");
    expect(spineTapAction({ inDrawer: false, tapped: "tables", listSpace: "work" })).toBe("navigate");
  });
});
