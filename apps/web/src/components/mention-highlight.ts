// What: a message body cut into plain text and highlighted @mentions, for RoomView. The spans come from the shared
// mention rule (packages/shared mentions.ts, findMentionSpans), the very matches the API notifies on, plus the agents
// the message mentions by id (MessageView.agentMentions), matched by the same rule.
// Why (test crew run 2, bug 16): RoomView built its own regex (ASCII-only \b, no check on the left), so "@Zoë",
// "@李雷" and "@Dana Jr." never highlighted although the server notified them, and "x@Tess Web" highlighted with
// nobody notified. "Is it me" is decided by id now, not by comparing names. Review of run 2: a picked agent lit up
// before that fix and went dark after it (finding 2; now by id, so a hand-typed agent name still doesn't light up,
// as the server doesn't mention it); a legacy name's inner "@" printed text twice (finding 5; spans never overlap
// now); and every render re-ran the matching for every message (finding 13; cached per member list and body).
// How to tell it works: mention-highlight.test.ts runs the shared table (packages/shared/test/mention-cases.ts)
// through this function, plus the agent, legacy-"@" and cache cases. Stale when: RoomView stops highlighting
// mentions, or member lists start being mutated in place (the cache is keyed on the array).
import { findMentionSpans, type Mentionable } from "@commons/shared";

export type BodySegment = { text: string; mention?: { me: boolean } };

// members array -> "agentIds|meId|body" -> segments. A new member list is a new array, so the old cache goes with it.
const cache = new WeakMap<readonly Mentionable[], Map<string, BodySegment[]>>();
const CACHE_MAX = 2000; // per member list; a long-open room's memory stays bounded

/** `body` as segments in order; joined, their texts are exactly `body`. */
export function mentionSegments(
  body: string, members: readonly Mentionable[], meId?: string, agentIds?: readonly string[],
): BodySegment[] {
  if (!body.includes("@") && !body.normalize("NFKC").includes("@")) return [{ text: body }];
  const key = `${agentIds?.join(",") ?? ""}|${meId ?? ""}|${body}`;
  let perList = cache.get(members);
  const hit = perList?.get(key);
  if (hit) return hit;
  const out = segmentsOf(body, members, meId, agentIds);
  if (!perList) cache.set(members, (perList = new Map()));
  if (perList.size >= CACHE_MAX) perList.clear();
  perList.set(key, out);
  return out;
}

function segmentsOf(body: string, members: readonly Mentionable[], meId?: string, agentIds?: readonly string[]): BodySegment[] {
  const spans = findMentionSpans(body, members, agentIds);
  if (!spans.length) return [{ text: body }];
  const out: BodySegment[] = [];
  let last = 0;
  for (const s of spans) {
    if (s.start < last) continue; // never expected (spans don't overlap); never print text twice
    if (s.start > last) out.push({ text: body.slice(last, s.start) });
    out.push({ text: body.slice(s.start, s.end), mention: { me: !!meId && s.members.some((m) => m.id === meId) } });
    last = s.end;
  }
  if (last < body.length) out.push({ text: body.slice(last) });
  return out;
}
