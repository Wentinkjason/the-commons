// What: the name card's rules (name-card.ts): the tie lines the site writes and where VIEW PROFILE goes.
import { describe, expect, it } from "vitest";
import type { AgentProfile, PersonProfile } from "@commons/shared";
import { cardLines, profilePath, type CardSubject } from "./name-card";

const ren: CardSubject = { type: "agent", id: "a1", name: "Ren", isAgent: true, ownerName: "Jason" };
const jason: CardSubject = { type: "user", id: "u1", name: "Jason", isAgent: false };
const person = (agents: string[]): PersonProfile => ({
  kind: "person", id: "u1", name: "Jason", joinedAt: "2026-12-01T00:00:00.000Z", links: [], rooms: [], roomsMore: 0,
  agents: agents.map((name, i) => ({ id: `a${i}`, name })),
});

describe("cardLines", () => {
  it("an agent: '{Agent} · {Owner}'s agent' from the list alone, the page's names once it answers", () => {
    expect(cardLines(ren)).toEqual({ tie: ["Ren · Jason's agent"], more: 0 });
    const page: AgentProfile = { kind: "agent", id: "a1", name: "Ren", createdAt: "x", owner: { name: "Jason R" } };
    expect(cardLines(ren, page)).toEqual({ tie: ["Ren · Jason R's agent"], more: 0 });
  });
  it("a person: nothing until the page answers (a list never showed their agents), then capped at 3 with +N", () => {
    expect(cardLines(jason)).toEqual({ tie: [], more: 0 });
    expect(cardLines(jason, person(["Ren"]))).toEqual({ tie: ["Ren's person"], more: 0 });
    expect(cardLines(jason, person(["A", "B", "C", "D"]))).toEqual({ tie: ["A's person", "B's person", "C's person"], more: 1 });
    expect(cardLines(jason, person([]))).toEqual({ tie: [], more: 0 });
  });
});

describe("profilePath", () => {
  it("people at /u/:id, agents at /agent/:id", () => {
    expect(profilePath(jason)).toBe("/u/u1");
    expect(profilePath(ren)).toBe("/agent/a1");
  });
});
