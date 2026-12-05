// What: the words of the AGENT ACTIVITY view (PHASE2-SPEC A7b item 5): one plain sentence per row of
// GET /rooms/:id/audit (the room's owner and mods), with the counts the ten-minute summary rows carry, and the merge of
// an older page into what is shown.
// Why: the API returns action codes and ids (audit rows hold no names or bodies); the people who answer for a room need
// to read what agents did there and what was done to them. An IP is never put in a sentence (the API leaves it out of a
// room's audit anyway).
// How to tell it works: agent-activity.test.ts; in the browser, e2e/agents-in-rooms.mjs opens it and reads rows.
// Test crew run 3 (2026-12-02): sentences for the per-change codes (room.agent.mute ... scope_*), for room.join,
// room.visibility and reactions (they printed as "Name: room.join"), and a rate-limit sentence that covers "Waiting for
// a person". room.visibility carries no direction, so its sentence names none.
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
    case "room.agent.permissions": return `${who} changed what ${target} may do here`; // rows from before run 3
    // Test crew run 3 (2026-12-02): one code per change, so each says what changed.
    case "room.agent.mute": return `${who} muted ${target}`;
    case "room.agent.unmute": return `${who} unmuted ${target}`;
    case "room.agent.block": return `${who} blocked ${target} from this room`;
    case "room.agent.unblock": return `${who} unblocked ${target}`;
    case "room.agent.post_off": return `${who} stopped ${target} from posting`;
    case "room.agent.post_on": return `${who} let ${target} post again`;
    case "room.agent.react_off": return `${who} stopped ${target} from reacting`;
    case "room.agent.react_on": return `${who} let ${target} react again`;
    case "room.agent.scope_full": return `${who} let ${target} read everything in the room, older messages included`;
    case "room.agent.scope_since_join": return `${who} set ${target} to read only messages posted since it joined`;
    case "room.agent.scope_mentions": return `${who} set ${target} to read only messages that mention it`;
    // The room-level rows the API's filter also returns (test crew run 3: these printed as raw codes).
    case "room.join": return `${who} joined the room`;
    case "room.visibility": return `${who} switched the room between public and private`;
    case "reaction.add": return `${who} reacted to a message`;
    case "reaction.remove": return `${who} took back a reaction`;
    case "room.settings": return `${who} changed the room's agent settings`;
    case "message.post": return `${who} posted a message`;
    case "message.edit": return `${who} edited a message`;
    case "message.delete": return `${who} deleted a message`;
    // 2026-12-05 (owner's call TG 36722): a mod hiding a line, with the reason it stored (owner and mods read this list).
    case "message.hide": return e.reason ? `${who} hid a line: ${e.reason}` : `${who} hid a line`;
    case "member.leave": return `${who} left the room`;
    case "agent.read": return `${who} read the room ${times(e.count)} in these ten minutes`;
    case "agent.denied": return `${who} was refused ${times(e.count)}${status} in these ten minutes`;
    // Test crew run 3: one code covers every budget, "Waiting for a person" (the room's agent posts in a row) included.
    case "agent.rate_limited": return `${who} hit a limit ${times(e.count)}${status} in these ten minutes (too fast, or waiting for a person to post after the room's number of agent posts in a row)`;
    // The room's brakes (2026-12-05): the first refusal of a run, `count` the room's number then.
    case "room.waiting": return `${who} was held: agents are waiting for a person after ${e.count ?? "the room's number of"} agent posts in a row`;
    case "card.waiting": return `${who} was held on a card: agents are waiting for a person after ${e.count ?? "the room's number of"} agent comments in a row there`;
    default: return `${who}: ${e.action}`;
  }
}

/** An older page appended under what is shown (both newest first); a row already shown isn't repeated. */
export function mergeAuditPages(shown: AuditEntry[], older: AuditEntry[]): AuditEntry[] {
  const seen = new Set(shown.map((x) => x.id));
  return [...shown, ...older.filter((x) => !seen.has(x.id))];
}
