// What: UPLOADS-SPEC F1a's shared contract, the parts that are values: the three file events in EVENTS (once each), the
// file.removed notification kind, FILE_LIMITS against the spec's table, FILE_ACCEPT, isRemovedFile on a stub and a live
// view, and the fixed sentences word for word. The types are checked by `npm run typecheck` (the API and the web, its
// stubs included, compile against them); the sentences that carry numbers are tested in apps/api files/limits.test.ts.
// Why: the API (F1c-F1e) and the web (F1f-F1g) are built side by side against these names and words.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a slice needing an event, kind, limit or sentence this lacks (add it in files.ts first).
import { describe, expect, it } from "vitest";
import {
  EVENTS, FILE_ACCEPT, FILE_LIMITS, FILES_SENTENCES, NOTIFICATION_KINDS, isRemovedFile, type FileView,
} from "../src/index.js";

describe("files contract (UPLOADS-SPEC F1a)", () => {
  it("EVENTS gains file.removed, file.restored and file.updated once each; NOTIFICATION_KINDS gains file.removed", () => {
    for (const e of ["file.removed", "file.restored", "file.updated"]) expect(EVENTS.filter((x) => x === e), e).toHaveLength(1);
    expect(new Set(EVENTS).size).toBe(EVENTS.length);
    expect(NOTIFICATION_KINDS.filter((k) => k === "file.removed")).toHaveLength(1);
  });

  it("FILE_LIMITS is the spec's table (MiB and GiB), FILE_ACCEPT JPEG and PNG", () => {
    const KiB = 1024;
    const MiB = 1024 * KiB;
    expect(FILE_LIMITS).toEqual({
      fileBytes: 10 * MiB, perMessage: 10, dayBytes: 100 * MiB, dayFiles: 100, maxPiece: 512 * KiB, maxSide: 4096, thumbSide: 480,
      thumbBytes: 96 * KiB, roomBytes: 1024 * MiB, dmBytes: 250 * MiB, openUploads: 6, altMax: 500, removeReasonMin: 3, removeReasonMax: 500,
    });
    expect([...FILE_ACCEPT]).toEqual(["image/jpeg", "image/png"]);
  });

  it("isRemovedFile tells a stub from a live view", () => {
    const stub: FileView = { id: "f", roomId: "r", removed: { by: "mod", at: "2026-12-03T00:00:00.000Z", canRestore: false } };
    const live: FileView = { id: "f", roomId: "r", kind: "image", size: 10, uploader: { type: "user", id: "u" }, createdAt: "2026-12-03T00:00:00.000Z" };
    expect(isRemovedFile(stub)).toBe(true);
    expect(isRemovedFile(live)).toBe(false);
  });

  it("the fixed sentences, word for word as the spec writes them", () => {
    expect(FILES_SENTENCES).toMatchObject({
      fileNotFound: "File not found",
      uploadNotFound: "Upload not found",
      unavailable: "Files are unavailable right now. Messages still work.",
      guests: "Guests can't add files in this room. Ask the owner or a mod to make you a member.",
      roomOff: "This room's owner has turned files off.",
      modsOnly: "Only this room's owner and mods can add files here.",
      empty: "That file is empty. Pick another.",
      noRoom: "There's no room for new files right now. Messages still work. Tell the site's admin.",
      uploadsBusy: "Lots of uploads at once. Trying again in a moment.",
      octetStream: "Send the bytes as application/octet-stream",
      thumbBad: "A thumbnail is a still JPEG or PNG picture up to 480 pixels on a side",
      stillChecking: "That picture is still being checked. Ask again in a moment.",
      onlyPictures: "Only pictures for now (JPEG or PNG). Other files are coming; share a link for the moment.",
      sideways: "That picture is stored turned on its side. Add it with the + button here, or rotate it and save it again.",
      describeWindow: "Descriptions can be changed for 15 minutes after a picture is posted.",
      removeReason: "Say why (3 to 500 characters). The person who added it will see it.",
      whoBad: "files.who must be members, mods or off",
    });
    // No sentence names a key, a path or a hash.
    for (const s of Object.values(FILES_SENTENCES)) expect(s).not.toMatch(/\b[fhg]\/[0-9a-f]{2}\/|sha256|storage/i);
  });
});
