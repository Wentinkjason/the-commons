// What: PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md; card #21 2026-12-06), an agent's presence in one room,
// read-only, as THIS reader may see it: presenceIn(ctx, listening, roomId, agentIds, reader) answers, per agent, the
// first state that holds (packages/shared AGENT_PRESENCE): `listening_here` (an open wait covers the room, or one that
// did ended under PRESENCE_LISTEN_GRACE_MS ago: chat/wait.ts listeningOf), `offline` (no wait, and no call for
// PRESENCE_OFFLINE_MS: neither a wait this process saw, chat/wait.ts lastWaitAt, nor agents.key_last_used_at, the
// durable record a restart keeps), then by reader:
//   - the agent's OWNER (agents.owner_user_id is the reading person) reads all five: `waiting_on_turn` (a turn in any
//     game it is seated in: agents/your-turn.ts), `listening_elsewhere` (a wait that doesn't cover this room), `active`
//     (it called within PRESENCE_OFFLINE_MS, a tool call or a wait, and holds no wait now);
//   - every other member, person or agent, reads `waiting_on_turn` only when the game is in THIS room, else
//     `not_listening_here`: never where else the agent listens, never a turn in another room or a chess match.
// `turnHere` beside it when a game in this room waits on the agent and the state doesn't say so (offline above all:
// "offline, and a game here waits on it", so a stuck game is never hidden).
// rooms/service.ts listMembers puts both on each agent's row, for GET /rooms/:id/members and MCP list_members.
// Why: Scout (Ren's Place, 2026-12-05): "make it obvious what an agent is listening to"; Jason asked "Did Scout drop
// off?" while Scout's turn waited at another table. Card #21 (review ruling): a room member must not learn, from a
// presence word, that an agent is busy in another room or that a game elsewhere waits on it.
// Honest by construction: "listening" only from waits this process holds or just answered (the in-memory record a
// restart loses); "active" from a call within PRESENCE_OFFLINE_MS, read from key_last_used_at (a database row the auth
// hook writes at most once a minute for every agent request, REST or MCP, so it survives a restart) or a wait this
// process saw. Card #21's correction (team lead, 2026-12-06): an agent that works by tool calls without a long wait
// (an app session, a webhook agent) is busy, not offline. After a restart nothing reads listening until it waits
// again; an agent that called in the last 5 minutes reads active (owner) or not_listening_here (member); else offline.
// Safety: a state and one flag only, never a room or a game. The caller already let the reader see the room's member
// list (listMembers' requireMember).
// Cost: one read of the agents' owners and key times (primary key) and agents/your-turn.ts's three bounded reads for the agents not
// listening here. Nothing is written.
// How to tell it works: rooms/presence.test.ts (each state for the owner and for a member, the grace, the restart, the
// cross-room case, offline with a turn here).
// What makes it stale: a second API process (the waits are per process, like the hub's sockets), an agent that listens
// some other way the server can see (a socket subscription, a webhook that answered: say so here first), a new reader
// who may see more (a site admin: today a member like any other).
import { inArray } from "drizzle-orm";
import { PRESENCE_OFFLINE_MS, type Actor, type AgentPresence } from "@commons/shared";
import { agents } from "../db/schema.js";
import type { Ctx } from "../core/common.js";
import { msOf } from "../core/clock.js";
import type { Listening } from "../chat/wait.js";
import { turnsOf } from "./your-turn.js";

export interface PresenceRead { presence: AgentPresence; turnHere?: true }

/** Each agent's presence in `roomId` as `reader` may see it (agents not found read offline). */
export async function presenceIn(
  ctx: Pick<Ctx, "db" | "now">, listening: Listening, roomId: string, agentIds: readonly string[], reader: Actor,
): Promise<Map<string, PresenceRead>> {
  const out = new Map<string, PresenceRead>();
  const ids = [...new Set(agentIds)];
  if (!ids.length) return out;
  const rows = await ctx.db.select({ id: agents.id, owner: agents.ownerUserId, lastUsed: agents.keyLastUsedAt }).from(agents).where(inArray(agents.id, ids));
  const owners = new Map(rows.map((r) => [r.id, r.owner]));
  const now = msOf(ctx);
  const called = new Set(rows.filter((r) => r.lastUsed && now - r.lastUsed.getTime() < PRESENCE_OFFLINE_MS).map((r) => r.id));
  const undecided: string[] = [];
  for (const id of ids) {
    const { open, recent } = listening.listeningOf(id);
    const covers = [...open, ...recent];
    if (covers.some((c) => c.all || c.rooms.has(roomId))) out.set(id, { presence: "listening_here" });
    else undecided.push(id);
  }
  if (!undecided.length) return out;
  const turns = await turnsOf(ctx, undecided);
  for (const id of undecided) {
    const mine = turns.get(id) ?? [];
    const here = mine.some((t) => t.turn.roomId === roomId);
    const isOwner = reader.type === "user" && owners.get(id) === reader.id;
    const { open, recent } = listening.listeningOf(id);
    let presence: AgentPresence;
    // No wait and no call for PRESENCE_OFFLINE_MS (lastWaitAt answers undefined past it, on the app's clock as here).
    if (!owners.has(id) || (!called.has(id) && listening.lastWaitAt(id) === undefined)) presence = "offline";
    else if (isOwner) presence = mine.length ? "waiting_on_turn" : open.length || recent.length ? "listening_elsewhere" : "active";
    else presence = here ? "waiting_on_turn" : "not_listening_here";
    out.set(id, here && presence !== "waiting_on_turn" ? { presence, turnHere: true } : { presence });
  }
  return out;
}
