// What: the composer's mention logic as pure functions: the "@partial" before the caret, the autocomplete list (people
// and agents), inserting a picked member as "@Name ", remembering who was picked, and which picks go out as `mentions`
// ids when the message is sent.
// Why: PHASE2-SPEC "A3 mentions by id": the server never lets typed "@name" text reach an agent, so the only way to
// mention an agent is by id. Picking a member from the @ list remembers its {type, id} and WHERE it inserted "@Name";
// every edit moves those spans (track) and an edit inside one ends it; on send, every pick with a span still reading its
// "@Name" as a whole name goes in `mentions`. A person typed by hand without picking still gets mentioned by the
// server's typed-mention rule (people only). Pure, because the house has no DOM test setup.
// Repair (2026-12-02, verifier finding, LOW): picks were found by searching the body for "@Name", so a pick of "Sam"
// was kept alive by "@Sam Lee" typed for an unpicked Sam Lee, and a pick survived deleting its text and typing the name
// back by hand. Now a pick counts only while the exact "@Name" it inserted is still there, at a word boundary, and not
// as the start of a longer room member's name typed after it.
// A7b (2026-12-02): a pick whose member is no longer in the room (left, removed, blocked since the pick) is not sent:
// the API refuses the whole post with "Not in this room".
// How to tell it works: mention-picks.test.ts passes (`npm test -w apps/web`); in the browser, picking an agent from
// the @ list and sending reaches it (its `mentions` scope shows the message), typing its name by hand does not.
// What makes it stale: the request's `mentions` shape (packages/shared MentionRef) changes, the composer stops inserting
// "@Name" for a pick or stops passing every text change through track(), or the textarea starts rewriting text itself
// (autocorrect replacing a whole word inside a span ends that pick, which is the safe side).
import { MAX_MENTIONS, type MentionRef, type RoomMember } from "@commons/shared";

/** Where a pick inserted "@" + name in the composer's text (an offset into that text, kept current by track). */
export interface Span { at: number; name: string }

/** A member picked from the @ list: what goes out (type, id) and every place its "@Name" was inserted. */
export interface Picked { type: MentionRef["type"]; id: string; spans: Span[] }

/**
 * The "@partial" right before the caret, if any (not glued to a word: "me@Ha" is an address). Test crew run 3 (UX 4):
 * with `members`, a partial with spaces in it ("@Ivo M") still counts while some member's name starts with it, so the
 * list stays open across the space of a two-word name instead of closing and letting Enter send half a message.
 */
export function mentionQuery(text: string, caret: number, members?: readonly Pick<RoomMember, "name">[]): { start: number; q: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([\p{L}\p{N}_.-]*)$/u.exec(before);
  if (m) return { start: caret - m[2].length - 1, q: m[2].toLowerCase() };
  if (!members?.length) return null;
  const long = /(^|\s)@(\S[^@\n]*)$/u.exec(before);
  if (!long || long[2].length > 80) return null;
  const q = long[2].toLowerCase();
  if (!members.some((x) => x.name.includes(" ") && x.name.toLowerCase().startsWith(q))) return null;
  return { start: caret - long[2].length - 1, q };
}

/**
 * Agents whose "@Name" is in the text as a whole name but wasn't picked from the list (test crew run 3, UX 4): the
 * server never lets typed text reach an agent, so the composer says so under the box. Names, in the order given.
 */
export function typedAgents(text: string, picked: Picked[], members: Pick<RoomMember, "type" | "id" | "name" | "isAgent">[]): string[] {
  const sent = new Set(mentionsToSend(text, picked, members).map((m) => `${m.type}:${m.id}`));
  return members
    .filter((m) => m.isAgent && !sent.has(`${m.type}:${m.id}`))
    .filter((m) => {
      for (let at = text.indexOf(`@${m.name}`); at >= 0; at = text.indexOf(`@${m.name}`, at + 1)) if (wholeAt(text, at, m.name)) return true;
      return false;
    })
    .map((m) => m.name);
}

/** Autocomplete: names starting with the query first, then names containing it; at most six. Agents included. */
export function matchMembers(members: RoomMember[], q: string): RoomMember[] {
  return members
    .filter((m) => m.name.toLowerCase().includes(q))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)))
    .slice(0, 6);
}

/**
 * The popup's pick as an index into a list of `count` (outside review 2026-12-02, M24): the list can shrink under the
 * pick while the query stays the same (a member left), so the pick is read clamped; 0 for an empty list.
 */
export function clampPick(pick: number, count: number): number {
  return count > 0 ? Math.min(Math.max(pick, 0), count - 1) : 0;
}

/** Replace the "@partial" (and the rest of that word) with "@Name " and put the caret after it. */
export function insertMention(text: string, caret: number, query: { start: number }, m: Pick<RoomMember, "name">): { text: string; caret: number } {
  const after = text.slice(caret);
  return {
    text: `${text.slice(0, query.start)}@${m.name} ${after.replace(/^\S*/, "")}`,
    caret: query.start + m.name.length + 2,
  };
}

/**
 * Remember that `m` was just inserted as "@Name" at offset `at` of the new text (one entry per member, one span per
 * insertion). Call it on the text insertMention returned, after track() has moved the older spans to that text.
 */
export function remember(picked: Picked[], m: Pick<RoomMember, "type" | "id" | "name">, at: number): Picked[] {
  const span: Span = { at, name: m.name };
  const i = picked.findIndex((x) => x.type === m.type && x.id === m.id);
  if (i < 0) return [...picked, { type: m.type, id: m.id, spans: [span] }];
  return picked.map((x, j) => (j === i ? { ...x, spans: [...x.spans, span].sort((a, b) => a.at - b.at) } : x));
}

/**
 * Follow the picks from `before` to `after` (one textarea change). The change is read as one edit (the common prefix
 * and suffix are untouched); a span wholly before or after it stays (moved by the length change), and a span the edit
 * touches ends: typing or deleting inside "@Name" drops that pick there for good, so typing the name back by hand never
 * revives it. Typing right before or right after a span keeps it. A pick with no span left is forgotten.
 * `caret`: where the caret is in `after` (the textarea's selectionStart after the change); the edit ends there.
 */
export function track(picked: Picked[], before: string, after: string, caret?: number): Picked[] {
  if (before === after || !picked.length) return picked;
  let s = 0;
  let e1 = before.length;
  let e2 = after.length;
  // Repair (A7b review, finding 4): with the caret after the edit, the edit's end is known instead of guessed. Without
  // it, deleting a picked "@Name " right before an identical hand-typed "@Name" reads as the SECOND one going, and the
  // pick lives on over text typed by hand. The caret is trusted only when the text after it is the old text's tail.
  const tail = caret === undefined ? -1 : after.length - caret;
  if (caret !== undefined && caret >= 0 && caret <= after.length && tail <= before.length && before.endsWith(after.slice(caret))) {
    e2 = caret;
    e1 = before.length - tail;
    const lim = Math.min(e1, e2);
    while (s < lim && before[s] === after[s]) s++;
  } else {
    while (s < before.length && s < after.length && before[s] === after[s]) s++;
    while (e1 > s && e2 > s && before[e1 - 1] === after[e2 - 1]) { e1--; e2--; }
  }
  const delta = e2 - e1;
  const out: Picked[] = [];
  for (const p of picked) {
    const spans = p.spans.flatMap((sp) => {
      const end = sp.at + 1 + sp.name.length;
      if (end <= s) return [sp]; // before the edit (typing right after it included)
      if (sp.at >= e1) return [{ ...sp, at: sp.at + delta }]; // after the edit (typing right before it included)
      return []; // the edit touched it
    });
    if (spans.length) out.push({ ...p, spans });
  }
  return out;
}

const WORD_BEFORE = /[\p{L}\p{N}_]$/u;
const WORD_AFTER = /^[\p{L}\p{N}_]/u;

/** "@" + name sits at `at` in `text` as a whole name: not glued to a letter, digit or "_" on either side. */
const wholeAt = (text: string, at: number, name: string) =>
  text.startsWith(`@${name}`, at) && !WORD_BEFORE.test(text.slice(0, at)) && !WORD_AFTER.test(text.slice(at + 1 + name.length));

/**
 * The `mentions` to send for `text` (the composer's text as typed, untrimmed: the spans are offsets into it): every
 * pick with a span that still reads its "@Name" there as a whole name, and isn't the start of a longer room member's
 * name typed after it ("@Sam" + " Lee" with a member "Sam Lee" in `members` is Sam Lee's, not Sam's). In pick order.
 */
export function mentionsToSend(text: string, picked: Picked[], members: Pick<RoomMember, "type" | "id" | "name">[]): MentionRef[] {
  const counts = (p: Picked, sp: Span) =>
    wholeAt(text, sp.at, sp.name) &&
    !members.some((o) => !(o.type === p.type && o.id === p.id) && o.name.length > sp.name.length && wholeAt(text, sp.at, o.name));
  // A7b: never an id for someone no longer in the room (left, removed, or blocked since the pick): the API refuses the
  // whole post with "Not in this room". `members` is the room's current list (live through member.left).
  const here = (p: Picked) => members.some((o) => o.type === p.type && o.id === p.id);
  return picked.filter((p) => here(p) && p.spans.some((sp) => counts(p, sp))).map((p) => ({ type: p.type, id: p.id }));
}

// Beta card #32 (2026-12-17, the owner's own design: "just a checkbox comes up next to each name so you can just click
// the checkbox and then send them all at once"): the @ list has a box beside each name; ticked names are kept (by type
// and id) while the query is typed to filter the list, and one press adds them all, each a pick by id exactly like a
// single pick (so agents are reached). There is no @all. The API refuses a post with more than MAX_MENTIONS
// `mentions`, so ticking stops there and the list says so (MENTION_CAP_WORDS).

/** Said in the @ list once the message holds as many mentions as a message may have. */
export const MENTION_CAP_WORDS = `A message can mention ${MAX_MENTIONS} people and agents at most.`;

/** A ticked member in the @ list: enough to insert it and send its id. */
export type Ticked = Pick<RoomMember, "type" | "id" | "name">;

const keyOf = (m: Pick<RoomMember, "type" | "id">) => `${m.type}:${m.id}`;

/** Tick `m` if it isn't ticked, untick it if it is. Ticks keep the order they were ticked in. */
export function toggleTick(ticks: readonly Ticked[], m: Ticked): Ticked[] {
  return ticks.some((t) => keyOf(t) === keyOf(m)) ? ticks.filter((t) => keyOf(t) !== keyOf(m)) : [...ticks, { type: m.type, id: m.id, name: m.name }];
}

export const isTicked = (ticks: readonly Ticked[], m: Pick<RoomMember, "type" | "id">) => ticks.some((t) => keyOf(t) === keyOf(m));

/** "type:id" of every member already mentioned by id in `text` (a pick still standing). Never added twice. */
export function alreadyMentioned(text: string, picked: Picked[], members: Pick<RoomMember, "type" | "id" | "name">[]): Set<string> {
  return new Set(mentionsToSend(text, picked, members).map(keyOf));
}

export const mentionKey = keyOf;

/** How many more members can be ticked: the cap less those already mentioned and those ticked. Never below 0. */
export function roomLeft(mentioned: number, ticked: number): number {
  return Math.max(0, MAX_MENTIONS - mentioned - ticked);
}

/**
 * Add several members at once in place of the "@partial" (and the rest of that word): "@Ana @Bo @Cy ", the caret after
 * it, and every one remembered as a pick at its own offset (so each goes out as `mentions` on send, agents included).
 * `add` in the order given; one already mentioned in `text`, or named twice, is skipped; past MAX_MENTIONS the rest
 * are left out and counted in `cut`. With nothing left to add, the "@partial" is simply taken away.
 */
export function insertMany(
  text: string, caret: number, query: { start: number }, add: readonly Ticked[], picked: Picked[],
  members: Pick<RoomMember, "type" | "id" | "name">[],
): { text: string; caret: number; picked: Picked[]; added: Ticked[]; cut: number } {
  const there = alreadyMentioned(text, picked, members);
  const fresh: Ticked[] = [];
  for (const m of add) if (!there.has(keyOf(m)) && !fresh.some((f) => keyOf(f) === keyOf(m))) fresh.push(m);
  const added = fresh.slice(0, Math.max(0, MAX_MENTIONS - there.size));
  const words = added.map((m) => `@${m.name} `).join("");
  const next = `${text.slice(0, query.start)}${words}${text.slice(caret).replace(/^\S*/, "")}`;
  const end = query.start + words.length;
  let out = track(picked, text, next, end);
  let at = query.start;
  for (const m of added) { out = remember(out, m, at); at += m.name.length + 2; }
  return { text: next, caret: end, picked: out, added, cut: fresh.length - added.length };
}
