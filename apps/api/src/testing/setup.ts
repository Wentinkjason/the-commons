// What: vitest's setup file for apps/api (vitest.config.ts setupFiles): runs before every test file.
// Why: the raw-Date guard (testing/driver-guard.ts) has to be on for every test, including the ones that build their
// own PGlite rather than call testDb(), or a raw Date passes in tests and answers 500 on the box.
// What makes it stale: production moving off postgres-js (then the guard has nothing to mirror).
import { installRawDateGuard } from "./driver-guard.js";

installRawDateGuard();
