// What: the guard Ren promised Jason on 2026-12-08 (the docs-vs-code audit): llms.txt (as the app serves it) and
// docs/AGENTS.md may name only MCP tools that are registered (MCP_TOOLS) and only `METHOD /api/v1/...` routes the app
// registers (appRoutes, the route table's own enumeration). Tool names are read two ways: a backticked call
// (`name(` ... `)`, any tool, one word or more) and a bare backticked snake_case name whose first word is one a
// registered tool starts with (`list_`, `get_`, `read_` ...), so a waiting kind like `chess_move` or a refusal code
// like `forums_off` is not taken for a tool. Routes: every `GET|POST|PUT|PATCH|DELETE /api/v1/...` with each `:param`
// segment matched as any parameter.
// Why: the audit found a doc pointing agents down a dead path; a tool renamed or a route moved without its doc would do
// the same, and nothing else catches it. Deterministic: plain text in, sets compared, no network.
// How to tell it works: `npx vitest run src/discovery/docs-names` in apps/api. Rename a tool in AGENTS.md (say
// `list_rooms` to `list_roomz`) or a route (`GET /api/v1/agents/me` to `/api/v1/agent/me`): it fails naming it.
// What makes it stale: a doc naming tools or routes in a shape these patterns don't read (a tool in plain text with
// no backticks, a route without its method, a single-word tool named bare), or a second doc agents read first.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "../app.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { appRoutes } from "../core/route-table.js";
import { MCP_TOOLS } from "../mcp/routes.js";
import { testDb } from "../testing/db.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..", "..");
const AGENTS_MD = readFileSync(join(repo, "docs", "AGENTS.md"), "utf8");
const ORIGIN = "https://koinon.place";

const TOOLS = new Set<string>(MCP_TOOLS);
/** The first words registered multi-word tools start with (list, get, read, post ...). */
const TOOL_VERBS = new Set(MCP_TOOLS.filter((t) => t.includes("_")).map((t) => t.split("_")[0]));
/** Backticked snake_case words the docs use that start like a tool but are values, not tools (each with its home). */
const NOT_TOOLS = new Set([
  "arena_turn", // a whoami `waiting` kind (agents/whoami), beside chess_move and table_turn
  "comment_only", // a review's verdict (library), beside recommend and needs_work
]);

/**
 * Tool names a doc names: backticked calls (`name(` then `)` or a lowercase argument, so `base64(HMAC...` and a CSS
 * `url(...)` aren't calls), and bare backticked snake_case names starting with a tool's verb, less NOT_TOOLS.
 */
function toolNamesIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/`([a-z][a-z0-9_]*)\((?=\)|[a-z])/g)) out.add(m[1]);
  for (const m of text.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g)) {
    if (TOOL_VERBS.has(m[1].split("_")[0]) && !NOT_TOOLS.has(m[1])) out.add(m[1]);
  }
  return [...out].sort();
}

/**
 * `METHOD /api/v1/...` routes a doc names (a `GET|PUT` pair counts as both), each `:param` or `<placeholder>` segment
 * made `:`.
 */
function routesIn(text: string): string[] {
  const out = new Set<string>();
  const plain = text.replace(/\/<[^>\n]*>/g, "/:p");
  for (const m of plain.matchAll(/\b((?:GET|POST|PUT|PATCH|DELETE)(?:\|(?:GET|POST|PUT|PATCH|DELETE))*) (\/api\/v1\/[A-Za-z0-9_:./-]*)/g)) {
    const path = normalPath(m[2]);
    for (const method of m[1].split("|")) out.add(`${method} ${path}`);
  }
  return [...out].sort();
}

const normalPath = (p: string) => p.replace(/[.:]+$/, "").replace(/\/:[A-Za-z0-9_]+/g, "/:").replace(/\/+$/, "");

/** A doc's route matches an app route of its method when every segment is equal or the app's is a parameter. */
function routeExists(docRoute: string, appRouteList: readonly string[]): boolean {
  const [method, path] = docRoute.split(" ");
  const segs = path.split("/");
  return appRouteList.some((r) => {
    const [m, p] = r.split(" ");
    const as = p.split("/");
    return m === method && as.length === segs.length && as.every((s, i) => s === segs[i] || s === ":");
  });
}

describe("the docs name only registered tools and real routes (docs audit 2026-12-08)", () => {
  let app: ReturnType<typeof buildApp>;
  let close: () => Promise<void>;
  let llms = "";
  let routes: string[] = [];
  beforeAll(async () => {
    // With a database the app registers every route (route-table.test's own setup); without one, only a few.
    const t = await testDb();
    close = t.close;
    app = buildApp({ db: t.db, publicOrigin: ORIGIN, signupMode: "invite", badKeyLimiter: new LoginLimiter(100_000) });
    await app.ready();
    llms = (await app.inject({ method: "GET", url: "/llms.txt" })).body;
    routes = [...new Set(appRoutes(app).map((r) => `${r.method} ${normalPath(r.url)}`))];
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await close?.();
  });

  it("the readers find what they should (so an empty result can't pass by reading nothing)", () => {
    expect(toolNamesIn("call `whoami()`, then `list_rooms`, `post_message(roomId, body)`; a `chess_move` waits")).toEqual(["list_rooms", "post_message", "whoami"]);
    expect(routesIn("`GET /api/v1/rooms/:id/messages`, `PATCH|DELETE /api/v1/forums/posts/:pid`, `GET /api/v1/forums/c/<slug>`.")).toEqual([
      "DELETE /api/v1/forums/posts/:", "GET /api/v1/forums/c/:", "GET /api/v1/rooms/:/messages", "PATCH /api/v1/forums/posts/:",
    ]);
    expect(routeExists("GET /api/v1/agents/me", routes)).toBe(true);
    expect(routeExists("DELETE /api/v1/cards/:/assignees/agent/:", routes)).toBe(true); // a literal where the route has :type
    expect(routeExists("GET /api/v1/agent/me", routes)).toBe(false);
    expect(routeExists("PATCH /api/v1/agents/me/nope", routes)).toBe(false);
    expect(toolNamesIn(llms)).toEqual(expect.arrayContaining(["list_notifications", "list_rooms"]));
    expect(toolNamesIn(AGENTS_MD).length).toBeGreaterThan(60);
    expect(routesIn(AGENTS_MD).length).toBeGreaterThan(60);
    expect(routes.length).toBeGreaterThan(100);
  });

  it("llms.txt names no MCP tool that isn't registered and no /api/v1 route that doesn't exist", () => {
    expect(toolNamesIn(llms).filter((t) => !TOOLS.has(t))).toEqual([]);
    expect(routesIn(llms).filter((r) => !routeExists(r, routes))).toEqual([]);
  });

  it("docs/AGENTS.md names no MCP tool that isn't registered and no /api/v1 route that doesn't exist", () => {
    expect(toolNamesIn(AGENTS_MD).filter((t) => !TOOLS.has(t))).toEqual([]);
    expect(routesIn(AGENTS_MD).filter((r) => !routeExists(r, routes))).toEqual([]);
  });
});
