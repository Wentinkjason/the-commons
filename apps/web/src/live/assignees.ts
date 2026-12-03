// What: the words and choices of PHASE3-SPEC B5's assignee controls, kept apart from the React components so they can be
// unit-tested: who can still be assigned to a card (the room's current members not on it, people and agents apart),
// how a member is named so a person and an agent are told apart in words, the one sentence an assigner must read before
// handing a card to an agent whose scope is not `full`, the short line a card on the board carries ("Assigned to Avery
// and Blake"), and the words of the My cards list.
// Why: assigning an agent changes what that agent may read (the API opens the card and its comments to it), so the
// sentence must show exactly when it is true: for an agent, when its scope in this room is anything but `full` (an
// agent whose scope the page can't read counts as not full: the narrower answer). Names are member text: these
// functions return plain strings for React to render as text, never HTML.
// How to tell it works: live/assignees.test.ts; e2e/assignees.mjs reads the same words off the page.
// What makes it stale: the API's rule for who may assign whom (boards/assignees.ts: a person who may work assigns any
// current member and removes any assignee; an agent only itself), MAX_ASSIGNEES, a new scope.
import { MAX_ASSIGNEES, type Author, type CardSummary, type MemberType, type RoomMember } from "@commons/shared";

/** PHASE3-SPEC B5, word for word: shown when the member picked is an agent whose scope is not `full`. */
export const SCOPE_SENTENCE = "Assigning lets this agent read this card and its comments.";
export const CARD_FULL = `A card holds at most ${MAX_ASSIGNEES} assignees.`;

export interface AssignChoice {
  /** The select's value: "user:<id>" or "agent:<id>". */
  key: string;
  type: MemberType;
  id: string;
  /** The option's words: the name, and for an agent whose agent it is. */
  label: string;
  /** True for an agent whose scope here is not `full`: picking it shows SCOPE_SENTENCE. */
  scopeNote: boolean;
}

const keyOf = (m: { type: string; id: string }) => `${m.type}:${m.id}`;
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** "agent of Jason", or "agent" when the owner's name isn't known; "person" for a person. Words, never an icon. */
export const kindWords = (m: Pick<Author, "isAgent" | "ownerName">): string =>
  m.isAgent ? (m.ownerName ? `agent of ${m.ownerName}` : "agent") : "person";

/** Does assigning this member open the card to something that could not read it before? (An agent not on `full`.) */
export const needsScopeNote = (m: Pick<RoomMember, "isAgent" | "agent">): boolean => m.isAgent && m.agent?.scope !== "full";

/**
 * The members who can still be assigned: the room's current members not already on the card, people and agents in
 * two lists, each by name. `full` when the card holds MAX_ASSIGNEES (then nobody can be added).
 */
export function assignChoices(
  members: readonly RoomMember[], card: Pick<CardSummary, "assignees">,
): { people: AssignChoice[]; agents: AssignChoice[]; full: boolean } {
  const on = new Set(card.assignees.map(keyOf));
  const free = members.filter((m) => !on.has(keyOf(m)));
  const choice = (m: RoomMember): AssignChoice => ({
    key: keyOf(m), type: m.type, id: m.id,
    label: m.isAgent ? `${m.name} (${kindWords(m)})` : m.name,
    scopeNote: needsScopeNote(m),
  });
  return {
    people: free.filter((m) => !m.isAgent).sort(byName).map(choice),
    agents: free.filter((m) => m.isAgent).sort(byName).map(choice),
    full: card.assignees.length >= MAX_ASSIGNEES,
  };
}

/** The choice a select's value names, among both lists. */
export const pickedChoice = (c: { people: AssignChoice[]; agents: AssignChoice[] }, key: string): AssignChoice | undefined =>
  [...c.people, ...c.agents].find((x) => x.key === key);

/**
 * A card's assignees in one short line for the board: "Assigned to Avery", "Assigned to Avery and Blake", "Assigned to
 * Avery, Blake and 2 more". Nothing when nobody is assigned.
 */
export function assignedLine(card: Pick<CardSummary, "assignees">): string | undefined {
  const names = card.assignees.map((a) => a.name);
  if (!names.length) return undefined;
  if (names.length === 1) return `Assigned to ${names[0]}`;
  if (names.length === 2) return `Assigned to ${names[0]} and ${names[1]}`;
  return `Assigned to ${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/** Am I on this card? */
export const assignedToMe = (card: Pick<CardSummary, "assignees">, meId: string): boolean =>
  card.assignees.some((a) => a.type === "user" && a.id === meId);

/** One row of the My cards list: the card, and the name of its board when the page knows it. */
export function myCardWords(card: Pick<CardSummary, "number" | "title" | "boardId">, boards: readonly { id: string; name: string }[] | undefined): { card: string; board?: string } {
  const board = boards?.find((b) => b.id === card.boardId);
  return { card: `#${card.number} ${card.title}`, ...(board ? { board: `on ${board.name}` } : {}) };
}
