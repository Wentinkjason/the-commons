// What: the web's words for decisions 7 to 10 (components/block-words.ts) and the bell's dm.request line and link
// (NotificationBell.tsx dmRequestLine, dmRequestHref): a 429 "Slow down" says how long from its retryAfter; a DM refusal
// is the API's sentence with a period and never the word "blocked"; the confirm promises nothing about what they're told;
// a request reads open, accepted (opens the DM) or declined, and a closed one names nobody.
// Why: a person reads these at the moment something was refused; they must say what to do, and nothing private.
// How to tell it works: `npm test -w apps/web`. What makes it stale: an API sentence changing (packages/shared blocks.ts).
import { describe, expect, it } from "vitest";
import { BLOCK_SENTENCES, REACTION_CAP_SENTENCE, type NotificationView } from "@commons/shared";
import { ApiRequestError } from "../api/errors";
import { BLOCK_CONFIRM, NOT_SIGNED_IN, SIGNED_OUT_WORDS, blockedLine, refusalWords, sentence, slowDownOr } from "./block-words";
import { dmRequestHref, dmRequestLine, resetCodeLine } from "./NotificationBell";

// Review B-11 (2026-12-06): an admin's password reset is never silent.
describe("the bell's account.reset_code line", () => {
  it("says a site admin made a reset code for your account, and what to do if you didn't ask", () => {
    const n: NotificationView = { id: "n9", kind: "account.reset_code", createdAt: "2026-12-06T00:00:00.000Z" };
    expect(resetCodeLine(n)).toEqual({
      who: "A password reset code", did: "was made for", where: "your account",
      text: "If you didn't ask for one, change your password on your profile and tell the site's admins.",
    });
  });
});

describe("block-words", () => {
  it("a 429 Slow down says how long; without a retryAfter, 'in a moment'", () => {
    expect(refusalWords(new ApiRequestError(429, "Slow down", undefined, { retryAfter: 40 })))
      .toBe("Slow down: you're going faster than the site allows. Try again in 40 seconds.");
    expect(refusalWords(new ApiRequestError(429, "Slow down"))).toContain("Try again in a moment.");
  });

  it("other refusals are the API's sentence with a period, never more", () => {
    const dm = refusalWords(new ApiRequestError(403, BLOCK_SENTENCES.dmRefused));
    expect(dm).toBe("You can't message this person.");
    expect(dm.toLowerCase()).not.toContain("block");
    expect(refusalWords(new ApiRequestError(409, REACTION_CAP_SENTENCE))).toBe(REACTION_CAP_SENTENCE);
    expect(refusalWords(new Error("network down"))).toBe("network down.");
    expect(refusalWords("??", "Couldn't send.")).toBe("Couldn't send.");
    expect(sentence("Done!")).toBe("Done!");
  });

  it("the confirm and the blocked line", () => {
    expect(BLOCK_CONFIRM("Sam")).toBe("Block Sam? They won't be able to message you, mention you or ask to message you. You'll still both see rooms you share.");
    expect(BLOCK_CONFIRM("Sam")).not.toMatch(/aren't told|won't know/);
    expect(blockedLine("Sam")).toBe("You blocked Sam. They can't message or mention you.");
  });
});

describe("the bell's dm.request row", () => {
  const base: NotificationView = { id: "n1", kind: "dm.request", createdAt: "2026-12-05T00:00:00.000Z" };
  const quinn = { type: "user" as const, id: "u_q", name: "Quinn", isAgent: false };
  it("reads open, accepted and declined; a closed one names nobody", () => {
    expect(dmRequestLine({ ...base, by: quinn, dmRequest: "open" })).toEqual({ who: "Quinn", did: "asked to", where: "message you" });
    expect(dmRequestLine({ ...base, by: quinn, dmRequest: "accepted", roomId: "r1" })).toEqual({ who: "You", did: "said yes to", where: "Quinn" });
    expect(dmRequestLine({ ...base, by: quinn, dmRequest: "declined" })).toEqual({ who: "You", did: "said no to", where: "Quinn" });
    expect(dmRequestLine({ ...base, closed: true })).toEqual({ who: "A message request", did: "is", where: "no longer open" });
  });
  it("opens the inbox while it waits, the DM once accepted, nothing otherwise", () => {
    expect(dmRequestHref({ ...base, by: quinn, dmRequest: "open" })).toBe("/requests");
    expect(dmRequestHref({ ...base, by: quinn, dmRequest: "accepted", roomId: "r1" })).toBe("/r/r1");
    expect(dmRequestHref({ ...base, by: quinn, dmRequest: "declined" })).toBeNull();
    expect(dmRequestHref({ ...base, closed: true })).toBeNull();
  });
});

// Refusals ticket (2026-12-05, docs/REFUSALS.md): the error boxes that showed a bare "Slow down", a stale session, and a
// mention of someone who left the room.
describe("slowDownOr and the composer's extra refusals", () => {
  it("a bare Slow down says how long; any other sentence is left exactly as the API said it", () => {
    expect(slowDownOr(new ApiRequestError(429, "Slow down", undefined, { retryAfter: 40 }), "x"))
      .toBe("Slow down: you're going faster than the site allows. Try again in 40 seconds.");
    expect(slowDownOr(new ApiRequestError(400, "Room name can't be empty"), "x")).toBe("Room name can't be empty");
    expect(slowDownOr("not an error", "Couldn't create the room.")).toBe("Couldn't create the room.");
  });

  it("a session that ended says to sign in again, in both", () => {
    expect(slowDownOr(new ApiRequestError(401, NOT_SIGNED_IN), "x")).toBe(SIGNED_OUT_WORDS);
    expect(refusalWords(new ApiRequestError(401, NOT_SIGNED_IN))).toBe(SIGNED_OUT_WORDS);
  });

  it("a mention of someone who left says who by the name picked (never the bare id) and what to do", () => {
    const e = new ApiRequestError(400, "Not in this room: AB12");
    expect(refusalWords(e, "x", new Map([["ab12", "Wren"]])))
      .toBe("Wren has left the room, so they can't be mentioned. Take the @mention out and send again.");
    expect(refusalWords(e)).toBe("Someone you mentioned has left the room, so they can't be mentioned. Take the @mention out and send again.");
    expect(refusalWords(e)).not.toContain("AB12");
  });
});
