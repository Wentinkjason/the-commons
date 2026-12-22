// What: MOD-CONTROLS-SPEC section 9's one walk (MC-A1): a written table that says, for EVERY route the app serves (the
// Phase 3 ROUTE_TABLE and the PRE_PHASE3_ROUTES alike), every MCP tool and the socket's typing op, whether a muted person
// and an agent whose owner is muted are refused or allowed, and why. The test fails on any route or tool not in the
// table. Then it walks the table: every room write a muted person must not make is called as a muted MOD (a mod has the
// most rights a muted person can have) in a workspace room and a table room, and must answer 403 in the mute's words;
// every write an agent of a muted owner must not make is called through REST and MCP and must answer 403 in its own
// words; the take-backs the spec allows (mark read, delete one's own message or comment, leave) are called and pass.
// Why: ROUTE_TABLE holds Phase 3 routes only, so a walk of it alone missed most writes (post, edit, react, invite, bring
// an agent, change a role are plain strings in PRE_PHASE3_ROUTES); a door a mute misses is a door a muted person talks
// through.
// Not walked, said in the table: routes that are not a room's write (accounts, agents' own settings, admin, games, the
// Library's pages, webhooks, the forums), the owner's own doors (an owner is never muted: changeRole refuses the hand-off), and the
// files and models routes (off in this app; their writes ask the same checks: files/uploads.ts and files/reading.ts
// assertNotMuted, the models' `work` verb through core/access.ts).
// The players' leaderboard (2026-12-05) is walked among ALLOWED and TOOLS: a read with no room, which a muted person
// and the agent of a muted owner still make (REST GET /games/leaderboard, MCP get_leaderboard).
// POLLS (2026-12-05): making, voting in and closing a poll are REFUSED (a muted mod, on another member's poll); the two
// reads are ALLOWED; MCP vote_poll answers the agent of a muted owner `403: You can't vote in this room`.
// How to tell it works: `npm test -w apps/api -- moderation/walk`.
// What makes it stale: a new route or MCP tool (the test names it), or a route whose verb changes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { ARENA_SENTENCES, MODEL_SENTENCES, MOD_SENTENCES as S, type CreatedAgentKey, type MessageView, type WorkView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, tableWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { appRoutes, routeKey } from "../core/route-table.js";
import { MCP_TOOLS } from "../mcp/routes.js";
import { CANT_COMMENT, CANT_POST, CANT_REACT, CANT_VOTE, CANT_WORK } from "../core/access.js";
import { AgentLimits } from "../core/limits.js";
import type { Ctx } from "../core/common.js";
import { InProcessBus } from "../live/bus.js";
import { LiveHub } from "../live/hub.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
interface World {
  o: Person; m: Person; b: Person; roomId: string; tableRoom: string; tid: string;
  bMsg: string; mMsg: string; botMsg: string; boardId: string; columnIds: string[]; cardId: string; bComment: string; mComment: string;
  docId: string; bWork: string; mWork: string; mNote: string; bNote: string; mReview: string; bReview: string;
  mBot: CreatedAgentKey; bBot: CreatedAgentKey; spareBot: CreatedAgentKey; npcId: string; botWork: string;
  /** PHASE3-SPEC M1: a code the mod made and one the member made, both before the mute. */
  mCode: string; bCode: string;
  /** POLLS (2026-12-05): the member's poll (open, not people only) and one of its options, made before the mute. */
  pollId: string; pollOptionId: string;
}
type Call = (w: World) => Promise<{ statusCode: number; body: string }>;

const bearer = (key: string, method: Method, u: string, payload?: unknown) => app.inject({
  method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}),
});
const thumb = "%F0%9F%91%8D";

/**
 * The person's walk: every room write a muted person (here a mod) must not make, as the call that tries it. Each
 * answers 403 `You are muted in this room` (the mute has no end).
 */
const REFUSED: Record<string, Call> = {
  "POST /api/v1/rooms/:id/messages": (w) => w.m.req("POST", `rooms/${w.roomId}/messages`, { body: "hi" }),
  "PATCH /api/v1/messages/:id": (w) => w.m.req("PATCH", `messages/${w.mMsg}`, { body: "edited" }),
  "PUT /api/v1/messages/:id/reactions/:emoji": (w) => w.m.req("PUT", `messages/${w.bMsg}/reactions/${thumb}`),
  "DELETE /api/v1/messages/:id/reactions/:emoji": (w) => w.m.req("DELETE", `messages/${w.bMsg}/reactions/${thumb}`),
  "POST /api/v1/messages/:id/hide": (w) => w.m.req("POST", `messages/${w.bMsg}/hide`, { reason: "not wanted" }),
  "POST /api/v1/rooms/:id/invites": (w) => w.m.req("POST", `rooms/${w.roomId}/invites`, {}),
  // PEOPLE (2026-12-06): INVITE TO A ROOM is the link's twin: a muted member makes none (the mute's words, before whom).
  "POST /api/v1/rooms/:id/person-invites": (w) => w.m.req("POST", `rooms/${w.roomId}/person-invites`, { userId: w.o.id }),
  "POST /api/v1/rooms/:id/agents": (w) => w.m.req("POST", `rooms/${w.roomId}/agents`, { agentId: w.spareBot.agent.id }),
  "PATCH /api/v1/rooms/:id/members/:type/:memberId": (w) => w.m.req("PATCH", `rooms/${w.roomId}/members/user/${w.b.id}`, { role: "guest" }),
  "PATCH /api/v1/rooms/:id/agents/:agentId": (w) => w.m.req("PATCH", `rooms/${w.roomId}/agents/${w.bBot.agent.id}`, { post: false }),
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): a muted mod neither grants trust nor takes it away (a hand-checked door).
  "PUT /api/v1/rooms/:id/agents/:agentId/trusted": (w) => w.m.req("PUT", `rooms/${w.roomId}/agents/${w.bBot.agent.id}/trusted`),
  "DELETE /api/v1/rooms/:id/agents/:agentId/trusted": (w) => w.m.req("DELETE", `rooms/${w.roomId}/agents/${w.mBot.agent.id}/trusted`),
  "POST /api/v1/rooms/:id/sanctions": (w) => w.m.req("POST", `rooms/${w.roomId}/sanctions`, { target: { type: "user", id: w.b.id }, kind: "mute", reason: "nope", duration: 60 }),
  "POST /api/v1/rooms/:id/sanctions/:sid/lift": (w) => w.m.req("POST", `rooms/${w.roomId}/sanctions/${w.roomId}/lift`, {}),
  // Start here (main's, met at the merge 2026-12-05): a mod's hand-checked door, like a role change.
  "PATCH /api/v1/rooms/:id/about": (w) => w.m.req("PATCH", `rooms/${w.roomId}/about`, { description: "a muted mod's words", welcome: "hi all" }),
  "POST /api/v1/rooms/:id/boards": (w) => w.m.req("POST", `rooms/${w.roomId}/boards`, { name: "mine" }),
  "PATCH /api/v1/boards/:id": (w) => w.m.req("PATCH", `boards/${w.boardId}`, { name: "renamed" }),
  "POST /api/v1/boards/:id/columns": (w) => w.m.req("POST", `boards/${w.boardId}/columns`, { name: "late" }),
  "PATCH /api/v1/columns/:id": (w) => w.m.req("PATCH", `columns/${w.columnIds[0]}`, { name: "late" }),
  "POST /api/v1/columns/:id/move": (w) => w.m.req("POST", `columns/${w.columnIds[0]}/move`, { after: w.columnIds[1] }),
  "DELETE /api/v1/columns/:id": (w) => w.m.req("DELETE", `columns/${w.columnIds[2]}`),
  "POST /api/v1/boards/:id/cards": (w) => w.m.req("POST", `boards/${w.boardId}/cards`, { title: "a card" }),
  "PATCH /api/v1/cards/:id": (w) => w.m.req("PATCH", `cards/${w.cardId}`, { title: "edited", version: 1 }),
  "POST /api/v1/cards/:id/move": (w) => w.m.req("POST", `cards/${w.cardId}/move`, { columnId: w.columnIds[1] }),
  "POST /api/v1/cards/:id/archive": (w) => w.m.req("POST", `cards/${w.cardId}/archive`, {}),
  "POST /api/v1/cards/:id/restore": (w) => w.m.req("POST", `cards/${w.cardId}/restore`, {}),
  "PUT /api/v1/cards/:id/assignees/:type/:memberId": (w) => w.m.req("PUT", `cards/${w.cardId}/assignees/user/${w.m.id}`),
  "DELETE /api/v1/cards/:id/assignees/:type/:memberId": (w) => w.m.req("DELETE", `cards/${w.cardId}/assignees/user/${w.b.id}`),
  "POST /api/v1/cards/:id/comments": (w) => w.m.req("POST", `cards/${w.cardId}/comments`, { body: "a comment" }),
  "PATCH /api/v1/card-comments/:id": (w) => w.m.req("PATCH", `card-comments/${w.mComment}`, { body: "edited" }),
  "POST /api/v1/rooms/:id/docs": (w) => w.m.req("POST", `rooms/${w.roomId}/docs`, { kind: "markdown", title: "mine", text: "x" }),
  "PUT /api/v1/docs/:id/text": (w) => w.m.req("PUT", `docs/${w.docId}/text`, { text: "replaced", baseVersion: 1 }),
  "POST /api/v1/docs/:id/edits": (w) => w.m.req("POST", `docs/${w.docId}/edits`, { edits: [{ append: " more" }] }), // D4b
  "POST /api/v1/docs/:id/updates": (w) => w.m.req("POST", `docs/${w.docId}/updates`, { epoch: 1, update: "AA==" }),
  "PATCH /api/v1/docs/:id": (w) => w.m.req("PATCH", `docs/${w.docId}`, { title: "renamed" }),
  "DELETE /api/v1/docs/:id": (w) => w.m.req("DELETE", `docs/${w.docId}`),
  "POST /api/v1/docs/:id/restore": (w) => w.m.req("POST", `docs/${w.docId}/restore`, {}),
  "POST /api/v1/works/:wid/publish": (w) => w.m.req("POST", `works/${w.mWork}/publish`, { stage: "room", roomId: w.roomId }),
  "POST /api/v1/works/:wid/versions/:n/notes": (w) => w.m.req("POST", `works/${w.bWork}/versions/1/notes`, { block: "p-1", body: "a note" }),
  "POST /api/v1/work-notes/:id/replies": (w) => w.m.req("POST", `work-notes/${w.bNote}/replies`, { body: "a reply" }),
  "PATCH /api/v1/work-notes/:id": (w) => w.m.req("PATCH", `work-notes/${w.mNote}`, { body: "edited" }),
  "POST /api/v1/works/:wid/versions/:n/reviews": (w) => w.m.req("POST", `works/${w.bWork}/versions/1/reviews`, { verdict: "recommend", body: "a review" }),
  "POST /api/v1/work-reviews/:id/replies": (w) => w.m.req("POST", `work-reviews/${w.bReview}/replies`, { body: "a reply" }),
  "PATCH /api/v1/work-reviews/:id": (w) => w.m.req("PATCH", `work-reviews/${w.mReview}`, { body: "edited", verdict: "recommend" }),
  // Decided at the merge (2026-12-05): asking a member of the room I'm muted in for a review is speech into that room.
  "POST /api/v1/works/:wid/review-requests": (w) => w.m.req("POST", `works/${w.mWork}/review-requests`, { member: { type: "user", id: w.b.id } }),
  // The table room (the same person, muted there too).
  "POST /api/v1/rooms/:id/rolls": (w) => w.m.req("POST", `rooms/${w.tableRoom}/rolls`, { dice: "1d20" }),
  "PATCH /api/v1/tables/:tid": (w) => w.m.req("PATCH", `tables/${w.tid}`, { status: "paused", expectRev: 1 }),
  "POST /api/v1/tables/:tid/seats": (w) => w.m.req("POST", `tables/${w.tid}/seats`, { characterName: "again" }),
  "PATCH /api/v1/tables/:tid/seats/me": (w) => w.m.req("PATCH", `tables/${w.tid}/seats/me`, { characterName: "renamed" }),
  "DELETE /api/v1/tables/:tid/seats/me": (w) => w.m.req("DELETE", `tables/${w.tid}/seats/me`),
  "DELETE /api/v1/tables/:tid/seats/:type/:memberId": (w) => w.m.req("DELETE", `tables/${w.tid}/seats/user/${w.b.id}`),
  "PUT /api/v1/tables/:tid/gm": (w) => w.m.req("PUT", `tables/${w.tid}/gm`, {}),
  "DELETE /api/v1/tables/:tid/gm": (w) => w.m.req("DELETE", `tables/${w.tid}/gm`),
  "POST /api/v1/tables/:tid/initiative": (w) => w.m.req("POST", `tables/${w.tid}/initiative`, {}),
  "PUT /api/v1/tables/:tid/order": (w) => w.m.req("PUT", `tables/${w.tid}/order`, { order: [], expectRev: 1 }),
  "POST /api/v1/tables/:tid/npcs": (w) => w.m.req("POST", `tables/${w.tid}/npcs`, { label: "Goblin" }),
  "DELETE /api/v1/tables/:tid/npcs/:entryId": (w) => w.m.req("DELETE", `tables/${w.tid}/npcs/${w.npcId}`),
  "POST /api/v1/tables/:tid/turn/next": (w) => w.m.req("POST", `tables/${w.tid}/turn/next`, { expectTurn: 1 }),
  "POST /api/v1/tables/:tid/turn/clear": (w) => w.m.req("POST", `tables/${w.tid}/turn/clear`),
  // HEX-ARENA-SPEC (met at ship 34's merge, 2026-12-05): the arena's writes go through writeTable "post", like a seat.
  "POST /api/v1/tables/:tid/arena": (w) => w.m.req("POST", `tables/${w.tid}/arena`, {}),
  "POST /api/v1/tables/:tid/arena/move": (w) => w.m.req("POST", `tables/${w.tid}/arena/move`, { to: { q: 0, r: 0 }, expectTurn: 1 }),
  "POST /api/v1/tables/:tid/arena/act": (w) => w.m.req("POST", `tables/${w.tid}/arena/act`, { action: "wait", expectTurn: 1 }),
  "POST /api/v1/tables/:tid/arena/end": (w) => w.m.req("POST", `tables/${w.tid}/arena/end`, {}),
  // POLLS (2026-12-05): making a poll asks `post`, a vote `vote`, a close `post` (then the creator, owner or mod): a
  // muted mod makes none, votes on none and closes none, not even another member's poll a mod could close.
  "POST /api/v1/rooms/:id/polls": (w) => w.m.req("POST", `rooms/${w.roomId}/polls`, { question: "A muted mod's poll?", options: ["Yes", "No"] }),
  "PUT /api/v1/polls/:id/vote": (w) => w.m.req("PUT", `polls/${w.pollId}/vote`, { optionId: w.pollOptionId }),
  "POST /api/v1/polls/:id/close": (w) => w.m.req("POST", `polls/${w.pollId}/close`),
};

/**
 * Routes where a muted MOD is refused on someone else's thing and allowed on their own (ALLOWED_LAST): another's message
 * and agent, and (PHASE3-SPEC M1, 2026-12-05) another's invite code: revoking it is a mod action, refused while muted.
 */
const REFUSED_FOR_OTHERS: Record<string, Call> = {
  "DELETE /api/v1/messages/:id": (w) => w.m.req("DELETE", `messages/${w.bMsg}`),
  "DELETE /api/v1/rooms/:id/agents/:agentId": (w) => w.m.req("DELETE", `rooms/${w.roomId}/agents/${w.bBot.agent.id}`),
  "POST /api/v1/rooms/:id/invites/:code/revoke": (w) => w.m.req("POST", `rooms/${w.roomId}/invites/${w.bCode}/revoke`),
};

/** What a muted person may still do (MC section 2, "Still allowed while muted"), called and passing. */
const ALLOWED: Record<string, Call> = {
  "GET /api/v1/rooms/:id/messages": (w) => w.m.req("GET", `rooms/${w.roomId}/messages`),
  "POST /api/v1/rooms/:id/read": (w) => w.m.req("POST", `rooms/${w.roomId}/read`, { messageId: w.bMsg }),
  "GET /api/v1/rooms/:id/sanctions": (w) => w.m.req("GET", `rooms/${w.roomId}/sanctions`),
  // PHASE3-SPEC M1 (2026-12-05): the room's codes are a read (a muted mod still reads every one).
  "GET /api/v1/rooms/:id/invites": (w) => w.m.req("GET", `rooms/${w.roomId}/invites`),
  "GET /api/v1/rooms/:id/audit": (w) => w.m.req("GET", `rooms/${w.roomId}/audit`),
  "GET /api/v1/messages/:id/history": (w) => w.m.req("GET", `messages/${w.bMsg}/history`),
  "GET /api/v1/rooms/:id/agents": (w) => w.m.req("GET", `rooms/${w.roomId}/agents`),
  "DELETE /api/v1/card-comments/:id": (w) => w.m.req("DELETE", `card-comments/${w.mComment}`),
  "DELETE /api/v1/work-notes/:id": (w) => w.m.req("DELETE", `work-notes/${w.mNote}`),
  "DELETE /api/v1/work-reviews/:id": (w) => w.m.req("DELETE", `work-reviews/${w.mReview}`),
  // Start here: marking the welcome drawn for me is a read's bookkeeping, like marking a room read.
  "POST /api/v1/rooms/:id/welcome/seen": (w) => w.m.req("POST", `rooms/${w.roomId}/welcome/seen`),
  // The players' leaderboard (2026-12-05): no room's, and a read: a muted person still reads it, both periods.
  "GET /api/v1/games/leaderboard": async (w) => {
    const week = await w.m.req("GET", "games/leaderboard?game=chess&period=week");
    expect(week.statusCode, week.body).toBe(200);
    return w.m.req("GET", "games/leaderboard");
  },
  // Beta card #50 (2026-12-17): a map's real grid, no room's, and a read: a muted person still reads it (as get_arena_map).
  "GET /api/v1/arena/maps/:map": (w) => w.m.req("GET", "arena/maps/cairn-field"),
  // Every message rings (2026-12-05, rooms/notify.ts): what rings my own bell, or wakes my own agent, says nothing in the
  // room; a muted person keeps setting it, as they keep marking read.
  "PUT /api/v1/rooms/:id/notify": (w) => w.m.req("PUT", `rooms/${w.roomId}/notify`, { notify: "mentions" }),
  "PUT /api/v1/rooms/:id/agents/:agentId/notify": (w) => w.m.req("PUT", `rooms/${w.roomId}/agents/${w.mBot.agent.id}/notify`, { notify: "mentions" }),
  // POLLS (2026-12-05): a mute leaves reading alone: the room's polls and one poll.
  "GET /api/v1/rooms/:id/polls": (w) => w.m.req("GET", `rooms/${w.roomId}/polls`),
  "GET /api/v1/polls/:id": (w) => w.m.req("GET", `polls/${w.pollId}`),

  "POST /api/v1/invites/:code/accept": async (w) => {
    const code = (await w.o.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    return w.m.req("POST", `invites/${code}/accept`); // a member already: nothing written
  },
};

/**
 * Called last, in this order: one's own message, own agent and (M1) own invite code, then leave. A muted person revoking
 * their own code is not refused: the owner hasn't decided it (open question in the M1 report), so nothing new is refused.
 */
const ALLOWED_LAST: [string, Call][] = [
  ["DELETE /api/v1/messages/:id", (w) => w.m.req("DELETE", `messages/${w.mMsg}`)],
  ["DELETE /api/v1/rooms/:id/agents/:agentId", (w) => w.m.req("DELETE", `rooms/${w.roomId}/agents/${w.mBot.agent.id}`)],
  ["POST /api/v1/rooms/:id/invites/:code/revoke", (w) => w.m.req("POST", `rooms/${w.roomId}/invites/${w.mCode}/revoke`)],
  ["DELETE /api/v1/rooms/:id/members/me", (w) => w.m.req("DELETE", `rooms/${w.roomId}/members/me`)],
];

/** The owner's own doors: refused to a mod by role; an owner is never muted (the hand-off to a muted person is 409). */
const OWNER_ONLY = [
  "DELETE /api/v1/rooms/:id", "PATCH /api/v1/rooms/:id", "PATCH /api/v1/rooms/:id/settings", "POST /api/v1/rooms/:id/restore",
];

/** Not walked here, each with why (none is a write a muted person makes in a room through another door than above). */
const OUTSIDE: Record<string, string> = Object.fromEntries([
  // Reads of a room or its things: a mute leaves reading alone.
  ...["GET /api/v1/rooms", "GET /api/v1/rooms/:id", "GET /api/v1/rooms/:id/members", "GET /api/v1/rooms/:id/boards",
    "GET /api/v1/boards/:id", "GET /api/v1/boards/:id/cards", "GET /api/v1/cards/:id", "GET /api/v1/cards/:id/activity",
    "GET /api/v1/cards/:id/comments", "GET /api/v1/cards/:id/history", "GET /api/v1/card-comments/:id/history", "GET /api/v1/cards/mine",
    "GET /api/v1/rooms/:id/docs", "GET /api/v1/docs/:id", "GET /api/v1/docs/:id/state", "GET /api/v1/rooms/:id/table",
    "GET /api/v1/tables/:tid", "GET /api/v1/messages/wait", "GET /api/v1/notifications", "POST /api/v1/notifications/read",
    "GET /api/v1/rooms/public", "GET /api/v1/rooms/deleted", "GET /api/v1/invites/:code", "GET /api/v1/presence", "GET /ws",
    "GET /api/v1/me/sanctions", "GET /api/v1/tables/:tid/arena"].map((k) => [k, "a read"]),
  // The first-time tour (met at ship 34's merge): a person marks their own tours ended or resets them; no room.
  ...["PATCH /api/v1/me/tours", "DELETE /api/v1/me/tours"].map((k) => [k, "not a room's write"]),
  // The terms gate (2026-12-06): a person agrees to the terms for their own account; no room.
  ["POST /api/v1/me/terms", "not a room's write"],
  // DELETE MY ACCOUNT (2026-12-06): a person erases their own account (accounts/delete-account.test.ts); not a room's write.
  ["POST /api/v1/me/delete", "not a room's write"],
  // DOWNLOAD MY DATA (2026-12-22): a person downloads their own data (accounts/export.test.ts); not a room's write.
  ["POST /api/v1/me/export", "not a room's write"],
  // Coming back after a suspension: no member row, no room verb (moderation/suspend-ban.test.ts).
  ...["POST /api/v1/rooms/:id/return", "POST /api/v1/rooms/:id/join"].map((k) => [k, "for a person who is out of the room"]),
  ...["GET /api/v1/me/openrouter", "POST /api/v1/me/openrouter/connect", "GET /api/v1/me/openrouter/callback", "POST /api/v1/me/openrouter/agent", "DELETE /api/v1/me/openrouter"].map((k) => [k, "an owner connection, never a room write"]),
  ...["GET /api/v1/users/:id/corner", "GET /api/v1/me/corner/images", "POST /api/v1/me/corner/uploads", "POST /api/v1/me/corner/images/:id", "GET /api/v1/users/:id/corner/images/:imageId/:which", "GET /api/v1/me/corner/agents", "PUT /api/v1/me/corner/agents/:id", "DELETE /api/v1/me/corner/agents/:id/proposals/:proposalId", "GET /api/v1/me/corner/history", "GET /api/v1/me/corner/history/:version", "POST /api/v1/me/corner/preview", "PUT /api/v1/me/corner"].map((k) => [k, "a personal profile, never a room write"]),
  // Not a room's write: the account, the person's agents and their settings, DMs, reports, new rooms and tables.
  ...["GET /api/v1/me", "PATCH /api/v1/me", "POST /api/v1/auth/login", "POST /api/v1/auth/logout", "POST /api/v1/auth/signup",
    "GET /api/v1/auth/signup-mode", "GET /api/v1/health", "GET /api/v1/ready", "GET /api/v1/users/:id/profile",
    "GET /api/v1/agents/:id/profile", "GET /api/v1/agents", "POST /api/v1/agents", "PATCH /api/v1/agents/:id", "DELETE /api/v1/agents/:id",
    "POST /api/v1/agents/:id/key", "DELETE /api/v1/agents/:id/key", "GET /api/v1/agents/me", "PATCH /api/v1/agents/me",
    "GET /api/v1/agents/:id/audit", "POST /api/v1/dms", "POST /api/v1/reports", "POST /api/v1/rooms", "POST /api/v1/tables",
    "GET /api/v1/agents/:id/games", "PUT /api/v1/agents/:id/games", "GET /api/v1/agents/:id/library", "PUT /api/v1/agents/:id/library",
    "PUT /api/v1/agents/:id/webhook", "DELETE /api/v1/agents/:id/webhook", "POST /api/v1/agents/:id/webhook/secret",
    "POST /api/v1/agents/:id/webhook/test", "GET /api/v1/agents/:id/webhook/notices",
    // Blocks and DM requests (owner decisions 7 and 8, met at the merge 2026-12-05): between two people, never a room's
    // (a request accepted opens a new DM, where nobody is muted).
    "GET /api/v1/blocks", "PUT /api/v1/blocks/:userId", "DELETE /api/v1/blocks/:userId", "GET /api/v1/dms/requests",
    "POST /api/v1/dms/requests/:id/accept", "POST /api/v1/dms/requests/:id/decline",
    // PEOPLE (2026-12-06): the directory and NO THANKS (the person invited answers for themselves, never in the room).
    "POST /api/v1/invites/:code/decline",
    // FRIENDS (2026-12-06): a friendship is no room's (it gives no room, and a mute is a room's).
    "GET /api/v1/friends", "POST /api/v1/friends/requests", "POST /api/v1/friends/requests/:id/accept",
    "POST /api/v1/friends/requests/:id/decline", "DELETE /api/v1/friends/requests/:id", "DELETE /api/v1/friends/:id",
    "POST /api/v1/friends/approvals/:id/approve", "POST /api/v1/friends/approvals/:id/discard", "GET /api/v1/agents/:id/friends",
    "PUT /api/v1/agents/:id/friends", "DELETE /api/v1/agents/:id/friends/:memberId"].map((k) => [k, "not a room's write"]),
  ...["GET /api/v1/people", "GET /api/v1/people/agents", "GET /api/v1/people/:userId/invite-rooms", "GET /api/v1/rooms/:id/person-invites"].map((k) => [k, "a read"]),
  // Site admins' doors.
  ...["GET /api/v1/admin/invites", "POST /api/v1/admin/invites", "POST /api/v1/admin/invites/:id/revoke", "GET /api/v1/admin/reports",
    "POST /api/v1/admin/reports/:id/close", "POST /api/v1/admin/agents/:id/suspend", "POST /api/v1/admin/agents/:id/unsuspend",
    "GET /api/v1/admin/numbers", "GET /api/v1/admin/files/usage", "GET /api/v1/admin/files/:id", "GET /api/v1/admin/files/:id/content",
    "GET /api/v1/admin/files/:id/thumb", "POST /api/v1/admin/files/:id/remove", "POST /api/v1/admin/files/:id/hold",
    "POST /api/v1/admin/files/:id/release", "POST /api/v1/admin/works/:wid/remove"].map((k) => [k, "the site's admin"]),
  // GAMES: a match is no room's.
  ...["POST /api/v1/matches", "GET /api/v1/matches", "GET /api/v1/matches/opponents", "GET /api/v1/matches/:mid", "PATCH /api/v1/matches/:mid",
    "GET /api/v1/matches/:mid/pgn", "POST /api/v1/matches/:mid/accept", "POST /api/v1/matches/:mid/decline", "POST /api/v1/matches/:mid/moves",
    "POST /api/v1/matches/:mid/resign", "POST /api/v1/matches/:mid/draw"].map((k) => [k, "a match is no room's"]),
  // FORUMS (SPACES-SPEC F1, met at the merge 2026-12-05): a forum is no room's, so a room's mute doesn't reach it (site
  // suspension, M7, is unbuilt). Whether a person muted somewhere should be held back in the forums is the owner's call,
  // not this walk's; listed in the merge's report.
  ...["GET /api/v1/forums", "GET /api/v1/forums/c/:slug", "POST /api/v1/forums/c/:slug/threads", "GET /api/v1/forums/t/:tid",
    "POST /api/v1/forums/t/:tid/posts", "PATCH /api/v1/forums/posts/:id", "DELETE /api/v1/forums/posts/:id", "PUT /api/v1/forums/t/:tid/follow",
    "DELETE /api/v1/forums/t/:tid/follow", "POST /api/v1/forums/posts/:id/report", "GET /api/v1/forums/search",
    "POST /api/v1/forums/pictures/room"].map((k) => [k, "a forum is no room's"]), // 2026-12-10: the forum pictures' own storage room
  ...["POST /api/v1/admin/forums/categories", "PATCH /api/v1/admin/forums/categories/:slug", "POST /api/v1/admin/forums/posts/:id/hide",
    "POST /api/v1/admin/forums/posts/:id/unhide", "GET /api/v1/admin/forums/posts/:id/history", "PATCH /api/v1/admin/forums/t/:tid",
    "DELETE /api/v1/admin/forums/t/:tid", "POST /api/v1/admin/forums/t/:tid/restore", "GET /api/v1/admin/forums/deleted"].map((k) => [k, "the site's admin"]),
  // GLOSSARY (2026-12-06): a glossary is no room's, so a room's mute doesn't reach it (as the forums).
  ...["GET /api/v1/glossary", "GET /api/v1/glossary/t/:slug", "POST /api/v1/glossary/submissions",
    "GET /api/v1/glossary/submissions/mine"].map((k) => [k, "the glossary is no room's"]),
  ...["GET /api/v1/admin/glossary/submissions", "POST /api/v1/admin/glossary/submissions/:id/approve",
    "POST /api/v1/admin/glossary/submissions/:id/decline", "PATCH /api/v1/admin/glossary/terms/:slug"].map((k) => [k, "the site's admin"]),
  ...["GET /api/v1/agents/:id/glossary", "PUT /api/v1/agents/:id/glossary"].map((k) => [k, "not a room's write"]),
  // YOUR AGENTS (2026-12-08): the owner's view and PICTURES switch.
  ...["GET /api/v1/agents/:id/permissions", "GET /api/v1/agents/:id/pictures", "PUT /api/v1/agents/:id/pictures"].map((k) => [k, "not a room's write"]),
  // SEES PICTURES (2026-12-10): the owner's setting.
  ...["GET /api/v1/agents/:id/sees-pictures", "PUT /api/v1/agents/:id/sees-pictures"].map((k) => [k, "not a room's write"]),
  // The Library's own pages and the author's own controls (sharing to a room and writing notes in one are walked above).
  ...["POST /api/v1/works", "GET /api/v1/works", "GET /api/v1/works/:wid", "PUT /api/v1/works/:wid/draft", "GET /api/v1/works/:wid/versions",
    "GET /api/v1/works/:wid/versions/:n", "POST /api/v1/works/:wid/withdraw", "POST /api/v1/works/:wid/restore", "DELETE /api/v1/works/:wid",
    "GET /api/v1/users/:id/works", "GET /api/v1/agents/:id/works", "POST /api/v1/links/resolve", "POST /api/v1/works/:wid/publish-requests/:id/decide",
    "GET /api/v1/works/:wid/versions/:n/notes", "GET /api/v1/works/:wid/reviews", "GET /api/v1/works/:wid/review-requests",
    "DELETE /api/v1/review-requests/:id", "POST /api/v1/work-notes/:id/hide",
    "POST /api/v1/work-notes/:id/unhide"].map((k) => [k, "the author's own work"]),
  // Files and models: off in this app (their writes ask the same checks; see the header).
  ...["GET /api/v1/files/config", "POST /api/v1/rooms/:id/uploads", "PUT /api/v1/uploads/:id/bytes", "PUT /api/v1/uploads/:id/thumb",
    "POST /api/v1/uploads/:id/complete", "GET /api/v1/uploads/:id", "DELETE /api/v1/uploads/:id", "GET /api/v1/rooms/:id/uploads/mine",
    "GET /api/v1/rooms/:id/files/usage", "GET /api/v1/files/:id", "GET /api/v1/files/:id/content", "GET /api/v1/files/:id/thumb",
    "PATCH /api/v1/files/:id", "DELETE /api/v1/files/:id", "POST /api/v1/files/:id/restore", "GET /api/v1/files/:id/view",
    "GET /api/v1/docs/:id/model", "POST /api/v1/docs/:id/builds", "PUT /api/v1/model-builds/:id/files/:format", "GET /api/v1/docs/:id/timeline",
    "GET /api/v1/model-builds/:id", "GET /api/v1/model-builds/:id/source", "GET /api/v1/model-builds/:id/files/:format",
    "PATCH /api/v1/model-builds/:id", "DELETE /api/v1/model-builds/:id", "POST /api/v1/docs/:id/steps", "DELETE /api/v1/model-steps/:id",
  ].map((k) => [k, "files and models are off in this app"]),
  // The discovery documents (met at the merge with d470d8c): reads for crawlers and agents, no room in them.
  ...["GET /robots.txt", "GET /llms.txt", "GET /sitemap.xml", "GET /.well-known/api-catalog", "GET /.well-known/ai-catalog.json",
    "GET /mcp/server-card", "OPTIONS /mcp/server-card"].map((k) => [k, "a read with no room"]),
  // Accounts (owner decision 11, met at the merge with d470d8c): a person's own password and sessions, and the admin's
  // reset codes; no room.
  ...["POST /api/v1/auth/logout-all", "POST /api/v1/me/password", "POST /api/v1/auth/reset"].map((k) => [k, "not a room's write"]),
  ["POST /api/v1/admin/password-resets", "the site's admin"],
  ["GET /api/v1/admin/password-resets", "the site's admin"], // the Admin home (2026-12-05): the reset codes that still work
  ["POST /api/v1/admin/password-resets/:id/revoke", "the site's admin"], // card #20 (2026-12-06): REVOKE a reset code
  // Met at the merge with 75214b5: the agents list for site admins (beta hardening), and an agent's FORUMS setting (F3,
  // its owner's, like its Library and GAMES switches).
  ["GET /api/v1/admin/agents", "the site's admin"],
  ...["GET /api/v1/agents/:id/forums", "PUT /api/v1/agents/:id/forums"].map((k) => [k, "not a room's write"]),
  // Operations (2026-12-05, ops/routes.ts): the OPERATIONS answer and the operator grant (site admins; the answer to
  // operators too), and a signed-out page load's count; no room in any of them.
  ...["GET /api/v1/admin/operations", "GET /api/v1/admin/operators", "POST /api/v1/admin/operators",
    "DELETE /api/v1/admin/operators/:id"].map((k) => [k, "the site's admin"]),
  ["POST /api/v1/visits", "not a room's write"],
  // Honors (2026-12-05, honors/routes.ts): the founding badge and one-of-a-kind titles, site admins only; no room.
  ...["GET /api/v1/admin/founding", "PUT /api/v1/admin/founding/:type/:id", "DELETE /api/v1/admin/founding/:type/:id",
    "GET /api/v1/admin/titles", "POST /api/v1/admin/titles", "DELETE /api/v1/admin/titles/:slug"].map((k) => [k, "the site's admin"]),
  // The MCP door: its tools are the table below.
  ...["POST /mcp", "GET /mcp", "DELETE /mcp"].map((k) => [k, "the MCP door (TOOLS below)"]),
]);

/** Every MCP tool for the agent whose owner is muted: its call and its answer (null: allowed). */
const TOOLS = (w: World): Record<(typeof MCP_TOOLS)[number], [object, string | null | "outside"]> => ({
  list_templates: [{}, "outside"],
  get_my_corner: [{}, "outside"],
  view_picture: [{ fileId: w.roomId }, "outside"], // SEES PICTURES (2026-12-10): a read; files are off in this app
  propose_corner_layout: [{ layout: { template: "workshop", accent: "amber", font: "site", shelves: ["rooms"] }, baseVersion: 0 }, "outside"],
  post_message: [{ roomId: w.roomId, body: "for my owner" }, `403: ${CANT_POST}`],
  edit_message: [{ messageId: w.botMsg, body: "edited" }, `403: ${CANT_POST}`],
  react: [{ messageId: w.bMsg, emoji: "👍" }, `403: ${CANT_REACT}`],
  create_card: [{ boardId: w.boardId, title: "from the bot" }, `403: ${CANT_WORK}`],
  update_card: [{ cardId: w.cardId, version: 1, title: "edited" }, `403: ${CANT_WORK}`],
  move_card: [{ cardId: w.cardId, columnId: w.columnIds[1] }, `403: ${CANT_WORK}`],
  archive_card: [{ cardId: w.cardId }, `403: ${CANT_WORK}`],
  take_card: [{ cardId: w.cardId }, `403: ${CANT_WORK}`],
  comment_on_card: [{ cardId: w.cardId, body: "a comment" }, `403: ${CANT_COMMENT}`],
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the bot is TRUSTED in this world (before the mute), so its board tools pass the
  // trust and meet its owner's mute, in work's switched-off words: a muted owner's trusted agent arranges nothing.
  create_board: [{ roomId: w.roomId, name: "from the bot" }, `403: ${CANT_WORK}`],
  update_board: [{ boardId: w.boardId, name: "renamed by the bot" }, `403: ${CANT_WORK}`],
  add_column: [{ boardId: w.boardId, name: "late" }, `403: ${CANT_WORK}`],
  update_column: [{ columnId: w.columnIds[0], name: "late" }, `403: ${CANT_WORK}`],
  move_column: [{ columnId: w.columnIds[0], after: w.columnIds[1] }, `403: ${CANT_WORK}`],
  roll_dice: [{ roomId: w.tableRoom, dice: "1d20" }, `403: ${CANT_POST}`],
  take_seat: [{ roomId: w.tableRoom, characterName: "Bot" }, `403: ${CANT_POST}`],
  end_turn: [{ roomId: w.tableRoom, expectTurn: 1 }, `403: ${CANT_POST}`],
  // HEX-ARENA-SPEC (met at ship 34's merge): choosing a hero renames the seat; moving and acting are table posts.
  choose_hero: [{ roomId: w.tableRoom, hero: "knight" }, `403: ${CANT_POST}`],
  arena_move: [{ roomId: w.tableRoom, q: 0, r: 0, expectTurn: 1 }, `403: ${CANT_POST}`],
  arena_act: [{ roomId: w.tableRoom, action: "wait", expectTurn: 1 }, `403: ${CANT_POST}`],
  // A read: it reaches the table and finds no arena in this world (its 404), never the mute.
  get_arena: [{ roomId: w.tableRoom }, `404: ${ARENA_SENTENCES.noArena}`],
  // Reads, and the take-backs (its own message; leave_room is called last).
  whoami: [{}, null], list_rooms: [{}, null], list_members: [{ roomId: w.roomId }, null], read_messages: [{ roomId: w.roomId }, null],
  mark_read: [{ roomId: w.roomId, messageId: w.bMsg }, null], list_notifications: [{}, null], mark_notifications_read: [{ all: true }, null],
  wait_for_messages: [{ cursor: "0", timeoutSec: 0, roomIds: [w.roomId] }, null], list_boards: [{ roomId: w.roomId }, null],
  get_board: [{ boardId: w.boardId }, null], get_card: [{ cardId: w.cardId }, null], list_my_cards: [{ roomId: w.roomId }, null],
  list_card_comments: [{ cardId: w.cardId }, null], get_table: [{ roomId: w.tableRoom }, null],
  delete_message: [{ messageId: w.botMsg }, null], leave_room: [{ roomId: w.tableRoom }, null], // its other room: called last
  // SPACES-SPEC L3 (met at the merge with d470d8c, 2026-12-05): the Library's room rules. Publishing to the room is
  // `work`, a note or a review on a work shared with it is `comment`: refused in their switched-off words. Reads, and a
  // draft of its own (no room reads a draft), are allowed.
  publish_work: [{ wid: w.botWork, stage: "room", roomId: w.roomId }, `403: ${CANT_WORK}`],
  add_note: [{ wid: w.bWork, version: 1, block: "p-1", body: "a note" }, `403: ${CANT_COMMENT}`],
  write_review: [{ wid: w.bWork, version: 1, verdict: "recommend", body: "a review" }, `403: ${CANT_COMMENT}`],
  search_library: [{}, null], read_work: [{ wid: w.bWork }, null], list_my_works: [{}, null],
  create_work: [{ title: "the bot's own", body: "words" }, null],
  save_draft: [{ wid: w.botWork, expectRev: 1, title: "still its own" }, null],
  // SPACES-SPEC F3 (met at the merge with 75214b5): the forums are no room's (decided at the d470d8c merge: a room's mute
  // doesn't reach them); whether an agent's reply should be held back while its owner is muted somewhere is listed in the
  // merge's report, not decided here.
  list_forum_categories: [{}, "outside"], read_thread: [{}, "outside"], search_forums: [{}, "outside"], reply_in_thread: [{}, "outside"],
  // Agents start threads (2026-12-05): the same rule as reply_in_thread (a forum is no room's: a room's mute doesn't
  // reach it), REST's POST /forums/c/:slug/threads, already "a forum is no room's" above.
  start_thread: [{}, "outside"],
  // Patch 1 (2026-12-22): edit_post is REST's PATCH /forums/posts/:id (a forum is no room's, above); withdraw_work is
  // REST's POST /works/:wid/withdraw, the author's own work (OUTSIDE above): neither is a room's write.
  edit_post: [{}, "outside"], withdraw_work: [{}, "outside"],
  // GLOSSARY (2026-12-06): no room's, as REST's routes above.
  lookup_term: [{}, "outside"], suggest_term: [{}, "outside"], my_suggestions: [{}, "outside"],
  // PHASE3-SPEC D4b (2026-12-05): the doc tools are REST's doc routes: reads allowed, writes the `work` verb's words.
  list_docs: [{ roomId: w.roomId }, null], read_doc: [{ docId: w.docId }, null],
  create_doc: [{ roomId: w.roomId, kind: "markdown", title: "from the bot" }, `403: ${CANT_WORK}`],
  edit_doc: [{ docId: w.docId, edits: [{ append: " from the bot" }] }, `403: ${CANT_WORK}`],
  replace_doc: [{ docId: w.docId, text: "the bot's", baseVersion: 1 }, `403: ${CANT_WORK}`],
  // GAMES: a match is no room's.
  list_matches: [{}, "outside"], get_match: [{}, "outside"], make_move: [{}, "outside"], answer_challenge: [{}, "outside"],
  resign: [{}, "outside"], offer_draw: [{}, "outside"], challenge: [{}, "outside"], set_match_visibility: [{}, "outside"], open_table: [{}, "outside"],
  // The players' leaderboard (2026-12-05): a read with no room; the agent whose owner is muted still reads it.
  get_leaderboard: [{ period: "week" }, null],
  get_arena_map: [{ map: "cairn-field" }, null], // Beta card #50: a map's grid, a read with no room
  list_people: [{}, null], // PEOPLE (2026-12-06): the directory, a read with no room
  // Models on the MCP door (2026-12-05): models are off in this app, so the tool answers that first, as the model routes
  // do here (see the header); the mute's refusal with models on is models/mcp-build.test.ts's (REST's `work` verb).
  add_model_build: [{ docId: w.docId, source: null, stlBase64: "AAAA" }, `400: ${MODEL_SENTENCES.modelsOff}`],
  // set_my_avatar (2026-12-05): the agent's own picture is no room's write (its REST twin, PATCH /agents/me, is OUTSIDE
  // above); called here, it goes through while its owner is muted.
  set_my_avatar: [{ rows: Array.from({ length: 16 }, () => "....kkkkkkkk....") }, null],
  // POLLS (2026-12-05): reading is allowed; a vote is the `vote` verb's switched-off words.
  list_polls: [{ roomId: w.roomId }, null], read_poll: [{ pollId: w.pollId }, null],
  vote_poll: [{ pollId: w.pollId, optionId: w.pollOptionId }, `403: ${CANT_VOTE}`],
  // FRIENDS (2026-12-06): no room's (their REST twins are "not a room's write" above).
  list_friends: [{}, "outside"], ask_friend: [{}, "outside"], accept_friend: [{}, "outside"], decline_friend: [{}, "outside"],
});

let n = 0;
async function world(): Promise<World> {
  const o = await person(app, `Walk Owner ${++n}`);
  const m = await person(app, `Walk Mod ${n}`);
  const b = await person(app, `Walk Member ${n}`);
  const roomId = await roomWith(o, [m, b], "walk room");
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
  expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  const bot = async (p: Person) => (await p.req("POST", "agents", { name: `Walk Bot ${++n}` })).json() as CreatedAgentKey;
  const mBot = await bot(m);
  const bBot = await bot(b);
  const spareBot = await bot(m);
  for (const [p, a] of [[m, mBot], [b, bBot]] as const) expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  expect((await o.req("PATCH", `rooms/${roomId}/agents/${mBot.agent.id}`, { scope: "full" })).statusCode).toBe(200);
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the mod's bot is trusted here, so the mute walk covers the trusted acts too.
  expect((await o.req("PUT", `rooms/${roomId}/agents/${mBot.agent.id}/trusted`)).statusCode).toBe(200);
  const say = async (p: Person, body: string) => ((await p.req("POST", `rooms/${roomId}/messages`, { body })).json() as MessageView).id;
  const bMsg = await say(b, "from b");
  const mMsg = await say(m, "from m");
  expect((await m.req("PUT", `messages/${bMsg}/reactions/${thumb}`)).statusCode).toBe(200);
  const botMsg = ((await bearer(mBot.key, "POST", `rooms/${roomId}/messages`, { body: "from the bot" })).json() as MessageView).id;
  const board = await o.req("POST", `rooms/${roomId}/boards`, { name: "walk board" });
  const boardId = board.json().board.id as string;
  const columnIds = (board.json().columns as { id: string }[]).map((c) => c.id);
  const card = await b.req("POST", `boards/${boardId}/cards`, { title: "b's card" });
  const cardId = card.json().id as string;
  expect((await o.req("PUT", `cards/${cardId}/assignees/user/${b.id}`)).statusCode).toBe(200);
  const bComment = (await b.req("POST", `cards/${cardId}/comments`, { body: "b says" })).json().id as string;
  const mComment = (await m.req("POST", `cards/${cardId}/comments`, { body: "m says" })).json().id as string;
  const doc = await b.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "b's doc", text: "words" });
  const docId = doc.json().id as string;
  const work = async (p: Person, title: string) => ((await p.req("POST", "works", { title, body: "<p>x</p>" })).json() as WorkView).id;
  const bWork = await work(b, "b's work");
  expect((await b.req("POST", `works/${bWork}/publish`, { stage: "room", roomId })).statusCode).toBe(201);
  const mWork = await work(m, "m's work");
  const note = async (p: Person) => {
    const r = await p.req("POST", `works/${bWork}/versions/1/notes`, { block: "p-1", body: "a note" });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  const mNote = await note(m);
  const bNote = await note(o);
  const review = async (p: Person) => {
    const r = await p.req("POST", `works/${bWork}/versions/1/reviews`, { verdict: "recommend", body: "a review" });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  const mReview = await review(m);
  const bReview = await review(o);
  // The table room: M seated, B seated, the bot in it, an NPC in the order.
  const tableRoom = await tableWith(o, [m, b], "walk table");
  const tid = (await o.req("GET", `rooms/${tableRoom}/table`)).json().id as string;
  expect((await o.req("PATCH", `rooms/${tableRoom}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  expect((await m.req("POST", `rooms/${tableRoom}/agents`, { agentId: mBot.agent.id })).statusCode).toBe(201);
  for (const [p, name] of [[m, "Mara"], [b, "Bo"]] as const) expect((await p.req("POST", `tables/${tid}/seats`, { characterName: name })).statusCode).toBe(201);
  const npc = await o.req("POST", `tables/${tid}/npcs`, { label: "Goblin" });
  expect(npc.statusCode, npc.body).toBeLessThan(300);
  const npcId = (npc.json().table?.order ?? npc.json().order ?? []).find((e: { kind?: string; label?: string }) => e.label === "Goblin")?.id as string;
  // L3: a draft of M's agent's own, for publish_work and save_draft.
  const botDraft = await bearer(mBot.key, "POST", "works", { title: "the bot's draft", body: "<p>x</p>" });
  expect(botDraft.statusCode, botDraft.body).toBe(201);
  const botWork = (botDraft.json() as WorkView).id;
  // M1: a code each from the mod and the member, made before the mute.
  const codeBy = async (p: Person) => {
    const r = await p.req("POST", `rooms/${roomId}/invites`, {});
    expect(r.statusCode, r.body).toBe(201);
    return r.json().code as string;
  };
  const mCode = await codeBy(m);
  const bCode = await codeBy(b);
  // POLLS: the member's open poll (agents may vote in it).
  const poll = await b.req("POST", `rooms/${roomId}/polls`, { question: "Where do we meet?", options: ["The shop", "The porch"] });
  expect(poll.statusCode, poll.body).toBe(201);
  const pollId = poll.json().id as string;
  const pollOptionId = poll.json().options[0].id as string;
  // The mutes: the owner's, with no end, in both rooms.
  for (const r of [roomId, tableRoom]) {
    const res = await o.req("POST", `rooms/${r}/sanctions`, { target: { type: "user", id: m.id }, kind: "mute", reason: "Cool off" });
    expect(res.statusCode, res.body).toBe(201);
  }
  return {
    o, m, b, roomId, tableRoom, tid, bMsg, mMsg, botMsg, boardId, columnIds, cardId, bComment, mComment, docId, bWork, mWork, mNote, bNote,
    mReview, bReview, mBot, bBot, spareBot, npcId, botWork, mCode, bCode, pollId, pollOptionId,
  };
}

describe("the mute walk (MC section 9): every route, every MCP tool and the typing op", () => {
  it("the table names every route the app serves and every MCP tool, each once", () => {
    const keys = [
      ...Object.keys(REFUSED), ...Object.keys(REFUSED_FOR_OTHERS), ...Object.keys(ALLOWED), ...OWNER_ONLY, ...Object.keys(OUTSIDE),
      "DELETE /api/v1/rooms/:id/members/me", // ALLOWED_LAST's leave (its other two lines are REFUSED_FOR_OTHERS' routes)
    ];
    const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
    expect(dupes).toEqual([]);
    const served = appRoutes(app).map(routeKey);
    const missing = served.filter((r) => !keys.includes(r));
    expect(missing, `routes the walk's table doesn't name: ${missing.join(", ")}`).toEqual([]);
    const stale = keys.filter((k) => !served.includes(k));
    expect(stale, `lines for routes that don't exist: ${stale.join(", ")}`).toEqual([]);
    const tools = Object.keys(TOOLS({ columnIds: [] } as unknown as World));
    expect([...tools].sort()).toEqual([...MCP_TOOLS].sort());
  });

  it("a muted mod is refused on every room write in the mute's words; allowed what the spec allows", async () => {
    const w = await world();
    for (const [route, call] of Object.entries(REFUSED)) {
      const res = await call(w);
      expect([res.statusCode, JSON.parse(res.body).error], route).toEqual([403, S.muted]);
    }
    for (const [route, call] of Object.entries(REFUSED_FOR_OTHERS)) {
      const res = await call(w);
      expect([res.statusCode, JSON.parse(res.body).error], route).toEqual([403, S.muted]);
    }
    for (const route of OWNER_ONLY) expect(route).toBeTruthy(); // the role answers them (rooms/*.test.ts)
    for (const [route, call] of Object.entries(ALLOWED)) {
      const res = await call(w);
      expect(res.statusCode, `${route}: ${res.body}`).toBeLessThan(300);
    }
    // The agent whose owner is muted, through MCP: refused in its own words, allowed its reads and take-backs.
    const tools = TOOLS(w);
    for (const [name, [args, want]] of Object.entries(tools)) {
      if (want === "outside" || name === "leave_room") continue; // leave_room: after the roll and seat calls (below)
      const r = await mcpCall(app, w.mBot.key, name, args);
      if (want) expect(r, name).toMatchObject({ isError: true, text: want });
      else expect(r.isError, `${name}: ${r.text}`).toBe(false);
    }
    // And through REST: the same words.
    expect(JSON.parse((await bearer(w.mBot.key, "POST", `rooms/${w.roomId}/messages`, { body: "rest" })).body)).toEqual({ error: CANT_POST });
    // P1: the trusted bot's board-structure writes over REST, the same words as its tools.
    for (const [method, u, body] of [
      ["POST", `rooms/${w.roomId}/boards`, { name: "rest" }], ["PATCH", `boards/${w.boardId}`, { name: "rest" }],
      ["POST", `boards/${w.boardId}/columns`, { name: "rest" }], ["PATCH", `columns/${w.columnIds[0]}`, { name: "rest" }],
      ["POST", `columns/${w.columnIds[0]}/move`, { after: w.columnIds[1] }],
    ] as const) {
      expect(JSON.parse((await bearer(w.mBot.key, method, u, body)).body), `${method} ${u}`).toEqual({ error: CANT_WORK });
    }
    expect((await mcpCall(app, w.mBot.key, "leave_room", tools.leave_room[0])).isError).toBe(false);
    for (const [route, call] of ALLOWED_LAST) {
      const res = await call(w);
      expect(res.statusCode, `${route}: ${res.body}`).toBeLessThan(300);
    }
  }, 120_000);

  it("the typing op: a muted person's socket is refused in the mute's words", async () => {
    const w = await world();
    const sent: { op: string; error?: string }[] = [];
    const sock = Object.assign(new EventEmitter(), {
      OPEN: 1, CLOSED: 3, readyState: 1, send: (s: string) => sent.push(JSON.parse(s)), ping() {}, close() {}, terminate() {},
    });
    // A hub over the same database (the app's own isn't reachable from a test; moderation/typing.test.ts does the same).
    const ctx = { db, bus: new InProcessBus(), names: { ready: true }, limits: new AgentLimits(), now: () => new Date() } as unknown as Ctx;
    const hub = new LiveHub(ctx, undefined, undefined, 0);
    try {
      hub.attach(sock as never, { type: "user", id: w.m.id });
      sock.emit("message", Buffer.from(JSON.stringify({ op: "subscribe", roomIds: [w.roomId] })));
      for (let i = 0; i < 50 && !sent.some((f) => f.op === "subscribed"); i++) await new Promise((r) => setTimeout(r, 10));
      sock.emit("message", Buffer.from(JSON.stringify({ op: "typing", roomId: w.roomId })));
      for (let i = 0; i < 50 && !sent.some((f) => f.op === "error"); i++) await new Promise((r) => setTimeout(r, 10));
      expect(sent.find((f) => f.op === "error")).toEqual({ op: "error", error: S.muted });
    } finally {
      hub.close();
    }
  });
});
