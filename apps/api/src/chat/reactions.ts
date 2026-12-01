// Reaction tallies. `Reaction.mine` depends on who is looking, so the bus carries viewer-neutral tallies
// (with the member keys that reacted) and each reader -- REST response or websocket socket -- personalizes.
// Works when: chat.test.ts reaction cases pass. Stale when: a message routinely gets thousands of reactions
// (then `by` lists get too big for a NOTIFY payload and need to become counts + a per-viewer lookup).
import { asc, inArray } from "drizzle-orm";
import type { Author, Reaction } from "@commons/shared";
import type { Db } from "../db/index.js";
import { reactions } from "../db/schema.js";

export interface Tally { emoji: string; count: number; by: string[] }

/** Bus payload for reaction.added / reaction.removed. */
export interface ReactionBusData { messageId: string; emoji: string; actor: Author; tallies: Tally[] }
/** What a websocket client receives (matches the web shell's RoomView handler). */
export interface ReactionEventData { messageId: string; emoji: string; actor: Author; reactions: Reaction[] }

/** Per message, emojis in first-reacted order. */
export async function loadTallies(db: Db, messageIds: string[]): Promise<Map<string, Tally[]>> {
  const out = new Map<string, Tally[]>();
  if (!messageIds.length) return out;
  const rows = await db
    .select()
    .from(reactions)
    .where(inArray(reactions.messageId, messageIds))
    .orderBy(asc(reactions.createdAt));
  for (const r of rows) {
    let list = out.get(r.messageId);
    if (!list) out.set(r.messageId, (list = []));
    let t = list.find((x) => x.emoji === r.emoji);
    if (!t) list.push((t = { emoji: r.emoji, count: 0, by: [] }));
    t.count++;
    t.by.push(`${r.memberType}:${r.memberId}`);
  }
  return out;
}

export function personalize(tallies: Tally[] | undefined, viewerKey: string): Reaction[] {
  return (tallies ?? []).map((t) => ({ emoji: t.emoji, count: t.count, mine: t.by.includes(viewerKey) }));
}

/** Emoji path segment: a short run with no whitespace (unicode emoji, or a shortcode like "+1"). */
export function validEmoji(e: string): boolean {
  return e.length >= 1 && e.length <= 64 && [...e].length <= 16 && !/\s/u.test(e);
}
