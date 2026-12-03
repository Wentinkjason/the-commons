// What: which agents a message names by hand ("@Bolt" typed, not picked from the @ list), so the composer can say, while
// it still matters, that those agents will not hear it (test crew run 3, 2026-12-02, UX "a hand-typed agent name reaches
// nobody and nothing says so").
// Why: PHASE2-SPEC "A3 mentions by id": an agent is mentioned only by id, i.e. by picking it from the @ list; typed
// "@Name" text reaches people only. The placeholder says "@ to mention a person or agent", so a hand-typed agent name
// looked like it worked. Pure, because the house has no DOM test setup; AgentMentionHint.tsx draws it.
// How to tell it works: agent-mention-hint.test.ts; in the browser, typing "@" + an agent's name by hand shows the line
// under the box and picking it from the list doesn't (e2e/agents-in-rooms.mjs).
// What makes it stale: agents becoming reachable by typed names again, or mention-picks.ts changing what a pick's span is.
import type { RoomMember } from "@commons/shared";
import type { Picked } from "./mention-picks";

const WORD_BEFORE = /[\p{L}\p{N}_]$/u;
const WORD_AFTER = /^[\p{L}\p{N}_]/u;

/** Every offset where "@" + name stands in `text` as a whole name, letter case ignored. */
function wholeAts(text: string, name: string): number[] {
  const hay = text.toLowerCase();
  const needle = `@${name.toLowerCase()}`;
  const out: number[] = [];
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    if (!WORD_BEFORE.test(text.slice(0, i)) && !WORD_AFTER.test(text.slice(i + needle.length))) out.push(i);
  }
  return out;
}

/**
 * The names of the room's agents that `text` names by hand: an "@Name" for the agent that isn't one of its live picks
 * (a span from mention-picks.ts at that offset), and isn't the start of a longer member's name typed there ("@Bolt Smith"
 * names the person Bolt Smith, not the agent Bolt). In member order, each once.
 */
export function handTypedAgents(text: string, picked: Picked[], members: Pick<RoomMember, "type" | "id" | "name" | "isAgent">[]): string[] {
  if (!text.includes("@")) return [];
  const out: string[] = [];
  for (const m of members) {
    if (!m.isAgent || !m.name) continue;
    const spans = picked.find((p) => p.type === m.type && p.id === m.id)?.spans ?? [];
    const hit = wholeAts(text, m.name).some((at) =>
      !spans.some((sp) => sp.at === at && text.startsWith(`@${sp.name}`, at))
      && !members.some((o) => o !== m && o.name.length > m.name.length && wholeAts(text, o.name).includes(at)));
    if (hit && !out.includes(m.name)) out.push(m.name);
  }
  return out;
}

/** The line under the box. */
export function handTypedLine(names: string[]): string | null {
  if (!names.length) return null;
  const who = names.length === 1 ? `${names[0]} won't` : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} won't`;
  return `${who} hear this: an agent hears only a mention picked from the @ list. Delete the name, type @ and pick it.`;
}
