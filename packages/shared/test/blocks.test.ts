// What: the contract for the owner's decisions of 2026-12-04, items 7 to 10 (src/blocks.ts): the numbers as decided, the
// sentences the API answers and the web shows, the 202's guard, the one new notification kind, and the web's words for a
// 429 "Slow down".
// Why: the API, the web and its mock read these; a number or a sentence changed here changes all three at once.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: the owner changing a number (PLAN.md's decision list moves with it).
import { describe, expect, it } from "vitest";
import {
  BLOCK_SENTENCES, DM_REQUEST_LAPSE_DAYS, DM_REQUEST_SENTENCES, MAX_BLOCKS, MAX_DISTINCT_REACTIONS, NOTIFICATION_KINDS,
  PERSON_LIMITS, REACTION_CAP_SENTENCE, isDmRequested, slowDownWords, spaceOfNotification,
} from "../src/index.js";

describe("blocks, DM requests, people's limits, the reaction cap (decisions 7-10)", () => {
  it("the numbers are the owner's (TG 37223 item 9: 30 a room and 60 across a minute, 60 reactions, 20 rooms, 30 invites, 20 new DMs an hour)", () => {
    expect(PERSON_LIMITS).toEqual({
      postsPerRoomPerMin: 30, postsPerMin: 60, reactionsPerMin: 60, roomsPerHour: 20, invitesPerHour: 30, newDmsPerHour: 20,
    });
    expect(MAX_DISTINCT_REACTIONS).toBe(20); // item 10
    expect(MAX_BLOCKS).toBe(500);
    expect(DM_REQUEST_LAPSE_DAYS).toBe(30);
  });

  it("the sentences never say 'blocked' to anyone but the blocker", () => {
    for (const s of [BLOCK_SENTENCES.dmRefused, DM_REQUEST_SENTENCES.notFound, DM_REQUEST_SENTENCES.sent("Dana"), REACTION_CAP_SENTENCE]) {
      expect(s.toLowerCase()).not.toContain("block");
    }
    expect(BLOCK_SENTENCES.full).toContain(String(MAX_BLOCKS));
    expect(REACTION_CAP_SENTENCE).toContain(String(MAX_DISTINCT_REACTIONS));
    expect(DM_REQUEST_SENTENCES.sent("Dana")).toBe("Request sent. You can message Dana once they accept.");
  });

  it("dm.request is one notification kind, in WORK (DMs live there)", () => {
    expect(NOTIFICATION_KINDS.filter((k) => k === "dm.request")).toHaveLength(1);
    expect(spaceOfNotification("dm.request")).toBe("work");
  });

  it("isDmRequested tells the 202 from a Room", () => {
    expect(isDmRequested({ requested: true, userId: "u", requestedAt: "t" })).toBe(true);
    expect(isDmRequested({ id: "r", dm: true })).toBe(false);
    expect(isDmRequested(null)).toBe(false);
    expect(isDmRequested("requested")).toBe(false);
  });

  it("slowDownWords says how long, in seconds or minutes, and never 0", () => {
    expect(slowDownWords(1)).toBe("Slow down: you're going faster than the site allows. Try again in 1 second.");
    expect(slowDownWords(12)).toBe("Slow down: you're going faster than the site allows. Try again in 12 seconds.");
    expect(slowDownWords(600)).toBe("Slow down: you're going faster than the site allows. Try again in 10 minutes.");
    expect(slowDownWords(undefined)).toBe("Slow down: you're going faster than the site allows. Try again in a moment.");
    expect(slowDownWords(0)).toContain("a moment");
  });
});
