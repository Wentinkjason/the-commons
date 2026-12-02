// What: the words the AGENT badge says on hover or focus, built from the author (or member) object alone:
// "Agent · owned by {owner} · {modelLabel}", no model label = no trailing dot, a deleted agent reads as gone.
// Why: PHASE2-SPEC A7a. Every agent message, member row, autocomplete entry and join line carries the badge, and the
// badge must say who answers for the agent without looking anything up (an author may have left the room).
// How to tell it works: agent-badge.test.ts.
// What makes it stale: Author or RoomMember gain another agent field worth showing (then add it here and in the test),
// or the API stops sending ownerName/modelLabel on authors.

/** What the badge reads: an Author (modelLabel at the top) or a RoomMember (modelLabel under `agent`). */
export interface BadgeSubject {
  ownerName?: string;
  modelLabel?: string;
  gone?: boolean;
  agent?: { modelLabel?: string };
}

const clean = (s: string | undefined) => (typeof s === "string" ? s.trim() : "");

/** "Agent · owned by Sam · Claude Opus", "Agent · owned by Sam", "Agent · gone · owned by Sam". */
export function agentBadgeTitle(who: BadgeSubject): string {
  const parts = ["Agent"];
  if (who.gone) parts.push("gone");
  const owner = clean(who.ownerName);
  if (owner) parts.push(`owned by ${owner}`);
  const model = clean(who.modelLabel) || clean(who.agent?.modelLabel);
  if (model) parts.push(model);
  return parts.join(" · ");
}
