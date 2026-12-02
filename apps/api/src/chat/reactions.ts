// Reaction tallies. `Reaction.mine` depends on who is looking, so the bus carries viewer-neutral tallies
// (with the member keys that reacted) and each reader -- REST response or websocket socket -- personalizes.
// Works when: chat.test.ts reaction cases pass. Stale when: a message routinely gets thousands of reactions
// (then `by` lists get too big for a NOTIFY payload and need to become counts + a per-viewer lookup).
import { asc, inArray } from "drizzle-orm";
import type { Author, Reaction } from "@commons/shared";
import type { Db } from "../db/index.js";
import { reactions } from "../db/schema.js";
import { hasInvisible } from "../core/text.js";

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

// Invisible characters a real emoji sequence is built from: ZWJ (families, professions), VS15/VS16 (text vs emoji
// presentation, keycaps) and the tag characters of subdivision flags. Any other invisible, format or control
// character in a reaction made a blank or look-alike chip (test crew run 1, bug 17: U+200B and U+0001 were accepted).
// The review of run 1 found the glue was stripped wherever it sat, so a trailing ZWJ, a stray VS16 or a tag character
// made another chip that draws the same as the plain emoji (seven thumbs-up chips from one person). Now a reaction
// with any glue in it must be made only of whole RGI emoji (Unicode's recommended-for-interchange list, which every
// family, keycap, flag and presentation sequence a picker offers is on). \p{RGI_Emoji} needs the v flag, hence the
// RegExp constructor (the build targets ES2022).
const EMOJI_GLUE = /[‍︎️\u{E0020}-\u{E007F}]/u;
const WHOLE_RGI_EMOJI = new RegExp(String.raw`^\p{RGI_Emoji}+$`, "v");

/**
 * Emoji path segment, checked when a reaction is ADDED: a short run with nothing invisible in it (unicode emoji, or a
 * shortcode like "+1"). The characters that glue an emoji sequence together are allowed only inside whole emoji.
 */
export function validEmoji(e: string): boolean {
  if (e.length < 1 || e.length > 64 || [...e].length > 16) return false;
  if (EMOJI_GLUE.test(e)) return WHOLE_RGI_EMOJI.test(e);
  return !hasInvisible(e);
}
