// vite.lab.config.ts: a second copy of the web app that talks to the THROWAWAY test-crew API, not the real one.
// WHY: Jason, 2026-12-01 (TG 36436): "will I be able to see them running around the little demo... watch the
//   subagents chatting with each other and testing edge cases." The test crew works on its own API (default
//   127.0.0.1:3111, seeded by tools/testlab-fixture.mjs); this serves the same UI against it on port 5181.
// WORKS WHEN: `npx vite --mode real --config vite.lab.config.ts` (from apps/web) serves http://localhost:5181 and
//   signing in as the lab host shows the Lobby room with the testers' messages arriving live.
// STALE WHEN: vite.config.ts changes its plugins or proxy paths (mirror them here), or the lab API moves (LAB_API_PORT).
import { defineConfig, mergeConfig } from "vite";
import base from "./vite.config";

const apiPort = process.env.LAB_API_PORT ?? "3111";
// vite.config.ts is a function of the mode since M23 (outside review 2026-12-02: the mock is opt-in), so it is called here.
export default defineConfig((env) => mergeConfig(
  base(env),
  {
    server: {
      port: 5181,
      strictPort: true,
      proxy: {
        "/api": `http://127.0.0.1:${apiPort}`,
        "/mcp": `http://127.0.0.1:${apiPort}`, // A7a: mirrors vite.config.ts
        "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true },
      },
    },
  },
));
