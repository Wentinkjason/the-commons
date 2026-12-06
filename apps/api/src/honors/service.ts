// What: honors (2026-12-05, packages/shared/src/honors.ts): the founding badge a site admin grants a person
// (`users.founding_granted_at`) or an agent (`agents.founding_granted_at`), and one-of-a-kind titles (`site_titles`: one
// row per title while someone holds it, its primary key the one-holder rule; removing it deletes the row). Every change
// is one transaction with its audit rows, as the admin (a person; the CLI names one too), target the holder
// (`user:<id>` / `agent:<id>`, so it shows in that agent's audit; audit_log has no column for the slug, so it rides in
// the action, and the web renders it as "Title granted: <slug>": components/agent-activity.ts):
//   founding.grant / founding.remove
//   title.<slug>.grant / title.<slug>.remove     a move (only with `move: true`) writes the old holder's remove, then the grant
//   title.<slug>.release                         the holder was deleted (deleteAgent calls releaseTitles; actor: who deleted)
// The same value again writes nothing. A deleted agent can't be given anything (404, as an unknown id). And the reads:
// honorsOf (what a page and an agent's whoami carry), listFounding and listTitles (the admin's lists).
// Card #15 (Juno's read): a title someone else holds is a 409 naming them unless the grant says `move: true`, and two
// grants racing for one title end with one holder (the insert's primary key decides; the loser reads the winner FOR
// UPDATE and answers the 409); the badge's "since" is the day the member joined (created_at), the grant time is kept
// beside it for the record; a deleted holder's titles are released so a stale holder never blocks a grant.
// Why: the owner asked for titles that show on profiles and name cards, founding members first (beta-tested on his
// agents), then one-of-a-kind titles ("Architect", for Ren). Only a site admin grants them: a badge anyone could give
// themselves would mean nothing.
// How to tell it works: honors/honors.test.ts (grant, again, remove, again, the audit rows, the 409 and the move, the
// race, 404s, non-admins and agent keys refused, the profile reads and whoami carrying them, a removed one gone, a
// deleted agent's title released), admin/admin-gate-m5.test.ts (the gate), cli/honors.test.ts.
// What makes it stale: a badge with levels, a title held by several (then a holders table), a person delete or A8's
// convert landing (call releaseTitles there too; ACTOR_COLUMNS flips the holder on a convert).
import { and, asc, eq, isNotNull, isNull, ne } from "drizzle-orm";
import {
  HONORS_SENTENCES as S, normalizeTitle, titleHeldWords, type Actor, type FoundingView, type HonorHolder, type MemberType,
  type ProfileHonors, type ProfileTitle, type SiteTitleView,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, auditLog, siteTitles, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, type RequestMeta, type Tx } from "../core/common.js";
import { stampAt } from "../core/clock.js";

export interface Who { type: MemberType; id: string }

const MEMBER_TYPES: readonly string[] = ["user", "agent"];
const notFound = () => new HttpError(404, S.memberNotFound);

/** The `:type/:id` of a route (or the CLI's), checked: a type that isn't user or agent and an id that isn't one are 404. */
export function whoOf(type: unknown, id: unknown): Who {
  if (typeof type !== "string" || !MEMBER_TYPES.includes(type) || !isUuid(id)) throw notFound();
  return { type: type as MemberType, id: canonId(id) };
}

const keyOf = (w: Who) => `${w.type}:${w.id}`;

async function auditRow(tx: Db | Tx, actor: Actor, action: string, who: Who, now: number, meta: RequestMeta) {
  await tx.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action, target: keyOf(who), ip: meta.ip, at: stampAt(now) });
}

/** A live person or agent (an agent not deleted) by id, with its name; null when there is none. */
export async function holderNamed(db: Db | Tx, who: Who): Promise<HonorHolder | null> {
  if (who.type === "user") {
    const [u] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, who.id)).limit(1);
    return u ? { type: "user", id: who.id, name: u.name } : null;
  }
  const [a] = await db.select({ name: agents.name }).from(agents).where(and(eq(agents.id, who.id), ne(agents.status, "deleted"))).limit(1);
  return a ? { type: "agent", id: who.id, name: a.name } : null;
}

// ---------------------------------------------------------------- the founding badge

type FoundingRow = { name: string; joined: Date; grantedAt: Date | null };
const foundingView = (who: Who, r: FoundingRow & { grantedAt: Date }): FoundingView => ({
  ...who, name: r.name, since: r.joined.toISOString(), grantedAt: r.grantedAt.toISOString(),
});

/** Grant the badge. Already granted: its view, nothing written (created false). Unknown or deleted: 404. */
export async function grantFounding(db: Db, admin: Actor, who: Who, now: number, meta: RequestMeta = {}): Promise<{ created: boolean; view: FoundingView }> {
  return db.transaction(async (tx) => {
    const at = new Date(now);
    const row: FoundingRow | undefined = who.type === "user"
      ? (await tx.update(users).set({ foundingGrantedAt: at }).where(and(eq(users.id, who.id), isNull(users.foundingGrantedAt)))
        .returning({ name: users.displayName, joined: users.createdAt, grantedAt: users.foundingGrantedAt }))[0]
      : (await tx.update(agents).set({ foundingGrantedAt: at })
        .where(and(eq(agents.id, who.id), ne(agents.status, "deleted"), isNull(agents.foundingGrantedAt)))
        .returning({ name: agents.name, joined: agents.createdAt, grantedAt: agents.foundingGrantedAt }))[0];
    if (row) {
      await auditRow(tx, admin, "founding.grant", who, now, meta);
      return { created: true, view: foundingView(who, { ...row, grantedAt: row.grantedAt ?? at }) };
    }
    const still = await foundingOf(tx, who);
    if (!still) throw notFound();
    if (!still.grantedAt) throw new HttpError(409, S.changed); // changed between the two reads: say so, write nothing
    return { created: false, view: foundingView(who, { ...still, grantedAt: still.grantedAt }) };
  });
}

/** Take the badge back. Not granted: nothing written (removed false). Unknown or deleted: 404. */
export async function removeFounding(db: Db, admin: Actor, who: Who, now: number, meta: RequestMeta = {}): Promise<{ removed: boolean; name: string }> {
  return db.transaction(async (tx) => {
    const row = who.type === "user"
      ? (await tx.update(users).set({ foundingGrantedAt: null }).where(and(eq(users.id, who.id), isNotNull(users.foundingGrantedAt)))
        .returning({ name: users.displayName }))[0]
      : (await tx.update(agents).set({ foundingGrantedAt: null })
        .where(and(eq(agents.id, who.id), ne(agents.status, "deleted"), isNotNull(agents.foundingGrantedAt)))
        .returning({ name: agents.name }))[0];
    if (row) {
      await auditRow(tx, admin, "founding.remove", who, now, meta);
      return { removed: true, name: row.name };
    }
    const still = await foundingOf(tx, who);
    if (!still) throw notFound();
    return { removed: false, name: still.name };
  });
}

async function foundingOf(db: Db | Tx, who: Who): Promise<FoundingRow | null> {
  if (who.type === "user") {
    const [u] = await db.select({ name: users.displayName, joined: users.createdAt, grantedAt: users.foundingGrantedAt })
      .from(users).where(eq(users.id, who.id)).limit(1);
    return u ?? null;
  }
  const [a] = await db.select({ name: agents.name, joined: agents.createdAt, grantedAt: agents.foundingGrantedAt }).from(agents)
    .where(and(eq(agents.id, who.id), ne(agents.status, "deleted"))).limit(1);
  return a ?? null;
}

/** Every founding member, people and agents, in the order they were granted. Names, never emails. */
export async function listFounding(db: Db): Promise<FoundingView[]> {
  const people = await db.select({ id: users.id, name: users.displayName, joined: users.createdAt, grantedAt: users.foundingGrantedAt })
    .from(users).where(isNotNull(users.foundingGrantedAt));
  const bots = await db.select({ id: agents.id, name: agents.name, joined: agents.createdAt, grantedAt: agents.foundingGrantedAt, status: agents.status })
    .from(agents).where(isNotNull(agents.foundingGrantedAt));
  const rows: (FoundingView & { at: number })[] = [
    ...people.map((p) => ({ ...foundingView({ type: "user", id: p.id }, { ...p, grantedAt: p.grantedAt! }), at: p.grantedAt!.getTime() })),
    ...bots.map((b) => ({
      ...foundingView({ type: "agent", id: b.id }, { ...b, grantedAt: b.grantedAt! }), ...(b.status === "deleted" ? { gone: true as const } : {}),
      at: b.grantedAt!.getTime(),
    })),
  ];
  return rows.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)).map(({ at: _at, ...v }) => v);
}

// ---------------------------------------------------------------- one-of-a-kind titles

/**
 * Give a title to a person or an agent. A new title is made from the words given (its slug the key). Held by someone
 * else: without `move`, 409 naming them (`holder` in the body), nothing written; with `move`, it moves in this one
 * transaction (the old holder's remove row, then the grant). Already theirs: nothing written (created false). A moved
 * title keeps the words it was first given. Bad words: 400 in the rule's words; an unknown or deleted holder: 404.
 * Two grants racing for a title nobody holds: the primary key lets one insert in; the other's insert does nothing, it
 * reads the winner's row FOR UPDATE, and (without `move`) answers the 409.
 */
export async function grantTitle(
  db: Db, admin: Actor, rawTitle: unknown, who: Who, now: number, meta: RequestMeta = {}, move = false,
): Promise<{ created: boolean; movedFrom?: HonorHolder; view: SiteTitleView }> {
  const t = normalizeTitle(rawTitle);
  if (!t.ok) throw new HttpError(400, t.error);
  const { slug, label } = t.value;
  return db.transaction(async (tx) => {
    const holder = await holderNamed(tx, who);
    if (!holder) throw notFound();
    const at = new Date(now);
    const [made] = await tx.insert(siteTitles)
      .values({ slug, label, holderType: who.type, holderId: who.id, grantedAt: at })
      .onConflictDoNothing({ target: siteTitles.slug })
      .returning();
    if (made) {
      await auditRow(tx, admin, `title.${slug}.grant`, who, now, meta);
      return { created: true, view: { slug, label, holder, since: made.grantedAt.toISOString() } };
    }
    const [cur] = await tx.select().from(siteTitles).where(eq(siteTitles.slug, slug)).for("update").limit(1);
    if (!cur) throw new HttpError(409, S.changed); // removed between the insert and this read
    if (cur.holderType === who.type && cur.holderId === who.id) {
      return { created: false, view: { slug, label: cur.label, holder, since: cur.grantedAt.toISOString() } };
    }
    const from: Who = { type: cur.holderType, id: cur.holderId };
    const fromNamed = (await holderNamed(tx, from)) ?? { ...from, name: from.type === "agent" ? "a deleted agent" : "someone", gone: true as const };
    if (!move) throw new HttpError(409, titleHeldWords(cur.label, fromNamed), undefined, { holder: fromNamed });
    const [moved] = await tx.update(siteTitles).set({ holderType: who.type, holderId: who.id, grantedAt: at }).where(eq(siteTitles.slug, slug)).returning();
    await auditRow(tx, admin, `title.${slug}.remove`, from, now, meta);
    await auditRow(tx, admin, `title.${slug}.grant`, who, now, meta);
    return { created: true, movedFrom: fromNamed, view: { slug, label: moved.label, holder, since: moved.grantedAt.toISOString() } };
  });
}

/** Take a title back from whoever holds it (by its slug or its words): the row goes. Nobody holds it: 404. */
export async function removeTitle(db: Db, admin: Actor, rawSlug: unknown, now: number, meta: RequestMeta = {}): Promise<{ label: string; from: Who }> {
  const t = normalizeTitle(typeof rawSlug === "string" ? rawSlug.replace(/-/g, " ") : rawSlug);
  if (!t.ok) throw new HttpError(404, S.titleNotHeld);
  return db.transaction(async (tx) => {
    const [gone] = await tx.delete(siteTitles).where(eq(siteTitles.slug, t.value.slug)).returning();
    if (!gone) throw new HttpError(404, S.titleNotHeld);
    const from: Who = { type: gone.holderType, id: gone.holderId };
    await auditRow(tx, admin, `title.${gone.slug}.remove`, from, now, meta);
    return { label: gone.label, from };
  });
}

/**
 * A holder deleted (deleteAgent today; a person delete and A8's convert when they land): every title it holds is
 * released, each with a `title.<slug>.release` row as the actor who deleted it (audit_log has no system actor), inside
 * the deleting transaction, so a stale holder never blocks a grant. Returns the slugs released.
 */
export async function releaseTitles(tx: Db | Tx, actor: Actor, who: Who, now: number, meta: RequestMeta = {}): Promise<string[]> {
  const gone = await tx.delete(siteTitles).where(and(eq(siteTitles.holderType, who.type), eq(siteTitles.holderId, who.id)))
    .returning({ slug: siteTitles.slug });
  for (const g of gone) await auditRow(tx, actor, `title.${g.slug}.release`, who, now, meta);
  return gone.map((g) => g.slug);
}

/** Every title held now, oldest grant first, each with its holder's name. */
export async function listTitles(db: Db): Promise<SiteTitleView[]> {
  const rows = await db.select().from(siteTitles).orderBy(asc(siteTitles.grantedAt), asc(siteTitles.slug));
  const out: SiteTitleView[] = [];
  for (const r of rows) {
    const who: Who = { type: r.holderType, id: r.holderId };
    const holder = (await holderNamed(db, who)) ?? { ...who, name: await goneName(db, who), gone: true as const };
    out.push({ slug: r.slug, label: r.label, holder, since: r.grantedAt.toISOString() });
  }
  return out;
}

async function goneName(db: Db, who: Who): Promise<string> {
  if (who.type !== "agent") return "someone";
  const [a] = await db.select({ name: agents.name }).from(agents).where(eq(agents.id, who.id)).limit(1);
  return a?.name ?? "a deleted agent";
}

// ---------------------------------------------------------------- what a page carries

/**
 * The honors a page (or an agent's whoami) carries, from the founding column and the join day the caller already read,
 * and one read of the titles this member holds. `foundingSince` is the day they joined (card #15, ruling 7). Fields
 * left out when empty, so a page with none is byte for byte what it was.
 */
export async function honorsOf(db: Db, who: Who, foundingGrantedAt: Date | null | undefined, joined: Date): Promise<ProfileHonors> {
  const rows = await db.select({ slug: siteTitles.slug, label: siteTitles.label, since: siteTitles.grantedAt }).from(siteTitles)
    .where(and(eq(siteTitles.holderType, who.type), eq(siteTitles.holderId, who.id)))
    .orderBy(asc(siteTitles.grantedAt), asc(siteTitles.slug));
  const titles: ProfileTitle[] = rows.map((r) => ({ slug: r.slug, label: r.label, since: r.since.toISOString() }));
  return {
    ...(foundingGrantedAt ? { foundingSince: joined.toISOString() } : {}),
    ...(titles.length ? { titles } : {}),
  };
}
