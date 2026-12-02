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
  it("what was done to an agent, naming it from the target id", () => {
    expect(auditSentence(e({ action: "room.agent.add", target: "agent:a1" }), nameOf)).toBe("Jason brought Ren into the room");
    expect(auditSentence(e({ action: "room.agent.remove", target: "agent:a2" }), nameOf)).toBe("Jason removed Bolt from the room");
    expect(auditSentence(e({ action: "room.agent.permissions", target: "agent:a1" }), nameOf)).toBe("Jason changed what Ren may do here");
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
    expect(auditSentence(e({ action: "agent.rate_limited", actor: ren, count: 2, status: 429 }), nameOf)).toBe("Ren was told to slow down 2 times (429) in these ten minutes");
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
