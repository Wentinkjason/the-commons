// Test helper: the people's write limits of owner decision 2026-12-04 item 9 (core/limits.ts PERSON_BUCKETS) raised out
// of the way, for a test app whose point is something else and which posts, reacts, makes rooms, invites or DMs faster
// than a person may (chat.test.ts pages 70 posts by one person in one room; library/twins.test.ts makes 100 rooms).
// Pass as BuildAppOptions.limits (merge with a test's own overrides). core/person-limits.test.ts tests the real numbers.
// Test-only (excluded from the tsc build with the rest of src/testing).
import { PERSON_BUCKETS } from "../core/limits.js";

export const PEOPLE_UNLIMITED: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries(Object.values(PERSON_BUCKETS).map((name) => [name, 1_000_000])),
);
