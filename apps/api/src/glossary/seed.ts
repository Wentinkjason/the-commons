// What: the GLOSSARY's starting list (packages/shared GLOSSARY_SEED) into the database, at every start (app.ts, onReady):
// each term whose slug the glossary doesn't have yet goes in with its also-called names, then every related pair whose
// two terms both came from this run's inserts or already exist (stored once, a < b; a pair already there is skipped).
// A STARTUP SEED THAT ONLY INSERTS MISSING SLUGS, not a migration, and why:
//   - the migrations are drizzle-kit's own output with no hand-written SQL (forums/sweep.ts made the same call);
//   - a slug is never changed once made and a term is never deleted (an editor RETIRES it: retired_at), so "missing slug"
//     means "never seeded and never added": an editor's edit, a rename and a retirement all stand, forever;
//   - the list can grow: a new entry in glossary-seed.ts goes in at the next start, and nothing else moves.
//   An also-called name the database already has (on any term: an editor may have moved it) is skipped, as is a seed term
//   whose name a member's term already took (its slug stays missing; the next start tries again and skips again, quietly).
// Who: the starting list's terms have no adder (added_by null: the page says "from the starting list").
// How to tell it works: glossary/glossary.test.ts ("the seed": every term in once; a second run inserts nothing; an edited
// term and a retired one are left alone; a related link both ways).
// What makes it stale: two API processes starting at once (the unique indexes make the loser insert nothing), a seed entry
// renamed (its slug is its identity: a new slug is a new term).
import type { FastifyBaseLogger } from "fastify";
import { inArray, sql } from "drizzle-orm";
import { GLOSSARY_SEED, normalTerm, type GlossarySeedTerm } from "@commons/shared";
import { glossaryAliases, glossaryRelated, glossaryTerms } from "../db/schema.js";
import type { Ctx } from "../core/common.js";
import { stamp } from "../core/clock.js";

const tight = (s: string) => normalTerm(s).replace(/ /g, "");

/** Inserts the missing slugs of `list` (default GLOSSARY_SEED); returns how many terms went in. Never updates a row. */
export async function seedGlossary(ctx: Ctx, list: readonly GlossarySeedTerm[] = GLOSSARY_SEED): Promise<number> {
  return ctx.db.transaction(async (tx) => {
    const have = await tx.select({ id: glossaryTerms.id, slug: glossaryTerms.slug, name: glossaryTerms.name }).from(glossaryTerms);
    const bySlug = new Map(have.map((r) => [r.slug, r.id]));
    const names = new Set(have.map((r) => tight(r.name)));
    const aliasRows = await tx.select({ name: glossaryAliases.name }).from(glossaryAliases);
    const aliases = new Set(aliasRows.map((r) => tight(r.name)));
    const at = stamp(ctx);
    // Three statements whatever the list's length (every app start runs this, every test's app too).
    const missing: GlossarySeedTerm[] = [];
    for (const t of list) {
      const k = tight(t.name);
      if (bySlug.has(t.slug) || names.has(k) || aliases.has(k)) continue;
      names.add(k);
      missing.push(t);
    }
    if (!missing.length) return 0;
    const rows = await tx.insert(glossaryTerms).values(missing.map((t) => ({
      slug: t.slug, name: t.name, meaning: t.meaning, example: t.example, notConfused: t.notConfused ?? "", addedAt: at, changedAt: at,
    }))).onConflictDoNothing().returning({ id: glossaryTerms.id, slug: glossaryTerms.slug });
    for (const r of rows) bySlug.set(r.slug, r.id);
    const inserted = new Set(rows.map((r) => r.slug));
    const aliasValues: { termId: string; name: string; community: string | null; position: number }[] = [];
    for (const t of missing) {
      const termId = bySlug.get(t.slug);
      if (!termId || !inserted.has(t.slug)) continue;
      let position = 0;
      for (const al of t.alsoCalled ?? []) {
        const k = tight(al.name);
        if (aliases.has(k) || names.has(k)) continue;
        aliases.add(k);
        aliasValues.push({ termId, name: al.name, community: al.community, position: position++ });
      }
    }
    if (aliasValues.length) await tx.insert(glossaryAliases).values(aliasValues.map((v) => ({ ...v, addedAt: at }))).onConflictDoNothing();
    const added = rows.length;
    if (!added) return 0;
    // Related pairs, stored once (a < b): every seed pair whose two terms exist now; one already there is skipped.
    const pairs = new Map<string, { termA: string; termB: string }>();
    for (const t of list) {
      const from = bySlug.get(t.slug);
      for (const r of t.related ?? []) {
        const to = bySlug.get(r);
        if (!from || !to || from === to) continue;
        const [termA, termB] = from < to ? [from, to] : [to, from];
        pairs.set(`${termA}:${termB}`, { termA, termB });
      }
    }
    if (pairs.size) await tx.insert(glossaryRelated).values([...pairs.values()]).onConflictDoNothing();
    return added;
  });
}

/** At start: the seed, logged; a failure is logged and never fails startup (it is tried again at the next start). */
export async function startGlossarySeed(ctx: Ctx, log?: FastifyBaseLogger): Promise<void> {
  try {
    const n = await seedGlossary(ctx);
    if (n && log) log.info({ terms: n }, "glossary: starting terms written");
  } catch (err) {
    log?.error({ err }, "glossary seed failed; it is tried again at the next start");
  }
}

// Kept for the tests: the seed's slugs present in the database (a quick count without loading the terms).
export async function seededSlugs(ctx: Ctx): Promise<number> {
  const slugs = GLOSSARY_SEED.map((t) => t.slug);
  const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(glossaryTerms).where(inArray(glossaryTerms.slug, slugs));
  return Number(n);
}
