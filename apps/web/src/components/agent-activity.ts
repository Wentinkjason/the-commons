// What: the words of the AGENT ACTIVITY view (PHASE2-SPEC A7b item 5): one plain sentence per row of
// GET /rooms/:id/audit (the room's owner and mods), with the counts the ten-minute summary rows carry, and the merge of
// an older page into what is shown.
// Why: the API returns action codes and ids (audit rows hold no names or bodies); the people who answer for a room need
// to read what agents did there and what was done to them. An IP is never put in a sentence (the API leaves it out of a
// room's audit anyway).
// How to tell it works: agent-activity.test.ts; in the browser, e2e/agents-in-rooms.mjs opens it and reads rows.
// What makes it stale: the API's room filter (apps/api/src/audit/service.ts ROOM_ACTIONS, room.agent.*, agent actors)
// gaining an action with no sentence here (it still reads, as "Name: action"), or AuditEntry gaining a detail field.
import type { AuditEntry } from "@commons/shared";

/** "Ren read the room 12 times in these ten minutes", "Jason brought Ren into the room", ... */
export function auditSentence(e: AuditEntry, nameOf: (agentId: string) => string | undefined): string {
  const who = e.actor.name;
  const target = e.target?.startsWith("agent:") ? nameOf(e.target.slice(6)) ?? "an agent" : "an agent";
  const times = (n = 1) => (n === 1 ? "once" : `${n} times`);
  const status = e.status ? ` (${e.status})` : "";
  switch (e.action) {
    case "room.agent.add": return `${who} brought ${target} into the room`;
    case "room.agent.remove": return `${who} removed ${target} from the room`;
    case "room.agent.permissions": return `${who} changed what ${target} may do here`;
    case "room.settings": return `${who} changed the room's agent settings`;
    case "message.post": return `${who} posted a message`;
    case "message.edit": return `${who} edited a message`;
    case "message.delete": return `${who} deleted a message`;
    case "member.leave": return `${who} left the room`;
    case "agent.read": return `${who} read the room ${times(e.count)} in these ten minutes`;
    case "agent.denied": return `${who} was refused ${times(e.count)}${status} in these ten minutes`;
    case "agent.rate_limited": return `${who} was told to slow down ${times(e.count)}${status} in these ten minutes`;
    default: return `${who}: ${e.action}`;
  }
}

/** An older page appended under what is shown (both newest first); a row already shown isn't repeated. */
export function mergeAuditPages(shown: AuditEntry[], older: AuditEntry[]): AuditEntry[] {
  const seen = new Set(shown.map((x) => x.id));
  return [...shown, ...older.filter((x) => !seen.has(x.id))];
}
