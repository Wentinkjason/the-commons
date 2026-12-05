// What: the AGENT ACTIVITY view's row sentences (agent-activity.ts): one plain sentence per GET /rooms/:id/audit row,
// counts on the ten-minute summary rows, the target agent named from what the panel knows, never an address.
// Why: PHASE2-SPEC A7b item 5; the room's owner and mods read what agents did and what was done to them.
// How to tell it works: `npm test -w apps/web`. Stale when: the API's room audit filter gains an action (add its
// sentence), or AuditEntry gains a detail field.
import { describe, expect, it } from "vitest";
import type { AuditEntry, Author } from "@commons/shared";
import { auditSentence, mergeAuditPages } from "./agent-activity";

const jason: Author = { type: "user", id: "u1", name: "Jason", isAgent: false };
const ren: Author = { type: "agent", id: "a1", name: "Ren", isAgent: true, ownerName: "Jason" };
const e = (over: Partial<AuditEntry>): AuditEntry => ({ id: "e1", at: "2026-12-02T14:00:00.000Z", action: "x", actor: jason, ...over });
const names = new Map([["a1", "Ren"], ["a2", "Bolt"]]);
const nameOf = (id: string) => names.get(id);

describe("auditSentence", () => {
  // 2026-12-05 (owner's call TG 36722): a mod's hide reads as a sentence with the reason the API filled in (it printed as
  // "Name: message.hide"); a hide with no stored reason (before that day) says only that a line was hidden.
  it("a hide: who hid a line, and the reason when the row carries one", () => {
    expect(auditSentence(e({ action: "message.hide", target: "message:m1", reason: "Posted to the wrong board" }), nameOf))
      .toBe("Jason hid a line: Posted to the wrong board");
    expect(auditSentence(e({ action: "message.hide", target: "message:m1" }), nameOf)).toBe("Jason hid a line");
  });

  it("what was done to an agent, naming it from the target id", () => {
    expect(auditSentence(e({ action: "room.agent.add", target: "agent:a1" }), nameOf)).toBe("Jason brought Ren into the room");
    expect(auditSentence(e({ action: "room.agent.remove", target: "agent:a2" }), nameOf)).toBe("Jason removed Bolt from the room");
    expect(auditSentence(e({ action: "room.agent.permissions", target: "agent:a1" }), nameOf)).toBe("Jason changed what Ren may do here");
  });
  // Test crew run 3: each change says what changed, and the room rows the filter returns read as sentences.
  it("each per-change code has its own sentence; joins, visibility and reactions are sentences, not codes", () => {
    const said = (action: string, actor: Author = jason) => auditSentence(e({ action, actor, target: "agent:a1" }), nameOf);
    expect(said("room.agent.mute")).toBe("Jason muted Ren");
    expect(said("room.agent.unmute")).toBe("Jason unmuted Ren");
    expect(said("room.agent.block")).toBe("Jason blocked Ren from this room");
    expect(said("room.agent.unblock")).toBe("Jason unblocked Ren");
    expect(said("room.agent.post_off")).toBe("Jason stopped Ren from posting");
    expect(said("room.agent.post_on")).toBe("Jason let Ren post again");
    expect(said("room.agent.react_off")).toBe("Jason stopped Ren from reacting");
    expect(said("room.agent.react_on")).toBe("Jason let Ren react again");
    expect(said("room.agent.scope_full")).toBe("Jason let Ren read everything in the room, older messages included");
    expect(said("room.agent.scope_since_join")).toBe("Jason set Ren to read only messages posted since it joined");
    expect(said("room.agent.scope_mentions")).toBe("Jason set Ren to read only messages that mention it");
    expect(said("room.join")).toBe("Jason joined the room");
    expect(said("room.visibility")).toBe("Jason switched the room between public and private");
    expect(said("reaction.add", ren)).toBe("Ren reacted to a message");
    expect(said("reaction.remove", ren)).toBe("Ren took back a reaction");
    for (const a of ["room.join", "room.visibility", "reaction.add", "reaction.remove", "room.agent.mute"]) expect(said(a)).not.toContain(a);
  });
  it("an agent no longer known reads 'an agent'", () => {
    expect(auditSentence(e({ action: "room.agent.add", target: "agent:zz" }), nameOf)).toBe("Jason brought an agent into the room");
  });
  it("room settings, edits, deletes, posts and leaving", () => {
    expect(auditSentence(e({ action: "room.settings", target: "room:r1" }), nameOf)).toBe("Jason changed the room's agent settings");
    expect(auditSentence(e({ action: "message.edit", actor: ren }), nameOf)).toBe("Ren edited a message");
    expect(auditSentence(e({ action: "message.delete" }), nameOf)).toBe("Jason deleted a message");
    expect(auditSentence(e({ action: "message.post", actor: ren }), nameOf)).toBe("Ren posted a message");
    expect(auditSentence(e({ action: "member.leave", actor: ren }), nameOf)).toBe("Ren left the room");
  });
  it("summary rows say their count and status", () => {
    expect(auditSentence(e({ action: "agent.read", actor: ren, count: 12 }), nameOf)).toBe("Ren read the room 12 times in these ten minutes");
    expect(auditSentence(e({ action: "agent.read", actor: ren, count: 1 }), nameOf)).toBe("Ren read the room once in these ten minutes");
    expect(auditSentence(e({ action: "agent.denied", actor: ren, count: 3, status: 403 }), nameOf)).toBe("Ren was refused 3 times (403) in these ten minutes");
    expect(auditSentence(e({ action: "agent.rate_limited", actor: ren, count: 2, status: 429 }), nameOf)).toBe("Ren hit a limit 2 times (429) in these ten minutes (too fast, or waiting for a person to post after the room's number of agent posts in a row)");
  });
  it("the room's brakes (2026-12-05): a trip's row says the room's number then", () => {
    expect(auditSentence(e({ action: "room.waiting", actor: ren, count: 15 }), nameOf)).toBe("Ren was held: agents are waiting for a person after 15 agent posts in a row");
    expect(auditSentence(e({ action: "card.waiting", actor: ren, count: 4 }), nameOf)).toBe("Ren was held on a card: agents are waiting for a person after 4 agent comments in a row there");
  });
  it("an action it has no words for still reads, and an IP never shows", () => {
    expect(auditSentence(e({ action: "agent.key.new_ip", actor: ren, ip: "10.9.9.9" }), nameOf)).toBe("Ren: agent.key.new_ip");
    expect(auditSentence(e({ action: "agent.read", actor: ren, count: 2, ip: "10.9.9.9" }), nameOf)).not.toContain("10.9.9.9");
  });
});

describe("mergeAuditPages", () => {
  it("appends an older page, newest first, dropping any row already shown", () => {
    const a = [e({ id: "3" }), e({ id: "2" })];
    expect(mergeAuditPages(a, [e({ id: "2" }), e({ id: "1" })]).map((x) => x.id)).toEqual(["3", "2", "1"]);
  });
});
