// What: files off (UPLOADS-SPEC F1a "Off"): every registered file route answers the edge's 404 `Not found` with files
// off, after the 401 for a signed-out caller; GET /files/config answers {enabled: false}; an agent key is the hook's 403
// (no file route is flagged) and the site admin's routes are 404 to everyone, a site admin included, while files are
// off. With files on: config gives the limits, and the routes later slices build answer 501 until then.
// Why: the routes are always registered (so the route table, delete-doors and this walk can name them), and off must
// look like nothing is there.
// How to tell it works: `npm test -w apps/api -- files/off` (PGlite, app.inject). The routes walked are read from the
// app itself (core/route-table.ts appRoutes) and compared with files/routes.ts FILE_ROUTES, so a route added to one but
// not the other fails here.
// F1d (2026-12-03): with files off a message's `attachments` is the unknown-field 400 and no view carries one.
// F1e (2026-12-03): every route is built; with files on none answers 501 (F1c's, F1d's and F1e's left the list
// 2026-12-03). With files off a report's `fileId` and the settings' `files` are the unknown-field 400.
// What makes it stale: a slice adding a route here before its handler (501 again), F3 flagging routes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { FILE_LIMITS, SESSION_COOKIE, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { appRoutes, routeKey } from "../core/route-table.js";
import { FILE_ROUTES, NOT_BUILT } from "./routes.js";

const ID = "00000000-0000-4000-8000-0000000000aa";
type M = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => {
  await close?.();
});

/** A concrete path for a route, the room's id for :id under /rooms, a made-up file id elsewhere. */
const pathFor = (url: string, roomId: string) => url.replace("/rooms/:id", `/rooms/${roomId}`).replace(":id", ID) + (url.endsWith("/bytes") ? "?offset=0" : "");
const bodyFor = (method: M) => (method === "GET" || method === "DELETE" || method === "HEAD" ? undefined : {});
/** Every route a test walks: the table, plus an explicit HEAD beside each byte route. */
const walk = () => [
  ...FILE_ROUTES.map((r) => ({ method: r.method as M, url: r.url, admin: !!r.admin, agents: !!r.agents })),
  ...FILE_ROUTES.filter((r) => r.bytes).map((r) => ({ method: "HEAD" as M, url: r.url, admin: !!r.admin, agents: !!r.agents })),
];

async function setUp(files?: TestFiles) {
  const app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), ...(files ? { files: files.files } : {}) });
  await app.ready();
  const o = await person(app);
  const roomId = await roomWith(o);
  return { app, o, roomId };
}
async function call(app: ReturnType<typeof buildApp>, who: Person | null, method: M, path: string, headers: Record<string, string> = {}) {
  if (who) return who.req(method as "GET", path.replace(/^\/api\/v1\//, ""), bodyFor(method));
  const body = bodyFor(method);
  return app.inject({ method, url: path, headers: { "x-commons": "1", ...headers }, ...(body !== undefined ? { payload: body } : {}) });
}

describe("files off (no BuildAppOptions.files)", () => {
  let app: ReturnType<typeof buildApp>;
  let o: Person;
  let roomId: string;
  let admin: Person;
  let key: string;
  beforeAll(async () => {
    ({ app, o, roomId } = await setUp());
    admin = await person(app, "Files Admin");
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    const made = await o.req("POST", "agents", { name: "Files Bot" });
    key = (made.json() as CreatedAgentKey).key;
  }, 60_000);
  afterAll(async () => {
    await app?.close();
  });

  it("the app registers exactly FILE_ROUTES (and no file route beyond them)", () => {
    // My Corner's picture routes (profiles/routes.ts) reuse the file pipeline behind their own gate
    // (corner-media.ts cornerFiles: no runtime = 404); they are checked dark below, not listed in FILE_ROUTES.
    const fileish = appRoutes(app).filter((r) => /\/(files|uploads)\b/.test(r.url) && !r.url.includes("/model-builds/")
      && !r.url.includes("/corner/")).map(routeKey).sort();
    expect(fileish).toEqual(FILE_ROUTES.map(routeKey).sort());
  });

  it("My Corner's picture upload is dark too when files are off", async () => {
    // A well-formed request, so the files gate answers (body validation runs before it and would say 400).
    const res = await o.req("POST", "me/corner/uploads", { size: 1000 });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Not found" });
  });

  it("every file route is the edge's 404 `Not found`, config is {enabled: false}; HEADs too (no body)", async () => {
    for (const r of walk()) {
      const path = pathFor(r.url, roomId);
      for (const who of r.admin ? [o, admin] : [o]) {
        const res = await call(app, who, r.method, path);
        if (r.url.endsWith("/files/config")) {
          expect(res.statusCode, path).toBe(200);
          expect(res.json()).toEqual({ enabled: false });
          continue;
        }
        expect(res.statusCode, `${r.method} ${path} as ${who.name}`).toBe(404);
        if (r.method !== "HEAD") expect(res.json(), `${r.method} ${path}`).toEqual({ error: "Not found" });
        expect(res.headers["content-security-policy"], path).toBeUndefined(); // no file header on a refusal
      }
    }
  });

  it("signed out: 401 first on every route (config too), 404 on the admin's (to anyone but an admin they don't exist)", async () => {
    for (const r of walk()) {
      const path = pathFor(r.url, roomId);
      const res = await call(app, null, r.method, path);
      expect(res.statusCode, `${r.method} ${path}`).toBe(r.admin ? 404 : 401);
      if (r.method !== "HEAD") expect(res.json()).toEqual({ error: r.admin ? "Not found" : "Not signed in" });
    }
  });

  it("an agent key: the hook's 403 on every people's route, the admin gate's 404 on the admin's, files off's 404 on SEES PICTURES' /view", async () => {
    for (const r of walk()) {
      const path = pathFor(r.url, roomId);
      const res = await call(app, null, r.method, path, { authorization: `Bearer ${key}` });
      expect(res.statusCode, `${r.method} ${path}`).toBe(r.admin || r.agents ? 404 : 403);
    }
  });

  it("F1d: a message's `attachments` is the unknown-field 400 (an empty list too); a message without it posts as before", async () => {
    for (const attachments of [[], [ID], "x"]) {
      const res = await o.req("POST", `rooms/${roomId}/messages`, { body: "hello", attachments });
      expect(res.statusCode, JSON.stringify(attachments)).toBe(400);
      expect(res.json()).toEqual({ error: "Unknown field: attachments" });
    }
    const ok = await o.req("POST", `rooms/${roomId}/messages`, { body: "hello" });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().attachments).toBeUndefined();
    const page = await o.req("GET", `rooms/${roomId}/messages`);
    expect(page.body).not.toContain("attachments");
  });

  it("F1e off: a report's fileId and the settings' files are the unknown-field 400, a room carries no fileSettings", async () => {
    const rep = await o.req("POST", "reports", { body: "this picture", fileId: ID });
    expect(rep.statusCode).toBe(400);
    expect(rep.json()).toEqual({ error: "Unknown field: fileId" });
    const set = await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { max: 3 }, files: { who: "mods" } });
    expect(set.statusCode).toBe(400);
    expect(set.json()).toEqual({ error: "Unknown field: files" });
    const agentsOnly = await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { max: 3 } });
    expect(agentsOnly.statusCode).toBe(200);
    expect(agentsOnly.json().files).toBeUndefined();
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, {})).statusCode).toBe(400); // agents still required
    expect((await o.req("GET", `rooms/${roomId}`)).json().fileSettings).toBeUndefined();
  });

  it("a piece's octet-stream body is never read: the 404 comes before the body", async () => {
    const res = await app.inject({
      method: "PUT", url: `/api/v1/uploads/${ID}/bytes?offset=0`, headers: { "content-type": "application/octet-stream", "x-commons": "1" }, cookies: { [SESSION_COOKIE]: o.sid },
      payload: Buffer.alloc(1024, 7),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Not found" });
  });
});

describe("files on (testFiles())", () => {
  let tf: TestFiles;
  let app: ReturnType<typeof buildApp>;
  let o: Person;
  let roomId: string;
  beforeAll(async () => {
    tf = testFiles();
    ({ app, o, roomId } = await setUp(tf));
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await tf?.close();
  });

  it("GET /files/config gives the limits; every route is built (an unknown file is the one 404; the admin's 404 to a non-admin)", async () => {
    const res = await o.req("GET", "files/config");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      enabled: true,
      limits: {
        fileBytes: 10 * 1024 * 1024, perMessage: 10, dayBytes: 100 * 1024 * 1024, dayFiles: 100, maxPiece: 524_288,
        maxSide: 4096, thumbSide: 480, thumbBytes: 96 * 1024, accept: ["image/jpeg", "image/png"],
      },
    });
    expect(res.json().limits.maxPiece).toBe(FILE_LIMITS.maxPiece);
    // F1c part 1 (2026-12-03) built its routes (files/upload.test.ts has them); F1d's and F1e's too (2026-12-03: an
    // unknown file is the one 404 here, files/privacy.test.ts, remove.test.ts and hold.test.ts have the rest). No route
    // answers 501 any more. A site admin's route is the admin gate's 404 `Not found` to this person (not an admin).
    // By method and URL: DELETE /files/:id is F1e's while GET and PATCH of the same URL are F1d's. A HEAD goes with its GET.
    const sliceOf = (method: string, url: string) => FILE_ROUTES.find((r) => r.url === url && r.method === (method === "HEAD" ? "GET" : method))?.slice;
    for (const r of walk().filter((x) => sliceOf(x.method, x.url) === "F1d" || sliceOf(x.method, x.url) === "F1e")) {
      const path = pathFor(r.url, roomId);
      const got = await call(app, o, r.method, path);
      expect(got.statusCode, `${r.method} ${path}`).toBe(404);
      if (r.method !== "HEAD") expect(got.json()).toEqual({ error: r.admin ? "Not found" : "File not found" });
      expect(got.statusCode).not.toBe(501);
      if (r.method !== "HEAD") expect(got.json()).not.toEqual({ error: NOT_BUILT });
    }
  });

  it("signed out is still 401 with files on", async () => {
    expect((await call(app, null, "GET", "/api/v1/files/config")).statusCode).toBe(401);
  });
});
