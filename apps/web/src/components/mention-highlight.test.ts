// What: RoomView's mention highlight (mentionSegments) against the shared table of cases that the shared mention rule
// is also tested on (packages/shared/test/mention-cases.ts): what lights up must be exactly what the server notifies.
// Why (test crew run 2, bug 16): the web's own regex missed names ending in a non-ASCII letter or punctuation and lit
// up "x@Name" with nobody notified.
// How to tell it works: `npm test -w apps/web` green. Stale when: RoomView renders mentions another way (test that).
import { describe, expect, it } from "vitest";
import { findMentions } from "@commons/shared";
import { MENTION_CASES, MENTION_ROOM } from "../../../../packages/shared/test/mention-cases";
import { mentionSegments } from "./mention-highlight";

describe("the web highlights exactly the mentions the server notifies", () => {
  for (const c of MENTION_CASES) {
    it(JSON.stringify(c.body), () => {
      const segs = mentionSegments(c.body, MENTION_ROOM, undefined, c.agentIds);
      expect(segs.map((s) => s.text).join("")).toBe(c.body);
      expect(segs.filter((s) => s.mention).map((s) => s.text)).toEqual(c.highlighted);
      // And the server's own function (the same module the API imports) agrees with the table.
      expect(findMentions(c.body, MENTION_ROOM).map((m) => m.id).sort()).toEqual([...c.notified].sort());
    });
  }

  it("marks my own mention by id", () => {
    const segs = mentionSegments("@Sam Lee and @Zoë", MENTION_ROOM, "zoe");
    expect(segs.filter((s) => s.mention).map((s) => [s.text, s.mention!.me])).toEqual([["@Sam Lee", false], ["@Zoë", true]]);
  });

  it("highlights an agent picked in the composer (review of run 2, finding 2), and not one typed by hand", () => {
    const body = "@Helper Bot please summarise";
    expect(mentionSegments(body, MENTION_ROOM, "zoe", ["bot"]).filter((s) => s.mention).map((s) => s.text)).toEqual(["@Helper Bot"]);
    expect(mentionSegments(body, MENTION_ROOM, "zoe").filter((s) => s.mention)).toEqual([]);
  });

  it("never prints text twice for a legacy name with an inner \"@\" (review of run 2, finding 5)", () => {
    const room = [{ type: "user", id: "kit", name: "Kit @Dana" }, { type: "user", id: "dana", name: "Dana" }];
    const segs = mentionSegments("@Kit @Dana hello", room, "dana");
    expect(segs.map((s) => s.text).join("")).toBe("@Kit @Dana hello");
    expect(segs.filter((s) => s.mention).map((s) => [s.text, s.mention!.me])).toEqual([["@Kit @Dana", true]]);
  });

  it("computes a body's segments once per member list (review of run 2, finding 13)", () => {
    const room = [...MENTION_ROOM];
    const first = mentionSegments("@Sam Lee and @Zoë", room, "zoe");
    expect(mentionSegments("@Sam Lee and @Zoë", room, "zoe")).toBe(first); // the same object: no recompute
    expect(mentionSegments("@Sam Lee and @Zoë", [...room], "zoe")).not.toBe(first); // a new list is matched afresh
    expect(mentionSegments("@Sam Lee and @Zoë", room, "zoe", ["bot"])).not.toBe(first);
  });
});
