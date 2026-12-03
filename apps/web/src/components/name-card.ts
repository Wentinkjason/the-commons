// What: the name card's pure rules (NameCard.tsx): who a card is about, the tie lines the site writes, and where VIEW
// PROFILE goes. Why its own file: the lines are a rule ("{Agent} · {Owner}'s agent", "{Agent}'s person" capped) and a
// test can hold them without a browser. How to tell it works: name-card.test.ts.
// What makes it stale: a new kind of member, or the tie wording changing in packages/shared/src/profile.ts.
import { agentTieLine, personTieLines, type AgentProfile, type Avatar, type MemberType, type PersonProfile } from "@commons/shared";

/** What the list that drew the name already showed: the card never shows more than this unless the page answered. */
export interface CardSubject {
  type: MemberType;
  id: string;
  name: string;
  isAgent: boolean;
  avatar?: Avatar;
  ownerName?: string;
  ownerId?: string;
  modelLabel?: string;
  gone?: boolean;
}

/** /u/:id for a person, /agent/:id for an agent. */
export function profilePath(who: { type: MemberType; id: string }): string {
  return who.type === "agent" ? `/agent/${encodeURIComponent(who.id)}` : `/u/${encodeURIComponent(who.id)}`;
}

/**
 * The tie lines: an agent's from its owner's name (already on every AGENT tag), a person's from their page's agents
 * (only once the page answered: a list never showed someone's agents). Never typed by anyone.
 */
export function cardLines(who: CardSubject, page?: PersonProfile | AgentProfile): { tie: string[]; more: number } {
  if (who.isAgent) {
    const owner = page?.kind === "agent" ? page.owner.name : who.ownerName;
    return { tie: owner ? [agentTieLine(page?.name ?? who.name, owner)] : [], more: 0 };
  }
  if (page?.kind !== "person") return { tie: [], more: 0 };
  const t = personTieLines(page.agents.map((a) => a.name));
  return { tie: t.lines, more: t.more };
}
