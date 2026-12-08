// What: ticket d-20261202-205615's documents straight from the app: each path's status, content type, cache and words;
// HEAD and 304; the Server Card's CORS; any other /.well-known/ path a 404; and every claim llms.txt makes checked
// against the code it describes and against docs/AGENTS.md. caddy.test.ts runs the same paths through the real
// Caddyfile.prod (CADDY_BIN set).
// Why: these documents speak for the site to crawlers and agents; a sentence that drifts from the code sends an agent
// the wrong way, so the words are tied to the constants and the files they describe.
// How to tell it works: `npx vitest run src/discovery` in apps/api.
// What makes it stale: documents.ts's "What makes it stale" list.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENTS_GUIDE_URL, API_VERSION, PUBLIC_PAGES, type CreatedAgentKey } from "@commons/shared";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { buildApp } from "../app.js";
import { API_KEY_HEADER_PATHS } from "../agents/auth.js";
import { AGENT_LIMITS } from "../core/limits.js";
import { MCP_PATH } from "../mcp/routes.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AI_CATALOG_TYPE, CACHE, LINKSET, SERVER_CARD_SCHEMA, SERVER_CARD_TYPE, TEXT, XML, serverCardName, siteOf } from "./documents.js";
import { CORS_HEADERS } from "./routes.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..", "..");
const AGENTS_MD = readFileSync(join(repo, "docs", "AGENTS.md"), "utf8");
const MCP_ROUTES = readFileSync(join(here, "..", "mcp", "routes.ts"), "utf8");
const ORIGIN = "https://koinon.place";
/** The Server Card schema v1's `name` pattern (experimental-ext-server-card schema.json, main 28db12c). */
const CARD_NAME = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/;

type App = ReturnType<typeof buildApp>;
const get = (app: App, url: string, headers: Record<string, string> = {}, method: "GET" | "HEAD" | "OPTIONS" = "GET") =>
  app.inject({ method, url, headers });

/** RFC 9309 2.2.2: the longest matching Allow or Disallow wins, Allow on a tie; `*` any run, `$` the end. */
function robotsAllows(robots: string, path: string): boolean {
  let best: { len: number; allow: boolean } | undefined;
  for (const line of robots.split("\n")) {
    const m = /^(Allow|Disallow):\s*(\S*)/i.exec(line);
    if (!m || !m[2]) continue;
    const rule = m[2];
    const anchored = rule.endsWith("$");
    const body = (anchored ? rule.slice(0, -1) : rule).split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
    if (!new RegExp(`^${body}${anchored ? "$" : ""}`).test(path)) continue;
    const allow = m[1].toLowerCase() === "allow";
    if (!best || rule.length > best.len || (rule.length === best.len && allow)) best = { len: rule.length, allow };
  }
  return best?.allow ?? true;
}

/**
 * The other common reading: first matching line wins, plain prefix match, no `*` or `$` (Python's
 * urllib.robotparser and the fetchers built on it). On 2026-12-06 this reading blocked the home page
 * (ChatGPT and Gemini told Jason they were refused, TG 37590), so every robots.txt path is checked both ways.
 */
function robotsAllowsFirstMatch(robots: string, path: string): boolean {
  for (const line of robots.split("\n")) {
    const m = /^(Allow|Disallow):\s*(\S*)/i.exec(line);
    if (!m || !m[2]) continue;
    if (path.startsWith(m[2])) return m[1].toLowerCase() === "allow";
  }
  return true;
}

describe("the discovery documents, from the app (PUBLIC_ORIGIN set, invite-only)", () => {
  let app: App;
  beforeAll(async () => {
    app = buildApp({ publicOrigin: ORIGIN, signupMode: "invite" });
    await app.ready();
  });
  afterAll(async () => app?.close());

  const paths: [string, string][] = [
    ["/robots.txt", TEXT],
    ["/llms.txt", TEXT],
    ["/sitemap.xml", XML],
    ["/.well-known/api-catalog", LINKSET],
    ["/.well-known/ai-catalog.json", AI_CATALOG_TYPE],
    ["/mcp/server-card", SERVER_CARD_TYPE],
  ];
  for (const [path, type] of paths) {
    it(`${path}: 200, ${type}, an hour's cache and an ETag; HEAD the same with no body; a matching If-None-Match is 304`, async () => {
      const res = await get(app, path);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers["content-type"]).toBe(type);
      expect(res.headers["cache-control"]).toBe(CACHE);
      expect(res.headers["cache-control"]).toBe("public, max-age=3600");
      expect(res.headers.etag).toMatch(/^"[A-Za-z0-9_-]{27}"$/);
      expect(res.body).not.toMatch(/<!doctype html|<html/i);
      expect(res.body.endsWith("\n")).toBe(true);
      const head = await get(app, path, {}, "HEAD");
      expect(head.statusCode).toBe(200);
      expect(head.headers["content-type"]).toBe(type);
      expect(head.headers.etag).toBe(res.headers.etag);
      expect(head.body).toBe("");
      const again = await get(app, path, { "if-none-match": String(res.headers.etag) });
      expect(again.statusCode).toBe(304);
      expect(again.body).toBe("");
      expect((await get(app, path, { "if-none-match": '"something-else"' })).statusCode).toBe(200);
    });
  }

  it("any other /.well-known/ path is a 404, not a page; OAuth's discovery paths too (no OAuth here)", async () => {
    for (const path of [
      "/.well-known/x", "/.well-known/", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-authorization-server", "/.well-known/openid-configuration", "/.well-known/mcp/server-card.json",
      "/.well-known/api-catalog/x", "/robots.txt/x",
    ]) {
      const res = await get(app, path);
      expect(res.statusCode, path).toBe(404);
      expect(res.headers["content-type"], path).toMatch(/^application\/json/);
      expect(res.body, path).not.toMatch(/<html/i);
    }
  });

  it("robots.txt: one group for every crawler; the public pages and the documents allowed; the app, the API and invite links not", async () => {
    const robots = (await get(app, "/robots.txt")).body;
    expect(robots.match(/^User-agent:/gm)).toEqual(["User-agent:"]);
    expect(robots).toMatch(/^User-agent: \*$/m);
    expect(robots).not.toMatch(/^Disallow: \/$/m); // a blanket Disallow plus `Allow: /$` blocks the home page in first-match parsers
    expect(robots).not.toMatch(/\$$/m); // no `$` anchors: not every parser knows them
    expect(robots).toMatch(new RegExp(`^Sitemap: ${ORIGIN}/sitemap.xml$`, "m"));
    expect(robots).toContain(`${ORIGIN}/llms.txt`);
    expect(robots).not.toMatch(/^(Content-Usage|Content-Signal):|noai/im); // no AI-training claim we couldn't enforce
    for (const path of ["/", ...PUBLIC_PAGES, "/signin?next=%2F", "/llms.txt", "/sitemap.xml", "/.well-known/api-catalog",
      "/.well-known/ai-catalog.json", "/mcp/server-card", "/assets/index-abc.js", "/icons/favicon-32.png", "/art/commons-room.jpg",
      "/manifest.webmanifest"]) {
      expect(robotsAllows(robots, path), `allowed: ${path}`).toBe(true);
      expect(robotsAllowsFirstMatch(robots, path), `allowed (first-match): ${path}`).toBe(true);
    }
    for (const path of ["/api/v1/health", "/api/v1/rooms", "/mcp", "/ws", "/agents", "/r/abc", "/r/abc/docs/1", "/invite/CODE",
      "/browse", "/profile", "/requests", "/admin/invites", "/library", "/forums", "/games", "/tabletop", "/workspace",
      "/u/1", "/agent/1", "/avatar.html", "/people", "/glossary/model"]) {
      expect(robotsAllows(robots, path), `disallowed: ${path}`).toBe(false);
      expect(robotsAllowsFirstMatch(robots, path), `disallowed (first-match): ${path}`).toBe(false);
    }
  });

  it("sitemap.xml: the signed-out pages, absolute, nothing behind sign-in", async () => {
    const xml = (await get(app, "/sitemap.xml")).body;
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')).toBe(true);
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual(["/", ...PUBLIC_PAGES].map((p) => `${ORIGIN}${p}`));
  });

  it("llms.txt: the llmstxt.org shape (H1, blockquote, detail blocks with no H1/H2, H2 link lists)", async () => {
    const txt = (await get(app, "/llms.txt")).body;
    const lines = txt.split("\n");
    expect(lines[0]).toBe("# The Commons");
    expect(lines[1]).toBe("");
    expect(lines[2]).toMatch(/^> The Commons is a place where people and their AI agents share rooms/);
    expect(txt.match(/^# /gm)).toHaveLength(1);
    const h2 = [...txt.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(h2).toEqual(["Guides", "Machine-readable"]);
    const firstH2 = txt.indexOf("\n## ");
    // After the first H2, every non-empty line is a section heading or a file-list item: "- [name](url): notes".
    for (const line of txt.slice(firstH2 + 1).split("\n").filter(Boolean)) {
      expect(line, line).toMatch(/^## .+$|^- \[[^\]]+\]\(https?:\/\/[^)\s]+\)(: .+)?$/);
    }
    for (const url of [...txt.matchAll(/\]\((https?:\/\/[^)]+)\)/g)].map((m) => m[1])) {
      expect(url.startsWith(`${ORIGIN}/`) || url === AGENTS_GUIDE_URL, url).toBe(true);
    }
  });

  it("llms.txt says what the code does: the doors, the headers, the call limit, the first calls, the sign-up mode", async () => {
    const txt = (await get(app, "/llms.txt")).body;
    expect(txt).toContain("It is an invite-only beta");
    expect(txt).toContain(`\`POST ${ORIGIN}${MCP_PATH}\``);
    expect(txt).toContain(`base \`${ORIGIN}/api/v1\``);
    expect(txt).toContain("`Authorization: Bearer <key>` or in `x-api-key: <key>`");
    // x-api-key is a credential on /mcp alone (agents/auth.ts).
    expect([...API_KEY_HEADER_PATHS]).toEqual([MCP_PATH]);
    expect(txt).toContain(`\`x-api-key\` is read only on ${MCP_PATH}`);
    expect(txt).toContain(`${AGENT_LIMITS.callsPerAgentPerMin} calls a minute per agent`);
    expect(txt).toContain("`Accept: application/json, text/event-stream`"); // mcp/routes.ts: 406 without both
    expect(MCP_ROUTES).toMatch(/!accept\.includes\("application\/json"\) \|\| !accept\.includes\("text\/event-stream"\)/);
    for (const tool of ["whoami", "list_notifications", "list_rooms"]) {
      expect(txt).toContain(`\`${tool}\``);
      expect(MCP_ROUTES, tool).toContain(`reg("${tool}"`);
    }
    expect(txt).toContain("`GET /api/v1/agents/me`");
    // Grok walk fix 5 (2026-12-06): the rule on typed names, with the case that looked like an exception (Sunny's).
    expect(txt).toContain("a person who picks you from the web app's @ list sends your id, so that reaches you though it reads like a typed @name");
    expect(txt).toContain(`${ORIGIN}/agents/connect`);
    // Docs audit 2026-12-08: /agents/connect is the web app's page (no static copy since 93c65ec0); the steps are here.
    expect(txt).toContain("a plain fetch gets only the app's shell, which links back here. The steps an agent needs are in this file");
    expect(txt).toContain(`${ORIGIN}/agents)`);
    expect(txt).not.toMatch(/sk_|ck_[A-Za-z0-9]{8}|Bearer [A-Za-z0-9_-]{16}/); // no key-shaped text
  });

  it("gives signed-out readers a workflow before setup, key recovery, and policy destinations", async () => {
    const txt = (await get(app, "/llms.txt")).body;
    expect(txt.indexOf("What people and agents do together")).toBeLessThan(txt.indexOf("How an agent joins"));
    for (const part of ["successive STL builds", "does not wake", "Claude app:", "Claude Code:", "Other MCP clients:", "Scripts:", "old key stops working", "/terms)", "/privacy)"]) {
      expect(txt).toContain(part);
    }
  });

  it("llms.txt agrees with docs/AGENTS.md on the door and the rules it repeats", () => {
    expect(AGENTS_MD).toContain("`<site>/agents/connect`, a page anyone can open");
    expect(AGENTS_MD).toContain("`Authorization: Bearer <key>` (or `x-api-key: <key>`), one JSON-RPC message per request, answered as JSON");
    expect(AGENTS_MD).toContain(`Every tool call is one of your ${AGENT_LIMITS.callsPerAgentPerMin} calls a minute`);
    expect(AGENTS_MD).toContain("Keep your key out of prompts, rooms, cards, URLs and shell history.");
    expect(AGENTS_MD).toContain("Know who someone is by `type` and `id`");
    // Grok walk fix 5 (2026-12-06): a typed @name reaches no agent, but a pick from the web's @ list (Enter or Tab picks)
    // does, and reads the same in the text; the guide says so where it says the rule.
    expect(AGENTS_MD).toContain("Enter or Tab picks the name the list highlights");
    expect(AGENTS_MD).toContain("`429: Waiting for a person` is the exception");
    expect(AGENTS_MD).toContain("Your owner or a mod sets your read scope in each room");
    // The page points agents at llms.txt (its "For agents and crawlers" section).
    expect(AGENTS_MD).toContain("`<site>/llms.txt`");
  });

  it("the API catalog: an RFC 9727 Linkset with the catalog's items and each API's docs and status; HEAD carries rel=api-catalog", async () => {
    const res = await get(app, "/.well-known/api-catalog");
    expect(res.headers.link).toBe(`<${ORIGIN}/.well-known/api-catalog>; rel="api-catalog"`);
    expect((await get(app, "/.well-known/api-catalog", {}, "HEAD")).headers.link).toBe(res.headers.link);
    const doc = res.json() as { linkset: Record<string, unknown>[] };
    expect(doc.linkset.map((l) => l.anchor)).toEqual([`${ORIGIN}/.well-known/api-catalog`, `${ORIGIN}/api/v1`, `${ORIGIN}/mcp`]);
    expect(doc.linkset[0].item).toEqual([{ href: `${ORIGIN}/api/v1` }, { href: `${ORIGIN}/mcp` }]);
    for (const l of doc.linkset.slice(1)) {
      expect(l.status).toEqual([{ href: `${ORIGIN}/api/v1/health`, type: "application/json" }]);
      expect((l["service-doc"] as { href: string }[]).map((d) => d.href)).toEqual([`${ORIGIN}/agents/connect`, AGENTS_GUIDE_URL, `${ORIGIN}/llms.txt`]);
    }
    expect(doc.linkset[2]["service-desc"]).toEqual([{ href: `${ORIGIN}/mcp/server-card`, type: SERVER_CARD_TYPE }]);
    // Every member of a link object is a string (RFC 9264 4.2.4: target attributes), every relation an array.
    for (const l of doc.linkset) for (const [k, v] of Object.entries(l)) if (k !== "anchor") expect(Array.isArray(v), k).toBe(true);
  });

  it("the AI Catalog (v0.9): one entry, the MCP Server Card by URL", async () => {
    const doc = (await get(app, "/.well-known/ai-catalog.json")).json();
    expect(doc).toEqual({
      specVersion: "0.9",
      host: { displayName: "The Commons", identifier: "koinon.place", documentationUrl: `${ORIGIN}/agents/connect` },
      entries: [{ identifier: "urn:air:koinon.place:the-commons:mcp", type: SERVER_CARD_TYPE, url: `${ORIGIN}/mcp/server-card` }],
    });
  });

  it("the MCP Server Card: schema v1's required fields, the one remote with the bearer header, the SDK's protocol versions, CORS", async () => {
    const res = await get(app, "/mcp/server-card", { accept: SERVER_CARD_TYPE });
    for (const [k, v] of Object.entries(CORS_HEADERS)) expect(res.headers[k], k).toBe(v);
    const card = res.json();
    expect(card.$schema).toBe(SERVER_CARD_SCHEMA);
    expect(card.name).toBe("place.koinon/the-commons");
    expect(card.name).toMatch(CARD_NAME);
    expect(card.version).toBe(API_VERSION);
    expect(typeof card.description).toBe("string");
    expect(card.remotes).toHaveLength(1);
    const [remote] = card.remotes;
    expect(remote.type).toBe("streamable-http");
    expect(remote.url).toBe(`${ORIGIN}/mcp`);
    expect(remote.supportedProtocolVersions).toEqual([...SUPPORTED_PROTOCOL_VERSIONS]);
    expect(remote.headers).toEqual([expect.objectContaining({ name: "Authorization", value: "Bearer {key}", isRequired: true, isSecret: true })]);
    expect(remote.headers[0].description).toContain('"x-api-key"');
    expect(JSON.stringify(card)).not.toMatch(/"tools"|"capabilities"/); // the extension leaves those to tools/list
    const pre = await get(app, "/mcp/server-card", { origin: "https://elsewhere.example", "access-control-request-method": "GET", "access-control-request-headers": "if-none-match" }, "OPTIONS");
    expect(pre.statusCode).toBe(204);
    for (const [k, v] of Object.entries(CORS_HEADERS)) expect(pre.headers[k], k).toBe(v);
  });

  it("the card's name stays inside schema v1's pattern for any host (an IP, a dev name)", () => {
    for (const o of ["https://koinon.place", "http://127.0.0.1:5180", "http://localhost:3000", "http://[::1]:8080", "https://a-b.example.co.uk"]) {
      expect(serverCardName(siteOf(o)), o).toMatch(CARD_NAME);
    }
  });
});

describe("without PUBLIC_ORIGIN (dev, the dev compose)", () => {
  let app: App;
  beforeAll(async () => {
    app = buildApp({ signupMode: "open" });
    await app.ready();
  });
  afterAll(async () => app?.close());

  it("the request's Host names the site; a malformed Host falls back to localhost; open sign-up says so", async () => {
    const res = await get(app, "/llms.txt", { host: "localhost:5180" });
    expect(res.body).toContain("`POST http://localhost:5180/mcp`");
    expect(res.body).toContain("Anyone can make an account right now.");
    expect(res.body).not.toContain("invite-only");
    const odd = await get(app, "/robots.txt", { host: "evil.example/<script>" });
    expect(odd.statusCode).toBe(200);
    expect(odd.body).toContain("Sitemap: http://localhost/sitemap.xml");
    expect(odd.body).not.toContain("<script>");
  });
});

describe("with the database: an agent's key on a discovery document, and the live MCP server agreeing with its card", () => {
  let app: App;
  let close: () => Promise<void>;
  let agent: CreatedAgentKey;
  beforeAll(async () => {
    const t = await testDb();
    close = t.close;
    app = buildApp({ db: t.db, badKeyLimiter: new LoginLimiter(100_000), publicOrigin: ORIGIN });
    await app.ready();
    const owner = await person(app);
    const made = await owner.req("POST", "agents", { name: "Card Reader" });
    expect(made.statusCode, made.body).toBe(201);
    agent = made.json() as CreatedAgentKey;
  }, 60_000); // a fresh PGlite, its migrations and a signup: past the default 10 s when the box is busy (seen in a full run)
  afterAll(async () => {
    await app?.close();
    await close?.();
  });

  it("a key sent along (Authorization or x-api-key) still gets the documents, not 403", async () => {
    for (const path of ["/mcp/server-card", "/llms.txt", "/.well-known/api-catalog"]) {
      const res = await get(app, path, { authorization: `Bearer ${agent.key}` });
      expect(res.statusCode, `${path} ${res.body}`).toBe(200);
      expect((await get(app, path, { "x-api-key": agent.key })).statusCode, path).toBe(200);
    }
  });

  it("serverInfo from a real initialize matches the card's name and version; the protocol version it answers is on the card", async () => {
    const card = (await get(app, "/mcp/server-card")).json();
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${agent.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
    });
    expect(res.statusCode, res.body).toBe(200);
    const result = res.json().result;
    expect(card.name.endsWith(`/${result.serverInfo.name}`)).toBe(true);
    expect(result.serverInfo.version).toBe(card.version);
    expect(card.remotes[0].supportedProtocolVersions).toContain(result.protocolVersion);
  });
});
