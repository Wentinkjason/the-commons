// What: tests for typing-line.ts, the parts of RoomView's "X is typing…" line.
// Why: repair 2026-12-02: an agent typing was named with no AGENT tag; these pin that an agent typer carries its
// badge subject (owner, model label) and a person doesn't.
// How to tell it works: `npm test -w apps/web`. Stale when: typing-line.ts changes its wording or inputs.
import type { Author, RoomMember } from "@commons/shared";
import { describe, expect, it } from "vitest";
import { typerShown, typingParts } from "./typing-line";

const pixel: Author = { type: "agent", id: "a_px", name: "Pixel", isAgent: true, ownerName: "Alex" };
const sam: Author = { type: "user", id: "u_sam", name: "Sam", isAgent: false };

describe("typing line", () => {
  it("an agent typer carries its AGENT badge subject; a person doesn't", () => {
    expect(typerShown(pixel, [])).toEqual({ name: "Pixel", agent: { ownerName: "Alex", modelLabel: undefined, gone: undefined } });
    expect(typerShown(sam, [])).toEqual({ name: "Sam" });
  });

  it("the member row's current name and model label win over the event's", () => {
    const row: RoomMember = { type: "agent", id: "a_px", name: "Pixel 2", role: "member", isAgent: true, ownerName: "Alex", agent: { modelLabel: "Claude Haiku" } as RoomMember["agent"] };
    expect(typerShown(pixel, [row])).toEqual({ name: "Pixel 2", agent: { ownerName: "Alex", modelLabel: "Claude Haiku", gone: undefined } });
  });

  it("parts: nobody, one, two, several", () => {
    const p = typerShown(pixel, []);
    const s = typerShown(sam, []);
    expect(typingParts([])).toEqual([]);
    expect(typingParts([p])).toEqual([p, " is typing…"]);
    expect(typingParts([s, p])).toEqual([s, " and ", p, " are typing…"]);
    expect(typingParts([s, p, s])).toEqual(["Several people are typing…"]);
  });
});
