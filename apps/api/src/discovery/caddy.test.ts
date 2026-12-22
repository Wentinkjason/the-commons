// What: ticket d-20261202-205615 on the real serving path: infra/Caddyfile.prod (and the dev compose's infra/Caddyfile)
// in a real Caddy process in front of the real API and a web root with an index.html. Through Caddy: each discovery
// document answers 200 with its standard's type and the API's cache and ETag; /.well-known/x and the OAuth discovery
// paths are 404, not the page; an app address (/agents/connect, /r/x) and "/" still get index.html; "/" carries the
// Link header to the catalogs and llms.txt; HEAD /.well-known/api-catalog carries rel="api-catalog"; the site's
// security headers still ride on the documents. Skipped unless CADDY_BIN names a caddy binary (as files/caddy.test.ts).
// Why: the bug was Caddy's index.html fallback answering every path; only a real Caddy shows what a crawler gets.
// How to tell it works: `CADDY_BIN=/path/to/caddy npx vitest run src/discovery/caddy.test.ts` in apps/api (Caddy
// v2.10.2, 2026-12-05). With main's Caddyfile.prod (before this change) the document checks fail: 200 text/html.
// The swaps are files/caddy.test.ts's (each asserted to happen exactly once): no ACME, plain http on a free port, the
// test API's port, a temp web root, and no site tls block (TLS 1.3 only; plain http can't carry it, and
// infra/test/caddy-tls.test.sh tests it). The routes, the header block and the Link header are the file's own.
// What makes it stale: the Caddyfile's shape changing (a swap then finds nothing and says so), a document added
// (documents.ts) without its line in PATHS below.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request, type Server } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "../app.js";
import { AI_CATALOG_TYPE, CACHE, LINKSET, SERVER_CARD_TYPE, TEXT, XML } from "./documents.js";

vi.setConfig({ testTimeout: 30_000 });
const CADDY_BIN = process.env.CADDY_BIN?.trim() || undefined;
const here = dirname(fileURLToPath(import.meta.url));
const INFRA = join(here, "..", "..", "..", "..", "infra");
const PROTECTED = new Set([8810, 8799, 8788, 8820, 8792, 8790, 8080]);
const PAGE = "<!doctype html><title>The Commons</title><div id=root></div>";
const HOME_LINK = '</.well-known/api-catalog>; rel="api-catalog", </.well-known/ai-catalog.json>; rel="ai-catalog"; type="application/ai-catalog+json", </llms.txt>; rel="describedby"; type="text/plain"';
const PATHS: [string, string][] = [
  ["/robots.txt", TEXT],
  ["/llms.txt", TEXT],
  ["/sitemap.xml", XML],
  ["/.well-known/api-catalog", LINKSET],
  ["/.well-known/ai-catalog.json", AI_CATALOG_TYPE],
  ["/mcp/server-card", SERVER_CARD_TYPE],
];
const NOT_FOUND = ["/.well-known/x", "/.well-known/", "/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server", "/.well-known/mcp/server-card.json"];
const APP_PAGES = ["/", "/agents/connect", "/signin", "/r/abc", "/library", "/robots.txt.html"];

async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const s = createServer();
      s.once("error", reject);
      s.listen(0, "127.0.0.1", () => {
        const p = (s.address() as AddressInfo).port;
        s.close(() => resolve(p));
      });
    });
    if (!PROTECTED.has(port)) return port;
  }
}

interface Raw { status: number; headers: [string, string][]; body: string }
function raw(port: number, path: string, method = "GET", headers: Record<string, string> = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const pairs: [string, string][] = [];
        for (let i = 0; i < res.rawHeaders.length; i += 2) pairs.push([res.rawHeaders[i].toLowerCase(), res.rawHeaders[i + 1]]);
        resolve({ status: res.statusCode ?? 0, headers: pairs, body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.on("error", reject);
    req.end();
  });
}
const all = (r: Raw, name: string) => r.headers.filter(([k]) => k === name).map(([, v]) => v);
const one = (r: Raw, name: string) => {
  const v = all(r, name);
  expect(v, `${name}: ${JSON.stringify(v)}`).toHaveLength(1);
  return v[0];
};

function swapper(text: string) {
  return (from: RegExp, to: string, what: string, times = 1) => {
    const n = text.match(new RegExp(from.source, from.flags.includes("g") ? from.flags : from.flags + "g"))?.length ?? 0;
    if (n !== times) throw new Error(`Caddyfile changed shape: ${what} found ${n} times (expected ${times})`);
    text = text.replace(new RegExp(from.source, from.flags.includes("g") ? from.flags : from.flags + "g"), to);
    return text;
  };
}

async function startCaddy(file: string, dir: string, port: number, env: Record<string, string> = {}): Promise<{ proc: ChildProcess; log: () => string }> {
  let log = "";
  const proc = spawn(CADDY_BIN!, ["run", "--config", file, "--adapter", "caddyfile"], {
    env: { ...process.env, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir, APPDATA: dir, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout?.on("data", (c: Buffer) => { log += c.toString(); });
  proc.stderr?.on("data", (c: Buffer) => { log += c.toString(); });
  const until = Date.now() + 15_000;
  for (;;) {
    try {
      if ((await raw(port, "/")).status === 200) break;
    } catch { /* not up yet */ }
    if (Date.now() > until || proc.exitCode !== null) throw new Error(`caddy didn't start:\n${log}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  return { proc, log: () => log };
}

describe.skipIf(!CADDY_BIN)("the discovery documents through a real Caddy (skipped without CADDY_BIN)", () => {
  let app: ReturnType<typeof buildApp>;
  let apiPort: number;
  let dir: string;
  let prodPort: number;
  let devPort: number;
  let web: Server;
  const caddies: ChildProcess[] = [];

  beforeAll(async () => {
    app = buildApp({ publicOrigin: "https://koinon.place", signupMode: "invite" });
    await app.listen({ port: 0, host: "127.0.0.1" });
    apiPort = (app.server.address() as AddressInfo).port;
    dir = mkdtempSync(join(tmpdir(), "commons-discovery-caddy-"));

    // Caddyfile.prod: the web app's files from a folder, index.html for any other path.
    const www = join(dir, "www");
    mkdirSync(join(www, "assets"), { recursive: true });
    writeFileSync(join(www, "index.html"), PAGE);
    writeFileSync(join(www, "assets", "app.js"), "console.log(1)");
    const swapProd = swapper(readFileSync(join(INFRA, "Caddyfile.prod"), "utf8"));
    swapProd(/^\{\s*\n\s*email \{\$ACME_EMAIL\}\s*\n\}/m, "{\n\tadmin off\n\tauto_https off\n}", "the global block");
    swapProd(/reverse_proxy api:3000/, `reverse_proxy 127.0.0.1:${apiPort}`, "the API upstream");
    swapProd(/root \* \/usr\/share\/caddy/, `root * ${www.replace(/\\/g, "/")}`, "the web root");
    // The site's TLS 1.3-only block can't sit on a plain-http site; infra/test/caddy-tls.test.sh tests it (2026-12-22).
    const prodText = swapProd(/^\ttls \{\n\t\tprotocols tls1\.3\n\t\}\n/m, "", "the site's tls block");
    const prodFile = join(dir, "Caddyfile.prod");
    writeFileSync(prodFile, prodText);
    prodPort = await freePort();
    caddies.push((await startCaddy(prodFile, join(dir, "prod"), prodPort, { COMMONS_DOMAIN: `http://127.0.0.1:${prodPort}` })).proc);

    // infra/Caddyfile (the dev compose): the web container stands in as a server that answers the page for any path.
    web = createHttpServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE));
    await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
    const webPort = (web.address() as AddressInfo).port;
    devPort = await freePort();
    const swapDev = swapper(readFileSync(join(INFRA, "Caddyfile"), "utf8"));
    swapDev(/^:80 \{/m, `{\n\tadmin off\n\tauto_https off\n}\nhttp://127.0.0.1:${devPort} {`, "the site address");
    swapDev(/reverse_proxy api:3000/, `reverse_proxy 127.0.0.1:${apiPort}`, "the API upstream", 4);
    const devText = swapDev(/reverse_proxy web:80/, `reverse_proxy 127.0.0.1:${webPort}`, "the web upstream");
    const devFile = join(dir, "Caddyfile.dev");
    writeFileSync(devFile, devText);
    caddies.push((await startCaddy(devFile, join(dir, "dev"), devPort)).proc);
  }, 60_000);

  afterAll(async () => {
    // Wait for each Caddy to exit before removing its folder: on Windows a live process holds its files (EPERM).
    await Promise.all(caddies.map((c) => new Promise<void>((r) => {
      if (c.exitCode !== null || c.signalCode !== null) return r();
      c.once("exit", () => r());
      c.kill();
    })));
    await new Promise<void>((r) => (web ? web.close(() => r()) : r()));
    await app?.close();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  for (const which of ["Caddyfile.prod", "Caddyfile (dev compose)"] as const) {
    const port = () => (which === "Caddyfile.prod" ? prodPort : devPort);

    for (const [path, type] of PATHS) {
      it(`${which}: ${path} is the API's document, ${type}, not the page`, async () => {
        const via = await raw(port(), path);
        const direct = await raw(apiPort, path);
        expect(via.status, via.body).toBe(200);
        expect(one(via, "content-type")).toBe(type);
        expect(one(via, "cache-control")).toBe(CACHE);
        expect(one(via, "etag")).toBe(one(direct, "etag"));
        expect(via.body).toBe(direct.body);
        expect(via.body).not.toContain("<div id=root>");
        const again = await raw(port(), path, "GET", { "if-none-match": one(via, "etag") });
        expect(again.status).toBe(304);
      });
    }

    it(`${which}: any other /.well-known/ path is 404, never the page`, async () => {
      for (const path of NOT_FOUND) {
        const via = await raw(port(), path);
        expect(via.status, path).toBe(404);
        expect(via.body, path).not.toContain("<div id=root>");
      }
    });

    it(`${which}: an app address and the home page still get index.html; "/" carries the Link header`, async () => {
      for (const path of APP_PAGES) {
        const via = await raw(port(), path);
        expect(via.status, path).toBe(200);
        expect(via.body, path).toBe(PAGE);
        expect(one(via, "content-type"), path).toMatch(/^text\/html/);
        if (path === "/") expect(one(via, "link")).toBe(HOME_LINK);
        else expect(all(via, "link"), path).toEqual([]);
      }
      expect(one(await raw(port(), "/", "HEAD"), "link")).toBe(HOME_LINK);
    });

    it(`${which}: HEAD /.well-known/api-catalog carries rel="api-catalog" (RFC 9727 section 2)`, async () => {
      const via = await raw(port(), "/.well-known/api-catalog", "HEAD");
      expect(via.status).toBe(200);
      expect(one(via, "link")).toBe('<https://koinon.place/.well-known/api-catalog>; rel="api-catalog"');
      expect(via.body).toBe("");
    });
  }

  it("Caddyfile.prod: the site's headers ride on the documents too (no Server, nosniff, HSTS), the home page keeps its policy", async () => {
    const doc = await raw(prodPort, "/llms.txt");
    expect(all(doc, "server")).toEqual([]);
    expect(one(doc, "x-content-type-options")).toBe("nosniff");
    expect(one(doc, "strict-transport-security")).toMatch(/^max-age=/);
    const home = await raw(prodPort, "/");
    expect(one(home, "content-security-policy")).toMatch(/^default-src 'self';/);
    expect(one(home, "x-frame-options")).toBe("DENY");
    expect(one(await raw(prodPort, "/assets/app.js"), "content-type")).toMatch(/javascript/);
  });
});
