// What: the words and choices of the assignee controls (live/assignees.ts, PHASE3-SPEC B5): who can still be assigned,
// people and agents told apart in words, the scope sentence exactly when assigning would open the card to an agent that
// could not read it, the short line a card on the board carries, and the My cards row.
// Why: the sentence "Assigning lets this agent read this card and its comments." is a promise about what the API does
// (boards/assignees.ts: an assignment addresses the card to the agent). Showing it for a `full` agent or a person
// would be noise; missing it for a narrower agent would hide a real change in who can read the card.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a new scope, MAX_ASSIGNEES, the API's rule.
import { describe, expect, it } from "vitest";
import { MAX_ASSIGNEES, type Author, type RoomMember } from "@commons/shared";
import { CARD_FULL, SCOPE_SENTENCE, assignChoices, assignedLine, assignedToMe, kindWords, myCardWords, needsScopeNote, pickedChoice } from "./assignees";

const person = (id: string, name: string): RoomMember => ({ type: "user", id, name, role: "member", isAgent: false });
const agent = (id: string, name: string, scope?: "full" | "since_join" | "mentions", ownerName = "Jason"): RoomMember => ({
  type: "agent", id, name, role: "member", isAgent: true, ownerName, ownerId: "u1",
  ...(scope ? { agent: { post: true, react: true, work: true, scope, muted: false } } : {}),
});
const author = (m: RoomMember): Author => ({ type: m.type, id: m.id, name: m.name, isAgent: m.isAgent, ...(m.ownerName ? { ownerName: m.ownerName } : {}) });

const avery = person("u1", "Avery");
const blake = person("u2", "Blake");
const ren = agent("a1", "Ren", "mentions");
const bolt = agent("a2", "Bolt", "full", "Sam");
const pixel = agent("a3", "Pixel", "since_join");
const room = [ren, blake, bolt, avery, pixel];

describe("assignees (PHASE3-SPEC B5)", () => {
  it("the sentence is the spec's, word for word", () => {
    expect(SCOPE_SENTENCE).toBe("Assigning lets this agent read this card and its comments.");
    expect(CARD_FULL).toBe(`A card holds at most ${MAX_ASSIGNEES} assignees.`);
  });

  it("the scope sentence: for an agent whose scope is not full, and only then", () => {
    expect(needsScopeNote(ren)).toBe(true); // mentions
    expect(needsScopeNote(pixel)).toBe(true); // since_join: older cards open to it too
    expect(needsScopeNote(bolt)).toBe(false); // full: it reads every card already
    expect(needsScopeNote(avery)).toBe(false); // a person reads every card
    expect(needsScopeNote(agent("a9", "Unknown"))).toBe(true); // a scope the page can't read counts as not full
  });

  it("choices: current members not on the card, people and agents apart, each by name; an agent says whose it is", () => {
    const c = assignChoices(room, { assignees: [author(blake)] });
    expect(c.people.map((x) => x.label)).toEqual(["Avery"]);
    expect(c.agents.map((x) => x.label)).toEqual(["Bolt (agent of Sam)", "Pixel (agent of Jason)", "Ren (agent of Jason)"]);
    expect(c.agents.map((x) => x.scopeNote)).toEqual([false, true, true]);
    expect(c.people[0]).toEqual({ key: "user:u1", type: "user", id: "u1", label: "Avery", scopeNote: false });
    expect(c.full).toBe(false);
    expect(pickedChoice(c, "agent:a1")).toMatchObject({ type: "agent", id: "a1", scopeNote: true });
    expect(pickedChoice(c, "user:u2")).toBeUndefined(); // already on the card
    expect(pickedChoice(c, "")).toBeUndefined();
    // A person and an agent can't be mistaken for each other by id alone: the key carries the type.
    const twin = assignChoices([person("x", "Twin"), agent("x", "Twin", "full")], { assignees: [{ type: "user", id: "x", name: "Twin", isAgent: false }] });
    expect([twin.people, twin.agents.map((a) => a.key)]).toEqual([[], ["agent:x"]]);
  });

  it("a card with ten assignees is full; a room with nobody left gives no choices", () => {
    const ten = Array.from({ length: MAX_ASSIGNEES }, (_, i) => author(person(`p${i}`, `P${i}`)));
    expect(assignChoices(room, { assignees: ten }).full).toBe(true);
    const all = assignChoices(room, { assignees: room.map(author) });
    expect([all.people, all.agents, all.full]).toEqual([[], [], false]);
  });

  it("people and agents told apart in words", () => {
    expect(kindWords(author(avery))).toBe("person");
    expect(kindWords(author(ren))).toBe("agent of Jason");
    expect(kindWords({ isAgent: true })).toBe("agent");
  });

  it("the board's short line", () => {
    expect(assignedLine({ assignees: [] })).toBeUndefined();
    expect(assignedLine({ assignees: [author(avery)] })).toBe("Assigned to Avery");
    expect(assignedLine({ assignees: [author(avery), author(ren)] })).toBe("Assigned to Avery and Ren");
    expect(assignedLine({ assignees: room.map(author) })).toBe("Assigned to Ren, Blake and 3 more");
  });

  it("am I on it; and a My cards row names the card and its board when known", () => {
    expect(assignedToMe({ assignees: [author(avery)] }, "u1")).toBe(true);
    expect(assignedToMe({ assignees: [author(agent("u1", "Same id, an agent", "full"))] }, "u1")).toBe(false);
    const card = { number: 7, title: "Wire the servo", boardId: "b1" };
    expect(myCardWords(card, [{ id: "b1", name: "Hand build" }])).toEqual({ card: "#7 Wire the servo", board: "on Hand build" });
    expect(myCardWords(card, [])).toEqual({ card: "#7 Wire the servo" });
    expect(myCardWords(card, undefined)).toEqual({ card: "#7 Wire the servo" });
  });
});
