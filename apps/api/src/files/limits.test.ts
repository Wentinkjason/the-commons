// What: files/limits.ts against UPLOADS-SPEC "Limits", row by row; the override rule; the three disk levels (a level
// trips only when used percent AND free space both say so: 90% used with 100 GB free trips nothing); one person's share
// of a room; FILES_ENABLED / FILES_DIR / FILES_SITE_MAX_BYTES as server.ts reads them; and the shared sentences that
// carry numbers (MB for MiB, "in about").
// Why: every slice after F1a reads these numbers; one wrong one is a limit nobody enforces or a refusal nobody can pass.
// How to tell it works: `npm test -w apps/api -- files/limits` (no database).
// What makes it stale: a number changed in the spec (change it here, in files/limits.ts and in FILE_LIMITS), F1i/F2/F3's rows.
import { describe, expect, it } from "vitest";
import {
  FILE_LIMITS, FILES_SENTENCES, dayBytesUsed, dayFilesUsed, fileTooBig, filesInAbout, roomFilesFull, shareUsed, uploadsGoing,
  continueFrom, notFinished, pictureTooLarge, attachmentNotYours,
} from "@commons/shared";
import { FILES_LIMITS, diskLevel, filesLimits, personShare, siteBytesFromEnv } from "./limits.js";
import { filesFromEnv } from "./runtime.js";
import { LocalDiskStore } from "./local-store.js";

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;
const MIN = 60_000;
const HOUR = 60 * MIN;

describe("files/limits.ts: the spec's table", () => {
  it("one piece, one file, a picture, a thumbnail, a message", () => {
    expect(FILES_LIMITS.pieceBytes).toBe(512 * KiB);
    expect(FILES_LIMITS.fileBytes).toBe(10 * MiB);
    expect(FILES_LIMITS.maxSide).toBe(4096);
    expect([FILES_LIMITS.thumbSide, FILES_LIMITS.thumbBytes, FILES_LIMITS.thumbAspect, FILES_LIMITS.thumbAspectPx]).toEqual([480, 96 * KiB, 0.02, 2]);
    expect(FILES_LIMITS.perMessage).toBe(10);
  });

  it("a person: 100 MiB and 100 files a rolling day, 30 starts a minute, 6 unfinished; 2 pieces and 6 streams at once", () => {
    expect([FILES_LIMITS.dayBytes, FILES_LIMITS.dayFiles, FILES_LIMITS.startsPerMinute, FILES_LIMITS.openUploads]).toEqual([100 * MiB, 100, 30, 6]);
    expect([FILES_LIMITS.piecesInFlightPerPerson, FILES_LIMITS.contentStreamsPerPerson]).toEqual([2, 6]);
  });

  it("a room 1 GiB, a DM 250 MiB; the site 10 GiB by default", () => {
    expect([FILES_LIMITS.roomBytes, FILES_LIMITS.dmBytes, FILES_LIMITS.siteBytes]).toEqual([GiB, 250 * MiB, 10 * GiB]);
  });

  it("at once, site-wide: 8 pieces (4 MiB), 1 completion with 8 waiting, 32 streams; a stream silent 30 s is cut", () => {
    expect(FILES_LIMITS.piecesInFlight * FILES_LIMITS.pieceBytes).toBe(4 * MiB);
    expect([FILES_LIMITS.completionsAtOnce, FILES_LIMITS.completionsWaiting, FILES_LIMITS.contentStreams, FILES_LIMITS.stallMs]).toEqual([1, 8, 32, 30_000]);
  });

  it("the clocks: 10 min to a first byte, 1 h idle, a check stuck 10 min, 24 h unattached, 1 h undo, 15 min to describe, sweep 5 min, markers daily", () => {
    const l = FILES_LIMITS;
    expect([l.firstByteMs, l.idleMs, l.checkingStuckMs, l.unattachedMs, l.undoMs, l.altWindowMs, l.sweepEveryMs, l.markerRecheckMs])
      .toEqual([10 * MIN, HOUR, 10 * MIN, 24 * HOUR, HOUR, 15 * MIN, 5 * MIN, 24 * HOUR]);
    expect([l.keepGoneMs, l.tmpMaxAgeMs, l.checkEveryMs, l.alarmEveryMs, l.lockWaitMs]).toEqual([24 * HOUR, 48 * HOUR, 30_000, 10 * MIN, 2000]);
  });

  it("the disk: 85% and under 8 GiB, 90% and under 5 GiB, 95% and under 3 GiB", () => {
    expect(FILES_LIMITS.disk).toEqual({
      stop: { percent: 85, freeBelow: 8 * GiB }, low: { percent: 90, freeBelow: 5 * GiB }, full: { percent: 95, freeBelow: 3 * GiB },
    });
  });

  it("the client's numbers are the shared FILE_LIMITS (one source)", () => {
    expect(FILES_LIMITS.pieceBytes).toBe(FILE_LIMITS.maxPiece);
    for (const k of ["fileBytes", "perMessage", "dayBytes", "dayFiles", "maxSide", "thumbSide", "thumbBytes", "roomBytes", "dmBytes", "openUploads"] as const) {
      expect(FILES_LIMITS[k], k).toBe(FILE_LIMITS[k]);
    }
  });
});

describe("overrides, disk levels, shares, the environment", () => {
  it("filesLimits takes known keys only, numbers not below 0, and merges disk levels", () => {
    expect(filesLimits({ siteBytes: 5 }).siteBytes).toBe(5);
    expect(filesLimits().siteBytes).toBe(10 * GiB);
    expect(() => filesLimits({ nonsense: 1 } as never)).toThrow(/unknown limit nonsense/);
    expect(() => filesLimits({ dayFiles: -1 })).toThrow(/not below 0/);
    const l = filesLimits({ disk: { stop: { percent: 10, freeBelow: 1 } } as never });
    expect(l.disk.stop).toEqual({ percent: 10, freeBelow: 1 });
    expect(l.disk.full).toEqual(FILES_LIMITS.disk.full);
    expect(FILES_LIMITS.disk.stop.percent).toBe(85); // the default wasn't touched
  });

  it("a level trips only when both its percent and its free floor say so", () => {
    expect(diskLevel({ usedPercent: 50, freeBytes: 100 * GiB })).toBe(0);
    expect(diskLevel({ usedPercent: 90, freeBytes: 100 * GiB })).toBe(0); // the spec's "90% used with 100 GB free trips nothing"
    expect(diskLevel({ usedPercent: 77, freeBytes: 114 * 1e9 })).toBe(0); // the dev box's reading
    expect(diskLevel({ usedPercent: 84.9, freeBytes: GiB })).toBe(0);
    expect(diskLevel({ usedPercent: 85, freeBytes: 8 * GiB - 1 })).toBe(1);
    expect(diskLevel({ usedPercent: 85, freeBytes: 8 * GiB })).toBe(0);
    expect(diskLevel({ usedPercent: 90, freeBytes: 5 * GiB - 1 })).toBe(2);
    expect(diskLevel({ usedPercent: 95, freeBytes: 3 * GiB - 1 })).toBe(3);
    expect(diskLevel({ usedPercent: 99, freeBytes: 4 * GiB })).toBe(2);
  });

  it("one person's share: a DM half each, a room of one all of it, three a third, four or more a quarter", () => {
    expect(personShare(FILES_LIMITS.dmBytes, 2)).toBe(125 * MiB);
    expect(personShare(GiB, 1)).toBe(GiB);
    expect(personShare(GiB, 3)).toBe(Math.floor(GiB / 3));
    expect(personShare(GiB, 4)).toBe(GiB / 4);
    expect(personShare(GiB, 5)).toBe(GiB / 4);
    expect(personShare(GiB, 0)).toBe(GiB);
  });

  it("FILES_ENABLED is off by default; on needs FILES_DIR; FILES_SITE_MAX_BYTES is a whole number of bytes", () => {
    expect(filesFromEnv({})).toBeUndefined();
    for (const off of ["", "0", "false", " FALSE "]) expect(filesFromEnv({ FILES_ENABLED: off, FILES_DIR: "/x" }), off).toBeUndefined();
    expect(() => filesFromEnv({ FILES_ENABLED: "yes", FILES_DIR: "/x" })).toThrow(/FILES_ENABLED must be/);
    expect(() => filesFromEnv({ FILES_ENABLED: "1" })).toThrow(/FILES_DIR/);
    const on = filesFromEnv({ FILES_ENABLED: "1", FILES_DIR: "/data/files" })!;
    expect(on.store).toBeInstanceOf(LocalDiskStore);
    expect((on.store as LocalDiskStore).root).toBe("/data/files");
    expect(on.limits).toBeUndefined();
    expect(filesFromEnv({ FILES_ENABLED: "true", FILES_DIR: "/d", FILES_SITE_MAX_BYTES: "26843545600" })!.limits).toEqual({ siteBytes: 25 * GiB });
    for (const bad of ["10GB", "-1", "0", "1.5", "1e9"]) expect(() => siteBytesFromEnv(bad), bad).toThrow(/FILES_SITE_MAX_BYTES/);
    expect(siteBytesFromEnv(" ")).toBeUndefined();
  });
});

describe("the shared sentences with numbers (MB for MiB)", () => {
  it("word for word", () => {
    expect(fileTooBig(12.34 * MiB)).toBe("Files can be up to 10 MB each; this one is 12.3 MB. Make it smaller, or share a link to it instead.");
    expect(uploadsGoing()).toBe("You have 6 uploads going. Let one finish or cancel it first.");
    expect(roomFilesFull(GiB)).toBe("This room's files are full (1 GB). Ask the owner or a mod to remove some, or share a link instead.");
    expect(roomFilesFull(250 * MiB)).toBe("This room's files are full (250 MB). Ask the owner or a mod to remove some, or share a link instead.");
    expect(shareUsed(125 * MiB)).toBe("You've used your share of this room's file space (125 MB). Remove some of yours to add more, or share a link.");
    expect(dayBytesUsed(3 * HOUR)).toBe("You've added 100 MB of files in the last day. You can add more in about 3 hours, or share a link for now.");
    expect(dayFilesUsed(20 * MIN)).toBe("You've added 100 files in the last day. You can add more in about 20 minutes, or share a link for now.");
    expect(filesInAbout(1)).toBe("about 1 minute");
    expect(filesInAbout(61 * MIN)).toBe("about 1 hour");
    expect(continueFrom(524288)).toBe("This upload is at byte 524288. Continue from there.");
    expect(notFinished(10, 20)).toBe("The upload isn't finished: 10 of 20 bytes received");
    expect(pictureTooLarge(5000, 300)).toBe("That picture is 5000 x 300 pixels. Pictures can be up to 4096 on a side; make it smaller and try again.");
    expect(attachmentNotYours(2)).toBe("attachments[2] is not a file you added to this room");
    expect(FILES_SENTENCES.unavailable).toBe("Files are unavailable right now. Messages still work.");
  });
});
