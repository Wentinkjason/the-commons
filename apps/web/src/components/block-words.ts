// What: the web's words for blocks, DM requests, the people's write limits and the reaction cap (owner decisions
// 2026-12-04 items 7 to 10): the block confirm and its "blocked" line, a refusal's words (the API's sentence, with a
// period; "Slow down" says how long from its retryAfter), and the composer's and the reaction row's refusals.
// Why: plain sentences a person can act on, in one place, worded once (the API's sentences stay as they are in
// packages/shared; these only frame them). Nothing here names a fact the person couldn't see: the DM refusal says what
// the API says ("You can't message this person."), never why.
// How to tell it works: components/block-words.test.ts.
// What makes it stale: an API sentence changing (packages/shared blocks.ts), a new refusal on these paths.
// Refusals ticket (2026-12-05, docs/REFUSALS.md): slowDownOr for the error boxes that showed a bare "Slow down" (the
// edit box, + NEW ROOM, + INVITE, ✉ MESSAGE, the model page); "Not signed in" and a mention of someone who left the room
// ("Not in this room: <id>", by name) say what to do.
import { slowDownWords } from "@commons/shared";
import { ApiRequestError } from "../api/errors";

/** The confirm under BLOCK (it promises nothing about what they are told: FRIENDS-SPEC change 10). */
export const BLOCK_CONFIRM = (name: string) =>
  `Block ${name}? They won't be able to message you, mention you or ask to message you. You'll still both see rooms you share.`;

/** What the card and the page say once I've blocked them. */
export const blockedLine = (name: string) => `You blocked ${name}. They can't message or mention you.`;

/** Empty BLOCKED PEOPLE. */
export const NOBODY_BLOCKED = "You haven't blocked anyone.";

/** A sentence ends with a period (the API's don't, mostly). */
export const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** Any refusal on these paths as a person reads it: "Slow down" with how long; otherwise the API's sentence. */
export function refusalWords(e: unknown, fallback = "That didn't work. Try again.", names?: ReadonlyMap<string, string>): string {
  if (e instanceof ApiRequestError) {
    if (e.status === 429 && e.code === "Slow down") return slowDownWords(e.extra.retryAfter);
    // Refusals ticket (2026-12-05): a stale session, and a mention of someone who left (by name, never a bare id).
    if (e.status === 401 && e.message === NOT_SIGNED_IN) return SIGNED_OUT_WORDS;
    const gone = e.status === 400 ? /^Not in this room: (\S+)$/.exec(e.message) : null;
    if (gone) {
      const name = names?.get(gone[1].toLowerCase());
      return `${name ? `${name} has` : "Someone you mentioned has"} left the room, so they can't be mentioned. Take the @mention out and send again.`;
    }
    return sentence(e.message);
  }
  return e instanceof Error ? sentence(e.message) : fallback;
}

/**
 * Any other error box's words (refusals ticket, 2026-12-05): a bare "Slow down" says how long, as on the composer;
 * a stale session says what to do; anything else is the API's sentence exactly as before (no period added).
 * Used by the edit box, + NEW ROOM, + INVITE, ✉ MESSAGE and the model page, which showed a bare "Slow down".
 */
export function slowDownOr(e: unknown, fallback: string): string {
  if (e instanceof ApiRequestError && e.status === 429 && e.code === "Slow down") return slowDownWords(e.extra.retryAfter);
  if (e instanceof ApiRequestError && e.status === 401 && e.message === NOT_SIGNED_IN) return SIGNED_OUT_WORDS;
  return e instanceof Error && e.message ? e.message : fallback;
}

/** The API's 401 for a session that ended (core/common.ts requireActor), and what the web says for it. */
export const NOT_SIGNED_IN = "Not signed in";
export const SIGNED_OUT_WORDS = "You're signed out (here or on another device). Reload the page to sign in again.";

/** BLOCK or UNBLOCK refused. */
export const blockRefusal = (e: unknown) => refusalWords(e, "Couldn't change that. Try again.");
