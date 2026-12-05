// What: MOD-CONTROLS-SPEC MC-B1/MC-B2 unit tests: the show-or-hide rules for the mod buttons (the member menu and the name
// card share them), the lengths, the dialog's words, the notices, the second-line wording and its time patterns, the bell
// rows, the date words, the return timer (never over an hour; retry 2 s after a 403's time), and the client calls.
// How to tell it works: `npm test -w apps/web -- mod-rules`.
// What makes it stale: mod-rules.ts or MOD_SENTENCES changing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOD_SENTENCES as S, type MySanction, type NotificationView, type Sanction } from "@commons/shared";
import {
  DAY, HOUR, bellWords, closeSentence, dialogTitle, doneNotice, lengthChoices, modOffer, modRefusalHelp, muteNotice, nextCheckMs, outNotice, outOf,
  reasonReady, retryAfterRefusal, seesLine, whenWords, type ModContext, type ModTarget,
} from "./mod-rules";
import { httpApi } from "../api/client";
import { mockApi } from "../api/mock";

const room = (myRole: "owner" | "mod" | "member" | "guest", extra: Partial<ModContext["room"]> = {}) => ({ id: "r1", name: "shop", myRole, ...extra });
const ctx = (myRole: "owner" | "mod" | "member" | "guest", over: Partial<ModContext> = {}): ModContext => ({ room: room(myRole), meId: "me", isMock: false, open: [], ...over });
const sam = (over: Partial<ModTarget> = {}): ModTarget => ({ type: "user", id: "sam", name: "Sam", role: "member", inRoom: true, ...over });
const muteOf = (byRole: "owner" | "mod"): Sanction => ({
  id: "s1", roomId: "r1", target: { type: "user", id: "sam", name: "Sam", isAgent: false }, kind: "mute", reason: "Spam", byRole,
  createdAt: "2031-01-01T00:00:00.000Z",
});

describe("which buttons show (MC section 1, items 2, 3, 8, 9; only the owner bans: TG 37223 item 1)", () => {
  it("the owner gets MUTE, SUSPEND and BAN; a mod MUTE and SUSPEND; a member and a guest nothing", () => {
    expect(modOffer(ctx("owner"), sam())).toEqual({ mute: true, changeMute: false, suspend: true, ban: true });
    expect(modOffer(ctx("mod"), sam())).toEqual({ mute: true, changeMute: false, suspend: true, ban: false });
    expect(modOffer(ctx("member"), sam())).toBeNull();
    expect(modOffer(ctx("guest"), sam())).toBeNull();
  });

  it("none on yourself, the owner, a mod looking at a mod, an agent, in a DM, outside a room, in mock mode", () => {
    expect(modOffer(ctx("owner"), sam({ id: "me" }))).toBeNull();
    expect(modOffer(ctx("mod"), sam({ role: "owner" }))).toBeNull();
    expect(modOffer(ctx("owner"), sam({ role: "owner" }))).toBeNull();
    expect(modOffer(ctx("mod"), sam({ role: "mod" }))).toBeNull();
    expect(modOffer(ctx("owner"), sam({ role: "mod" }))).not.toBeNull();
    expect(modOffer(ctx("owner"), sam({ type: "agent" }))).toBeNull();
    expect(modOffer(ctx("owner", { room: room("owner", { dm: true }) }), sam())).toBeNull();
    expect(modOffer(ctx("owner", { room: undefined }), sam())).toBeNull();
    expect(modOffer(ctx("owner", { isMock: true }), sam())).toBeNull();
    // A name in the floating chat's room, when the page has another room open: none (they'd act on the page's room).
    expect(modOffer(ctx("owner"), sam({ roomId: "r2" }))).toBeNull();
    expect(modOffer(ctx("owner"), sam({ roomId: "r1" }))).not.toBeNull();
  });

  it("a muted person: LIFT MUTE and CHANGE MUTE instead of MUTE (a mod only on a mod's mute); SUSPEND and BAN stay", () => {
    expect(modOffer(ctx("owner", { open: [muteOf("mod")] }), sam())).toEqual({ mute: false, muted: muteOf("mod"), changeMute: true, suspend: true, ban: true });
    expect(modOffer(ctx("mod", { open: [muteOf("mod")] }), sam())).toEqual({ mute: false, muted: muteOf("mod"), changeMute: true, suspend: true, ban: false });
    expect(modOffer(ctx("mod", { open: [muteOf("owner")] }), sam())).toEqual({ mute: false, changeMute: false, suspend: true, ban: false });
  });

  it("someone who left the room: BAN only, for the owner", () => {
    expect(modOffer(ctx("owner"), sam({ inRoom: false, role: undefined }))).toEqual({ mute: false, changeMute: false, suspend: false, ban: true });
    expect(modOffer(ctx("mod"), sam({ inRoom: false, role: undefined }))).toBeNull();
  });
});

describe("the dialog", () => {
  it("lengths: mute 1 hour preselected, suspend 1 day preselected, the owner also 30 days and (mute) until lifted; ban none", () => {
    expect(lengthChoices("mute", "mod").map((c) => [c.label, c.seconds, c.preselected])).toEqual([["1 hour", HOUR, true], ["1 day", DAY, false], ["7 days", 7 * DAY, false]]);
    expect(lengthChoices("mute", "owner").map((c) => c.seconds)).toEqual([HOUR, DAY, 7 * DAY, 30 * DAY, null]);
    expect(lengthChoices("suspend", "owner").map((c) => [c.seconds, c.preselected])).toEqual([[HOUR, false], [DAY, true], [7 * DAY, false], [30 * DAY, false]]);
    expect(lengthChoices("ban", "owner")).toEqual([]);
  });

  it("its words: the title, who the person sees (a mod, never the name), the reason's 3 characters", () => {
    expect(dialogTitle("suspend", "Sam", "shop")).toBe("SUSPEND SAM FROM #SHOP");
    expect(dialogTitle("mute", "Sam", "shop")).toBe("MUTE SAM IN #SHOP");
    expect(dialogTitle("mute", "Sam", "shop", true)).toBe("CHANGE MUTE OF SAM IN #SHOP");
    expect(seesLine("Sam", "mod")).toBe("Sam will see this reason, and that a mod did it (not your name).");
    expect(seesLine("Sam", "owner")).toContain("the room's owner");
    expect([reasonReady("ab"), reasonReady("  ab  "), reasonReady("abc"), reasonReady("x".repeat(501))]).toEqual([false, false, true, false]);
  });
});

describe("the words people read", () => {
  const now = new Date(2031, 0, 6, 12, 0); // a Monday, local time
  it("dates: under 7 days away 'Tue 9:15 PM', later 'Jan 20, 9:15 PM'", () => {
    expect(whenWords(new Date(2031, 0, 7, 21, 15).toISOString(), now)).toBe("Tue 9:15 PM");
    expect(whenWords(new Date(2031, 0, 20, 21, 15).toISOString(), now)).toBe("Jan 20, 9:15 PM");
    expect(whenWords("not a date", now)).toBe("");
  });

  it("the notices: the muted box, the suspended and banned page, the mod's short notice", () => {
    const until = new Date(2031, 0, 7, 21, 15).toISOString();
    expect(muteNotice("shop", { until, byRole: "mod", reason: "Spam" }, now)).toBe("You are muted in #shop until Tue 9:15 PM. Reason from a mod: Spam");
    expect(muteNotice("shop", { byRole: "owner", reason: "Cool off" }, now)).toBe("You are muted in #shop. Reason from the room's owner: Cool off");
    expect(outNotice("suspend", "shop", { until, byRole: "mod", reason: "Spam" }, now))
      .toBe("You were suspended from #shop until Tue 9:15 PM. Reason from a mod: Spam. You will be let back in then.");
    expect(outNotice("ban", "shop", { byRole: "owner", reason: "Abuse" }, now))
      .toBe("You were banned from #shop. Reason from the room's owner: Abuse. Only the room's owner can lift it.");
    // A reason that already ends a sentence keeps its own mark (no "Spam.." or "Stop!.").
    expect(outNotice("suspend", "shop", { until, byRole: "mod", reason: "Spam." }, now))
      .toBe("You were suspended from #shop until Tue 9:15 PM. Reason from a mod: Spam. You will be let back in then.");
    expect(outNotice("suspend", "shop", { until, byRole: "mod", reason: "Stop!  " }, now)).toContain("Reason from a mod: Stop! You will");
    expect(outNotice("ban", "shop", { byRole: "owner", reason: "He said \"no.\"" }, now)).toContain(": He said \"no.\" Only");
    expect(closeSentence("why?")).toBe("why?");
    expect(closeSentence("and so…")).toBe("and so…");
    expect(closeSentence("(see the rules)")).toBe("(see the rules).");
    expect(doneNotice("suspend", "Sam", until, now)).toBe("Sam is suspended until Tue 9:15 PM.");
    expect(doneNotice("mute", "Sam", undefined, now)).toBe("Sam is muted until you lift it.");
    expect(doneNotice("ban", "Sam", undefined, now)).toBe("Sam is banned.");
  });

  it("the second lines of section 8, the timed sentences matched by pattern", () => {
    expect(modRefusalHelp(403, S.mutedUntil("2031-01-07T21:15:00.000Z")).next).toBe("You can still read. The reason is shown where you type. The owner or a mod can lift it.");
    expect(modRefusalHelp(403, S.muted).next).toContain("You can still read");
    expect(modRefusalHelp(403, S.suspendedUntil("2031-01-07T21:15:00.000Z")).next).toBe("You will be let back in when the time is up. You don't need a new invite.");
    expect(modRefusalHelp(403, S.banned).next).toContain("Only that room's owner can lift a ban");
    expect(modRefusalHelp(404, "Room not found").next).toBe("Ask someone in the room for an invite.");
    expect(modRefusalHelp(403, S.membersAndGuestsOnly).next).toBe("Ask the room's owner.");
    expect(modRefusalHelp(400, S.banNoEnd).next).toBe("Use SUSPEND for a set time.");
    expect(modRefusalHelp(429, S.tooMany).next).toBe("The room's owner has no limit.");
    expect(modRefusalHelp(403, S.notYourself)).toEqual({ text: S.notYourself });
  });

  it("bell rows: the person's (a mod, never a name) and the owner's (the names); where a tap goes", () => {
    const base: NotificationView = { id: "n1", kind: "moderation", createdAt: "2031-01-06T12:00:00.000Z", roomId: "r1", roomName: "shop", sanctionId: "s1", byRole: "mod", reason: "Spam" };
    const until = new Date(2031, 0, 7, 21, 15).toISOString();
    expect(bellWords({ ...base, sanctionKind: "mute", sanctionWhat: "issued", until }, now)).toEqual({ text: "A mod muted you in #shop until Tue 9:15 PM.", to: "room", note: "Reason: Spam" });
    expect(bellWords({ ...base, sanctionKind: "suspend", sanctionWhat: "changed", until }, now)).toMatchObject({ text: "A mod changed your suspension in #shop. It now runs until Tue 9:15 PM.", to: "home" });
    expect(bellWords({ ...base, sanctionKind: "mute", sanctionWhat: "lifted", endReason: "sorted" }, now)).toEqual({ text: "A mod lifted your mute in #shop.", to: "room", note: "sorted" });
    expect(bellWords({ ...base, sanctionKind: "ban", sanctionWhat: "issued", byRole: "owner" }, now).text).toBe("The room's owner banned you from #shop.");
    const owners = { ...base, sanctionKind: "suspend" as const, sanctionWhat: "issued" as const, until, by: { type: "user" as const, id: "d", name: "Dana", isAgent: false }, subject: { type: "user" as const, id: "s", name: "Sam", isAgent: false } };
    expect(bellWords(owners, now)).toEqual({ text: "Dana (mod) suspended Sam from #shop until Tue 9:15 PM.", to: "home", note: "Reason: Spam" });
  });
});

describe("coming back by itself (MC section 4)", () => {
  const now = new Date("2031-01-06T12:00:00.000Z");
  const row = (over: Partial<MySanction>): MySanction => ({
    id: "s1", room: { id: "r1", name: "shop" }, kind: "suspend", reason: "Spam", byRole: "mod", createdAt: "2031-01-06T11:00:00.000Z",
    canReturn: false, appealed: false, ...over,
  });
  it("the timer is never longer than an hour, nor past the next end; ended rows don't count", () => {
    expect(nextCheckMs([], now)).toBe(3_600_000);
    expect(nextCheckMs([row({ expiresAt: "2031-02-06T12:00:00.000Z" })], now)).toBe(3_600_000); // 31 days: still an hour
    expect(nextCheckMs([row({ expiresAt: "2031-01-06T12:10:00.000Z" })], now)).toBe(601_000);
    expect(nextCheckMs([row({ expiresAt: "2031-01-06T11:00:00.000Z", endedAt: "2031-01-06T11:00:00.000Z" })], now)).toBe(3_600_000);
  });
  it("a 403 with a time (the phone's clock ran ahead): again 2 seconds after that time", () => {
    expect(retryAfterRefusal(S.suspendedUntil("2031-01-06T12:00:30.000Z"), now)).toBe(32_000);
    expect(retryAfterRefusal(S.suspendedUntil("2031-01-06T11:00:00.000Z"), now)).toBe(2000);
    expect(retryAfterRefusal(S.banned, now)).toBeUndefined();
  });
  it("ROOMS YOU ARE OUT OF: open suspensions and bans only", () => {
    expect(outOf([row({ id: "a" }), row({ id: "b", kind: "mute" }), row({ id: "c", kind: "ban" }), row({ id: "d", endedAt: "x" })]).map((r) => r.id)).toEqual(["a", "c"]);
  });
});

describe("the client calls", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("each route, ids encoded, X-Commons on writes; the mock's own list is empty", async () => {
    const calls: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method, headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    await httpApi.createSanction("r/1", { target: { type: "user", id: "u1" }, kind: "mute", reason: "Spam", duration: 3600 });
    await httpApi.listSanctions("r/1", { state: "all", before: "s/9" });
    await httpApi.listSanctions("r/1");
    await httpApi.liftSanction("r/1", "s/1", "sorted");
    await httpApi.liftSanction("r/1", "s/1");
    await httpApi.mySanctions();
    await httpApi.returnToRoom("r/1");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST /api/v1/rooms/r%2F1/sanctions", "GET /api/v1/rooms/r%2F1/sanctions?state=all&before=s%2F9", "GET /api/v1/rooms/r%2F1/sanctions",
      "POST /api/v1/rooms/r%2F1/sanctions/s%2F1/lift", "POST /api/v1/rooms/r%2F1/sanctions/s%2F1/lift", "GET /api/v1/me/sanctions",
      "POST /api/v1/rooms/r%2F1/return",
    ]);
    expect(calls.filter((c) => c.method === "POST").every((c) => c.headers["X-Commons"] === "1")).toBe(true);
    expect(JSON.parse(calls[0].body!)).toEqual({ target: { type: "user", id: "u1" }, kind: "mute", reason: "Spam", duration: 3600 });
    expect(JSON.parse(calls[3].body!)).toEqual({ reason: "sorted" });
    expect(JSON.parse(calls[4].body!)).toEqual({});
    expect(await mockApi.mySanctions()).toEqual([]);
  });
});
