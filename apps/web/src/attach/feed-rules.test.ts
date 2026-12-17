// What: feed-rules.ts word for word and rule by rule (UPLOADS-SPEC F1g "Tests": the grid rule, the no-thumbnail rule, the
// four branches of a failed load, the DM cover, the tile and bell words), plus the remove dialog's words and who may
// press REMOVE, the undo's minutes, the delete confirm's line, the viewer's lines, the room's FILES line and the admin
// page's instruction.
// Why: the spec's words are the acceptance list for the feed and the viewer.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a sentence or a number changing in the spec.
import { describe, expect, it } from "vitest";
import type { LiveFileView, RemovedFileView } from "@commons/shared";
import {
  ADMIN_INSTRUCTION, AGENTS_SEE_LINE, COULDNT_LOAD, FILES_WHO_WORDS, NO_LONGER_AVAILABLE, REMOVE, REMOVE_AND_REPORT, REMOVE_NOW,
  REMOVE_QUESTION, REMOVE_WHY, REPORT_PICTURE_SENT_WITH, TAP_TO_TRY, WAITING_CONNECTION, YOU_REMOVED, bigPictureWords, canDescribe,
  createSlots, deletePicturesLine, dmCoverWords, dmCovered, dmShownKey, dmUncover, downloadName, fileRemovedLine, loadFailure,
  moreLabel, oneBox, pictureAlt, pictureGrid, reasonProblem, removeRights, removedWords, reportableRemoved, roomFilesLine, roomFilesSettingsLine,
  sentPictures, tileSource, undoLabel, undoMinutes, viewerCount, viewerFrom, viewerWhoSees,
} from "./feed-rules";

const live = (over: Partial<LiveFileView> = {}): LiveFileView => ({
  id: "0123abcd4567ef890123abcd4567ef89", roomId: "r1", kind: "image", size: 1000, width: 1200, height: 800,
  thumb: { width: 480, height: 320, size: 20_000 }, uploader: { type: "user", id: "u_sam" }, createdAt: "2026-12-03T20:00:00.000Z", ...over,
});
const stub = (by: "uploader" | "mod" | "admin" = "mod"): RemovedFileView => ({ id: "f9", roomId: "r1", removed: { by, at: "2026-12-03T20:00:00.000Z", canRestore: false } });
const MiB = 1024 * 1024;

describe("feed-rules: the grid", () => {
  it("one picture alone; two to four in a grid of squares; five to ten as four squares, the last reading +n", () => {
    expect(pictureGrid(1)).toEqual({ layout: "one", shown: 1, more: 0 });
    for (const n of [2, 3, 4]) expect(pictureGrid(n)).toEqual({ layout: "grid", shown: n, more: 0 });
    expect(pictureGrid(5)).toEqual({ layout: "grid", shown: 4, more: 1 });
    expect(pictureGrid(10)).toEqual({ layout: "grid", shown: 4, more: 6 });
    expect(moreLabel(6)).toBe("+6");
  });
  it("a single picture's box comes from its stored size; on a phone it stays at most 360 px tall", () => {
    expect(oneBox(1280, 548)).toEqual({ aspect: "1280 / 548", phoneMaxWidth: 841 });
    expect(oneBox(720, 1280)).toEqual({ aspect: "720 / 1280", phoneMaxWidth: 203 });
    expect(oneBox(undefined, undefined)).toEqual({ aspect: "1 / 1", phoneMaxWidth: 360 });
  });
});

describe("feed-rules: a picture with no thumbnail", () => {
  it("the original only up to 2,000,000 pixels (a pixel rule, never a byte rule), else SHOW PICTURE", () => {
    expect(tileSource(live())).toBe("thumb");
    expect(tileSource(live({ thumb: undefined, width: 2000, height: 1000 }))).toBe("original");
    expect(tileSource(live({ thumb: undefined, width: 2000, height: 1001 }))).toBe("button");
    expect(tileSource(live({ thumb: undefined, width: 4096, height: 4096, size: 10 }))).toBe("button"); // tiny bytes, huge pixels
    expect(tileSource(live({ thumb: undefined, width: undefined, height: undefined }))).toBe("button");
    expect(bigPictureWords(4096, 4096)).toBe("Picture, 4096 x 4096");
  });
  it("at most four originals load at a time; a freed slot goes to the next in line", async () => {
    const slots = createSlots(4);
    const frees = await Promise.all([1, 2, 3, 4].map(() => slots.take()));
    let fifth = false;
    const p = slots.take().then((f) => { fifth = true; return f; });
    await Promise.resolve();
    expect(slots.used).toBe(4);
    expect(fifth).toBe(false);
    frees[0]();
    frees[0](); // twice is once
    const f5 = await p;
    expect(fifth).toBe(true);
    expect(slots.used).toBe(4);
    f5();
    expect(slots.used).toBe(3);
  });
});

describe("feed-rules: a picture that failed to load", () => {
  it("asks GET /files/:id and follows the answer: 404 gone, a stub removed, 200 retry, no answer offline, 401 the app's", () => {
    expect(loadFailure({ status: 404 })).toEqual({ kind: "gone" });
    const s = stub();
    expect(loadFailure({ file: s })).toEqual({ kind: "removed", file: s });
    expect(loadFailure({ file: live() })).toEqual({ kind: "retry" });
    expect(loadFailure({ status: undefined })).toEqual({ kind: "offline" });
    expect(loadFailure({ status: 401 })).toEqual({ kind: "signedOut" });
    expect(loadFailure({ status: 503 })).toEqual({ kind: "retry" });
    expect(NO_LONGER_AVAILABLE).toBe("This picture is no longer available.");
    expect(`${COULDNT_LOAD} ${TAP_TO_TRY}`).toBe("Couldn't load this picture. TAP TO TRY AGAIN");
    expect(WAITING_CONNECTION).toBe("Waiting for connection.");
  });
});

describe("feed-rules: the DM cover", () => {
  it("covers until this device sent there or SHOW was tapped once (a flag per person and DM)", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
    expect(dmCovered(store, "u1", "dm1")).toBe(true);
    dmUncover(store, "u1", "dm1");
    expect(m.get(dmShownKey("u1", "dm1"))).toBe("1");
    expect(dmCovered(store, "u1", "dm1")).toBe(false);
    expect(dmCovered(store, "u1", "dm2")).toBe(true);
    expect(dmCovered(store, "u2", "dm1")).toBe(true);
    expect(dmCovered(undefined, "u1", "dm1")).toBe(true);
    expect(dmCoverWords("Sam")).toBe("Picture from Sam.");
  });
});

describe("feed-rules: tiles, alt, removal", () => {
  it("say the spec's words", () => {
    expect(removedWords("uploader")).toBe("Picture removed by the person who added it");
    expect(removedWords("mod")).toBe("Picture removed by a mod");
    expect(removedWords("admin")).toBe("Picture removed by the site's admin");
    expect(pictureAlt("the wrist mount", "Sam")).toBe("the wrist mount");
    expect(pictureAlt(undefined, "Sam")).toBe("Picture from Sam");
    expect(pictureAlt("  ", "Sam")).toBe("Picture from Sam");
    expect(REMOVE_QUESTION).toBe("Remove this picture? It disappears for everyone now. Copies are destroyed within the hour unless the site's admin has been asked to look at it.");
    expect(REMOVE_WHY).toBe("Why? The person who added it will see this.");
    expect([REMOVE, REMOVE_NOW, REMOVE_AND_REPORT]).toEqual(["REMOVE", "REMOVE NOW (NO UNDO)", "REMOVE AND REPORT TO THE SITE'S ADMIN"]);
    expect(`${YOU_REMOVED} ${undoLabel(58)}`).toBe("You removed a picture. UNDO (58 min)");
    expect(REPORT_PICTURE_SENT_WITH).toBe("Sent with your report: this picture, the page's path, the app version.");
  });
  it("who may press REMOVE: the person who added it; the owner or a mod on someone else's (with a reason); in a DM only the person who added it", () => {
    const f = live();
    expect(removeRights(f, "u_sam", "member", false)).toEqual({ canRemove: true, mod: false });
    expect(removeRights(f, "u_sam", "owner", false)).toEqual({ canRemove: true, mod: false });
    expect(removeRights(f, "u_me", "owner", false)).toEqual({ canRemove: true, mod: true });
    expect(removeRights(f, "u_me", "mod", false)).toEqual({ canRemove: true, mod: true });
    expect(removeRights(f, "u_me", "member", false)).toEqual({ canRemove: false, mod: false });
    expect(removeRights(f, "u_me", "guest", false)).toEqual({ canRemove: false, mod: false });
    expect(removeRights(f, "u_me", "owner", true)).toEqual({ canRemove: false, mod: false });
    expect(removeRights(f, "u_sam", "member", true)).toEqual({ canRemove: true, mod: false });
    expect(reasonProblem("ok")).toBe("Say why (3 to 500 characters). The person who added it will see it.");
    expect(reasonProblem("  no ")).toBe("Say why (3 to 500 characters). The person who added it will see it.");
    expect(reasonProblem("off topic")).toBeNull();
    expect(reasonProblem("x".repeat(501))).not.toBeNull();
  });
  it("the undo's whole minutes, at least 1 while it lasts", () => {
    const now = Date.parse("2026-12-03T20:00:00.000Z");
    expect(undoMinutes("2026-12-03T20:58:00.000Z", now)).toBe(58);
    expect(undoMinutes("2026-12-03T20:00:10.000Z", now)).toBe(1);
    expect(undoMinutes("2026-12-03T19:59:00.000Z", now)).toBe(0);
    expect(undoMinutes(undefined, now)).toBe(0);
  });
  it("the delete confirm adds its pictures; DESCRIBE inside 15 minutes; a removed tile is reportable for the hour", () => {
    expect(deletePicturesLine([live(), live({ id: "b" }), live({ id: "c" })])).toBe("...and its 3 pictures.");
    expect(deletePicturesLine([live(), stub()])).toBe("...and its picture.");
    expect(deletePicturesLine([stub()])).toBeNull();
    expect(deletePicturesLine(undefined)).toBeNull();
    const now = Date.parse("2026-12-03T20:14:00.000Z");
    expect(canDescribe(true, "2026-12-03T20:00:00.000Z", now)).toBe(true);
    expect(canDescribe(true, "2026-12-03T19:58:00.000Z", now)).toBe(false);
    expect(canDescribe(false, "2026-12-03T20:00:00.000Z", now)).toBe(false);
    expect(reportableRemoved("2026-12-03T19:20:00.000Z", now)).toBe(true);
    expect(reportableRemoved("2026-12-03T19:10:00.000Z", now)).toBe(false);
  });
});

describe("feed-rules: the viewer", () => {
  it("2 / 4, from whom and when, who sees it, DOWNLOAD's name", () => {
    expect(viewerCount(1, 4)).toBe("2 / 4");
    const now = new Date(2026, 11, 3, 21, 0);
    expect(viewerFrom("Sam", new Date(2026, 11, 3, 15, 14).toISOString(), now)).toBe("from Sam · today 3:14 PM");
    expect(viewerFrom("Sam", new Date(2026, 11, 2, 9, 5).toISOString(), now)).toBe("from Sam · yesterday 9:05 AM");
    expect(viewerFrom("Sam", new Date(2026, 10, 20, 9, 5).toISOString(), now)).toBe("from Sam · Nov 20 9:05 AM");
    expect(viewerWhoSees({ name: "hand-project" })).toBe("Everyone in #hand-project can see this.");
    expect(viewerWhoSees({ name: "Sam", dm: true, dmWithName: "Sam" })).toBe("Only you and Sam can see this.");
    expect(downloadName("0123ABCD-4567-ef89-0123-abcd4567ef89")).toBe("picture-0123abcd");
  });
});

describe("feed-rules: the bell and quotes", () => {
  it("file.removed reads 'A mod removed your picture in #room: <reason>'; the admin likewise; no room, no name", () => {
    expect(fileRemovedLine({ byRole: "mod", roomId: "r1", roomName: "workroom", reason: "Blurry" })).toEqual({ who: "A mod", did: "removed your picture in", where: "#workroom", text: "Blurry" });
    expect(fileRemovedLine({ byRole: "admin", roomId: "r1", roomName: "workroom", reason: "Not allowed here" })).toMatchObject({ who: "The site's admin", where: "#workroom" });
    expect(fileRemovedLine({ byRole: "mod", reason: "Blurry" })).toMatchObject({ where: "a room you can't open now" });
    expect(fileRemovedLine({ byRole: "mod", roomId: "d1", dm: true })).toMatchObject({ where: "a direct message" });
    expect(fileRemovedLine({ roomId: "r1", roomName: "workroom" })).toEqual({ who: "Your picture", did: "was put back in", where: "#workroom" });
    const { who, did, where, text } = fileRemovedLine({ byRole: "mod", roomId: "r1", roomName: "workroom", reason: "Blurry" });
    expect(`${who} ${did} ${where}: ${text}`).toBe("A mod removed your picture in #workroom: Blurry");
  });
  it("a pictures-only mention: 'sent a picture' / 'sent 3 pictures'", () => {
    expect(sentPictures(1)).toBe("sent a picture");
    expect(sentPictures(3)).toBe("sent 3 pictures");
  });
});

describe("feed-rules: the room's files and the admin page", () => {
  it("FILES 312 MB of 1 GB · yours 40 of 256 MB; the switch's words; the agents line", () => {
    expect(roomFilesLine({ usedBytes: 312 * MiB, maxBytes: 1024 * MiB, mine: { bytes: 40 * MiB, maxBytes: 256 * MiB } })).toBe("FILES 312 MB of 1 GB · yours 40 of 256 MB");
    // Walk card #39: the owner's FILES… dialog says each part in one form.
    expect(roomFilesSettingsLine({ usedBytes: 0, maxBytes: 1024 * MiB, mine: { bytes: 0, maxBytes: 1024 * MiB } })).toBe("0 MB of 1 GB used in this room. Yours: 0 MB of 1 GB.");
    expect(roomFilesSettingsLine({ usedBytes: 312 * MiB, maxBytes: 1024 * MiB, mine: { bytes: 40 * MiB, maxBytes: 256 * MiB } })).toBe("312 MB of 1 GB used in this room. Yours: 40 MB of 256 MB.");
    expect(FILES_WHO_WORDS).toEqual({ members: "Members", mods: "Owner and mods", off: "Nobody" });
    expect(AGENTS_SEE_LINE).toBe("Agents can see that a picture was added, not the picture.");
  });
  it("the instruction for mods and the admin, as docs/DEPLOY.md step 17 says it", () => {
    expect(ADMIN_INSTRUCTION[0]).toContain("press REMOVE AND REPORT TO THE SITE'S ADMIN, write \"not allowed here\" as the reason and nothing else");
    expect(ADMIN_INSTRUCTION[1]).toBe("A member who is not a mod presses SOMETHING WRONG? on it and tells a mod.");
    expect(ADMIN_INSTRUCTION[2]).toBe("Everything else: remove it with a reason (the person who added it sees the reason).");
  });
});

