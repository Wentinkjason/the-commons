// What: the audit chain (docs/AUDIT-CHAIN-SPEC.md, migration 0057). sealAudit writes `audit_seals` rows over the
// audit rows not yet sealed, in (at, id) order, up to SEAL_BATCH rows a seal, each seal hashed over the previous one;
// verifyAudit recomputes every seal from the rows and names the first broken place. auditSealPlugin runs sealAudit
// every SEAL_EVERY_MS (no run at start: tests that count statements stay as they were).
// Why: the outside security review (approved 2026-12-07): someone who can write to the database but is not careful
// must not be able to quietly change, delete or insert an old audit row. The triggers in 0057 refuse those changes;
// this catches the ones made with the triggers off.
// How to tell it works: audit/chain.test.ts (each tampered case caught at its row; the address erase, an account
// delete and summary rows not caught; two sealers at once; the cost on 200,000 rows), cli/audit-verify.test.ts.
// What makes it stale: a new audit_log column (add it to rowDigest, or a change to it goes unseen; the guard already
// refuses changing it), audit rows written with an `at` more than SEAL_LAG_MS in the past by anything other than the
// summaries (they would read as inserted), a second API process (fine: one seal number can be added once).
import { createHash } from "node:crypto";
import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import type { Clock } from "../core/clock.js";
import type { AuditSummaries } from "./summaries.js";

/** How often the app seals. */
export const SEAL_EVERY_MS = 10 * 60_000;
/** Rows are sealed only once they are this old: a transaction still open, or a late write, has this long to land. */
export const SEAL_LAG_MS = 15 * 60_000;
/** Rows in one seal at most. */
export const SEAL_BATCH = 1000;
/** Seals one run writes at most (200,000 rows); the rest wait for the next run. */
export const SEAL_MAX_BATCHES = 200;
/** The previous hash of seal 1. */
export const GENESIS = "0".repeat(64);
/** Hex characters of one row's digest (16 bytes). */
const DIGEST_HEX = 32;

const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
/** A timestamptz as whole microseconds since the epoch, as text (exact: extract gives numeric on Postgres 14 and up). */
const micros = (col: string) => sql.raw(`(extract(epoch from ${col}) * 1000000)::bigint::text`);

interface AuditRowText {
  id: string;
  actor_type: string;
  actor_id: string;
  action: string;
  room_id: string | null;
  target: string | null;
  at_us: string;
  count: number | null;
  status: number | null;
  ip: string | null;
  ip_salt: string | null;
  ip_commit: string | null;
}

interface SealRow {
  seq: string | number;
  sealed_us: string;
  last_us: string;
  last_id: string;
  row_count: number;
  digests: string;
  prev_hash: string;
  hash: string;
}

const ROW_COLUMNS = sql.join([
  sql.raw("l.id, l.actor_type, l.actor_id, l.action, l.room_id, l.target,"),
  micros("l.at"), sql.raw("as at_us, l.count, l.status, l.ip, l.ip_salt, l.ip_commit"),
], sql.raw(" "));

/** One row's digest: 16 bytes of SHA-256 over every column but the address and its salt, as hex. */
export function rowDigest(r: AuditRowText): string {
  const canon = JSON.stringify([
    r.id, r.actor_type, r.actor_id, r.action, r.room_id, r.target, r.at_us, r.count, r.status, r.ip_commit,
  ]);
  return createHash("sha256").update(canon).digest("hex").slice(0, DIGEST_HEX);
}

/** A seal's own hash, over everything it stores but the hash. */
export function sealHash(s: { seq: number; prevHash: string; rowCount: number; lastUs: string; lastId: string; sealedUs: string; digests: string }): string {
  return createHash("sha256")
    .update(["commons-audit-seal-v1", s.seq, s.prevHash, s.rowCount, s.lastUs, s.lastId, s.sealedUs, s.digests].join("\n"))
    .digest("hex");
}

/** What is wrong with a row's address and its commitment, or null. */
function addressProblem(r: AuditRowText): string | null {
  if (r.ip === null) return r.ip_salt === null ? null : "its address is erased but its salt is still there";
  if (r.ip_salt === null || r.ip_commit === null) return "it has an address but no salt or commitment (an address put back after the erase, or written past the trigger)";
  const want = createHash("sha256").update(Buffer.concat([Buffer.from(r.ip_salt, "hex"), Buffer.from(r.ip, "utf8")])).digest("hex");
  return want === r.ip_commit ? null : "its address does not match its commitment (the address was changed)";
}

async function lastSeal(db: Db): Promise<{ seq: number; hash: string } | null> {
  const [s] = rowsOf<{ seq: string | number; hash: string }>(await db.execute(sql`select seq, hash from audit_seals order by seq desc limit 1`));
  return s ? { seq: Number(s.seq), hash: s.hash } : null;
}

/** Rows after seal `after` (none: from the start) and up to `upTo`'s boundary or before `before`, in (at, id) order. */
async function rowsBetween(db: Db, o: { after: number | null; upTo?: number; before?: Date; limit?: number }): Promise<AuditRowText[]> {
  const conds = [sql`true`];
  if (o.after !== null) conds.push(sql`(l.at, l.id) > (select s.last_at, s.last_id from audit_seals s where s.seq = ${o.after})`);
  if (o.upTo !== undefined) conds.push(sql`(l.at, l.id) <= (select s.last_at, s.last_id from audit_seals s where s.seq = ${o.upTo})`);
  if (o.before) conds.push(sql`l.at < ${o.before.toISOString()}::timestamptz`);
  const limit = o.limit !== undefined ? sql`limit ${o.limit}` : sql``;
  return rowsOf<AuditRowText>(await db.execute(sql`
    select ${ROW_COLUMNS} from audit_log l where ${sql.join(conds, sql` and `)} order by l.at, l.id ${limit}`));
}

const isUniqueViolation = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
};

/**
 * Seal the audit rows older than `now - SEAL_LAG_MS` (and older than `holdBefore`, the oldest summary window still in
 * memory) that no seal covers yet. Each seal is one INSERT; inserts into audit_log never wait on it. Another sealer that
 * added the same next seal first ends this run (`raced`); the next run carries on from its seal.
 */
export async function sealAudit(
  db: Db, now: Date, o: { holdBefore?: Date | null; batch?: number; maxBatches?: number } = {},
): Promise<{ seals: number; rows: number; more: boolean; raced: boolean }> {
  const batch = o.batch ?? SEAL_BATCH;
  const maxBatches = o.maxBatches ?? SEAL_MAX_BATCHES;
  // The horizon is fixed here, once, for every batch of this run. That is enough for a run of many batches: a window
  // held (or being written) when the caller read holdBefore keeps its start at or after the horizon however long the
  // run takes, and a window opened during the run starts at the current time, later still. The summaries mark a window
  // as being written before it leaves their held list (AuditSummaries.oldestHeld), so no read misses one.
  let horizon = new Date(now.getTime() - SEAL_LAG_MS);
  if (o.holdBefore && o.holdBefore < horizon) horizon = o.holdBefore;
  let seals = 0;
  let rows = 0;
  let prev = await lastSeal(db);
  for (let i = 0; i < maxBatches; i++) {
    const got = await rowsBetween(db, { after: prev?.seq ?? null, before: horizon, limit: batch });
    if (!got.length) return { seals, rows, more: false, raced: false };
    const last = got[got.length - 1];
    const seq = (prev?.seq ?? 0) + 1;
    const prevHash = prev?.hash ?? GENESIS;
    const digests = got.map(rowDigest).join("");
    const sealedAt = now;
    const sealedUs = String(BigInt(sealedAt.getTime()) * 1000n);
    const hash = sealHash({ seq, prevHash, rowCount: got.length, lastUs: last.at_us, lastId: last.id, sealedUs, digests });
    try {
      // last_at is copied from the row itself, so it keeps the row's microseconds.
      await db.execute(sql`insert into audit_seals (seq, sealed_at, last_at, last_id, row_count, digests, prev_hash, hash)
        values (${seq}, ${sealedAt.toISOString()}::timestamptz, (select at from audit_log where id = ${last.id}), ${last.id},
          ${got.length}, ${digests}, ${prevHash}, ${hash})`);
    } catch (err) {
      if (isUniqueViolation(err)) return { seals, rows, more: true, raced: true };
      throw err;
    }
    seals++;
    rows += got.length;
    prev = { seq, hash };
    if (got.length < batch) return { seals, rows, more: false, raced: false };
  }
  const [left] = await rowsBetween(db, { after: prev?.seq ?? null, before: horizon, limit: 1 });
  return { seals, rows, more: !!left, raced: false };
}

export interface VerifyResult {
  ok: boolean;
  seals: number;
  sealedRows: number;
  /** Rows after the newest seal, and the oldest of them (ISO). */
  unsealed: number;
  unsealedSince: string | null;
  newest: { seq: number; hash: string } | null;
  /** The first broken place, in words, when not ok. */
  broken?: string;
}

const isoOfMicros = (us: string) => {
  const n = BigInt(us);
  const ms = n / 1000n;
  const rest = String(n % 1000n).padStart(3, "0");
  return new Date(Number(ms)).toISOString().replace("Z", `${rest}Z`);
};

/** Where a seal's rows differ from what it sealed: the first position and what happened there. */
function firstDifference(want: string[], rows: AuditRowText[], got: string[]): string {
  const n = Math.max(want.length, got.length);
  for (let i = 0; i < n; i++) {
    if (want[i] === got[i]) continue;
    const r = rows[i];
    if (i >= want.length) return `row ${r.id} (${isoOfMicros(r.at_us)}, ${r.action}) is not in the seal: inserted after it was sealed, or written late`;
    if (i >= got.length) return `${want.length - got.length} row(s) sealed at position ${i + 1} and after are gone (deleted, or their time or id changed)`;
    if (got.length > want.length && got[i + 1] === want[i]) return `row ${r.id} (${isoOfMicros(r.at_us)}, ${r.action}) is not in the seal: inserted after it was sealed, or written late`;
    if (got.length < want.length && want[i + 1] === got[i]) return `the row sealed at position ${i + 1}, just before row ${r.id}, is gone (deleted, or its time or id changed)`;
    return `row ${r.id} at position ${i + 1} is not what was sealed there (changed, or moved by a changed time or id)`;
  }
  return "the rows match but the seal does not";
}

/**
 * Check every seal: its number, its link to the one before, its own hash, and its rows against its digests; and every
 * sealed row's address against its commitment. Stops at the first broken place. `expect` (a seal kept off the box,
 * section 6 of the spec) must be in the chain with that hash (or a hash starting with those 16 or more hex digits).
 * Unsealed rows dated inside a sealed range are found there, as inserted; rows after the newest seal are only counted.
 */
export async function verifyAudit(db: Db, o: { expect?: { seq: number; hash: string }; pageSeals?: number } = {}): Promise<VerifyResult> {
  const page = o.pageSeals ?? 100;
  let prev: { seq: number; hash: string; lastUs: string } | null = null;
  let seals = 0;
  let sealedRows = 0;
  const out = (broken?: string): VerifyResult => ({
    ok: !broken, seals, sealedRows, unsealed: 0, unsealedSince: null, newest: prev && { seq: prev.seq, hash: prev.hash }, broken,
  });
  for (;;) {
    const list: SealRow[] = rowsOf<SealRow>(await db.execute(sql`
      select seq, ${micros("sealed_at")} as sealed_us, ${micros("last_at")} as last_us, last_id, row_count, digests, prev_hash, hash
      from audit_seals where seq > ${prev?.seq ?? 0} order by seq limit ${page}`));
    for (const s of list) {
      const seq: number = Number(s.seq);
      const want: number = (prev?.seq ?? 0) + 1;
      const where = `seal #${seq}`;
      if (seq !== want) return out(`seal #${want} is missing (the next one is #${seq})`);
      if (s.prev_hash !== (prev?.hash ?? GENESIS)) return out(`${where} does not link to seal #${want - 1} (its previous hash differs)`);
      if (s.digests.length !== s.row_count * DIGEST_HEX) return out(`${where} was changed (its row count and digests disagree)`);
      const own = sealHash({ seq, prevHash: s.prev_hash, rowCount: s.row_count, lastUs: s.last_us, lastId: s.last_id, sealedUs: s.sealed_us, digests: s.digests });
      if (own !== s.hash) return out(`${where} was changed (its hash does not match what it holds)`);
      const rows = await rowsBetween(db, { after: prev ? prev.seq : null, upTo: seq });
      const got = rows.map(rowDigest);
      const wantDigests: string[] = [];
      for (let i = 0; i < s.digests.length; i += DIGEST_HEX) wantDigests.push(s.digests.slice(i, i + DIGEST_HEX));
      const range = `${where} (rows ${prev ? `after ${isoOfMicros(prev.lastUs)}` : "from the start"} to ${isoOfMicros(s.last_us)} ${s.last_id})`;
      if (got.length !== wantDigests.length || got.some((d, i) => d !== wantDigests[i])) {
        return out(`${range}: ${firstDifference(wantDigests, rows, got)}`);
      }
      for (const r of rows) {
        const p = addressProblem(r);
        if (p) return out(`${range}: row ${r.id}: ${p}`);
      }
      seals++;
      sealedRows += rows.length;
      prev = { seq, hash: s.hash, lastUs: s.last_us };
    }
    if (list.length < page) break;
  }
  if (o.expect) {
    const [kept] = rowsOf<{ hash: string }>(await db.execute(sql`select hash from audit_seals where seq = ${o.expect.seq}`));
    if (!kept) return out(`the seal kept off the box, #${o.expect.seq}, is not in the chain (seals were removed, or the chain was rebuilt)`);
    // The backup's tag keeps the first 16 hex (64 bits); a full hash works too.
    const want = o.expect.hash.toLowerCase();
    if (want.length < 16 || !kept.hash.startsWith(want)) return out(`seal #${o.expect.seq} is not the one kept off the box (the chain was re-sealed)`);
  }
  const [after] = rowsOf<{ n: number | string; since: string | null }>(await db.execute(prev
    ? sql`select count(*) as n, min(l.at)::text as since from audit_log l where (l.at, l.id) > (select s.last_at, s.last_id from audit_seals s where s.seq = ${prev.seq})`
    : sql`select count(*) as n, min(l.at)::text as since from audit_log l`));
  return { ...out(), unsealed: Number(after.n), unsealedSince: after.since };
}

/**
 * The app's sealer: every `everyMs` (default SEAL_EVERY_MS; 0 none), never past the oldest summary window still held.
 * One run at a time; close waits for a run in flight.
 */
async function sealPlugin(app: FastifyInstance, opts: { db: Db; clock: Clock; summaries?: AuditSummaries; everyMs?: number }) {
  const everyMs = opts.everyMs ?? SEAL_EVERY_MS;
  if (everyMs <= 0) return;
  let inFlight: Promise<unknown> | undefined;
  const tick = () => {
    if (inFlight) return;
    const held = opts.summaries?.oldestHeld() ?? null;
    inFlight = sealAudit(opts.db, opts.clock(), { holdBefore: held === null ? null : new Date(held) })
      .then((r) => { if (r.seals) app.log.info(r, "audit chain: sealed"); })
      .catch((err) => app.log.error({ err }, "audit chain: sealing failed; it runs again at the next tick"))
      .finally(() => { inFlight = undefined; });
  };
  const timer = setInterval(tick, everyMs);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
    await inFlight;
  });
}

export const auditSealPlugin = fp(sealPlugin, { name: "commons-audit-seal" });
