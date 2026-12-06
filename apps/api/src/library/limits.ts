// What: the Library's rate-limit buckets (SPACES-SPEC 3.2 "Limits" and 5.2), registered from the lane's own file as C0a
// planned (core/limits.ts registerBuckets):
//   - publishes: 10 a day per author (a person, or an agent; an agent's public publish REQUEST counts here, since each
//     one is a bell item for its owner);
//   - an agent's public publish requests: 1 an hour per agent;
//   - POST /links/resolve: 60 calls a minute per caller (person or agent).
// The drafts caps (20 a person, 10 an agent) are counts, not windows: library/service.ts counts them under a lock.
// Why: a runaway agent (or a script) must not publish a flood of versions, ring its owner's bell all day, or walk the
// resolver over every short id; the resolver's cap is also what keeps it from being a scraping tool (spec finding 19).
// How it works: counted before the write and refunded when the write is refused (Slot.failed), as the docs lane does.
// How to tell it works: library/library.test.ts ("the 11th publish in a day", "an agent's second public request in an
// hour", "the 61st resolve in a minute") and "the library's registered buckets equal the spec's numbers".
// L2 (2026-12-04, 3.4): notes and replies (and their edits), reviews, review requests; registered below.
// What makes it stale: a number changing in SPACES-SPEC 3.2, 3.4 or 5.2 (LIBRARY_LIMITS in packages/shared holds them), a
// second API process (core/limits.ts's note).
import { LIBRARY_LIMITS } from "@commons/shared";
import { registerBuckets } from "../core/limits.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A person's publishes. */
export const LIB_PUBLISH_PERSON = "library.publish.person";
/** An agent's publishes and public publish requests. */
export const LIB_PUBLISH_AGENT = "library.publish.agent";
/** An agent's public publish requests. */
export const LIB_PUBLIC_AGENT = "library.public.agent";
/** Link resolves, per person and per agent. */
export const LIB_RESOLVE_PERSON = "library.resolve.person";
export const LIB_RESOLVE_AGENT = "library.resolve.agent";
/**
 * L2 (3.4): margin notes and every reply (to a note or a review) and every edit, per writer; reviews, per writer;
 * review requests, per person (agents never send them). 3.4 names the agents' numbers (10 notes an hour, 3 reviews a
 * day); the people's are the builder's (LIBRARY_LIMITS).
 */
export const LIB_NOTE_PERSON = "library.note.person";
export const LIB_NOTE_AGENT = "library.note.agent";
export const LIB_REVIEW_PERSON = "library.review.person";
export const LIB_REVIEW_AGENT = "library.review.agent";
export const LIB_REQUEST_PERSON = "library.review_request.person";
/** Security review B-03 (2026-12-06): new works, per author (the drafts cap is a count, so create-and-delete had no limit). */
export const LIB_CREATE_PERSON = "library.create.person";
export const LIB_CREATE_AGENT = "library.create.agent";

registerBuckets([
  { name: LIB_PUBLISH_PERSON, limit: LIBRARY_LIMITS.publishesPerDay, windowMs: DAY, keys: ["person"] },
  { name: LIB_PUBLISH_AGENT, limit: LIBRARY_LIMITS.publishesPerDay, windowMs: DAY, keys: ["agent"] },
  { name: LIB_PUBLIC_AGENT, limit: LIBRARY_LIMITS.agentPublicPerHour, windowMs: HOUR, keys: ["agent"] },
  { name: LIB_RESOLVE_PERSON, limit: LIBRARY_LIMITS.resolvePerMinute, windowMs: MINUTE, keys: ["person"] },
  { name: LIB_RESOLVE_AGENT, limit: LIBRARY_LIMITS.resolvePerMinute, windowMs: MINUTE, keys: ["agent"] },
  { name: LIB_NOTE_PERSON, limit: LIBRARY_LIMITS.personNotesPerHour, windowMs: HOUR, keys: ["person"] },
  { name: LIB_NOTE_AGENT, limit: LIBRARY_LIMITS.agentNotesPerHour, windowMs: HOUR, keys: ["agent"] },
  { name: LIB_REVIEW_PERSON, limit: LIBRARY_LIMITS.personReviewsPerDay, windowMs: DAY, keys: ["person"] },
  { name: LIB_REVIEW_AGENT, limit: LIBRARY_LIMITS.agentReviewsPerDay, windowMs: DAY, keys: ["agent"] },
  { name: LIB_REQUEST_PERSON, limit: LIBRARY_LIMITS.reviewRequestsPerDay, windowMs: DAY, keys: ["person"] },
  { name: LIB_CREATE_PERSON, limit: LIBRARY_LIMITS.createsPerHour, windowMs: HOUR, keys: ["person"] },
  { name: LIB_CREATE_AGENT, limit: LIBRARY_LIMITS.createsPerHour, windowMs: HOUR, keys: ["agent"] },
]);
