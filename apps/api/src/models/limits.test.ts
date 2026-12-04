// What: MODEL-DOCS-SPEC CAD1c part 2's limits, models/limits.test.ts (an injected clock, lowered budgets, an injected
// disk): the registered rate buckets equal the spec's table; the agent's 6 builds a minute per model, its 12 steps a
// minute, a person's 30 keeps a minute and 30 steps a minute are 429 with retryAfter (a refused start costs nothing);
// the room budget (409) while another room still builds; one account filling its space across four rooms is refused in
// a fifth (worded for the person and for its agent) while another member still builds there; the site's ceiling (507);
// the 24-hour sums from rows, worded with when more can be sent, still refused by a new app on the same database and
// open again once the oldest bytes are a day old; one owner's agents together; disk level 1 refuses a start with 507
// while a chat post answers 201; level 3 refuses a file PUT with 507 and the build stays `uploading`.
// Why: rule 8 (limits counted from rows survive a restart), the rate table, the disk levels.
// How to tell it works: `npm test -w apps/api -- models/limits` (PGlite, app.inject).
// What makes it stale: a number in the spec's Limits or rate table; UPLOADS F1 sharing the disk monitor.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { MODEL_SENTENCES as S, modelDayBytesUsed, type CreatedAgentKey, type PostBuildResponse } from "@commons/shared";
import type { Db } from "../db/index.js";
import { modelBuilds, modelFiles } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { call, makeModel, modelWorld, putFile, sha256, stl, type ModelWorld, type Who } from "../testing/models.js";
import { registeredBuckets } from "../core/limits.js";
import type { DiskReading } from "../files/limits.js";
import { MODEL_BUCKETS } from "./limits.js";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => {
  await close?.();
});

const FILE = stl([[0, 0, 0, 10, 0, 0, 0, 10, 0], [0, 0, 1, 7, 3, 1, 2, 9, 1]]);
const D = FILE.length;
const files = [{ format: "stl", size: D, sha256: sha256(FILE) }];
const MIN = 60_000;
const HOUR = 60 * MIN;

const start = (w: ModelWorld, who: Who, docId: string, body: object = { source: null, files }) =>
  call(w.app, who, "POST", `docs/${docId}/builds`, body);
async function build(w: ModelWorld, who: Who, docId: string): Promise<string> {
  const res = await start(w, who, docId);
  expect(res.statusCode, res.body).toBe(201);
  const id = (res.json() as PostBuildResponse).build.id;
  expect((await putFile(w.app, who, id, FILE)).statusCode).toBe(200);
  return id;
}
const refused = (res: { statusCode: number; json: () => unknown; body: string }, status: number, error: string) => {
  expect([res.statusCode, res.json()], res.body).toEqual([status, { error }]);
};

/** An agent of `owner`'s in a room `owner` owns (default the world's room, whose owner is w.o), full scope. */
async function agentOf(w: ModelWorld, owner = w.o, roomId = w.roomId, name = "Limit Bot"): Promise<CreatedAgentKey> {
  const a = (await owner.req("POST", "agents", { name: `${name} ${Math.random().toString(36).slice(2, 8)}` })).json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  expect((await owner.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "full" })).statusCode).toBe(200);
  return a;
}

describe("the rate buckets", () => {
  let w: ModelWorld;
  beforeAll(async () => {
    w = await modelWorld(db);
  }, 60_000);
  afterAll(async () => {
    await w?.app.close();
  });

  it("are registered with the spec's numbers", () => {
    const want: Record<string, [number, number, string[]]> = {
      "model.build.agent.min": [6, MIN, ["agent", "doc"]],
      "model.build.agent.hour": [60, HOUR, ["agent", "doc"]],
      "model.build.agent.day": [300, 24 * HOUR, ["agent"]],
      "model.build.owner.day": [600, 24 * HOUR, ["owner"]],
      "model.build.room.hour": [240, HOUR, ["room"]],
      "model.build.person.hour": [30, HOUR, ["person", "doc"]],
      "model.step.agent.min": [12, MIN, ["agent", "doc"]],
      "model.step.agent.day": [200, 24 * HOUR, ["agent"]],
      "model.step.person.min": [30, MIN, ["person", "room"]],
      "model.act.person": [30, MIN, ["person", "room"]],
      "model.act.agent": [30, MIN, ["agent", "room"]],
      "model.line.person": [1, 10 * MIN, ["person", "doc"]],
      "model.line.agent": [1, 10 * MIN, ["agent", "doc"]],
    };
    const got = Object.fromEntries(registeredBuckets().filter((b) => b.name.startsWith("model.")).map((b) => [b.name, [b.limit, b.windowMs, [...b.keys]]]));
    expect(got).toEqual(want);
    expect(MODEL_BUCKETS.length).toBe(Object.keys(want).length);
  });

  it("an agent: 6 build starts a minute per model (a 400 costs nothing; another model is its own), 12 steps a minute", async () => {
    const doc = await makeModel(w);
    const agent = { key: w.key };
    expect((await start(w, agent, doc.id, { source: null, note: "a\nb", error: "x" })).statusCode).toBe(400); // not counted
    for (let i = 0; i < 6; i++) expect((await start(w, agent, doc.id, { source: null, error: `fail ${i}` })).statusCode).toBe(201);
    const seventh = await start(w, agent, doc.id, { source: null, error: "one more" });
    expect(seventh.statusCode).toBe(429);
    expect(seventh.json()).toMatchObject({ error: S.slowDown });
    expect((seventh.json() as { retryAfter: number }).retryAfter).toBeGreaterThan(0);
    const other = await makeModel(w);
    expect((await start(w, agent, other.id, { source: null, error: "elsewhere" })).statusCode).toBe(201);
    for (let i = 0; i < 12; i++) expect((await call(w.app, agent, "POST", `docs/${doc.id}/steps`, { text: `step ${i}` })).statusCode).toBe(201);
    expect((await call(w.app, agent, "POST", `docs/${doc.id}/steps`, { text: "13" })).statusCode).toBe(429);
  });

  it("a person: 30 steps a minute in a room; 30 keeps, unkeeps or removals a minute in a room", async () => {
    const doc = await makeModel(w);
    for (let i = 0; i < 30; i++) expect((await call(w.app, w.m, "POST", `docs/${doc.id}/steps`, { text: `s${i}` })).statusCode).toBe(201);
    expect((await call(w.app, w.m, "POST", `docs/${doc.id}/steps`, { text: "31" })).statusCode).toBe(429);
    const id = await build(w, w.o, doc.id);
    for (let i = 0; i < 30; i++) expect((await call(w.app, w.o, "PATCH", `model-builds/${id}`, { kept: i % 2 === 0 })).statusCode).toBe(200);
    expect((await call(w.app, w.o, "PATCH", `model-builds/${id}`, { kept: true })).statusCode).toBe(429);
    expect((await call(w.app, w.o, "DELETE", `model-builds/${id}`)).statusCode).toBe(429);
  });
});

describe("the byte budgets, from rows", () => {
  let w: ModelWorld;
  let stored = 0;
  beforeAll(async () => {
    w = await modelWorld(db);
    const doc = await makeModel(w);
    const id = await build(w, w.o, doc.id);
    stored = (await db.select({ s: modelFiles.storedSize }).from(modelFiles).where(eq(modelFiles.buildId, id)))[0].s!;
    await call(w.app, w.o, "DELETE", `model-builds/${id}`);
  }, 60_000);
  afterAll(async () => {
    await w?.app.close();
  });

  it("the room: 409 across its models, while another room still builds", async () => {
    w.rt.limits.roomBytes = 2 * stored + D - 1;
    try {
      await build(w, w.o, (await makeModel(w)).id);
      await build(w, w.o, (await makeModel(w)).id);
      refused(await start(w, w.o, (await makeModel(w)).id), 409, S.roomFull);
      const room2 = await roomWith(w.o, [], "second room");
      const doc2 = (await call(w.app, w.o, "POST", `rooms/${room2}/docs`, { kind: "model", title: "x", lang: "other" })).json();
      expect((await start(w, w.o, doc2.id)).statusCode).toBe(201);
    } finally {
      w.rt.limits.roomBytes = 256 * 1024 * 1024;
    }
  });

  it("one account across four rooms is full in a fifth; its agent is told it's the owner's space; another member still builds", async () => {
    const fresh = await person(w.app);
    const mine = async () => {
      const room = await roomWith(w.m, [fresh], "account room");
      const doc = (await call(w.app, w.m, "POST", `rooms/${room}/docs`, { kind: "model", title: "x", lang: "other" })).json();
      return { room, doc: doc.id as string };
    };
    // The member's account: start from what it holds now.
    const rooms = [await mine(), await mine(), await mine(), await mine()];
    w.rt.limits.accountBytes = 4 * stored + D - 1;
    try {
      for (const r of rooms) await build(w, w.m, r.doc);
      const fifth = await mine();
      refused(await start(w, w.m, fifth.doc), 409, S.accountFull);
      const bot = await agentOf(w, w.m, fifth.room, "Member Bot");
      refused(await start(w, { key: bot.key }, fifth.doc), 409, S.ownerFull);
      expect((await start(w, fresh, fifth.doc)).statusCode).toBe(201); // another member's account is its own
    } finally {
      w.rt.limits.accountBytes = 256 * 1024 * 1024;
    }
  });

  it("the site's ceiling: 507 with the disk's sentence", async () => {
    const doc = await makeModel(w);
    w.rt.limits.siteBytes = 1;
    try {
      refused(await start(w, w.o, doc.id), 507, S.noRoom);
      // A failed build declares no bytes and still posts.
      expect((await start(w, w.o, doc.id, { source: null, error: "boom" })).statusCode).toBe(201);
    } finally {
      w.rt.limits.siteBytes = 1024 ** 3;
    }
  });
});

describe("the 24-hour sums, from rows", () => {
  let t = Date.parse("2026-12-03T08:00:00Z");
  const clock = () => new Date(t);
  const limits = { dayBytesPerson: 2 * D, dayBytesAgent: 2 * D, dayBytesOwnerAgents: 3 * D };

  it("a person's third file in a day is 429 with when; a new app on the same database refuses the same byte; a day later it goes", async () => {
    const w = await modelWorld(db, { app: { clock }, runtime: { limits } });
    let w2: ModelWorld | undefined;
    try {
      const doc = await makeModel(w);
      await build(w, w.o, doc.id);
      t += HOUR;
      await build(w, w.o, doc.id);
      t += HOUR;
      const res = await start(w, w.o, doc.id);
      expect(res.statusCode).toBe(429);
      expect(res.json()).toEqual({ error: modelDayBytesUsed(2 * D, 22 * HOUR), retryAfter: 22 * 3600 });
      expect(res.headers["retry-after"]).toBe(String(22 * 3600));
      // A restart forgets nothing: a new app on the same database (sessions are rows, so the same cookie works), the
      // same answer; nothing in memory carried it over.
      await w.app.close();
      w2 = await modelWorld(db, { app: { clock }, runtime: { limits } });
      const [row] = await db.select({ by: modelBuilds.byId }).from(modelBuilds).where(eq(modelBuilds.docId, doc.id)).limit(1);
      expect(row.by).toBe(w.o.id);
      const again = await call(w2.app, w.o, "POST", `docs/${doc.id}/builds`, { source: null, files });
      expect(again.statusCode).toBe(429);
      t += 22 * HOUR + 1000;
      expect((await call(w2.app, w.o, "POST", `docs/${doc.id}/builds`, { source: null, files })).statusCode).toBe(201);
    } finally {
      await w2?.app.close();
      await w.app.close().catch(() => undefined);
    }
  });

  it("an agent's own day, and one owner's agents together", async () => {
    const w = await modelWorld(db, { app: { clock }, runtime: { limits } });
    try {
      const doc = await makeModel(w);
      const b = await agentOf(w);
      await build(w, { key: w.key }, doc.id);
      await build(w, { key: w.key }, doc.id);
      expect((await start(w, { key: w.key }, doc.id)).statusCode).toBe(429); // its own 2 x D
      await build(w, { key: b.key }, doc.id); // the fleet: 3 x D
      const res = await start(w, { key: b.key }, doc.id);
      expect(res.statusCode).toBe(429);
      expect((res.json() as { error: string }).error).toBe(modelDayBytesUsed(3 * D, 24 * HOUR));
    } finally {
      await w.app.close();
    }
  });
});

describe("the disk", () => {
  let reading: DiskReading = { usedPercent: 50, freeBytes: 100 * 1024 ** 3 };
  let w: ModelWorld;
  beforeAll(async () => {
    w = await modelWorld(db, { runtime: { disk: { probe: async () => reading } } });
  }, 60_000);
  afterAll(async () => {
    await w?.app.close();
  });

  it("level 1 (85% and under 8 GiB free) refuses a start with 507 while a chat post answers 201; one number alone doesn't trip", async () => {
    const doc = await makeModel(w);
    reading = { usedPercent: 86, freeBytes: 7 * 1024 ** 3 };
    refused(await start(w, w.o, doc.id), 507, S.noRoom);
    refused(await start(w, { key: w.key }, doc.id, { source: null, error: "x" }), 507, S.noRoom);
    expect((await w.o.req("POST", `rooms/${w.roomId}/messages`, { body: "still talking" })).statusCode).toBe(201);
    reading = { usedPercent: 86, freeBytes: 9 * 1024 ** 3 };
    expect((await start(w, w.o, doc.id)).statusCode).toBe(201);
    reading = { usedPercent: 50, freeBytes: 1024 ** 3 };
    expect((await start(w, w.o, doc.id)).statusCode).toBe(201);
  });

  it("level 3 (95% and under 3 GiB free) refuses a file PUT with 507; the build stays uploading and goes in once it clears", async () => {
    reading = { usedPercent: 50, freeBytes: 100 * 1024 ** 3 };
    const doc = await makeModel(w);
    const id = ((await start(w, w.o, doc.id)).json() as PostBuildResponse).build.id;
    reading = { usedPercent: 90, freeBytes: 4 * 1024 ** 3 }; // level 2: PUTs still go
    reading = { usedPercent: 96, freeBytes: 2 * 1024 ** 3 };
    refused(await putFile(w.app, w.o, id, FILE), 507, S.noRoom);
    expect((await db.select({ s: modelBuilds.state }).from(modelBuilds).where(eq(modelBuilds.id, id)))[0].s).toBe("uploading");
    reading = { usedPercent: 90, freeBytes: 4 * 1024 ** 3 };
    expect((await putFile(w.app, w.o, id, FILE)).statusCode).toBe(200);
  });
});
