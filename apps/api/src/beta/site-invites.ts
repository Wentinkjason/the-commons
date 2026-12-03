// What: site invites (docs/PHASE1-SPEC.md "Closed beta gate"): mint (a site admin, or the shell's CLI with no actor),
// list (never the code), revoke, and the two steps a sign-up takes inside its transaction in invite mode: take one use of
// a code, then record who used it.
// Why: in invite mode nobody signs up without one; a code is shown once and stored only as a hash, like agent keys.
// How to tell it works: beta/beta-gate.test.ts (through the app), cli/invite.test.ts (the shell's path),
// beta/migration.test.ts (on a store migrated from 0006).
// What makes it stale: codes that carry more than "may sign up" (a starting room, a role), or a second way to spend one.
//
// Codes: SITE_INVITE_CODE_LENGTH (20) characters of Crockford's base32 (100 random bits), shown in groups of five. Read
// with normalizeInviteCode (packages/shared: case, spaces, dashes, O/I/L folded), then SHA-256 is the lookup key. 100
// bits need no slow hash (nobody guesses 2^100, and the sign-up limiter allows 10 tries per IP per 15 minutes).
// LOCK ORDER (core/common.ts "Outside the chain"): takeSiteInvite's conditional UPDATE locks one site_invites row first
// in the sign-up's transaction; the sign-up then takes only name_keys rows (claimName, in its one ordered SELECT) and
// leaf rows (users, sessions, audit_log, site_invite_uses). revokeSiteInvite is one single-row UPDATE; mint is inserts.
// Nothing holding a name_keys or room-chain lock ever waits on a site_invites row, so no cycle can close.
import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  SITE_INVITE_ALPHABET, SITE_INVITE_CODE_INPUT_MAX, SITE_INVITE_CODE_LENGTH, SITE_INVITE_MAX_DAYS, SITE_INVITE_MAX_USES,
  SITE_INVITE_NOTE_MAX, formatInviteCode, normalizeInviteCode, type Actor, type CreateSiteInviteRequest,
  type CreatedSiteInvite, type SiteInviteState, type SiteInviteView,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, siteInviteUses, siteInvites, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, type RequestMeta, type Tx } from "../core/common.js";
import { stamp, stampAt, type Clocked } from "../core/clock.js";

export const INVITE_NOT_FOUND = "Invite not found";
const DAY_MS = 24 * 60 * 60 * 1000;
/** The admin list shows at most this many, newest first (a closed beta mints a handful). */
export const SITE_INVITES_LIST_MAX = 500;

type InviteRow = typeof siteInvites.$inferSelect;

/** A fresh code, normalized (no dashes): 20 characters, each one byte's low 5 bits (256 is a multiple of 32: uniform). */
export function newInviteCode(): string {
  const bytes = randomBytes(SITE_INVITE_CODE_LENGTH);
  let out = "";
  for (const b of bytes) out += SITE_INVITE_ALPHABET[b & 31];
  return out;
}

export const hashInviteCode = (normalized: string) => createHash("sha256").update(normalized, "utf8").digest("hex");

const CODE_SHAPE = new RegExp(`^[${SITE_INVITE_ALPHABET}]{${SITE_INVITE_CODE_LENGTH}}$`);

/** The lookup hash of a code as typed, or null when it can't be one (empty, over-long, wrong characters or length). */
export function codeHashOf(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > SITE_INVITE_CODE_INPUT_MAX) return null;
  const code = normalizeInviteCode(raw);
  return CODE_SHAPE.test(code) ? hashInviteCode(code) : null;
}

function stateOf(r: Pick<InviteRow, "revokedAt" | "uses" | "maxUses" | "expiresAt">, now: number): SiteInviteState {
  if (r.revokedAt) return "revoked";
  if (r.uses >= r.maxUses) return "used";
  if (r.expiresAt && r.expiresAt.getTime() <= now) return "expired";
  return "active";
}

/** Rows as the admin sees them: names of who minted and who used each (one query each), never the hash. */
async function views(db: Db | Tx, rows: InviteRow[], now: number): Promise<SiteInviteView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const used = await db
    .select({ inviteId: siteInviteUses.inviteId, id: users.id, name: users.displayName, at: siteInviteUses.usedAt })
    .from(siteInviteUses)
    .innerJoin(users, eq(users.id, siteInviteUses.userId))
    .where(inArray(siteInviteUses.inviteId, ids))
    .orderBy(asc(siteInviteUses.usedAt), asc(users.id));
  const makers = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
  const names = new Map(
    makers.length ? (await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, makers))).map((u) => [u.id, u.name]) : [],
  );
  return rows.map((r) => {
    const state = stateOf(r, now);
    return {
      id: r.id,
      ...(r.note ? { note: r.note } : {}),
      maxUses: r.maxUses,
      uses: r.uses,
      usesLeft: state === "active" ? r.maxUses - r.uses : 0,
      ...(r.expiresAt ? { expiresAt: r.expiresAt.toISOString() } : {}),
      ...(r.revokedAt ? { revokedAt: r.revokedAt.toISOString() } : {}),
      createdAt: r.createdAt.toISOString(),
      createdBy: r.createdBy ? { id: r.createdBy, name: names.get(r.createdBy) ?? "(gone)" } : null,
      usedBy: used.filter((u) => u.inviteId === r.id).map((u) => ({ id: u.id, name: u.name, at: u.at.toISOString() })),
      state,
    };
  });
}

function wholeIn(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new HttpError(400, `${field} must be a number`);
  if (!Number.isInteger(v)) throw new HttpError(400, `${field} must be a whole number`);
  if (v < min || v > max) throw new HttpError(400, `${field} must be between ${min} and ${max}`);
  return v;
}

/** The mint request checked and worded (the route's schema checks types only; the CLI calls this too). */
export function checkMint(req: CreateSiteInviteRequest): { uses: number; days: number | null; note: string | null } {
  const uses = req.uses === undefined ? 1 : wholeIn(req.uses, "uses", 1, SITE_INVITE_MAX_USES);
  const days = req.expiresInDays === undefined ? null : wholeIn(req.expiresInDays, "expiresInDays", 1, SITE_INVITE_MAX_DAYS);
  if (req.note !== undefined && typeof req.note !== "string") throw new HttpError(400, "note must be text");
  const note = req.note?.trim() || null;
  if (note && note.length > SITE_INVITE_NOTE_MAX) throw new HttpError(400, `Notes max out at ${SITE_INVITE_NOTE_MAX} characters`);
  return { uses, days, note };
}

/**
 * Mint one invite. `actor` null: the shell (cli/invite.ts), which has no audit actor (audit_log needs one; the shell is
 * the record, as for make-admin). An admin's mint is audited `site_invite.create`, target `site_invite:<id>`: ids only,
 * never the code or the note. Returns the code this once, formatted for reading.
 */
export async function mintSiteInvite(db: Db, actor: Actor | null, req: CreateSiteInviteRequest, now: number, meta: RequestMeta = {}): Promise<CreatedSiteInvite> {
  const { uses, days, note } = checkMint(req);
  for (let attempt = 0; ; attempt++) {
    const code = newInviteCode();
    try {
      const row = await db.transaction(async (tx) => {
        const [r] = await tx
          .insert(siteInvites)
          .values({
            codeHash: hashInviteCode(code), note, maxUses: uses, createdBy: actor?.id ?? null, createdAt: new Date(now),
            expiresAt: days === null ? null : new Date(now + days * DAY_MS),
          })
          .returning();
        if (actor) {
          await tx.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action: "site_invite.create", target: `site_invite:${r.id}`, ip: meta.ip, at: stampAt(now) });
        }
        return r;
      });
      return { invite: (await views(db, [row], now))[0], code: formatInviteCode(code) };
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      // Two codes with one hash: 2^-100 a pair; one retry, then the error stands.
      if (attempt === 0 && (e?.code === "23505" || e?.cause?.code === "23505")) continue;
      throw err;
    }
  }
}

/** Every invite, newest first (at most SITE_INVITES_LIST_MAX). */
export async function listSiteInvites(db: Db, now: number): Promise<SiteInviteView[]> {
  const rows = await db.select().from(siteInvites).orderBy(desc(siteInvites.createdAt), desc(siteInvites.id)).limit(SITE_INVITES_LIST_MAX);
  return views(db, rows, now);
}

/**
 * Revoke: no use is taken after it (a sign-up in flight that already took its use keeps it). The same call again
 * changes, audits and announces nothing (the house rule) and answers the same view. Unknown or malformed id: 404.
 */
export async function revokeSiteInvite(db: Db, actor: Actor, rawId: string, now: number, meta: RequestMeta): Promise<SiteInviteView> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw new HttpError(404, INVITE_NOT_FOUND);
  const row = await db.transaction(async (tx) => {
    const [changed] = await tx
      .update(siteInvites)
      .set({ revokedAt: new Date(now) })
      .where(and(eq(siteInvites.id, id), isNull(siteInvites.revokedAt)))
      .returning();
    if (changed) {
      await tx.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action: "site_invite.revoke", target: `site_invite:${id}`, ip: meta.ip, at: stampAt(now) });
      return changed;
    }
    const [already] = await tx.select().from(siteInvites).where(eq(siteInvites.id, id)).limit(1);
    if (!already) throw new HttpError(404, INVITE_NOT_FOUND);
    return already;
  });
  return (await views(db, [row], now))[0];
}

/**
 * In the sign-up's transaction: take one use of the code, or null when it can't be used (no such code, revoked, used
 * up, expired as of `now`). One conditional UPDATE: on Postgres a second sign-up racing for the last use waits on the row
 * lock and then finds `uses < max_uses` false, so two can't both take it. The caller rolls back on any later failure
 * (an email already used), which gives the use back.
 */
export async function takeSiteInvite(tx: Tx, rawCode: unknown, now: number): Promise<string | null> {
  const hash = codeHashOf(rawCode);
  if (!hash) return null;
  const [row] = await tx
    .update(siteInvites)
    .set({ uses: sql`${siteInvites.uses} + 1` })
    .where(and(
      eq(siteInvites.codeHash, hash),
      isNull(siteInvites.revokedAt),
      lt(siteInvites.uses, siteInvites.maxUses),
      or(isNull(siteInvites.expiresAt), gt(siteInvites.expiresAt, new Date(now))),
    ))
    .returning({ id: siteInvites.id });
  return row?.id ?? null;
}

/** In the same transaction, after the user row exists: who used it (the admin list), and the audit row (ids only). */
export async function recordSiteInviteUse(tx: Tx, inviteId: string, userId: string, meta: RequestMeta, clock: Clocked): Promise<void> {
  const at = stamp(clock); // the sign-up's time on the app clock (the code itself was checked on the invite clock)
  await tx.insert(siteInviteUses).values({ inviteId, userId, usedAt: at });
  await tx.insert(auditLog).values({ actorType: "user", actorId: userId, action: "site_invite.use", target: `site_invite:${inviteId}`, ip: meta.ip, at });
}
