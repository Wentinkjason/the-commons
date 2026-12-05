// What: ticket d-20261202-205615 in dev: vite's proxy (vite.config.ts API_PROXY, also `vite preview`'s) sends every
// discovery path to the API, so `npm run dev` answers robots.txt, llms.txt, the sitemap, /.well-known/* and the MCP
// Server Card the way Caddy does on the box, never with index.html; and nothing in public/ (which Vite copies into the
// build) shadows them with a static file.
// Why: the web app's index.html fallback answered every one of these 200 text/html.
// How to tell it works: `npx vitest run src/discovery-proxy.test.ts` in apps/web.
// What makes it stale: a discovery path added to @commons/shared without a proxy key here.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DISCOVERY_FILES, MCP_SERVER_CARD_PATH, WELL_KNOWN_PREFIX } from "@commons/shared";
import { API_PROXY } from "../vite.config";

/** Vite's rule for a plain key: the request path starts with it. */
const proxied = (path: string) => Object.keys(API_PROXY).some((k) => path.startsWith(k));

describe("vite's proxy and the discovery paths", () => {
  it("every discovery path, and anything under /.well-known/, goes to the API", () => {
    for (const p of [...DISCOVERY_FILES, MCP_SERVER_CARD_PATH, `${WELL_KNOWN_PREFIX}api-catalog`, `${WELL_KNOWN_PREFIX}ai-catalog.json`, `${WELL_KNOWN_PREFIX}x`]) {
      expect(proxied(p), p).toBe(true);
    }
  });

  it("the app's own pages stay with vite (index.html)", () => {
    for (const p of ["/", "/agents/connect", "/signin", "/r/abc", "/library", "/agents"]) expect(proxied(p), p).toBe(false);
  });

  it("public/ holds no file at a discovery path (it would be built into dist and could shadow the API's answer)", () => {
    const pub = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
    for (const p of [...DISCOVERY_FILES, "/.well-known"]) expect(existsSync(join(pub, p)), p).toBe(false);
  });
});
