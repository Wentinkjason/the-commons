// What: the shared mention rule (src/mentions.ts) against the shared table of cases (mention-cases.ts): who is
// notified (findMentions) and which text is highlighted (findMentionSpans).
// Why (test crew run 2, bug 16): the web highlighted with its own regex and disagreed with the server; both now call
// this module, and apps/web runs the same table through its rendering path.
// How to tell it works: `npm test -w packages/shared` green. Stale when: the mention rule changes (cases first).
import { describe, expect, it } from "vitest";
import { findMentionSpans, findMentions } from "../src/index.js";
import { MENTION_CASES, MENTION_ROOM } from "./mention-cases.js";

describe("typed mentions: one rule for the notification and the highlight", () => {
  for (const c of MENTION_CASES) {
    it(JSON.stringify(c.body), () => {
      expect(findMentions(c.body, MENTION_ROOM).map((m) => m.id).sort()).toEqual([...c.notified].sort());
      const spans = findMentionSpans(c.body, MENTION_ROOM, c.agentIds);
      expect(spans.map((s) => c.body.slice(s.start, s.end))).toEqual(c.highlighted);
      // A span is highlighted exactly when it names someone the server mentions: people it notifies for the typed
      // text, and agents the message mentions by id (when their "@Name" is in the text).
      const named = new Set(spans.flatMap((s) => s.members.map((m) => m.id)));
      const agents = (c.agentIds ?? []).filter((id) => c.highlighted.some((h) => h.includes(MENTION_ROOM.find((m) => m.id === id)!.name)));
      expect([...named].sort()).toEqual([...c.notified, ...agents].sort());
    });
  }

  it("spans are in body order and never overlap", () => {
    const body = "@Ren, @Sam Lee and @Zoë; again @Ren";
    const spans = findMentionSpans(body, MENTION_ROOM);
    expect(spans.map((s) => body.slice(s.start, s.end))).toEqual(["@Ren", "@Sam Lee", "@Zoë", "@Ren"]);
    for (let i = 1; i < spans.length; i++) expect(spans[i].start).toBeGreaterThanOrEqual(spans[i - 1].end);
  });

  it("a legacy name's inner \"@\" gives one span, not two overlapping ones (review of run 2, finding 5)", () => {
    const room = [{ type: "user", id: "kit", name: "Kit @Dana" }, { type: "user", id: "dana", name: "Dana" }];
    const body = "@Kit @Dana hello";
    const spans = findMentionSpans(body, room);
    expect(spans.map((s) => [s.start, s.end])).toEqual([[0, 10]]);
    expect(spans[0].members.map((m) => m.id).sort()).toEqual(["dana", "kit"]);
    expect(findMentions(body, room).map((m) => m.id).sort()).toEqual(["dana", "kit"]);
  });

  it("an agent is never notified by typed text, even when the highlight is told it was mentioned by id", () => {
    expect(findMentions("@Helper Bot hi", MENTION_ROOM)).toEqual([]);
    expect(findMentionSpans("@Helper Bot hi", MENTION_ROOM, ["bot"]).length).toBe(1);
    // A typed person match is unchanged by the agent list (same results with and without it).
    expect(findMentionSpans("@Sam Lee hi", MENTION_ROOM, ["bot"])).toEqual(findMentionSpans("@Sam Lee hi", MENTION_ROOM));
  });
});
