// What: what `import { mockApi } from "./mock"` in client.ts resolves to when the in-browser mock is off (outside review
// 2026-12-02, M23). vite.config.ts's commons-mock-off plugin swaps it in, so not one line of mock.ts (its seeded people,
// its "any email and a 10-character password signs in as a site admin", its top-level side effects) is in such a build.
// Why: a plain `npm run build` shipped the mock as the API (VITE_MOCK unset meant mock on), and even VITE_MOCK=0 builds
// bundled and ran mock.ts because client.ts imports it statically.
// How to tell it works: `npm run build -w apps/web`, then no file in apps/web/dist/assets holds "bad_credentials"
// (mock.ts's sign-in refusal); src/api/mock-off.test.ts builds both ways and checks.
// What makes it stale: client.ts importing the mock under another name or path (the plugin matches "./mock" from
// src/api/client.ts only), or another module importing mock.ts directly.
import type { CommonsApi } from "./client";

/** Never read: client.ts picks httpApi whenever VITE_MOCK isn't "1", which is the only way this module is in a build. */
export const mockApi = null as unknown as CommonsApi;
