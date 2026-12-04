// What: outside review 2026-12-02, M23. The in-browser mock is opt-in (VITE_MOCK=1, and only outside production mode),
// and a production build holds no mock code: vite.config.ts's mockIsOn and mockOffPlugin, then one real production build
// (with VITE_MOCK=1 in the environment, as vitest sets it) whose chunks are read for mock.ts's own strings.
// Why: `npm run build` with no VITE_MOCK shipped the mock as the API (any email and a 10-character password signed in as
// a site admin over fake data), and VITE_MOCK=0 builds still bundled and ran mock.ts (client.ts imports it statically).
// How to tell it works: `npm test -w apps/web -- mock-off` (about 10 s for the build). Before M23 the build held
// "bad_credentials" and "Builder. Maintenance supervisor by day." (mock.ts) in its main chunk.
// What makes it stale: mock.ts dropping those strings (pick two others only mock.ts has), client.ts importing the mock
// under another specifier.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { build } from "vite";
import { MOCK_OFF_MODULE, mockIsOn, mockOffPlugin } from "../../vite.config";

const webDir = fileURLToPath(new URL("../..", import.meta.url));
const out = mkdtempSync(join(tmpdir(), "commons-mock-off-"));
afterAll(() => { try { rmSync(out, { recursive: true, force: true }); } catch { /* a reader may hold a file briefly */ } });

const MOCK_ONLY = ["bad_credentials", "Builder. Maintenance supervisor by day."];
const CLIENT = join(webDir, "src", "api", "client.ts");

describe("M23: the mock is opt-in and never in a production build", () => {
  it("on only for VITE_MOCK=1, and never in production mode (said, not silent)", () => {
    const warned: string[] = [];
    const w = (m: string) => warned.push(m);
    expect(mockIsOn("development", "1", w)).toBe(true);
    expect(mockIsOn("mock", "1", w)).toBe(true);
    expect(mockIsOn("test", "1", w)).toBe(true);
    expect(mockIsOn("development", undefined, w)).toBe(false);
    expect(mockIsOn("real", "0", w)).toBe(false);
    expect(mockIsOn("production", undefined, w)).toBe(false);
    expect(mockIsOn("production", "0", w)).toBe(false);
    expect(warned).toEqual([]);
    expect(mockIsOn("production", "1", w)).toBe(false);
    expect(warned).toHaveLength(1);
  });

  it("with the mock off, client.ts's ./mock is mock-off.ts; nothing else is touched", () => {
    const off = mockOffPlugin(false).resolveId as (s: string, i?: string) => string | null;
    const on = mockOffPlugin(true).resolveId as (s: string, i?: string) => string | null;
    expect(off("./mock", CLIENT)).toBe(MOCK_OFF_MODULE);
    expect(off("./mock", CLIENT.replace(/\\/g, "/"))).toBe(MOCK_OFF_MODULE);
    expect(off("./mock", join(webDir, "src", "api", "mock-files.ts"))).toBeNull();
    expect(off("./mock-docs", CLIENT)).toBeNull();
    expect(on("./mock", CLIENT)).toBeNull();
  });

  it("a production build (VITE_MOCK=1 in the environment) holds none of mock.ts", async () => {
    const env = { NODE_ENV: process.env.NODE_ENV, VITE_MOCK: process.env.VITE_MOCK };
    process.env.NODE_ENV = "production";
    process.env.VITE_MOCK = "1";
    try {
      await build({ root: webDir, mode: "production", logLevel: "silent", build: { outDir: out, emptyOutDir: true } });
    } finally {
      process.env.NODE_ENV = env.NODE_ENV;
      if (env.VITE_MOCK === undefined) delete process.env.VITE_MOCK; else process.env.VITE_MOCK = env.VITE_MOCK;
    }
    const assets = join(out, "assets");
    const js = readdirSync(assets).filter((f) => f.endsWith(".js"));
    expect(js.length).toBeGreaterThan(0);
    for (const f of js) {
      const text = readFileSync(join(assets, f), "utf8");
      for (const s of MOCK_ONLY) expect(text.includes(s), `${f} holds ${JSON.stringify(s)}`).toBe(false);
    }
  }, 120_000);
});
