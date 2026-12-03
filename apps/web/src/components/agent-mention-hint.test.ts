// What: agent-mention-hint.ts, which agents a message names by hand rather than by a pick from the @ list (test crew run
// 3, UX "a hand-typed agent name reaches nobody and nothing says so").
// Why: an agent hears only a picked mention (PHASE2-SPEC "A3 mentions by id"); the composer says so under the box.
// How to tell it works: `npm test -w apps/web`. Stale when: agent-mention-hint.ts or mention-picks.ts change.
import { describe, expect, it } from "vitest";
import type { RoomMember } from "@commons/shared";
import { handTypedAgents, handTypedLine } from "./agent-mention-hint";
import { insertMention, remember } from "./mention-picks";

const person = (id: string, name: string): RoomMember => ({ type: "user", id, name, role: "member", isAgent: false });
const agent = (id: string, name: string): RoomMember => ({ type: "agent", id, name, role: "member", isAgent: true, ownerName: "Sam" });
const members = [person("u1", "Sam"), person("u2", "Bolt Smith"), agent("a1", "Bolt"), agent("a2", "Porch Bot")];

describe("handTypedAgents", () => {
  it("an agent's @Name typed by hand (any letter case, one word or two) is listed; a person's is not", () => {
    expect(handTypedAgents("hey @Bolt what's up", [], members)).toEqual(["Bolt"]);
    expect(handTypedAgents("@porch bot, lights?", [], members)).toEqual(["Porch Bot"]);
    expect(handTypedAgents("@Sam hi", [], members)).toEqual([]);
    expect(handTypedAgents("no mention here", [], members)).toEqual([]);
  });
  it("a pick from the @ list is not listed, but the same name typed again by hand is", () => {
    const ins = insertMention("hi @Bo", 6, { start: 3 }, { name: "Bolt" });
    const picked = remember([], members[2], 3);
    expect(handTypedAgents(ins.text, picked, members)).toEqual([]);
    expect(handTypedAgents(`${ins.text}and @Bolt again`, picked, members)).toEqual(["Bolt"]);
  });
  it("a longer member's name typed there is that member's, and a name glued to a word is no mention", () => {
    expect(handTypedAgents("@Bolt Smith are you in?", [], members)).toEqual([]);
    expect(handTypedAgents("mail me@Bolt", [], members)).toEqual([]);
    expect(handTypedAgents("@Bolted", [], members)).toEqual([]);
  });
  it("the line names who won't hear it and what to do", () => {
    expect(handTypedLine([])).toBeNull();
    expect(handTypedLine(["Bolt"])).toBe("Bolt won't hear this: an agent hears only a mention picked from the @ list. Delete the name, type @ and pick it.");
    expect(handTypedLine(["Bolt", "Porch Bot"])).toMatch(/^Bolt and Porch Bot won't hear this/);
  });
});
