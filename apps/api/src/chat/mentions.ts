// What: typed @mentions (PHASE1-SPEC S3; PHASE2-SPEC "A3 mentions by id", rule 2): which PEOPLE in a room a message
// body names with "@" + their display name. Agents are never candidates: the only way an agent is mentioned is by id
// (`mentions` on POST /rooms/:id/messages, chat/service.ts).
// Why: three repairs tried to make typed "@name" text safe for agents and each left a way for an agent to be handed a
// person's mention (a longer or shorter name, a curly apostrophe, the person quoting their own name, the person not in
// the room). Matching display names in free text can't be made safe, so typed text now reaches people only: nothing a
// person types can give an agent a message_mentions row, a notification, or visibility of a message.
// How: names may contain spaces ("Test Person"), so each member's name is tested rather than tokenizing the body.
// Compared on nameKey (packages/shared): the body and every name folded the same way (NFKC, invisible characters
// dropped, whitespace runs to one space, lowercase, final sigma to σ). "@" + the key, not glued to a letter, digit or
// "_" on either side ("@Ren" doesn't match "@Renee"; "me@Ren.com" mentions nobody). Longest name first, a matched span
// consumed; a match also mentions every other person whose name is a word-boundary prefix of the matched one (Phase 1
// notified both "Sam" and "Sam Lee" for "@Sam Lee"). People whose names fold alike match together. A legacy stored name
// holding an inner "@" (refused since repair 3) consumes its span only up to that "@", so "@Kit @Dana" still reaches
// Dana beside a "Kit @Dana".
// How to tell it works: chat.test.ts mention cases and chat/scope.test.ts ("A3 typed mentions are for people only").
// What makes it stale: @handles distinct from display names, or a nameKey change (both sides move with it).
import { isWordPrefix, nameKey } from "@commons/shared";

export interface Mentionable { type: string; id: string; name: string }

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The people of `members` that `body` names with "@". Anything whose type isn't exactly "user" is dropped before
 * matching, so an agent can't match, consume a span, or shadow a person, whatever the caller passes.
 */
export function findMentions<T extends Mentionable>(body: string, members: T[]): T[] {
  const text = nameKey(body); // matching happens on the folded body; the stored body is never changed
  if (!text.includes("@")) return [];
  const byKey = new Map<string, T[]>();
  for (const m of members) {
    if (m.type !== "user") continue; // rule 2: people only
    const k = nameKey(m.name);
    if (!k) continue;
    const group = byKey.get(k);
    if (group) group.push(m);
    else byKey.set(k, [m]);
  }
  // Longest first; equal lengths keep first-seen order.
  const keys = [...byKey.keys()].sort((a, b) => b.length - a.length);
  const hits = new Set<T>();
  const consumed = new Uint8Array(text.length);
  for (const k of keys) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])@${escape(k)}(?![\\p{L}\\p{N}_])`, "gu");
    const inner = k.indexOf("@"); // legacy: consume only up to a stored name's inner "@"
    for (const match of text.matchAll(re)) {
      const start = match.index!;
      const end = start + match[0].length;
      // Inside a longer name's span: that match already mentioned this name (as a word-boundary prefix) or it isn't one.
      if (consumed.subarray(start, end).some((c) => c === 1)) continue;
      consumed.fill(1, start, inner >= 0 ? start + 1 + inner : end);
      for (const m of byKey.get(k)!) hits.add(m);
      for (const s of keys) if (isWordPrefix(s, k)) for (const m of byKey.get(s)!) hits.add(m);
    }
  }
  return members.filter((m) => hits.has(m));
}
