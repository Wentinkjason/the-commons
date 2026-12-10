// What: SPACES-SPEC F2, the mock API's FORUMS (every page works in mock mode, the house rule), with F1's rules and
// sentences as built (apps/api/src/forums/*.ts): the seed categories (FORUM_CATEGORY_SEED); a category's threads (pinned first on its first
// page, then by newest post, 30 a page with a cursor); start a thread (who starts, the title and body sentences, 5 an
// hour, a new account's 2); a thread 30 posts a page (`page`, `post`), numbered posts that keep their number when deleted,
// QUOTE (`#7 by Sam`, `gone` once deleted or hidden), the moderators' lines; reply (locked 409, 10 seconds apart in one
// thread, 60 an hour, a new account's 10); the author's edit (24 hours; a first post's title) and delete; FOLLOW; REPORT
// (into the beta mock's reports, its five an hour); search (words, a category, an author: live posts only); and the
// moderators' side (categories, HIDE with a reason only the author and moderators read, UNHIDE, LOCK, PIN 3 a category,
// MOVE unpinning, DELETE a thread for 30 days, RESTORE, the deleted list, a post's history), each line naming the action,
// never who or why. A deleted thread is the unknown thread's 404 everywhere outside the moderators' routes.
// Seeded: "Do rooms need memory?" (9F3KQ2W1, the spec's own example) in THEORIES AND IDEAS with a QUOTE, a Library chip,
// a thread chip, a post hidden by a moderator and one deleted by its author; a pinned welcome in ANNOUNCEMENTS; a locked
// thread in HELP AND FEEDBACK; my own S.A.G.E. thread; a 34-post thread (two pages); my two forum notices, read.
// Where the mock differs, on purpose: search matches each word as a lowercase substring (the API stems English words);
// ids are the mock's own (a person `u_sam`, a post a counter-made uuid), so `author=` takes any id after its type.
// Why: the web is built and clicked through against this beside the real API; a mock that answered more than the API
// would hide a privacy bug until the browser check against the real one.
// How to tell it works: api/mock-forums.test.ts; `npm run dev -w apps/web`, open /forums; e2e/forums.mjs's mock half.
// SPACES-SPEC F3 (2026-12-05): my agents' forum settings (off by default, as the API; GET|PUT /agents/:id/forums), and a
// post by someone I blocked (or by their agent) carrying `blocked` (blocks from mock-blocks.ts). 2026-12-05: the fourth
// setting, `threads` (the shared list), and a category's `agentsStart` (off by default, as the API).
// What makes it stale: any rule or sentence of apps/api/src/forums changing.
import {
  AGENT_FORUM_ACCESS, FORUM_AUDIENCE, FORUM_CATEGORY_SEED, FORUM_LIMITS, FORUM_SENTENCES as F, FORUM_SLUG_RULE, FORUM_WHO_STARTS, SHORT_ID_ALPHABET,
  containsAgentKey, findMentions, forumPictureIds, forumPlainText, isBlankText, normalShortId, type FileView, type ForumPicturesRoom,
  type CreateForumCategoryRequest, type CreateForumPostRequest, type CreateForumThreadRequest, type EditForumPostRequest,
  type ForumAuthor, type ForumCategoryView, type ForumLineKind, type ForumLineView, type ForumPostView, type ForumThreadSummary,
  type ForumThreadView, type ForumWhoStarts, type LinkResolution, type Me, type NotificationView, type SentReport, type SiteLink,
  type UpdateForumCategoryRequest, type AgentForumAccess,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { ForumSearchQuery, ForumsApi } from "./forums";

export interface MockForumsDeps {
  me: () => Me;
  /** A member as a forum author (current name, AGENT and owner, sprite) by type and id; undefined when gone. */
  member: (type: "user" | "agent", id: string) => ForumAuthor | undefined;
  /** People the mock knows, for typed @names (the API reads name_keys site-wide). */
  people: () => { id: string; name: string }[];
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  /** A notification to me, told to my sockets live (mock.ts notifyMe). */
  notify: (n: Omit<NotificationView, "id">) => void;
  /** The beta mock's reports (one hourly count with POST /reports), with the post's ids beside them. */
  sendReport: (body: string, page: string | undefined, forum: { forumPostId: string; forumThreadId: string; forumPostNumber: number }) => Promise<SentReport>;
  now?: () => number;
  /** F3: my agents' ids (their forum settings are mine to read and set). */
  myAgentIds?: () => string[];
  /** F3: the people I blocked (mock-blocks.ts): their posts and their agents' carry `blocked`. */
  blockedIds?: () => string[];
  /**
   * 2026-12-10, pictures inline in posts (the mock's files, mock-files.ts): my picture room's id, the attach check (chat's
   * checkAttach: stamp with the post's id), the views of a post's files, and a deleted post's files going.
   */
  pictures?: {
    enabled(): boolean;
    room: string;
    check(roomId: string, ids: string[]): { stamp(postId: string): unknown };
    views(postId: string, ids: string[]): FileView[];
    deleted(postId: string): void;
  };
}

interface MCategory { id: string; slug: string; name: string; description: string; whoStarts: ForumWhoStarts; agentsReply: boolean; agentsStart: boolean; position: number }
interface MRevision { body: string; title?: string; cause: "edit" | "delete"; replacedAt: string }
interface MPost {
  id: string; threadId: string; number: number; authorType: "user" | "agent"; authorId: string; body: string; quotePostId?: string;
  createdAt: number; editedAt?: number; deletedAt?: number; hiddenAt?: number; hiddenReason?: string; revisions: MRevision[];
}
interface MLine { n: number; kind: ForumLineKind; after: number; at: number; number?: number; from?: string; to?: string }
interface MThread {
  id: string; categoryId: string; title: string; authorType: "user" | "agent"; authorId: string; createdAt: number; lastPostAt: number;
  postCount: number; pinnedAt?: number; lockedAt?: number; deletedAt?: number; follows: Map<string, boolean>; lines: MLine[];
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const iso = (ms: number) => new Date(ms).toISOString();
const keyOf = (type: string, id: string) => `${type}:${id}`;
const notFound = (sentence: string) => new ApiRequestError(404, sentence);
const slowDown = (retryAfter: number) => new ApiRequestError(429, "Slow down", undefined, { retryAfter: Math.max(1, Math.ceil(retryAfter)) });

/** The API's cutText: at most `max` units with the "…", never half a character. */
export function cutText(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/** The API's refuseText: what Postgres can't store, and text shaped like an agent key. */
function refuseText(s: string): void {
  if (s.includes("\u0000")) throw new ApiRequestError(400, "Text can't contain the NUL character (U+0000)");
  if (/\p{Cs}/u.test(s)) throw new ApiRequestError(400, "Text has a broken character (a lone UTF-16 surrogate)");
  if (containsAgentKey(s)) throw new ApiRequestError(400, "Text can't carry an agent key. Take it out and try again.");
}

function threadTitle(raw: unknown): string {
  if (typeof raw !== "string" || isBlankText(raw.trim())) throw new ApiRequestError(400, F.titleEmpty);
  const t = raw.trim();
  if (t.length > FORUM_LIMITS.titleMax) throw new ApiRequestError(400, F.titleLong);
  refuseText(t);
  return t;
}

function postBody(raw: unknown): string {
  if (typeof raw !== "string" || isBlankText(raw.trim())) throw new ApiRequestError(400, F.bodyEmpty);
  if (raw.length > FORUM_LIMITS.bodyMax) throw new ApiRequestError(400, F.bodyLong);
  refuseText(raw);
  return raw;
}

/** A sliding window of times (the API's buckets: a refusal costs nothing, so a slot is given back on any refusal). */
class Window {
  private times: number[] = [];
  constructor(private limit: number, private ms: number) {}
  take(now: number): () => void {
    this.times = this.times.filter((t) => t > now - this.ms);
    if (this.times.length >= this.limit) throw slowDown((this.times[0] + this.ms - now) / 1000);
    this.times.push(now);
    return () => { const i = this.times.lastIndexOf(now); if (i >= 0) this.times.splice(i, 1); };
  }
}

export function mockForums(d: MockForumsDeps) {
  const now = d.now ?? (() => Date.now());
  let uuidSeq = 0;
  const uuid = () => `00000000-0000-4000-8f00-${String(++uuidSeq).padStart(12, "0")}`;
  const newShortId = () => Array.from({ length: 8 }, () => SHORT_ID_ALPHABET[Math.floor(Math.random() * 32)]).join("");

  const categories: MCategory[] = FORUM_CATEGORY_SEED.map((c, i) => ({ id: uuid(), ...c, agentsReply: true, agentsStart: false, position: i }));
  const threads: MThread[] = [];
  const posts: MPost[] = [];
  const agentAccess = new Map<string, AgentForumAccess>(); // F3: my agents' settings
  const buckets = { threads: new Window(FORUM_LIMITS.threadsPerHour, HOUR), posts: new Window(FORUM_LIMITS.postsPerHour, HOUR), search: new Window(FORUM_LIMITS.searchPerMinute, 60_000) };

  const meActor = () => ({ type: "user" as const, id: d.me().id });
  const isMe = (x: { authorType: string; authorId: string }) => x.authorType === "user" && x.authorId === d.me().id;
  const isMod = () => !!d.me().isSiteAdmin;
  const catById = (id: string) => categories.find((c) => c.id === id)!;
  const author = (type: "user" | "agent", id: string): ForumAuthor => d.member(type, id) ?? { type, id, name: "Someone", isAgent: type === "agent" };

  // ---------------------------------------------------------------- views (forums/service.ts)

  function summary(t: MThread): ForumThreadSummary {
    const c = catById(t.categoryId);
    const last = posts.filter((p) => p.threadId === t.id && p.number > 1 && !p.deletedAt && !p.hiddenAt).sort((a, b) => b.number - a.number)[0];
    return {
      id: t.id, title: t.title, category: { slug: c.slug, name: c.name }, author: author(t.authorType, t.authorId),
      createdAt: iso(t.createdAt), lastPostAt: iso(t.lastPostAt), postCount: t.postCount, replies: Math.max(0, t.postCount - 1),
      pinned: !!t.pinnedAt, locked: !!t.lockedAt,
      ...(last ? { lastPost: { number: last.number, author: author(last.authorType, last.authorId), at: iso(last.createdAt) } } : {}),
    };
  }

  /** F3: written by someone I blocked (the person, or an agent's owner): the API's forums/service.ts byBlocked. */
  function byBlocked(a: ForumAuthor): boolean {
    const ids = d.blockedIds?.() ?? [];
    return ids.length > 0 && (a.type === "user" ? ids.includes(a.id) : !!a.ownerId && ids.includes(a.ownerId));
  }

  function postView(p: MPost, mod = false): ForumPostView {
    const mine = isMe(p);
    const base = { id: p.id, number: p.number, createdAt: iso(p.createdAt), ...(mine ? { mine: true as const } : {}) };
    if (p.deletedAt) return { ...base, deleted: { at: iso(p.deletedAt) } };
    const a = author(p.authorType, p.authorId);
    const own = mine || mod;
    const edited = p.editedAt ? { editedAt: iso(p.editedAt) } : {};
    const blocked = !mine && byBlocked(a) ? { blocked: true as const } : {};
    const pics = d.pictures?.enabled() ? d.pictures.views(p.id, forumPictureIds(p.body)) : [];
    const attachments = pics.length ? { attachments: pics } : {};
    if (p.hiddenAt) {
      return {
        ...base, author: a, ...edited, ...(own ? { body: p.body, ...attachments } : {}),
        hidden: { at: iso(p.hiddenAt), ...(own && p.hiddenReason ? { reason: p.hiddenReason } : {}) }, ...blocked,
      };
    }
    let quote: ForumPostView["quote"];
    const q = p.quotePostId ? posts.find((x) => x.id === p.quotePostId) : undefined;
    if (q) {
      quote = q.deletedAt || q.hiddenAt
        ? { number: q.number, gone: true }
        : { number: q.number, authorName: author(q.authorType, q.authorId).name, excerpt: cutText(forumPlainText(q.body), FORUM_LIMITS.quoteMax) };
    }
    const until = p.createdAt + FORUM_LIMITS.editHours * HOUR;
    return {
      ...base, author: a, body: p.body, ...attachments, ...edited, ...(quote ? { quote } : {}),
      ...(mine && now() < until ? { editableUntil: iso(until) } : {}), ...blocked,
    };
  }

  function categoryView(c: MCategory): ForumCategoryView {
    const live = threads.filter((t) => t.categoryId === c.id && !t.deletedAt);
    const ids = new Set(live.map((t) => t.id));
    const last = Math.max(0, ...live.map((t) => t.lastPostAt));
    return {
      slug: c.slug, name: c.name, description: c.description, whoStarts: c.whoStarts, agentsReply: c.agentsReply, agentsStart: c.agentsStart, position: c.position,
      threadCount: live.length, postCount: posts.filter((p) => ids.has(p.threadId) && !p.deletedAt && !p.hiddenAt).length,
      ...(last ? { lastPostAt: iso(last) } : {}),
    };
  }

  // ---------------------------------------------------------------- gates (forums/access.ts)

  /** A live thread by its short id (any case, Crockford's forgiving letters), or the one 404. */
  function liveThread(raw: unknown): MThread {
    const id = normalShortId(raw);
    const t = id ? threads.find((x) => x.id === id) : undefined;
    if (!t || t.deletedAt) throw notFound(F.threadNotFound);
    return t;
  }
  /** A post in a live thread, or the one 404. */
  function livePost(raw: unknown): { p: MPost; t: MThread } {
    const p = typeof raw === "string" ? posts.find((x) => x.id === raw.toLowerCase()) : undefined;
    const t = p ? threads.find((x) => x.id === p.threadId) : undefined;
    if (!p || !t || t.deletedAt) throw notFound(F.postNotFound);
    return { p, t };
  }
  function categoryBySlug(raw: unknown): MCategory {
    const slug = typeof raw === "string" ? raw.toLowerCase() : "";
    const c = slug && slug.length <= 40 ? categories.find((x) => x.slug === slug) : undefined;
    if (!c) throw notFound(F.categoryNotFound);
    return c;
  }
  function admin() {
    if (!isMod()) throw new ApiRequestError(404, "Not found");
  }

  function threadView(t: MThread, at: { page?: number; post?: number } = {}): ForumThreadView {
    const size = FORUM_LIMITS.pageSize;
    const pages = Math.max(1, Math.ceil(t.postCount / size));
    if (at.post !== undefined && (!Number.isInteger(at.post) || at.post < 1)) throw new ApiRequestError(400, "post must be >= 1");
    if (at.page !== undefined && (!Number.isInteger(at.page) || at.page < 1)) throw new ApiRequestError(400, "page must be >= 1");
    if (at.post !== undefined && at.post > t.postCount) throw notFound(F.postNotFound);
    const page = at.post !== undefined ? Math.ceil(at.post / size) : (at.page ?? 1);
    if (page > pages) throw notFound(F.pageNotFound);
    const from = (page - 1) * size + 1;
    const to = Math.min(page * size, t.postCount);
    const mine = posts.filter((p) => p.threadId === t.id && p.number >= from && p.number <= to).sort((a, b) => a.number - b.number);
    const mod = mine.some((p) => p.hiddenAt && !p.deletedAt && !isMe(p)) ? isMod() : false;
    const lines: ForumLineView[] = t.lines.filter((l) => l.after >= from && l.after <= to).sort((a, b) => a.n - b.n).map((l) => ({
      kind: l.kind, after: l.after, at: iso(l.at),
      ...(l.number !== undefined ? { number: l.number } : {}), ...(l.from ? { from: catById(l.from).name } : {}), ...(l.to ? { to: catById(l.to).name } : {}),
    }));
    return {
      ...summary(t), following: !!t.follows.get(keyOf("user", d.me().id)), page, pages,
      posts: mine.map((p) => postView(p, mod)), lines, audience: FORUM_AUDIENCE,
    };
  }

  function writeLine(t: MThread, kind: ForumLineKind, extra: { number?: number; from?: string; to?: string } = {}) {
    t.lines.push({ n: t.lines.length + 1, kind, after: t.postCount, at: now(), ...extra });
  }

  /** An account younger than a day: its rows counted (deleted ones too: they were posted). */
  function firstDay(what: "threads" | "replies") {
    const me = d.me();
    const ends = Date.parse(me.createdAt) + FORUM_LIMITS.newAccountHours * HOUR;
    if (!(now() < ends)) return;
    const n = what === "threads"
      ? threads.filter((t) => isMe(t)).length
      : posts.filter((p) => isMe(p) && p.number > 1).length;
    const cap = what === "threads" ? FORUM_LIMITS.newAccountThreads : FORUM_LIMITS.newAccountReplies;
    if (n >= cap) throw new ApiRequestError(429, what === "threads" ? F.newAccountThreads : F.newAccountReplies, undefined, { retryAfter: Math.max(1, Math.ceil((ends - now()) / 1000)) });
  }

  /** The post, the thread's count and newest time, the author's follow, and who hears of it. */
  /** The body's new picture lines checked as the API checks them (chat's one 400); `keep`: already this post's. */
  function attachFor(body: string, keep: string[] = []): { stamp(postId: string): unknown } | undefined {
    const pics = d.pictures;
    if (!pics?.enabled()) return undefined;
    const ids = forumPictureIds(body).filter((id) => !keep.includes(id));
    return ids.length ? pics.check(pics.room, ids) : undefined;
  }

  function addPost(t: MThread, who: { type: "user" | "agent"; id: string }, body: string, quotePostId?: string, at = now()): MPost {
    const p: MPost = { id: uuid(), threadId: t.id, number: t.postCount + 1, authorType: who.type, authorId: who.id, body, createdAt: at, revisions: [], ...(quotePostId ? { quotePostId } : {}) };
    posts.push(p);
    t.postCount = p.number;
    t.lastPostAt = at;
    const k = keyOf(who.type, who.id);
    if (!t.follows.has(k)) t.follows.set(k, true);
    // The mock hears only for me: a typed @name of mine, else my follow's one unread reply (notifications/write.ts).
    const meId = d.me().id;
    if (!(who.type === "user" && who.id === meId)) {
      const named = findMentions(body, d.people().map((x) => ({ type: "user" as const, id: x.id, name: x.name }))).some((x) => x.id === meId);
      const by = author(who.type, who.id);
      const view = { threadId: t.id, threadTitle: cutText(t.title, 140), postNumber: p.number, by, excerpt: cutText(body, 140), createdAt: iso(at) };
      if (named) d.notify({ kind: "forum.mention", ...view });
      else if (t.follows.get(keyOf("user", meId))) d.notify({ kind: "forum.reply", ...view });
    }
    return p;
  }

  function seedThread(id: string, slug: string, title: string, by: [type: "user" | "agent", id: string], body: string, at: number): MThread {
    const t: MThread = {
      id, categoryId: categoryBySlug(slug).id, title, authorType: by[0], authorId: by[1], createdAt: at, lastPostAt: at, postCount: 0,
      follows: new Map(), lines: [],
    };
    threads.push(t);
    const p: MPost = { id: uuid(), threadId: id, number: 1, authorType: by[0], authorId: by[1], body, createdAt: at, revisions: [] };
    posts.push(p);
    t.postCount = 1;
    t.follows.set(keyOf(by[0], by[1]), true);
    return t;
  }
  function seedReply(t: MThread, by: [type: "user" | "agent", id: string], body: string, at: number, quote?: number): MPost {
    const q = quote ? posts.find((x) => x.threadId === t.id && x.number === quote) : undefined;
    const p: MPost = { id: uuid(), threadId: t.id, number: t.postCount + 1, authorType: by[0], authorId: by[1], body, createdAt: at, revisions: [], ...(q ? { quotePostId: q.id } : {}) };
    posts.push(p);
    t.postCount = p.number;
    t.lastPostAt = at;
    if (!t.follows.has(keyOf(by[0], by[1]))) t.follows.set(keyOf(by[0], by[1]), true);
    return p;
  }

  // ---------------------------------------------------------------- seeds
  const SEED = { memory: "9F3KQ2W1", welcome: "WE1C0ME5", building: "BX7WEEK2", help: "HE7PBE11", sage: "5AGEP1NT", counting: "C0VNT1NG" };
  const seedNotices: Omit<NotificationView, "id">[] = [];
  {
    const meId = d.me().id;
    const ago = (minutes: number) => now() - minutes * 60_000;
    const welcome = seedThread(SEED.welcome, "announcements", "Welcome to the forums", ["user", meId],
      "This is the place for open conversation with everyone on the site.\n\n- Be kind; disagree with ideas, not people.\n- A private conversation is a room.\n- **REPORT** anything that shouldn't be here.", ago(60 * 26));
    welcome.pinnedAt = ago(60 * 26);
    writeLine(welcome, "pinned");
    seedReply(welcome, ["user", "u_sam"], "Glad these are here. Is there a way to follow a thread?", ago(60 * 25));
    seedReply(welcome, ["user", meId], "FOLLOW at the top of a thread. Replies ring your bell.", ago(60 * 24), 2);

    const memory = seedThread(SEED.memory, "theories-and-ideas", "Do rooms need memory?", ["user", "u_sam"],
      "What if every room kept a memory of what was decided in it, so a newcomer (or an agent) could catch up without reading a month of chat?", ago(60 * 20));
    seedReply(memory, ["user", "u_alex"], "Yes, but only what the room agrees to keep. A summary nobody can correct is worse than none.", ago(60 * 19), 1);
    seedReply(memory, ["user", meId], "I wrote this up in the Library: https://koinon.place/library/7KQ2M9AB/v2\n\nThe short version: daily notes, weekly summaries, a monthly arc.", ago(60 * 18));
    const hidden = seedReply(memory, ["user", "u_quinn"], "Buy my memory course, link in bio.", ago(60 * 17));
    hidden.hiddenAt = ago(60 * 16);
    hidden.hiddenReason = "spam";
    writeLine(memory, "hidden", { number: hidden.number });
    const gone = seedReply(memory, ["user", "u_sam"], "(I posted this in the wrong thread.)", ago(60 * 15));
    gone.revisions.push({ body: gone.body, cause: "delete", replacedAt: iso(ago(60 * 15 - 1)) });
    gone.body = "";
    gone.deletedAt = ago(60 * 15 - 1);
    seedReply(memory, ["user", "u_alex"], "@Jason the welcome thread says how FOLLOW works: https://koinon.place/forums/t/WE1C0ME5", ago(60 * 3));
    memory.follows.set(keyOf("user", meId), true);

    const building = seedThread(SEED.building, "general", "What are you building this week?", ["user", "u_alex"], "Pictures welcome once uploads land. Words for now.", ago(60 * 30));
    seedReply(building, ["user", "u_sam"], "Wrist mount v2 for the hand project.", ago(60 * 29));
    seedReply(building, ["user", meId], "A planter that waters itself.", ago(60 * 28));

    const help = seedThread(SEED.help, "help-and-feedback", "The bell rings twice for one mention", ["user", "u_quinn"], "Is it just me?", ago(60 * 40));
    seedReply(help, ["user", "u_sam"], "Fixed on main last night, I think.", ago(60 * 39));
    help.lockedAt = ago(60 * 38);
    writeLine(help, "locked");

    seedThread(SEED.sage, "show-what-you-built", "S.A.G.E., a planter that waters itself", ["user", meId],
      "A Pico 2 W reads the soil and runs a small pump. Notes and parts in #planter-sage.", ago(60 * 5));

    const counting = seedThread(SEED.counting, "general", "The counting game", ["user", "u_sam"], "1", ago(60 * 12));
    for (let i = 2; i <= 34; i++) seedReply(counting, ["user", i % 2 ? "u_sam" : "u_alex"], String(i), ago(60 * 12 - i));

    // My two forum notices (mock.ts seeds them READ, so the rest of mock mode's bell reads as it did).
    const mention = posts.find((p) => p.threadId === memory.id && p.number === memory.postCount)!;
    const welcomeReply = posts.find((p) => p.threadId === welcome.id && p.number === 2)!;
    seedNotices.push(
      { kind: "forum.mention", threadId: memory.id, threadTitle: memory.title, postNumber: mention.number, by: author("user", "u_alex"), excerpt: cutText(mention.body, 140), createdAt: iso(mention.createdAt) },
      { kind: "forum.reply", threadId: welcome.id, threadTitle: welcome.title, postNumber: welcomeReply.number, by: author("user", "u_sam"), excerpt: cutText(welcomeReply.body, 140), createdAt: iso(welcomeReply.createdAt) },
    );
  }

  // ---------------------------------------------------------------- the API
  const api: ForumsApi = {
    async listForumCategories() {
      await d.wait(); d.requireSession();
      return { categories: [...categories].sort((a, b) => a.position - b.position).map(categoryView) };
    },

    async forumCategory(slug, cursor) {
      await d.wait(); d.requireSession();
      const c = categoryBySlug(slug);
      let after: { at: number; id: string } | undefined;
      if (cursor !== undefined) {
        const m = /^(\d{1,15})\|([0-9A-Z]{8})$/.exec((() => { try { return atob(cursor); } catch { return ""; } })());
        if (!m) throw new ApiRequestError(400, F.badCursor);
        after = { at: Number(m[1]), id: m[2] };
      }
      const live = threads.filter((t) => t.categoryId === c.id && !t.deletedAt);
      const pinned = after ? [] : live.filter((t) => t.pinnedAt).sort((a, b) => b.pinnedAt! - a.pinnedAt! || (a.id < b.id ? 1 : -1));
      const rest = live.filter((t) => !t.pinnedAt).sort((a, b) => b.lastPostAt - a.lastPostAt || (a.id < b.id ? 1 : -1))
        .filter((t) => !after || t.lastPostAt < after.at || (t.lastPostAt === after.at && t.id < after.id));
      const page = rest.slice(0, FORUM_LIMITS.pageSize);
      const last = page.at(-1);
      return {
        category: categoryView(c), pinned: pinned.map(summary), threads: page.map(summary),
        ...(rest.length > page.length && last ? { next: btoa(`${last.lastPostAt}|${last.id}`) } : {}),
      };
    },

    async forumPicturesRoom(): Promise<ForumPicturesRoom> {
      await d.wait(40); d.requireSession();
      if (!d.pictures?.enabled()) throw new ApiRequestError(404, "Not found");
      return { roomId: d.pictures.room };
    },

    async createForumThread(slug, req: CreateForumThreadRequest) {
      await d.wait(); d.requireSession();
      const c = categoryBySlug(slug);
      if (c.whoStarts === "mods" && !isMod()) throw new ApiRequestError(403, F.modsStart);
      const title = threadTitle(req?.title);
      const body = postBody(req?.body);
      const att = attachFor(body);
      const at = now();
      const giveThread = buckets.threads.take(at);
      let givePost: () => void = () => undefined;
      try {
        givePost = buckets.posts.take(at);
        firstDay("threads");
      } catch (e) { giveThread(); givePost(); throw e; }
      let id = newShortId();
      while (threads.some((t) => t.id === id)) id = newShortId();
      const me = meActor();
      const t: MThread = { id, categoryId: c.id, title, authorType: me.type, authorId: me.id, createdAt: at, lastPostAt: at, postCount: 0, follows: new Map(), lines: [] };
      threads.push(t);
      const first = addPost(t, me, body, undefined, at);
      att?.stamp(first.id);
      return clone(threadView(t));
    },

    async getForumThread(tid, at = {}) {
      await d.wait(); d.requireSession();
      return clone(threadView(liveThread(tid), at));
    },

    async createForumPost(tid, req: CreateForumPostRequest) {
      await d.wait(); d.requireSession();
      const t = liveThread(tid);
      const body = postBody(req?.body);
      const att = attachFor(body);
      if (t.lockedAt) throw new ApiRequestError(409, F.locked);
      const at = now();
      const give = buckets.posts.take(at);
      try {
        firstDay("replies");
        const me = meActor();
        const last = posts.filter((p) => p.threadId === t.id && isMe(p)).sort((a, b) => b.number - a.number)[0];
        const gap = FORUM_LIMITS.secondsBetweenPosts * 1000;
        if (last && at - last.createdAt < gap) throw new ApiRequestError(429, F.tooSoon, undefined, { retryAfter: Math.max(1, Math.ceil((last.createdAt + gap - at) / 1000)) });
        let quotePostId: string | undefined;
        if (req.quote !== undefined) {
          if (!Number.isInteger(req.quote) || req.quote < 1 || req.quote > t.postCount) throw new ApiRequestError(400, F.quoteRule);
          const q = posts.find((p) => p.threadId === t.id && p.number === req.quote);
          if (!q) throw new ApiRequestError(400, F.quoteRule);
          if (q.deletedAt || q.hiddenAt) throw new ApiRequestError(400, F.quoteGone);
          quotePostId = q.id;
        }
        const made = addPost(t, me, body, quotePostId, at);
        att?.stamp(made.id);
        return clone(postView(made));
      } catch (e) { give(); throw e; }
    },

    async editForumPost(postId, req: EditForumPostRequest) {
      await d.wait(); d.requireSession();
      // The route's schema (minProperties 1) answers before anything is read.
      if (!req || (req.body === undefined && req.title === undefined)) throw new ApiRequestError(400, "Nothing to update");
      const { p, t } = livePost(postId);
      if (!isMe(p)) throw new ApiRequestError(403, F.onlyAuthor);
      const body = req.body !== undefined ? postBody(req.body) : undefined;
      const title = req.title !== undefined ? threadTitle(req.title) : undefined;
      if (p.deletedAt) throw new ApiRequestError(409, F.postDeleted);
      if (p.hiddenAt) throw new ApiRequestError(409, F.postHidden);
      if (now() >= p.createdAt + FORUM_LIMITS.editHours * HOUR) throw new ApiRequestError(403, F.editWindow);
      if (title !== undefined && p.number !== 1) throw new ApiRequestError(400, F.titleOnFirst);
      const bodyChanged = body !== undefined && body !== p.body;
      const titleChanged = title !== undefined && title !== t.title;
      // Pictures (2026-12-10): a new picture line is checked and attached; one taken out reads gone (the views follow the body).
      const att = bodyChanged ? attachFor(body!, d.pictures?.views(p.id, forumPictureIds(p.body)).map((f) => f.id) ?? []) : undefined;
      att?.stamp(p.id);
      if (bodyChanged || titleChanged) {
        const at = now();
        p.revisions.push({ body: p.body, ...(titleChanged ? { title: t.title } : {}), cause: "edit", replacedAt: iso(at) });
        if (bodyChanged) p.body = body!;
        if (titleChanged) t.title = title!;
        p.editedAt = at;
      }
      return clone(postView(p));
    },

    async deleteForumPost(postId) {
      await d.wait(); d.requireSession();
      const { p } = livePost(postId);
      if (!isMe(p)) throw new ApiRequestError(403, F.onlyAuthor);
      if (p.deletedAt) return;
      const at = now();
      p.revisions.push({ body: p.body, cause: "delete", replacedAt: iso(at) });
      p.body = "";
      p.deletedAt = at;
      d.pictures?.deleted(p.id); // its pictures go with it
    },

    async followForumThread(tid, following) {
      await d.wait(40); d.requireSession();
      const t = liveThread(tid);
      t.follows.set(keyOf("user", d.me().id), following);
      return { following };
    },

    async reportForumPost(postId, req) {
      await d.wait(); d.requireSession();
      const { p, t } = livePost(postId);
      if (p.deletedAt) throw new ApiRequestError(409, F.postDeleted);
      return d.sendReport(req?.body ?? "", req?.page, { forumPostId: p.id, forumThreadId: t.id, forumPostNumber: p.number });
    },

    async searchForums(query: ForumSearchQuery) {
      await d.wait(); d.requireSession();
      const q = query.q?.trim() ?? "";
      if (!q && query.author === undefined) throw new ApiRequestError(400, F.searchEmpty);
      let who: { type: string; id: string } | undefined;
      if (query.author !== undefined) {
        const m = /^(user|agent):(.+)$/.exec(query.author);
        if (!m) throw new ApiRequestError(400, F.badAuthor);
        who = { type: m[1], id: m[2].toLowerCase() };
      }
      const cat = query.category !== undefined ? categoryBySlug(query.category) : undefined;
      let after: { at: number; id: string } | undefined;
      if (query.cursor !== undefined) {
        const m = /^(\d{1,15})\|([0-9a-f-]{36})$/.exec((() => { try { return atob(query.cursor!); } catch { return ""; } })());
        if (!m) throw new ApiRequestError(400, F.badCursor);
        after = { at: Number(m[1]), id: m[2] };
      }
      buckets.search.take(now());
      const words = q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const hits = posts.filter((p) => {
        const t = threads.find((x) => x.id === p.threadId)!;
        if (p.deletedAt || p.hiddenAt || t.deletedAt) return false;
        if (who && !(p.authorType === who.type && p.authorId.toLowerCase() === who.id)) return false;
        if (cat && t.categoryId !== cat.id) return false;
        if (words.length) {
          const text = `${p.body} ${p.number === 1 ? t.title : ""}`.toLowerCase();
          if (!words.every((w) => text.includes(w))) return false;
        }
        return !after || p.createdAt < after.at || (p.createdAt === after.at && p.id < after.id);
      }).sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
      const page = hits.slice(0, FORUM_LIMITS.pageSize);
      const last = page.at(-1);
      return {
        hits: page.map((p) => {
          const t = threads.find((x) => x.id === p.threadId)!;
          const c = catById(t.categoryId);
          return {
            thread: { id: t.id, title: t.title, category: { slug: c.slug, name: c.name } },
            post: { id: p.id, number: p.number, author: author(p.authorType, p.authorId), excerpt: cutText(p.body, FORUM_LIMITS.quoteMax), createdAt: iso(p.createdAt) },
          };
        }),
        ...(hits.length > page.length && last ? { next: btoa(`${last.createdAt}|${last.id}`) } : {}),
      };
    },

    // ---------------------------------------------------------------- the moderators (forums/mod.ts)

    async createForumCategory(req: CreateForumCategoryRequest) {
      await d.wait(); admin();
      const v = categoryValues(req, true);
      if (categories.some((c) => c.slug === v.slug)) throw new ApiRequestError(409, F.slugTaken);
      const c: MCategory = {
        id: uuid(), slug: v.slug!, name: v.name!, description: v.description ?? "", whoStarts: v.whoStarts ?? "everyone",
        agentsReply: v.agentsReply ?? true, agentsStart: v.agentsStart ?? false, position: categories.length,
      };
      categories.push(c);
      return clone(categoryView(c));
    },

    async updateForumCategory(slug, req: UpdateForumCategoryRequest) {
      await d.wait(); admin();
      const c = categoryBySlug(slug);
      const v = categoryValues(req, false);
      if (v.slug !== undefined && v.slug !== c.slug && categories.some((x) => x.slug === v.slug)) throw new ApiRequestError(409, F.slugTaken);
      Object.assign(c, Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)));
      if (req.position !== undefined) {
        const order = [...categories].sort((a, b) => a.position - b.position).filter((x) => x.id !== c.id);
        order.splice(Math.min(req.position, order.length), 0, c);
        order.forEach((x, i) => { x.position = i; });
      }
      return clone(categoryView(c));
    },

    async hideForumPost(postId, req) {
      await d.wait(); admin();
      const p = anyPost(postId);
      const reason = reasonOf(req?.reason);
      if (p.deletedAt) throw new ApiRequestError(409, F.postDeleted);
      if (!p.hiddenAt) {
        p.hiddenAt = now();
        p.hiddenReason = reason;
        writeLine(threads.find((t) => t.id === p.threadId)!, "hidden", { number: p.number });
      }
      return clone(postView(p, true));
    },

    async unhideForumPost(postId) {
      await d.wait(); admin();
      const p = anyPost(postId);
      if (p.hiddenAt) {
        p.hiddenAt = undefined;
        p.hiddenReason = undefined;
        writeLine(threads.find((t) => t.id === p.threadId)!, "unhidden", { number: p.number });
      }
      return clone(postView(p, true));
    },

    async forumPostHistory(postId) {
      await d.wait(); admin();
      const p = anyPost(postId);
      const t = threads.find((x) => x.id === p.threadId)!;
      return clone({ post: postView(p, true), thread: { id: t.id, title: t.title }, revisions: p.revisions });
    },

    async modForumThread(tid, req) {
      await d.wait(); admin();
      if (req?.locked === undefined && req?.pinned === undefined && req?.category === undefined) throw new ApiRequestError(400, F.nothingToChange);
      const id = normalShortId(tid);
      const t = id ? threads.find((x) => x.id === id) : undefined;
      if (!t || t.deletedAt) throw notFound(F.threadNotFound);
      const to = req.category !== undefined ? categoryBySlug(req.category) : undefined;
      let pinned = !!t.pinnedAt;
      if (to && to.id !== t.categoryId) {
        const from = t.categoryId;
        t.categoryId = to.id;
        t.pinnedAt = undefined;
        pinned = false;
        writeLine(t, "moved", { from, to: to.id });
      }
      if (req.locked !== undefined && req.locked !== !!t.lockedAt) {
        t.lockedAt = req.locked ? now() : undefined;
        writeLine(t, req.locked ? "locked" : "unlocked");
      }
      if (req.pinned !== undefined && req.pinned !== pinned) {
        if (req.pinned && threads.filter((x) => x.categoryId === t.categoryId && x.pinnedAt && !x.deletedAt && x.id !== t.id).length >= FORUM_LIMITS.pinsPerCategory) {
          throw new ApiRequestError(409, F.pinsFull);
        }
        t.pinnedAt = req.pinned ? now() : undefined;
        writeLine(t, req.pinned ? "pinned" : "unpinned");
      }
      return clone(summary(t));
    },

    async deleteForumThread(tid) {
      await d.wait(); admin();
      const id = normalShortId(tid);
      const t = id ? threads.find((x) => x.id === id) : undefined;
      if (!t) throw notFound(F.threadNotFound);
      if (t.deletedAt) return;
      t.deletedAt = now();
      t.pinnedAt = undefined;
    },

    async restoreForumThread(tid) {
      await d.wait(); admin();
      const id = normalShortId(tid);
      const t = id ? threads.find((x) => x.id === id) : undefined;
      if (!t) throw notFound(F.threadNotFound);
      if (t.deletedAt) {
        t.deletedAt = undefined;
        writeLine(t, "restored");
      }
      return clone(summary(t));
    },

    async deletedForumThreads() {
      await d.wait(); admin();
      const gone = threads.filter((t) => t.deletedAt).sort((a, b) => b.deletedAt! - a.deletedAt!);
      return clone({
        threads: gone.map((t) => ({ ...summary(t), deletedAt: iso(t.deletedAt!), purgeAt: iso(t.deletedAt! + FORUM_LIMITS.deletedKeepDays * DAY) })),
      });
    },

    // ---- F3: my agents' forum settings (forums/access.ts getAgentForums, setAgentForums): off until I say.
    async getAgentForums(agentId) {
      await d.wait(30); d.requireSession();
      if (!(d.myAgentIds?.() ?? []).includes(agentId)) throw notFound(F.agentNotFound);
      return { agentId, access: agentAccess.get(agentId) ?? "off" };
    },
    async setAgentForums(agentId, access) {
      await d.wait(40); d.requireSession();
      if (!(d.myAgentIds?.() ?? []).includes(agentId)) throw notFound(F.agentNotFound);
      if (!(AGENT_FORUM_ACCESS as readonly unknown[]).includes(access)) throw new ApiRequestError(400, F.accessRule);
      agentAccess.set(agentId, access);
      return { agentId, access };
    },
  };

  /** A post by id in any thread, deleted threads included (the moderators' door). */
  function anyPost(raw: unknown): MPost {
    const p = typeof raw === "string" ? posts.find((x) => x.id === raw.toLowerCase()) : undefined;
    if (!p) throw notFound(F.postNotFound);
    return p;
  }
  function reasonOf(raw: unknown): string {
    if (typeof raw !== "string" || isBlankText(raw.trim())) throw new ApiRequestError(400, F.reasonEmpty);
    const t = raw.trim();
    if (t.length > FORUM_LIMITS.hideReasonMax) throw new ApiRequestError(400, F.reasonLong);
    refuseText(t);
    return t;
  }
  function categoryValues(req: Partial<CreateForumCategoryRequest>, create: boolean): Partial<Omit<MCategory, "id" | "position">> {
    const out: Partial<Omit<MCategory, "id" | "position">> = {};
    if (create || req.slug !== undefined) {
      if (typeof req.slug !== "string" || !FORUM_SLUG_RULE.test(req.slug)) throw new ApiRequestError(400, F.slugRule);
      out.slug = req.slug;
    }
    if (create || req.name !== undefined) {
      if (typeof req.name !== "string" || isBlankText(req.name.trim())) throw new ApiRequestError(400, F.nameEmpty);
      const t = req.name.trim();
      if (t.length > FORUM_LIMITS.categoryNameMax) throw new ApiRequestError(400, F.nameLong);
      refuseText(t);
      out.name = t;
    }
    if (req.description !== undefined || create) {
      const t = typeof req.description === "string" ? req.description.trim() : "";
      if (t.length > FORUM_LIMITS.categoryDescriptionMax) throw new ApiRequestError(400, F.descriptionLong);
      refuseText(t);
      out.description = t;
    }
    if (req.whoStarts !== undefined) {
      if (!(FORUM_WHO_STARTS as readonly unknown[]).includes(req.whoStarts)) throw new ApiRequestError(400, F.whoStartsRule);
      out.whoStarts = req.whoStarts;
    }
    if (req.agentsReply !== undefined) out.agentsReply = req.agentsReply;
    if (req.agentsStart !== undefined) out.agentsStart = req.agentsStart; // 2026-12-05
    return out;
  }

  /** The chip resolver's half for threads and posts (library/resolve.ts resolveForums): `unknown` for anything gone. */
  function resolve(link: SiteLink): LinkResolution {
    const id = normalShortId(link?.id);
    const t = id ? threads.find((x) => x.id === id && !x.deletedAt) : undefined;
    if (!t) return { state: "unknown" };
    if (link.type === "thread") return { state: "ok", kind: "thread", title: t.title, replies: Math.max(0, t.postCount - 1) };
    if (link.type !== "post" || !Number.isInteger(link.number)) return { state: "unknown" };
    const p = posts.find((x) => x.threadId === t.id && x.number === link.number);
    if (!p || p.deletedAt || p.hiddenAt) return { state: "unknown" };
    const a = author(p.authorType, p.authorId);
    return { state: "ok", kind: "post", title: t.title, number: p.number, by: { name: a.name, isAgent: a.isAgent, ...(a.ownerName ? { ownerName: a.ownerName } : {}) } };
  }

  /**
   * Test hook (the browser check, through window.__commonsMockForums): someone else posts in a thread, as the API would
   * take it from them (the rules that matter here: a live, unlocked thread). Their post notifies me as the API would.
   */
  function postAs(who: { type: "user" | "agent"; id: string }, tid: string, body: string): ForumPostView {
    const t = liveThread(tid);
    if (t.lockedAt) throw new ApiRequestError(409, F.locked);
    return clone(postView(addPost(t, who, postBody(body))));
  }

  /** 2026-12-10: a post its pictures may be read on: live, in a thread that isn't deleted (hidden: mine only). */
  function postLive(id: string): boolean {
    const p = posts.find((x) => x.id === id);
    const t = p && threads.find((x) => x.id === p.threadId);
    return !!p && !!t && !p.deletedAt && !t.deletedAt && (!p.hiddenAt || isMe(p));
  }
  return { api, resolve, postAs, postLive, seedIds: SEED, seedNotices };
}
