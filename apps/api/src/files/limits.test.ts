// What: files/limits.ts against UPLOADS-SPEC "Limits", row by row; the override rule; the three disk levels (a level
// trips only when used percent AND free space both say so: 90% used with 100 GB free trips nothing); one person's share
// of a room; FILES_ENABLED / FILES_DIR / FILES_SITE_MAX_BYTES as server.ts reads them; and the shared sentences that
// carry numbers (MB for MiB, "in about").
// Why: every slice after F1a reads these numbers; one wrong one is a limit nobody enforces or a refusal nobody can pass.
// F1c part 2 (2026-12-03): the quota matrix through the app (PGlite, files on in a temp folder, an injected clock and
// disk probe): the day's 101st file and the first byte past 100 MB (429, retryAfter, the "in about" sentence, counted
// after cancel and after removal), room full, the share rule (a DM, a room of one, five people), the site ceiling and
// level 1 (507 while a chat post answers 201), level 3 (a piece and a complete 507, the upload kept), and 90% used with
// 100 GB free (nothing trips). Broken by hand when written: personShare as the room's limit divided by its people only
// (no quarter floor) -> "the share rule" fails.
// How to tell it works: `npm test -w apps/api -- files/limits` (the first two blocks need no database).
// What makes it stale: a number changed in the spec (change it here, in files/limits.ts and in FILE_LIMITS), F1i/F2/F3's
// rows, F3 (an agent's rows count in its owner's day; agents are not people in the share rule).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import {
  FILE_LIMITS, FILES_SENTENCES, dayBytesUsed, dayFilesUsed, fileTooBig, filesInAbout, roomFilesFull, shareUsed, uploadsGoing,
  continueFrom, notFinished, pictureTooLarge, attachmentNotYours, SESSION_COOKIE,
} from "@commons/shared";
import { FILES_LIMITS, diskLevel, filesLimits, personShare, siteBytesFromEnv, type FilesLimits } from "./limits.js";
import { filesFromEnv } from "./runtime.js";
import { LocalDiskStore } from "./local-store.js";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { files } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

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
    expect(l.diskStaleMs).toBe(5 * MIN); // a start needs a disk reading this fresh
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

// ---------------------------------------------------------------- the quota matrix (F1c part 2), through the app

describe("the quota matrix (UPLOADS-SPEC F1c part 2): rows decide, on an injected clock", () => {
  let db: Db;
  let close: () => Promise<void>;
  let tf: TestFiles;
  let app: ReturnType<typeof buildApp>;
  let t = Date.parse("2026-12-03T12:00:00.000Z");
  const clock = () => new Date(t);
  const PNG = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", "chrome-canvas.png"));
  type A = ReturnType<typeof buildApp>;
  const makeApp = async (limits: Partial<FilesLimits> = {}) => {
    const a = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), files: { ...tf.files, limits: { ...tf.files.limits, ...limits } } });
    await a.ready();
    return a;
  };

  beforeAll(async () => {
    ({ db, close } = await testDb());
    tf = testFiles();
    app = await makeApp();
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await tf?.close();
    await close?.();
  });

  const startRes = (p: Person, roomId: string, size: number, a: A = app) =>
    a.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/uploads`, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: p.sid }, payload: { size } });
  const start = async (p: Person, roomId: string, size: number, a: A = app) => {
    const res = await startRes(p, roomId, size, a);
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { id: string };
  };
  const pieceRes = (p: Person, id: string, offset: number, bytes: Buffer) =>
    app.inject({
      method: "PUT", url: `/api/v1/uploads/${id}/bytes?offset=${offset}`, payload: bytes,
      headers: { "x-commons": "1", "content-type": "application/octet-stream" }, cookies: { [SESSION_COOKIE]: p.sid },
    });
  const chat = (p: Person, roomId: string) => p.req("POST", `rooms/${roomId}/messages`, { body: "still talking" });
  /** Rows straight into the table (rule 8: the rows are the count), `n` of `size` bytes, made at `at`. */
  async function seed(p: Person, roomId: string, n: number, size: number, at: number, state = "gone") {
    for (let i = 0; i < n; i++) {
      await db.insert(files).values({
        roomId, uploaderType: "user", uploaderId: p.id, ownerUserId: p.id, state, declaredSize: size, received: state === "gone" ? 0 : size,
        ...(state === "gone" ? {} : { size, completedAt: new Date(at) }), createdAt: new Date(at), touchedAt: new Date(at),
        ...(state === "removed" ? { removedAt: new Date(at), removedHow: "uploader", removedByType: "user" as const, removedById: p.id, purgeAt: new Date(at + 30 * 24 * HOUR) } : {}),
      });
    }
  }
  const disk = async (usedPercent: number, freeBytes: number) => {
    tf.setDisk({ usedPercent, freeBytes });
    await app.filesRuntime!.check(db);
  };

  it("the 101st file in a rolling day is 429 with retryAfter and 'in about 20 minutes', counted after cancel and after removal", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    await seed(p, roomId, 1, 10, t - 23 * HOUR - 40 * MIN); // the oldest: out of the day in 20 minutes
    await seed(p, roomId, 97, 10, t - HOUR);
    const cancelled = await start(p, roomId, 10);
    expect((await p.req("DELETE", `uploads/${cancelled.id}`)).statusCode).toBe(204);
    const kept = await start(p, roomId, PNG.length);
    expect((await pieceRes(p, kept.id, 0, PNG)).statusCode).toBe(200);
    expect((await p.req("POST", `uploads/${kept.id}/complete`, {})).statusCode).toBe(200);
    expect((await p.req("DELETE", `uploads/${kept.id}`)).statusCode).toBe(204); // discarded: removed
    const day = (await p.req("GET", `rooms/${roomId}/files/usage`)).json().day;
    expect(day.files).toBe(100);
    const refused = await startRes(p, roomId, 10);
    expect(refused.statusCode).toBe(429);
    expect(refused.headers["retry-after"]).toBe("1200");
    expect(refused.json()).toEqual({ error: dayFilesUsed(1200 * 1000), retryAfter: 1200 });
    expect(refused.json().error).toBe("You've added 100 files in the last day. You can add more in about 20 minutes, or share a link for now.");
    t += 20 * MIN - 1000;
    expect((await startRes(p, roomId, 10)).statusCode).toBe(429);
    t += 1000;
    await start(p, roomId, 10); // the oldest left the day
  });

  it("the first byte past 100 MB in a day is 429 with retryAfter and 'in about 2 hours', the cancelled start still counted", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    await seed(p, roomId, 1, 10 * MiB, t - 22 * HOUR);
    await seed(p, roomId, 7, 10 * MiB, t - HOUR);
    await seed(p, roomId, 1, 10 * MiB, t - HOUR, "removed");
    const last = await start(p, roomId, 10 * MiB); // exactly 100 MiB: allowed
    expect((await p.req("DELETE", `uploads/${last.id}`)).statusCode).toBe(204);
    const refused = await startRes(p, roomId, 1);
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual({ error: dayBytesUsed(7200 * 1000), retryAfter: 7200 });
    expect(refused.json().error).toBe("You've added 100 MB of files in the last day. You can add more in about 2 hours, or share a link for now.");
    t += 2 * HOUR;
    await start(p, roomId, 10 * MiB);
  });

  it("room full: 409 with the room's size, counting uploading, ready and removed rows but not purged or gone ones", async () => {
    const p = await person(app);
    const other = await person(app);
    const roomId = await roomWith(p, [other]);
    const old = t - 3 * 24 * HOUR; // outside anyone's day
    await seed(other, roomId, 1, GiB - 6 * MiB, old, "ready");
    await seed(other, roomId, 1, MiB, old, "removed");
    await seed(other, roomId, 1, 500 * MiB, old, "purged");
    await seed(other, roomId, 1, 500 * MiB, old, "gone");
    await start(p, roomId, 5 * MiB); // the room's last 5 MiB
    const full = await startRes(p, roomId, 1);
    expect(full.statusCode).toBe(409);
    expect(full.json()).toEqual({ error: roomFilesFull(GiB) });
    expect(full.json().error).toBe("This room's files are full (1 GB). Ask the owner or a mod to remove some, or share a link instead.");
  });

  it("the share rule: a DM is 125 MB each, a room of one reaches the room's limit, five people stop at a quarter", async () => {
    const old = t - 3 * 24 * HOUR;
    // A DM: half each.
    const a = await person(app);
    const b = await person(app);
    await roomWith(a, [b]);
    const dm = (await a.req("POST", "dms", { userId: b.id })).json().id as string;
    await seed(a, dm, 1, 124 * MiB, old, "ready");
    await start(a, dm, MiB);
    const dmShare = await startRes(a, dm, 1);
    expect(dmShare.statusCode).toBe(409);
    expect(dmShare.json()).toEqual({ error: shareUsed(125 * MiB) });
    expect(dmShare.json().error).toBe("You've used your share of this room's file space (125 MB). Remove some of yours to add more, or share a link.");
    await start(b, dm, MiB); // b's own half
    // A room of one: all of it.
    const solo = await person(app);
    const soloRoom = await roomWith(solo);
    await seed(solo, soloRoom, 1, GiB - MiB, old, "ready");
    await start(solo, soloRoom, MiB);
    expect((await startRes(solo, soloRoom, 1)).json()).toEqual({ error: roomFilesFull(GiB) });
    // Five people: a quarter (more than a fifth).
    const five = await person(app);
    const fiveRoom = await roomWith(five, [await person(app), await person(app), await person(app), await person(app)]);
    await seed(five, fiveRoom, 1, GiB / 4 - MiB, old, "ready");
    await start(five, fiveRoom, MiB);
    const quarter = await startRes(five, fiveRoom, 1);
    expect(quarter.statusCode).toBe(409);
    expect(quarter.json()).toEqual({ error: shareUsed(GiB / 4) });
  });

  it("the site ceiling and the disk's first level are 507 while a chat post still answers 201; level 1 stops starts only", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const going = await start(p, roomId, 2 * MiB);
    const [site] = await db.select({ bytes: sql<number>`coalesce(sum(coalesce(${files.size}, ${files.declaredSize}) + coalesce(${files.thumbSize}, 0)), 0)::bigint`.mapWith(Number) })
      .from(files).where(inArray(files.state, ["uploading", "checking", "ready", "removed"]));
    const tight = await makeApp({ siteBytes: site.bytes + MiB });
    try {
      await start(p, roomId, MiB, tight);
      const ceiling = await startRes(p, roomId, 1, tight);
      expect(ceiling.statusCode).toBe(507);
      expect(ceiling.json()).toEqual({ error: FILES_SENTENCES.noRoom });
    } finally {
      await tight.close();
    }
    expect((await chat(p, roomId)).statusCode).toBe(201);
    await disk(85, 8 * GiB - 1);
    const level1 = await startRes(p, roomId, 10);
    expect(level1.statusCode).toBe(507);
    expect(level1.json()).toEqual({ error: "There's no room for new files right now. Messages still work. Tell the site's admin." });
    expect((await chat(p, roomId)).statusCode).toBe(201);
    expect((await pieceRes(p, going.id, 0, Buffer.alloc(1000, 7))).statusCode).toBe(200); // a piece still goes in
    await disk(91, 4 * GiB); // level 2: starts stop too
    expect((await startRes(p, roomId, 10)).statusCode).toBe(507);
    await disk(50, 100 * GiB);
  });

  it("level 3 refuses a piece and a complete with 507 and keeps the upload; chat still answers; back below it the upload finishes", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const up = await start(p, roomId, PNG.length);
    const half = Math.floor(PNG.length / 2);
    expect((await pieceRes(p, up.id, 0, PNG.subarray(0, half))).statusCode).toBe(200);
    await disk(95, 3 * GiB - 1);
    const refused = await pieceRes(p, up.id, half, PNG.subarray(half));
    expect(refused.statusCode).toBe(507);
    expect(refused.json()).toEqual({ error: FILES_SENTENCES.noRoom });
    const kept = await p.req("GET", `uploads/${up.id}`);
    expect(kept.statusCode).toBe(200);
    expect(kept.json()).toMatchObject({ received: half, state: "uploading" });
    expect((await chat(p, roomId)).statusCode).toBe(201);
    await disk(50, 100 * GiB);
    expect((await pieceRes(p, up.id, half, PNG.subarray(half))).statusCode).toBe(200);
    await disk(96, GiB);
    const complete = await p.req("POST", `uploads/${up.id}/complete`, {});
    expect(complete.statusCode).toBe(507);
    expect((await db.select({ state: files.state }).from(files).where(eq(files.id, up.id)))[0].state).toBe("uploading");
    await disk(50, 100 * GiB);
    expect((await p.req("POST", `uploads/${up.id}/complete`, {})).statusCode).toBe(200);
  });

  it("90% used with 100 GB free trips nothing: a start, a piece and a complete all pass", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    await disk(90, 100 * 1e9);
    expect(app.filesRuntime!.diskLevel()).toBe(0);
    const up = await start(p, roomId, PNG.length);
    expect((await pieceRes(p, up.id, 0, PNG)).statusCode).toBe(200);
    expect((await p.req("POST", `uploads/${up.id}/complete`, {})).statusCode).toBe(200);
    await disk(50, 100 * GiB);
  });
});
