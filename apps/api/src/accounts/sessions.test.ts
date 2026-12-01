// 30-day sliding session (PHASE1-SPEC S1): use extends it, idleness past 30 days ends it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { sessions, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { createSession, resolveSession, SESSION_TTL_MS } from "./sessions.js";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => close?.());

const DAY = 24 * 60 * 60 * 1000;

describe("sessions", () => {
  it("slides on use and expires after 30 idle days", async () => {
    const [u] = await db
      .insert(users)
      .values({ email: "slide@example.com", passwordHash: "x", displayName: "Slide" })
      .returning();
    const t0 = new Date("2026-12-01T00:00:00Z");
    const s = await createSession(db, u.id, t0);

    // same day: valid, no write
    const early = await resolveSession(db, s.id, new Date(t0.getTime() + 60_000));
    expect(early?.slid).toBe(false);

    // day 20: valid and pushed out to day 50
    const t20 = new Date(t0.getTime() + 20 * DAY);
    const mid = await resolveSession(db, s.id, t20);
    expect(mid?.slid).toBe(true);
    expect(mid?.expiresAt.getTime()).toBe(t20.getTime() + SESSION_TTL_MS);

    // day 49: alive only because of the slide (and slides again, to day 79); day 80: 31 idle days, dead + row gone
    expect(await resolveSession(db, s.id, new Date(t0.getTime() + 49 * DAY))).not.toBeNull();
    expect(await resolveSession(db, s.id, new Date(t0.getTime() + 80 * DAY))).toBeNull();
    expect(await db.select().from(sessions).where(eq(sessions.id, s.id))).toHaveLength(0);
  });
});
