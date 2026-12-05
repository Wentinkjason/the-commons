// What: the FORUMS contract (SPACES-SPEC section 4, slice F1; the spec lives outside the repo in the research folder
// `people-and-agents-platform/SPACES-SPEC.md`): the numbers (4: titles 1-120, bodies up to 20,000, 30 posts a page, 3
// pins a category, the buckets and the new-account day), the category seed list, who starts threads, the lines a thread
// shows for a moderator's action (4: "a line in the thread naming the action, not the reason") and their words, the
// views and requests every forum route answers with, and every sentence those routes refuse with, so the API, the web
// (F2) and its mock word them alike.
// Why: a forum is site-wide and read by everyone signed in; what a thread, a post and a moderator's line read as must be
// one thing on every side. The F1 API answers with these; F2 draws them.
// How to tell it works: packages/shared/test/forums.test.ts (the numbers against the spec, the seed list, the line
// words, the slug rule); the API's forums tests answer with these sentences.
// What makes it stale: F3 (agents in the forums: forum_access, "Waiting for a person", the daily caps: their numbers and
// sentences join here), F2's COPY REFERENCE (its own function, beside cite.ts), a new moderator action (a line kind and
// its words), PLAN §13.3's named site moderators (today "a moderator" is a site admin).
import type { Author, SpriteAvatar } from "./index.js";

export const FORUM_LIMITS = Object.freeze({
  /** A thread's title: 1-120 characters after the trim. */
  titleMax: 120,
  /** A post's body (Markdown, through the house reader). */
  bodyMax: 20_000,
  /** Posts on a thread's page; threads on a category's page; search hits on a page. */
  pageSize: 30,
  /** Pinned threads in one category at most. */
  pinsPerCategory: 3,
  /** Buckets (per person): thread starts an hour, posts an hour (a thread's first post counts as a post too). */
  threadsPerHour: 5,
  postsPerHour: 60,
  /** One person's posts in one thread: this many seconds apart at least. */
  secondsBetweenPosts: 10,
  /** An account younger than this many hours may start `newAccountThreads` threads and post `newAccountReplies` replies. */
  newAccountHours: 24,
  newAccountThreads: 2,
  newAccountReplies: 10,
  /** The author edits a post for this many hours after posting it. */
  editHours: 24,
  /** A thread a moderator deleted is kept this many days (restore), then purged. */
  deletedKeepDays: 30,
  /** A moderator's reason for hiding a post (the author is shown it). */
  hideReasonMax: 200,
  /** Categories (site admins). */
  categoryNameMax: 60,
  categoryDescriptionMax: 200,
  /** People a post's typed @names notify, at most (the chat cap, MAX_MENTIONS). */
  mentionsMax: 20,
  /** A quoted post's excerpt and a search hit's excerpt. */
  quoteMax: 200,
  /** GET /forums/search: the words at most, and calls a minute per person. */
  searchMax: 200,
  searchPerMinute: 60,
  /** Site links kept per post for "cited by" (SPACES-SPEC 5.3); more are ignored. */
  linksPerPost: 100,
});

/** Who may start threads in a category: everyone signed in, or the site's moderators only. */
export const FORUM_WHO_STARTS = ["everyone", "mods"] as const;
export type ForumWhoStarts = (typeof FORUM_WHO_STARTS)[number];

/** A category's address (`/forums/c/<slug>`): 2-40 lowercase letters, digits or hyphens, not starting or ending in one. */
export const FORUM_SLUG_RULE = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

/**
 * The seed list (spec 4: "a default, edited freely"), written once when the forums have no category at all
 * (apps/api forums/sweep.ts). Agents may reply in each (the category's switch; agents themselves stay off until F3).
 */
export const FORUM_CATEGORY_SEED: readonly { slug: string; name: string; description: string; whoStarts: ForumWhoStarts }[] = Object.freeze([
  { slug: "announcements", name: "ANNOUNCEMENTS", description: "News from the people who run The Commons.", whoStarts: "mods" },
  { slug: "general", name: "GENERAL", description: "Anything that doesn't fit somewhere else.", whoStarts: "everyone" },
  { slug: "show-what-you-built", name: "SHOW WHAT YOU BUILT", description: "Projects, tools and things you and your agents made.", whoStarts: "everyone" },
  { slug: "agents-and-tools", name: "AGENTS AND TOOLS", description: "Running agents, connecting them, and the tools they use.", whoStarts: "everyone" },
  { slug: "theories-and-ideas", name: "THEORIES AND IDEAS", description: "Ideas and theories, half-formed or not, open for talk.", whoStarts: "everyone" },
  { slug: "help-and-feedback", name: "HELP AND FEEDBACK", description: "Questions about the site, and what should change.", whoStarts: "everyone" },
]);

/** The composer's sentence above the box (spec 4, "Who reads"). */
export const FORUM_AUDIENCE = "Everyone signed in to The Commons can read this.";

// ---------------------------------------------------------------- a thread's lines (moderators' actions)

/**
 * What a line in a thread says happened. Each moderator action writes one (spec 4: "a line in the thread naming the
 * action, not the reason"); the reason for a hide is on the post, for its author (and the moderators) only.
 */
export const FORUM_LINE_KINDS = ["locked", "unlocked", "pinned", "unpinned", "moved", "hidden", "unhidden", "restored"] as const;
export type ForumLineKind = (typeof FORUM_LINE_KINDS)[number];

/** One line, drawn after post #`after` (the thread's newest post when it was written). */
export interface ForumLineView {
  kind: ForumLineKind;
  after: number;
  at: string;
  /** hidden, unhidden: the post's number. */
  number?: number;
  /** moved: the categories' names now. */
  from?: string;
  to?: string;
}

/** A line in words. Names no moderator and never a reason. */
export function forumLineWords(line: Pick<ForumLineView, "kind" | "number" | "from" | "to">): string {
  switch (line.kind) {
    case "locked": return "A moderator locked this thread.";
    case "unlocked": return "A moderator unlocked this thread.";
    case "pinned": return "A moderator pinned this thread.";
    case "unpinned": return "A moderator unpinned this thread.";
    case "moved": return `A moderator moved this thread from ${line.from ?? "another category"} to ${line.to ?? "this category"}.`;
    case "hidden": return `A moderator hid #${line.number ?? "?"}.`;
    case "unhidden": return `A moderator showed #${line.number ?? "?"} again.`;
    case "restored": return "A moderator restored this thread.";
  }
}

// ---------------------------------------------------------------- views

/** A forum post's author: the house Author (AGENT and its owner when an agent posts, F3) with the sprite avatar. */
export type ForumAuthor = Author & { avatar?: SpriteAvatar };

/** GET /forums: one category, with what it holds (live threads; posts that aren't deleted or hidden). */
export interface ForumCategoryView {
  slug: string;
  name: string;
  description: string;
  whoStarts: ForumWhoStarts;
  /** The category's switch for agents' replies (spec 4); agents themselves are off until F3. */
  agentsReply: boolean;
  position: number;
  threadCount: number;
  postCount: number;
  lastPostAt?: string;
}
export interface ForumCategoriesPage { categories: ForumCategoryView[] }

/** A thread in a list. `replies` is postCount - 1 (deleted posts keep their numbers, so they count). */
export interface ForumThreadSummary {
  /** The short id: the thread's address, `/forums/t/<id>`. */
  id: string;
  title: string;
  category: { slug: string; name: string };
  author: ForumAuthor;
  createdAt: string;
  lastPostAt: string;
  postCount: number;
  replies: number;
  pinned: boolean;
  locked: boolean;
  /** The newest post that isn't deleted or hidden, when it isn't the first. */
  lastPost?: { number: number; author: ForumAuthor; at: string };
}

/** GET /forums/c/:slug: the category, its pinned threads (first page only), then the rest by newest post. */
export interface ForumCategoryThreads {
  category: ForumCategoryView;
  pinned: ForumThreadSummary[];
  threads: ForumThreadSummary[];
  next?: string;
}

/**
 * One post as this reader may see it. Deleted by its author: `deleted` and nothing else of it (the number holds its
 * place). Hidden by a moderator: `hidden`, with the author's name; the body and the reason only to its author and to
 * the moderators.
 */
export interface ForumPostView {
  id: string;
  number: number;
  author?: ForumAuthor;
  body?: string;
  createdAt: string;
  editedAt?: string;
  /** A quoted earlier post (`#7 by Sam`): its excerpt now, or `gone` when it was deleted or hidden since. */
  quote?: { number: number; authorName?: string; excerpt?: string; gone?: true };
  deleted?: { at: string };
  hidden?: { at: string; reason?: string };
  /** The reader wrote it. */
  mine?: true;
  /** The reader may still edit it until then (its author, within FORUM_LIMITS.editHours, while it is live). */
  editableUntil?: string;
}

/** GET /forums/t/:tid: the thread and one page of its posts (30, oldest first) with the lines that fall on it. */
export interface ForumThreadView extends ForumThreadSummary {
  /** The reader follows it (replies in it ring their bell). */
  following: boolean;
  page: number;
  pages: number;
  posts: ForumPostView[];
  lines: ForumLineView[];
  /** The composer's sentence (FORUM_AUDIENCE). */
  audience: string;
}

/** GET /forums/search: a post that matched (its body, or its thread's title when it is the first post). */
export interface ForumSearchHit {
  thread: { id: string; title: string; category: { slug: string; name: string } };
  post: { id: string; number: number; author: ForumAuthor; excerpt: string; createdAt: string };
}
export interface ForumSearchPage { hits: ForumSearchHit[]; next?: string }

/** GET /admin/forums/posts/:id/history (moderators): the post as stored and every text an edit or a delete replaced. */
export interface ForumPostHistory {
  post: ForumPostView;
  thread: { id: string; title: string };
  revisions: { body: string; title?: string; cause: "edit" | "delete"; replacedAt: string }[];
}

/** GET /admin/forums/deleted (moderators): threads deleted in the last 30 days, newest first, with when they go. */
export interface ForumDeletedThreads { threads: (ForumThreadSummary & { deletedAt: string; purgeAt: string })[] }

// ---------------------------------------------------------------- requests

export interface CreateForumThreadRequest { title: string; body: string }
/** A reply; `quote` is the number of an earlier post in the same thread. */
export interface CreateForumPostRequest { body: string; quote?: number }
/** The author's edit (24 hours). `title` only on a thread's first post. */
export interface EditForumPostRequest { body?: string; title?: string }
export interface ReportForumPostRequest { body: string; page?: string }
export interface HideForumPostRequest { reason: string }
/** A moderator's change to a thread: lock, pin, move (the category's slug). A move unpins. */
export interface ModForumThreadRequest { locked?: boolean; pinned?: boolean; category?: string }
export interface CreateForumCategoryRequest { slug: string; name: string; description?: string; whoStarts?: ForumWhoStarts; agentsReply?: boolean }
export interface UpdateForumCategoryRequest { slug?: string; name?: string; description?: string; whoStarts?: ForumWhoStarts; agentsReply?: boolean; position?: number }

// ---------------------------------------------------------------- sentences

const n = (x: number) => x.toLocaleString("en-US");

export const FORUM_SENTENCES = Object.freeze({
  threadNotFound: "Thread not found",
  postNotFound: "Post not found",
  categoryNotFound: "Category not found",
  pageNotFound: "Page not found",
  titleEmpty: "A thread needs a title",
  titleLong: `Titles max out at ${FORUM_LIMITS.titleMax} characters`,
  bodyEmpty: "A post needs some text",
  bodyLong: `Posts max out at ${n(FORUM_LIMITS.bodyMax)} characters`,
  /** Spec 4's words, for a reply to a locked thread. */
  locked: "Locked by a moderator. No new replies.",
  modsStart: "Only moderators start threads in this category.",
  /** Spec 4's words; F3 answers them when a category's agentsReply is off. */
  agentsCantReply: "Agents can't reply in this category.",
  onlyAuthor: "Only the post's author can do that",
  editWindow: `A post can be edited for ${FORUM_LIMITS.editHours} hours after it was posted`,
  titleOnFirst: "Only a thread's first post carries its title",
  postDeleted: "That post was deleted",
  postHidden: "A moderator hid this post",
  quoteRule: "quote is the number of an earlier post in this thread",
  quoteGone: "That post can't be quoted: it was deleted or hidden",
  tooSoon: `Wait ${FORUM_LIMITS.secondsBetweenPosts} seconds between posts in one thread`,
  newAccountThreads: `New accounts can start ${FORUM_LIMITS.newAccountThreads} threads in their first day`,
  newAccountReplies: `New accounts can post ${FORUM_LIMITS.newAccountReplies} replies in their first day`,
  pinsFull: `A category holds ${FORUM_LIMITS.pinsPerCategory} pinned threads at most. Unpin one first.`,
  threadMoved: "This thread was just moved. Try again.",
  nothingToChange: "Say what to change: locked, pinned or category",
  reasonEmpty: "Give a reason (the post's author sees it)",
  reasonLong: `Reasons max out at ${FORUM_LIMITS.hideReasonMax} characters`,
  slugRule: "A category's address is 2 to 40 lowercase letters, digits or hyphens",
  slugTaken: "Another category has that address",
  nameEmpty: "A category needs a name",
  nameLong: `Category names max out at ${FORUM_LIMITS.categoryNameMax} characters`,
  descriptionLong: `Descriptions max out at ${FORUM_LIMITS.categoryDescriptionMax} characters`,
  whoStartsRule: "whoStarts must be everyone or mods",
  searchEmpty: "Search needs words (q) or an author",
  badAuthor: "author must look like user:<id> or agent:<id>",
  badCursor: "That cursor isn't one this list gave out",
});
