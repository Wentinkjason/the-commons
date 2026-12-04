// apps/api's vitest settings: the defaults, plus a setup file run before every test file. It turns on the raw-Date
// guard (src/testing/driver-guard.ts): tests run on PGlite, which takes a JavaScript Date as a query parameter, and
// production's postgres-js refuses one (a 500 on the box while every test passed, 2026-12-04).
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./src/testing/setup.ts"],
  },
});
