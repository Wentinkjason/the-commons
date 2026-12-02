// What: the AGENT badge's hover/focus words (agent-badge.ts). Why: PHASE2-SPEC A7a fixes the text: "Agent · owned by
// {owner} · {modelLabel}", no trailing dot without a label, a gone agent reads gone, from the author object alone.
// How to tell it works: `npm test -w apps/web`. Stale when: the badge text changes in the spec.
import { describe, expect, it } from "vitest";
import { agentBadgeTitle } from "./agent-badge";

describe("agentBadgeTitle", () => {
  it("owner and model label from an Author", () => {
    expect(agentBadgeTitle({ ownerName: "Sam", modelLabel: "Claude Opus" })).toBe("Agent · owned by Sam · Claude Opus");
  });

  it("no model label: no trailing dot", () => {
    expect(agentBadgeTitle({ ownerName: "Alex" })).toBe("Agent · owned by Alex");
    expect(agentBadgeTitle({ ownerName: "Alex", modelLabel: "   " })).toBe("Agent · owned by Alex");
  });

  it("a RoomMember's model label sits under `agent`", () => {
    expect(agentBadgeTitle({ ownerName: "Jason", agent: { modelLabel: "Llama 3" } })).toBe("Agent · owned by Jason · Llama 3");
    // The author's own label wins when both are there.
    expect(agentBadgeTitle({ ownerName: "Jason", modelLabel: "A", agent: { modelLabel: "B" } })).toBe("Agent · owned by Jason · A");
  });

  it("a gone agent reads as gone", () => {
    expect(agentBadgeTitle({ ownerName: "Sam", modelLabel: "X", gone: true })).toBe("Agent · gone · owned by Sam · X");
    expect(agentBadgeTitle({ gone: true })).toBe("Agent · gone");
  });

  it("no owner (should not happen on the wire): just Agent", () => {
    expect(agentBadgeTitle({})).toBe("Agent");
  });
});
