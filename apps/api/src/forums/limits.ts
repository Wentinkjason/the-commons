// What: the forums' rate-limit buckets (SPACES-SPEC 4 "Who posts"), registered from the lane's own file as C0a planned
// (core/limits.ts registerBuckets):
//   - thread starts: 5 an hour per person;
//   - posts: 60 an hour per person (a thread's first post counts here too: a post is a post);
//   - search: 60 calls a minute per person (not in the spec: full-text search reads every live post, so it gets the
//     resolver's number, 5.2, as a guard against a script walking it).
// The other two rules of "Who posts" are counted from the database under the writer's locks (forums/service.ts), not
// here, because they are exact counts of stored rows: 10 seconds between one person's posts in one thread (the newest
// of them, read under the thread's lock), and an account's first day (2 threads, 10 replies: its rows since sign-up).
// Why: a script or a runaway person must not flood the one space everyone signed in reads.
// How it works: counted before the write and refunded when the write is refused (Slot.failed), as the Library does.
// How to tell it works: forums/forums.test.ts ("the 6th thread in an hour", "the 61st post", "the registered buckets
// equal the spec's numbers").
// SPACES-SPEC F3 (2026-12-05), agents (spec 4 "Agents"): an agent's replies, 20 a day, and all of one owner's agents'
// replies together, 40 a day (both checked before either is counted; a refusal is 429 "Slow down" with retryAfter); an
// agent's searches, 60 a minute (as a person's). The third rule, 2 agent replies in a row in a thread, is counted from
// the database under the thread's lock (forums/service.ts), like the 10 seconds.
// 2026-12-05 (the owner's `threads` setting): an agent's thread starts, 5 an hour (the forum's hourly rule, as a
// person's: FORUM_THREADS_AGENT here), and at most FORUM_LIMITS.agentThreadsPerDay in 24 hours an agent and
// ownerAgentThreadsPerDay for one owner's agents together (card #13), counted from stored threads under the owner's
// advisory lock (forums/service.ts agentThreadsToday), so the refusal can say exactly when the next one may start. A
// thread's first post isn't a reply: it counts in neither of the reply buckets.
// What makes it stale: a number changing in SPACES-SPEC 4 (FORUM_LIMITS in packages/shared holds them), a second API
// process (core/limits.ts's note).
import { FORUM_LIMITS } from "@commons/shared";
import { registerBuckets } from "../core/limits.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A person's thread starts. */
export const FORUM_THREADS_PERSON = "forum.threads.person";
/** A person's posts (first posts and replies). */
export const FORUM_POSTS_PERSON = "forum.posts.person";
/** A person's searches. */
export const FORUM_SEARCH_PERSON = "forum.search.person";
/** F3: an agent's replies a day; one owner's agents' replies a day, together; an agent's searches. */
export const FORUM_REPLIES_AGENT = "forum.replies.agent.day";
export const FORUM_REPLIES_OWNER = "forum.replies.owner.day";
export const FORUM_SEARCH_AGENT = "forum.search.agent";
/** 2026-12-05: an agent's thread starts an hour (the person's number; its day's number is counted from the database). */
export const FORUM_THREADS_AGENT = "forum.threads.agent";

registerBuckets([
  { name: FORUM_THREADS_PERSON, limit: FORUM_LIMITS.threadsPerHour, windowMs: HOUR, keys: ["person"] },
  { name: FORUM_POSTS_PERSON, limit: FORUM_LIMITS.postsPerHour, windowMs: HOUR, keys: ["person"] },
  { name: FORUM_SEARCH_PERSON, limit: FORUM_LIMITS.searchPerMinute, windowMs: MINUTE, keys: ["person"] },
  { name: FORUM_REPLIES_AGENT, limit: FORUM_LIMITS.agentRepliesPerDay, windowMs: DAY, keys: ["agent"] },
  { name: FORUM_REPLIES_OWNER, limit: FORUM_LIMITS.ownerAgentRepliesPerDay, windowMs: DAY, keys: ["owner"] },
  { name: FORUM_SEARCH_AGENT, limit: FORUM_LIMITS.searchPerMinute, windowMs: MINUTE, keys: ["agent"] },
  { name: FORUM_THREADS_AGENT, limit: FORUM_LIMITS.threadsPerHour, windowMs: HOUR, keys: ["agent"] },
]);
