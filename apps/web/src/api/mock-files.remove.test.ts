// What: mock-files.ts's F1g half answers as F1e's API does: removing (the person who added it with no reason; the room's
// owner or a mod on someone else's with a reason of 3 to 500 characters; in a DM only the person who added it; anyone
// else 403), the stub each reader sees (the undo only for one who may undo it, the reason for the uploader, owner and
// mods), the hour by the clock (then purged, the stub stays), REMOVE NOW and REMOVE AND REPORT (no undo; a report keeps
// the bytes), the undo itself (409 once its message is deleted), the live events (file.removed, file.restored,
// file.updated), the room's switch at a start, seeded pictures, a deleted message's pictures, and the admin's door
// (only a reported or held file; hold, release, remove).
// Why: the feed, the viewer and the admin page are clicked against the mock first; a kinder mock would hide refusals.
// How to tell it works: `npm test -w apps/web`. What makes it stale: F1e's rules changing (apps/api files/remove.ts, admin.ts).
import { beforeEach, describe, expect, it } from "vitest";
import { FILES_SENTENCES as S, FILE_LIMITS as L, isRemovedFile, type FileView, type RoomRole } from "@commons/shared";
import { mockFiles, type MockFilesRoom } from "./mock-files";
import { blobOf, pngBytes } from "../attach/test-images";

let t = Date.UTC(2026, 11, 3, 12);
const HOUR = 3_600_000;
let role: RoomRole = "member";
const rooms: Record<string, () => MockFilesRoom> = {
  r1: () => ({ myRole: role, people: 3 }),
  dm: () => ({ dm: true, myRole: "member", people: 2 }),
};
const deleted = new Set<string>();
const reported = new Set<string>();
let events: { event: string; roomId: string; data: unknown }[] = [];
function make() {
  return mockFiles({
    enabled: () => true, meId: "u_me", now: () => t, pieceMs: 0,
    room: (id) => { const r = rooms[id]; if (!r) throw new Error("no"); return r(); },
    emit: (event, roomId, data) => events.push({ event, roomId, data }),
    messageLive: (id) => !deleted.has(id),
    reported: (id) => reported.has(id),
  });
}
async function refusal(p: Promise<unknown>) {
  const e = await p.then(() => undefined, (x) => x as { status: number; message: string });
  if (!e) throw new Error("expected a refusal");
  return e;
}
/** One of mine, sent on message `mid`. */
async function mine(files: ReturnType<typeof make>, mid: string, roomId = "r1") {
  const bytes = pngBytes(10, 10);
  const u = await files.api.startUpload(roomId, { size: bytes.length });
  await files.api.putUploadPiece(u.id, 0, blobOf(bytes));
  await files.api.completeUpload(u.id);
  files.checkAttach(roomId, [u.id]).stamp(mid);
  return u.id;
}
/** Sam's, seeded on message `mid`. */
function sams(files: ReturnType<typeof make>, mid: string, n = 1, roomId = "r1") {
  const fid = `5eed${String(n).padStart(28, "0")}`;
  files.seed([{ id: fid, roomId, messageId: mid, uploader: { type: "user", id: "u_sam" }, url: "/art/x.jpg", width: 100, height: 50, size: 5000 }]);
  return fid;
}

beforeEach(() => { t = Date.UTC(2026, 11, 3, 12); role = "member"; deleted.clear(); reported.clear(); events = []; });

describe("mock files F1g: removing", () => {
  it("the person who added it: no reason, the stub with the undo for an hour, the live event, then purged with the stub kept", async () => {
    const files = make();
    const id = await mine(files, "m1");
    await files.api.removeFile(id);
    expect(events).toEqual([{ event: "file.removed", roomId: "r1", data: { roomId: "r1", fileId: id, unit: { type: "message", id: "m1" }, by: "uploader" } }]);
    const v = await files.api.getFile(id);
    expect(isRemovedFile(v) && v.removed).toMatchObject({ by: "uploader", canRestore: true, restoreUntil: new Date(t + HOUR).toISOString() });
    expect(files.api.fileUrl(id, "content")).toBe(`/api/v1/files/${id}/content`); // unfetchable at once
    await files.api.removeFile(id); // again: nothing new
    expect(events).toHaveLength(1);
    t += HOUR;
    const after = await files.api.getFile(id);
    expect(isRemovedFile(after) && after.removed.canRestore).toBe(false);
    expect((await refusal(files.api.restoreFile(id))).status).toBe(404);
  });
  it("the undo brings it back (file.restored); the message deleted since is 409", async () => {
    const files = make();
    const id = await mine(files, "m1");
    await files.api.removeFile(id);
    const back = await files.api.restoreFile(id);
    expect(isRemovedFile(back)).toBe(false);
    expect(events.at(-1)).toMatchObject({ event: "file.restored", data: { roomId: "r1", unit: { type: "message", id: "m1" }, file: { id } } });
    await files.api.removeFile(id);
    deleted.add("m1");
    // The message is gone, so is its stub (the unit can't be seen); the undo answers 409 as the API does.
    expect((await refusal(files.api.restoreFile(id))).message).toBe(S.messageDeleted);
  });
  it("REMOVE NOW and REMOVE AND REPORT leave no undo; a report keeps the bytes for the admin; the uploader can't report", async () => {
    role = "mod";
    const files = make();
    let reportedBy: string | undefined;
    files.onReport((fid, roomId, reason) => { reportedBy = `${fid} ${roomId} ${reason}`; reported.add(fid); });
    const a = await mine(files, "m1");
    expect((await refusal(files.api.removeFile(a, { report: true }))).message).toBe(S.onlyModsReport);
    await files.api.removeFile(a, { now: true });
    const va = await files.api.getFile(a);
    expect(isRemovedFile(va) && va.removed.canRestore).toBe(false);
    const b = sams(files, "m2");
    await files.api.removeFile(b, { reason: "not allowed here", report: true });
    expect(reportedBy).toBe(`${b} r1 not allowed here`);
    const vb = await files.api.getFile(b);
    expect(isRemovedFile(vb) && vb.removed).toMatchObject({ by: "mod", canRestore: false, reason: "not allowed here" });
    t += 2 * HOUR;
    expect((await files.api.adminGetFile(b)).state).toBe("removed"); // kept: an open report names it
    expect((await refusal(files.api.adminGetFile(a))).status).toBe(404); // nobody reported it: no admin door
  });
  it("the role matrix: a mod or the owner on someone else's needs a reason; a member 403; in a DM only the person who added it", async () => {
    const files = make();
    const s = sams(files, "m1");
    expect((await refusal(files.api.removeFile(s))).message).toBe(S.onlyUploaderOrMod);
    role = "owner";
    expect((await refusal(files.api.removeFile(s))).message).toBe(S.removeReason);
    expect((await refusal(files.api.removeFile(s, { reason: " ok " }))).message).toBe(S.removeReason);
    expect((await refusal(files.api.removeFile(s, { reason: "x".repeat(L.removeReasonMax + 1) }))).message).toBe(S.removeReason);
    await files.api.removeFile(s, { reason: "Wrong part" });
    const v = await files.api.getFile(s);
    expect(isRemovedFile(v) && v.removed).toMatchObject({ by: "mod", canRestore: true, reason: "Wrong part" });
    const d = sams(files, "m9", 2, "dm");
    expect((await refusal(files.api.removeFile(d, { reason: "Wrong part" }))).message).toBe(S.onlyUploaderOrMod);
  });
  it("a reader who isn't the uploader, owner or a mod sees no reason; a mod's removal can be undone by the owner", async () => {
    role = "mod";
    const files = make();
    const s = sams(files, "m1");
    await files.api.removeFile(s, { reason: "Wrong part" });
    role = "member";
    const plain = await files.api.getFile(s);
    expect(isRemovedFile(plain) && plain.removed).toMatchObject({ by: "mod", canRestore: true }); // I removed it: my undo stays
    expect(plain).not.toHaveProperty("removed.reason"); // a member now: no reason
    role = "owner"; // the owner and the other mods may undo a mod's removal (here the remover is me as well)
    expect(isRemovedFile(await files.api.restoreFile(s))).toBe(false);
  });
});

describe("mock files F1g: describing, the switch, seeds, a deleted message", () => {
  it("DESCRIBE: the person who added it only, inside 15 minutes, and file.updated to the room", async () => {
    const files = make();
    const id = await mine(files, "m1");
    await files.api.describeFile(id, "a sketch");
    expect(events.at(-1)).toEqual({ event: "file.updated", roomId: "r1", data: { roomId: "r1", fileId: id, unit: { type: "message", id: "m1" }, alt: "a sketch" } });
    const s = sams(files, "m2");
    expect((await refusal(files.api.describeFile(s, "mine now"))).message).toBe(S.onlyUploaderDescribes);
    t += 16 * 60_000;
    expect((await refusal(files.api.describeFile(id, "late"))).message).toBe(S.describeWindow);
  });
  it("the room's switch: off and mods refuse a start with the API's sentences; only the owner sets it", async () => {
    const files = make();
    expect((await refusal(files.api.setRoomFiles("r1", "off"))).status).toBe(403);
    role = "owner";
    expect(await files.api.setRoomFiles("r1", "off")).toMatchObject({ files: { who: "off" } });
    role = "member";
    expect((await refusal(files.api.startUpload("r1", { size: 10 }))).message).toBe(S.roomOff);
    role = "owner";
    await files.api.setRoomFiles("r1", "mods");
    role = "member";
    expect((await refusal(files.api.startUpload("r1", { size: 10 }))).message).toBe(S.modsOnly);
    role = "mod";
    await files.api.startUpload("r1", { size: 10 });
    role = "owner";
    expect((await refusal(files.api.setRoomFiles("r1", "everyone" as never))).message).toBe(S.whoBad);
    expect((await refusal(files.api.setRoomFiles("dm", "off"))).status).toBe(403);
    files.madePublic("r2"); // members -> mods on a room going public
    expect(files.whoOf("r2")).toBe("mods");
  });
  it("seeded pictures read as the API's views; a deleted message's pictures go with it; refresh gives each reader's stub", async () => {
    const files = make();
    const s = sams(files, "m1");
    const v = await files.api.getFile(s);
    expect(v).toMatchObject({ id: s, uploader: { type: "user", id: "u_sam" }, width: 100, height: 50, thumb: { width: 100, height: 50 } }); // never larger than the picture
    expect(files.api.fileUrl(s, "thumb")).toBe("/art/x.jpg");
    const placeholder: FileView[] = [{ id: s, roomId: "r1", removed: { by: "mod", at: "x", canRestore: false } }];
    expect(isRemovedFile(files.refresh(placeholder)![0])).toBe(false);
    files.messageDeleted("m1");
    deleted.add("m1");
    expect((await refusal(files.api.getFile(s))).status).toBe(404);
  });
  it("the admin: a held file is unfetchable and reads as removed by the admin; release brings it back", async () => {
    const files = make();
    const s = sams(files, "m1");
    reported.add(s);
    expect((await refusal(files.api.adminHoldFile(s, "no"))).message).toBe(S.holdReason);
    const held = await files.api.adminHoldFile(s, "looking into it");
    expect(held.held).toMatchObject({ reason: "looking into it" });
    expect(events.at(-1)).toMatchObject({ event: "file.removed", data: { by: "admin" } });
    const v = await files.api.getFile(s);
    expect(isRemovedFile(v) && v.removed.by).toBe("admin");
    await files.api.adminReleaseFile(s);
    expect(isRemovedFile(await files.api.getFile(s))).toBe(false);
    await files.api.adminRemoveFile(s, "not allowed here");
    const gone = await files.api.getFile(s);
    expect(isRemovedFile(gone) && gone.removed).toMatchObject({ by: "admin", canRestore: false });
    expect(gone).not.toHaveProperty("removed.reason");
    expect((await files.api.adminFilesUsage()).awaitingPurge).toBe(1);
  });
});
