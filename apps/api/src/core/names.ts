// What: the site-wide name rule (PHASE2-SPEC A1a "Names"): claim, hold and backfill rows in `name_keys`, one per
// person and per live agent, keyed by nameKey() from packages/shared.
// Why: "owned by Jason" must mean one Jason. A person and an agent (or two of either) can't share a display name,
// zero-width and case variants included, and a deleted agent's name is held 30 days so nobody steps into it at once.
// The key is the primary key, so a database race (signup vs agent create for one name) has exactly one winner.
// How to tell it works: agents/agents.test.ts ("zero-width variant 409", "signup racing an agent create", "a deleted
// name stays taken", "ensureNameKeys") and accounts tests stay green.
// What makes it stale: names stop being site-wide (PHASE2-SPEC open question 8), or people get deleted (then their row
// needs releasing or holding too). A nameKey() change is handled: ensureNameKeys re-keys stored rows first.
// Repair (review findings): claimName refuses a name with control or text-direction characters (400, shared
// nameCharsProblem), so signup, PATCH /me and agents all store only what they show; ensureNameKeys re-keys rows whose
// key an older nameKey() wrote (nameKey now drops variation selectors and other default-ignorables and reads Hangul
// fillers and the braille blank as spaces), test "ensureNameKeys re-keys rows stored under an older nameKey".
// Repair 2: nameKey drops a BOM inside a name now, and ensureNameKeys' re-key pass moves such stored keys. (Its agent
// name prefix rule was removed by "A3 mentions by id", below.)
// Repair 3: claimName's nameCharsProblem also refuses "@" (rule D) and every space but U+0020 (rule E); nameKey folds
// final sigma and reads U+1D159 and U+16FE4 as spaces, and ensureNameKeys' re-key pass moves stored keys that changed
// with it.
// A3 mentions by id (2026-12-02, PHASE2-SPEC): refuseOverlappingAgentName (repair 2's prefix rule, widened to both
// directions by repair 3's rule C) is removed. Typed "@name" text reaches people only and agents are mentioned by id,
// so an agent's name can't capture a mention; "Sam Bot" beside "Sam" is allowed again (test "agent names (rule 5)" in
// chat/scope.test.ts). What stays here is the one-name rule: one key per person or live agent, site-wide.
// Integration with main (2026-12-02, verifier finding): buildApp retries the backfill when the database is down at
// startup (so /health answers without it), and until it has succeeded once claimName answers 503 STARTING_UP
// (Retry-After: 5) for anything it would claim: a legacy person without a row yet can't lose their name in that window.
// The flag is the app context's `names` gate (NameGate), set only by startNameBackfill and read only here
// (core/name-gate.test.ts). Also: claimName locks every name_keys row it touches, FOR UPDATE in key order, before it
// changes any, so two renames onto each other's old names can't deadlock on Postgres (core/lock-order.test.ts).
import { and, asc, eq, inArray, isNull, ne, notExists, sql } from "drizzle-orm";
import { nameCharsProblem, nameKey, type Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, nameKeys, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { nowOf, stamp, type Clocked } from "./clock.js";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const NAME_TAKEN = "That name is taken";
export const NAME_INVISIBLE = "That name has no visible characters";
export const NAME_HOLD_DAYS = 30;
export const STARTING_UP = "Starting up, try again in a moment";
/** Seconds a 503 STARTING_UP asks the client to wait (Retry-After). */
export const STARTING_UP_RETRY_SEC = 5;

/**
 * Whether the startup backfill (ensureNameKeys) has succeeded once in this process. One per app, on its context
 * (`ctx.names`); only startNameBackfill sets it, only claimName reads it.
 */
export interface NameGate { ready: boolean }

/**
 * An always-open gate, for callers outside buildApp that have run ensureNameKeys themselves (tests calling services
 * directly; A8's convert CLI, if it ever claims a name, must run ensureNameKeys first and then pass this).
 */
export const NAMES_READY: Readonly<NameGate> = Object.freeze({ ready: true });

/**
 * Make `name` this member's one name key, inside the caller's transaction (signup, PATCH /me, agent create, rename).
 * Their previous key, if any, is released. 409 NAME_TAKEN when someone else holds it (a held deleted agent's name
 * counts until its free_at passes). Claiming the key you already hold (a case-only rename) is a no-op, gate or not.
 * 503 STARTING_UP while `gate` is closed (the startup backfill hasn't succeeded yet): until then a person from before
 * the rule may have no row, so their name would look free.
 * Locks: the member's own row(s) and the wanted key's row, in ONE `SELECT ... ORDER BY key FOR UPDATE`, before any
 * delete or insert. Every claim takes its name_keys locks in that one order, so A renaming X -> Y while B renames
 * Y -> X can't each hold one row and wait for the other (40P01 on Postgres): the second waits at the SELECT, then sees
 * the first's outcome (both 409 when each still holds its own old name). The member's own rows are read unlocked just
 * before; a concurrent change to them is impossible (every caller has locked the member's users or agents row first,
 * or the member is new in this transaction).
 */
export async function claimName(tx: Tx | Db, gate: Readonly<NameGate>, member: Actor, name: string, clock: Clocked): Promise<void> {
  const bad = nameCharsProblem(name);
  if (bad) throw new HttpError(400, bad);
  const key = nameKey(name);
  if (!key) throw new HttpError(400, NAME_INVISIBLE);
  const mineNow = and(eq(nameKeys.kind, member.type), eq(nameKeys.id, member.id));
  const mine = (await tx.select({ key: nameKeys.key }).from(nameKeys).where(mineNow)).map((r) => r.key);
  if (mine.includes(key)) return; // already mine (unique (kind, id): it is my only row)
  if (!gate.ready) {
    throw new HttpError(503, STARTING_UP, { "retry-after": String(STARTING_UP_RETRY_SEC) });
  }
  await tx
    .select({ key: nameKeys.key })
    .from(nameKeys)
    .where(inArray(nameKeys.key, [...mine, key]))
    .orderBy(asc(nameKeys.key))
    .for("update");
  await tx.delete(nameKeys).where(and(mineNow, ne(nameKeys.key, key)));
  // ON CONFLICT ... DO UPDATE ... WHERE: take the row over only when its hold has run out, or it is already mine.
  // Columns are qualified by hand: inside the conflict clause the existing row is "name_keys", the new one "excluded".
  const won = await tx
    .insert(nameKeys)
    .values({ key, kind: member.type, id: member.id, freeAt: null })
    .onConflictDoUpdate({
      target: nameKeys.key,
      set: { kind: member.type, id: member.id, freeAt: null },
      setWhere: sql`("name_keys"."free_at" is not null and "name_keys"."free_at" <= ${nowOf(clock).toISOString()}::timestamptz)
        or ("name_keys"."kind" = excluded."kind" and "name_keys"."id" = excluded."id")`,
    })
    .returning({ key: nameKeys.key });
  if (!won.length) throw new HttpError(409, NAME_TAKEN);
}

/** A deleted agent's name stays taken for NAME_HOLD_DAYS (same transaction as the delete). */
export async function holdName(tx: Tx | Db, agentId: string, clock: Clocked): Promise<void> {
  await tx
    .update(nameKeys)
    .set({ freeAt: sql`${stamp(clock)} + make_interval(days => ${NAME_HOLD_DAYS})` })
    .where(and(eq(nameKeys.kind, "agent"), eq(nameKeys.id, agentId)));
}

interface Log { warn: (obj: object, msg: string) => void }

/**
 * Every stored key that nameKey() would now compute differently (it changed: an older version kept variation selectors
 * and Hangul fillers) moves to the new key, oldest member first. When someone already holds the new key, the stale row
 * is dropped instead: that member is then keyless, and ensureNameKeys' fill pass logs them like any other clash.
 * Deleted agents' held rows move too (their hold and free_at are kept). One read of every name per start.
 */
async function rekeyNames(db: Db): Promise<number> {
  const userRows = await db
    .select({ key: nameKeys.key, id: nameKeys.id, name: users.displayName, createdAt: users.createdAt })
    .from(nameKeys)
    // A deleted account's held key keeps its old name's key until free_at (its row says "Deleted member" now).
    .innerJoin(users, and(eq(nameKeys.kind, "user"), eq(users.id, nameKeys.id), isNull(users.deletedAt)));
  const agentRows = await db
    .select({ key: nameKeys.key, id: nameKeys.id, name: agents.name, createdAt: agents.createdAt })
    .from(nameKeys)
    .innerJoin(agents, and(eq(nameKeys.kind, "agent"), eq(agents.id, nameKeys.id)));
  const stale = [
    ...userRows.map((r) => ({ ...r, kind: "user" as const })),
    ...agentRows.map((r) => ({ ...r, kind: "agent" as const })),
  ]
    .filter((r) => nameKey(r.name) !== r.key)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));

  let moved = 0;
  for (const r of stale) {
    const next = nameKey(r.name);
    const mine = and(eq(nameKeys.kind, r.kind), eq(nameKeys.id, r.id), eq(nameKeys.key, r.key));
    const done = next
      ? await db
          .update(nameKeys)
          .set({ key: next })
          .where(and(mine, sql`not exists (select 1 from name_keys held where held.key = ${next})`))
          .returning({ key: nameKeys.key })
      : [];
    if (done.length) moved++;
    else await db.delete(nameKeys).where(mine);
  }
  return moved;
}

/**
 * Startup backfill (PHASE2-SPEC "Data model"): first every stored key an older nameKey() wrote is re-keyed
 * (rekeyNames), then every person and live agent without a name key gets one, oldest first, computed in JS so it is
 * the same nameKey(). Anyone whose name is already held (two people named alike before this rule existed) is logged
 * and keeps working; they pick a free name at their next rename. Returns who was left.
 * Idempotent; once filled it costs one read of every stored name plus two NOT EXISTS reads, so every app start runs it.
 */
export async function ensureNameKeys(db: Db, log?: Log): Promise<{ filled: number; rekeyed: number; left: Actor[] }> {
  const rekeyed = await rekeyNames(db);
  const userRows = await db
    .select({ id: users.id, name: users.displayName, createdAt: users.createdAt })
    .from(users)
    // DELETE MY ACCOUNT (2026-12-06): an erased account holds no name (accounts/delete.ts deleted its key).
    .where(and(
      isNull(users.deletedAt),
      notExists(db.select({ k: nameKeys.key }).from(nameKeys).where(and(eq(nameKeys.kind, "user"), eq(nameKeys.id, users.id)))),
    ))
    .orderBy(asc(users.createdAt));
  const agentRows = await db
    .select({ id: agents.id, name: agents.name, createdAt: agents.createdAt })
    .from(agents)
    .where(and(
      ne(agents.status, "deleted"),
      notExists(db.select({ k: nameKeys.key }).from(nameKeys).where(and(eq(nameKeys.kind, "agent"), eq(nameKeys.id, agents.id)))),
    ))
    .orderBy(asc(agents.createdAt));
  const todo = [
    ...userRows.map((r) => ({ ...r, type: "user" as const })),
    ...agentRows.map((r) => ({ ...r, type: "agent" as const })),
  ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));

  let filled = 0;
  const left: Actor[] = [];
  for (const m of todo) {
    const key = nameKey(m.name);
    const got = key
      ? await db.insert(nameKeys).values({ key, kind: m.type, id: m.id }).onConflictDoNothing().returning({ key: nameKeys.key })
      : [];
    if (got.length) filled++;
    else {
      left.push({ type: m.type, id: m.id });
      log?.warn({ member: `${m.type}:${m.id}` }, "no name key: the name is already held; they pick a free one at their next rename");
    }
  }
  return { filled, rekeyed, left };
}

/** How startNameBackfill schedules its retries; tests pass timers they fire by hand (core/name-gate.test.ts). */
export interface BackfillTimers {
  set(fn: () => unknown, ms: number): unknown;
  clear(handle: unknown): void;
}

export const BACKFILL_FIRST_MS = 1000;
export const BACKFILL_MAX_MS = 30_000;

const realTimers: BackfillTimers = {
  set(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref?.(); // a pending retry never keeps the process alive
    return t;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface BackfillLog extends Log { error: (obj: object, msg: string) => void }

/**
 * Run ensureNameKeys now; on failure log it and retry (BACKFILL_FIRST_MS doubling to BACKFILL_MAX_MS) until it
 * succeeds or stop() is called. Opens `gate` on the first success. `first` settles after the first attempt (never
 * rejects), so buildApp's onReady waits for it without failing startup when the database is down.
 */
export function startNameBackfill(
  db: Db, gate: NameGate, log: BackfillLog, timers: BackfillTimers = realTimers,
): { first: Promise<void>; stop: () => Promise<void> } {
  let handle: unknown;
  let stopped = false;
  // Outside review 2026-12-02, M22: the attempt in flight, so stop() (app close) waits for it before the database closes.
  let running: Promise<void> | undefined;
  const attempt = (delay: number): Promise<void> => {
    if (stopped) return Promise.resolve();
    const run = (async () => {
      try {
        await ensureNameKeys(db, log);
        gate.ready = true;
      } catch (err) {
        log.error({ err }, "name key backfill failed; name claims answer 503 until it succeeds; retrying");
        if (!stopped) handle = timers.set(() => attempt(Math.min(delay * 2, BACKFILL_MAX_MS)), delay);
      }
    })();
    running = run; // never rejects: the failure is caught above
    void run.finally(() => { if (running === run) running = undefined; });
    return run;
  };
  return {
    first: attempt(BACKFILL_FIRST_MS),
    stop: async () => {
      stopped = true;
      if (handle !== undefined) timers.clear(handle);
      handle = undefined;
      await running;
    },
  };
}
