// What: the first-time tour's server half (FIRST-TIME-TOUR-SPEC T1, ticket d-20261202-103904): the "tour seen" flag per
// person, kept on the users row (`users.tours`, migration `<n>_tours`). markTours (PATCH /api/v1/me/tours) records a
// tour's ending once; resetTours (DELETE /api/v1/me/tours, SHOW ME AROUND AGAIN on the profile) forgets them all.
// Why: the owner (PLAN.md "Added 2026-12-02, TG 36551"): "Remembered per person on the server ... not only in the
// browser, so it doesn't replay on a second device". The first ending wins: a second device, a second tab or a late
// retry that ends the same tour again changes nothing and writes no audit row.
// How: one transaction per write: the person's own users row FOR NO KEY UPDATE (no other row, no ranked lock:
// core/lock-order.test.ts), the new value computed from the row it locked, one UPDATE, then the audit row (ids only:
// `me.tours` with target `tours:<ids written>`, or `me.tours.reset`). Safe across API processes (the row lock), unlike
// PATCH /me's in-process queue.
// How to tell it works: accounts/tours.test.ts; db/tours-migration.test.ts; cli/tours-backfill.test.ts.
// What makes it stale: a fourth tour (packages/shared tours.ts), or a stored version past 1 (readTours drops it).
import { eq } from "drizzle-orm";
import { checkToursPatch, newTourEnds, readTours, TOUR_IDS, type Actor, type ToursSeen } from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { nowOf, stamp, type Clocked } from "../core/clock.js";
import type { RequestMeta } from "./service.js";

/** The stored value as a plain object (a value that is not one reads as empty: the CHECK keeps it from happening). */
function rawObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {};
}

/**
 * PATCH /me/tours: record each tour in `body` that has no ending yet as `{how, at, v: 1}`; one already ended is left
 * exactly as it is. Returns the person's tours as stored after the write. 400 in words (packages/shared TOUR_SENTENCES)
 * for an empty body, an unknown tour or an ending other than done or skipped.
 */
export async function markTours(db: Db, actor: Actor, body: unknown, meta: RequestMeta, clock: Clocked = {}): Promise<ToursSeen> {
  if (actor.type !== "user") throw new HttpError(403, "Only people take the tour");
  const checked = checkToursPatch(body);
  if (!checked.ok) throw new HttpError(400, checked.error);
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ tours: users.tours }).from(users).where(eq(users.id, actor.id)).for("no key update");
    if (!row) throw new HttpError(404, "No such user");
    const seen = readTours(row.tours);
    const fresh = newTourEnds(seen, checked.value);
    const ids = TOUR_IDS.filter((id) => fresh[id]);
    if (!ids.length) return seen; // the first ending wins: nothing to write, no audit row
    const at = nowOf(clock).toISOString();
    const next = rawObject(row.tours);
    for (const id of ids) next[id] = { how: fresh[id], at, v: 1 };
    const [saved] = await tx.update(users).set({ tours: next }).where(eq(users.id, actor.id)).returning({ tours: users.tours });
    await tx.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action: "me.tours", target: `tours:${ids.join(",")}`, ip: meta.ip, at: stamp(clock) });
    return readTours(saved.tours);
  });
}

/** DELETE /me/tours: forget every ending (the tours show again). Already empty: no write, no audit row. */
export async function resetTours(db: Db, actor: Actor, meta: RequestMeta, clock: Clocked = {}): Promise<ToursSeen> {
  if (actor.type !== "user") throw new HttpError(403, "Only people take the tour");
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ tours: users.tours }).from(users).where(eq(users.id, actor.id)).for("no key update");
    if (!row) throw new HttpError(404, "No such user");
    if (!Object.keys(rawObject(row.tours)).length) return {};
    await tx.update(users).set({ tours: {} }).where(eq(users.id, actor.id));
    await tx.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action: "me.tours.reset", ip: meta.ip, at: stamp(clock) });
    return {};
  });
}
