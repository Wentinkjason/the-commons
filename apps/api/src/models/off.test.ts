// What: the models switch (MODEL-DOCS-SPEC CAD1a "The switch"). With models off (no BuildAppOptions.models, or
// {enabled: false}) every registered model route, and the HEAD beside the download, answers the edge's 404 `Not found`
// after the 401 for a signed-out caller, to a person and to an agent key alike; D1b's create refuses kind `model` with
// "Models aren't turned on here" (and still refuses canvas); a model doc already in the database still reads as text
// through GET /docs/:id, for a person and for an agent in the room, and the room's list carries no DocSummary.model
// (CAD1d: the web shows a model doc as text then). With models on, every route answers (none 501 since CAD1c part 2),
// and a model is created. modelsFromEnv reads MODELS_ENABLED as server.ts (default off) and dev-server.ts (default
// on) do, and MODELS_DISK_PATH and MODELS_SITE_MAX_BYTES (part 2).
// Why: the routes are always registered (so the route table, delete-doors and this walk can name them), off must look
// like nothing is there, and production stays off until CAD1's browser check and the owner's hand check pass.
// How to tell it works: `npm test -w apps/api -- models/off` (PGlite, app.inject). The routes walked are read from the
// app itself (core/route-table.ts appRoutes) and compared with models/routes.ts MODEL_ROUTES, so a route added to one but
// not the other fails here.
// What makes it stale: CAD2 adding the claim routes (each 501 until built, then a line in BUILT).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MODEL_SENTENCES, SESSION_COOKIE, type CreatedAgentKey, type Doc } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { docs, modelDocs } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { appRoutes, routeKey } from "../core/route-table.js";
import { NO_CANVAS_YET } from "../docs/store.js";
import { MODEL_ROUTES, NOT_BUILT, modelsFromEnv, type ModelsOptions } from "./routes.js";

const ID = "00000000-0000-4000-8000-0000000000ab";
let bots = 0;
type M = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => {
  await close?.();
});

/** A concrete path for a route: the made-up id for :id, `stl` for :format. */
const pathFor = (url: string) => url.replace(":id", ID).replace(":format", "stl");
const bodyFor = (method: M) => (method === "GET" || method === "DELETE" || method === "HEAD" ? undefined : {});
/** Every route a test walks: the table, plus the explicit HEAD beside the download. */
const walk = () => [
  ...MODEL_ROUTES.map((r) => ({ method: r.method as M, url: r.url })),
  ...MODEL_ROUTES.filter((r) => r.bytes).map((r) => ({ method: "HEAD" as M, url: r.url })),
];

interface World { app: ReturnType<typeof buildApp>; o: Person; roomId: string; key: string; modelDocId: string }

/** An app, an owner and a room with an agent in it (full scope), and a model doc put straight into the database. */
async function setUp(models?: ModelsOptions): Promise<World> {
  const app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, ...(models ? { models } : {}) });
  await app.ready();
  const o = await person(app);
  const roomId = await roomWith(o);
  const made = (await o.req("POST", "agents", { name: `Model Bot ${++bots}` })).json() as CreatedAgentKey;
  expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id })).statusCode).toBe(201);
  const now = new Date();
  const [doc] = await db.insert(docs).values({
    roomId, kind: "model", title: "bracket", text: 'import cadquery as cq\r\n\r\nresult = cq.Workplane("XY").box(20, 20, 5)\n',
    createdByType: "user", createdById: o.id, createdAt: now, updatedByType: "user", updatedById: o.id, updatedAt: now, seq: 1,
  }).returning({ id: docs.id });
  return { app, o, roomId, key: made.key, modelDocId: doc.id };
}
async function call(w: World, as: "person" | "agent" | null, method: M, path: string, headers: Record<string, string> = {}) {
  const body = bodyFor(method);
  const auth: Record<string, string> = as === "agent" ? { authorization: `Bearer ${w.key}` } : {};
  return w.app.inject({
    method, url: path, headers: { "x-commons": "1", ...auth, ...headers },
    ...(as === "person" ? { cookies: { [SESSION_COOKIE]: w.o.sid } } : {}),
    ...(body !== undefined ? { payload: body } : {}),
  });
}

/** What every switch position shares: a model doc reads as text, for the person and the agent. */
async function modelDocReads(w: World) {
  for (const as of ["person", "agent"] as const) {
    const res = await call(w, as, "GET", `/api/v1/docs/${w.modelDocId}`);
    expect(res.statusCode, `${as}: ${res.body}`).toBe(200);
    const doc = res.json() as Doc;
    expect(doc.kind).toBe("model");
    expect(doc.text).toBe('import cadquery as cq\r\n\r\nresult = cq.Workplane("XY").box(20, 20, 5)\n');
  }
  // ... and it is in the room's list, and in the list of models.
  const list = await w.o.req("GET", `rooms/${w.roomId}/docs?kind=model`);
  expect(list.statusCode).toBe(200);
  expect((list.json() as { docs: { id: string }[] }).docs.map((d) => d.id)).toEqual([w.modelDocId]);
}

for (const [name, models] of [["no BuildAppOptions.models", undefined], ["{enabled: false}", { enabled: false }]] as const) {
  describe(`models off (${name})`, () => {
    let w: World;
    beforeAll(async () => {
      w = await setUp(models);
    }, 60_000);
    afterAll(async () => {
      await w?.app.close();
    });

    it("the app registers exactly MODEL_ROUTES under /model-builds, /model-steps and the doc's model paths", () => {
      const modelish = appRoutes(w.app)
        .filter((r) => /\/model-(builds|steps)\b|\/docs\/:id\/(model|builds|timeline|steps)$/.test(r.url)).map(routeKey).sort();
      expect(modelish).toEqual(MODEL_ROUTES.map(routeKey).sort());
    });

    it("every model route (and the download's HEAD) is the edge's 404 `Not found`, to a person and to an agent key", async () => {
      for (const r of walk()) {
        const path = pathFor(r.url);
        for (const as of ["person", "agent"] as const) {
          const res = await call(w, as, r.method, path);
          expect(res.statusCode, `${r.method} ${path} as the ${as}: ${res.body}`).toBe(404);
          if (r.method !== "HEAD") expect(res.json(), `${r.method} ${path}`).toEqual({ error: "Not found" });
          expect(res.headers["content-disposition"], path).toBeUndefined();
        }
        // The model doc that exists is no different from a made-up id.
        if (r.url.includes("/docs/:id/")) {
          const real = await call(w, "person", r.method, r.url.replace(":id", w.modelDocId));
          expect(real.statusCode).toBe(404);
          expect(real.json()).toEqual({ error: "Not found" });
        }
      }
    });

    it("signed out: 401 first on every model route", async () => {
      for (const r of walk()) {
        const res = await call(w, null, r.method, pathFor(r.url));
        expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
        if (r.method !== "HEAD") expect(res.json()).toEqual({ error: "Not signed in" });
      }
    });

    it("a file's octet-stream body is never read: the 404 comes before the body", async () => {
      const res = await w.app.inject({
        method: "PUT", url: `/api/v1/model-builds/${ID}/files/stl`, cookies: { [SESSION_COOKIE]: w.o.sid },
        headers: { "content-type": "application/octet-stream", "x-commons": "1" }, payload: Buffer.alloc(1024, 7),
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Not found" });
    });

    it("D1b's create refuses kind model with \"Models aren't turned on here\", for a person and an agent; canvas as before", async () => {
      for (const as of ["person", "agent"] as const) {
        const res = await w.app.inject({
          method: "POST", url: `/api/v1/rooms/${w.roomId}/docs`, payload: { kind: "model", title: "bracket" },
          headers: { "x-commons": "1", ...(as === "agent" ? { authorization: `Bearer ${w.key}` } : {}) },
          ...(as === "person" ? { cookies: { [SESSION_COOKIE]: w.o.sid } } : {}),
        });
        expect(res.statusCode, `${as}: ${res.body}`).toBe(400);
        expect(res.json()).toEqual({ error: MODEL_SENTENCES.modelsOff });
      }
      const canvas = await w.o.req("POST", `rooms/${w.roomId}/docs`, { kind: "canvas", title: "c" });
      expect(canvas.json()).toEqual({ error: NO_CANVAS_YET });
      // `lang` is still an unknown field while models are off (CAD1c takes it only with them on).
      const lang = await w.o.req("POST", `rooms/${w.roomId}/docs`, { kind: "markdown", title: "m", lang: "cadquery" });
      expect(lang.statusCode).toBe(400);
      expect(lang.json()).toEqual({ error: "Unknown field: lang" });
    });

    it("GET /docs/:id on a model doc still works (text is text)", async () => {
      await modelDocReads(w);
    });

    it("CAD1d: the room's list carries no DocSummary.model, even for a doc with a model row (nothing of models shows)", async () => {
      await db.insert(modelDocs).values({ docId: w.modelDocId, roomId: w.roomId, lang: "cadquery", createdAt: new Date() })
        .onConflictDoNothing();
      const list = (await w.o.req("GET", `rooms/${w.roomId}/docs`)).json() as { docs: { id: string; kind: string; model?: unknown }[] };
      const row = list.docs.find((d) => d.id === w.modelDocId);
      expect(row?.kind).toBe("model");
      expect(row && "model" in row).toBe(false);
    });
  });
}

describe("models on ({enabled: true}, as dev-server.ts starts)", () => {
  let w: World;
  beforeAll(async () => {
    w = await setUp({ enabled: true });
  }, 60_000);
  afterAll(async () => {
    await w?.app.close();
  });

  // CAD1c part 1 and part 2 build every route. A made-up id gets each route's unknown-id 404.
  const BUILT: Record<string, string> = {
    "PATCH /api/v1/model-builds/:id": MODEL_SENTENCES.buildNotFound,
    "DELETE /api/v1/model-builds/:id": MODEL_SENTENCES.buildNotFound,
    "POST /api/v1/docs/:id/steps": MODEL_SENTENCES.docNotFound,
    "DELETE /api/v1/model-steps/:id": MODEL_SENTENCES.stepNotFound,
    "GET /api/v1/docs/:id/model": MODEL_SENTENCES.docNotFound,
    "POST /api/v1/docs/:id/builds": MODEL_SENTENCES.docNotFound,
    "PUT /api/v1/model-builds/:id/files/:format": MODEL_SENTENCES.buildNotFound,
    "GET /api/v1/docs/:id/timeline": MODEL_SENTENCES.docNotFound,
    "GET /api/v1/model-builds/:id": MODEL_SENTENCES.buildNotFound,
    "GET /api/v1/model-builds/:id/source": MODEL_SENTENCES.buildNotFound,
    "GET /api/v1/model-builds/:id/files/:format": MODEL_SENTENCES.fileNotFound,
    "HEAD /api/v1/model-builds/:id/files/:format": MODEL_SENTENCES.fileNotFound,
  };

  it("every route answers (a made-up id: its unknown-id 404; none is 501); signed out is still 401", async () => {
    for (const r of walk()) {
      const path = pathFor(r.url);
      const built = BUILT[`${r.method} ${r.url}`];
      for (const as of ["person", "agent"] as const) {
        const res = await call(w, as, r.method, path, r.method === "PUT" ? { "content-type": "application/octet-stream" } : {});
        expect(res.statusCode, `${r.method} ${path} as the ${as}: ${res.body}`).toBe(built ? 404 : 501);
        if (r.method !== "HEAD") expect(res.json()).toEqual({ error: built ?? NOT_BUILT });
      }
      expect((await call(w, null, r.method, path)).statusCode).toBe(401);
    }
    expect(Object.keys(BUILT).length).toBe(12);
  });

  it("a model is created (CAD1c); a model doc put in by hand (no model row) reads as text, and its model doors say it isn't one", async () => {
    const res = await w.o.req("POST", `rooms/${w.roomId}/docs`, { kind: "model", title: "bracket", lang: "cadquery" });
    expect(res.statusCode, res.body).toBe(201);
    expect((res.json() as Doc).text).toBe('import cadquery as cq\n\nresult = cq.Workplane("XY").box(20, 20, 5)\n');
    await w.o.req("DELETE", `docs/${(res.json() as Doc).id}`); // keep the list as modelDocReads expects it
    await modelDocReads(w);
    const hand = await w.o.req("GET", `docs/${w.modelDocId}/model`);
    expect(hand.json()).toEqual({ error: MODEL_SENTENCES.notAModel });
  });
});

describe("modelsFromEnv (MODELS_ENABLED)", () => {
  it("unset or blank is the fallback (server.ts off, dev-server.ts on); 1/true/on and 0/false/off say it; junk throws", () => {
    expect(modelsFromEnv({}, false)).toEqual({ enabled: false });
    expect(modelsFromEnv({}, true)).toEqual({ enabled: true });
    expect(modelsFromEnv({ MODELS_ENABLED: "  " }, true)).toEqual({ enabled: true });
    for (const v of ["1", "true", "TRUE", " on "]) expect(modelsFromEnv({ MODELS_ENABLED: v }, false), v).toEqual({ enabled: true });
    for (const v of ["0", "false", "Off"]) expect(modelsFromEnv({ MODELS_ENABLED: v }, true), v).toEqual({ enabled: false });
    for (const v of ["yes", "2", "enabled"]) expect(() => modelsFromEnv({ MODELS_ENABLED: v }, false), v).toThrow("MODELS_ENABLED must be 1 or 0 (true or false)");
  });

  it("CAD1c part 2: MODELS_DISK_PATH (else the caller's default) and MODELS_SITE_MAX_BYTES reach the runtime; junk throws", () => {
    expect(modelsFromEnv({}, true, "/data/pg")).toEqual({ enabled: true, runtimeOptions: { disk: { path: "/data/pg" } } });
    expect(modelsFromEnv({ MODELS_DISK_PATH: "/var/lib/docker" }, true, "/data/pg"))
      .toEqual({ enabled: true, runtimeOptions: { disk: { path: "/var/lib/docker" } } });
    expect(modelsFromEnv({ MODELS_SITE_MAX_BYTES: "2147483648" }, true)).toEqual({ enabled: true, runtimeOptions: { limits: { siteBytes: 2147483648 } } });
    expect(modelsFromEnv({ MODELS_ENABLED: "0", MODELS_DISK_PATH: "/x" }, true, "/y")).toEqual({ enabled: false });
    for (const v of ["1GB", "-1", "0", "1.5"]) expect(() => modelsFromEnv({ MODELS_SITE_MAX_BYTES: v }, true), v).toThrow("MODELS_SITE_MAX_BYTES must be a whole number of bytes");
  });
});
