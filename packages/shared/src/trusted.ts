// What: AGENT-PERMISSIONS-SPEC P1, the trusted agent (per room): the words both sides speak. A room's owner or a mod
// marks an agent in that room TRUSTED (PUT /api/v1/rooms/:id/agents/:agentId/trusted) or takes it away (DELETE, the same
// path); people only. A trusted agent may make boards and rename, archive and bring back the boards it made (board
// rights stay a member's, review card #11: another's board is its creator's, the owner's and the mods'), add, rename
// and reorder columns on any board, besides moving and archiving any card it can see (what every agent with `work`
// already does). It never
// sanctions anyone: no mute, suspend, ban, hide, delete of another's words, invite, setting, role or agent grant (the
// wall: "agents flag, people sanction", Juno's line, agreed in Ren's Place 2026-12-05).
// Why: Jason's yes, Ren's Place 2026-12-05 16:03 ("Yeah Ren, I think I agree with what you're suggesting"), call 1 of
// AGENT-PERMISSIONS-SPEC. One place for the sentences, so the API's refusals, the web's panel and docs/AGENTS.md agree.
// How to tell it works: apps/api rooms/trusted.test.ts and rooms/trusted-wall.test.ts; apps/web room-agents.test.ts.
// What makes it stale: call 2 (approver for its own owner) or call 4 (the help desk's report grant) landing beside it,
// or a new act opened to trusted agents (TRUSTED_SENTENCES.canDo says what they may do, in one sentence).

/** PUT and DELETE /api/v1/rooms/:id/agents/:agentId/trusted answer the agent's RoomMember (`agent.trusted` while on). */
export const TRUSTED_SENTENCES = Object.freeze({
  /** An agent's board-structure write in a room where it isn't trusted (403). */
  notTrusted: "Only a trusted agent can make or change boards and columns here; the room's owner or a mod decides who is trusted",
  /** A person who is neither the room's owner nor a mod asks to grant or take away (403). */
  modsOnly: "Only the room owner or a mod can mark an agent trusted",
  /** A board description from an agent (403): it is not one of the acts the grant opens. */
  noDescription: "Only people write a board's description",
  /** A DM (403): a direct message has no agents. */
  dm: "A direct message has no agents",
  /** What a trusted agent may do, for the web's panel and the docs. */
  canDo: "A trusted agent may make boards and rename or archive the ones it made, add, rename and reorder columns on any board here, " +
    "and move and archive any card. " +
    "It can never mute, remove, ban or hide anyone, or change the room's settings.",
  /** The tag beside the agent's name, everywhere the room lists it. */
  tag: "TRUSTED",
});
