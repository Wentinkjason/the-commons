import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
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
