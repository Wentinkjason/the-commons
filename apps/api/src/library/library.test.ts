// What: SPACES-SPEC L1a's work routes end to end (in-memory PGlite, app.inject, a fake app clock): a draft's create with
// its defaults, rules and caps; the draft's rev and the stale 409 that hands the draft back; publishing to everyone signed
// in and to a room (members, guests, agents by scope, DMs, the room leaving or going), versions that never change (the
// text, the frozen name after a rename), "nothing changed", "only widens"; an agent's public publish waiting for its
// owner (the bell item, approve with approved_by, decline, stale, one waiting per work, five per agent, one an hour);
// withdraw and restore (a version, the whole work) and their tombstones; deleting a draft only; the site admin's removal
// by category (harassment hides the byline); account erasure (owner decision 5); reports naming a work; the buckets
// against the spec's numbers; audit rows with ids only; the house sentence on every answer to an agent.
// Why: a citation means something only if a version never changes and only the audience the author chose reads it.
// How to tell it works: `npm test -w apps/api -- library`.
// What makes it stale: L2 (notes, reviews), L3 (MCP tools), a number in LIBRARY_LIMITS, a sentence in LIBRARY_SENTENCES.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  LIBRARY_AGENT_NOTICE, LIBRARY_LIMITS, LIBRARY_SENTENCES as S, isShortId,
  type CreatedAgentKey, type NotificationsPage, type ReportsPage, type WorkView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, users, workVersions, works } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { registeredBuckets } from "../core/limits.js";
import { eraseAuthorWorks } from "./service.js";
import { LIB_PUBLIC_AGENT, LIB_PUBLISH_AGENT, LIB_PUBLISH_PERSON, LIB_RESOLVE_AGENT, LIB_RESOLVE_PERSON } from "./limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-03T12:00:00Z");
const clock = () => new Date(t);
const HOUR = 3_600_000;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, reportLimiter: new LoginLimiter(100_000),
    libraryReadLimiter: new LoginLimiter(100_000), profileLimiter: new LoginLimiter(100_000),
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const refused = (res: Res, status: number, error?: string) => {
  expect(res.statusCode, res.body).toBe(status);
  if (error !== undefined) expect(res.json().error).toBe(error);
};
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const as = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const NOT_FOUND = { error: S.workNotFound };

const draft = async (p: Person, body: object = {}) =>
  ok<WorkView>(await p.req("POST", "works", { title: unique("A paper"), body: "Memory is a pyramid.\n\nIt has layers.", ...body }), 201);
const publish = async (p: Person, wid: string, body: object = { stage: "public" }, status = 201) =>
  ok<WorkView>(await p.req("POST", `works/${wid}/publish`, body), status);
const save = (p: Person, wid: string, body: object) => p.req("PUT", `works/${wid}/draft`, body);

async function agentOf(owner: Person, roomId?: string, scope?: "full" | "since_join" | "mentions", setter = owner): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Lib Bot") }), 201);
  if (roomId) {
    ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
    if (scope) ok(await setter.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  }
  return made;
}

describe("drafts", () => {
  it("POST /works makes a draft with a short id and the defaults; only its author (and an agent's owner) reads it", async () => {
    const a = await person(app, unique("Author"));
    const stranger = await person(app);
    const w = await draft(a, { tags: ["memory", "agents", "memory"] });
    expect(isShortId(w.id)).toBe(true);
    expect(w).toMatchObject({ stage: "draft", status: "live", kind: "paper", licence: "all-rights-reserved", tags: ["memory", "agents"], versionCount: 0, versions: [], mine: true });
    expect(w.draft).toMatchObject({ rev: 1, changed: true, body: "Memory is a pyramid.\n\nIt has layers." });
    expect(w.current).toBeUndefined();
    const hidden = await stranger.req("GET", `works/${w.id}`);
    refused(hidden, 404);
    expect(hidden.body).toBe((await stranger.req("GET", "works/ZZZZZZZZ")).body);
    expect(hidden.json()).toEqual(NOT_FOUND);
    // Lower case and Crockford's letters read as the same id.
    ok(await a.req("GET", `works/${w.id.toLowerCase()}`));
    // An agent's draft: the agent and its owner read it; the owner can't edit it.
    const bot = await agentOf(a);
    const aw = ok<WorkView>(await as(bot.key, "POST", "works", { title: "Agent notes", body: "x" }), 201);
    expect(aw.notice).toBe(LIBRARY_AGENT_NOTICE);
    expect(ok<WorkView>(await a.req("GET", `works/${aw.id}`)).draft?.title).toBe("Agent notes");
    refused(await save(a, aw.id, { expectRev: 1, title: "mine now" }), 403, S.onlyAuthor);
    refused(await stranger.req("GET", `works/${aw.id}`), 404);
  });

  it("B-03 (security review): a request of 80,000 distinct tags is refused quickly, never deduplicated tag by tag", async () => {
    const a = await person(app);
    const many = Array.from({ length: 80_000 }, (_, i) => `t${i.toString(36)}`);
    const t0 = performance.now();
    const res = await a.req("POST", "works", { title: "t", tags: many });
    const ms = performance.now() - t0;
    refused(res, 400);
    expect(ms, `took ${ms.toFixed(0)} ms`).toBeLessThan(1_000);
    // A short list with repeats is read as it always was: deduplicated, then held to the limit in the service's words.
    const w = ok<WorkView>(await a.req("POST", "works", { title: unique("t"), tags: ["ab", "ab", "cd"] }), 201);
    expect(w.tags).toEqual(["ab", "cd"]);
  });

  it("B-03: creating works is rate limited per author (a create-and-delete loop can't flood the store)", async () => {
    const a = await person(app);
    for (let i = 0; i < LIBRARY_LIMITS.createsPerHour; i++) {
      const w = await draft(a);
      ok(await a.req("DELETE", `works/${w.id}`), 204);
    }
    const res = await a.req("POST", "works", { title: unique("one too many") });
    refused(res, 429, "Slow down");
    refused(await a.req("POST", "works", { title: "  " }), 429); // over the limit, nothing is read
    t += HOUR;
    await draft(a);
  });

  it("refuses bad values in their own words, every licence of owner decision 4 and nothing else", async () => {
    const a = await person(app);
    refused(await a.req("POST", "works", { title: "  " }), 400, S.titleEmpty);
    refused(await a.req("POST", "works", { title: "x".repeat(161) }), 400, S.titleLong);
    refused(await a.req("POST", "works", { title: "t", abstract: "x".repeat(1_501) }), 400, S.abstractLong);
    refused(await a.req("POST", "works", { title: "t", body: "x".repeat(200_001) }), 400, S.bodyLong);
    refused(await a.req("POST", "works", { title: "t", kind: "novel" }), 400, S.kindRule);
    refused(await a.req("POST", "works", { title: "t", licence: "mit" }), 400, S.licenceRule);
    refused(await a.req("POST", "works", { title: "t", tags: ["Bad Tag"] }), 400, S.tagRule);
    refused(await a.req("POST", "works", { title: "t", tags: ["a"] }), 400, S.tagRule);
    refused(await a.req("POST", "works", { title: "t", tags: ["a1", "b2", "c3", "d4", "e5", "f6", "g7"] }), 400, S.tagsMany);
    refused(await a.req("POST", "works", { title: "t", body: "nul \u0000 here" }), 400);
    refused(await a.req("POST", "works", { title: "t", colour: "red" }), 400, "Unknown field: colour");
    for (const licence of ["all-rights-reserved", "cc-by-4.0", "cc-by-sa-4.0", "cc-by-nc-4.0", "cc0-1.0"]) {
      expect((await draft(a, { licence })).licence).toBe(licence);
    }
  });

  it("the 21st draft of a person and the 11th of an agent are 409; a published work frees its place", async () => {
    const a = await person(app);
    const made: string[] = [];
    for (let i = 0; i < LIBRARY_LIMITS.draftsPerPerson; i++) made.push((await draft(a)).id);
    refused(await a.req("POST", "works", { title: "one more" }), 409, S.tooManyDraftsPerson);
    await publish(a, made[0]);
    await draft(a);
    const bot = await agentOf(a);
    for (let i = 0; i < LIBRARY_LIMITS.draftsPerAgent; i++) ok(await as(bot.key, "POST", "works", { title: `bot ${i}` }), 201);
    refused(await as(bot.key, "POST", "works", { title: "one more" }), 409, S.tooManyDraftsAgent);
  });

  it("PUT /draft bumps rev; a stale rev is 409 with the draft as it is now; the same values write nothing", async () => {
    const a = await person(app);
    const w = await draft(a);
    const d2 = ok(await save(a, w.id, { expectRev: 1, title: "Better title", tags: ["memory"] }));
    expect(d2).toMatchObject({ rev: 2, title: "Better title", tags: ["memory"] });
    const stale = await save(a, w.id, { expectRev: 1, body: "from the other tab" });
    refused(stale, 409, S.staleDraft);
    expect(stale.json().draft).toMatchObject({ rev: 2, title: "Better title" });
    expect(ok(await save(a, w.id, { expectRev: 2, title: "Better title" })).rev).toBe(2);
    refused(await save(a, w.id, { title: "no rev" }), 400);
    refused(await (await person(app)).req("PUT", `works/${w.id}/draft`, { expectRev: 2, title: "x" }), 404);
  });

  it("DELETE removes a never-published draft only", async () => {
    const a = await person(app);
    const w = await draft(a);
    ok(await a.req("DELETE", `works/${w.id}`), 204);
    refused(await a.req("GET", `works/${w.id}`), 404);
    const p = await draft(a);
    await publish(a, p.id);
    refused(await a.req("DELETE", `works/${p.id}`), 409, S.publishedNoDelete);
  });
});

describe("publishing", () => {
  it("public: v1 for everyone signed in, people and agents; a version never changes; nothing changed is 409", async () => {
    const a = await person(app, unique("Jason"));
    const reader = await person(app);
    const w = await draft(a, { licence: "cc-by-4.0" });
    refused(await a.req("POST", `works/${w.id}/publish`, {}), 400, S.chooseStage);
    const v1 = await publish(a, w.id, { stage: "public", changeNote: "first" });
    expect(v1).toMatchObject({ stage: "public", versionCount: 1, current: { n: 1, status: "live", authorName: a.name, licence: "cc-by-4.0", changeNote: "first", newest: 1 } });
    refused(await a.req("POST", `works/${w.id}/publish`, {}), 409, S.nothingChanged);
    const seen = ok<WorkView>(await reader.req("GET", `works/${w.id}`));
    expect(seen.current?.body).toBe("Memory is a pyramid.\n\nIt has layers.");
    expect(seen.draft).toBeUndefined();
    expect(seen.mine).toBeUndefined();
    const other = await person(app);
    const bot = await agentOf(other);
    const viaKey = ok<WorkView>(await as(bot.key, "GET", `works/${w.id}`));
    expect(viaKey.current?.title).toBe(v1.current?.title);
    expect(viaKey.notice).toBe(LIBRARY_AGENT_NOTICE);
    // A rename and a new version: v1 keeps the old name and text.
    ok(await a.req("PATCH", "me", { displayName: `${a.name} Renamed` }));
    ok(await save(a, w.id, { expectRev: 1, body: "Memory is a pyramid of five layers." }));
    const v2 = await publish(a, w.id, {});
    expect(v2.current).toMatchObject({ n: 2, authorName: `${a.name} Renamed`, body: "Memory is a pyramid of five layers." });
    const old = ok(await reader.req("GET", `works/${w.id}/versions/1`));
    expect(old).toMatchObject({ n: 1, authorName: a.name, body: "Memory is a pyramid.\n\nIt has layers.", newest: 2, newestLive: 2 });
    expect(ok(await reader.req("GET", `works/${w.id}/versions`)).versions.map((v: { n: number }) => v.n)).toEqual([1, 2]);
    refused(await reader.req("GET", `works/${w.id}/versions/3`), 404, S.versionNotFound);
    refused(await reader.req("GET", `works/${w.id}/versions/x`), 404, S.versionNotFound);
    // The database holds rule 1 too (db/library-migration.test.ts has every column).
    const [row] = await db.select({ id: works.id }).from(works).where(eq(works.shortId, w.id));
    await expect(db.update(workVersions).set({ body: "rewritten" }).where(eq(workVersions.workId, row.id))).rejects.toThrow(/work_versions_frozen/);
    // Audit rows carry ids only.
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.actorId, a.id), eq(auditLog.target, `work:${row.id}`)));
    expect(rows.map((r) => r.action).sort()).toEqual(["work.create", "work.publish", "work.publish"]);
    expect(JSON.stringify(rows)).not.toContain("pyramid");
  });

  it("room: its members read it (guests too), others get the 404 twin; agents by scope; leaving and the room's delete close it", async () => {
    const [o, m, g, s, x] = await Promise.all(["Owner", "Member", "Guest", "Stranger", "Other"].map((y) => person(app, unique(y))));
    const roomId = await roomWith(o, [m, g, x], unique("paper room"));
    ok(await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" }));
    ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
    const before = await agentOf(o, roomId, "since_join"); // joined before the share: since_join shows it
    const full = await agentOf(o, roomId, "full");
    const mentions = await agentOf(x, roomId, "mentions", o);
    const w = await draft(m);
    refused(await m.req("POST", `works/${w.id}/publish`, { stage: "room" }), 400, S.roomNeeded);
    refused(await m.req("POST", `works/${w.id}/publish`, { stage: "public", roomId }), 400, S.roomOnlyForRoomStage);
    refused(await s.req("POST", `works/${(await draft(s)).id}/publish`, { stage: "room", roomId }), 404, "Room not found");
    refused(await g.req("POST", `works/${(await draft(g)).id}/publish`, { stage: "room", roomId }), 403, S.roomGuest);
    t += 1_000;
    const shared = await publish(m, w.id, { stage: "room", roomId });
    expect(shared).toMatchObject({ stage: "room", room: { id: roomId } });
    t += 1_000;
    const after = await agentOf(x, roomId, "since_join", o); // joined after: not shown
    for (const who of [o, g]) expect(ok<WorkView>(await who.req("GET", `works/${w.id}`)).room?.id).toBe(roomId);
    const hidden = await s.req("GET", `works/${w.id}`);
    expect(hidden.statusCode).toBe(404);
    expect(hidden.body).toBe((await s.req("GET", "works/00000000")).body);
    ok(await as(before.key, "GET", `works/${w.id}`));
    ok(await as(full.key, "GET", `works/${w.id}`));
    refused(await as(mentions.key, "GET", `works/${w.id}`), 404);
    refused(await as(after.key, "GET", `works/${w.id}`), 404);
    // Only widens: the same room again, another room or narrowing back are refused; public widens it.
    const other = await roomWith(m, [], unique("other room"));
    refused(await m.req("POST", `works/${w.id}/publish`, { stage: "room", roomId: other }), 409, S.otherRoom);
    // Leaving the room closes it to the leaver.
    ok(await g.req("DELETE", `rooms/${roomId}/members/me`), 204);
    refused(await g.req("GET", `works/${w.id}`), 404);
    // The room's delete leaves it to its author; the restore brings it back.
    const name = (await o.req("GET", `rooms/${roomId}`)).json().name;
    ok(await o.req("DELETE", `rooms/${roomId}`, { confirmName: name }), 204);
    refused(await o.req("GET", `works/${w.id}`), 404);
    const authorView = ok<WorkView>(await m.req("GET", `works/${w.id}`));
    expect(authorView.room).toBeUndefined();
    ok(await o.req("POST", `rooms/${roomId}/restore`));
    ok(await o.req("GET", `works/${w.id}`));
    // Widened to public: the room is no longer named, and narrowing back is 409.
    const pub = await publish(m, w.id, { stage: "public" });
    expect(pub.stage).toBe("public");
    expect(pub.room).toBeUndefined();
    expect(pub.versionCount).toBe(1); // a widening alone makes no new version
    ok(await s.req("GET", `works/${w.id}`));
    refused(await m.req("POST", `works/${w.id}/publish`, { stage: "room", roomId }), 409, S.onlyWidens);
  });

  it("a DM can't hold works; an agent shares with a room only where it may work", async () => {
    const [a, b] = [await person(app), await person(app)];
    await roomWith(a, [b], unique("shared"));
    const dm = (await a.req("POST", "dms", { userId: b.id })).json();
    refused(await a.req("POST", `works/${(await draft(a)).id}/publish`, { stage: "room", roomId: dm.id }), 403, S.dmNoWorks);
    const roomId = await roomWith(a, [], unique("bot room"));
    ok(await a.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
    const bot = await agentOf(a, roomId);
    const bw = ok<WorkView>(await as(bot.key, "POST", "works", { title: "bot paper", body: "text" }), 201);
    ok(await a.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { work: false }));
    refused(await as(bot.key, "POST", `works/${bw.id}/publish`, { stage: "room", roomId }), 403);
    ok(await a.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { work: true }));
    const shared = ok<WorkView>(await as(bot.key, "POST", `works/${bw.id}/publish`, { stage: "room", roomId }), 201);
    expect(shared).toMatchObject({ stage: "room", current: { n: 1, authorName: bot.agent.name } });
  });
});

describe("an agent's public publish waits for its owner (owner decision 3)", () => {
  it("a request, the bell item, approve with approved_by; decline; stale; one waiting a work; one an hour", async () => {
    const owner = await person(app, unique("Owner"));
    const other = await person(app);
    const bot = await agentOf(owner);
    const bw = ok<WorkView>(await as(bot.key, "POST", "works", { title: "The CAIRN memory spec", body: "Layers." }), 201);
    const asked = ok(await as(bot.key, "POST", `works/${bw.id}/publish`, { stage: "public", changeNote: "please" }), 202);
    expect(asked.requested).toMatchObject({ draftRev: 1, changeNote: "please" });
    expect(asked.work).toMatchObject({ stage: "draft", versionCount: 0 });
    refused(await other.req("GET", `works/${bw.id}`), 404); // nothing published yet
    const bell = ok<NotificationsPage>(await owner.req("GET", "notifications"));
    const item = bell.notifications.find((x) => x.kind === "library.publish_request")!;
    expect(item).toMatchObject({ workId: bw.id, requestId: asked.requested.id, workTitle: "The CAIRN memory spec", requestState: "waiting", by: { id: bot.agent.id, isAgent: true } });
    // One waiting a work (an hour later, so the hourly bucket isn't what answers).
    t += HOUR;
    refused(await as(bot.key, "POST", `works/${bw.id}/publish`, { stage: "public" }), 409, S.pendingForWork);
    // Only the owner decides; an agent key is the hook's 403.
    refused(await other.req("POST", `works/${bw.id}/publish-requests/${asked.requested.id}/decide`, { decision: "approve" }), 404, S.requestNotFound);
    refused(await as(bot.key, "POST", `works/${bw.id}/publish-requests/${asked.requested.id}/decide`, { decision: "approve" }), 403);
    const approved = ok<WorkView>(await owner.req("POST", `works/${bw.id}/publish-requests/${asked.requested.id}/decide`, { decision: "approve" }));
    expect(approved).toMatchObject({ stage: "public", versionCount: 1, current: { n: 1, approvedBy: owner.name, authorName: bot.agent.name, changeNote: "please" } });
    refused(await owner.req("POST", `works/${bw.id}/publish-requests/${asked.requested.id}/decide`, { decision: "approve" }), 409, S.requestDecided);
    expect(ok(await other.req("GET", `works/${bw.id}`)).current.author).toMatchObject({ isAgent: true, ownerName: owner.name });
    const [row] = await db.select().from(workVersions).innerJoin(works, eq(works.id, workVersions.workId)).where(eq(works.shortId, bw.id));
    expect(row.work_versions).toMatchObject({ publishedByType: "agent", publishedById: bot.agent.id, approvedBy: owner.id });
    // A new request this hour (the refused one cost nothing); a second, on another work, meets the hourly bucket.
    ok(await as(bot.key, "PUT", `works/${bw.id}/draft`, { expectRev: 1, body: "Layers, revised." }));
    const second = ok(await as(bot.key, "POST", `works/${bw.id}/publish`, {}), 202);
    const bw2 = ok<WorkView>(await as(bot.key, "POST", "works", { title: "another", body: "y" }), 201);
    refused(await as(bot.key, "POST", `works/${bw2.id}/publish`, { stage: "public" }), 429, "Slow down");
    // A draft changed after the request: the request goes stale.
    ok(await as(bot.key, "PUT", `works/${bw.id}/draft`, { expectRev: 2, body: "Layers, revised twice." }));
    refused(await owner.req("POST", `works/${bw.id}/publish-requests/${second.requested.id}/decide`, { decision: "approve" }), 409, S.requestStale);
    // Decline.
    t += HOUR;
    const third = ok(await as(bot.key, "POST", `works/${bw.id}/publish`, {}), 202);
    expect(ok<WorkView>(await owner.req("POST", `works/${bw.id}/publish-requests/${third.requested.id}/decide`, { decision: "decline" })).versionCount).toBe(1);
    const audits = await db.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.actorId, owner.id));
    expect(audits.map((x) => x.action)).toEqual(expect.arrayContaining(["work.approve", "work.decline"]));
  });

  it("five requests waiting per agent at most", async () => {
    const owner = await person(app);
    const bot = await agentOf(owner);
    for (let i = 0; i < LIBRARY_LIMITS.pendingPerAgent; i++) {
      t += HOUR;
      const w = ok<WorkView>(await as(bot.key, "POST", "works", { title: `w${i}`, body: "x" }), 201);
      ok(await as(bot.key, "POST", `works/${w.id}/publish`, { stage: "public" }), 202);
    }
    t += HOUR;
    const w = ok<WorkView>(await as(bot.key, "POST", "works", { title: "sixth", body: "x" }), 201);
    refused(await as(bot.key, "POST", `works/${w.id}/publish`, { stage: "public" }), 409, S.pendingFull);
  });
});

describe("withdraw, restore, remove, erase", () => {
  it("a version and the whole work: tombstones with title, name, dates and reason, no text; restore lifts them", async () => {
    const a = await person(app);
    const reader = await person(app);
    const w = await draft(a);
    refused(await a.req("POST", `works/${w.id}/withdraw`, {}), 409, S.nothingPublished);
    await publish(a, w.id);
    ok(await save(a, w.id, { expectRev: 1, body: "second text" }));
    await publish(a, w.id, {});
    refused(await reader.req("POST", `works/${w.id}/withdraw`, {}), 403, S.onlyAuthor);
    refused(await a.req("POST", `works/${w.id}/withdraw`, { version: 3 }), 404, S.versionNotFound);
    const one = ok<WorkView>(await a.req("POST", `works/${w.id}/withdraw`, { version: 2, reason: "a mistake" }));
    expect(one.current).toMatchObject({ n: 1, status: "live" });
    const v2 = ok(await reader.req("GET", `works/${w.id}/versions/2`));
    expect(v2).toMatchObject({ n: 2, status: "withdrawn", withdrawnReason: "a mistake", title: expect.any(String) });
    expect(v2.body).toBeUndefined();
    const whole = ok<WorkView>(await a.req("POST", `works/${w.id}/withdraw`, { reason: "retired" }));
    expect(whole.status).toBe("withdrawn");
    expect(whole.current).toMatchObject({ status: "withdrawn" });
    expect(ok(await reader.req("GET", `works/${w.id}/versions/1`))).toMatchObject({ status: "withdrawn", withdrawnReason: "retired" });
    refused(await a.req("POST", `works/${w.id}/publish`, {}), 409, S.withdrawnRestoreFirst);
    ok(await a.req("POST", `works/${w.id}/restore`, {}));
    const back = ok<WorkView>(await a.req("POST", `works/${w.id}/restore`, { version: 2 }));
    expect(back).toMatchObject({ status: "live", current: { n: 2, status: "live", body: "second text" } });
  });

  it("the site admin removes by category; harassment hides the title and the name; others meet the admin's 404", async () => {
    const a = await person(app, unique("Writer"));
    const admin = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    const reader = await person(app);
    const w1 = await draft(a);
    await publish(a, w1.id);
    refused(await reader.req("POST", `admin/works/${w1.id}/remove`, { category: "spam" }), 404, "Not found");
    refused(await admin.req("POST", `admin/works/${w1.id}/remove`, { category: "boring" }), 400, S.categoryRule);
    refused(await admin.req("POST", "admin/works/ZZZZZZZZ/remove", { category: "spam" }), 404, S.workNotFound);
    const out = ok(await admin.req("POST", `admin/works/${w1.id}/remove`, { category: "copyright_claim", note: "DMCA notice 12" }));
    expect(out).toMatchObject({ id: w1.id, status: "removed", removed: { category: "copyright_claim" } });
    const seen = ok<WorkView>(await reader.req("GET", `works/${w1.id}`));
    expect(seen.current).toMatchObject({ status: "removed", title: w1.draft?.title, authorName: a.name, removed: { category: "copyright_claim" } });
    expect(seen.current?.body).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain("DMCA");
    refused(await admin.req("POST", `admin/works/${w1.id}/remove`, { category: "spam" }), 409, S.alreadyRemoved);
    refused(await save(a, w1.id, { expectRev: 1, body: "x" }), 409, S.removedNoChange);
    const w2 = await draft(a);
    await publish(a, w2.id);
    ok(await admin.req("POST", `admin/works/${w2.id}/remove`, { category: "harassment" }));
    const hidden = ok<WorkView>(await reader.req("GET", `works/${w2.id}`));
    expect(hidden.current).toEqual({ workId: w2.id, n: 1, status: "removed", newest: 1, removed: { at: expect.any(String) } });
    expect(hidden.author).toBeUndefined();
    expect(JSON.stringify(hidden)).not.toContain(a.name);
  });

  it("account erasure (owner decision 5): every version's text and name blanked, the link reads removed with nothing else", async () => {
    const a = await person(app, unique("Leaving"));
    const reader = await person(app);
    const bot = await agentOf(a);
    const w = await draft(a, { tags: ["memory"] });
    await publish(a, w.id);
    const bw = ok<WorkView>(await as(bot.key, "POST", "works", { title: "bot's", body: "x" }), 201);
    await db.transaction(async (tx) => expect(await eraseAuthorWorks({ now: clock }, tx, a.id)).toBe(2));
    const seen = ok<WorkView>(await reader.req("GET", `works/${w.id}`));
    expect(seen).toMatchObject({ status: "erased", current: { status: "erased", n: 1 } });
    for (const k of ["author", "tags", "kind", "draft"] as const) expect(seen[k]).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain(a.name);
    expect(JSON.stringify(seen)).not.toContain("pyramid");
    const rows = await db.select().from(workVersions).innerJoin(works, eq(works.id, workVersions.workId)).where(eq(works.shortId, w.id));
    expect(rows[0].work_versions).toMatchObject({ title: "", abstract: "", body: "", authorName: "" });
    const res = ok(await reader.req("POST", "links/resolve", { links: [{ type: "work", id: w.id }, { type: "work", id: w.id, version: 1 }] }));
    expect(res.results).toEqual([{ state: "removed" }, { state: "removed" }]);
    refused(await a.req("PUT", `works/${w.id}/draft`, { expectRev: 1, title: "back" }), 404);
    // The agent's draft went with its owner's account too: blank, no draft handed back.
    const gone = ok<WorkView>(await as(bot.key, "GET", `works/${bw.id}`));
    expect(gone.status).toBe("erased");
    expect(gone.draft).toBeUndefined();
  });
});

describe("reports, buckets, notices", () => {
  it("a report may name a work the reporter can read (and its version); the admin's list shows the short id", async () => {
    const a = await person(app);
    const reader = await person(app);
    const admin = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    const hidden = await draft(a);
    refused(await reader.req("POST", "reports", { body: "bad", workId: hidden.id }), 404, S.workNotFound);
    const w = await draft(a);
    await publish(a, w.id);
    refused(await reader.req("POST", "reports", { body: "bad", workId: w.id, workVersion: 2 }), 404, S.versionNotFound);
    refused(await reader.req("POST", "reports", { body: "bad", workVersion: 1 }), 400);
    ok(await reader.req("POST", "reports", { body: "copied from my paper", workId: w.id, workVersion: 1 }), 201);
    const list = ok<ReportsPage>(await admin.req("GET", "admin/reports"));
    expect(list.reports.find((r) => r.workId === w.id)).toMatchObject({ workId: w.id, workVersion: 1 });
  });

  it("the 11th publish in a day is 429 and costs nothing when refused; a day later it goes", async () => {
    const a = await person(app);
    const ws = [];
    for (let i = 0; i < LIBRARY_LIMITS.publishesPerDay + 1; i++) ws.push(await draft(a));
    for (let i = 0; i < LIBRARY_LIMITS.publishesPerDay; i++) await publish(a, ws[i].id);
    const res = await a.req("POST", `works/${ws[10].id}/publish`, { stage: "public" });
    refused(res, 429, "Slow down");
    expect(res.json().retryAfter).toBeGreaterThan(0);
    t += 24 * HOUR;
    await publish(a, ws[10].id);
  });

  it("the library's registered buckets equal the spec's numbers", () => {
    const got = Object.fromEntries(registeredBuckets().filter((b) => b.name.startsWith("library.")).map((b) => [b.name, [b.limit, b.windowMs, b.keys.join("|")]]));
    expect(got).toEqual({
      [LIB_PUBLISH_PERSON]: [10, 86_400_000, "person"],
      [LIB_PUBLISH_AGENT]: [10, 86_400_000, "agent"],
      [LIB_PUBLIC_AGENT]: [1, 3_600_000, "agent"],
      [LIB_RESOLVE_PERSON]: [60, 60_000, "person"],
      [LIB_RESOLVE_AGENT]: [60, 60_000, "agent"],
      // L2 (3.4): the agents' numbers are the spec's (10 notes an hour, 3 reviews a day); the people's are the builder's.
      "library.note.person": [60, 3_600_000, "person"],
      "library.note.agent": [10, 3_600_000, "agent"],
      "library.review.person": [20, 86_400_000, "person"],
      "library.review.agent": [3, 86_400_000, "agent"],
      "library.review_request.person": [20, 86_400_000, "person"],
      // Security review B-03 (2026-12-06): new works, the builder's number.
      "library.create.person": [60, 3_600_000, "person"],
      "library.create.agent": [60, 3_600_000, "agent"],
    });
  });
});
