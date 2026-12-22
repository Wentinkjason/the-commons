// What: UPLOADS-SPEC F1h's Caddy change, run for real: infra/Caddyfile.prod's header block and API proxy in a real Caddy
// process in front of the real API (an uploaded picture, a real socket). A picture's answer through Caddy carries
// exactly one Content-Security-Policy, the API's `sandbox` one, exactly one `Referrer-Policy: no-referrer`, the rest of
// the file header set, no Server header, no compression, and the same bytes and ETag as straight from the API; the web
// app's own page keeps the site's policy and referrer default. Skipped unless CADDY_BIN names a caddy binary (gate step
// 1 checks the same on the box with infra/files-headers-check.sh).
// Why: the header block deletes a field (-Server), so Caddy applies it to the finished response, and its plain
// `Content-Security-Policy` set replaced the API's sandbox policy on every picture (the spec's finding). Only a real
// Caddy shows what the browser will get.
// How to tell it works: `CADDY_BIN=/path/to/caddy npx vitest run src/files/caddy.test.ts` in apps/api (Caddy v2.10.2,
// 2026-12-04: passes; with main's Caddyfile.prod, before the `?`, the CSP assertion fails: the site policy came back).
// The test edits only what can't run off the box, each asserted to happen exactly once: the global block (no ACME
// email, no admin endpoint, no automatic HTTPS), the site address (plain http on a free port), the upstream (the test
// API's port), the web root (a temp folder) and the site's tls block (TLS 1.3 only, which plain http can't carry;
// infra/test/caddy-tls.test.sh tests it). The header block and the routes are the file's own.
// What makes it stale: the Caddyfile's shape changing (a replacement then finds nothing and the test says so), the file
// header set (files/serve.ts FILE_HEADERS).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import { testDb } from "../testing/db.js";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js";
import { person, roomWith } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { FILE_HEADERS } from "./serve.js";

vi.setConfig({ testTimeout: 30_000 });
const CADDY_BIN = process.env.CADDY_BIN?.trim() || undefined;
const here = dirname(fileURLToPath(import.meta.url));
const CADDYFILE = join(here, "..", "..", "..", "..", "infra", "Caddyfile.prod");
const PNG = readFileSync(join(here, "fixtures", "chrome-canvas.png"));
const THUMB = readFileSync(join(here, "fixtures", "chrome-canvas.jpg"));
const HEADERS_CHECK = join(here, "..", "..", "..", "..", "infra", "files-headers-check.sh");
const HAS_BASH = spawnSync("bash", ["-c", "command -v curl"], { encoding: "utf8" }).status === 0;
const PROTECTED = new Set([8810, 8799, 8788, 8820, 8792, 8790, 8080]);

/** A free port the OS hands out, never one of the protected ones. */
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

interface Raw { status: number; headers: [string, string][]; body: Buffer }
function raw(port: number, path: string, method = "GET", headers: Record<string, string> = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const pairs: [string, string][] = [];
        for (let i = 0; i < res.rawHeaders.length; i += 2) pairs.push([res.rawHeaders[i].toLowerCase(), res.rawHeaders[i + 1]]);
        resolve({ status: res.statusCode ?? 0, headers: pairs, body: Buffer.concat(chunks) });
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

/** infra/Caddyfile.prod with the off-box parts swapped, each swap required to happen exactly once. */
function testCaddyfile(apiPort: number, www: string): string {
  let text = readFileSync(CADDYFILE, "utf8");
  const swap = (from: RegExp, to: string, what: string) => {
    const n = text.match(new RegExp(from.source, from.flags.includes("g") ? from.flags : from.flags + "g"))?.length ?? 0;
    if (n !== 1) throw new Error(`Caddyfile.prod changed shape: ${what} found ${n} times (expected 1)`);
    text = text.replace(from, to);
  };
  swap(/^\{\s*\n\s*email \{\$ACME_EMAIL\}\s*\n\}/m, "{\n\tadmin off\n\tauto_https off\n}", "the global block");
  swap(/reverse_proxy api:3000/, `reverse_proxy 127.0.0.1:${apiPort}`, "the API upstream");
  swap(/root \* \/usr\/share\/caddy/, `root * ${www.replace(/\\/g, "/")}`, "the web root");
  // 2026-12-22: the site's `tls { protocols tls1.3 }` block can't sit on a plain-http site (Caddy refuses to start).
  // TLS has its own real-Caddy test: infra/test/caddy-tls.test.sh.
  swap(/^\ttls \{\n\t\tprotocols tls1\.3\n\t\}\n/m, "", "the site's tls block");
  return text;
}

describe.skipIf(!CADDY_BIN)("Caddyfile.prod in front of the API (skipped without CADDY_BIN)", () => {
  let tf: TestFiles;
  let closeDb: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  let apiPort: number;
  let caddyPort: number;
  let caddy: ChildProcess | undefined;
  let dir: string;
  let caddyLog = "";
  let sid: string;
  let fileId: string;

  beforeAll(async () => {
    const t = await testDb();
    closeDb = t.close;
    tf = testFiles();
    app = buildApp({ db: t.db, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
    await app.listen({ port: 0, host: "127.0.0.1" });
    apiPort = (app.server.address() as AddressInfo).port;
    const p = await person(app);
    sid = p.sid;
    const roomId = await roomWith(p);
    fileId = (await uploadPicture(app, p, roomId, PNG, { thumb: THUMB })).id;

    dir = mkdtempSync(join(tmpdir(), "commons-caddy-"));
    const www = join(dir, "www");
    mkdirSync(www);
    writeFileSync(join(www, "index.html"), "<!doctype html><title>commons</title>");
    const file = join(dir, "Caddyfile");
    writeFileSync(file, testCaddyfile(apiPort, www));
    caddyPort = await freePort();
    caddy = spawn(CADDY_BIN!, ["run", "--config", file, "--adapter", "caddyfile"], {
      env: { ...process.env, COMMONS_DOMAIN: `http://127.0.0.1:${caddyPort}`, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir, APPDATA: dir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    caddy.stdout?.on("data", (c: Buffer) => { caddyLog += c.toString(); });
    caddy.stderr?.on("data", (c: Buffer) => { caddyLog += c.toString(); });
    const until = Date.now() + 15_000;
    for (;;) {
      try {
        if ((await raw(caddyPort, "/")).status === 200) break;
      } catch { /* not up yet */ }
      if (Date.now() > until || caddy.exitCode !== null) throw new Error(`caddy didn't start:\n${caddyLog}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }, 60_000);

  afterAll(async () => {
    caddy?.kill();
    await app?.close();
    await tf?.close();
    await closeDb?.();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const cookie = () => ({ cookie: `${SESSION_COOKIE}=${sid}`, "accept-encoding": "gzip, zstd" });

  for (const [which, type] of [["content", "image/png"], ["thumb", "image/jpeg"]] as const) {
    it(`a picture's ${which} through Caddy keeps the API's file header set, once each`, async () => {
      const path = `/api/v1/files/${fileId}/${which}`;
      const direct = await raw(apiPort, path, "GET", cookie());
      const via = await raw(caddyPort, path, "GET", cookie());
      expect(direct.status).toBe(200);
      expect(via.status).toBe(200);
      expect(one(via, "content-security-policy")).toBe(FILE_HEADERS["content-security-policy"]);
      expect(one(via, "content-security-policy")).toContain("sandbox");
      expect(one(via, "referrer-policy")).toBe("no-referrer");
      expect(one(via, "x-content-type-options")).toBe("nosniff");
      expect(one(via, "cross-origin-resource-policy")).toBe("same-origin");
      expect(one(via, "cross-origin-opener-policy")).toBe("same-origin");
      expect(one(via, "cache-control")).toBe("private, no-cache");
      expect(one(via, "content-type")).toBe(type);
      expect(one(via, "etag")).toBe(one(direct, "etag"));
      expect(all(via, "server")).toEqual([]);
      expect(all(via, "content-encoding")).toEqual([]);
      expect(via.body.equals(direct.body)).toBe(true);
    });
  }

  it("HEAD of a picture through Caddy: the same single policy, no body", async () => {
    const via = await raw(caddyPort, `/api/v1/files/${fileId}/content`, "HEAD", cookie());
    expect(via.status).toBe(200);
    expect(one(via, "content-security-policy")).toBe(FILE_HEADERS["content-security-policy"]);
    expect(one(via, "referrer-policy")).toBe("no-referrer");
    expect(via.body.length).toBe(0);
  });

  it("?download=1 through Caddy is an attachment under the same policy", async () => {
    const via = await raw(caddyPort, `/api/v1/files/${fileId}/content?download=1`, "GET", cookie());
    expect(via.status).toBe(200);
    expect(one(via, "content-disposition")).toMatch(/^attachment; filename="picture-[0-9a-f]{8}\.png"$/);
    expect(one(via, "content-security-policy")).toBe(FILE_HEADERS["content-security-policy"]);
  });

  it("the web app's page keeps the site policy and referrer default, once each", async () => {
    const via = await raw(caddyPort, "/");
    expect(via.status).toBe(200);
    expect(one(via, "content-security-policy")).toMatch(/^default-src 'self'; script-src 'self';/);
    expect(one(via, "referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(one(via, "x-frame-options")).toBe("DENY");
    expect(all(via, "server")).toEqual([]);
  });

  it.skipIf(!HAS_BASH)("infra/files-headers-check.sh (gate step 1) passes through Caddy, and fails against the bare web page", async () => {
    // Async, not spawnSync: the API under test lives in this process and must keep answering while the script runs.
    const run = (urls: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn("bash", [HEADERS_CHECK, ...urls], { env: { ...process.env, COMMONS_SESSION: sid } });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c: Buffer) => { stdout += c.toString(); });
      child.stderr.on("data", (c: Buffer) => { stderr += c.toString(); });
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
    const base = `http://127.0.0.1:${caddyPort}/api/v1/files/${fileId}`;
    const good = await run([`${base}/thumb`, `${base}/content`]);
    expect(good.stdout, good.stderr).toMatch(/headers ok\s*$/);
    expect(good.status).toBe(0);
    expect(good.stdout).not.toContain(sid);
    const page = await run([`http://127.0.0.1:${caddyPort}/`]);
    expect(page.status).toBe(1);
    expect(page.stdout).toMatch(/FAIL {2}Content-Security-Policy: /);
  }, 150_000); // a shell script of many small processes: about 3 s a request under Git Bash on Windows

  it("a signed-out picture request through Caddy is the API's 401, with no file header", async () => {
    const via = await raw(caddyPort, `/api/v1/files/${fileId}/content`);
    expect(via.status).toBe(401);
    expect(all(via, "etag")).toEqual([]);
    expect(all(via, "content-disposition")).toEqual([]);
    expect(one(via, "content-security-policy")).not.toContain("sandbox");
  });
});
