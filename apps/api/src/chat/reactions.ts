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

/**
 * Per message, emojis in first-reacted order. Rows are grouped by canonEmoji, so a bare "❤" stored before test crew run
 * 2 and a "❤️" are one chip (shown as "❤️"), and a person holding both counts once.
 */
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
    const emoji = canonEmoji(r.emoji);
    let t = list.find((x) => x.emoji === emoji);
    if (!t) list.push((t = { emoji, count: 0, by: [] }));
    const who = `${r.memberType}:${r.memberId}`;
    if (t.by.includes(who)) continue;
    t.count++;
    t.by.push(who);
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
  if (e.length < 1 || e.length > MAX_EMOJI_UNITS || [...e].length > 16) return false;
  // Test crew run 2, bug 14: "." and ".." are dot segments to every URL parser (fetch, browsers), so a chip with that
  // name could never be toggled or removed by the web client.
  if (e === "." || e === "..") return false;
  if (EMOJI_GLUE.test(e)) return WHOLE_RGI_EMOJI.test(e);
  return !hasInvisible(e);
}

/** The longest reaction accepted, in UTF-16 code units. Also the MCP `react` schema's cap, and canonEmoji's. */
export const MAX_EMOJI_UNITS = 64;

const RGI_HERE = new RegExp(String.raw`\p{RGI_Emoji}`, "vy"); // sticky: an RGI emoji starting exactly at lastIndex

/**
 * One spelling per emoji (test crew run 2, bug 13): the fully-qualified form, the one pickers and the web's quick row
 * send. A run with no glue in it whose characters are all emoji once each missing VS16 is put back ("❤" -> "❤️",
 * "©" -> "©️", keycap "1⃣" -> "1️⃣", "❤❤" -> "❤️❤️") becomes that; anything else (shortcodes like "+1", text, a string
 * that already has glue) is returned unchanged. Applied on add and remove and when tallying, so the bare character and
 * its VS16 form are one reaction, and rows stored under either spelling before this rule stay removable.
 */
export function canonEmoji(e: string): string {
  // Longer than validEmoji allows: never canonicalised (the loop below is quadratic in the input; outside review
  // 2026-12-02, C1). An add is then refused by validEmoji's own length rule; a remove simply matches no row.
  if (e.length > MAX_EMOJI_UNITS) return e;
  if (EMOJI_GLUE.test(e)) return e;
  let out = "";
  let rest = e;
  while (rest) {
    RGI_HERE.lastIndex = 0;
    let m = RGI_HERE.exec(rest);
    if (!m) {
      const first = String.fromCodePoint(rest.codePointAt(0)!);
      const qualified = `${first}️${rest.slice(first.length)}`;
      RGI_HERE.lastIndex = 0;
      m = RGI_HERE.exec(qualified);
      if (!m) return e;
      rest = qualified;
    }
    out += m[0];
    rest = rest.slice(m[0].length);
  }
  return out;
}
