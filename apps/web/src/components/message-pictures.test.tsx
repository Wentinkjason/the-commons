// What: MessagePictures.tsx rendered to HTML (UPLOADS-SPEC F1g): one picture's box reserved from its stored size, the
// thumbnail from api.fileUrl with loading="lazy" and decoding="async" and its alt; two to four in the grid; ten as four
// squares with "+6"; a picture with no thumbnail (a small original waits for a slot, a big one is "Picture, 4096 x 4096"
// with SHOW PICTURE); the removed tiles' words and UNDO (n min); the DM cover and my own picture uncovered there; a
// deleted message draws nothing. Also the room feed's file events (live/room-feed.ts) swapping a tile and the delete
// confirm's line through applyEdit.
// Why: the markup a person sees, without a browser (no jsdom here); e2e/files.mjs clicks it.
// How to tell it works: `npm test -w apps/web`. What makes it stale: MessagePictures' markup or words.
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import type { FileView, LiveFileView, MessageView, RemovedFileView } from "@commons/shared";
import { MessagePictures, type PicturesContext } from "./MessagePictures";
import { applyEdit, applyFile } from "../live/messages";

const id = (n: number) => `${String(n).padStart(8, "0")}${"a".repeat(24)}`;
const pic = (n: number, over: Partial<LiveFileView> = {}): LiveFileView => ({
  id: id(n), roomId: "r1", kind: "image", size: 1000, width: 1280, height: 548, thumb: { width: 480, height: 206, size: 9000 },
  uploader: { type: "user", id: "u_sam" }, createdAt: "2026-12-03T20:00:00.000Z", ...over,
});
const msg = (attachments: FileView[], over: Partial<MessageView> = {}): MessageView => ({
  id: "m1", roomId: "r1", author: { type: "user", id: "u_sam", name: "Sam", isAgent: false }, body: "", createdAt: "2026-12-03T20:00:00.000Z", attachments, ...over,
});
const ctx = (over: Partial<PicturesContext> = {}): PicturesContext => ({
  meId: "u_me", roomId: "r1", onFile: () => undefined, onOpen: () => undefined, onReport: () => undefined, onRestored: () => undefined,
  onSignedOut: () => undefined, ...over,
});
const html = (m: MessageView, c = ctx()) => renderToString(<MessagePictures m={m} authorName="Sam" ctx={c} />).replace(/<!-- -->/g, "");

describe("MessagePictures: the feed's pictures", () => {
  it("one picture: its box reserved from the stored size, the thumbnail lazy and async, the alt", () => {
    const h = html(msg([pic(1, { alt: "the wrist mount" })]));
    expect(h).toContain('class="pics pics-one"');
    expect(h).toContain("--ar:1280 / 548");
    expect(h).toContain("--phone-w:841px");
    expect(h).toContain(`src="/api/v1/files/${id(1)}/thumb"`);
    expect(h).toContain('loading="lazy"');
    expect(h).toContain('decoding="async"');
    expect(h).toContain('alt="the wrist mount"');
    expect(html(msg([pic(1)]))).toContain('alt="Picture from Sam"');
  });
  it("two to four: a grid of squares; ten: four squares, the last reading +6", () => {
    const three = html(msg([pic(1), pic(2), pic(3)]));
    expect(three).toContain("pics pics-grid");
    expect(three.match(/class="pic-tile"/g)).toHaveLength(3);
    const ten = html(msg(Array.from({ length: 10 }, (_, i) => pic(i + 1))));
    expect(ten.match(/class="pic-tile"/g)).toHaveLength(4);
    expect(ten).toContain(">+6<");
    expect(ten).toContain("Open picture 4 of 10 and 6 more");
  });
  it("no thumbnail: a small original waits for its slot (never a thumbnail address); a big one is a tile with SHOW PICTURE", () => {
    const small = html(msg([pic(1, { thumb: undefined, width: 1600, height: 1200 })]));
    expect(small).not.toContain("/thumb");
    expect(small).not.toContain("SHOW PICTURE");
    const big = html(msg([pic(1, { thumb: undefined, width: 4096, height: 4096 })]));
    expect(big).toContain("Picture, 4096 x 4096");
    expect(big).toContain(">SHOW PICTURE<");
    expect(big).not.toContain("<img");
  });
  it("removed tiles say who removed it; UNDO (n min) only for a reader who may undo it", () => {
    const at = new Date().toISOString();
    const s = (by: "uploader" | "mod" | "admin", extra: Partial<RemovedFileView["removed"]> = {}): RemovedFileView => ({ id: id(9), roomId: "r1", removed: { by, at, canRestore: false, ...extra } });
    expect(html(msg([s("uploader")]))).toContain("Picture removed by the person who added it");
    expect(html(msg([s("mod")]))).toContain("Picture removed by a mod");
    const admin = html(msg([s("admin")]));
    expect(admin).toContain("Picture removed by the site&#x27;s admin");
    expect(admin).not.toContain("Something wrong?"); // the admin's removal: nothing left to report
    expect(html(msg([s("mod")]))).toContain(">Something wrong?<");
    const undo = html(msg([s("mod", { canRestore: true, restoreUntil: new Date(Date.now() + 58 * 60_000 - 1000).toISOString(), reason: "Wrong part" })]));
    expect(undo).toContain(">UNDO (58 min)<");
    expect(undo).toContain("Wrong part");
    expect(html(msg([s("mod")]))).not.toContain("UNDO");
  });
  it("in a DM someone else's picture is covered ('Picture from Sam.' SHOW); mine is not", () => {
    const covered = html(msg([pic(1)]), ctx({ dm: true, roomId: "dm1" }));
    expect(covered).toContain("Picture from Sam.");
    expect(covered).toContain(">SHOW<");
    expect(covered).not.toContain("<img");
    const mine = html(msg([pic(1, { uploader: { type: "user", id: "u_me" } })]), ctx({ dm: true, roomId: "dm1" }));
    expect(mine).not.toContain("Picture from Sam.");
    expect(mine).toContain("<img");
  });
  it("a deleted message draws no pictures", () => {
    expect(html(msg([pic(1)], { deleted: true }))).toBe("");
  });
});

describe("the feed's file rules (live/messages.ts)", () => {
  it("applyFile swaps one picture; a deleted message keeps none; an edit takes the event's pictures but keeps my undo", () => {
    const m = msg([pic(1), pic(2)]);
    const stub: RemovedFileView = { id: id(2), roomId: "r1", removed: { by: "mod", at: "2026-12-03T20:01:00.000Z", canRestore: true, restoreUntil: "2026-12-03T21:01:00.000Z" } };
    const swapped = applyFile(m, id(2), () => stub);
    expect(swapped.attachments?.[1]).toBe(stub);
    expect(applyFile(m, "nope", () => stub)).toBe(m);
    expect(applyEdit(swapped, swapped, true).attachments).toBeUndefined();
    const neutral: RemovedFileView = { ...stub, removed: { by: "mod", at: stub.removed.at, canRestore: false } };
    const edited = applyEdit(swapped, { ...m, body: "new", editedAt: "2026-12-03T20:02:00.000Z", attachments: [pic(1), neutral] }, false);
    expect(edited.attachments?.[1]).toBe(stub);
    expect(edited.body).toBe("new");
  });
});
