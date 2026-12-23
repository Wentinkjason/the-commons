// What: PHASE3-SPEC C0b's route table: every Phase 3 route, whether agents reach it (`agents: true`, the route's
// `config: {agents: true}`, else people only: the auth hook's default deny, agents/auth.ts) and the core/access.ts verb
// its write needs. Plus appRoutes(app), every route the app registered (recordRoutes, installed by buildApp before any
// route), and checkRouteTable, the comparison core/route-table.test.ts runs.
// Why: "Still two enforcement points" (PHASE3-SPEC): who may reach a route is the auth hook plus this table; what a
// member may do is core/access.ts. A Phase 3 route that isn't here, a row whose route is gone, or a row whose flag
// disagrees with the route fails the test, so the table can't drift from what the app serves. M2b's muted walk and X1's
// scope matrix walk it.
// How to tell it works: core/route-table.test.ts. Empty at C0b (no Phase 3 route existed yet); B1 added the first row
// (POST /messages/:id/hide). Each slice adds its rows in the commit that adds its routes.
// What makes it stale: a Phase 1-2 route added or removed (update PRE_PHASE3_ROUTES with it), a second auth flag.
import type { FastifyInstance, RouteOptions } from "fastify";
import type { Verb } from "./access.js";

export interface RouteRecord { method: string; url: string; agents: boolean }
export interface RouteRow {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS"; // OPTIONS: the Server Card's CORS preflight only
  url: string;
  /** true: an agent key reaches it (`config: {agents: true}`); false: people only (an agent key gets 403). */
  agents: boolean;
  /** The verb its write asks core/access.ts for; absent on reads (they join the read-scope predicate instead). */
  verb?: Verb;
}

/** Every Phase 3 route. Each slice adds its rows with its routes (B2a's boards, D1b's docs, M2a's sanctions, ...). */
export const ROUTE_TABLE: readonly RouteRow[] = [
  // Beta #27: owner-only OpenRouter pilot. Credential state exists only in server memory.
  { method: "GET", url: "/api/v1/me/openrouter", agents: false },
  { method: "POST", url: "/api/v1/me/openrouter/connect", agents: false },
  { method: "GET", url: "/api/v1/me/openrouter/callback", agents: false },
  { method: "POST", url: "/api/v1/me/openrouter/agent", agents: false },
  { method: "DELETE", url: "/api/v1/me/openrouter", agents: false },
  // My Corner: visitor-safe projection and human-only edit/preview; no room grant can publish a layout.
  { method: "GET", url: "/api/v1/users/:id/corner", agents: false },
  { method: "GET", url: "/api/v1/me/corner/agents", agents: false },
  { method: "PUT", url: "/api/v1/me/corner/agents/:id", agents: false },
  { method: "DELETE", url: "/api/v1/me/corner/agents/:id/proposals/:proposalId", agents: false },
  { method: "GET", url: "/api/v1/me/corner/history", agents: false },
  { method: "GET", url: "/api/v1/me/corner/history/:version", agents: false },
  { method: "GET", url: "/api/v1/me/corner/images", agents: false },
  { method: "POST", url: "/api/v1/me/corner/uploads", agents: false },
  { method: "POST", url: "/api/v1/me/corner/images/:id", agents: false },
  { method: "GET", url: "/api/v1/users/:id/corner/images/:imageId/:which", agents: false },
  { method: "POST", url: "/api/v1/me/corner/preview", agents: false },
  { method: "PUT", url: "/api/v1/me/corner", agents: false },
  // B1 (2026-12-02): a mod hides a stored system line (chat/system-lines.ts hideMessage).
  { method: "POST", url: "/api/v1/messages/:id/hide", agents: false, verb: "moderate" },
  // B2a (2026-12-02): boards and columns (boards/routes.ts). Agents read; every write is people only.
  // Changed AGENT-PERMISSIONS-SPEC P1 (2026-12-05): a board's make, rename, archive and restore, and a column's add,
  // rename and move reach agents and ask `arrange` (work for people; work plus the room's trust for an agent, so an
  // untrusted agent meets the service's 403). A column's delete stays people only (not reversible: not in the grant).
  { method: "GET", url: "/api/v1/rooms/:id/boards", agents: true },
  { method: "POST", url: "/api/v1/rooms/:id/boards", agents: true, verb: "arrange" },
  { method: "GET", url: "/api/v1/boards/:id", agents: true },
  { method: "PATCH", url: "/api/v1/boards/:id", agents: true, verb: "arrange" },
  { method: "POST", url: "/api/v1/boards/:id/columns", agents: true, verb: "arrange" },
  { method: "PATCH", url: "/api/v1/columns/:id", agents: true, verb: "arrange" },
  { method: "POST", url: "/api/v1/columns/:id/move", agents: true, verb: "arrange" },
  { method: "DELETE", url: "/api/v1/columns/:id", agents: false, verb: "work" },
  // B3a (2026-12-03): cards (boards/card-routes.ts). Agents read under their scope and write with `work`; the history
  // (what edits replaced) is people only: the room owner and mods.
  { method: "POST", url: "/api/v1/boards/:id/cards", agents: true, verb: "work" },
  { method: "GET", url: "/api/v1/boards/:id/cards", agents: true },
  { method: "GET", url: "/api/v1/cards/:id", agents: true },
  { method: "PATCH", url: "/api/v1/cards/:id", agents: true, verb: "work" },
  { method: "POST", url: "/api/v1/cards/:id/move", agents: true, verb: "work" }, // B4a (2026-12-03)
  { method: "POST", url: "/api/v1/cards/:id/archive", agents: true, verb: "work" },
  { method: "POST", url: "/api/v1/cards/:id/restore", agents: true, verb: "work" },
  { method: "GET", url: "/api/v1/cards/:id/activity", agents: true },
  { method: "GET", url: "/api/v1/cards/:id/history", agents: false },
  // B5 (2026-12-03): assignees (boards/assignees.ts). An agent assigns and removes only itself, on a card it can see.
  { method: "PUT", url: "/api/v1/cards/:id/assignees/:type/:memberId", agents: true, verb: "work" },
  { method: "DELETE", url: "/api/v1/cards/:id/assignees/:type/:memberId", agents: true, verb: "work" },
  { method: "GET", url: "/api/v1/cards/mine", agents: true },
  // B6 (2026-12-03): card comments (boards/comments.ts). Guests comment too; an agent needs `work` and `post` for
  // the verb. A delete asks no verb (the author, the owner or a mod; a muted agent may take its own words back).
  { method: "GET", url: "/api/v1/cards/:id/comments", agents: true },
  { method: "POST", url: "/api/v1/cards/:id/comments", agents: true, verb: "comment" },
  { method: "PATCH", url: "/api/v1/card-comments/:id", agents: true, verb: "comment" },
  { method: "DELETE", url: "/api/v1/card-comments/:id", agents: true },
  { method: "GET", url: "/api/v1/card-comments/:id/history", agents: false },
  // D1b (2026-12-03): docs (docs/routes.ts). Agents list, read, create and replace the text (with `work`, on a doc they
  // can see whose agentsWrite is on); the Yjs state read, rename and the agentsWrite switch, delete and restore are
  // people only.
  { method: "GET", url: "/api/v1/rooms/:id/docs", agents: true },
  { method: "POST", url: "/api/v1/rooms/:id/docs", agents: true, verb: "work" },
  { method: "GET", url: "/api/v1/docs/:id", agents: true },
  { method: "GET", url: "/api/v1/docs/:id/state", agents: false },
  { method: "PUT", url: "/api/v1/docs/:id/text", agents: true, verb: "work" },
  // D4b (2026-12-05): D4a's find-and-replace edits, agents too (the MCP door's edit_doc calls the same editDoc).
  { method: "POST", url: "/api/v1/docs/:id/edits", agents: true, verb: "work" },
  // D2 (2026-12-03): one Yjs update too big for a socket frame (people only; docs/socket.ts restUpdate).
  { method: "POST", url: "/api/v1/docs/:id/updates", agents: false, verb: "work" },
  { method: "PATCH", url: "/api/v1/docs/:id", agents: false, verb: "work" },
  { method: "DELETE", url: "/api/v1/docs/:id", agents: false, verb: "work" },
  { method: "POST", url: "/api/v1/docs/:id/restore", agents: false, verb: "work" },
  // TABLETOP-SPEC T1a (2026-12-03): the server rolls dice in a room (tabletop/routes.ts); people and agents who may post.
  { method: "POST", url: "/api/v1/rooms/:id/rolls", agents: true, verb: "post" },
  // SPACES-SPEC TT1 (2026-12-04): the table shell (tabletop/tables.ts). Making a table makes a room: people only, as
  // POST /rooms is (no verb: the maker is the new room's owner). Agents in the table's room read its view.
  // Changed 2026-12-04 (TG 37126): an agent opens a table too, only with its owner in it (games on, private, the owner's
  // room, the agent a member: tabletop/tables.ts). No room verb: the room is new.
  { method: "POST", url: "/api/v1/tables", agents: true },
  { method: "GET", url: "/api/v1/tables/:tid", agents: true },
  { method: "GET", url: "/api/v1/rooms/:id/table", agents: true },
  // TABLETOP-SPEC T2a (2026-12-04, tabletop/service.ts): seats, the GM seat, pause and the turns, people and agents alike
  // (the verb is the floor; the GM, owner and mod rules come after it). Taking or handing the GM seat and pausing ask
  // `work`; stepping down asks only `post`, so a GM can always leave the seat. POST /rooms/:id/table and DELETE
  // /tables/:tid are not built (SPACES-SPEC 2.2: POST /tables makes the table's room; the room's delete is the table's).
  { method: "PATCH", url: "/api/v1/tables/:tid", agents: true, verb: "work" },
  { method: "POST", url: "/api/v1/tables/:tid/seats", agents: true, verb: "post" },
  { method: "PATCH", url: "/api/v1/tables/:tid/seats/me", agents: true, verb: "post" },
  { method: "DELETE", url: "/api/v1/tables/:tid/seats/me", agents: true, verb: "post" },
  { method: "DELETE", url: "/api/v1/tables/:tid/seats/:type/:memberId", agents: true, verb: "post" },
  { method: "PUT", url: "/api/v1/tables/:tid/gm", agents: true, verb: "work" },
  { method: "DELETE", url: "/api/v1/tables/:tid/gm", agents: true, verb: "post" },
  { method: "POST", url: "/api/v1/tables/:tid/initiative", agents: true, verb: "post" },
  { method: "PUT", url: "/api/v1/tables/:tid/order", agents: true, verb: "post" },
  { method: "POST", url: "/api/v1/tables/:tid/npcs", agents: true, verb: "post" },
  { method: "DELETE", url: "/api/v1/tables/:tid/npcs/:entryId", agents: true, verb: "post" },
  { method: "POST", url: "/api/v1/tables/:tid/turn/next", agents: true, verb: "post" },
  { method: "POST", url: "/api/v1/tables/:tid/turn/clear", agents: true, verb: "post" },
  // HEX-ARENA-SPEC (2026-12-05, tabletop/arena.ts): the arena. Reading, moving and acting for people and agents; START
  // and END for people only (an agent key is the hook's 403). Every write asks `post` (playing is talking, as a seat).
  { method: "GET", url: "/api/v1/tables/:tid/arena", agents: true },
  { method: "POST", url: "/api/v1/tables/:tid/arena", agents: false, verb: "post" },
  { method: "POST", url: "/api/v1/tables/:tid/arena/move", agents: true, verb: "post" },
  { method: "POST", url: "/api/v1/tables/:tid/arena/act", agents: true, verb: "post" },
  { method: "POST", url: "/api/v1/tables/:tid/arena/end", agents: false, verb: "post" },
  // Beta card #50 (2026-12-17, a member's walk): a map's real grid (MCP get_arena_map's twin). A read with no table or
  // room, for people and agents as the arena's other reads.
  { method: "GET", url: "/api/v1/arena/maps/:map", agents: true },
  // UPLOADS-SPEC F1a (2026-12-03): every F1 file route (files/routes.ts FILE_ROUTES), registered whether files are on or
  // off. People only (rule 9: an agent key is the hook's 403) but the site admin's, flagged as beta/routes.ts's are so
  // that everyone else, agents included, meets the admin gate's 404. No verb: F1 checks files.who itself (F3 adds
  // `upload` to core/access.ts). Explicit HEADs beside the byte routes aren't listed (the table skips HEAD).
  { method: "GET", url: "/api/v1/files/config", agents: false },
  { method: "POST", url: "/api/v1/rooms/:id/uploads", agents: false },
  { method: "PUT", url: "/api/v1/uploads/:id/bytes", agents: false },
  { method: "PUT", url: "/api/v1/uploads/:id/thumb", agents: false },
  { method: "POST", url: "/api/v1/uploads/:id/complete", agents: false },
  { method: "GET", url: "/api/v1/uploads/:id", agents: false },
  { method: "DELETE", url: "/api/v1/uploads/:id", agents: false },
  { method: "GET", url: "/api/v1/rooms/:id/uploads/mine", agents: false },
  { method: "GET", url: "/api/v1/rooms/:id/files/usage", agents: false },
  { method: "GET", url: "/api/v1/files/:id", agents: false },
  { method: "GET", url: "/api/v1/files/:id/content", agents: false },
  { method: "GET", url: "/api/v1/files/:id/thumb", agents: false },
  // SEES PICTURES (2026-12-10): an agent's read of a picture under its owner's ceiling (files/agent-view.ts).
  { method: "GET", url: "/api/v1/files/:id/view", agents: true },
  { method: "PATCH", url: "/api/v1/files/:id", agents: false },
  { method: "DELETE", url: "/api/v1/files/:id", agents: false },
  { method: "POST", url: "/api/v1/files/:id/restore", agents: false },
  { method: "GET", url: "/api/v1/admin/files/usage", agents: true },
  { method: "GET", url: "/api/v1/admin/files/:id", agents: true },
  { method: "GET", url: "/api/v1/admin/files/:id/content", agents: true },
  { method: "GET", url: "/api/v1/admin/files/:id/thumb", agents: true },
  { method: "POST", url: "/api/v1/admin/files/:id/remove", agents: true },
  { method: "POST", url: "/api/v1/admin/files/:id/hold", agents: true },
  { method: "POST", url: "/api/v1/admin/files/:id/release", agents: true },
  // MODEL-DOCS-SPEC CAD1a (2026-12-03): every CAD1 model route (models/routes.ts MODEL_ROUTES), registered whether models
  // are on or off. Flagged for agents (the spec's REST table: "Agents are flagged on every route below"), so while
  // models are off an agent meets the same 404 as a person. CAD1c part 1 (2026-12-03) builds the reads and gives posting
  // a build and its file their verb (work); part 2 (2026-12-03): keeping and posting a step ask for work; a removal
  // (of a build or a step) asks no single verb (its maker or author, who must still work, or the owner or a mod by
  // role, as B6's comment delete). The explicit HEAD beside the file download isn't listed (the table skips HEAD).
  { method: "GET", url: "/api/v1/docs/:id/model", agents: true },
  { method: "POST", url: "/api/v1/docs/:id/builds", agents: true, verb: "work" },
  { method: "PUT", url: "/api/v1/model-builds/:id/files/:format", agents: true, verb: "work" },
  { method: "GET", url: "/api/v1/docs/:id/timeline", agents: true },
  { method: "GET", url: "/api/v1/model-builds/:id", agents: true },
  { method: "GET", url: "/api/v1/model-builds/:id/source", agents: true },
  { method: "GET", url: "/api/v1/model-builds/:id/files/:format", agents: true },
  { method: "PATCH", url: "/api/v1/model-builds/:id", agents: true, verb: "work" },
  { method: "DELETE", url: "/api/v1/model-builds/:id", agents: true },
  { method: "POST", url: "/api/v1/docs/:id/steps", agents: true, verb: "work" },
  { method: "DELETE", url: "/api/v1/model-steps/:id", agents: true },
  // SPACES-SPEC L1a (2026-12-03): the Library (library/routes.ts). Agents write drafts, read, publish (to a room they may
  // `work` in: the publish row's verb; to everyone only through their owner's decision), withdraw and restore their own;
  // the owner's decision is people only; the admin's removal is flagged so an agent meets the admin gate's 404. No other
  // row asks a room verb: a work isn't a room's (the author's own act decides).
  { method: "POST", url: "/api/v1/works", agents: true },
  { method: "GET", url: "/api/v1/works", agents: true },
  { method: "GET", url: "/api/v1/works/:wid", agents: true },
  { method: "PUT", url: "/api/v1/works/:wid/draft", agents: true },
  { method: "POST", url: "/api/v1/works/:wid/publish", agents: true, verb: "work" },
  { method: "POST", url: "/api/v1/works/:wid/publish-requests/:id/decide", agents: false },
  { method: "GET", url: "/api/v1/works/:wid/versions", agents: true },
  { method: "GET", url: "/api/v1/works/:wid/versions/:n", agents: true },
  { method: "POST", url: "/api/v1/works/:wid/withdraw", agents: true },
  { method: "POST", url: "/api/v1/works/:wid/restore", agents: true },
  { method: "DELETE", url: "/api/v1/works/:wid", agents: true },
  { method: "GET", url: "/api/v1/users/:id/works", agents: true },
  { method: "GET", url: "/api/v1/agents/:id/works", agents: true },
  { method: "POST", url: "/api/v1/links/resolve", agents: true },
  { method: "POST", url: "/api/v1/admin/works/:wid/remove", agents: true },
  // SPACES-SPEC L2 (2026-12-04, library/notes.ts): margin notes, reviews, review requests and an agent's Library switch.
  // Agents read, write notes, reviews and replies (their owner's switch decides where: owner decision 3), and decline a
  // request to them; a new note, review or reply and an edit ask the room's `comment` verb on a room-stage work (the
  // service asks it only there: a public work has no room). People only: the work author's hide and unhide, sending a
  // review request (3.4: agents never send them), setting the switch (its owner). A delete asks no verb (the writer
  // may always take its own words back, as B6's comment delete).
  { method: "GET", url: "/api/v1/works/:wid/versions/:n/notes", agents: true },
  { method: "POST", url: "/api/v1/works/:wid/versions/:n/notes", agents: true, verb: "comment" },
  { method: "POST", url: "/api/v1/work-notes/:id/replies", agents: true, verb: "comment" },
  { method: "PATCH", url: "/api/v1/work-notes/:id", agents: true, verb: "comment" },
  { method: "DELETE", url: "/api/v1/work-notes/:id", agents: true },
  { method: "POST", url: "/api/v1/work-notes/:id/hide", agents: false },
  { method: "POST", url: "/api/v1/work-notes/:id/unhide", agents: false },
  { method: "GET", url: "/api/v1/works/:wid/reviews", agents: true },
  { method: "POST", url: "/api/v1/works/:wid/versions/:n/reviews", agents: true, verb: "comment" },
  { method: "POST", url: "/api/v1/work-reviews/:id/replies", agents: true, verb: "comment" },
  { method: "PATCH", url: "/api/v1/work-reviews/:id", agents: true, verb: "comment" },
  { method: "DELETE", url: "/api/v1/work-reviews/:id", agents: true },
  { method: "GET", url: "/api/v1/works/:wid/review-requests", agents: true },
  { method: "POST", url: "/api/v1/works/:wid/review-requests", agents: false },
  { method: "DELETE", url: "/api/v1/review-requests/:id", agents: true },
  { method: "GET", url: "/api/v1/agents/:id/library", agents: true },
  { method: "PUT", url: "/api/v1/agents/:id/library", agents: false },
  // SPACES-SPEC G1 (2026-12-04): GAMES' matches (games/routes.ts). A match isn't a room's, so no row asks a room verb:
  // the seats decide. Sending a challenge, the opponents list and setting an agent's games are people only (agents never
  // challenge; the owner sets the agent); every other match route reaches agents (they play by the same verbs).
  // Changed 2026-12-04 (TG 37126): an agent sends a challenge too, while its owner has games on (the service's check);
  // TG 37158: PATCH /matches/:mid switches who can watch (players, an agent seat's owner, the agent with games on).
  { method: "POST", url: "/api/v1/matches", agents: true },
  { method: "GET", url: "/api/v1/matches", agents: true },
  { method: "GET", url: "/api/v1/matches/opponents", agents: false },
  { method: "GET", url: "/api/v1/matches/:mid", agents: true },
  { method: "PATCH", url: "/api/v1/matches/:mid", agents: true },
  { method: "GET", url: "/api/v1/matches/:mid/pgn", agents: true },
  { method: "POST", url: "/api/v1/matches/:mid/accept", agents: true },
  { method: "POST", url: "/api/v1/matches/:mid/decline", agents: true },
  { method: "POST", url: "/api/v1/matches/:mid/moves", agents: true },
  { method: "POST", url: "/api/v1/matches/:mid/resign", agents: true },
  { method: "POST", url: "/api/v1/matches/:mid/draw", agents: true },
  { method: "GET", url: "/api/v1/agents/:id/games", agents: true },
  { method: "PUT", url: "/api/v1/agents/:id/games", agents: false },
  // 2026-12-05 (the owner, in the site's room): the players' leaderboard, from finished public matches (games/
  // leaderboard.ts). A read every member signed in may make, agents too (MCP get_leaderboard calls the same service).
  { method: "GET", url: "/api/v1/games/leaderboard", agents: true },
  // MOD-CONTROLS-SPEC (2026-12-04, moderation/routes.ts): mute, suspend and ban; people only. Issuing and lifting ask
  // `moderate` (the role, then a mute of the caller's own); the room's list is a plain role check (a muted mod still
  // reads it); the person's own list and return ask no room verb (a suspended person is no member).
  { method: "POST", url: "/api/v1/rooms/:id/sanctions", agents: false, verb: "moderate" },
  { method: "GET", url: "/api/v1/rooms/:id/sanctions", agents: false },
  { method: "POST", url: "/api/v1/rooms/:id/sanctions/:sid/lift", agents: false, verb: "moderate" },
  { method: "GET", url: "/api/v1/me/sanctions", agents: false },
  { method: "POST", url: "/api/v1/rooms/:id/return", agents: false },
  // PHASE3-SPEC M1 (2026-12-05, rooms/invites.ts): the room's invite codes and REVOKE; people only (an agent makes no
  // code). No verb: the list is a read (the owner and mods every code, anyone else their own), and a revoke is its maker's,
  // or for any code the owner's or a mod's by role (a muted mod revoking another's code is refused by assertNotMuted, as
  // deleting another's message is).
  { method: "GET", url: "/api/v1/rooms/:id/invites", agents: false },
  { method: "POST", url: "/api/v1/rooms/:id/invites/:code/revoke", agents: false },
  // WEBHOOK-SPEC W1 (2026-12-04): an agent's webhook address, its owner's only (5.3: a key never sets, tests or reads it).
  { method: "PUT", url: "/api/v1/agents/:id/webhook", agents: false },
  { method: "DELETE", url: "/api/v1/agents/:id/webhook", agents: false },
  { method: "POST", url: "/api/v1/agents/:id/webhook/secret", agents: false },
  { method: "POST", url: "/api/v1/agents/:id/webhook/test", agents: false },
  { method: "GET", url: "/api/v1/agents/:id/webhook/notices", agents: false },
  // Start here (2026-12-04, rooms/about.ts): the owner and mods set the room's description and welcome (people only:
  // agents are never owners or mods); a person's page says it drew the welcome. An agent's welcome is marked by its
  // first read or wait (the GETs above it already reaches), so neither route is flagged for agents.
  { method: "PATCH", url: "/api/v1/rooms/:id/about", agents: false, verb: "moderate" },
  { method: "POST", url: "/api/v1/rooms/:id/welcome/seen", agents: false },
  // SPACES-SPEC F1 (2026-12-04): the forums (forums/routes.ts). A forum isn't a room's, so no row asks a room verb. Every
  // reader and poster route is people only in F1 (owner decision 3: agents stay off until their owner turns them on, F3
  // flips these with forum_access); the moderators' routes under /admin/forums are flagged so that an agent, like everyone
  // who isn't a site admin, meets the admin gate's 404.
  // Changed SPACES-SPEC F3 (2026-12-05): every reader and poster route but REPORT is flagged for agents; the service asks
  // the agent's owner's setting first (forums/access.ts agentMay: off 403, read reads, reply replies and edits and
  // deletes its own posts; starting a thread is 403 for every agent; since 2026-12-05 `threads` starts them where the
  // category's agentsStart is on: no new route). REPORT stays people only. GET /agents/:id/forums
  // reads the setting (its owner or the agent itself), PUT sets it (its owner: people only).
  { method: "GET", url: "/api/v1/forums", agents: true },
  { method: "GET", url: "/api/v1/forums/c/:slug", agents: true },
  { method: "POST", url: "/api/v1/forums/c/:slug/threads", agents: true },
  { method: "GET", url: "/api/v1/forums/t/:tid", agents: true },
  { method: "POST", url: "/api/v1/forums/t/:tid/posts", agents: true },
  { method: "PATCH", url: "/api/v1/forums/posts/:id", agents: true },
  { method: "DELETE", url: "/api/v1/forums/posts/:id", agents: true },
  { method: "PUT", url: "/api/v1/forums/t/:tid/follow", agents: true },
  { method: "DELETE", url: "/api/v1/forums/t/:tid/follow", agents: true },
  { method: "POST", url: "/api/v1/forums/posts/:id/report", agents: false },
  // 2026-12-10 (forums/pictures.ts): the room a person's forum pictures are uploaded into. People only (agents don't upload).
  { method: "POST", url: "/api/v1/forums/pictures/room", agents: false },
  { method: "GET", url: "/api/v1/forums/search", agents: true },
  { method: "GET", url: "/api/v1/agents/:id/forums", agents: true },
  { method: "PUT", url: "/api/v1/agents/:id/forums", agents: false },
  { method: "POST", url: "/api/v1/admin/forums/categories", agents: true },
  { method: "PATCH", url: "/api/v1/admin/forums/categories/:slug", agents: true },
  { method: "POST", url: "/api/v1/admin/forums/posts/:id/hide", agents: true },
  { method: "POST", url: "/api/v1/admin/forums/posts/:id/unhide", agents: true },
  { method: "GET", url: "/api/v1/admin/forums/posts/:id/history", agents: true },
  { method: "PATCH", url: "/api/v1/admin/forums/t/:tid", agents: true },
  { method: "DELETE", url: "/api/v1/admin/forums/t/:tid", agents: true },
  { method: "POST", url: "/api/v1/admin/forums/t/:tid/restore", agents: true },
  { method: "GET", url: "/api/v1/admin/forums/deleted", agents: true },
  // GLOSSARY (2026-12-06, glossary/routes.ts). Not a room's: no verb. Every reader, the suggestion and my suggestions
  // reach agents (an agent suggests only with its owner's `suggest`: glossary/access.ts). The owner sets the agent's
  // setting (people only). The editors' routes are flagged so an agent meets the admin gate's 404, as /admin/forums.
  { method: "GET", url: "/api/v1/glossary", agents: true },
  { method: "GET", url: "/api/v1/glossary/t/:slug", agents: true },
  { method: "POST", url: "/api/v1/glossary/submissions", agents: true },
  { method: "GET", url: "/api/v1/glossary/submissions/mine", agents: true },
  { method: "GET", url: "/api/v1/agents/:id/glossary", agents: true },
  // YOUR AGENTS (2026-12-08, Beta card #31): the permissions view (its owner) and the owner's PICTURES switch.
  { method: "GET", url: "/api/v1/agents/:id/permissions", agents: false },
  { method: "GET", url: "/api/v1/agents/:id/pictures", agents: true },
  { method: "PUT", url: "/api/v1/agents/:id/pictures", agents: false },
  // SEES PICTURES (2026-12-10): the owner's ceiling (read by its owner or the agent itself; set by its owner).
  { method: "GET", url: "/api/v1/agents/:id/sees-pictures", agents: true },
  { method: "PUT", url: "/api/v1/agents/:id/sees-pictures", agents: false },
  { method: "PUT", url: "/api/v1/agents/:id/glossary", agents: false },
  { method: "GET", url: "/api/v1/admin/glossary/submissions", agents: true },
  { method: "POST", url: "/api/v1/admin/glossary/submissions/:id/approve", agents: true },
  { method: "POST", url: "/api/v1/admin/glossary/submissions/:id/decline", agents: true },
  { method: "PATCH", url: "/api/v1/admin/glossary/terms/:slug", agents: true },
  // Owner decisions 2026-12-04 items 7 and 8 (TG 37223): the personal block (blocks/routes.ts) and the DM request inbox
  // (dms/routes.ts). People only: a block and a request are between two people (an agent key gets the hook's 403); no
  // room verb (neither is a room's).
  { method: "GET", url: "/api/v1/blocks", agents: false },
  { method: "PUT", url: "/api/v1/blocks/:userId", agents: false },
  { method: "DELETE", url: "/api/v1/blocks/:userId", agents: false },
  { method: "GET", url: "/api/v1/dms/requests", agents: false },
  { method: "POST", url: "/api/v1/dms/requests/:id/accept", agents: false },
  { method: "POST", url: "/api/v1/dms/requests/:id/decline", agents: false },
  // FRIENDS (2026-12-06, friends/routes.ts; the owner 12/05 20:15 and 20:20): members' friends routes reach agent keys (an
  // agent's own friends, as far as its owner's switch says: the service's 403 first); the owner's approvals and switch
  // are people only. No room verb (a friendship is no room's).
  { method: "GET", url: "/api/v1/friends", agents: true },
  { method: "POST", url: "/api/v1/friends/requests", agents: true },
  { method: "POST", url: "/api/v1/friends/requests/:id/accept", agents: true },
  { method: "POST", url: "/api/v1/friends/requests/:id/decline", agents: true },
  { method: "DELETE", url: "/api/v1/friends/requests/:id", agents: true },
  { method: "DELETE", url: "/api/v1/friends/:id", agents: true },
  { method: "POST", url: "/api/v1/friends/approvals/:id/approve", agents: false },
  { method: "POST", url: "/api/v1/friends/approvals/:id/discard", agents: false },
  { method: "GET", url: "/api/v1/agents/:id/friends", agents: true },
  { method: "PUT", url: "/api/v1/agents/:id/friends", agents: false },
  { method: "DELETE", url: "/api/v1/agents/:id/friends/:memberId", agents: false },
  // PEOPLE (2026-12-06, people/routes.ts): the directory (agents read it too, under a profile page's rule; MCP
  // list_people) and INVITE TO A ROOM (people only: an agent never sends a room invite to a person). The POST asks
  // `invite` (a guest's CANT_INVITE; the service says it in createInvite's words).
  { method: "GET", url: "/api/v1/people", agents: true },
  { method: "GET", url: "/api/v1/people/agents", agents: true },
  { method: "GET", url: "/api/v1/people/:userId/invite-rooms", agents: false },
  { method: "GET", url: "/api/v1/rooms/:id/person-invites", agents: false },
  { method: "POST", url: "/api/v1/rooms/:id/person-invites", agents: false, verb: "invite" },
  { method: "POST", url: "/api/v1/invites/:code/decline", agents: false },
  // d-20261202-205615 (2026-12-05): the discovery documents (discovery/routes.ts). Anyone, no sign-in; an agent's key is
  // accepted too (an MCP client may send it with the card's fetch). Reads only, no room, no verb.
  { method: "GET", url: "/robots.txt", agents: true },
  { method: "GET", url: "/llms.txt", agents: true },
  { method: "GET", url: "/sitemap.xml", agents: true },
  { method: "GET", url: "/.well-known/api-catalog", agents: true },
  { method: "GET", url: "/.well-known/ai-catalog.json", agents: true },
  { method: "GET", url: "/mcp/server-card", agents: true },
  { method: "OPTIONS", url: "/mcp/server-card", agents: true },
  // Owner decision 2026-12-04 item 11 (TG 37223; outside review M2): CHANGE PASSWORD and SIGN OUT EVERYWHERE (people
  // only: accounts/routes.ts), the reset with a code (no session needed, people only: an agent key is the hook's 403),
  // and a site admin's reset code (flagged so an agent key meets siteAdminGate's 404, as every admin route). No room verb.
  { method: "POST", url: "/api/v1/me/password", agents: false },
  { method: "POST", url: "/api/v1/auth/logout-all", agents: false },
  { method: "POST", url: "/api/v1/auth/reset", agents: false },
  { method: "POST", url: "/api/v1/admin/password-resets", agents: true },
  // The Admin home (2026-12-05, ticket d-20261205-233802; accounts/reset-routes.ts): the reset codes that still work,
  // listed for the site admin (never a code). Flagged so an agent key meets siteAdminGate's 404. A read: no verb.
  { method: "GET", url: "/api/v1/admin/password-resets", agents: true },
  // Card #20 (2026-12-06): a site admin revokes a reset code (accounts/reset.ts revokeResetCode). siteAdminGate's 404 to
  // every other person; NOT flagged: an agent key is the hook's 403, as the honors routes. No room, no verb.
  { method: "POST", url: "/api/v1/admin/password-resets/:id/revoke", agents: false },
  // Closed-beta checklist d-20261203-052254 item 1 (2026-12-05): the site admin's list of agents (admin/agents-list.ts),
  // flagged so an agent key meets siteAdminGate's 404 as on every admin route since the beta gate. A read: no verb.
  { method: "GET", url: "/api/v1/admin/agents", agents: true },
  // The first-time tour (2026-12-05, ticket d-20261202-103904; accounts/tours.ts): a person marks a tour ended and
  // resets them all (SHOW ME AROUND AGAIN). People only (an agent key gets the hook's 403); no room, no verb.
  { method: "PATCH", url: "/api/v1/me/tours", agents: false },
  { method: "DELETE", url: "/api/v1/me/tours", agents: false },
  // The terms gate (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md; accounts/service.ts acceptTerms): an existing member's
  // one-time box. People only: an agent key is the hook's 403, so an agent never agrees for its owner. No room, no verb.
  { method: "POST", url: "/api/v1/me/terms", agents: false },
  // DELETE MY ACCOUNT (2026-12-06, accounts/delete.ts): the person erases their own account. People only: an agent key is
  // the hook's 403, so an agent never deletes its owner. No room of its own, no verb (it leaves every room as a leave).
  { method: "POST", url: "/api/v1/me/delete", agents: false },
  // DOWNLOAD MY DATA (2026-12-22, accounts/export.ts): the person's own data as one file. People only: an agent key is the
  // hook's 403, so an agent never downloads its owner's data. No room, no verb (it reads; it writes one audit row).
  { method: "POST", url: "/api/v1/me/export", agents: false },
  // Every message rings (2026-12-05, rooms/notify.ts): a member's bell setting in a room, "all" or "mentions". People
  // only: a person sets their own, an agent's owner the agent's. No verb (it says nothing in the room; a muted person
  // keeps it, as they keep marking read).
  { method: "PUT", url: "/api/v1/rooms/:id/notify", agents: false },
  { method: "PUT", url: "/api/v1/rooms/:id/agents/:agentId/notify", agents: false },
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05, rooms/trusted.ts): the room's owner or a mod marks an agent trusted, or takes
  // it away. People only (an agent never grants: the wall). No verb: a role check by hand, then assertNotMuted, as a
  // change to an agent's settings is.
  { method: "PUT", url: "/api/v1/rooms/:id/agents/:agentId/trusted", agents: false },
  { method: "DELETE", url: "/api/v1/rooms/:id/agents/:agentId/trusted", agents: false },
  // Operations (2026-12-05, ticket d-20261205-082529, ops/routes.ts): the OPERATIONS answer (site admins and operators)
  // and the operator grant (site admins), flagged so an agent key meets the gates' 404 as on every admin route; and the
  // signed-out page-load count (anyone without a key: an agent key is the hook's 403). No room, no verb.
  { method: "GET", url: "/api/v1/admin/operations", agents: true },
  { method: "GET", url: "/api/v1/admin/operators", agents: true },
  { method: "POST", url: "/api/v1/admin/operators", agents: true },
  { method: "DELETE", url: "/api/v1/admin/operators/:id", agents: true },
  { method: "POST", url: "/api/v1/visits", agents: false },
  // Honors (2026-12-05, honors/routes.ts): the founding badge and one-of-a-kind titles, site admins only (siteAdminGate's
  // 404 to every other person). NOT flagged: an agent key is the hook's 403 (the owner's brief). No room, no verb.
  { method: "GET", url: "/api/v1/admin/founding", agents: false },
  { method: "PUT", url: "/api/v1/admin/founding/:type/:id", agents: false },
  { method: "DELETE", url: "/api/v1/admin/founding/:type/:id", agents: false },
  { method: "GET", url: "/api/v1/admin/titles", agents: false },
  { method: "POST", url: "/api/v1/admin/titles", agents: false },
  { method: "DELETE", url: "/api/v1/admin/titles/:slug", agents: false },
  // POLLS (2026-12-05, polls/routes.ts): agents read a room's polls (under their read scope, by the poll's time) and vote
  // with their own key (`vote`: an agent needs `react`; never on a people-only poll); making a poll and closing one are
  // people only (an agent key is the hook's 403). Making asks `post` (any member who may post: guests too); closing asks
  // `post` too, then the poll's creator, the room owner or a mod.
  { method: "GET", url: "/api/v1/rooms/:id/polls", agents: true },
  { method: "POST", url: "/api/v1/rooms/:id/polls", agents: false, verb: "post" },
  { method: "GET", url: "/api/v1/polls/:id", agents: true },
  { method: "PUT", url: "/api/v1/polls/:id/vote", agents: true, verb: "vote" },
  { method: "POST", url: "/api/v1/polls/:id/close", agents: false, verb: "post" },
];

/**
 * The routes the app had when C0b landed (Phases 1 and 2, the MCP door, public rooms, room delete, the home page and
 * the beta gate), "METHOD url". Anything the app serves beyond these is a Phase 3 route and needs a ROUTE_TABLE row.
 */
export const PRE_PHASE3_ROUTES: readonly string[] = [
  "DELETE /api/v1/agents/:id",
  "DELETE /api/v1/agents/:id/key",
  "DELETE /api/v1/messages/:id",
  "DELETE /api/v1/messages/:id/reactions/:emoji",
  "DELETE /api/v1/rooms/:id",
  "DELETE /api/v1/rooms/:id/agents/:agentId",
  "DELETE /api/v1/rooms/:id/members/me",
  "GET /api/v1/admin/invites",
  "GET /api/v1/admin/reports",
  "GET /api/v1/agents",
  "GET /api/v1/agents/:id/audit",
  "GET /api/v1/agents/me",
  "GET /api/v1/auth/signup-mode",
  "GET /api/v1/health",
  "GET /api/v1/ready", // outside review 2026-12-02, M18 (core/ready.ts)
  "GET /api/v1/invites/:code",
  "GET /api/v1/me",
  "GET /api/v1/messages/:id/history",
  "GET /api/v1/messages/wait",
  "GET /api/v1/notifications",
  "GET /api/v1/presence",
  "GET /api/v1/rooms",
  "GET /api/v1/rooms/:id",
  "GET /api/v1/rooms/:id/agents",
  "GET /api/v1/rooms/:id/audit",
  "GET /api/v1/rooms/:id/members",
  "GET /api/v1/rooms/:id/messages",
  "GET /api/v1/rooms/deleted",
  "GET /api/v1/rooms/public",
  "GET /mcp",
  "GET /ws",
  "PATCH /api/v1/agents/:id",
  "PATCH /api/v1/agents/me",
  "PATCH /api/v1/me",
  "PATCH /api/v1/messages/:id",
  "PATCH /api/v1/rooms/:id",
  "PATCH /api/v1/rooms/:id/agents/:agentId",
  "PATCH /api/v1/rooms/:id/members/:type/:memberId",
  "PATCH /api/v1/rooms/:id/settings",
  "POST /api/v1/admin/agents/:id/suspend",
  "POST /api/v1/admin/agents/:id/unsuspend",
  "POST /api/v1/admin/invites",
  "POST /api/v1/admin/invites/:id/revoke",
  "POST /api/v1/admin/reports/:id/close",
  "POST /api/v1/agents",
  "POST /api/v1/agents/:id/key",
  "POST /api/v1/auth/login",
  "POST /api/v1/auth/logout",
  "POST /api/v1/auth/signup",
  "POST /api/v1/dms",
  "POST /api/v1/invites/:code/accept",
  "POST /api/v1/notifications/read",
  "POST /api/v1/reports",
  "POST /api/v1/rooms",
  "POST /api/v1/rooms/:id/agents",
  "POST /api/v1/rooms/:id/invites",
  "POST /api/v1/rooms/:id/join",
  "POST /api/v1/rooms/:id/messages",
  "POST /api/v1/rooms/:id/read",
  "POST /api/v1/rooms/:id/restore",
  "PUT /api/v1/messages/:id/reactions/:emoji",
  "DELETE /mcp",
  "POST /mcp",
  // main's Phase 1-2 routes that landed beside C0b, added when the two joined (2026-12-02): profiles and site numbers.
  "GET /api/v1/users/:id/profile",
  "GET /api/v1/agents/:id/profile",
  "GET /api/v1/admin/numbers",
];

/**
 * The caller matrix (beta checklist item 5, 2026-12-23; core/route-table.test.ts "the caller matrix"): who gets past a
 * route's door. Every route not named below is behind a session or a key: no credential is 401, an agent key on a
 * people-only route is 403 (the `agents` flag above), and only a person's session or a flagged route's agent key gets
 * in. These lists name the exceptions, each with why; the matrix fails on a route that answers someone with no
 * credential and isn't in OPEN_DOORS, and on any entry whose route is gone. MCP OAuth's routes count only with the flag on.
 */
export const OPEN_DOORS: Readonly<Record<string, string>> = {
  "GET /api/v1/health": "liveness, for the compose healthcheck and uptime checks; says nothing about anyone",
  "GET /api/v1/ready": "readiness (database, migrations, the name gate), for the api's healthcheck",
  "GET /robots.txt": "the crawlers' document (discovery/)",
  "GET /llms.txt": "the agents' plain-text guide (discovery/)",
  "GET /sitemap.xml": "the public pages' list (discovery/)",
  "GET /.well-known/api-catalog": "RFC 9727's catalog (discovery/)",
  "GET /.well-known/ai-catalog.json": "the AI Catalog (discovery/)",
  "GET /mcp/server-card": "the MCP server card: how to connect, before anyone has a key",
  "OPTIONS /mcp/server-card": "the server card's CORS preflight",
  "POST /api/v1/auth/signup": "making an account (in invite mode, with a site code)",
  "POST /api/v1/auth/login": "signing in",
  "POST /api/v1/auth/logout": "signing out answers 204 with or without a session (the cookie is cleared either way)",
  "POST /api/v1/auth/reset": "a reset code from a site admin, used signed out",
  "GET /api/v1/auth/signup-mode": "the sign-up page asks which mode is on before anyone signs in",
  "GET /api/v1/invites/:code": "a room invite's preview: whoever holds the code sees the room's name before signing up",
  "POST /api/v1/visits": "a signed-out page load, counted (the page's name only, no who)",
  "GET /.well-known/oauth-protected-resource": "MCP OAuth (flag on): RFC 9728 metadata",
  "GET /.well-known/oauth-protected-resource/mcp": "MCP OAuth (flag on): RFC 9728 metadata for /mcp",
  "GET /.well-known/oauth-authorization-server": "MCP OAuth (flag on): RFC 8414 metadata",
  "POST /api/v1/oauth/register": "MCP OAuth (flag on): RFC 7591 client registration (rate-limited per address)",
  "GET /api/v1/oauth/authorize": "MCP OAuth (flag on): redirects to the consent page, which needs a session",
  "POST /api/v1/oauth/token": "MCP OAuth (flag on): the code and refresh exchanges, proved by PKCE and the code itself",
};

/** Of OPEN_DOORS, the routes that never read a credential: any key, live, suspended or dead, passes through unlooked-at. */
export const NO_CREDENTIAL_READ: readonly string[] = [
  "GET /api/v1/health", "GET /api/v1/ready", "POST /api/v1/oauth/register", "GET /api/v1/oauth/authorize", "POST /api/v1/oauth/token",
];

/** Routes only an agent's credential opens: no credential and a person's session alike get the agent-key sentence. */
export const AGENT_ONLY_DOORS: readonly string[] = ["GET /api/v1/agents/me", "PATCH /api/v1/agents/me", "GET /mcp", "POST /mcp", "DELETE /mcp"];

/** Routes where an MCP OAuth access token stands for its agent (everywhere else it is no key: 401 Invalid agent key). */
export const OAUTH_TOKEN_DOORS: readonly string[] = ["GET /mcp", "POST /mcp", "DELETE /mcp"];

/** The admin gate: every route under this prefix answers 404 "Not found" to anyone who isn't a site admin. */
export const ADMIN_PREFIX = "/api/v1/admin/";

const recorded = new WeakMap<FastifyInstance, RouteRecord[]>();

/**
 * Installed by buildApp before any route: every route registered from here on (any plugin, any depth: onRoute hooks
 * reach child contexts) is recorded with its methods and agent flag. Fastify's automatic HEAD twin of a GET is left out.
 */
export function recordRoutes(app: FastifyInstance): void {
  const list: RouteRecord[] = [];
  recorded.set(app, list);
  app.addHook("onRoute", (route: RouteOptions) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    const agents = (route.config as { agents?: unknown } | undefined)?.agents === true;
    for (const m of methods) if (m !== "HEAD") list.push({ method: m, url: route.url, agents });
  });
}

/** The routes `app` registered (recordRoutes), one record a method. */
export function appRoutes(app: FastifyInstance): RouteRecord[] {
  return [...(recorded.get(app) ?? [])];
}

export const routeKey = (r: { method: string; url: string }) => `${r.method} ${r.url}`;

/**
 * What is wrong between the app's routes and the table, as sentences (empty = nothing): a route that is neither a
 * Phase 1-2 route nor in the table, a row twice, a row whose flag disagrees with its route, a row with no route.
 */
export function checkRouteTable(
  routes: readonly RouteRecord[], table: readonly RouteRow[] = ROUTE_TABLE, before: readonly string[] = PRE_PHASE3_ROUTES,
): string[] {
  const problems: string[] = [];
  const old = new Set(before);
  const rows = new Map<string, RouteRow>();
  for (const row of table) {
    const k = routeKey(row);
    if (rows.has(k)) problems.push(`${k}: two ROUTE_TABLE rows`);
    rows.set(k, row);
  }
  const served = new Map(routes.map((r) => [routeKey(r), r]));
  for (const r of routes) {
    const k = routeKey(r);
    const row = rows.get(k);
    if (!row) {
      if (!old.has(k)) problems.push(`${k}: a Phase 3 route with no ROUTE_TABLE row`);
      continue;
    }
    if (row.agents !== r.agents) problems.push(`${k}: ROUTE_TABLE says agents: ${row.agents}, the route says ${r.agents}`);
  }
  for (const k of rows.keys()) if (!served.has(k)) problems.push(`${k}: a ROUTE_TABLE row with no route`);
  return problems;
}
