// What: the docs lane's rate-limit buckets (PHASE3-SPEC "Rate limits and caps", the "Doc writes" and "Doc creates"
// rows), registered from the lane's own file as C0a planned (core/limits.ts registerBuckets), and the doc line window.
//   - A person's whole-text writes (PUT /docs/:id/text) and other changes to one doc (rename, the agentsWrite switch,
//     delete, restore): 30 a minute per person per doc.
//   - An agent's whole-text writes: 20 a minute per agent per doc and 60 a minute per agent over all docs; one owner's
//     agents together 90 a minute; all agents together 40 a minute on one doc and 120 a minute in one room.
//   - Creates: a person 30 an hour per room; an agent 10 an hour, one owner's agents together 15 an hour, all agents in
//     one room 30 an hour.
//   - Doc lines (doc.created, doc.deleted, doc.restored): at most 10 a minute per room (docs/service.ts postDocLine; a
//     line past it is dropped, never the write).
// Why: a script, a stuck client or an agent loop could otherwise rewrite a doc many times a second, each write a stored
// row, a live event to every open view and (for an agent) a version later on; one owner's fleet must not get around
// the per-agent numbers by spreading the load (Phase 2 A5a's shape: per agent, per owner, per room).
// How it works: the "per doc" rows key on the doc (core/limits.ts KeyKind `doc`). The spec's "agent 60/min all docs"
// and "owner's agents 90/min" name no room, so they count across every room (decided 2026-12-03, D1b; the boards lane
// keyed its owner row per room because its row said so). Counted before the write and refunded when it is refused.
// How to tell it works: docs/docs.test.ts "the 31st person PUT in a minute 429", "agent doc buckets" and "the docs
// lane's registered buckets equal the spec's rate table".
// PHASE3-SPEC D4b (2026-12-05): the doc tools (create_doc, edit_doc, replace_doc) and the edits route (POST
// /docs/:id/edits, D4a's first half) count in these same buckets: a write tool where PUT counts, create_doc where POST
// /rooms/:id/docs counts. And the run: the 31st agent change in a row to one doc with no person's change between is 429
// "Waiting for a person" (chat's words and shape, core/limits.ts waitingForAPerson("doc"): `lifts` and `hint` say only a
// person's edit lifts it). It is a counter, not a window (DocRuns below), kept in memory per DocStore like chat's and
// dice's runs: an agent's text write (PUT, edits, edit_doc, replace_doc) is checked and counted before it runs and given
// back when it is refused or changes nothing; a person's stored change of any kind (PUT, edits, typing on the socket,
// POST /docs/:id/updates) resets it, heard from the store itself (DocStore.hear), so no door can miss it. A doc with no
// counter (a restart, or a day idle) is seeded from the rows (trailingAgentDocWrites). Tests: docs/mcp.test.ts.
// What makes it stale: a number changing in the spec's table; D4a's versions (a restore by a person is a person's change:
// it goes through the store, so the run hears it with nothing added here).
import { and, desc, eq, inArray, or } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { auditLog, docs } from "../db/schema.js";
import type { Tx } from "../core/common.js";
import { RUN_IDLE_MS, registerBuckets, waitingForAPerson } from "../core/limits.js";
import type { DocStore } from "./store.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A person's writes to one doc (PUT text, PATCH, DELETE, restore). */
export const DOC_WRITE_PERSON = "doc.write.person";
export const DOC_WRITES_PER_PERSON_DOC_MIN = 30;
/** An agent's writes to one doc. */
export const DOC_WRITE_AGENT_DOC = "doc.write.agent.doc";
export const DOC_WRITES_PER_AGENT_DOC_MIN = 20;
/** An agent's writes to every doc it reaches. */
export const DOC_WRITE_AGENT = "doc.write.agent";
export const DOC_WRITES_PER_AGENT_MIN = 60;
/** One owner's agents together. */
export const DOC_WRITE_OWNER = "doc.write.owner";
export const DOC_WRITES_PER_OWNER_MIN = 90;
/** Every agent together, on one doc. */
export const DOC_WRITE_DOC = "doc.write.doc";
export const DOC_AGENT_WRITES_PER_DOC_MIN = 40;
/** Every agent together, in one room. */
export const DOC_WRITE_ROOM = "doc.write.room";
export const DOC_AGENT_WRITES_PER_ROOM_MIN = 120;

/** A person's creates in one room. */
export const DOC_CREATE_PERSON = "doc.create.person";
export const DOC_CREATES_PER_PERSON_ROOM_HOUR = 30;
/** An agent's creates. */
export const DOC_CREATE_AGENT = "doc.create.agent";
export const DOC_CREATES_PER_AGENT_HOUR = 10;
/** One owner's agents' creates together. */
export const DOC_CREATE_OWNER = "doc.create.owner";
export const DOC_CREATES_PER_OWNER_HOUR = 15;
/** Every agent's creates in one room. */
export const DOC_CREATE_ROOM = "doc.create.room";
export const DOC_AGENT_CREATES_PER_ROOM_HOUR = 30;

/** Doc lines a room may get in a minute. */
export const DOC_LINES_ROOM = "doc.lines.room";
export const DOC_LINES_PER_ROOM_MIN = 10;

registerBuckets([
  { name: DOC_WRITE_PERSON, limit: DOC_WRITES_PER_PERSON_DOC_MIN, windowMs: MINUTE, keys: ["person", "doc"] },
  { name: DOC_WRITE_AGENT_DOC, limit: DOC_WRITES_PER_AGENT_DOC_MIN, windowMs: MINUTE, keys: ["agent", "doc"] },
  { name: DOC_WRITE_AGENT, limit: DOC_WRITES_PER_AGENT_MIN, windowMs: MINUTE, keys: ["agent"] },
  { name: DOC_WRITE_OWNER, limit: DOC_WRITES_PER_OWNER_MIN, windowMs: MINUTE, keys: ["owner"] },
  { name: DOC_WRITE_DOC, limit: DOC_AGENT_WRITES_PER_DOC_MIN, windowMs: MINUTE, keys: ["doc"] },
  { name: DOC_WRITE_ROOM, limit: DOC_AGENT_WRITES_PER_ROOM_MIN, windowMs: MINUTE, keys: ["room"] },
  { name: DOC_CREATE_PERSON, limit: DOC_CREATES_PER_PERSON_ROOM_HOUR, windowMs: HOUR, keys: ["person", "room"] },
  { name: DOC_CREATE_AGENT, limit: DOC_CREATES_PER_AGENT_HOUR, windowMs: HOUR, keys: ["agent"] },
  { name: DOC_CREATE_OWNER, limit: DOC_CREATES_PER_OWNER_HOUR, windowMs: HOUR, keys: ["owner"] },
  { name: DOC_CREATE_ROOM, limit: DOC_AGENT_CREATES_PER_ROOM_HOUR, windowMs: HOUR, keys: ["room"] },
  { name: DOC_LINES_ROOM, limit: DOC_LINES_PER_ROOM_MIN, windowMs: MINUTE, keys: ["room"] },
]);

// ---------------------------------------------------------------- the run (D4b)

/** Agents' text changes to one doc in a row with no person's change between; the next is 429 "Waiting for a person". */
export const DOC_AGENT_WRITES_IN_A_ROW = 30;

interface Run { count: number; at: number }

/** One app's doc runs (one per DocStore): per doc, agents' changes since a person's last one. */
export class DocRuns {
  private readonly runs = new Map<string, Run>();
  private lastSweep = -Infinity;
  constructor(private readonly now: () => number) {}

  /** True when this process holds no counter for the doc (never seen, or idle for RUN_IDLE_MS: dropped then). */
  needsSeed(docId: string): boolean {
    this.sweepIfDue();
    const run = this.runs.get(docId);
    if (run && run.at <= this.now() - RUN_IDLE_MS) this.runs.delete(docId);
    return !this.runs.has(docId);
  }

  /** Start the doc's counter from the rows; ignored if a counter appeared meanwhile. */
  seed(docId: string, n: number): void {
    if (!this.runs.has(docId)) this.runs.set(docId, { count: n, at: this.now() });
  }

  /** Throws 429 "Waiting for a person" when the doc's run is full; nothing counted. */
  check(docId: string): void {
    const run = this.runs.get(docId);
    if (run && run.count >= DOC_AGENT_WRITES_IN_A_ROW) throw waitingForAPerson("doc", DOC_AGENT_WRITES_IN_A_ROW);
  }

  /** One agent change counted; the answer gives it back (refused, or nothing changed), unless a person reset it since. */
  count(docId: string): () => void {
    const run = this.runs.get(docId) ?? { count: 0, at: this.now() };
    run.count += 1;
    run.at = this.now();
    this.runs.set(docId, run);
    let given = false;
    return () => {
      if (!given && this.runs.get(docId) === run && run.count > 0) run.count -= 1;
      given = true;
    };
  }

  /** A person's stored change to the doc: agents may change it again. */
  reset(docId: string): void {
    this.runs.set(docId, { count: 0, at: this.now() });
  }

  /** Docs with a counter (the memory test). */
  size(): number {
    return this.runs.size;
  }

  /** Every counter idle for RUN_IDLE_MS dropped, at most once a minute of clock time (memory bound). */
  private sweepIfDue(): void {
    const now = this.now();
    if (now - this.lastSweep < MINUTE) return;
    this.lastSweep = now;
    for (const [id, run] of [...this.runs]) if (run.at <= now - RUN_IDLE_MS) this.runs.delete(id);
  }
}

const RUNS = new WeakMap<DocStore, DocRuns>();

/** The app's doc runs: one per store, made on first use on the caller's clock and hooked to every person's change. */
export function docRunsOf(store: DocStore, now: () => number): DocRuns {
  let runs = RUNS.get(store);
  if (!runs) {
    const made = new DocRuns(now);
    store.hear((change) => { if (change.by.type !== "agent") made.reset(change.docId); });
    RUNS.set(store, made);
    runs = made;
  }
  return runs;
}

/**
 * How many of the doc's newest text changes, up to `max`, are agents' with no person's between, read from the rows: 0
 * when the doc's last change was a person's (docs.updated_by, written by every stored change, typing included); else
 * the agents' `doc.edit` audit rows (one per changing PUT or edits call) back to a person's `doc.edit` or
 * `doc.edit.live` row (typing, written per person when it is folded). An agent's `doc.edit.live` row repeats its
 * `doc.edit` rows and is skipped. Typing not folded yet older than the last agent change is not seen: the seed errs on
 * the strict side, and a person's next change resets it.
 */
export async function trailingAgentDocWrites(db: Db | Tx, docId: string, max: number): Promise<number> {
  const [row] = await db.select({ by: docs.updatedByType }).from(docs).where(eq(docs.id, docId)).limit(1);
  if (!row || row.by !== "agent") return 0;
  const rows = await db
    .select({ type: auditLog.actorType })
    .from(auditLog)
    .where(and(
      eq(auditLog.target, `doc:${docId}`),
      or(eq(auditLog.action, "doc.edit"), and(eq(auditLog.actorType, "user"), inArray(auditLog.action, ["doc.edit", "doc.edit.live"]))),
    ))
    .orderBy(desc(auditLog.at))
    .limit(max);
  let n = 0;
  while (n < rows.length && rows[n].type === "agent") n++;
  return n;
}
