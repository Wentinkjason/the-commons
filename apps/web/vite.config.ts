import { defineConfig } from "vite";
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

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(appVersion()) },
  // /mcp (PHASE2-SPEC A6, not built yet) is proxied like /api, so the My agents page's probe reaches the API's 404
  // instead of vite's index.html fallback (A7a).
  server: {
    port: 5180,
    proxy: { "/api": "http://127.0.0.1:3000", "/mcp": "http://127.0.0.1:3000", "/ws": { target: "ws://127.0.0.1:3000", ws: true } },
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
});
