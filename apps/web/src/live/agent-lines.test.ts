// What: the live "permission change" lines (agent-lines.ts): a member.updated that changes what an agent may do becomes
// one line for everyone watching, drawn from the event and the member list as it was before it (no stored system
// line), merged into the feed by time; a rename or a repeat draws nothing.
// Why: PHASE2-SPEC A7b item 4. How to tell it works: `npm test -w apps/web`.
// Stale when: member.updated's data stops being the RoomMember, or the feed stops being oldest-first.
import { describe, expect, it } from "vitest";
import type { MessageView, RoomMember } from "@commons/shared";
import { lineFromEvent, mergeLines, type AgentLineItem } from "./agent-lines";

const ren = (over: Partial<NonNullable<RoomMember["agent"]>> = {}, name = "Ren"): RoomMember => ({
  type: "agent", id: "a1", name, role: "member", isAgent: true, ownerName: "Jason",
  agent: { post: true, react: true, work: true, scope: "since_join", muted: false, ...over },
});
const ev = (data: RoomMember, at = "2026-12-02T15:00:00.000Z") => ({ event: "member.updated", roomId: "r1", data, at });

describe("lineFromEvent", () => {
  it("a scope cut draws a line, keyed by agent and time, at the event's time", () => {
    const l = lineFromEvent([ren()], ev(ren({ scope: "mentions" })), "r1");
    expect(l).toEqual({ id: "line:a1:2026-12-02T15:00:00.000Z", createdAt: "2026-12-02T15:00:00.000Z", line: "Ren now reads only when mentioned" });
  });
  it("nothing for another room, another event, a rename, or an agent the list didn't have", () => {
    expect(lineFromEvent([ren()], ev(ren({ muted: true })), "r2")).toBeNull();
    expect(lineFromEvent([ren()], { ...ev(ren({ muted: true })), event: "member.joined" }, "r1")).toBeNull();
    expect(lineFromEvent([ren()], ev(ren({}, "Ren Two")), "r1")).toBeNull();
    expect(lineFromEvent([], ev(ren({ muted: true })), "r1")).toBeNull();
  });
});

describe("mergeLines", () => {
  const msg = (id: string, createdAt: string): MessageView =>
    ({ id, roomId: "r1", body: id, createdAt, author: { type: "user", id: "u1", name: "Sam", isAgent: false } });
  const line = (id: string, createdAt: string): AgentLineItem => ({ id, createdAt, line: id });
  it("puts each line among the messages by time (oldest first), a line after a message of the same time", () => {
    const out = mergeLines([msg("m1", "2026-12-02T10:00:00.000Z"), msg("m2", "2026-12-02T12:00:00.000Z")],
      [line("l1", "2026-12-02T11:00:00.000Z"), line("l2", "2026-12-02T12:00:00.000Z")]);
    expect(out.map((x) => x.id)).toEqual(["m1", "l1", "m2", "l2"]);
  });
  it("drops a line older than the oldest loaded message while older pages are still unloaded", () => {
    const out = mergeLines([msg("m2", "2026-12-02T12:00:00.000Z")], [line("l0", "2026-12-02T09:00:00.000Z")], true);
    expect(out.map((x) => x.id)).toEqual(["m2"]);
  });
  it("no lines: the same array back (no re-render work)", () => {
    const ms = [msg("m1", "2026-12-02T10:00:00.000Z")];
    expect(mergeLines(ms, [])).toBe(ms);
  });
});
