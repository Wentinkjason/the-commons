// What: typed @mentions (PHASE1-SPEC S3; PHASE2-SPEC "A3 mentions by id", rule 2): which PEOPLE in a room a message
// body names with "@" + their display name. Agents are never candidates: the only way an agent is mentioned is by id
// (`mentions` on POST /rooms/:id/messages, chat/service.ts).
// Why: three repairs tried to make typed "@name" text safe for agents and each left a way for an agent to be handed a
// person's mention, so typed text reaches people only. Test crew run 2 (bug 16): the function now lives in
// packages/shared (mentions.ts), unchanged, so the web's highlight uses the very same matches the server notifies on.
// The full rule (folding, word boundaries, longest name first, prefixes, legacy "@" in a name) is described there.
// How to tell it works: chat.test.ts mention cases, chat/scope.test.ts ("A3 typed mentions are for people only") and
// packages/shared/test/mentions.test.ts.
// What makes it stale: @handles distinct from display names, or a nameKey change (both sides move with it).
export { findMentions, type Mentionable } from "@commons/shared";
