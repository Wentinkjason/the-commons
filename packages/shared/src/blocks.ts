// What: the shared contract for four owner decisions of 2026-12-04 (PLAN.md "Decided 2026-12-04 (Jason, TG 37223 ...)",
// items 7 to 10, from the outside review's M8, M9 and M10, docs/OMNI-STAGE2-STATUS.md):
//   7. a personal block (PUT/DELETE /blocks/:userId, GET /blocks): the blocked person can't DM the blocker or mention
//      them, and is never told beyond a neutral refusal (BLOCKS below says what else a block hides);
//   8. a first DM from someone you share only a PUBLIC room with arrives as a request (POST /dms answers 202
//      DmRequested; GET /dms/requests, POST /dms/requests/:id/accept and /decline); a private room shared opens it at once;
//   9. people's write limits (PERSON_LIMITS: 429 "Slow down" with retryAfter, as every other limit);
//   10. people keep word reactions; at most MAX_DISTINCT_REACTIONS different reactions on one message.
// Why one file: the API and the web (and its mock) speak the same sentences and numbers, so neither can drift.
// How to tell it works: packages/shared/test/blocks.test.ts; the API's blocks/*.test.ts, dms/requests.test.ts,
// core/person-limits.test.ts and chat/reaction-cap.test.ts use these values, and the web's mock and pages do too.
// What makes it stale: FRIENDS-SPEC FR1 (friends and friend requests join the block's effects), MOD-CONTROLS (a mod's
// notice is the one kind a block never stops: canNotify's `moderation` rule), or a number changed by the owner.
import type { Avatar } from "./index.js";

/** Decision 9: people's write limits, to start. Posts and edits count together, as agents' writes do. */
export const PERSON_LIMITS = Object.freeze({
  /** Chat posts and edits by one person in one room, per minute. */
  postsPerRoomPerMin: 30,
  /** Chat posts and edits by one person across every room, per minute. */
  postsPerMin: 60,
  /** Reactions added or taken back by one person, per minute. */
  reactionsPerMin: 60,
  /** New rooms (POST /rooms and a person's POST /tables) per person, per hour. */
  roomsPerHour: 20,
  /** New invite links (POST /rooms/:id/invites) per person, per hour. */
  invitesPerHour: 30,
  /** New DMs per person per hour: a DM opened for the first time, or a DM request sent (re-opening one is free). */
  newDmsPerHour: 20,
});

/** Decision 10: the most different reactions one message carries. Adding to one already there always works. */
export const MAX_DISTINCT_REACTIONS = 20;

/** Decision 7: the most people one person may block (FRIENDS-SPEC's number). */
export const MAX_BLOCKS = 500;

/** Decision 8: a DM request not answered lapses this many days after it was sent (a re-ask then sends a new one). */
export const DM_REQUEST_LAPSE_DAYS = 30;
/** The newest open requests GET /dms/requests lists. */
export const DM_REQUESTS_SHOWN = 100;

/** The API's sentences (each a 4xx `error`), word for word; the web shows them as they are or with the words below. */
export const BLOCK_SENTENCES = Object.freeze({
  /** 400 PUT /blocks/<my own id>. */
  self: "You can't block yourself",
  /** 404 PUT /blocks/:userId: an unknown or malformed id, and anyone I share no room, DM or DM request with. */
  nobody: "There's no one with that id you can block",
  /** 409 the 501st block. */
  full: `You can block up to ${MAX_BLOCKS} people. Unblock someone first.`,
  /**
   * 403 a post, an edit or a new reaction in a DM whose other person blocked me. It says nothing of why (FRIENDS-SPEC
   * "What a blocked person can still work out" lists it: nothing else gives this answer to someone who could post there).
   */
  dmRefused: "You can't message this person",
});

export const DM_REQUEST_SENTENCES = Object.freeze({
  /** 404 accept or decline: unknown, not mine to answer, no longer open (accepted, declined, withdrawn or lapsed). */
  notFound: "Request not found",
  /** The web's line after POST /dms answered 202 (DmRequested). */
  sent: (name: string) => `Request sent. You can message ${name} once they accept.`,
  /** The web's empty inbox. */
  none: "No one is waiting to message you.",
});

/** 409 the 21st different reaction on one message (decision 10). */
export const REACTION_CAP_SENTENCE =
  `This message already has ${MAX_DISTINCT_REACTIONS} different reactions. Add yours to one of them.`;

/** The web's words for a 429 "Slow down" with its `retryAfter` (seconds); every limit's sentence stays the API's. */
export function slowDownWords(retryAfter?: number): string {
  if (!retryAfter || !Number.isFinite(retryAfter) || retryAfter <= 0) return "Slow down: you're going faster than the site allows. Try again in a moment.";
  const s = Math.ceil(retryAfter);
  const when = s < 90 ? `${s} second${s === 1 ? "" : "s"}` : `${Math.ceil(s / 60)} minutes`;
  return `Slow down: you're going faster than the site allows. Try again in ${when}.`;
}

/** A person as the block list and the request inbox show them (no photo URL: sharedAvatar's rule). */
export interface PersonRef { id: string; name: string; avatar?: Avatar }

/** GET /api/v1/blocks: who I have blocked, newest first, at most MAX_BLOCKS. Only ever shown to me. */
export interface BlockedPerson { user: PersonRef; at: string }
export interface BlocksList { blocks: BlockedPerson[] }

/** GET /api/v1/dms/requests: people waiting to message me (open, not lapsed), newest first. */
export interface DmRequestView { id: string; from: PersonRef; createdAt: string }
export interface DmRequestsList { requests: DmRequestView[] }

/**
 * POST /api/v1/dms answered 202: the DM is a request now (we share only a public room). `requestedAt` is when the
 * request was sent; asking again while it waits answers the same body (a declined request reads the same: declining is
 * quiet, as being ignored).
 */
export interface DmRequested { requested: true; userId: string; requestedAt: string }

export function isDmRequested(x: unknown): x is DmRequested {
  return !!x && typeof x === "object" && (x as { requested?: unknown }).requested === true;
}

/**
 * What a block does, in words (decision 7; the API's docs/PHASE3-SPEC.md M8 section says the same with the code).
 * One way: the blocker's own actions toward the blocked person are unchanged.
 */
export const BLOCKS = Object.freeze({
  hides: [
    "their DM request to you (it reads to them as one you haven't answered, until it lapses)",
    "a new DM from them (they get the answer anyone gets for someone they can't message)",
    "their posts, edits, new reactions and typing in a DM you already have",
    "every notification and mention from them or their agents, to you or your agents (a room's moderation notice excepted)",
  ],
  keeps: [
    "their messages in rooms you share, and yours to them",
    "your page (it follows your page setting)",
    "your own messages to them",
  ],
});
