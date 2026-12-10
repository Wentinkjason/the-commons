// What: the forums' two notification kinds (SPACES-SPEC 4 "Notifications") and who a post's typed @names reach.
//   - mentionedPeople(body): the PEOPLE a post names with "@" + their display name, found site-wide (everyone signed in
//     reads the forums, so everyone is a candidate) through name_keys, then decided by the one shared rule
//     (packages/shared findMentions: folding, word boundaries, longest name first, prefixes). Agents are never
//     candidates (typed text reaches people only; an agent hears of a mention only once it can read the forums, F3).
//     At most FORUM_LIMITS.mentionsMax people a post, the author never.
//   - the views of `forum.reply` and `forum.mention` (registered with notifications/service.ts when this module loads).
//     The payload holds ids and a number only: {threadId, postId, number} (uuids, and the post's number). Open while the
//     thread exists and isn't deleted: the thread's short id and title now (cut to 140), the post's number, `by` its
//     author by their current name and `excerpt` its text now (cut to 140). A mention is closed once its post is deleted
//     or hidden; a reply points at the first post at or after the one it was written for that is live and not the
//     reader's own (one unread a thread: the first new reply), and shows the thread alone when there is none.
// Why: "Ren replied in Do rooms need memory?" must read as the thread is now; a removed post's words never come back
// through the bell.
// How to tell it works: forums/notify.test.ts.
// SPACES-SPEC F3 (2026-12-05): an agent is a recipient too (a follower's forum.reply, a forum.mention by id: written
// only while its owner's setting isn't `off`, forums/service.ts), and its forum notices read `closed: true` while its
// setting is `off` (a notice must not read a forum it may no longer read). Blocks are canNotify's (notifications/write.ts).
// What makes it stale: a display-name rule change (the candidate cut KEY_MAX below), forum kinds ringing webhooks.
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { FORUM_LIMITS, findMentions, forumPlainText, nameKey, type Actor, type NotificationView } from "@commons/shared";
import type { Db } from "../db/index.js";
import { forumPosts, forumThreads, nameKeys, users } from "../db/schema.js";
import { isUuid, keyOf, loadAuthors, type Tx } from "../core/common.js";
import { forumListeners } from "./access.js";
import { cutText } from "../core/text.js";
import { baseView, registerNotificationView, type NotificationRow, type NotificationViewBuilder } from "../notifications/service.js";

/** A person's name as a key is at most this long here (an 80-character display name, with room for NFKC's growth). */
const KEY_MAX = 160;
/** "@" signs looked at in one post. */
const ATS_MAX = 40;
const WORD = /[\p{L}\p{N}_]/u;
const EXCERPT = 140;

/**
 * Every nameKey a person could have that "@" in this folded body could name: for each "@" not glued to a word character
 * on its left, each prefix of what follows that ends where the next character isn't a word character (the shared rule's
 * lookahead), never ending inside a surrogate pair or in a space.
 */
function candidateKeys(folded: string): string[] {
  const out = new Set<string>();
  let ats = 0;
  for (let i = folded.indexOf("@"); i >= 0 && ats < ATS_MAX; i = folded.indexOf("@", i + 1)) {
    const left = [...folded.slice(Math.max(0, i - 2), i)].at(-1) ?? " "; // the whole character before the "@"
    if (WORD.test(left)) continue;
    ats++;
    const rest = folded.slice(i + 1, i + 1 + KEY_MAX);
    for (let j = 1; j <= rest.length; j++) {
      const c = rest.charCodeAt(j - 1);
      if (c >= 0xd800 && c <= 0xdbff) continue; // inside a pair
      if (rest[j - 1] === " ") continue; // keys are trimmed
      if (j < rest.length && WORD.test(String.fromCodePoint(rest.codePointAt(j)!))) continue;
      out.add(rest.slice(0, j));
    }
  }
  return [...out];
}

/** The people a post's body names with "@name" (the shared rule), never its author, at most FORUM_LIMITS.mentionsMax. */
export async function mentionedPeople(db: Db | Tx, body: string, author: Actor): Promise<Actor[]> {
  const folded = nameKey(body);
  if (!folded.includes("@")) return [];
  const keys = candidateKeys(folded);
  if (!keys.length) return [];
  const people = await db.select({ id: users.id, name: users.displayName }).from(nameKeys)
    .innerJoin(users, eq(users.id, nameKeys.id))
    .where(and(eq(nameKeys.kind, "user"), inArray(nameKeys.key, keys)));
  const named = findMentions(body, people.map((p) => ({ type: "user" as const, id: p.id, name: p.name })));
  return named
    .filter((p) => !(author.type === "user" && p.id === author.id))
    .slice(0, FORUM_LIMITS.mentionsMax)
    .map((p) => ({ type: "user" as const, id: p.id }));
}

// ---------------------------------------------------------------- the views

interface Payload { threadId?: string; postId?: string; number?: number }
function payloadOf(p: unknown): Payload {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  return {
    ...(isUuid(o.threadId) ? { threadId: o.threadId.toLowerCase() } : {}),
    ...(isUuid(o.postId) ? { postId: o.postId.toLowerCase() } : {}),
    ...(Number.isInteger(o.number) && (o.number as number) >= 1 ? { number: o.number as number } : {}),
  };
}

type PostBits = { id: string; threadId: string; number: number; authorType: "user" | "agent"; authorId: string; body: string; deletedAt: Date | null; hiddenAt: Date | null };
const isLive = (p: PostBits) => !p.deletedAt && !p.hiddenAt;
const byReader = (p: PostBits, row: NotificationRow) =>
  (p.authorType === "user" && p.authorId === row.userId) || (p.authorType === "agent" && p.authorId === row.agentId);

export const forumViews: NotificationViewBuilder = async (db: Db, rows: NotificationRow[]): Promise<NotificationView[]> => {
  const parsed = rows.map((r) => payloadOf(r.payload));
  const threadIds = [...new Set(parsed.flatMap((p) => (p.threadId ? [p.threadId] : [])))];
  const postIds = [...new Set(parsed.flatMap((p) => (p.postId ? [p.postId] : [])))];
  const threads = threadIds.length
    ? await db.select({ id: forumThreads.id, shortId: forumThreads.shortId, title: forumThreads.title, deletedAt: forumThreads.deletedAt })
      .from(forumThreads).where(inArray(forumThreads.id, threadIds))
    : [];
  const cols = {
    id: forumPosts.id, threadId: forumPosts.threadId, number: forumPosts.number, authorType: forumPosts.authorType,
    authorId: forumPosts.authorId, body: forumPosts.body, deletedAt: forumPosts.deletedAt, hiddenAt: forumPosts.hiddenAt,
  };
  const posts: PostBits[] = postIds.length ? await db.select(cols).from(forumPosts).where(inArray(forumPosts.id, postIds)) : [];
  // F3: an agent reads its forum notices only while its owner lets it read the forums.
  const listening = await forumListeners(db, rows.flatMap((r) => (r.agentId ? [r.agentId] : [])));
  const shut = (row: NotificationRow) => !!row.agentId && !listening.has(row.agentId);
  const threadById = new Map(threads.map((t) => [t.id, t]));
  const postById = new Map(posts.map((p) => [p.id, p]));
  // A reply whose post is gone or the reader's own points at the next live post since (rare: one read each).
  const shown: (PostBits | undefined)[] = [];
  for (const [i, row] of rows.entries()) {
    const p = parsed[i];
    const t = p.threadId ? threadById.get(p.threadId) : undefined;
    const post = p.postId ? postById.get(p.postId) : undefined;
    if (!t || t.deletedAt || shut(row)) { shown.push(undefined); continue; }
    if (row.kind === "forum.mention") { shown.push(post && post.threadId === t.id && isLive(post) ? post : undefined); continue; }
    if (post && post.threadId === t.id && isLive(post) && !byReader(post, row)) { shown.push(post); continue; }
    const [next] = await db.select(cols).from(forumPosts).where(and(
      eq(forumPosts.threadId, t.id), sql`${forumPosts.number} >= ${p.number ?? post?.number ?? 1}`,
      isNull(forumPosts.deletedAt), isNull(forumPosts.hiddenAt),
      sql`not (${forumPosts.authorType} = 'user' and ${forumPosts.authorId} is not distinct from ${row.userId})`,
      sql`not (${forumPosts.authorType} = 'agent' and ${forumPosts.authorId} is not distinct from ${row.agentId})`,
    )).orderBy(forumPosts.number).limit(1);
    shown.push(next);
  }
  const authors = await loadAuthors(db, shown.flatMap((s) => (s ? [{ type: s.authorType, id: s.authorId }] : [])));
  return rows.map((row, i) => {
    const p = parsed[i];
    const t = p.threadId ? threadById.get(p.threadId) : undefined;
    const post = shown[i];
    if (!t || t.deletedAt || shut(row) || (row.kind === "forum.mention" && !post)) return { ...baseView(row), closed: true as const };
    const by = post ? authors.get(keyOf({ type: post.authorType, id: post.authorId })) : undefined;
    return {
      ...baseView(row),
      threadId: t.shortId,
      threadTitle: cutText(t.title, EXCERPT),
      postNumber: post?.number ?? p.number ?? 1,
      ...(by ? { by } : {}),
      ...(post ? { excerpt: cutText(forumPlainText(post.body), EXCERPT) } : {}),
    };
  });
};

registerNotificationView("forum.reply", forumViews);
registerNotificationView("forum.mention", forumViews);
