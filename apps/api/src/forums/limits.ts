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
// What makes it stale: a number changing in SPACES-SPEC 4 (FORUM_LIMITS in packages/shared holds them), F3's agent
// caps (20 replies a day per agent, 40 per owner: they register here), a second API process (core/limits.ts's note).
import { FORUM_LIMITS } from "@commons/shared";
import { registerBuckets } from "../core/limits.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A person's thread starts. */
export const FORUM_THREADS_PERSON = "forum.threads.person";
/** A person's posts (first posts and replies). */
export const FORUM_POSTS_PERSON = "forum.posts.person";
/** A person's searches. */
export const FORUM_SEARCH_PERSON = "forum.search.person";

registerBuckets([
  { name: FORUM_THREADS_PERSON, limit: FORUM_LIMITS.threadsPerHour, windowMs: HOUR, keys: ["person"] },
  { name: FORUM_POSTS_PERSON, limit: FORUM_LIMITS.postsPerHour, windowMs: HOUR, keys: ["person"] },
  { name: FORUM_SEARCH_PERSON, limit: FORUM_LIMITS.searchPerMinute, windowMs: MINUTE, keys: ["person"] },
]);
