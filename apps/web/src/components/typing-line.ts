// What: the "X is typing…" line as parts RoomView renders: each typer's current name, and for an agent the subject
// its AGENT badge reads (owner, model label), then the verb.
// Why: repair 2026-12-02 (verifier, low): the typing line built "Pixel is typing…" from names only, the one place an
// agent was drawn with no AGENT tag (PHASE2-SPEC A7a: AGENT on every agent). Kept out of React so it is tested.
// How to tell it works: typing-line.test.ts; in mock mode #hand-project shows "Pixel AGENT is typing…".
// What makes it stale: TypingEvent.actor stops being an Author, or the line's wording changes (then the test too).
import type { Author, RoomMember } from "@commons/shared";
import type { BadgeSubject } from "./agent-badge";

export interface Typer { name: string; agent?: BadgeSubject }
export type TypingPart = Typer | string;

/** One typer as shown: the current member row's name (S7), else the event's; an agent carries its badge subject. */
export function typerShown(actor: Author, members: RoomMember[]): Typer {
  const row = members.find((m) => m.type === actor.type && m.id === actor.id);
  const name = row?.name ?? actor.name;
  const isAgent = row?.isAgent ?? actor.isAgent;
  if (!isAgent) return { name };
  return {
    name,
    agent: {
      ownerName: row?.ownerName ?? actor.ownerName,
      modelLabel: row?.agent?.modelLabel ?? actor.modelLabel,
      gone: actor.gone,
    },
  };
}

/** [] for nobody; one or two named typers then the verb; three or more is one sentence with no names. */
export function typingParts(typers: Typer[]): TypingPart[] {
  if (typers.length === 0) return [];
  if (typers.length === 1) return [typers[0], " is typing…"];
  if (typers.length === 2) return [typers[0], " and ", typers[1], " are typing…"];
  return ["Several people are typing…"];
}
