import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Closed beta gate (2026-12-02): the version a "Something wrong?" report carries (admin/beta-state.ts APP_VERSION).
// COMMONS_VERSION when set (the deploy passes it as a build arg), else this checkout's short commit, else "dev".
function appVersion(): string {
  if (process.env.COMMONS_VERSION) return process.env.COMMONS_VERSION;
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || "dev";
  } catch {
    return "dev";
  }
}

/**
 * Grok walk fix 4 (2026-12-06): /version.json, {"version": appVersion()}, written into the bundle and answered by the
 * dev server, so an open tab can tell the site now serves a newer bundle (src/home/new-version.tsx). The production
 * Caddy serves it as a plain file from the image, like the bundle itself.
 */
export function versionFilePlugin(version: string): Plugin {
  const source = JSON.stringify({ version });
  return {
    name: "commons-version-file",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] !== "/version.json") return next();
        res.setHeader("content-type", "application/json");
        res.setHeader("cache-control", "no-store");
        res.end(source);
      });
    },
  };
}

// Outside review 2026-12-02, M23: the in-browser mock is opt-in. VITE_MOCK=1 turns it on, and only these modes carry it:
// development (`npm run dev`, .env.development), test (vitest, .env.test) and mock (`vite build --mode mock`, .env.mock,
// what the browser checks build for their mock-mode steps). A production-mode build (`npm run build`, the Dockerfile) has
// it off whatever the environment or .env files say (a VITE_MOCK=1 there is ignored with a warning; vitest itself puts
// VITE_MOCK=1 in the environment, and a test that builds for production must still get the real thing). With it off,
// client.ts's `./mock` import resolves to src/api/mock-off.ts, so no mock code is in the bundle (src/api/mock-off.test.ts
// builds and looks).
export const MOCK_OFF_MODULE = fileURLToPath(new URL("./src/api/mock-off.ts", import.meta.url));

export function mockIsOn(mode: string, value: string | undefined, warn: (m: string) => void = console.warn): boolean {
  if (value === "1" && mode === "production") {
    warn("VITE_MOCK=1 is ignored in a production build (the mock signs anyone in as a site admin): this bundle talks to the real API; build with --mode mock for a mock bundle");
    return false;
  }
  return value === "1";
}

/** client.ts's `import { mockApi } from "./mock"` becomes mock-off.ts while the mock is off. */
export function mockOffPlugin(on: boolean): Plugin {
  return {
    name: "commons-mock-off",
    enforce: "pre",
    resolveId(source, importer) {
      if (on || source !== "./mock" || !importer) return null;
      return /[\\/]src[\\/]api[\\/]client\.ts$/.test(importer) ? MOCK_OFF_MODULE : null;
    },
  };
}

/**
 * What the dev server and `vite preview` hand to the API (on 127.0.0.1:3000) instead of answering with index.html, the
 * same paths infra/Caddyfile.prod sends to the API. Ticket d-20261202-205615 added the discovery documents (robots.txt,
 * llms.txt, sitemap.xml and every /.well-known/ path; /mcp/server-card rides on /mcp); src/discovery-proxy.test.ts holds
 * this list to @commons/shared's discovery paths. Vite matches a key as a path prefix.
 */
export const API_PROXY: Record<string, string | { target: string; ws: boolean }> = {
  "/api": "http://127.0.0.1:3000",
  "/mcp": "http://127.0.0.1:3000",
  "/ws": { target: "ws://127.0.0.1:3000", ws: true },
  "/robots.txt": "http://127.0.0.1:3000",
  "/llms.txt": "http://127.0.0.1:3000",
  "/sitemap.xml": "http://127.0.0.1:3000",
  "/.well-known": "http://127.0.0.1:3000",
};

/**
 * DESIGN-TOOLS-SPEC D1 (2026-12-05): Mermaid's optional ELK layout (elkjs, EPL-2.0 OR GPL-3.0, 1.6 MB) is left out of
 * the bundle: its one import resolves to a stand-in that says the layout isn't drawn here (src/diagrams/elk-off.ts).
 */
export const ELK_OFF_MODULE = fileURLToPath(new URL("./src/diagrams/elk-off.ts", import.meta.url));

export default defineConfig(({ mode }) => {
  const mock = mockIsOn(mode, loadEnv(mode, fileURLToPath(new URL(".", import.meta.url)), "VITE_").VITE_MOCK);
  const version = appVersion();
  return {
    plugins: [react(), mockOffPlugin(mock), versionFilePlugin(version)],
    define: { __APP_VERSION__: JSON.stringify(version), "import.meta.env.VITE_MOCK": JSON.stringify(mock ? "1" : "0") },
    resolve: { alias: [{ find: /^elkjs\/lib\/elk\.bundled\.js$/, replacement: ELK_OFF_MODULE }] },
    // D1: the chart worker (src/diagrams/chart-worker.ts) is an ES module worker, so it may share chunks and import().
    worker: { format: "es" },
    // /mcp (PHASE2-SPEC A6, not built yet) is proxied like /api, so the My agents page's probe reaches the API's 404
    // instead of vite's index.html fallback (A7a). `vite preview` (the browser checks' production bundle) uses the same
    // proxy (Vite's preview.proxy defaults to server.proxy).
    server: {
      port: 5180,
      proxy: API_PROXY,
    },
    build: {
      rollupOptions: {
        // avatar.html: standalone avatar editor page (pixel avatars), kept off the app's routing.
        input: {
          main: fileURLToPath(new URL("./index.html", import.meta.url)),
          avatar: fileURLToPath(new URL("./avatar.html", import.meta.url)),
        },
      },
    },
  };
});
