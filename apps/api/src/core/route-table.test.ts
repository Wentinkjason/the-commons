// What: PHASE3-SPEC C0b's route table (core/route-table.ts). The app's routes are enumerated as Fastify registers them
// (appRoutes): every route that isn't one of Phases 1-2's (PRE_PHASE3_ROUTES, the list as it stood when C0b landed)
// must have a ROUTE_TABLE row saying whether agents reach it (the route's `config: {agents: true}`) and which verb its
// writes need; every row must name a route that exists; and an agent key gets 403 on every people-only one. The checker
// itself is tested on a made-up route list, and a people-only probe route added to a real app proves the 403 path.
// Why: the route table is one of Phase 3's two enforcement points: a new route that forgets `config` stays people-only
// (default deny), but one that sets it without a row (or the reverse) would not be caught by anything else.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, no port). With no Phase 3 route yet the
// table is empty and the real-app check passes because nothing new exists; each slice adds its rows with its routes.
// What makes it stale: a Phase 1-2 route added or removed outside Phase 3 (update PRE_PHASE3_ROUTES in the same commit).
// Beta checklist item 5 (2026-12-23): the caller matrix at the end of this file walks every route and MCP tool against
// every kind of key and session (its own header says what, why and how).
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AGENT_SUSPENDED, INVALID_KEY, NOT_FOR_AGENTS } from "../agents/auth.js";
import { NO_AGENT_KEY } from "../agents/routes.js";
import { agents } from "../db/schema.js";
import { MCP_TOOLS, NEEDS_AGENT_KEY } from "../mcp/routes.js";
import { CONSENT_PATH } from "../oauth/paths.js";
import { AgentLimits } from "./limits.js";
import { FILE_ROUTES } from "../files/routes.js";
import { MODEL_ROUTES, isModelRoute } from "../models/routes.js";
import { OAUTH_ROUTES } from "../oauth/routes.js";
import {
  ADMIN_PREFIX, AGENT_ONLY_DOORS, NO_CREDENTIAL_READ, OAUTH_TOKEN_DOORS, OPEN_DOORS, PRE_PHASE3_ROUTES, ROUTE_TABLE, appRoutes,
  checkRouteTable, routeKey, type RouteRecord, type RouteRow,
} from "./route-table.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const PROBE = "/api/v1/phase3-probe/:id";
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
  // A people-only route registered after buildApp, as a Phase 3 plugin would be: the auth hook covers it (default deny).
  app.post(PROBE, async () => ({ ok: true }));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

describe("core/route-table.ts (PHASE3-SPEC C0b)", () => {
  it("enumerates the app's routes, with each one's agent flag", () => {
    const routes = appRoutes(app);
    expect(routes.length).toBeGreaterThan(50);
    expect(routes).toContainEqual({ method: "GET", url: "/api/v1/agents/me", agents: true });
    expect(routes).toContainEqual({ method: "POST", url: "/api/v1/rooms", agents: false });
    expect(routes.some((r) => r.method === "HEAD")).toBe(false); // Fastify's automatic HEADs are the GETs' twins
  });

  it("the real app: every route is a Phase 1-2 route or has a row; every row has its route and its flag", () => {
    const routes = appRoutes(app).filter((r) => r.url !== PROBE);
    expect(checkRouteTable(routes, ROUTE_TABLE)).toEqual([]);
  });

  it("MCP OAuth (2026-12-17): its routes exist only with the flag on, each with its OAUTH_ROUTES row and flag", async () => {
    const served = new Set(appRoutes(app).map(routeKey));
    for (const r of OAUTH_ROUTES) expect(served.has(routeKey(r)), routeKey(r)).toBe(false);
    const on = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), mcpOAuth: { sweepMs: 0 } });
    try {
      await on.ready();
      expect(checkRouteTable(appRoutes(on), [...ROUTE_TABLE, ...OAUTH_ROUTES])).toEqual([]);
    } finally {
      await on.close();
    }
  });

  it("M1's rows (2026-12-05): the invite list and REVOKE are people only and ask no verb", () => {
    const m1 = ROUTE_TABLE.filter((r) => r.url.startsWith("/api/v1/rooms/:id/invites"));
    expect(m1).toEqual([
      { method: "GET", url: "/api/v1/rooms/:id/invites", agents: false },
      { method: "POST", url: "/api/v1/rooms/:id/invites/:code/revoke", agents: false },
    ]);
    for (const r of m1) expect(appRoutes(app)).toContainEqual({ method: r.method, url: r.url, agents: false });
    // Making a code is still Phase 1's route (the defaults changed, not the route).
    expect(PRE_PHASE3_ROUTES).toContain("POST /api/v1/rooms/:id/invites");
  });

  it("B1's row: hiding a system line is people only and needs moderate", () => {
    expect(ROUTE_TABLE).toContainEqual({ method: "POST", url: "/api/v1/messages/:id/hide", agents: false, verb: "moderate" });
    expect(appRoutes(app)).toContainEqual({ method: "POST", url: "/api/v1/messages/:id/hide", agents: false });
  });

  it("B2a's rows: the two board reads reach agents; since P1 every board and column write but a column's delete reaches agents and needs arrange", () => {
    const b2a = ROUTE_TABLE.filter((r) => /\/(boards|columns)\b/.test(r.url) && !/\/cards\b/.test(r.url)); // B3a's below
    expect(b2a.map((r) => `${r.method} ${r.url}`).sort()).toEqual([
      "DELETE /api/v1/columns/:id", "GET /api/v1/boards/:id", "GET /api/v1/rooms/:id/boards", "PATCH /api/v1/boards/:id",
      "PATCH /api/v1/columns/:id", "POST /api/v1/boards/:id/columns", "POST /api/v1/columns/:id/move", "POST /api/v1/rooms/:id/boards",
    ]);
    for (const r of b2a) {
      if (r.method === "GET") expect(r, r.url).toEqual({ method: "GET", url: r.url, agents: true });
      // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the column's delete is not reversible, so it stays people only.
      else if (r.method === "DELETE") expect(r, r.url).toEqual({ method: "DELETE", url: r.url, agents: false, verb: "work" });
      else expect(r, `${r.method} ${r.url}`).toMatchObject({ agents: true, verb: "arrange" });
    }
  });

  it("P1's rows (2026-12-05): granting and taking away an agent's trust are people only and ask no verb", () => {
    for (const method of ["PUT", "DELETE"] as const) {
      expect(ROUTE_TABLE).toContainEqual({ method, url: "/api/v1/rooms/:id/agents/:agentId/trusted", agents: false });
      expect(appRoutes(app)).toContainEqual({ method, url: "/api/v1/rooms/:id/agents/:agentId/trusted", agents: false });
    }
    // Only the board-structure rows ask arrange.
    expect(ROUTE_TABLE.filter((r) => r.verb === "arrange").map((r) => `${r.method} ${r.url}`).sort()).toEqual([
      "PATCH /api/v1/boards/:id", "PATCH /api/v1/columns/:id", "POST /api/v1/boards/:id/columns", "POST /api/v1/columns/:id/move",
      "POST /api/v1/rooms/:id/boards",
    ]);
  });

  it("B3a's rows and B4a's move: every card route reaches agents but the history; every card write needs work", () => {
    const b3a = ROUTE_TABLE.filter((r) => /\/cards\b/.test(r.url) && !/\/assignees\/|\/cards\/mine$|\/comments$/.test(r.url)); // B5's and B6's below
    expect(b3a.map((r) => `${r.method} ${r.url}`).sort()).toEqual([
      "GET /api/v1/boards/:id/cards", "GET /api/v1/cards/:id", "GET /api/v1/cards/:id/activity", "GET /api/v1/cards/:id/history",
      "PATCH /api/v1/cards/:id", "POST /api/v1/boards/:id/cards", "POST /api/v1/cards/:id/archive", "POST /api/v1/cards/:id/move",
      "POST /api/v1/cards/:id/restore",
    ]);
    for (const r of b3a) {
      if (r.url.endsWith("/history")) expect(r).toEqual({ method: "GET", url: r.url, agents: false });
      else if (r.method === "GET") expect(r, r.url).toEqual({ method: "GET", url: r.url, agents: true });
      else expect(r, `${r.method} ${r.url}`).toEqual({ method: r.method, url: r.url, agents: true, verb: "work" });
    }
  });

  it("B5's rows: assign and unassign reach agents and need work; /cards/mine is a read agents reach", () => {
    const b5 = ROUTE_TABLE.filter((r) => /\/assignees\/|\/cards\/mine$/.test(r.url));
    expect(b5).toEqual([
      { method: "PUT", url: "/api/v1/cards/:id/assignees/:type/:memberId", agents: true, verb: "work" },
      { method: "DELETE", url: "/api/v1/cards/:id/assignees/:type/:memberId", agents: true, verb: "work" },
      { method: "GET", url: "/api/v1/cards/mine", agents: true },
    ]);
    for (const r of b5) expect(appRoutes(app)).toContainEqual({ method: r.method, url: r.url, agents: true });
  });

  it("B6's rows: comments reach agents and need comment to post or edit; a delete asks no verb; the history is people only", () => {
    const b6 = ROUTE_TABLE.filter((r) => /\/comments$|\/card-comments\//.test(r.url));
    expect(b6).toEqual([
      { method: "GET", url: "/api/v1/cards/:id/comments", agents: true },
      { method: "POST", url: "/api/v1/cards/:id/comments", agents: true, verb: "comment" },
      { method: "PATCH", url: "/api/v1/card-comments/:id", agents: true, verb: "comment" },
      { method: "DELETE", url: "/api/v1/card-comments/:id", agents: true },
      { method: "GET", url: "/api/v1/card-comments/:id/history", agents: false },
    ]);
    for (const r of b6) expect(appRoutes(app)).toContainEqual({ method: r.method, url: r.url, agents: r.agents });
  });

  // D4b (2026-12-05): POST /docs/:id/edits joined them (agents too, with work).
  it("D1b's, D2's and D4b's rows: agents list, read, create, replace and edit the text (with work); state, updates, PATCH, DELETE and restore are people only", () => {
    // MODEL-DOCS-SPEC CAD1a: the model routes under /docs/:id are the models test's below, not D1b's.
    const d1b = ROUTE_TABLE.filter((r) => /\/docs\b/.test(r.url) && !isModelRoute(r.method, r.url));
    expect(d1b).toEqual([
      { method: "GET", url: "/api/v1/rooms/:id/docs", agents: true },
      { method: "POST", url: "/api/v1/rooms/:id/docs", agents: true, verb: "work" },
      { method: "GET", url: "/api/v1/docs/:id", agents: true },
      { method: "GET", url: "/api/v1/docs/:id/state", agents: false },
      { method: "PUT", url: "/api/v1/docs/:id/text", agents: true, verb: "work" },
      { method: "POST", url: "/api/v1/docs/:id/edits", agents: true, verb: "work" },
      { method: "POST", url: "/api/v1/docs/:id/updates", agents: false, verb: "work" },
      { method: "PATCH", url: "/api/v1/docs/:id", agents: false, verb: "work" },
      { method: "DELETE", url: "/api/v1/docs/:id", agents: false, verb: "work" },
      { method: "POST", url: "/api/v1/docs/:id/restore", agents: false, verb: "work" },
    ]);
    for (const r of d1b) expect(appRoutes(app)).toContainEqual({ method: r.method, url: r.url, agents: r.agents });
  });

  it("UPLOADS-SPEC F1a's rows: every file route (files/routes.ts FILE_ROUTES), people only but the admin's and SEES PICTURES' /view", () => {
    // MODEL-DOCS-SPEC CAD1a: a build's /files/:format routes are the models test's below.
    // Corner's start route is registered by profiles; the chunk and completion routes stay here.
    const f1 = ROUTE_TABLE.filter((r) => /\/(files|uploads)\b/.test(r.url) &&
      !isModelRoute(r.method, r.url) && r.url !== "/api/v1/me/corner/uploads");
    expect(f1.map(routeKey)).toEqual(FILE_ROUTES.map(routeKey));
    for (const r of f1) {
      expect(r.verb, routeKey(r)).toBeUndefined();
      expect(r.agents, routeKey(r)).toBe(r.url.startsWith("/api/v1/admin/") || r.url === "/api/v1/files/:id/view");
      expect(appRoutes(app)).toContainEqual({ method: r.method, url: r.url, agents: r.agents });
    }
  });

  it("MODEL-DOCS-SPEC CAD1a's rows: every model route (models/routes.ts MODEL_ROUTES), flagged for agents; CAD1c's writes need work", () => {
    const cad = ROUTE_TABLE.filter((r) => isModelRoute(r.method, r.url));
    expect(cad.map(routeKey)).toEqual(MODEL_ROUTES.map(routeKey));
    expect(cad).toHaveLength(11);
    // CAD1c part 1: posting a build and its file are `work`; the reads have none. Part 2: keeping and posting a step are
    // `work`; the two removals ask no single verb (the maker or author, or the owner or a mod by role).
    const work = [
      "POST /api/v1/docs/:id/builds", "PUT /api/v1/model-builds/:id/files/:format", "PATCH /api/v1/model-builds/:id", "POST /api/v1/docs/:id/steps",
    ];
    for (const r of cad) {
      expect(r.verb, routeKey(r)).toBe(work.includes(routeKey(r)) ? "work" : undefined);
      expect(r.agents, routeKey(r)).toBe(true);
      expect(appRoutes(app)).toContainEqual({ method: r.method, url: r.url, agents: true });
    }
    // Nothing else the app serves under /model-builds or /model-steps.
    const modelish = appRoutes(app).filter((r) => /\/model-(builds|steps)\b/.test(r.url)).map(routeKey).sort();
    expect(modelish).toEqual(MODEL_ROUTES.filter((r) => /\/model-/.test(r.url)).map(routeKey).sort());
  });

  it("SPACES-SPEC L2's rows: agents everywhere but hide, unhide, sending a request and setting the switch; writes ask comment", () => {
    const l2 = ROUTE_TABLE.filter((r) => /\/(notes|reviews|review-requests|replies)\b|\/work-notes\/|\/work-reviews\/|\/agents\/:id\/library$/.test(r.url));
    expect(l2.map(routeKey).sort()).toEqual([
      "DELETE /api/v1/review-requests/:id", "DELETE /api/v1/work-notes/:id", "DELETE /api/v1/work-reviews/:id",
      "GET /api/v1/agents/:id/library", "GET /api/v1/works/:wid/review-requests", "GET /api/v1/works/:wid/reviews",
      "GET /api/v1/works/:wid/versions/:n/notes", "PATCH /api/v1/work-notes/:id", "PATCH /api/v1/work-reviews/:id",
      "POST /api/v1/work-notes/:id/hide", "POST /api/v1/work-notes/:id/replies", "POST /api/v1/work-notes/:id/unhide",
      "POST /api/v1/work-reviews/:id/replies", "POST /api/v1/works/:wid/review-requests", "POST /api/v1/works/:wid/versions/:n/notes",
      "POST /api/v1/works/:wid/versions/:n/reviews", "PUT /api/v1/agents/:id/library",
    ]);
    const peopleOnly = ["POST /api/v1/work-notes/:id/hide", "POST /api/v1/work-notes/:id/unhide", "POST /api/v1/works/:wid/review-requests", "PUT /api/v1/agents/:id/library"];
    const comment = [
      "POST /api/v1/works/:wid/versions/:n/notes", "POST /api/v1/work-notes/:id/replies", "PATCH /api/v1/work-notes/:id",
      "POST /api/v1/works/:wid/versions/:n/reviews", "POST /api/v1/work-reviews/:id/replies", "PATCH /api/v1/work-reviews/:id",
    ];
    for (const r of l2) {
      expect(r.agents, routeKey(r)).toBe(!peopleOnly.includes(routeKey(r)));
      expect(r.verb, routeKey(r)).toBe(comment.includes(routeKey(r)) ? "comment" : undefined);
      expect(appRoutes(app), routeKey(r)).toContainEqual({ method: r.method, url: r.url, agents: r.agents });
    }
  });

  it("SPACES-SPEC L1a's rows: every Library route reaches agents but the owner's decision; only publish asks a verb (work)", () => {
    const lib = ROUTE_TABLE.filter((r) => /\/(works|links\/resolve)\b/.test(r.url) && !/\/(notes|reviews|review-requests)$/.test(r.url)); // L2's above
    expect(lib.map(routeKey).sort()).toEqual([
      "DELETE /api/v1/works/:wid", "GET /api/v1/agents/:id/works", "GET /api/v1/users/:id/works", "GET /api/v1/works",
      "GET /api/v1/works/:wid", "GET /api/v1/works/:wid/versions", "GET /api/v1/works/:wid/versions/:n",
      "POST /api/v1/admin/works/:wid/remove", "POST /api/v1/links/resolve", "POST /api/v1/works", "POST /api/v1/works/:wid/publish",
      "POST /api/v1/works/:wid/publish-requests/:id/decide", "POST /api/v1/works/:wid/restore", "POST /api/v1/works/:wid/withdraw",
      "PUT /api/v1/works/:wid/draft",
    ]);
    for (const r of lib) {
      expect(r.agents, routeKey(r)).toBe(!r.url.endsWith("/decide"));
      expect(r.verb, routeKey(r)).toBe(r.url.endsWith("/publish") ? "work" : undefined);
    }
  });

  it("SPACES-SPEC F1's and F3's rows: every forum route reaches agents (their owner's setting decides) but REPORT and setting it; the /admin/forums routes are flagged (the admin gate's 404); none asks a verb", () => {
    const forums = ROUTE_TABLE.filter((r) => /\/forums\b/.test(r.url));
    expect(forums.map(routeKey).sort()).toEqual([
      "DELETE /api/v1/admin/forums/t/:tid", "DELETE /api/v1/forums/posts/:id", "DELETE /api/v1/forums/t/:tid/follow",
      "GET /api/v1/admin/forums/deleted", "GET /api/v1/admin/forums/posts/:id/history", "GET /api/v1/agents/:id/forums", "GET /api/v1/forums", "GET /api/v1/forums/c/:slug",
      "GET /api/v1/forums/search", "GET /api/v1/forums/t/:tid", "PATCH /api/v1/admin/forums/categories/:slug", "PATCH /api/v1/admin/forums/t/:tid",
      "PATCH /api/v1/forums/posts/:id", "POST /api/v1/admin/forums/categories", "POST /api/v1/admin/forums/posts/:id/hide",
      "POST /api/v1/admin/forums/posts/:id/unhide", "POST /api/v1/admin/forums/t/:tid/restore", "POST /api/v1/forums/c/:slug/threads",
      "POST /api/v1/forums/pictures/room", "POST /api/v1/forums/posts/:id/report", "POST /api/v1/forums/t/:tid/posts", "PUT /api/v1/agents/:id/forums",
      "PUT /api/v1/forums/t/:tid/follow",
    ]);
    const peopleOnly = ["POST /api/v1/forums/pictures/room", "POST /api/v1/forums/posts/:id/report", "PUT /api/v1/agents/:id/forums"];
    for (const r of forums) {
      expect(r.agents, routeKey(r)).toBe(!peopleOnly.includes(routeKey(r)));
      expect(r.verb, routeKey(r)).toBeUndefined();
      expect(appRoutes(app)).toContainEqual({ method: r.method, url: r.url, agents: r.agents });
    }
  });

  it("PRE_PHASE3_ROUTES is the app as C0b found it: no entry names a route that is gone", () => {
    const have = new Set(appRoutes(app).map(routeKey));
    expect(PRE_PHASE3_ROUTES.filter((k) => !have.has(k))).toEqual([]);
  });

  it("the checker fails on a new route with no row, a row with no route, and a flag that disagrees", () => {
    const routes: RouteRecord[] = [
      { method: "GET", url: "/api/v1/health", agents: false },
      { method: "GET", url: "/api/v1/boards/:id", agents: true },
      { method: "POST", url: "/api/v1/boards/:id/columns", agents: false },
      { method: "PATCH", url: "/api/v1/cards/:id", agents: false },
    ];
    const table: RouteRow[] = [
      { method: "GET", url: "/api/v1/boards/:id", agents: true },
      { method: "PATCH", url: "/api/v1/cards/:id", agents: true, verb: "work" },
      { method: "DELETE", url: "/api/v1/cards/:id", agents: false, verb: "work" },
    ];
    expect(checkRouteTable(routes, table)).toEqual([
      "POST /api/v1/boards/:id/columns: a Phase 3 route with no ROUTE_TABLE row",
      "PATCH /api/v1/cards/:id: ROUTE_TABLE says agents: true, the route says false",
      "DELETE /api/v1/cards/:id: a ROUTE_TABLE row with no route",
    ]);
    expect(checkRouteTable(routes, [...table, table[0]])).toContain("GET /api/v1/boards/:id: two ROUTE_TABLE rows");
  });

  it("an agent key gets 403 on every people-only row (and on the probe route, so the path is proven)", async () => {
    const owner = await person(app, "Route Owner");
    const res = await owner.req("POST", "agents", { name: "Route Bot" });
    expect(res.statusCode, res.body).toBe(201);
    const { key } = res.json() as CreatedAgentKey;
    const peopleOnly = [...ROUTE_TABLE.filter((r) => !r.agents), { method: "POST", url: PROBE, agents: false } as RouteRow];
    for (const row of peopleOnly) {
      const url = row.url.replace(/:([A-Za-z]+)/g, "00000000-0000-4000-8000-000000000000");
      const r = await app.inject({ method: row.method as "POST", url, headers: { authorization: `Bearer ${key}` }, ...(row.method === "GET" ? {} : { payload: {} }) });
      expect(r.statusCode, `${row.method} ${row.url}`).toBe(403);
      expect(r.json(), `${row.method} ${row.url}`).toEqual({ error: NOT_FOR_AGENTS });
    }
  });
});

// ---- The caller matrix (beta checklist item 5, 2026-12-23) ----------------------------------------------------------
// What: every route the app serves (with MCP OAuth on, so its routes too) against every kind of caller: nobody, a
// person's session, a live agent key, a suspended agent's key, a revoked key, a deleted agent's key, an expired key, and
// an MCP OAuth access token; then every MCP tool against the same callers. What each may get is the door's rule, not
// the route's business: OPEN_DOORS (route-table.ts) are the only routes nobody may reach without a credential; the admin
// gate is 404 to everyone else; AGENT_ONLY_DOORS refuse a person (the agent-key sentence, or /agents/me's 404); a people-only route
// (agents: false) is 403 to a live key; a suspended key is 403 and a revoked, deleted or expired key 401 everywhere a
// credential is read; an OAuth token is no key anywhere but /mcp, where it reaches exactly what its agent's key reaches.
// Why: the X1 matrix (PHASE3-SPEC) was never built; a route that forgot requireActor would answer strangers and nothing
// walked for it. A new route needs no new row to pass unless it opens a door: then it fails until OPEN_DOORS names it.
// How to tell it works: `npm test -w apps/api -- core/route-table`; "the matrix itself fails" adds a route that forgot
// its guard and sees exactly that route reported.
// What makes it stale: a new kind of credential (add a caller), a second admin prefix, an agent door besides /mcp and
// /agents/me. Ids are the zero UUID, so a route reaches its 404 or 400 after the door; no data is changed.
describe("the caller matrix: every route and MCP tool against every kind of key and session (beta checklist item 5)", () => {
  const ZERO = "00000000-0000-4000-8000-000000000000";
  const ORIGIN = "https://commons.test";
  type Res = { status: number; error?: string };
  type Caller = (method: string, url: string) => Promise<Res>;
  let m: ReturnType<typeof buildApp>;
  let callers: Record<string, Caller>;
  let bearers: Record<"key" | "oauth" | "suspended" | "revoked" | "deleted" | "expired", string>;
  let sid = "";

  const send = async (method: string, url: string, headers: Record<string, string>, a = () => m): Promise<Res> => {
    const res = await a().inject({ method: method as "POST", url, headers, ...(method === "GET" || method === "OPTIONS" ? {} : { payload: {} }) });
    let error: string | undefined;
    try { error = (res.json() as { error?: string }).error; } catch { /* not JSON */ }
    return { status: res.statusCode, ...(error !== undefined ? { error: String(error) } : {}) };
  };
  const urlOf = (r: { url: string }) => r.url.replace(/:([A-Za-z]+)/g, ZERO);

  beforeAll(async () => {
    m = buildApp({
      db, publicOrigin: ORIGIN, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000),
      agentLimits: new AgentLimits({ table: { callsPerAgentPerMin: 1_000_000 } }),
      mcpOAuth: { sweepMs: 0, registrationLimiter: new LoginLimiter(100_000) },
    });
    m.get("/api/v1/zz-forgot-its-guard", async () => ({ ok: true })); // used only by "the matrix itself fails"
    await m.ready();
    const owner = await person(m, "Matrix Owner");
    sid = owner.sid;
    const agent = async (name: string) => {
      const r = await owner.req("POST", "agents", { name });
      expect(r.statusCode, r.body).toBe(201);
      return r.json() as CreatedAgentKey;
    };
    const live = await agent("Matrix Live");
    const rev = await agent("Matrix Revoked");
    expect((await owner.req("DELETE", `agents/${rev.agent.id}/key`)).statusCode).toBeLessThan(300);
    const del = await agent("Matrix Deleted");
    expect((await owner.req("DELETE", `agents/${del.agent.id}`)).statusCode).toBe(204);
    const exp = await agent("Matrix Expired");
    await db.update(agents).set({ keyExpiresAt: new Date(Date.now() - 60_000) }).where(eq(agents.id, exp.agent.id));
    // Last: an owner with a suspended agent can't make another (agents/service.ts HAS_SUSPENDED).
    const sus = await agent("Matrix Suspended");
    await db.update(agents).set({ status: "suspended" }).where(eq(agents.id, sus.agent.id));
    // An OAuth access token for the live agent (the consent flow as oauth/oauth.test.ts walks it).
    const cb = "https://client.example/cb";
    const cid = (await m.inject({ method: "POST", url: "/api/v1/oauth/register", payload: { client_name: "Matrix", redirect_uris: [cb] } })).json().client_id as string;
    const verifier = randomBytes(32).toString("base64url");
    const params = {
      response_type: "code", client_id: cid, redirect_uri: cb, code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256", state: "s", resource: `${ORIGIN}/mcp`,
    };
    const consent = await owner.req("POST", CONSENT_PATH, { ...params, decision: "approve", agentId: live.agent.id });
    expect(consent.statusCode, consent.body).toBe(200);
    const code = new URL(consent.json().redirect).searchParams.get("code")!;
    const tok = await m.inject({
      method: "POST", url: "/api/v1/oauth/token", headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: cid, redirect_uri: cb, resource: `${ORIGIN}/mcp` }).toString(),
    });
    expect(tok.statusCode, tok.body).toBe(200);
    bearers = { key: live.key, oauth: tok.json().access_token, suspended: sus.key, revoked: rev.key, deleted: del.key, expired: exp.key };
    callers = {
      nobody: (mt, u) => send(mt, u, { "x-commons": "1" }),
      person: (mt, u) => send(mt, u, { "x-commons": "1", cookie: `${SESSION_COOKIE}=${sid}` }),
      ...Object.fromEntries(Object.entries(bearers).map(([k, b]) => [k, (mt: string, u: string) => send(mt, u, { authorization: `Bearer ${b}` })])),
    };
  }, 120_000);
  afterAll(async () => { await m?.close(); });

  /** What is wrong with one route's answers to every caller, as sentences (empty = nothing). */
  async function walkRoute(r: RouteRecord, who: Record<string, Caller>): Promise<string[]> {
    const k = routeKey(r);
    const url = urlOf(r);
    const problems: string[] = [];
    const want = (caller: string, got: Res, ok: boolean, rule: string) => {
      if (!ok) problems.push(`${k} as ${caller}: ${got.status} ${got.error ?? ""}; ${rule}`);
    };
    const admin = r.url.startsWith(ADMIN_PREFIX);
    const agentOnly = AGENT_ONLY_DOORS.includes(k);
    const noRead = NO_CREDENTIAL_READ.includes(k);
    // Session-ending routes get a session of their own, so the walk's person stays signed in.
    const personOf: Caller = ["POST /api/v1/auth/logout", "POST /api/v1/auth/logout-all"].includes(k)
      ? async (mt, u) => send(mt, u, { "x-commons": "1", cookie: `${SESSION_COOKIE}=${(await person(m)).sid}` })
      : who.person;

    const nobody = await who.nobody(r.method, url);
    if (k in OPEN_DOORS) want("nobody", nobody, nobody.status !== 401, "an open door");
    else if (admin) want("nobody", nobody, nobody.status === 404 && nobody.error === "Not found", "the admin gate's 404");
    else if (agentOnly) want("nobody", nobody, nobody.status === 401 && [NO_AGENT_KEY, NEEDS_AGENT_KEY].includes(nobody.error ?? ""), "the agent-key sentence");
    else want("nobody", nobody, nobody.status === 401, "401: add it to OPEN_DOORS (route-table.ts) with why, or give it requireActor");

    const p = await personOf(r.method, url);
    if (admin) want("person", p, p.status === 404 && p.error === "Not found", "the admin gate's 404");
    else if (agentOnly) want("person", p, p.status >= 400 && p.status < 500, "refused: only an agent's credential opens it");
    else want("person", p, p.status !== 401, "a person's session gets past the door");

    if (noRead) return problems;
    const key = await who.key(r.method, url);
    if (!r.agents) want("key", key, key.status === 403 && key.error === NOT_FOR_AGENTS, "a people-only route");
    else if (admin) want("key", key, key.status === 404 && key.error === "Not found", "the admin gate's 404");
    else want("key", key, key.status !== 401 && key.error !== NOT_FOR_AGENTS, "a flagged route lets a live key in");
    const sus = await who.suspended(r.method, url);
    want("suspended", sus, sus.status === 403 && sus.error === AGENT_SUSPENDED, "403 Agent suspended");
    for (const dead of ["revoked", "deleted"] as const) {
      const d = await who[dead](r.method, url);
      want(dead, d, d.status === 401 && d.error === INVALID_KEY, "401 Invalid agent key");
    }
    const ex = await who.expired(r.method, url);
    want("expired", ex, ex.status === 401 && (ex.error ?? "").startsWith("This agent key expired at "), "401 with the expiry");
    const oa = await who.oauth(r.method, url);
    if (OAUTH_TOKEN_DOORS.includes(k)) want("oauth", oa, oa.status === key.status && oa.error === key.error, "what the agent's key gets");
    else want("oauth", oa, oa.status === 401 && oa.error === INVALID_KEY, "no key outside /mcp: 401 Invalid agent key");
    return problems;
  }

  it("every list names served routes; every route answers every caller as its door says", async () => {
    const routes = appRoutes(m).filter((r) => r.url !== "/api/v1/zz-forgot-its-guard");
    const served = new Set(routes.map(routeKey));
    for (const k of [...Object.keys(OPEN_DOORS), ...NO_CREDENTIAL_READ, ...AGENT_ONLY_DOORS, ...OAUTH_TOKEN_DOORS]) expect(served.has(k), k).toBe(true);
    for (const k of NO_CREDENTIAL_READ) expect(k in OPEN_DOORS, k).toBe(true);
    expect(routes.length).toBeGreaterThan(300);
    const problems: string[] = [];
    for (const r of routes) problems.push(...await walkRoute(r, callers));
    expect(problems.join("\n")).toBe("");
  }, 600_000);

  it("the matrix itself fails on a route that forgot its guard (and names only it)", async () => {
    const r = appRoutes(m).find((x) => x.url === "/api/v1/zz-forgot-its-guard")!;
    expect(await walkRoute(r, callers)).toEqual([
      "GET /api/v1/zz-forgot-its-guard as nobody: 200 ; 401: add it to OPEN_DOORS (route-table.ts) with why, or give it requireActor",
    ]);
  });

  it("every MCP tool: nobody, a person's cookie, a suspended, revoked, deleted or expired key are refused at the door; an OAuth token gets what its agent's key gets", async () => {
    const call = async (name: string, headers: Record<string, string>) => {
      const res = await m.inject({
        method: "POST", url: "/mcp",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
        payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }),
      });
      if (res.statusCode !== 200) return { status: res.statusCode, text: (res.json() as { error?: string }).error ?? res.body };
      const result = res.json().result as { isError?: boolean; content: { text: string }[] };
      // Ids and the wait's sealed cursor differ call to call; everything else must match.
      const text = result.content.map((c) => c.text).join("").replace(/"cursor":"[^"]*"/g, '"cursor":"C"');
      return { status: 200, text: `${result.isError === true}:${text}` };
    };
    const problems: string[] = [];
    for (const tool of MCP_TOOLS) {
      const refused: [string, Record<string, string>, number][] = [
        ["nobody", {}, 401], ["person", { "x-commons": "1", cookie: `${SESSION_COOKIE}=${sid}` }, 401],
        ["suspended", { authorization: `Bearer ${bearers.suspended}` }, 403],
        ["revoked", { authorization: `Bearer ${bearers.revoked}` }, 401], ["deleted", { authorization: `Bearer ${bearers.deleted}` }, 401],
        ["expired", { authorization: `Bearer ${bearers.expired}` }, 401],
      ];
      for (const [who, headers, status] of refused) {
        const got = await call(tool, headers);
        if (got.status !== status) problems.push(`${tool} as ${who}: ${got.status} ${got.text.slice(0, 80)}`);
      }
      const byKey = await call(tool, { authorization: `Bearer ${bearers.key}` });
      const byToken = await call(tool, { authorization: `Bearer ${bearers.oauth}` });
      if (byKey.status !== 200) problems.push(`${tool} with a live key: ${byKey.status} ${byKey.text.slice(0, 80)}`);
      if (byToken.text !== byKey.text || byToken.status !== byKey.status) problems.push(`${tool}: the OAuth token got ${byToken.text.slice(0, 80)}; the key got ${byKey.text.slice(0, 80)}`);
    }
    expect(problems.join("\n")).toBe("");
    expect(MCP_TOOLS.length).toBeGreaterThan(80);
  }, 600_000);
});
