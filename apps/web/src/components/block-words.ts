// What: the web's words for blocks, DM requests, the people's write limits and the reaction cap (owner decisions
// 2026-12-04 items 7 to 10): the block confirm and its "blocked" line, a refusal's words (the API's sentence, with a
// period; "Slow down" says how long from its retryAfter), and the composer's and the reaction row's refusals.
// Why: plain sentences a person can act on, in one place, worded once (the API's sentences stay as they are in
// packages/shared; these only frame them). Nothing here names a fact the person couldn't see: the DM refusal says what
// the API says ("You can't message this person."), never why.
// How to tell it works: components/block-words.test.ts.
// What makes it stale: an API sentence changing (packages/shared blocks.ts), a new refusal on these paths.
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
export function refusalWords(e: unknown, fallback = "That didn't work. Try again."): string {
  if (e instanceof ApiRequestError) {
    if (e.status === 429 && e.code === "Slow down") return slowDownWords(e.extra.retryAfter);
    return sentence(e.message);
  }
  return e instanceof Error ? sentence(e.message) : fallback;
}

/** BLOCK or UNBLOCK refused. */
export const blockRefusal = (e: unknown) => refusalWords(e, "Couldn't change that. Try again.");
