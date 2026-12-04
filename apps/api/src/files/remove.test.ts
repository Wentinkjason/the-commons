// What: UPLOADS-SPEC F1e, files/remove.test.ts: a person's removal and undo through the app (PGlite, files on in one temp
// folder, an injected clock): the role matrix (uploader, owner, mod, member, guest, an agent, the other person in a DM),
// the reason's rule, 404 on every byte door at once and the stub left, the hour by the clock (then the store no longer
// lists the key and the stub remains), `now` (and `now` on a removed file), undo by each allowed person and the 404 for
// everyone else and after the hour, the 409 when the message was deleted, `file.removed` and `file.restored` to the room,
// the uploader's notification (the reason, `byRole`, the room's name only while they can open it), no audit row holding
// a reason, the room's audit filter, and the room's switch (`files.who` on the start and on attach, the settings route's
// answers, `mods` set by making a room public).
// Why: the spec's test list for files/remove.test.ts (rule 6: removal is real; rule 7's "nobody but the admin is told").
// How to tell it works: `npm test -w apps/api -- files/remove`. Broken by hand when written (2026-12-03): mayRestore's
// "only a mod's removal is undone by others" line removed (the owner and a mod then undo the uploader's own removal and
// the matrix fails), and rooms/public.ts's `mods` line removed (the public-room case fails).
// What makes it stale: F1g (the web's dialog words are not tested here), F3 (agents upload: an agent's file's removal
// notifies its owner), F4 (cards and comments: restore locks another unit row).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000 }); // whole uploads and sweeps through the app; the repo's 60 s under a full suite's load
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, like } from "drizzle-orm";
import {
  FILES_SENTENCES as S, type AuditPage, type CreatedAgentKey, type LiveFileView, type NotificationsPage, type RemovedFileView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, files } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { fileKeys } from "./store.js";

const here = dirname(fileURLToPath(import.meta.url));
const PNG = readFileSync(join(here, "fixtures", "chrome-canvas.png"));
const THUMB = readFileSync(join(here, "fixtures", "chrome-canvas.jpg"));
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: BusEvent[] = [];
let t = Date.parse("2026-12-03T12:00:00.000Z");
const clock = () => new Date(t);

beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  bus.subscribe((ev) => void events.push(ev));
  app = buildApp({ db, bus, clock, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
});

const tick = () => { t += MINUTE; };
const sweep = () => app.fileSweeper!.runOnce(db);
const listed = async (prefix: string) => {
  const out: string[] = [];
  for await (const k of tf.store.list(prefix)) out.push(k);
  return out;
};

interface World { o: Person; m: Person; a: Person; b: Person; g: Person; roomId: string }
/** A room: o the owner, m a mod, a and b members, g a guest. */
async function world(): Promise<World> {
  tick();
  const [o, m, a, b, g] = await Promise.all([person(app), person(app), person(app), person(app), person(app)]);
  const roomId = await roomWith(o, [m, a, b, g]);
  for (const [p, role] of [[m, "mod"], [g, "guest"]] as const) {
    const r = await o.req("PATCH", `rooms/${roomId}/members/user/${p.id}`, { role });
    expect(r.statusCode, r.body).toBe(200);
  }
  return { o, m, a, b, g, roomId };
}
/** `p` uploads a picture and posts it; returns the file and the message ids. */
async function posted(p: Person, roomId: string): Promise<{ id: string; msgId: string }> {
  const f = await uploadPicture(app, p, roomId, PNG, { thumb: THUMB });
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body: "", attachments: [f.id] });
  expect(res.statusCode, res.body).toBe(201);
  return { id: f.id, msgId: res.json().id as string };
}
const del = (p: Person, id: string, body?: Record<string, unknown>) => p.req("DELETE", `files/${id}`, body);
const REASON = "Not something for this room";

describe("DELETE /files/:id: who may remove", () => {
  it("the role matrix: the uploader, the owner and a mod (with a reason) may; a member, a guest and an agent may not", async () => {
    const w = await world();
    const f1 = await posted(w.a, w.roomId);
    for (const p of [w.b, w.g]) {
      const res = await del(p, f1.id);
      expect(res.statusCode, res.body).toBe(403);
      expect(res.json()).toEqual({ error: S.onlyUploaderOrMod });
    }
    const agent = (await w.o.req("POST", "agents", { name: `Remover ${t}` })).json() as CreatedAgentKey;
    const viaKey = await app.inject({ method: "DELETE", url: `/api/v1/files/${f1.id}`, headers: { authorization: `Bearer ${agent.key}` } });
    expect(viaKey.statusCode).toBe(403);
    // A mod (and the owner) on someone else's: a reason of 3 to 500 characters after the trim, never key-shaped.
    for (const bad of [undefined, "", "  no  ", "x".repeat(501), 42, `cmn_0123456789ab_${"a".repeat(43)}`]) {
      const res = await del(w.m, f1.id, bad === undefined ? {} : { reason: bad });
      expect(res.statusCode, `${String(bad).slice(0, 20)}: ${res.body}`).toBe(400);
      expect(res.json()).toEqual({ error: S.removeReason });
    }
    // The uploader can't remove and report.
    const rep = await del(w.a, f1.id, { report: true });
    expect(rep.statusCode).toBe(400);
    expect(rep.json()).toEqual({ error: S.onlyModsReport });
    expect((await del(w.m, f1.id, { reason: `  ${REASON}  ` })).statusCode).toBe(204);
    expect((await db.select().from(files).where(eq(files.id, f1.id)))[0]).toMatchObject({ state: "removed", removedHow: "mod", removeReason: REASON });
    const f2 = await posted(w.a, w.roomId);
    expect((await del(w.o, f2.id, { reason: REASON })).statusCode).toBe(204);
    const f3 = await posted(w.a, w.roomId);
    expect((await del(w.a, f3.id)).statusCode).toBe(204); // the uploader: no reason
    expect((await db.select().from(files).where(eq(files.id, f3.id)))[0]).toMatchObject({ removedHow: "uploader", removeReason: null });
    // Again: 204 with nothing new.
    const before = await db.select().from(files).where(eq(files.id, f3.id));
    expect((await del(w.a, f3.id)).statusCode).toBe(204);
    expect(await db.select().from(files).where(eq(files.id, f3.id))).toEqual(before);
    // Unknown and malformed: the one 404.
    for (const id of ["00000000-0000-4000-8000-00000000dead", "nope"]) {
      const res = await del(w.o, id);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: S.fileNotFound });
    }
  });

  it("in a DM only the uploader: the other person is 403", async () => {
    tick();
    const [x, y] = [await person(app), await person(app)];
    await roomWith(x, [y], "shared");
    const dmId = (await x.req("POST", "dms", { userId: y.id })).json().id as string;
    const f = await posted(x, dmId);
    const res = await del(y, f.id, { reason: REASON });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: S.onlyUploaderOrMod });
    expect((await del(x, f.id)).statusCode).toBe(204);
  });
});

describe("what a removal does", () => {
  it("404 on every byte door at once, the stub stays; the hour by the clock, then the bytes are gone and the stub remains", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    expect((await w.b.req("GET", `files/${f.id}/content`)).statusCode).toBe(200);
    events.length = 0;
    expect((await del(w.m, f.id, { reason: REASON })).statusCode).toBe(204);
    for (const p of [w.a, w.b, w.o]) {
      for (const door of ["content", "thumb"]) {
        const res = await p.req("GET", `files/${f.id}/${door}`);
        expect(res.statusCode, `${door} as ${p.name}`).toBe(404);
        expect(res.headers["content-security-policy"]).toBeUndefined();
      }
    }
    const stub = (await w.b.req("GET", `files/${f.id}`)).json() as RemovedFileView;
    expect(Object.keys(stub).sort()).toEqual(["id", "removed", "roomId"]);
    expect(stub.removed).toEqual({ by: "mod", at: clock().toISOString(), canRestore: false }); // a member: no reason, no undo
    expect((await w.a.req("GET", `files/${f.id}`)).json().removed).toEqual({ by: "mod", at: clock().toISOString(), canRestore: false, reason: REASON });
    expect((await w.m.req("GET", `files/${f.id}`)).json().removed).toMatchObject({ canRestore: true, reason: REASON });
    const ev = events.find((e) => e.event === "file.removed")!;
    expect(ev.data).toEqual({ roomId: w.roomId, fileId: f.id, unit: { type: "message", id: f.msgId }, by: "mod" });
    expect(await tf.store.exists(fileKeys(f.id).gone)).toBe(true);
    // 59 minutes: the bytes are still there.
    t += 59 * MINUTE;
    await sweep();
    expect(await listed(`f/${fileKeys(f.id).original.slice(2, 4)}/`)).toContain(fileKeys(f.id).original);
    // Past the hour: purged, the store no longer lists the key, the stub remains.
    t += 2 * MINUTE;
    await sweep();
    await sweep(); // pass 7 spends the tombstones the purge wrote (due now)
    expect((await db.select().from(files).where(eq(files.id, f.id)))[0].state).toBe("purged");
    expect(await listed("f/")).not.toContain(fileKeys(f.id).original);
    expect((await w.b.req("GET", `files/${f.id}`)).json()).toMatchObject({ id: f.id, removed: { by: "mod" } });
    expect((await w.m.req("POST", `files/${f.id}/restore`)).statusCode).toBe(404);
  });

  it("`now`: purged at the next sweep, no undo; `now` on a removed file moves its purge to now", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    expect((await del(w.a, f.id, { now: true })).statusCode).toBe(204);
    expect((await w.a.req("GET", `files/${f.id}`)).json().removed.canRestore).toBe(false);
    expect((await w.a.req("POST", `files/${f.id}/restore`)).statusCode).toBe(404);
    await sweep();
    expect((await db.select().from(files).where(eq(files.id, f.id)))[0].state).toBe("purged");
    const g = await posted(w.a, w.roomId);
    expect((await del(w.m, g.id, { reason: REASON })).statusCode).toBe(204);
    expect((await w.m.req("GET", `files/${g.id}`)).json().removed.canRestore).toBe(true);
    expect((await del(w.m, g.id, { reason: REASON, now: true })).statusCode).toBe(204);
    expect((await w.m.req("GET", `files/${g.id}`)).json().removed.canRestore).toBe(false);
    await sweep();
    expect((await db.select().from(files).where(eq(files.id, g.id)))[0].state).toBe("purged");
  });
});

describe("POST /files/:id/restore", () => {
  it("undo by each allowed person (the remover; for a mod's removal the owner and the other mods), never the uploader; 404 for the rest and after the hour", async () => {
    const w = await world();
    const m2 = await person(app);
    const inv = (await w.o.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    await m2.req("POST", `invites/${inv}/accept`);
    await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${m2.id}`, { role: "mod" });
    // The uploader's own removal: the uploader restores it; nobody else (a mod neither).
    const own = await posted(w.a, w.roomId);
    await del(w.a, own.id);
    for (const p of [w.m, w.o, w.b]) expect((await p.req("POST", `files/${own.id}/restore`)).statusCode, p.name).toBe(404);
    events.length = 0;
    const back = await w.a.req("POST", `files/${own.id}/restore`);
    expect(back.statusCode, back.body).toBe(200);
    expect((back.json() as LiveFileView).id).toBe(own.id);
    expect(back.json().removed).toBeUndefined();
    expect((await w.b.req("GET", `files/${own.id}/content`)).statusCode).toBe(200); // the marker went first
    const ev = events.find((e) => e.event === "file.restored")!;
    expect(ev.data).toMatchObject({ roomId: w.roomId, unit: { type: "message", id: own.msgId }, file: { id: own.id } });
    // A mod's removal: the mod, the owner and the other mod each may undo; the uploader and a member may not.
    for (const undoer of [w.m, w.o, m2]) {
      const f = await posted(w.a, w.roomId);
      await del(w.m, f.id, { reason: REASON });
      for (const p of [w.a, w.b, w.g]) {
        const res = await p.req("POST", `files/${f.id}/restore`);
        expect(res.statusCode, p.name).toBe(404);
        expect(res.json()).toEqual({ error: S.fileNotFound });
      }
      expect((await undoer.req("POST", `files/${f.id}/restore`)).statusCode, undoer.name).toBe(200);
      expect((await undoer.req("POST", `files/${f.id}/restore`)).statusCode).toBe(404); // not removed any more
    }
    // After the hour: no undo.
    const late = await posted(w.a, w.roomId);
    await del(w.m, late.id, { reason: REASON });
    t += HOUR + 1000;
    expect((await w.m.req("POST", `files/${late.id}/restore`)).statusCode).toBe(404);
  });

  it("409 when the message it was on has been deleted (a delete after the removal)", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    await del(w.m, f.id, { reason: REASON });
    expect((await w.a.req("DELETE", `messages/${f.msgId}`)).statusCode).toBe(204);
    const res = await w.m.req("POST", `files/${f.id}/restore`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: S.messageDeleted });
    expect((await w.b.req("POST", `files/${f.id}/restore`)).statusCode).toBe(404); // not someone who may undo it
  });
});

describe("the uploader's notification, the audit log", () => {
  it("a mod's removal notifies the uploader with the reason; the room's name only while they can open it; no audit row holds a reason", async () => {
    const w = await world();
    const f = await posted(w.a, w.roomId);
    const secret = `Reason ${t} only for the uploader`;
    expect((await del(w.m, f.id, { reason: secret })).statusCode).toBe(204);
    const page = (await w.a.req("GET", "notifications")).json() as NotificationsPage;
    const n = page.notifications.find((x) => x.kind === "file.removed")!;
    expect(n).toMatchObject({ kind: "file.removed", fileId: f.id, byRole: "mod", reason: secret, roomId: w.roomId, roomName: "test room" });
    expect(n.by).toBeUndefined(); // never who
    // The uploader's own removal notifies nobody.
    const mine = await posted(w.a, w.roomId);
    await del(w.a, mine.id);
    expect(((await w.a.req("GET", "notifications")).json() as NotificationsPage).notifications.filter((x) => x.kind === "file.removed")).toHaveLength(1);
    // No audit row carries the reason, anywhere.
    const rows = await db.select().from(auditLog).where(like(auditLog.target, `file:${f.id}%`));
    expect(rows.map((r) => r.action)).toContain("file.remove.mod");
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(secret);
    // The room's audit log (owner and mods) shows file.remove.mod and file.restore.
    const g = await posted(w.a, w.roomId);
    await del(w.m, g.id, { reason: REASON });
    await w.o.req("POST", `files/${g.id}/restore`);
    const audit = (await w.o.req("GET", `rooms/${w.roomId}/audit`)).json() as AuditPage;
    expect(audit.entries.map((e) => e.action)).toEqual(expect.arrayContaining(["file.remove.mod", "file.restore"]));
    // The uploader leaves: the notification keeps the reason but loses the room.
    expect((await w.a.req("DELETE", `rooms/${w.roomId}/members/me`)).statusCode).toBe(204);
    const after = ((await w.a.req("GET", "notifications")).json() as NotificationsPage).notifications.find((x) => x.id === n.id)!;
    expect(after.roomId).toBeUndefined();
    expect(after.roomName).toBeUndefined();
    expect(after).toMatchObject({ fileId: f.id, byRole: "mod", reason: secret, closed: true });
  });
});

describe("the room's switch: files.who", () => {
  it("PATCH /rooms/:id/settings {files}: the owner only, the three words, a same value writes nothing; GET /rooms/:id shows it", async () => {
    const w = await world();
    expect((await w.o.req("GET", `rooms/${w.roomId}`)).json().fileSettings).toEqual({ who: "members" });
    const bad = await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { files: { who: "everyone" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: S.whoBad });
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { files: {} })).json()).toEqual({ error: S.whoBad });
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { files: { who: "mods", x: 1 } })).json()).toEqual({ error: "Unknown field: files.x" });
    const none = await w.o.req("PATCH", `rooms/${w.roomId}/settings`, {});
    expect(none.statusCode).toBe(400);
    expect(none.json()).toEqual({ error: S.settingsEmpty });
    expect((await w.m.req("PATCH", `rooms/${w.roomId}/settings`, { files: { who: "mods" } })).statusCode).toBe(403);
    const set = await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { files: { who: "mods" } });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json().files).toEqual({ who: "mods" });
    expect(set.json().agents).toMatchObject({ policy: expect.any(String) });
    const audits = async () => (await db.select().from(auditLog).where(eq(auditLog.action, "room.settings"))).filter((r) => r.roomId === w.roomId).length;
    const n = await audits();
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { files: { who: "mods" } })).json().files).toEqual({ who: "mods" });
    expect(await audits()).toBe(n); // the same value: nothing written
    expect((await w.o.req("GET", `rooms/${w.roomId}`)).json().fileSettings).toEqual({ who: "mods" });
    // agents alone still works, and keeps files.who.
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { agents: { max: 4 } })).json()).toMatchObject({ agents: { max: 4 }, files: { who: "mods" } });
    // A DM has no settings.
    tick();
    const [x, y] = [await person(app), await person(app)];
    await roomWith(x, [y], "shared");
    const dmId = (await x.req("POST", "dms", { userId: y.id })).json().id as string;
    expect((await x.req("PATCH", `rooms/${dmId}/settings`, { files: { who: "off" } })).statusCode).toBe(403);
    expect((await x.req("GET", `rooms/${dmId}`)).json().fileSettings).toBeUndefined();
  });

  it("the matrix on the start and on attach: members, mods, off", async () => {
    const w = await world();
    const start = (p: Person) => p.req("POST", `rooms/${w.roomId}/uploads`, { size: PNG.length });
    // members (default): a member starts; a guest never.
    expect((await start(w.b)).statusCode).toBe(201);
    expect((await start(w.g)).json()).toEqual({ error: S.guests });
    // A member's finished upload, then the switch to mods: the start is 403 and so is the attach.
    const ready = await uploadPicture(app, w.b, w.roomId, PNG);
    await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { files: { who: "mods" } });
    const m403 = await start(w.b);
    expect(m403.statusCode).toBe(403);
    expect(m403.json()).toEqual({ error: S.modsOnly });
    const attach = await w.b.req("POST", `rooms/${w.roomId}/messages`, { body: "late", attachments: [ready.id] });
    expect(attach.statusCode).toBe(403);
    expect(attach.json()).toEqual({ error: S.modsOnly });
    expect((await start(w.m)).statusCode).toBe(201);
    expect((await start(w.o)).statusCode).toBe(201);
    // off: nobody, the owner included.
    await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { files: { who: "off" } });
    for (const p of [w.o, w.m, w.b]) {
      const res = await start(p);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: S.roomOff });
    }
    // Back to members: the member's waiting picture attaches.
    tick();
    await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { files: { who: "members" } });
    expect((await w.b.req("POST", `rooms/${w.roomId}/messages`, { body: "now", attachments: [ready.id] })).statusCode).toBe(201);
  });

  it("making a room public sets it to mods in the same change (a room whose files are off stays off)", async () => {
    const w = await world();
    const pub = await w.o.req("PATCH", `rooms/${w.roomId}`, { visibility: "public", confirm: true });
    expect(pub.statusCode, pub.body).toBe(200);
    expect((await w.o.req("GET", `rooms/${w.roomId}`)).json().fileSettings).toEqual({ who: "mods" });
    expect((await w.b.req("POST", `rooms/${w.roomId}/uploads`, { size: PNG.length })).json()).toEqual({ error: S.modsOnly });
    // Off stays off.
    const v = await world();
    await v.o.req("PATCH", `rooms/${v.roomId}/settings`, { files: { who: "off" } });
    await v.o.req("PATCH", `rooms/${v.roomId}`, { visibility: "public", confirm: true });
    expect((await v.o.req("GET", `rooms/${v.roomId}`)).json().fileSettings).toEqual({ who: "off" });
  });
});
