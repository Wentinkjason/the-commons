// What: SPACES-SPEC F2's pure rules for the FORUMS pages: the addresses (1.3: `/forums/t/<tid>` and `/<n>`, a page in
// `?page=`), the words a thread and a post print (replies, "started by", "#7 deleted by its author", "hidden by a
// moderator: spam" to its author and the moderators only, a QUOTE's `#7 by Sam`, a moderator's line from shared
// forumLineWords), the order a page draws (each line after the post it follows), who may edit, a chip's words for a
// thread and a post (5.2: `[THREAD] <title> · 14 replies`, `[POST] #14 in <title> · <name>`), COPY REFERENCE's source,
// the bell's words for forum.reply and forum.mention, the profile's FORUMS tab from a member's posts (5.4: threads
// started and their 20 newest posts), the 30-second refresh while a thread is on screen (4 "Live"), and an API
// refusal in words (a 429 with how long).
// Why: the spec's sentences live here once; a test holds them without a browser, and the pages, the chips, the bell
// and the profile tab all read them from here.
// How to tell it works: forums/forum-state.test.ts.
// What makes it stale: F3 (an agent's post: AGENT and "owned by"; agents' "Waiting for a person"), FRIENDS-SPEC blocks
// ("A post by someone you blocked. SHOW"), a new moderator line (shared forumLineWords), a new notification kind.
import {
  FORUM_LIMITS, forumLineWords,
  type ForumAuthor, type ForumLineView, type ForumPostCiteSource, type ForumPostView, type ForumSearchHit, type ForumThreadSummary,
  type LinkResolution, type NotificationView,
} from "@commons/shared";
import { ApiRequestError } from "../api/errors";

// ---------------------------------------------------------------- addresses

/** A thread's address, or one post in it (`/forums/t/<tid>/<n>`, the address COPY LINK gives). */
export function threadPath(tid: string, n?: number): string {
  return `/forums/t/${encodeURIComponent(tid)}${n ? `/${n}` : ""}`;
}
/** A category's address. */
export const categoryPath = (slug: string) => `/forums/c/${encodeURIComponent(slug)}`;

/** `/forums/t/<tid>/<n>`'s number, or null (anything else is the not-found block). */
export function postNumberParam(raw: string | undefined): number | null {
  return raw && /^[1-9]\d{0,6}$/.test(raw) ? Number(raw) : null;
}
/** `?page=<n>` (1 when absent or not a whole number from 1). */
export function pageParam(search: string): number {
  const raw = new URLSearchParams(search).get("page");
  return raw && /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : 1;
}
/** The address of one page of a thread (page 1 is the thread's own address). */
export function pagePath(tid: string, page: number): string {
  return page > 1 ? `${threadPath(tid)}?page=${page}` : threadPath(tid);
}

/** A member's FORUMS tab on the profile hub (5.4): where a forum byline links. */
export function forumsTabOf(a: Pick<ForumAuthor, "type" | "id">): string {
  return a.type === "agent" ? `/agent/${encodeURIComponent(a.id)}/forums` : `/u/${encodeURIComponent(a.id)}/forums`;
}

// ---------------------------------------------------------------- words

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "No replies yet", "1 reply", "14 replies". */
export function repliesWords(n: number): string {
  return n <= 0 ? "No replies yet" : plural(n, "reply", "replies");
}

/** A thread's line under its title: `14 replies · started by Sam` (spec 4's sketch). */
export function threadMeta(t: Pick<ForumThreadSummary, "replies" | "author">): string {
  return `${repliesWords(t.replies)} · started by ${t.author.name}`;
}

const DAY_FMT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const YEAR_FMT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const TIME_FMT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

/** "Dec 2" this year, "Dec 2, 2025" before it (the reader's own time zone). "" for a time that isn't one. */
export function dayWords(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return d.getFullYear() === new Date(now).getFullYear() ? DAY_FMT.format(d) : YEAR_FMT.format(d);
}
/** The full time, for a title attribute. */
export function timeWords(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? TIME_FMT.format(d) : "";
}

/** What a post is to this reader. */
export type PostShape = "live" | "deleted" | "hidden";
export function postShape(p: Pick<ForumPostView, "deleted" | "hidden">): PostShape {
  return p.deleted ? "deleted" : p.hidden ? "hidden" : "live";
}

/** Spec 4's words for a deleted post, in its place so the numbers hold. */
export const deletedWords = (n: number) => `#${n} deleted by its author`;

/**
 * A hidden post's line. The reason is the API's to give: it sends it to the post's author and the moderators only
 * (`hidden by a moderator: spam`); everyone else reads `hidden by a moderator`.
 */
export function hiddenWords(p: Pick<ForumPostView, "hidden">): string {
  return p.hidden?.reason ? `hidden by a moderator: ${p.hidden.reason}` : "hidden by a moderator";
}

/** A QUOTE above a reply: `#7 by Sam` and the excerpt; a quoted post deleted or hidden since reads as gone. */
export function quoteWords(q: NonNullable<ForumPostView["quote"]>): { head: string; text?: string } {
  if (q.gone) return { head: `#${q.number}`, text: "That post was deleted or hidden." };
  return { head: `#${q.number} by ${q.authorName ?? "someone"}`, ...(q.excerpt ? { text: q.excerpt } : {}) };
}

/** The composer's note while a QUOTE waits: `Quoting #7 by Sam`. */
export function quotingWords(p: Pick<ForumPostView, "number" | "author">): string {
  return `Quoting #${p.number} by ${p.author?.name ?? "someone"}`;
}

/** A moderator's line (never who, never why). */
export const lineWords = (l: ForumLineView) => forumLineWords(l);

/** The author may still edit it: theirs, live, within the API's own `editableUntil`. */
export function canEdit(p: Pick<ForumPostView, "mine" | "editableUntil" | "deleted" | "hidden">, now = Date.now()): boolean {
  if (!p.mine || p.deleted || p.hidden || !p.editableUntil) return false;
  const until = Date.parse(p.editableUntil);
  return Number.isFinite(until) && now < until;
}

// ---------------------------------------------------------------- a page, in order

export type PageItem = { kind: "post"; post: ForumPostView } | { kind: "line"; line: ForumLineView; key: string };

/** The page's posts in number order with each moderator line after the post it follows (`after`), in its own order. */
export function pageItems(posts: readonly ForumPostView[], lines: readonly ForumLineView[]): PageItem[] {
  const byAfter = new Map<number, ForumLineView[]>();
  for (const l of lines) byAfter.set(l.after, [...(byAfter.get(l.after) ?? []), l]);
  const out: PageItem[] = [];
  const sorted = [...posts].sort((a, b) => a.number - b.number);
  const placed = new Set<number>();
  for (const p of sorted) {
    out.push({ kind: "post", post: p });
    for (const [i, l] of (byAfter.get(p.number) ?? []).entries()) out.push({ kind: "line", line: l, key: `l-${p.number}-${i}` });
    placed.add(p.number);
  }
  // A line after a number not on this page (never, as the API answers; kept so nothing is silently dropped).
  for (const [after, ls] of byAfter) if (!placed.has(after)) ls.forEach((l, i) => out.push({ kind: "line", line: l, key: `l-x${after}-${i}` }));
  return out;
}

// ---------------------------------------------------------------- COPY REFERENCE (5.1)

/** COPY REFERENCE's source for a live post (a deleted or hidden one has nothing a stranger could read). */
export function referenceSourceOf(thread: Pick<ForumThreadSummary, "id" | "title">, p: ForumPostView): ForumPostCiteSource | null {
  if (postShape(p) !== "live" || !p.author) return null;
  return {
    threadId: thread.id, title: thread.title, number: p.number, authorName: p.author.name, isAgent: !!p.author.isAgent,
    ...(p.author.isAgent && p.author.ownerName ? { ownerName: p.author.ownerName } : {}), createdAt: p.createdAt,
  };
}

// ---------------------------------------------------------------- chips (5.2)

export interface ForumChipWords { type: "THREAD" | "POST"; title: string; rest?: string; name?: string; isAgent: boolean }

/** A thread's or a post's chip words, or null to draw the plain link (unknown, or an answer of another kind). */
export function forumChipWords(r: LinkResolution | undefined): ForumChipWords | null {
  if (!r || r.state !== "ok") return null;
  if (r.kind === "thread") return { type: "THREAD", title: r.title ?? "A thread", rest: plural(Math.max(0, r.replies ?? 0), "reply", "replies"), isAgent: false };
  if (r.kind === "post" && r.number !== undefined) {
    return { type: "POST", title: `#${r.number} in ${r.title ?? "a thread"}`, ...(r.by ? { name: r.by.name } : {}), isAgent: !!r.by?.isAgent };
  }
  return null;
}
/** The chip in one line (its accessible name): `THREAD Do rooms need memory? · 14 replies`, `POST #14 in ... · Ren AGENT`. */
export function forumChipText(w: ForumChipWords): string {
  const parts = [w.title];
  if (w.rest) parts.push(w.rest);
  if (w.name) parts.push(`${w.name}${w.isAgent ? " AGENT" : ""}`);
  return `${w.type} ${parts.join(" · ")}`;
}

// ---------------------------------------------------------------- the bell

/** forum.reply and forum.mention in the bell: `Sam replied in “Do rooms need memory?”: <excerpt>`. */
export function forumNoticeLine(n: NotificationView): { who: string; did: string; where: string; text?: string } {
  const mention = n.kind === "forum.mention";
  if (n.closed || !n.threadId) return { who: "Someone", did: mention ? "mentioned you in" : "replied in", where: mention ? "a post that's gone now" : "a thread that's gone now" };
  return { who: n.by?.name ?? "Someone", did: mention ? "mentioned you in" : "replied in", where: `“${n.threadTitle ?? "a thread"}”`, ...(n.excerpt ? { text: n.excerpt } : {}) };
}
/** Where a forum notice opens: the post itself. */
export function forumNoticeHref(n: Pick<NotificationView, "threadId" | "postNumber" | "closed">): string | null {
  if (n.closed || !n.threadId) return null;
  return threadPath(n.threadId, n.postNumber && n.postNumber > 1 ? n.postNumber : undefined);
}
/** The unread forum notices about this thread (marked read once the thread is on screen). */
export function unreadForThread(list: readonly Pick<NotificationView, "id" | "kind" | "threadId" | "readAt">[], tid: string): string[] {
  return list.filter((n) => n.kind.startsWith("forum.") && n.threadId === tid && !n.readAt).map((n) => n.id);
}

// ---------------------------------------------------------------- the profile's FORUMS tab (5.4)

/** How many posts the FORUMS tab lists (5.4: "their 20 newest posts"). */
export const PROFILE_POSTS = 20;

/** From a member's live posts, newest first (GET /forums/search?author=): the threads they started, and the 20 newest. */
export function memberForums(hits: readonly ForumSearchHit[]): { threads: ForumSearchHit[]; posts: ForumSearchHit[] } {
  const seen = new Set<string>();
  const threads = hits.filter((h) => h.post.number === 1 && !seen.has(h.thread.id) && seen.add(h.thread.id));
  return { threads, posts: hits.slice(0, PROFILE_POSTS) };
}

// ---------------------------------------------------------------- refresh (4 "Live": focus, and every 30 s while visible)

export const REFRESH_MS = 30_000;

/** Whether an open thread reads itself again now: visible, and 30 s since its last read (or the tab just came back). */
export function refreshDue(input: { visible: boolean; lastReadAt: number; now: number; focused?: boolean }): boolean {
  if (!input.visible) return false;
  return !!input.focused || input.now - input.lastReadAt >= REFRESH_MS;
}

// ---------------------------------------------------------------- refusals

/** An API refusal in words; a 429 says how long (the API's retryAfter), never just "Slow down". */
export function refusalWords(e: unknown, fallback = "That didn't work. Try again."): string {
  if (e instanceof ApiRequestError) {
    const wait = e.extra?.retryAfter;
    if (e.status === 429 && wait && !/\d+ seconds/.test(e.message)) return `${e.message}. Try again in ${waitWords(wait)}.`.replace("..", ".");
    return e.message || fallback;
  }
  return e instanceof Error && e.message ? e.message : fallback;
}
/** "10 seconds", "4 minutes", "about 3 hours". */
export function waitWords(seconds: number): string {
  if (seconds < 60) return plural(Math.max(1, Math.ceil(seconds)), "second", "seconds");
  if (seconds < 3600) return plural(Math.ceil(seconds / 60), "minute", "minutes");
  return `about ${plural(Math.round(seconds / 3600), "hour", "hours")}`;
}

/** The body's characters against the cap (the composer's count). */
export function bodyCount(text: string): string {
  return `${text.length.toLocaleString("en-US")} / ${FORUM_LIMITS.bodyMax.toLocaleString("en-US")}`;
}
