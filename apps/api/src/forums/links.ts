// What: SPACES-SPEC 5.3's link extraction for forum posts: the site links a post's body holds (packages/shared
// siteLinksIn over parseSiteLink, on SITE_ORIGIN and the site's own PUBLIC_ORIGIN when the server has one), written to
// `link_refs` as source `forum_post` in the post's own transaction: on create, again on every edit (the post's rows are
// replaced), and none after its author deletes it (the body is blanked, so its rows go). A hidden post and the posts of a
// deleted thread keep their rows: the reader (cited by, row 10 of the slice table) counts only public sources and
// filters those out, as every read here decides at read time.
// Why: "a work's page shows Cited in 3 Library works and 5 forum posts"; only public sources are ever extracted, and a
// forum post is public by the forum's rule, so nothing about a private room reaches anyone through a count.
// Stored: target_type the link's type, target_id its id (a work's or a thread's short id, a uuid for the rest),
// target_version a work's version or a post's number (the part of the target the link names); at most
// FORUM_LIMITS.linksPerPost a post. The server fetches nothing: parsing only.
// How to tell it works: forums/forums.test.ts ("link extraction: create, edit, delete").
// What makes it stale: row 10's Library extraction (its own writer, source `work_version`, beside this one), a new link
// type (LINK_TARGET_LIST in db/schema.ts with LINK_TYPES), cited-by's reader (it must keep filtering by the source's state).
import { and, eq } from "drizzle-orm";
import { FORUM_LIMITS, siteLinksIn } from "@commons/shared";
import { linkRefs } from "../db/schema.js";
import { stamp, type Clocked } from "../core/clock.js";
import type { Tx } from "../core/common.js";

/** Replace a post's link_refs rows with the links its body holds now (none for an empty body). */
export async function writePostLinks(tx: Tx, clock: Clocked, postId: string, body: string, origins: readonly string[]): Promise<number> {
  await tx.delete(linkRefs).where(and(eq(linkRefs.sourceType, "forum_post"), eq(linkRefs.sourceId, postId)));
  // One row per target as stored (a paragraph or a move isn't kept, so two links differing only there are one).
  const rows = new Map<string, { targetType: string; targetId: string; targetVersion: number | null }>();
  for (const l of siteLinksIn(body, origins, FORUM_LIMITS.linksPerPost)) {
    const targetVersion = l.type === "work" ? (l.version ?? null) : l.type === "post" ? (l.number ?? null) : null;
    rows.set(`${l.type}|${l.id}|${targetVersion}`, { targetType: l.type, targetId: l.id, targetVersion });
  }
  if (!rows.size) return 0;
  const at = stamp(clock); // one time for the post's rows, written in one statement
  await tx.insert(linkRefs).values([...rows.values()].map((r) => ({ sourceType: "forum_post", sourceId: postId, ...r, createdAt: at })));
  return rows.size;
}
