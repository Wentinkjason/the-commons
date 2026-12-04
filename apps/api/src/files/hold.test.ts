// What: UPLOADS-SPEC F1e, files/hold.test.ts: reports that keep a file's bytes, and the site admin's routes, through the
// app (PGlite, files on in one temp folder, an injected clock): a reported file removed with `now`, or removed with its
// message, keeps its bytes until the report is closed, then goes; remove, then report inside the hour keeps the bytes; a
// report after the purge is the 404; `report: true` writes the report, allows no undo and is 400 from the uploader; the
// uploader's stub, notification and DELETE answers for a reported and an unreported removal are byte-for-byte equal; a
// held file is 404 on every byte door (its stub reads as removed by the admin), lives under h/, survives its room's
// purge under a fake clock and a `files:check --fix`, and comes back on release; a hold interrupted after its commit is
// finished by the sweeper; the admin's routes are 404 for a file no open report names (and to anyone but an admin) and
// write `file.admin.view` when they answer; the admin's removal notifies the uploader; a report on a file the reporter
// can't see is the unknown-id 404; the admin's usage numbers.
// Why: the spec's test list for files/hold.test.ts (rule 7: kept, not deleted, when it must be; nobody but the site's
// admin is told a file is reported or held; an admin does not browse private rooms).
// How to tell it works: `npm test -w apps/api -- files/hold`. Broken by hand when written (2026-12-03): files/sweep.ts
// pass 5's "no open report" removed (the kept-bytes cases fail), and files/admin.ts's door widened to any file (the
// "no open report names it" 404 fails).
// What makes it stale: the admin page (web), F1h (h/ left out of the backup is infra's, not tested here), a legal answer
// on holds, F3 (an agent's file notifies its owner).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000 }); // whole uploads and sweeps through the app; the repo's 60 s under a full suite's load
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import {
  FILES_SENTENCES as S, type AdminFileView, type AdminFilesUsage, type NotificationView, type NotificationsPage, type ReportsPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, files, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { purgeDeletedRooms } from "../rooms/delete.js";
import { filesCheck } from "../cli/files-check.js";
import { fileKeys } from "./store.js";

const here = dirname(fileURLToPath(import.meta.url));
const PNG = readFileSync(join(here, "fixtures", "chrome-canvas.png"));
const THUMB = readFileSync(join(here, "fixtures", "chrome-canvas.jpg"));
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
let admin: Person;
const bus = new InProcessBus();
const events: BusEvent[] = [];
let t = Date.parse("2026-12-03T12:00:00.000Z");
const clock = () => new Date(t);

beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  bus.subscribe((ev) => void events.push(ev));
  // reports per hour: high enough for every report this file sends
  app = buildApp({ db, bus, clock, badKeyLimiter: new LoginLimiter(100_000), reportLimiter: new LoginLimiter(100_000), files: tf.files });
  await app.ready();
  admin = await newAdmin();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
});

const tick = () => { t += MINUTE; };
/** A site admin (again after a jump of the clock past a session's life). */
async function newAdmin(): Promise<Person> {
  const p = await person(app, `Site Admin ${t}`);
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, p.id));
  return p;
}
const sweep = async () => {
  await app.fileSweeper!.runOnce(db);
  await app.fileSweeper!.runOnce(db); // the tombstones a purge wrote are spent by the next run's pass 7
};
const row = async (id: string) => (await db.select().from(files).where(eq(files.id, id)))[0];
const hasBytes = (id: string, held = false) => tf.store.exists(held ? fileKeys(id).heldOriginal : fileKeys(id).original);
const REASON = "Not something for this room";

interface World { o: Person; m: Person; a: Person; b: Person; roomId: string }
async function world(): Promise<World> {
  tick();
  const [o, m, a, b] = [await person(app), await person(app), await person(app), await person(app)];
  const roomId = await roomWith(o, [m, a, b]);
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
  return { o, m, a, b, roomId };
}
async function posted(p: Person, roomId: string): Promise<{ id: string; msgId: string }> {
  const f = await uploadPicture(app, p, roomId, PNG, { thumb: THUMB });
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body: "", attachments: [f.id] });
  expect(res.statusCode, res.body).toBe(201);
  return { id: f.id, msgId: res.json().id as string };
}
const report = (p: Person, fileId: string, body = "this picture") => p.req("POST", "reports", { body, fileId });
const openReportsFor = async (fileId: string) =>
  ((await admin.req("GET", "admin/reports")).json() as ReportsPage).reports.filter((r) => r.fileId === fileId);
const closeReports = async (fileId: string) => {
  for (const r of await openReportsFor(fileId)) expect((await admin.req("POST", `admin/reports/${r.id}/close`)).statusCode).toBe(200);
};

describe("reports keep the bytes", () => {
  it("REMOVE AND REPORT (`report: true`, with `now`): the report is written, no undo, the bytes kept until it is closed, then gone", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    expect((await w.a.req("DELETE", `files/${f.id}`, { report: true })).json()).toEqual({ error: S.onlyModsReport });
    expect((await w.m.req("DELETE", `files/${f.id}`, { reason: REASON, report: true, now: true })).statusCode).toBe(204);
    const [rep] = await openReportsFor(f.id);
    expect(rep).toMatchObject({ body: REASON, fileId: f.id, roomId: w.roomId, by: { id: w.m.id } });
    expect((await w.m.req("GET", `files/${f.id}`)).json().removed.canRestore).toBe(false);
    for (const p of [w.m, w.o]) expect((await p.req("POST", `files/${f.id}/restore`)).statusCode).toBe(404);
    t += 2 * HOUR;
    await sweep();
    expect((await row(f.id)).state).toBe("removed");
    expect(await hasBytes(f.id)).toBe(true);
    await closeReports(f.id);
    await sweep();
    expect((await row(f.id)).state).toBe("purged");
    expect(await hasBytes(f.id)).toBe(false);
  });

  it("a reported file removed with its message keeps its bytes until the report is closed", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    expect((await report(w.b, f.id)).statusCode).toBe(201);
    expect((await w.a.req("DELETE", `messages/${f.msgId}`)).statusCode).toBe(204);
    await sweep();
    expect((await row(f.id)).state).toBe("removed");
    expect(await hasBytes(f.id)).toBe(true);
    await closeReports(f.id);
    await sweep();
    expect((await row(f.id)).state).toBe("purged");
    expect(await hasBytes(f.id)).toBe(false);
  });

  it("remove, then report inside the hour, keeps the bytes; a report after the purge is the 404", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    await w.m.req("DELETE", `files/${f.id}`, { reason: REASON });
    t += 30 * MINUTE;
    const res = await report(w.b, f.id);
    expect(res.statusCode, res.body).toBe(201);
    t += 2 * HOUR;
    await sweep();
    expect((await row(f.id)).state).toBe("removed");
    expect(await hasBytes(f.id)).toBe(true);
    // Another file, removed and purged: a report now is the unknown-file 404.
    const g = await posted(w.a, w.roomId);
    await w.a.req("DELETE", `files/${g.id}`, { now: true });
    await sweep();
    expect((await row(g.id)).state).toBe("purged");
    const late = await report(w.b, g.id);
    expect(late.statusCode).toBe(404);
    expect(late.json()).toEqual({ error: S.fileNotFound });
  });

  it("a report on a file the reporter can't see is the unknown-id 404 (a stranger, another room's member, a malformed id)", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    const stranger = await person(app);
    for (const [p, id] of [[stranger, f.id], [stranger, "nope"], [w.b, "00000000-0000-4000-8000-00000000beef"]] as const) {
      const res = await report(p, id);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: S.fileNotFound });
    }
    // An unattached file of someone else's: invisible to b.
    const pending = await uploadPicture(app, w.a, w.roomId, PNG);
    expect((await report(w.b, pending.id)).statusCode).toBe(404);
  });

  it("the uploader's stub, notification and DELETE answers are byte-for-byte equal for a reported and an unreported removal", async () => {
    const w = await world();
    const quiet = await posted(w.a, w.roomId);
    const loud = await posted(w.a, w.roomId);
    const rm1 = await w.m.req("DELETE", `files/${quiet.id}`, { reason: REASON, now: true });
    const rm2 = await w.m.req("DELETE", `files/${loud.id}`, { reason: REASON, now: true, report: true });
    expect([rm1.statusCode, rm1.body, rm1.headers["content-type"]]).toEqual([rm2.statusCode, rm2.body, rm2.headers["content-type"]]);
    const swap = (s: string, from: string, to: string) => s.split(from).join(to);
    const stub1 = (await w.a.req("GET", `files/${quiet.id}`)).body;
    const stub2 = (await w.a.req("GET", `files/${loud.id}`)).body;
    expect(swap(stub2, loud.id, quiet.id)).toBe(stub1);
    // The uploader's own DELETE on each: the same 204.
    const d1 = await w.a.req("DELETE", `files/${quiet.id}`);
    const d2 = await w.a.req("DELETE", `files/${loud.id}`);
    expect([d1.statusCode, d1.body]).toEqual([d2.statusCode, d2.body]);
    // The notifications: equal but for their own ids and the file's id.
    const page = (await w.a.req("GET", "notifications")).json() as NotificationsPage;
    const of = (id: string) => page.notifications.find((n) => n.fileId === id)!;
    const norm = (n: NotificationView, fid: string) => swap(JSON.stringify({ ...n, id: "x" }), fid, "F");
    expect(norm(of(loud.id), loud.id)).toBe(norm(of(quiet.id), quiet.id));
    expect(JSON.stringify(page)).not.toMatch(/report|held|sealed/i);
  });
});

describe("the site admin's routes", () => {
  it("404 `Not found` to anyone but an admin; to an admin, 404 `File not found` for a file no open report names; each answer audits file.admin.view", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    for (const url of [`admin/files/${f.id}`, `admin/files/${f.id}/content`, `admin/files/${f.id}/thumb`]) {
      for (const p of [w.o, w.m, w.a]) {
        const res = await p.req("GET", url);
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: "Not found" });
      }
      const res = await admin.req("GET", url);
      expect(res.statusCode, url).toBe(404);
      expect(res.json()).toEqual({ error: S.fileNotFound });
    }
    for (const url of [`admin/files/${f.id}/remove`, `admin/files/${f.id}/hold`]) {
      expect((await admin.req("POST", url, { reason: REASON })).json()).toEqual({ error: S.fileNotFound });
    }
    expect((await admin.req("POST", `admin/files/${f.id}/release`)).json()).toEqual({ error: S.fileNotFound });
    const views = async () => (await db.select().from(auditLog).where(and(eq(auditLog.action, "file.admin.view"), eq(auditLog.target, `file:${f.id}`)))).length;
    expect(await views()).toBe(0);
    // Reported: the admin reads it, its bytes under the header set, and each read is audited.
    expect((await report(w.b, f.id)).statusCode).toBe(201);
    const meta = await admin.req("GET", `admin/files/${f.id}`);
    expect(meta.statusCode).toBe(200);
    const v = meta.json() as AdminFileView;
    expect(v).toMatchObject({ id: f.id, roomId: w.roomId, kind: "image", state: "ready", uploader: { type: "user", id: w.a.id } });
    expect(v.sha256).toMatch(/^[0-9a-f]{64}$/);
    const bytes = await admin.req("GET", `admin/files/${f.id}/content`);
    expect(bytes.statusCode).toBe(200);
    expect(bytes.headers["content-security-policy"]).toContain("sandbox");
    expect(bytes.headers["content-type"]).toBe("image/png");
    expect((await admin.req("GET", `admin/files/${f.id}/thumb`)).statusCode).toBe(200);
    expect(await views()).toBe(3);
    // Closed: the door shuts again.
    await closeReports(f.id);
    expect((await admin.req("GET", `admin/files/${f.id}`)).statusCode).toBe(404);
  });

  it("the admin's removal: no undo, the uploader notified with the reason, purged once no open report names it", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    await report(w.b, f.id);
    const bad = await admin.req("POST", `admin/files/${f.id}/remove`, { reason: "x" });
    expect(bad.json()).toEqual({ error: S.removeReason });
    events.length = 0;
    expect((await admin.req("POST", `admin/files/${f.id}/remove`, { reason: "Against the site's rules" })).statusCode).toBe(204);
    expect(events.find((e) => e.event === "file.removed")!.data).toMatchObject({ fileId: f.id, by: "admin" });
    expect((await w.b.req("GET", `files/${f.id}/content`)).statusCode).toBe(404);
    const stub = (await w.a.req("GET", `files/${f.id}`)).json();
    expect(stub.removed).toEqual({ by: "admin", at: clock().toISOString(), canRestore: false }); // never the admin's reason
    const n = ((await w.a.req("GET", "notifications")).json() as NotificationsPage).notifications.find((x) => x.fileId === f.id)!;
    expect(n).toMatchObject({ kind: "file.removed", byRole: "admin", reason: "Against the site's rules" });
    expect((await row(f.id)).restoreUntil).toBeNull();
    expect((await db.select().from(auditLog).where(and(eq(auditLog.action, "file.remove.admin"), eq(auditLog.target, `file:${f.id}`))))).toHaveLength(1);
    await sweep();
    expect(await hasBytes(f.id)).toBe(true); // the report is still open
    await closeReports(f.id);
    await sweep();
    expect((await row(f.id)).state).toBe("purged");
  });

  it("a hold: 404 on every byte door (the stub reads as the admin's), under h/, kept through its room's purge and a --fix; release brings it back", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    await report(w.b, f.id);
    const bad = await admin.req("POST", `admin/files/${f.id}/hold`, {});
    expect(bad.json()).toEqual({ error: S.holdReason });
    events.length = 0;
    const held = await admin.req("POST", `admin/files/${f.id}/hold`, { reason: "Kept for the site's admin" });
    expect(held.statusCode, held.body).toBe(200);
    expect((held.json() as AdminFileView).held).toMatchObject({ reason: "Kept for the site's admin" });
    expect(events.find((e) => e.event === "file.removed")!.data).toMatchObject({ fileId: f.id, by: "admin" });
    for (const p of [w.a, w.b, w.o]) {
      for (const door of ["content", "thumb"]) expect((await p.req("GET", `files/${f.id}/${door}`)).statusCode).toBe(404);
      expect((await p.req("GET", `files/${f.id}`)).json().removed).toMatchObject({ by: "admin", canRestore: false });
    }
    expect(await hasBytes(f.id)).toBe(false);
    expect(await hasBytes(f.id, true)).toBe(true);
    expect(await tf.store.exists(fileKeys(f.id).heldThumb)).toBe(true);
    expect(await tf.store.exists(fileKeys(f.id).gone)).toBe(true);
    // Nobody but the admin is told: no notification to the uploader.
    expect(((await w.a.req("GET", "notifications")).json() as NotificationsPage).notifications.some((n) => n.fileId === f.id)).toBe(false);
    // The admin still reads it (held, even once the report is closed).
    await closeReports(f.id);
    expect((await admin.req("GET", `admin/files/${f.id}/content`)).statusCode).toBe(200);
    expect((await admin.req("GET", `admin/files/${f.id}/thumb`)).statusCode).toBe(200);
    // Release: back as it was, the bytes under f/ again, the marker gone, the room told.
    events.length = 0;
    const rel = await admin.req("POST", `admin/files/${f.id}/release`);
    expect(rel.statusCode, rel.body).toBe(200);
    expect(rel.json().held).toBeUndefined();
    expect(events.find((e) => e.event === "file.restored")!.data).toMatchObject({ file: { id: f.id } });
    expect((await w.b.req("GET", `files/${f.id}/content`)).statusCode).toBe(200);
    expect(await hasBytes(f.id)).toBe(true);
    expect(await tf.store.exists(fileKeys(f.id).gone)).toBe(false);
    expect((await admin.req("GET", `admin/files/${f.id}`)).statusCode).toBe(404); // neither reported nor held now
  });

  it("a held file survives its room's purge under a fake clock, the sweeper and a files:check --fix", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    await report(w.b, f.id);
    expect((await admin.req("POST", `admin/files/${f.id}/hold`, { reason: "Kept for the site's admin" })).statusCode).toBe(200);
    await closeReports(f.id);
    expect((await w.o.req("DELETE", `rooms/${w.roomId}`, { confirmName: "test room" })).statusCode).toBe(204);
    t += 31 * DAY;
    admin = await newAdmin(); // every session of before has run out
    expect(await purgeDeletedRooms(db, clock())).toBeGreaterThanOrEqual(1);
    await sweep();
    const r = await row(f.id);
    expect(r).toBeDefined();
    expect(r.roomId).toBeNull();
    expect(r.heldAt).not.toBeNull();
    const lines: string[] = [];
    expect(await filesCheck(db, tf.store, { fix: true, adoptFolder: false, yes: false }, t, (l) => lines.push(l), (l) => lines.push(l))).toBe(0);
    await sweep();
    expect(await row(f.id)).toBeDefined();
    expect(await hasBytes(f.id, true)).toBe(true);
    expect((await admin.req("GET", `admin/files/${f.id}`)).json()).toMatchObject({ id: f.id, held: {} });
  });

  it("a hold interrupted after its commit (no marker, bytes still under f/) is finished by the sweeper", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    await db.update(files).set({ heldAt: clock(), heldBy: admin.id, holdReason: "crashed", markerCheckedAt: null }).where(eq(files.id, f.id));
    expect((await w.b.req("GET", `files/${f.id}/content`)).statusCode).toBe(404); // unfetchable from the commit
    await sweep();
    expect(await hasBytes(f.id)).toBe(false);
    expect(await hasBytes(f.id, true)).toBe(true);
    expect(await tf.store.exists(fileKeys(f.id).gone)).toBe(true);
    expect((await row(f.id)).storageKey).toBe(fileKeys(f.id).heldOriginal);
  });

  it("GET /admin/files/usage: numbers and ids only", async () => {
    const res = await admin.req("GET", "admin/files/usage");
    expect(res.statusCode).toBe(200);
    const u = res.json() as AdminFilesUsage;
    expect(Object.keys(u).sort()).toEqual([
      "awaitingPurge", "bytes", "diskFreeBytes", "diskUsedPercent", "files", "held", "markedReady", "maxBytes", "missing", "orphans", "pending", "rooms", "state",
    ]);
    expect(u.state).toBe("ok");
    expect(u.diskUsedPercent).toBe(50);
    expect(u.bytes).toBeGreaterThan(0);
    expect(u.held).toBeGreaterThanOrEqual(1);
    for (const r of u.rooms) expect(Object.keys(r).sort()).toEqual(["bytes", "files", "roomId"]);
    expect(res.body).not.toMatch(/sha256|storage|f\/[0-9a-f]{2}\//);
    expect((await (await person(app)).req("GET", "admin/files/usage")).statusCode).toBe(404);
  });
});
