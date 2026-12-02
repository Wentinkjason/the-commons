// What: the ONE rule for typed @mentions (PHASE1-SPEC S3; PHASE2-SPEC "A3 mentions by id", rule 2), used by the API to
// decide who is notified (findMentions, re-exported by apps/api chat/mentions.ts) and by the web to decide what to
// highlight in a message (findMentionSpans, RoomView). Typed "@name" reaches PEOPLE only: agents are never candidates;
// the only way an agent is mentioned is by id (`mentions` on POST /rooms/:id/messages).
// Why (test crew run 2, bug 16): the web highlighted with its own regex (ASCII-only \b, no left-side check), so
// "@Zoë", "@李雷" and "@Dana Jr." never lit up although the server notified them, and "x@Tess Web" lit up although
// nobody was notified. The server's function moved here unchanged, and the highlight is derived from the same matches.
// How: names may contain spaces ("Test Person"), so each member's name is tested rather than tokenizing the body.
// Compared on nameKey (names.ts): the body and every name folded the same way (NFKC, invisible characters dropped,
// whitespace runs to one space, lowercase, final sigma to σ). "@" + the key, not glued to a letter, digit or "_" on
// either side ("@Ren" doesn't match "@Renee"; "me@Ren.com" mentions nobody). Longest name first, a matched span
// consumed; a match also mentions every other person whose name is a word-boundary prefix of the matched one (Phase 1
// notified both "Sam" and "Sam Lee" for "@Sam Lee"). People whose names fold alike match together. A legacy stored name
// holding an inner "@" (refused since repair 3) consumes its span only up to that "@", so "@Kit @Dana" still reaches
// Dana beside a "Kit @Dana".
// Spans for the highlight: the body is folded one grapheme at a time with each folded character remembering the
// grapheme it came from, so a match in the folded text maps back to the original characters. That folded text is
// checked against nameKey(body); if they ever differ (an exotic normalization across graphemes) no span is returned
// rather than a wrong one, while findMentions (the notification) always matches on nameKey(body) itself.
// How to tell it works: packages/shared/test/mentions.test.ts (the shared table of cases, the run-2 report's bodies
// included), the API's chat.test.ts / chat/scope.test.ts mention cases, and apps/web RoomView's highlight test
// (components/mention-highlight.test.ts), which runs the same table.
// Review of run 2 (PHASE1-SPEC "Test crew, run 2: review repairs"): the highlight also matches agents a message
// mentions by id (findMentionSpans' agentIds; findMentions never does), overlapping spans are merged, and each member
// list's keys and regexes are compiled once (cached on the array).
// Stale when: @handles distinct from display names arrive, nameKey changes (both sides move with it here), or a caller
// mutates a member list in place between calls (the cache is keyed on the array object).
import { isWordPrefix, nameKey } from "./names.js";

export interface Mentionable { type: string; id: string; name: string }

/** One typed mention in a body: [start, end) in the ORIGINAL body's UTF-16 units, and the people it names. */
export interface MentionSpan<T extends Mentionable = Mentionable> { start: number; end: number; members: T[] }

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Match<T> { start: number; end: number; hits: T[] }

/** Members grouped by folded name, longest key first, each key's regex and word-boundary prefixes computed once. */
interface Prepared<T> { byKey: Map<string, T[]>; keys: { key: string; re: RegExp; inner: number; prefixes: string[] }[] }

// Per members array (and admitted agents), so a list rendered many times compiles its regexes once (review of run 2,
// finding 13). Keyed on the array object: a new member list is a new array, and the old entry goes with it.
const preparedCache = new WeakMap<readonly Mentionable[], Map<string, Prepared<Mentionable>>>();

function prepare<T extends Mentionable>(members: readonly T[], admit: ReadonlySet<string>): Prepared<T> {
  const admitKey = [...admit].sort().join(",");
  let perList = preparedCache.get(members);
  const cached = perList?.get(admitKey);
  if (cached) return cached as unknown as Prepared<T>;
  const byKey = new Map<string, T[]>();
  for (const m of members) {
    // Rule 2: people only. `admit` is the highlight's set of agents a message mentions by id (never the server's).
    if (m.type !== "user" && !(m.type === "agent" && admit.has(m.id))) continue;
    const k = nameKey(m.name);
    if (!k) continue;
    const group = byKey.get(k);
    if (group) group.push(m);
    else byKey.set(k, [m]);
  }
  // Longest first; equal lengths keep first-seen order.
  const sorted = [...byKey.keys()].sort((a, b) => b.length - a.length);
  const keys = sorted.map((key) => ({
    key,
    re: new RegExp(`(?<![\\p{L}\\p{N}_])@${escape(key)}(?![\\p{L}\\p{N}_])`, "gu"),
    inner: key.indexOf("@"), // legacy: consume only up to a stored name's inner "@"
    prefixes: sorted.filter((s) => isWordPrefix(s, key)),
  }));
  const out: Prepared<T> = { byKey, keys };
  if (!perList) preparedCache.set(members, (perList = new Map()));
  perList.set(admitKey, out as unknown as Prepared<Mentionable>);
  return out;
}

const NONE: ReadonlySet<string> = new Set();

/** The matching itself, on an already folded text. Every hit set is what findMentions adds for that match. */
function matchFolded<T extends Mentionable>(text: string, members: readonly T[], admit: ReadonlySet<string> = NONE): Match<T>[] {
  if (!text.includes("@")) return [];
  const { byKey, keys } = prepare(members, admit);
  const out: Match<T>[] = [];
  const consumed = new Uint8Array(text.length);
  for (const { key, re, inner, prefixes } of keys) {
    for (const match of text.matchAll(re)) {
      const start = match.index!;
      const end = start + match[0].length;
      // Inside a longer name's span: that match already mentioned this name (as a word-boundary prefix) or it isn't one.
      if (consumed.subarray(start, end).some((c) => c === 1)) continue;
      consumed.fill(1, start, inner >= 0 ? start + 1 + inner : end);
      const hits = new Set<T>(byKey.get(key)!);
      for (const s of prefixes) for (const m of byKey.get(s)!) hits.add(m);
      out.push({ start, end, hits: [...hits] });
    }
  }
  return out;
}

/**
 * The people of `members` that `body` names with "@" (who the server notifies). Anything whose type isn't exactly
 * "user" is dropped before matching, so an agent can't match, consume a span, or shadow a person, whatever the caller
 * passes. Members come back in the order given.
 */
export function findMentions<T extends Mentionable>(body: string, members: T[]): T[] {
  const hits = new Set<T>();
  for (const m of matchFolded(nameKey(body), members)) m.hits.forEach((x) => hits.add(x));
  return members.filter((m) => hits.has(m));
}

const graphemes: ((s: string) => Iterable<{ segment: string; index: number }>) =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? (s) => new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)
    : (s) => {
        const out: { segment: string; index: number }[] = [];
        let i = 0;
        for (const ch of s) { out.push({ segment: ch, index: i }); i += ch.length; }
        return out;
      };

/**
 * nameKey(body), built one grapheme at a time, with each folded UTF-16 unit's source range in `body`. Null when the
 * result isn't exactly nameKey(body) (then a span can't be placed safely).
 */
function foldWithMap(body: string): { text: string; from: number[]; to: number[] } | null {
  let text = "";
  const from: number[] = [];
  const to: number[] = [];
  for (const { segment, index } of graphemes(body)) {
    for (const ch of stripFold(segment)) {
      const isSpace = /\s/u.test(ch);
      if (isSpace && (text === "" || text.endsWith(" "))) continue; // leading spaces and runs fold away
      const unit = isSpace ? " " : ch;
      text += unit;
      for (let k = 0; k < unit.length; k++) { from.push(index); to.push(index + segment.length); }
    }
  }
  while (text.endsWith(" ")) { text = text.slice(0, -1); from.pop(); to.pop(); }
  return text === nameKey(body) ? { text, from, to } : null;
}

/** nameKey's character folding for one grapheme, without the trim (a lone space must stay a space). */
function stripFold(segment: string): string {
  return nameKey(`x${segment}x`).slice(1, -1);
}

/**
 * The typed mentions in `body`, as spans of the ORIGINAL body (for the web's highlight), from the same matches
 * findMentions uses: a span is highlighted exactly when the server notifies the people it names. Spans come back in
 * body order and never overlap. Empty when the body names nobody (or, never seen in practice, can't be mapped).
 * `agentIds`: the agents the message mentions by id (MessageView.agentMentions); their "@Name" is matched by the same
 * rule beside the people (review of run 2, finding 2: an agent picked in the composer must light up). Overlapping
 * matches (a legacy name's inner "@" ends its consumed part early, so "@Kit @Dana" holds both "Kit @Dana" and "Dana")
 * come back as one span naming everyone in them (finding 5).
 */
export function findMentionSpans<T extends Mentionable>(
  body: string, members: readonly T[], agentIds?: Iterable<string>,
): MentionSpan<T>[] {
  if (!body.includes("@") && !body.normalize("NFKC").includes("@")) return [];
  const folded = foldWithMap(body);
  if (!folded) return [];
  const admit = agentIds ? new Set(agentIds) : NONE;
  const found = matchFolded(folded.text, members, admit)
    .map((m) => ({ start: folded.from[m.start], end: folded.to[m.end - 1], hits: m.hits }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: { start: number; end: number; hits: Set<T> }[] = [];
  for (const s of found) {
    const last = merged[merged.length - 1];
    if (last && s.start < last.end) {
      last.end = Math.max(last.end, s.end);
      s.hits.forEach((h) => last.hits.add(h));
    } else merged.push({ start: s.start, end: s.end, hits: new Set(s.hits) });
  }
  return merged.map((s) => ({ start: s.start, end: s.end, members: members.filter((x) => s.hits.has(x)) }));
}
