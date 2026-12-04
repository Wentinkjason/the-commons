// What: SPACES-SPEC G2's spine word marks from notifications (components/unread-kinds.ts) and the bell's match lines
// (NotificationBell.tsx matchLine): the unread kinds once each, the same array kept when nothing changed, the marks
// spaceMarks makes from them (GAMES MOVE for a challenge or my move), and each match kind's words.
// Why: the MOVE mark and the bell are how a person learns a match waits on them.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a new match.* kind (G3, G4).
import { describe, expect, it } from "vitest";
import { spaceMarks, type NotificationView } from "@commons/shared";
import { sameKinds, unreadKindsOf } from "./unread-kinds";
import { matchLine } from "./NotificationBell";

const n = (kind: NotificationView["kind"], read = false, extra: Partial<NotificationView> = {}): NotificationView => ({
  id: `n_${kind}_${read}`, kind, createdAt: "2026-12-04T00:00:00Z", ...(read ? { readAt: "2026-12-04T00:01:00Z" } : {}), ...extra,
});

describe("the spine's word marks from notifications", () => {
  it("the unread kinds, each once, read ones left out", () => {
    expect(unreadKindsOf([n("match.turn"), n("mention"), n("match.turn"), n("match.challenge", true)])).toEqual(["match.turn", "mention"]);
    expect(unreadKindsOf([])).toEqual([]);
  });
  it("keeps the same array when nothing changed", () => {
    expect(sameKinds(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameKinds(["a"], ["a", "b"])).toBe(false);
  });
  it("a challenge or my move lights GAMES' MOVE; a mention alone lights nothing but WORK's own count", () => {
    expect(spaceMarks({ roomUnread: [], unreadKinds: unreadKindsOf([n("match.challenge")]) }).games).toEqual({ space: "games", word: "MOVE", label: "Games, your move" });
    expect(spaceMarks({ roomUnread: [], unreadKinds: unreadKindsOf([n("match.turn", true)]) }).games).toBeUndefined();
    expect(spaceMarks({ roomUnread: [], unreadKinds: unreadKindsOf([n("mention")]) })).toEqual({});
  });
});

describe("the bell's match lines", () => {
  const sam = { type: "user" as const, id: "u_sam", name: "Sam", isAgent: false };
  it("says each kind, and a match that can't be opened says so", () => {
    expect(matchLine(n("match.challenge", false, { matchId: "M", by: sam }))).toEqual({ who: "Sam", did: "challenged you to", where: "chess" });
    expect(matchLine(n("match.turn", false, { matchId: "M", by: sam }))).toEqual({ who: "Your move", did: "against", where: "Sam" });
    expect(matchLine(n("match.finished", false, { matchId: "M", by: sam }))).toEqual({ who: "Your chess match", did: "with", where: "Sam ended" });
    expect(matchLine(n("match.agent_challenge", false, { matchId: "M", by: sam, agent: { type: "agent", id: "a", name: "Ren", isAgent: true } })))
      .toEqual({ who: "Sam", did: "challenged your agent Ren to", where: "chess" });
    // TG 37126: one of my agents sent the challenge; `by` is the one it challenged.
    expect(matchLine(n("match.agent_sent", false, { matchId: "M", by: sam, agent: { type: "agent", id: "a", name: "Ren", isAgent: true } })))
      .toEqual({ who: "Your agent Ren", did: "challenged Sam to", where: "chess" });
    expect(matchLine(n("match.turn", false, { closed: true }))).toEqual({ who: "A match", did: "you", where: "can't open now" });
  });
});
