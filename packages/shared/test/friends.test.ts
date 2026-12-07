// What: FRIENDS' shared contract (src/friends.ts, 2026-12-06): the four notification kinds and the event once each, the
// limits' numbers (FRIENDS-SPEC "Limits"), the switch's three positions in order with their words, the sentences that
// take a name, the pair key's order (byte order, as the database's COLLATE "C"), and the wait words.
import { describe, expect, it } from "vitest";
import {
  AGENT_FRIEND_SWITCH, AGENT_FRIEND_SWITCH_WORDS, EVENTS, FRIEND_LIMITS, FRIEND_REQUEST_SETTINGS, FRIEND_SENTENCES as S, FRIEND_WORDS,
  NOTIFICATION_KINDS, friendDate, friendKey, friendWaitWords,
} from "../src/index.js";

describe("friends' contract", () => {
  it("kinds and the event, once each", () => {
    for (const k of ["friend.request", "friend.accepted", "friend.approval", "friend.online"]) {
      expect(NOTIFICATION_KINDS.filter((x) => x === k), k).toHaveLength(1);
    }
    expect(EVENTS.filter((e) => e === "friend.updated")).toHaveLength(1);
    expect(new Set(EVENTS).size).toBe(EVENTS.length);
  });
  it("the spec's numbers, the owner's three positions, the three settings", () => {
    expect(FRIEND_LIMITS).toMatchObject({ openOut: 20, perDay: 10, lapseDays: 30, incomingShown: 100, friendsMax: 1000, awayForPingMs: 600_000 });
    expect(AGENT_FRIEND_SWITCH).toEqual(["no", "permission", "always"]);
    expect(Object.values(AGENT_FRIEND_SWITCH_WORDS)).toEqual(["NO", "WITH PERMISSION", "ALWAYS"]);
    expect(FRIEND_REQUEST_SETTINGS).toEqual(["rooms", "everyone", "nobody"]);
  });
  it("sentences and words", () => {
    expect(S.full).toBe("You have 1,000 friends, the most there can be. Remove one to add another.");
    expect(S.roomsOnly("Dana")).toBe("Dana only takes friend requests from people they share a room with.");
    expect(S.askAgain("Sam", "Dec 1, 2026", "Dec 31, 2026")).toBe("You asked Sam on Dec 1, 2026. You can ask again on Dec 31, 2026.");
    expect(FRIEND_WORDS.summary(1, 0)).toBe("1 friend, not online now");
    expect(friendDate("2026-12-06T23:30:00.000Z")).toBe("Dec 6, 2026");
    expect(friendWaitWords(30)).toBe("1 minute");
    expect(friendWaitWords(3 * 3600)).toBe("3 hours");
  });
  it("the pair key sorts agents before people, ids lower-cased", () => {
    expect(friendKey({ type: "user", id: "ABC" })).toBe("user:abc");
    expect(friendKey({ type: "agent", id: "z" }) < friendKey({ type: "user", id: "0" })).toBe(true);
  });
});
