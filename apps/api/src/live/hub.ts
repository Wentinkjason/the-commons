// Websocket /ws (PHASE1-SPEC S3). Cookie-authenticated through the same session hook as REST (the upgrade is a GET).
// Client -> server: {op:"subscribe"|"unsubscribe", roomIds} and {op:"typing", roomId}.
// Server -> client: ServerEvent {event, roomId, data, at} for subscribed rooms, member-scoped events (S5
// notification.created) to all of that member's sockets regardless of subscriptions, plus acks
// {op:"subscribed", roomIds, refused} / {op:"unsubscribed", roomIds} / {op:"error", error}.
// Membership is checked per room at subscribe time; a member.left event drops that member's subscription.
// Typing is relayed through the bus (never stored), throttled to 1 per 3 s per member per room.
// S4: your own member.joined subscribes your sockets to that room; a bus event's `joins` hint does the same for the
// members it names (a new DM's two joins reach both people, live/bus.ts BusEvent).
// Repair: a socket lives no longer than its session. Logout closes that session's sockets (bus session channel),
// and a socket whose session has passed its expiresAt is closed (code 4001) instead of being sent anything
// (live/session-end.test.ts). A slid session simply reconnects: the client re-authenticates on the new upgrade.
// 2026-12-04: a person's socket also reads its session again once it is in the set (attach), as an agent's reads its
// key, so a logout that landed while the upgrade was on its way closes it too (live/attach-after-logout.test.ts).
// Room ids a client sends are canonicalised (canonId) so any letter case subscribes/types (core/id-case.test.ts).
// Test crew run 1 (live/test-crew-ws.test.ts): each socket's frames run one at a time in arrival order (bug 12);
// an ended socket's frames are ignored at once and the socket is cut off after CLOSE_GRACE_MS if it doesn't answer
// the close (bug 19); typing reads the typist's current name from the database, not a name cached at connect
// (bug 20); a frame that isn't a JSON object is "Unknown op", never "Internal error" (bug 22).
// Review of run 1: a member.left delivered while a subscribe's membership query is in flight keeps that room out of
// the answer (live/leave-race.test.ts); a plain GET /ws and a handshake ws refuses answer { error }
// (core/edge-review.test.ts).
// Test crew run 2 (live/run2.test.ts, 2026-12-02): every subscribe frame gets exactly one `subscribed` answer
// (SubscribedAck in packages/shared): rooms it could not take are listed in `refused`, and those worth asking again
// (hub busy, membership query failed, more than SUBSCRIBE_MAX_ROOMS in one frame: the first 200 are taken) also in
// `retry`, with `error` saying why (R2, bug 4). Frames past MAX_QUEUED_FRAMES are answered at their turn, so every
// answer goes out in frame order (bug 15); past MAX_REFUSED_FRAMES more the socket is closed 1008. A member.left of
// mine that drops a room is followed by {op:"unsubscribed", left:true}, and my own member.joined that subscribes a room
// is preceded by {op:"subscribed", auto:true}, so a client knows exactly when the room stops and starts streaming (R4).
// Room delete (2026-12-02): room.deleted goes to people's sockets in the room once, then every socket drops the room
// with the same {op:"unsubscribed", left:true} (rooms/delete.test.ts).
// Phase 2 A4a (PHASE2-SPEC "A4a. Live", live/agents-live.test.ts, 2026-12-02): agents connect with their key.
//   - The route is agent-flagged, so the upgrade takes the one bearer path in the auth hook (bad-key limiter, HTTPS
//     rule, allowed addresses, as on REST). An agent upgrade with an Origin header is 403 (no browser opens an agent's
//     socket); a fourth open socket for one agent is 429 (A5a's socketsPerAgent, see "A4a meets A5" below).
//   - Conn.rooms maps each room to the grant read at subscribe time {scope, joinedAt, post, muted}. An agent socket gets
//     listed event types only (default deny: AGENT_ROOM_EVENTS, AGENT_MEMBER_EVENTS): message.* and reaction.* only
//     when core/access.ts isVisible (visibleSql's twin) says the event's meta shows it, with a hidden parent's replyTo
//     dropped and agentMentions cut by agentMentionsFor (UPLOADS-SPEC F1d, 2026-12-03: and `attachments` cut to
//     the stub `{id, kind, size, name, width, height, alt}` per ready file, rule 9; file.* events are not listed until F3); member.* under every scope; typing except under `mentions`;
//     notification.created addressed to it. Its own member.joined never subscribes it (people only).
//   - It sends typing only with `post` and unmuted (assertCan). agent.access closes its sockets at once (no event is
//     sent after the access change reaches the hub): 4401 key or status, 4403 permissions or membership.
//   - More than AGENT_OPS_MAX frames in AGENT_OPS_WINDOW_MS closes an agent socket 4429. Any socket, person or agent,
//     with more than MAX_BUFFERED_BYTES waiting to be sent is cut off (a reader that stopped reading).
//   - Repair of the A4a review (live/access-races.test.ts): an agent socket re-reads its key once it is in the set
//     (attach's `recheck`), so an access change that published while the upgrade was between its key read and the
//     attach can't leave it open; an agent's own member.updated only ever narrows its grant (narrowed()).
// A4a meets A5 (2026-12-02, live/agents-limits.test.ts): every frame an agent socket sends is one call in ctx.limits'
// 300-a-minute bucket (shared with REST and the upgrade itself); past it the frame is answered "Slow down" with
// retryAfter and the socket stays open. The socket cap is ctx.limits.table.socketsPerAgent. A5b's suspend publishes
// agent.access "status", which closes the agent's sockets 4401. An upgrade that opens is one agent.read summary row
// (livePlugin's `summaries`); frames are not requests and are not counted there.
// Key expiry (2026-12-22, agents/key-expiry.test.ts): an agent socket carries its key's owner-set end (expiresAtMs, as a
// person's carries its session's); from that moment it gets nothing, and it closes 4401 KEY_EXPIRED_CLOSE at its next
// event or frame, or at the next heartbeat sweep if it is quiet.
// Home page (2026-12-02, live/presence.ts, live/presence.test.ts): each trusted socket (a person's at once, an agent's
// once its key re-check passed) counts in Presence until it closes, ends or is cut; Presence's online / offline edges go
// out as the user-scoped "presence" event, only to people's sockets whose person shares an undeleted room with that
// member at that moment (one database read per edge), never to the member and never to an agent socket.
// WHO'S ONLINE repair (2026-12-02, live/heartbeat.test.ts): every HEARTBEAT_MS each socket is pinged and one that hasn't
// answered the previous ping is cut, so a connection whose far end vanished without a close frame (a phone asleep, a
// changed network) stops counting within 2 * HEARTBEAT_MS, then Presence's grace. A tab sent to another address is the
// web's half: it closes its socket on pagehide (a page in Chrome's back/forward cache still answers pings).
// Phase 3 C0a (2026-12-02, core/clock.test.ts): the hub reads the app clock (ctx.now; the constructor's nowMs is a test
// override) for session expiry, the typing throttle and event times; its timer only calls sweep() (the heartbeat, then
// typing entries past the throttle); the typing gate awaits assertCan.
// Phase 3 C0b (2026-12-02, PHASE3-SPEC "C0b" seams, core/seams.test.ts): registerOps(prefix, handler) routes a later
// slice's socket ops (doc., canvas.) on people's sockets, and registerVisibility(prefix, hook) decides what an agent
// socket gets of a Phase 3 room event (card., doc., comment., upvote.) from the meta beside it; without a hook an agent
// gets none of them (default deny, as before).
// Phase 3 D2 (2026-12-03, docs/socket.test.ts): every socket gets a server-stamped id (OpSocket.id, the `socket` that
// doc presence is keyed by), an op handler may end its socket (OpSocket.close: a 9th editor socket closes the oldest
// 4008), and registerOps' onGone hears each person's socket that goes, whichever way, so a doc's holds never outlive it.
// GAMES (TG 37158, 2026-12-04, games/visibility.test.ts): the member channel's EVERY_PERSON key (live/bus.ts) reaches
// every person's sockets, never an agent's: `match.visibility` when a match that can be watched changes visibility.
// Hide reasons (2026-12-05, owner's call TG 36722): a hide's message.edited reaches the sockets of the room's owner and
// mods (people) with the reason the mod gave, read from the meta beside it (withHiddenReason); every other socket gets
// the published event, which holds none (chat/hide-reason.test.ts).
// An arena's rolls (2026-12-05): an agent socket's copy of a line in the site's voice (an `arena.roll`) carries the site
// as its author (chat/agent-copy.ts), as the agent's pages do; its body arrives named (chat/system-lines.ts
// publishSystemLine). People's sockets get the published event (tabletop/arena-lines.test.ts).
// Works when: the websocket tests in chat.test.ts and live/*.test.ts pass. Stale when: a new event type is added (an
// agent never sees it until it is listed here), a new socket op (it is one call like the rest), or several API
// processes run (then the throttle map, socket counts and call counters are per-process).
import type { Socket } from "node:net";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import { and, eq, inArray } from "drizzle-orm";
import {
  SUBSCRIBE_MAX_ROOMS, isRemovedFile, type Actor, type AgentScope, type EventName, type MessageView, type PresenceEvent, type RoomMember,
  type ServerEvent, type SubscribedAck, type TypingEvent, type UnsubscribedAck,
} from "@commons/shared";
import { roomMembers } from "../db/schema.js";
import { agentFileView } from "../files/views.js";
import { NOT_SIGNED_IN, authorOf, canonId, isUuid, keyOf, requireActor, type Ctx, type MemberRow } from "../core/common.js";
import { liveSessionUser } from "../accounts/sessions.js";
import { agentMentionsFor, agentPerms, assertCan, isVisible, scopeOf, type AssertCanMember } from "../core/access.js";
import { writeRawError } from "../core/edge.js";
import { HttpError } from "../errors.js";
import { AGENT_LIMITS, RateLimitError, type AgentLimits } from "../core/limits.js";
import { msOf } from "../core/clock.js";
import { blocksEpoch, dmBlocked } from "../blocks/pair.js";
import type { AuditSummaries } from "../audit/summaries.js";
import { personalize, type ReactionBusData, type ReactionEventData } from "../chat/reactions.js";
import { agentCopy } from "../chat/agent-copy.js";
import { EVERY_PERSON, isMessageMeta, type AgentAccessEvent, type BusEvent, type BusMeta } from "./bus.js";
import { memberOfKey, peopleSharingWith, presenceViews, type Presence } from "./presence.js";
import { friendsAmong } from "../friends/service.js";

/** The hub's path: the only route that may upgrade to a websocket (app.ts refuses an upgrade anywhere else, bug 9). */
export const LIVE_PATH = "/ws";
export const TYPING_THROTTLE_MS = 3000;
/** Frames waiting their turn on one socket. Past this the socket is flooding: extra frames are answered and dropped. */
export const MAX_QUEUED_FRAMES = 64;
/** Refused frames waiting for their turn to be answered (bug 15). Past this as well, the socket is closed (1008). */
export const MAX_REFUSED_FRAMES = 64;
export const TOO_MANY_FRAMES = "Too many frames at once, slow down";
export const SUBSCRIBE_FAILED = "Couldn't check membership just now, try again";
export const TOO_MANY_ROOMS = `At most ${SUBSCRIBE_MAX_ROOMS} rooms per subscribe frame`;
export const ROOM_IDS_ARRAY = "roomIds must be an array";
/** After a session ends: how long a socket gets to answer the close frame before the TCP connection is cut. */
export const CLOSE_GRACE_MS = 1000;
/** WHO'S ONLINE repair: how often every socket is pinged; one that has not answered the previous ping is cut. */
export const HEARTBEAT_MS = 10_000;
/** M22: the close code every open socket gets at a server stop (1001 "going away"; the web client reconnects). */
export const SHUTDOWN_CLOSE = 1001;
export const SHUTDOWN_REASON = "Server restarting";

/**
 * Outside review 2026-12-02, M22: the app's preClose for the websocket server (app.ts). @fastify/websocket's default
 * asks every socket to close and lets the server wait for each answer, which the ws library gives 30 s; a phone asleep
 * held the stop past Docker's grace period, so the audit summaries' last flush and the database close never ran. Here
 * every socket is asked with 1001 and cut after `graceMs` if it hasn't closed, then the websocket server closes.
 */
export async function closeAllSockets(
  wss: { clients: Set<WebSocket>; close: (cb?: (err?: Error) => void) => void }, graceMs = CLOSE_GRACE_MS,
): Promise<void> {
  await Promise.all([...wss.clients].map((ws) => new Promise<void>((resolve) => {
    if (ws.readyState === ws.CLOSED) return resolve();
    const cut = () => { try { ws.terminate(); } catch { /* already gone */ } resolve(); };
    const timer = setTimeout(cut, graceMs);
    ws.once("close", () => { clearTimeout(timer); resolve(); });
    try {
      ws.close(SHUTDOWN_CLOSE, SHUTDOWN_REASON);
    } catch {
      clearTimeout(timer);
      cut();
    }
  })));
  await new Promise<void>((resolve) => wss.close(() => resolve()));
}

// ---------------------------------------------------------------- A4a: agents
// A4a meets A5 (2026-12-02, live/agents-limits.test.ts): the open-socket cap is A5a's number
// (ctx.limits.table.socketsPerAgent; A5a registered a number, not a counter, so the hub counts its own sockets against
// it) and every frame an agent socket sends is one ctx.limits.call(agentId), the same 300-a-minute bucket as REST. The
// flood rule (AGENT_OPS_MAX in AGENT_OPS_WINDOW_MS) and the 1 MiB rule stay here: they protect the process, not a quota.

/** Close code: the agent's key or status changed (rotated, revoked, addresses changed, suspended). Reconnect re-auths. */
export const AGENT_KEY_CLOSE = 4401;
/**
 * Key expiry (2026-12-22): the 4401 reason when the key a socket was opened with reaches its owner-set end. The socket
 * gets nothing from that moment (alive() checks it before every delivery and frame) and the heartbeat sweep closes a
 * quiet one; reconnecting with that key is the upgrade's 401 saying the same.
 */
export const KEY_EXPIRED_CLOSE = "Agent key expired: only its owner can make a new one";
/** Close code: the agent's permissions or membership changed. Reconnect and subscribe again under the new rules. */
export const AGENT_ACCESS_CLOSE = 4403;
/** Run 3 (UX 32): the 4403 reason, e.g. "Agent access changed (permissions, room <id>): reconnect and subscribe again". */
export const agentAccessClose = (reason: string, roomId?: string) =>
  `Agent access changed (${reason}${roomId ? `, room ${roomId}` : ""}): reconnect and subscribe again`;
/** Close code: the key re-check after attach couldn't run (a database error). Nothing is known; reconnect. */
export const RECHECK_FAILED_CLOSE = 1011;
/** Close code: an agent socket sent more than AGENT_OPS_MAX frames in AGENT_OPS_WINDOW_MS (or one socket too many raced in). */
export const AGENT_FLOOD_CLOSE = 4429;
/** Frames one agent socket may send in AGENT_OPS_WINDOW_MS; one more closes it 4429. */
export const AGENT_OPS_MAX = 20;
export const AGENT_OPS_WINDOW_MS = 10_000;
/** Test crew run 3 (UX 39): the 4429 reason names the limit (it said only "Too many frames"). */
export const FLOOD_REASON = `More than ${AGENT_OPS_MAX} frames in ${AGENT_OPS_WINDOW_MS / 1000} s; reconnect and send fewer`;
/** Test crew run 3 (UX 40): a typing frame names one room as roomId. */
export const TYPING_NEEDS_ROOM = "typing needs roomId: one room id";
/** Bytes waiting to go out on one socket, any socket. Past this the reader has stopped reading: the socket is cut off. */
export const MAX_BUFFERED_BYTES = 1024 * 1024;
export const AGENT_ORIGIN_REFUSED = "Agents connect without an Origin header";
/** The upgrade's 429 past the cap (PHASE2-SPEC rate limits: "Open waits / sockets per agent 2 / 3"). */
export const tooManySockets = (max: number) => `At most ${max} open socket${max === 1 ? "" : "s"} per agent`;

// ---------------------------------------------------------------- H3: people and the process
// Outside review 2026-12-02, H3 (live/person-limits.test.ts): the socket cap and frame budget above were agents' only.
// One person could open any number of sockets and stream subscribe frames (each a membership query of up to 200 rooms)
// on all of them at once, enough to hold the database pool and starve the API. Each limit is a LiveLimits field so a
// test can shrink it (LiveHub's `limits`, buildApp's liveLimits).

/** Open sockets one person may hold on this process: tabs and devices, generously. The newest past it is closed. */
export const SOCKETS_PER_PERSON = 12;
/** Open sockets of anyone, people and agents, on this process. The newest past it is closed HUB_FULL_CLOSE. */
export const MAX_SOCKETS = 2000;
/**
 * Frames one person may send in PERSON_FRAMES_WINDOW_MS, summed over all their sockets; the socket that sends one more
 * is ended PERSON_LIMIT_CLOSE. Measured from apps/web/src/api/client.ts LiveSocket (2026-12-02): it sends subscribe /
 * unsubscribe in chunks of SUBSCRIBE_MAX_ROOMS (on open, and on a room click the room list is unsubscribed and
 * subscribed again, plus the room's own and its agent lines': 2 * ceil(rooms / 200) + 4 frames, 14 in 1000 rooms) and
 * typing at most once per 3 s per tab (Composer); pings are the hub's, and pongs are control frames, never counted.
 * 3 clicks a second for the whole window in 1000 rooms is 420; 12 tabs reconnecting at once there is 60 more.
 */
export const PERSON_FRAMES_MAX = 1200;
export const PERSON_FRAMES_WINDOW_MS = 10_000;
/** Close code: a person's socket past SOCKETS_PER_PERSON, or past their frame budget (agents' 4429 too: "too many"). */
export const PERSON_LIMIT_CLOSE = 4429;
/** Close code: the process holds MAX_SOCKETS (1013 is the standard "try again later"). */
export const HUB_FULL_CLOSE = 1013;
export const HUB_FULL = "Too many connections right now, try again later";
export const PERSON_FLOOD = "Too many frames, slow down";
export const tooManyPersonSockets = (max: number) => `At most ${max} open socket${max === 1 ? "" : "s"} per person`;
export interface LiveLimits { socketsPerPerson: number; maxSockets: number; personFramesMax: number; personFramesWindowMs: number }
export const LIVE_LIMITS: LiveLimits = {
  socketsPerPerson: SOCKETS_PER_PERSON, maxSockets: MAX_SOCKETS, personFramesMax: PERSON_FRAMES_MAX, personFramesWindowMs: PERSON_FRAMES_WINDOW_MS,
};

/**
 * Room events an agent socket may get, by type (default deny: an event type not listed never reaches an agent, so a
 * future one stays hidden until someone lists it here and decides its rule in agentView).
 */
export const AGENT_ROOM_EVENTS: ReadonlySet<EventName> = new Set<EventName>([
  "message.created", "message.edited", "message.deleted", "reaction.added", "reaction.removed",
  "member.joined", "member.left", "member.updated", "typing",
]);
/** Member-channel events an agent socket may get (addressed to it). */
export const AGENT_MEMBER_EVENTS: ReadonlySet<EventName> = new Set<EventName>(["notification.created"]);

// ---------------------------------------------------------------- PHASE3-SPEC C0b: the seams later slices register into

/** A frame a registered op handler gets: a JSON object with a string `op`. */
export type OpFrame = Record<string, unknown> & { op: string };
/** What an op handler may do with the socket that sent the frame (a person's). */
export interface OpSocket {
  /** PHASE3-SPEC D2: this socket's id on this process, stamped by the server (never sent by a client). */
  id: string;
  actor: Actor;
  /** "user:<id>". */
  key: string;
  /** Does this socket hold the room (subscribed, and still a member as far as the hub knows)? */
  subscribed(roomId: string): boolean;
  send(msg: unknown): void;
  /** D2: end this socket with a code and why (as the hub ends one: stop now, close, cut after CLOSE_GRACE_MS). */
  close(code: number, reason: string): void;
}
export type OpHandler = (socket: OpSocket, frame: OpFrame) => void | Promise<void>;
/** D2: told once when a socket that may have sent the prefix's ops is gone (closed, ended, cut), by its id. */
export type OpGoneHandler = (socketId: string) => void;
/** Who an agent socket is in a room, for a visibility hook (the shape core/access.ts isUnitVisible takes). */
export interface AgentViewer { memberType: "agent"; memberId: string; permissions: { scope: AgentScope }; joinedAt: Date }
export type VisibilityHook = (ev: ServerEvent, meta: BusMeta | undefined, viewer: AgentViewer) => ServerEvent | null;
const OP_PREFIX = /^[a-z][a-z0-9_]*\.$/;
/** Phase 1-2's events: their agent rules live in agentView, and no hook may take them over. */
const PHASE12_EVENTS: readonly string[] = [...AGENT_ROOM_EVENTS, ...AGENT_MEMBER_EVENTS, "room.deleted", "room.updated", "presence"];

/** What a socket holds for one room: read once at subscribe time, updated by its own member.updated. */
export interface RoomGrant { scope: AgentScope; joinedAt: Date; post: boolean; muted: boolean }
/** People see everything in their rooms; their grant is never read for visibility (isVisible is true for people). */
const PERSON_GRANT: RoomGrant = { scope: "full", joinedAt: new Date(0), post: true, muted: false };
/** An agent row missing its joined_at (never in practice) sees nothing posted, ever. */
const NEVER = new Date(8.64e15);

type MembershipRow = { roomId: string; permissions?: unknown; joinedAt?: Date };

const SCOPE_RANK: Record<AgentScope, number> = { mentions: 0, since_join: 1, full: 2 };

/** A grant narrowed by what a member.updated says (never widened): the stricter scope, post only if both, muted if either. */
export function narrowed(g: RoomGrant, a: { scope?: unknown; post?: unknown; muted?: unknown }): RoomGrant {
  const scope = scopeOf(a.scope);
  return {
    ...g,
    scope: SCOPE_RANK[scope] < SCOPE_RANK[g.scope] ? scope : g.scope,
    post: g.post && a.post === true,
    muted: g.muted || a.muted === true,
  };
}

function grantOf(actor: Actor, row: MembershipRow): RoomGrant {
  if (actor.type !== "agent") return PERSON_GRANT;
  const p = agentPerms({ permissions: row.permissions as MemberRow["permissions"] });
  return { scope: p.scope, joinedAt: row.joinedAt ?? NEVER, post: p.post, muted: p.muted };
}

interface Conn {
  /** PHASE3-SPEC D2: the socket's server-stamped id (OpSocket.id). */
  id: string;
  /** D2: set once the registered ops' onGone handlers were told this socket is gone. */
  goneTold?: boolean;
  socket: WebSocket; actor: Actor; key: string; rooms: Map<string, RoomGrant>;
  /**
   * The session that opened this socket (absent only in tests that attach without one), and when the socket ends: the
   * session's expiry, or (key expiry, 2026-12-22) the end of the agent key it was opened with. Absent = no end.
   */
  sessionId?: string; expiresAtMs?: number;
  /** Bug 12: this socket's frames, chained so each one finishes before the next starts. */
  queue: Promise<void>; queued: number;
  /** Bug 15: frames past MAX_QUEUED_FRAMES, waiting on the same chain to be refused at their turn. */
  refusing: number;
  /** Bug 19: set when the session ended. From then on nothing this socket sends is acted on. */
  ended: boolean;
  /**
   * While a subscribe's membership query is in flight: rooms this member left meanwhile (and hasn't rejoined). The
   * query may have read the row before the leave, so its answer must not subscribe them (live/leave-race.test.ts).
   */
  leftDuringSubscribe?: Set<string>;
  /** A4a: when an agent socket's recent frames arrived (at most AGENT_OPS_MAX + 1 kept). */
  ops?: number[];
  /** A4a repair: the key is being re-read after attach. Nothing is sent to the socket and its frames wait meanwhile. */
  checking?: boolean;
  /** Home page: this socket is counted in Presence (once, from when it is trusted until it is gone). */
  counted?: boolean;
  /** WHO'S ONLINE repair: the hub pinged this socket and no pong has come back yet. */
  awaitingPong?: boolean;
  /**
   * MC-A1 (MOD-CONTROLS-SPEC section 5): the typing gate's last answer per room and when it was read (app clock, ms).
   * The database is asked at most once per TYPING_THROTTLE_MS per socket and room; frames in between reuse it.
   */
  typingChecks?: Map<string, { at: number; refusal: string | null | typeof TYPING_GONE }>;
}

/** MC-A1: the typing gate found no member row (a removal whose member.left never reached this socket). */
const TYPING_GONE = Symbol("typing: no member row");

/**
 * Close code for "your session ended": logout or expiry. The web client stops retrying on it, re-checks GET /me once
 * and resumes (session only slid) or signs out (apps/web LiveSocket + api/session.ts). Keep the two in step.
 */
export const SESSION_ENDED_CLOSE = 4001;

export class LiveHub {
  private conns = new Set<Conn>();
  private lastTyping = new Map<string, number>();
  private unsubscribeBus: () => void;
  private unsubscribeMembers: () => void;
  private unsubscribeSessions: () => void;
  private unsubscribeAgentAccess: () => void;
  private unsubscribePresence: () => void;
  /** Home page: presence events go out one at a time, in the order the edges happened. */
  private presenceChain: Promise<void> = Promise.resolve();
  /** WHO'S ONLINE repair: the heartbeat's timer; it only calls sweep() (PHASE3-SPEC C0a: timers only call sweep). */
  private heartbeat?: ReturnType<typeof setInterval>;
  /** H3 (outside review 2026-12-02): the socket caps and people's frame budget (LIVE_LIMITS unless a test shrinks them). */
  private limits: LiveLimits;
  /**
   * H3: each person's frames in the current PERSON_FRAMES_WINDOW_MS window (fixed windows, by member key). The window
   * reads nowMs, the same clock as the agent ops window (the app clock since the Phase 3 merge).
   */
  private personFrames = new Map<string, { start: number; n: number }>();
  /** PHASE3-SPEC C0b: socket ops a later slice registered, by prefix ("doc.", "canvas."). People's sockets only. */
  private ops = new Map<string, { handler: OpHandler; agentError: string; onGone?: OpGoneHandler }>();
  /** D2: the next socket id (a counter with a per-hub random prefix, so ids from two processes never collide). */
  private nextSocket = 0;
  private readonly socketPrefix = Math.random().toString(36).slice(2, 8);
  /** PHASE3-SPEC C0b: per-event-prefix visibility hooks for agent sockets ("card.", "doc.", "comment.", ...). */
  private visibility = new Map<string, VisibilityHook>();

  /**
   * PHASE3-SPEC C0b: frames whose `op` starts with `prefix` (a lowercase word and a dot) go to `handler`, at their turn
   * in the socket's frame order, on people's sockets; an agent socket's such frame is answered
   * {op:"error", error: agentError} (default "Unknown op"). One handler a prefix; the built-in ops (subscribe,
   * unsubscribe, typing) have no dot, so no prefix can take them. Returns the unregister function. A handler that
   * throws is answered "Internal error", like any frame. D2: `onGone` hears every person's socket that goes (closed,
   * ended by logout or expiry, cut, refused for a cap, or the hub closing), once, by its id.
   */
  registerOps(prefix: string, handler: OpHandler, opts: { agentError?: string; onGone?: OpGoneHandler } = {}): () => void {
    if (!OP_PREFIX.test(prefix)) throw new Error(`registerOps: a prefix is a lowercase word and a dot, not ${prefix}`);
    if (this.ops.has(prefix)) throw new Error(`registerOps: ${prefix} is registered already`);
    const entry = { handler, agentError: opts.agentError ?? "Unknown op", ...(opts.onGone ? { onGone: opts.onGone } : {}) };
    this.ops.set(prefix, entry);
    return () => {
      if (this.ops.get(prefix) === entry) this.ops.delete(prefix);
    };
  }

  /**
   * PHASE3-SPEC C0b: an agent socket gets a room event whose name starts with `prefix` only as `hook` says: the event
   * to send (it may trim it), or null. The hook gets the meta published beside the event (a unit's
   * UnitVisibilityMeta: core/access.ts isUnitVisible) and the agent's grant in the room. Phase 1-2's events keep their
   * own rules (a prefix any of them starts with is refused). Without a hook an agent never gets the event (default
   * deny); people's sockets get every room event as before. Returns the unregister function.
   */
  registerVisibility(prefix: string, hook: VisibilityHook): () => void {
    if (!OP_PREFIX.test(prefix)) throw new Error(`registerVisibility: a prefix is a lowercase word and a dot, not ${prefix}`);
    if (PHASE12_EVENTS.some((e) => e.startsWith(prefix))) throw new Error(`registerVisibility: ${prefix} names Phase 1-2 events`);
    if (this.visibility.has(prefix)) throw new Error(`registerVisibility: ${prefix} is registered already`);
    this.visibility.set(prefix, hook);
    return () => {
      if (this.visibility.get(prefix) === hook) this.visibility.delete(prefix);
    };
  }

  private visibilityHookFor(event: string): VisibilityHook | undefined {
    for (const [prefix, hook] of this.visibility) if (event.startsWith(prefix)) return hook;
    return undefined;
  }

  constructor(
    private ctx: Ctx,
    /** PHASE3-SPEC C0a: the app clock (ctx.now) unless a test hands one in; read for session expiry and the throttles. */
    private nowMs: () => number = () => msOf(ctx),
    private presence?: Presence,
    heartbeatMs = HEARTBEAT_MS,
    limits: Partial<LiveLimits> = {},
  ) {
    this.limits = { ...LIVE_LIMITS, ...limits };
    this.unsubscribeBus = ctx.bus.subscribe((ev, meta) => this.deliver(ev, meta));
    this.unsubscribeMembers = ctx.bus.subscribeMembers((key, ev) => this.deliverToMember(key, ev));
    this.unsubscribeSessions = ctx.bus.subscribeSessionEnded((sessionId) => this.dropSession(sessionId));
    this.unsubscribeAgentAccess = ctx.bus.subscribeAgentAccess((ev) => this.dropAgent(ev));
    this.unsubscribePresence = presence?.onChange((key, online) => {
      this.presenceChain = this.presenceChain.then(() => this.announcePresence(key, online)).catch(() => undefined);
    }) ?? (() => undefined);
    if (heartbeatMs > 0) {
      this.heartbeat = setInterval(() => this.sweep(), heartbeatMs);
      this.heartbeat.unref?.();
    }
  }

  /**
   * WHO'S ONLINE repair (2026-12-02, live/heartbeat.test.ts): the hub learned that a socket was gone only from its close
   * event, and a connection whose far end vanished with no close frame and no FIN (a phone that slept, a network that
   * changed, a client that crashed) never gives one, so its person stayed online for good. Every
   * HEARTBEAT_MS each socket is pinged (browsers and the ws library answer by themselves); one still owing the previous
   * ping's pong is cut, which uncounts it, and Presence's grace follows: offline within 2 * HEARTBEAT_MS + the grace.
   */
  /**
   * PHASE3-SPEC C0a: the hub's timed upkeep, the one thing its timer calls (tests call it by hand instead of waiting):
   * the heartbeat below, then typing-throttle entries past TYPING_THROTTLE_MS on the app clock (they no longer throttle
   * anything) are dropped, so the map holds only live ones.
   */
  sweep() {
    this.beat();
    this.pruneTyping(this.nowMs());
  }

  private beat() {
    for (const conn of this.conns) {
      if (conn.ended) continue;
      // Key expiry (2026-12-22): an agent socket whose key has run out ends here, so a quiet one closes within a beat.
      // (A person's expired session still ends at its next event or frame, as before.)
      if (conn.actor.type === "agent" && this.pastEnd(conn)) {
        this.endExpired(conn);
        continue;
      }
      if (conn.awaitingPong) {
        this.cut(conn);
        continue;
      }
      conn.awaitingPong = true;
      try {
        conn.socket.ping();
      } catch {
        /* closing: its close event removes it */
      }
    }
  }

  /** Home page: count a trusted socket in Presence (people at once, an agent after its key re-check). */
  private count(conn: Conn) {
    // Outside review 2026-12-02, H6: a socket already closing is never counted (its close event may be the next thing).
    if (conn.counted || conn.ended || conn.socket.readyState !== conn.socket.OPEN || !this.presence) return;
    conn.counted = true;
    this.presence.socketOpened(conn.key);
  }

  private uncount(conn: Conn) {
    if (!conn.counted) return;
    conn.counted = false;
    this.presence?.socketClosed(conn.key);
  }

  /**
   * Home page (live/presence.ts): `key` went online or offline. The event goes to the people with a socket here who
   * share an undeleted room with that member now (read from the database at this moment, so a leave or a delete stops
   * it), never to the member themselves and never to an agent socket. One user-scoped event: roomId "".
   */
  private async announcePresence(key: string, online: boolean) {
    const listening = new Set<string>();
    for (const c of this.conns) if (c.actor.type === "user" && c.key !== key && !c.ended) listening.add(c.actor.id);
    if (!listening.size) return;
    const member = memberOfKey(key);
    const sharers = await peopleSharingWith(this.ctx.db, member, [...listening]);
    // FRIENDS (2026-12-06): a friend hears it too, room or no room (read now: an unfriend or a block stops it at once).
    const friends = await friendsAmong(this.ctx.db, member, [...listening].filter((id) => !(member.type === "user" && id === member.id)));
    if (!sharers.size && !friends.size) return;
    const [view] = await presenceViews(this.ctx.db, [member]);
    if (!view) return;
    const at = new Date(this.nowMs()).toISOString();
    for (const c of this.conns) {
      if (c.actor.type !== "user" || c.checking || !this.alive(c)) continue;
      const room = sharers.has(c.actor.id);
      const friend = friends.has(c.actor.id);
      if (!room && !friend) continue;
      const ev: ServerEvent<PresenceEvent> = { event: "presence", roomId: "", data: { member: view, online, room, friend }, at };
      this.send(c, ev);
    }
  }

  get connectionCount() {
    return this.conns.size;
  }

  /** A4a: this agent's open sockets on this process (the upgrade refuses one past socketCap). */
  agentSockets(agentId: string): number {
    const key = keyOf({ type: "agent", id: agentId });
    let n = 0;
    for (const c of this.conns) if (c.key === key && !c.ended) n++;
    return n;
  }

  /** H3 (outside review 2026-12-02): this person's open sockets on this process (attach refuses one past the cap). */
  personSockets(userId: string): number {
    const key = keyOf({ type: "user", id: userId });
    let n = 0;
    for (const c of this.conns) if (c.key === key && !c.ended) n++;
    return n;
  }

  /**
   * A4a meets A5: open sockets per agent, from A5a's table (ctx.limits.table.socketsPerAgent, 3 by default): the one
   * number. A hub built by hand with no limits (some hub-level tests) uses the table's default.
   */
  get socketCap(): number {
    return (this.ctx.limits as AgentLimits | undefined)?.table.socketsPerAgent ?? AGENT_LIMITS.socketsPerAgent;
  }

  /**
   * A4a meets A5: one frame from an agent socket is one call (PHASE2-SPEC rate limits: "a socket op is one"), in the
   * same bucket the auth hook counts REST requests and upgrades in. Returns the refusal when the bucket is full (nothing
   * counted then, as on REST); people are never counted. A hub with no limits counts nothing.
   */
  private overCalls(conn: Conn): RateLimitError | null {
    const limits = this.ctx.limits as AgentLimits | undefined;
    if (conn.actor.type !== "agent" || !limits) return null;
    try {
      limits.call(conn.actor.id);
      return null;
    } catch (e) {
      if (e instanceof RateLimitError) return e;
      throw e;
    }
  }

  /**
   * `recheck` (A4a repair, agents): re-reads what the upgrade was authenticated with (the auth hook's req.reauth: key,
   * status, allowed addresses) once the socket is in the set. The upgrade read the key before this socket was here, so
   * a rotate, revoke, address change or suspension that committed and published agent.access in between found nothing
   * to close, and nothing ever would (agent sockets have no expiry). Checked after the add, a change committed before
   * the re-read fails it (closed 4401), and one committed after it publishes after the attach (dropAgent closes it).
   * Until the check passes the socket's frames wait in its queue and nothing is sent to it.
   * People (2026-12-04): a person's socket opened with a session gets the same re-check, built here: the session is read
   * again (accounts/sessions.ts liveSessionUser) once the socket is in the set. A logout that committed and published
   * session.ended while the upgrade was between its session read and this attach found no socket to drop, and alive()
   * only knows the expiry (30 days, sliding), so the socket stayed open and kept getting room events. A logout committed
   * before the re-read fails it (closed SESSION_ENDED_CLOSE, as a logout closes any socket); one committed after it
   * publishes after the attach, and dropSession closes it (live/attach-after-logout.test.ts).
   * Answers once the socket is trusted: at once when there is nothing to re-check, else when the re-check has settled
   * (passed, or the socket closed). The route doesn't wait on it; tests do.
   */
  attach(
    socket: WebSocket, actor: Actor, session?: { id: string; expiresAt: Date }, recheck?: () => Promise<void>,
    /** Key expiry (2026-12-22): an agent socket's key end (req.agentKeyExpiresAt); the socket closes 4401 at it. */
    keyExpiresAt?: Date | null,
  ): Promise<void> {
    if (actor.type === "agent" && this.agentSockets(actor.id) >= this.socketCap) {
      // Two upgrades raced past the 429 check in the route: the later one is closed at once, never attached.
      try { socket.close(AGENT_FLOOD_CLOSE, tooManySockets(this.socketCap)); } catch { /* already closing */ }
      return Promise.resolve();
    }
    // H3 (outside review 2026-12-02): the newest socket past a cap is refused with a code and why; open ones stay.
    if (this.conns.size >= this.limits.maxSockets) {
      this.refuseSocket(socket, HUB_FULL_CLOSE, HUB_FULL);
      return Promise.resolve();
    }
    if (actor.type === "user" && this.personSockets(actor.id) >= this.limits.socketsPerPerson) {
      this.refuseSocket(socket, PERSON_LIMIT_CLOSE, tooManyPersonSockets(this.limits.socketsPerPerson));
      return Promise.resolve();
    }
    const conn: Conn = {
      id: `${this.socketPrefix}${(++this.nextSocket).toString(36)}`,
      socket, actor, key: keyOf(actor), rooms: new Map(), queue: Promise.resolve(), queued: 0, refusing: 0, ended: false,
      ...(session ? { sessionId: session.id, expiresAtMs: session.expiresAt.getTime() } : {}),
      ...(actor.type === "agent" && keyExpiresAt ? { expiresAtMs: keyExpiresAt.getTime() } : {}),
    };
    // A person's session is read again after the add, as an agent's key is (see above).
    const check = recheck ?? (actor.type === "user" && session ? () => this.sessionStillLive(actor.id, session.id) : undefined);
    this.conns.add(conn);
    if (!check) this.count(conn); // Home page: online from now (a socket with a re-check once it passed)
    if (check) {
      conn.checking = true;
      conn.queue = check().then(
        () => { conn.checking = false; this.count(conn); },
        (e: unknown) => {
          const refused = e instanceof HttpError && (e.status === 401 || e.status === 403);
          if (conn.actor.type === "user") {
            // 401: the session is gone (logged out, expired): the close every ended session gets. Else nothing is known.
            if (refused) this.end(conn);
            else this.end(conn, RECHECK_FAILED_CLOSE, "Couldn't check the session, reconnect");
            return;
          }
          // 401 (key gone, wrong address) or 403 (suspended): what the upgrade itself would answer now.
          if (refused) this.end(conn, AGENT_KEY_CLOSE, "Agent key or status changed");
          else this.end(conn, RECHECK_FAILED_CLOSE, "Couldn't check the agent key, reconnect");
        },
      );
    }
    const trusted = conn.queue; // the re-check (never rejects: both outcomes are handled above), or nothing to wait for
    socket.on("message", (raw) => {
      if (!this.alive(conn)) return;
      if (conn.actor.type === "agent" && this.flooding(conn)) {
        this.end(conn, AGENT_FLOOD_CLOSE, FLOOD_REASON); // run 3 (UX 39): the number and the window
        return;
      }
      // H3 (outside review 2026-12-02): a person's frames over all their sockets; past the budget this socket ends.
      if (conn.actor.type === "user" && this.overBudget(conn)) {
        this.end(conn, PERSON_LIMIT_CLOSE, PERSON_FLOOD);
        return;
      }
      const text = raw.toString();
      // A4a meets A5: counted when it arrives (as REST counts in the hook), answered at its turn so the refusal can't
      // overtake the answers of the frames before it (bug 15). The socket stays open; the flood rule above still closes.
      const limited = this.overCalls(conn);
      if (limited) {
        conn.queue = conn.queue.then(() => {
          if (this.alive(conn)) this.refuseForCalls(conn, text, limited);
        });
        return;
      }
      if (conn.queued >= MAX_QUEUED_FRAMES) {
        // Bug 15: refused at its turn, not now, so its answer can't overtake the answers of the frames before it.
        if (conn.refusing >= MAX_REFUSED_FRAMES) {
          // Outside review 2026-12-02, H3: end(), not a raw close: the queued frames stop now and a client that ignores
          // the close frame is cut after CLOSE_GRACE_MS (the ws library alone waits 30 s).
          this.end(conn, 1008, TOO_MANY_FRAMES);
          return;
        }
        conn.refusing++;
        conn.queue = conn.queue.then(() => {
          conn.refusing--;
          if (this.alive(conn)) this.refuse(conn, text);
        });
        return;
      }
      conn.queued++;
      // In order: a subscribe waiting on its membership query is never overtaken by the unsubscribe or typing
      // sent after it. The liveness check runs again at the frame's turn: a logout in between drops it.
      conn.queue = conn.queue.then(async () => {
        try {
          if (this.alive(conn)) await this.onMessage(conn, text);
        } catch {
          this.send(conn, { op: "error", error: "Internal error" }); // never a subscribe: onMessage answers those itself
        } finally {
          conn.queued--;
        }
      });
    });
    socket.on("pong", () => { conn.awaitingPong = false; });
    // Outside review 2026-12-02, H6: a socket that closes on its own is done exactly as end() and cut() leave one (ended,
    // no rooms), or a key re-check still in flight would count it in Presence after this ran (online until restart).
    socket.on("close", () => { conn.ended = true; conn.rooms.clear(); this.conns.delete(conn); this.uncount(conn); this.gone(conn); });
    socket.on("error", () => { conn.ended = true; conn.rooms.clear(); this.conns.delete(conn); this.uncount(conn); this.gone(conn); });
    return trusted;
  }

  /**
   * A person's re-check after attach: their session is still there and unexpired on the app clock, and still theirs.
   * 401 (NOT_SIGNED_IN, what the upgrade itself would answer now) when not; a database error passes through.
   */
  private async sessionStillLive(userId: string, sessionId: string): Promise<void> {
    const user = await liveSessionUser(this.ctx.db, sessionId, new Date(this.nowMs()));
    if (!user || user.id !== userId) throw new HttpError(401, NOT_SIGNED_IN);
  }

  /** D2: tell every registered op prefix's onGone, once, that this socket is gone (its docs close, its holds go). */
  private gone(conn: Conn) {
    if (conn.goneTold || conn.actor.type !== "user") return;
    conn.goneTold = true;
    for (const entry of this.ops.values()) {
      try {
        entry.onGone?.(conn.id);
      } catch {
        /* a lane's cleanup must not stop the others' or the hub's */
      }
    }
  }

  close() {
    clearInterval(this.heartbeat);
    this.unsubscribeBus();
    this.unsubscribeMembers();
    this.unsubscribeSessions();
    this.unsubscribeAgentAccess();
    this.unsubscribePresence();
    for (const conn of this.conns) {
      this.uncount(conn);
      this.gone(conn);
    }
    this.conns.clear();
  }

  /** Logout: close every socket that session opened (on this process; the bus brings it to the others). */
  dropSession(sessionId: string) {
    for (const conn of this.conns) if (conn.sessionId === sessionId) this.end(conn);
  }

  /**
   * A4a: an agent's access changed (live/bus.ts agent.access). Every socket it has open stops at once and is asked to
   * close: 4401 when its key or status changed, 4403 when its permissions or membership did. It reconnects and
   * subscribes again, meeting the new rules on the upgrade and in the membership read.
   */
  dropAgent({ agentId, reason, roomId }: AgentAccessEvent) {
    const key = keyOf({ type: "agent", id: agentId });
    const code = reason === "key" || reason === "status" ? AGENT_KEY_CLOSE : AGENT_ACCESS_CLOSE;
    // Test crew run 3 (UX 32): the reason names the room (when one room changed) and the next step. Under the 123 bytes
    // a close reason may hold.
    const why = code === AGENT_KEY_CLOSE ? "Agent key or status changed" : agentAccessClose(reason, roomId);
    for (const conn of this.conns) if (conn.key === key) this.end(conn, code, why);
  }

  /** False (and the socket closed) once the session ended or its expiry has passed. */
  private alive(conn: Conn): boolean {
    if (conn.ended) return false;
    // Outside review 2026-12-02, H6: closing (its close event not run yet) is not alive either: queued frames must not
    // run their database work for a socket nobody will read.
    if (conn.socket.readyState !== conn.socket.OPEN) return false;
    if (!this.pastEnd(conn)) return true;
    this.endExpired(conn);
    return false;
  }

  private pastEnd(conn: Conn): boolean {
    return conn.expiresAtMs !== undefined && this.nowMs() >= conn.expiresAtMs;
  }

  /** The session's close, or (key expiry, 2026-12-22) for an agent socket 4401 with KEY_EXPIRED_CLOSE. */
  private endExpired(conn: Conn) {
    if (conn.actor.type === "agent") this.end(conn, AGENT_KEY_CLOSE, KEY_EXPIRED_CLOSE);
    else this.end(conn);
  }

  /** A4a: one more frame from an agent socket; true when that is more than AGENT_OPS_MAX in AGENT_OPS_WINDOW_MS. */
  private flooding(conn: Conn): boolean {
    const t = this.nowMs();
    const ops = (conn.ops ?? []).filter((at) => t - at < AGENT_OPS_WINDOW_MS);
    ops.push(t);
    conn.ops = ops;
    return ops.length > AGENT_OPS_MAX;
  }

  /** H3 (outside review 2026-12-02): one more frame from this person; true when that is past their budget. */
  private overBudget(conn: Conn): boolean {
    const t = this.nowMs();
    let w = this.personFrames.get(conn.key);
    if (!w || t - w.start >= this.limits.personFramesWindowMs) {
      w = { start: t, n: 0 };
      this.personFrames.set(conn.key, w);
      if (this.personFrames.size > 10_000) {
        for (const [k, v] of this.personFrames) if (t - v.start >= this.limits.personFramesWindowMs) this.personFrames.delete(k);
      }
    }
    return ++w.n > this.limits.personFramesMax;
  }

  /**
   * H3 (outside review 2026-12-02): a socket refused at attach (never in the set, never counted), closed with why and
   * cut after CLOSE_GRACE_MS like end(), so a client that ignores the close can't keep sockets the caps don't see.
   */
  private refuseSocket(socket: WebSocket, code: number, reason: string) {
    try { socket.close(code, reason); } catch { /* already closing */ }
    const cut = setTimeout(() => {
      if (socket.readyState !== socket.CLOSED) {
        try { socket.terminate(); } catch { /* already gone */ }
      }
    }, CLOSE_GRACE_MS);
    cut.unref?.();
  }

  /**
   * The socket is done (session over, access changed, flooding): stop acting on it now (not when the close handshake
   * finishes), ask it to close, and cut the connection if it hasn't closed within CLOSE_GRACE_MS (a client may ignore
   * the close frame; the ws library alone would wait 30 s).
   */
  private end(conn: Conn, code = SESSION_ENDED_CLOSE, reason = "Session ended") {
    if (conn.ended) return;
    conn.ended = true;
    conn.rooms.clear();
    this.conns.delete(conn);
    this.uncount(conn);
    this.gone(conn);
    const { socket } = conn;
    try {
      socket.close(code, reason);
    } catch {
      /* already closing */
    }
    const cut = setTimeout(() => {
      if (socket.readyState !== socket.CLOSED) {
        try {
          socket.terminate();
        } catch {
          /* already gone */
        }
      }
    }, CLOSE_GRACE_MS);
    cut.unref?.();
  }

  /**
   * A4a: more than MAX_BUFFERED_BYTES waiting to go out. A close frame would wait behind the same buffer, so the
   * connection is cut at once; the client sees an abnormal close and reconnects (catching up from REST).
   */
  private cut(conn: Conn) {
    conn.ended = true;
    conn.rooms.clear();
    this.conns.delete(conn);
    this.uncount(conn);
    this.gone(conn);
    try {
      conn.socket.terminate();
    } catch {
      /* already gone */
    }
  }

  /**
   * A frame that came while MAX_QUEUED_FRAMES were waiting, answered at its turn and not acted on. A subscribe still
   * gets its one `subscribed`, every room in `refused` and `retry` (R2: the client counts it off and asks again later).
   */
  private refuse(conn: Conn, raw: string) {
    let msg: { op?: unknown; roomIds?: unknown } | undefined;
    try {
      msg = JSON.parse(raw);
    } catch { /* answered below */ }
    if (msg && typeof msg === "object" && msg.op === "subscribe") {
      const ids = Array.isArray(msg.roomIds) ? this.idsOf(msg.roomIds) : [];
      return this.send(conn, { op: "subscribed", roomIds: [], refused: ids, ...(ids.length ? { retry: ids } : {}), error: TOO_MANY_FRAMES } satisfies SubscribedAck);
    }
    this.send(conn, { op: "error", error: TOO_MANY_FRAMES });
  }

  /**
   * A4a meets A5: an agent frame past its calls, not acted on. REST's 429 wording and retryAfter: `{op:"error", error:
   * "Slow down", retryAfter}`; a subscribe still gets its one `subscribed` (R2), every room refused and in `retry`.
   */
  private refuseForCalls(conn: Conn, raw: string, err: RateLimitError) {
    let msg: { op?: unknown; roomIds?: unknown } | undefined;
    try {
      msg = JSON.parse(raw);
    } catch { /* answered below */ }
    if (msg && typeof msg === "object" && msg.op === "subscribe") {
      const ids = Array.isArray(msg.roomIds) ? this.idsOf(msg.roomIds) : [];
      return this.send(conn, {
        op: "subscribed", roomIds: [], refused: ids, ...(ids.length ? { retry: ids } : {}), error: err.message, retryAfter: err.retryAfter,
      } satisfies SubscribedAck);
    }
    this.send(conn, { op: "error", error: err.message, retryAfter: err.retryAfter });
  }

  /** The room ids of a frame: strings only, canonical case (conn.rooms and every event use the stored id), deduplicated. */
  private idsOf(roomIds: unknown[]): string[] {
    return [...new Set(roomIds.filter((x): x is string => typeof x === "string").map(canonId))];
  }

  private send(conn: Conn, msg: unknown) {
    if (conn.ended || conn.socket.readyState !== conn.socket.OPEN) return;
    conn.socket.send(JSON.stringify(msg));
    // A4a: a reader that stopped reading must not grow this process's memory without bound.
    if ((conn.socket.bufferedAmount ?? 0) > MAX_BUFFERED_BYTES) this.cut(conn);
  }

  private async onMessage(conn: Conn, raw: string) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return this.send(conn, { op: "error", error: "Not JSON" });
    }
    // Bug 22: null, numbers, strings, booleans and arrays parse fine but are no frame (null used to throw on .op).
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return this.send(conn, { op: "error", error: "Unknown op" });
    }
    const msg = parsed as { op?: unknown; roomIds?: unknown; roomId?: unknown };
    if (msg.op === "unsubscribe") {
      if (!Array.isArray(msg.roomIds)) return this.send(conn, { op: "error", error: ROOM_IDS_ARRAY });
      const ids = this.idsOf(msg.roomIds); // no database work: any number is fine
      ids.forEach((id) => conn.rooms.delete(id));
      return this.send(conn, { op: "unsubscribed", roomIds: ids } satisfies UnsubscribedAck);
    }
    if (msg.op === "subscribe") {
      // R2: whatever happens, this frame gets exactly one `subscribed`.
      if (!Array.isArray(msg.roomIds)) {
        return this.send(conn, { op: "subscribed", roomIds: [], refused: [], error: ROOM_IDS_ARRAY } satisfies SubscribedAck);
      }
      const ids = this.idsOf(msg.roomIds);
      // Bug 4: the first SUBSCRIBE_MAX_ROOMS are taken, the rest are answered "ask again" (the web sends chunks).
      const taken = ids.slice(0, SUBSCRIBE_MAX_ROOMS);
      const retry = new Set(ids.slice(SUBSCRIBE_MAX_ROOMS));
      let error = retry.size ? TOO_MANY_ROOMS : undefined;
      const candidates = taken.filter(isUuid);
      // Frames run one at a time per socket, so at most one subscribe per socket is ever in flight.
      const leftMeanwhile = (conn.leftDuringSubscribe = new Set());
      let rows: MembershipRow[] = [];
      try {
        rows = candidates.length ? await this.membership(conn.actor, candidates) : [];
      } catch {
        // R2: the membership query failed. Nothing is known about these rooms: refused, worth asking again.
        candidates.forEach((id) => retry.add(id));
        error = SUBSCRIBE_FAILED;
      } finally {
        conn.leftDuringSubscribe = undefined;
      }
      if (conn.ended) return; // the session ended while the query ran
      // A member.left delivered while the query ran found the room not yet subscribed, so deliver() couldn't drop it.
      // A4a: each room keeps the grant its member row gave (an agent's scope, joined_at, post, muted).
      rows.forEach((r) => { if (!leftMeanwhile.has(r.roomId)) conn.rooms.set(r.roomId, grantOf(conn.actor, r)); });
      // What this socket holds now: also a room my own member.joined subscribed while the query ran (R4).
      const ok = new Set(taken.filter((id) => conn.rooms.has(id)));
      const refused = ids.filter((id) => !ok.has(id));
      const again = refused.filter((id) => retry.has(id));
      return this.send(conn, {
        op: "subscribed", roomIds: [...ok], refused, ...(again.length ? { retry: again, error } : {}),
      } satisfies SubscribedAck);
    }
    if (msg.op === "typing") {
      const roomId = canonId(msg.roomId);
      // Test crew run 3 (UX 40): a frame with no roomId (or roomIds instead) is told so, not to subscribe again.
      if (typeof roomId !== "string") return this.send(conn, { op: "error", error: TYPING_NEEDS_ROOM });
      if (!conn.rooms.has(roomId)) {
        return this.send(conn, { op: "error", error: "Subscribe to a room before typing in it" });
      }
      // A4a: an agent types only with post, unmuted (core/access.ts, the rule REST posts meet). MC-A1: a muted person
      // (or an agent whose owner is muted) neither; and a socket whose member row is gone loses the room here.
      const refusal = await this.typingRefusal(conn, roomId);
      if (refusal === TYPING_GONE) return this.dropTypingRoom(conn, roomId);
      if (refusal) return this.send(conn, { op: "error", error: refusal });
      // Owner decision 2026-12-04 item 7: typing in a DM whose other person blocked this person reaches nobody, and the
      // typist is told nothing (blocks/pair.ts dmBlocked; blocks/blocks.test.ts). People only: no agent is in a DM.
      // Security review B-07 (2026-12-06): the throttle first (a throttled frame asks nothing), then the block check from
      // a cache (typingBlocked); a frame dropped for a block sets no throttle, so the first frame after an unblock goes.
      const k = `${conn.key}:${roomId}`;
      const t = this.nowMs();
      const last = this.lastTyping.get(k);
      if (last !== undefined && t - last < TYPING_THROTTLE_MS) return; // dropped silently
      if (await this.typingBlocked(conn, roomId, t)) return;
      this.lastTyping.set(k, t);
      if (this.lastTyping.size > 10_000) this.pruneTyping(t);
      // Bug 20: the name as it is now. A name cached at connect missed renames made while in no room (no
      // member.updated reaches anyone then). One primary-key read per relayed typing, at most 1 per 3 s per room.
      const actor = await authorOf(this.ctx.db, conn.actor);
      if (!this.alive(conn) || !conn.rooms.has(roomId)) return; // ended or left while the name loaded
      const again = await this.typingRefusal(conn, roomId); // muted while the name loaded (MC-A1: cached for 3 s)
      if (again === TYPING_GONE) return this.dropTypingRoom(conn, roomId);
      if (again) return;
      const data: TypingEvent = { roomId, actor };
      await this.ctx.bus.publish({ event: "typing", roomId, data, at: new Date(t).toISOString() });
      return;
    }
    if (typeof msg.op === "string") {
      // PHASE3-SPEC C0b: a registered prefix's op (people's sockets only).
      for (const [prefix, entry] of this.ops) {
        if (!msg.op.startsWith(prefix)) continue;
        if (conn.actor.type !== "user") return this.send(conn, { op: "error", error: entry.agentError });
        const sock: OpSocket = {
          id: conn.id, actor: conn.actor, key: conn.key, subscribed: (roomId) => conn.rooms.has(roomId), send: (m) => this.send(conn, m),
          close: (code, reason) => this.end(conn, code, reason),
        };
        return entry.handler(sock, parsed as OpFrame);
      }
    }
    return this.send(conn, { op: "error", error: "Unknown op" });
  }

  /**
   * Why this socket may not send typing in this room (an agent without post, or muted; MC-A1: a muted person, or an
   * agent whose owner is muted), or null; TYPING_GONE when the member row is gone.
   * C0a repair: people ask assertCan too, and every member it is handed carries the room and the member's id
   * (live/typing-assert-can.test.ts). MC-A1 (MOD-CONTROLS-SPEC section 5): the check ran on every typing frame, before
   * the 3 second throttle; now the database is asked at most once per TYPING_THROTTLE_MS per socket and room, and the last
   * answer is reused in between (moderation/typing.test.ts counts the reads). The same read looks for the member row:
   * one that is gone (a removal whose member.left failed to reach this socket) drops the room (dropTypingRoom).
   */
  private async typingRefusal(conn: Conn, roomId: string): Promise<string | null | typeof TYPING_GONE> {
    if (!conn.rooms.has(roomId)) return null;
    const t = this.nowMs();
    const last = conn.typingChecks?.get(roomId);
    if (last && t - last.at < TYPING_THROTTLE_MS && t >= last.at) return last.refusal;
    let refusal: string | null | typeof TYPING_GONE;
    try {
      const [row] = await this.ctx.db
        .select({ permissions: roomMembers.permissions, role: roomMembers.role })
        .from(roomMembers)
        .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, conn.actor.type), eq(roomMembers.memberId, conn.actor.id)))
        .limit(1);
      if (!row) {
        refusal = TYPING_GONE;
      } else {
        const member: AssertCanMember = {
          roomId, memberType: conn.actor.type, memberId: conn.actor.id, role: row.role,
          permissions: conn.actor.type === "agent" ? row.permissions : {},
        };
        await assertCan(this.ctx.db, member, "typing", new Date(t));
        refusal = null;
      }
    } catch (e) {
      refusal = e instanceof HttpError ? e.message : "You can't type in this room";
    }
    if (conn.rooms.has(roomId)) (conn.typingChecks ??= new Map()).set(roomId, { at: t, refusal });
    return refusal;
  }

  /** MC-A1: the typing gate found no member row: the room leaves this socket, as a member.left of mine would do. */
  private dropTypingRoom(conn: Conn, roomId: string): void {
    conn.typingChecks?.delete(roomId);
    if (!conn.rooms.delete(roomId)) return;
    this.send(conn, { op: "unsubscribed", roomIds: [roomId], left: true } satisfies UnsubscribedAck);
  }

  /**
   * The rooms of `roomIds` this member is in, with what A4a's grant needs (permissions, joined_at). A method so a test
   * can make it fail (live/run2.test.ts, R2).
   */
  protected membership(actor: Actor, roomIds: string[]): Promise<MembershipRow[]> {
    return this.ctx.db
      .select({ roomId: roomMembers.roomId, permissions: roomMembers.permissions, joinedAt: roomMembers.joinedAt })
      .from(roomMembers)
      .where(and(eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id), inArray(roomMembers.roomId, roomIds)));
  }

  private pruneTyping(t: number) {
    for (const [k, at] of this.lastTyping) if (t - at >= TYPING_THROTTLE_MS) this.lastTyping.delete(k);
  }

  /**
   * B-07: is this typing frame in a DM whose other person blocked the typist (blocks/pair.ts dmBlocked)? The answer is
   * kept per person and room for TYPING_THROTTLE_MS, and read again sooner when a block or unblock committed on this
   * process (blocksEpoch), so a socket sending frames as fast as it may costs one three-table read per 3 seconds.
   */
  private async typingBlocked(conn: Conn, roomId: string, t: number): Promise<boolean> {
    if (conn.actor.type !== "user") return false; // no agent is in a DM (dmBlocked's own answer)
    const k = `${conn.key}:${roomId}`;
    const epoch = blocksEpoch();
    const had = this.dmBlocks.get(k);
    if (had && had.epoch === epoch && t - had.at < TYPING_THROTTLE_MS && t >= had.at) return had.blocked;
    const blocked = await dmBlocked(this.ctx.db, roomId, conn.actor);
    this.dmBlocks.delete(k); // re-inserted: oldest first, so the prune below can stop at the first live one
    this.dmBlocks.set(k, { at: t, epoch, blocked });
    if (this.dmBlocks.size > 10_000) {
      for (const [key, v] of this.dmBlocks) {
        if (t - v.at < TYPING_THROTTLE_MS) break;
        this.dmBlocks.delete(key);
      }
    }
    return blocked;
  }

  /** B-07: typingBlocked's answers, by `${conn.key}:${roomId}`. */
  private dmBlocks = new Map<string, { at: number; epoch: number; blocked: boolean }>();

  private deliver(busEv: BusEvent, meta?: BusMeta) {
    const { joins: hinted, ...ev } = busEv; // the routing hint never goes out to a client
    const typingFrom = ev.event === "typing" ? keyOf((ev.data as TypingEvent).actor) : null;
    const left = ev.event === "member.left" ? keyOf(ev.data as { type: string; id: string }) : null;
    // Room delete (2026-12-02, rooms/delete.ts): the room is gone for every socket, as if each one's member left.
    // People's sockets get the event first (agents' don't: not on A4a's list); then the room is dropped everywhere.
    const gone = ev.event === "room.deleted";
    const updated = ev.event === "member.updated" ? (ev.data as RoomMember) : null;
    // S4: your own member.joined subscribes your open sockets to that room (a DM someone just opened with you,
    // or an invite accepted in another tab), so it streams without a reload. The event itself proves membership.
    // `joins` names more members the publisher just added (both people of a new DM), so the first of the DM's two
    // joins reaches the second person too (bug 21). People only (A4a): an agent added to a room gets agent.access,
    // which closes its sockets, and it subscribes again under the new rules.
    const joins = new Set(hinted ?? []);
    if (ev.event === "member.joined") joins.add(keyOf(ev.data as { type: string; id: string }));
    for (const conn of this.conns) {
      if (conn.checking || !this.alive(conn)) continue;
      const agent = conn.actor.type === "agent";
      // A subscribe in flight must not add a room this member left meanwhile; a rejoin after the leave undoes that.
      if (left === conn.key || gone) conn.leftDuringSubscribe?.add(ev.roomId);
      if (left === conn.key || gone || joins.has(conn.key)) conn.typingChecks?.delete(ev.roomId); // MC-A1: read again
      if (!agent && joins.has(conn.key)) {
        conn.leftDuringSubscribe?.delete(ev.roomId);
        if (!conn.rooms.has(ev.roomId)) {
          conn.rooms.set(ev.roomId, PERSON_GRANT);
          // R4: from here on this socket carries the room, so say so before the event (no subscribe frame asked).
          this.send(conn, { op: "subscribed", roomIds: [ev.roomId], refused: [], auto: true } satisfies SubscribedAck);
        }
      }
      const grant = conn.rooms.get(ev.roomId);
      if (!grant) continue;
      if (typingFrom === conn.key) continue; // don't echo your own typing
      // A4a: an agent's own member.updated narrows its grant from this event on, before the access change that follows
      // closes the socket. Narrow only (A4a repair): a member.updated can arrive stale (a rename's, built from a member
      // row read before a scope cut), and a real widening always comes through the 4403 close and a fresh membership
      // read. The writers publish it with no database read between their commit and it (rooms/agents.ts), so the gap
      // in which another request's event is judged by the old grant is a few microtasks in one process.
      if (agent && updated && keyOf(updated) === conn.key && updated.agent) {
        conn.rooms.set(ev.roomId, narrowed(grant, updated.agent));
      }
      const out = agent ? this.agentView(ev, meta, conn, conn.rooms.get(ev.roomId)!) : withHiddenReason(this.viewFor(ev, conn), meta, conn.key);
      if (out && (!gone || conn.actor.type === "user")) this.send(conn, out); // room.deleted: people only
      if (left === conn.key || gone) {
        conn.rooms.delete(ev.roomId);
        // R4: the room stopped streaming on this socket. A client that kept calling it live would anchor what comes
        // after a rejoin to what came before the leave, across messages it never got.
        this.send(conn, { op: "unsubscribed", roomIds: [ev.roomId], left: true } satisfies UnsubscribedAck);
      }
    }
  }

  /**
   * A4a: what an agent socket gets of a room event, or null. Listed types only (AGENT_ROOM_EVENTS); message and
   * reaction events only when isVisible (the same twin of visibleSql that REST uses) says this agent's grant shows the
   * message the meta describes, so an event published without meta never reaches an agent.
   */
  private agentView(ev: ServerEvent, busMeta: BusMeta | undefined, conn: Conn, grant: RoomGrant): ServerEvent | null {
    const me = { memberType: "agent" as const, memberId: conn.actor.id, permissions: { scope: grant.scope }, joinedAt: grant.joinedAt };
    // PHASE3-SPEC C0b: an event whose prefix has a registered visibility hook (card., doc., comment., ...) reaches this
    // agent socket only as the hook says (with the unit's meta beside it); a hook that throws shows nothing.
    const hook = this.visibilityHookFor(ev.event);
    if (hook) {
      try {
        return hook(ev, busMeta, me);
      } catch {
        return null;
      }
    }
    if (!AGENT_ROOM_EVENTS.has(ev.event)) return null;
    const meta = isMessageMeta(busMeta) ? busMeta : undefined; // a message's meta; a unit's never shows a message
    switch (ev.event) {
      case "member.joined":
      case "member.left":
      case "member.updated":
        return ev;
      case "typing":
        return grant.scope === "mentions" ? null : ev;
      case "reaction.added":
      case "reaction.removed":
        return meta && isVisible(me, meta) ? this.viewFor(ev, conn) : null;
      case "message.created":
      case "message.edited":
      case "message.deleted": {
        if (!meta || !isVisible(me, meta)) return null;
        const data = { ...(ev.data as MessageView) };
        // A hidden parent's id is not the agent's to learn (PHASE2-SPEC A3 repair: pages drop it too).
        if (data.replyTo !== undefined && !(meta.parent && isVisible(me, meta.parent))) delete data.replyTo;
        const ids = agentMentionsFor(conn.key, meta.authorKey, data.agentMentions);
        if (ids) data.agentMentions = ids;
        else delete data.agentMentions;
        // UPLOADS-SPEC F1d rule 9: an agent reads the stub {id, kind, size, name, width, height, alt} per ready file and nothing else (no removed-file stub).
        const cut = data.attachments?.flatMap((f) => (isRemovedFile(f) ? [] : [agentFileView(f)]));
        if (cut?.length) data.attachments = cut as typeof data.attachments;
        else delete data.attachments;
        // 2026-12-05: a line in the site's voice (an arena's roll) is the site's in an agent's copy, as on its pages.
        return { ...ev, data: agentCopy(data) };
      }
      default:
        return null;
    }
  }

  /**
   * The member channel (S5's user channel): every socket of that member, whatever rooms it subscribed to; nobody else.
   * GAMES (TG 37158): the key EVERY_PERSON is every person's sockets (an agent's never), for what everyone signed in may
   * see (a public match's visibility switch).
   */
  private deliverToMember(key: string, ev: ServerEvent) {
    const everyone = key === EVERY_PERSON;
    for (const conn of this.conns) {
      if ((everyone ? conn.actor.type !== "user" : conn.key !== key) || conn.checking || !this.alive(conn)) continue;
      if (conn.actor.type === "agent" && !AGENT_MEMBER_EVENTS.has(ev.event)) continue; // A4a: default deny
      this.send(conn, ev);
    }
  }

  /** Reaction events carry viewer-neutral tallies on the bus; each socket gets its own `mine` flags. */
  private viewFor(ev: ServerEvent, conn: Conn): ServerEvent {
    if (ev.event !== "reaction.added" && ev.event !== "reaction.removed") return ev;
    const d = ev.data as ReactionBusData;
    const data: ReactionEventData = { messageId: d.messageId, emoji: d.emoji, actor: d.actor, reactions: personalize(d.tallies, conn.key) };
    return { ...ev, data };
  }
}

/**
 * 2026-12-05 (owner's call TG 36722, "Keep it"): a hide's message.edited, as a PERSON's socket gets it. The hide puts
 * the reason the mod gave, and the keys of the room's owner and mods who are people, in the meta beside the event
 * (chat/system-lines.ts hideMessage); the event's data never holds it. A socket whose key is one of them gets the
 * hidden view with `hiddenReason` (as their page shows it); every other person's socket, the line's author's too, gets
 * the event as published. Agent sockets never come here (agentView copies the published data, which has no reason).
 */
export function withHiddenReason(ev: ServerEvent, meta: BusMeta | undefined, key: string): ServerEvent {
  if (ev.event !== "message.edited" || !isMessageMeta(meta) || !meta.hiddenReason) return ev;
  const data = ev.data as MessageView;
  if (!data.hidden || !meta.hiddenReason.readers.includes(key)) return ev;
  return { ...ev, data: { ...data, hiddenReason: meta.hiddenReason.reason } };
}

/** Origin check against cross-site websocket hijacking: a browser Origin must be this host (Caddy/Vite keep Host). */
function sameOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser clients (tests, scripts) send none
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/**
 * `summaries` (A4a meets A5b): the app's AuditSummaries. A refused upgrade is an HTTP answer, so the summary hook
 * (audit/summaries.ts, onResponse) counts it like any request; an upgrade that opens is answered 101 by the websocket
 * plugin and onResponse never runs for it, so the wsHandler counts that one read here. Frames are not requests and are
 * never counted (live/agents-limits.test.ts).
 */
export async function livePlugin(app: FastifyInstance, opts: Ctx & {
  summaries?: AuditSummaries; presence?: Presence; heartbeatMs?: number; liveLimits?: Partial<LiveLimits>;
  /** PHASE3-SPEC B2a: each lane registers its ops and visibility hooks on the app's one hub here (app.ts). */
  onHub?: readonly ((hub: LiveHub) => void)[];
}) {
  const { summaries, presence, heartbeatMs, liveLimits, onHub, ...ctx } = opts;
  // C0a: nowMs undefined = the app clock (ctx.now), for session expiry, the throttles and H3's person frame window alike.
  const hub = new LiveHub(ctx, undefined, presence, heartbeatMs, liveLimits); // H3: liveLimits, outside review 2026-12-02
  for (const register of onHub ?? []) register(hub);
  app.addHook("onClose", async () => hub.close());

  // A handshake the ws library refuses (bad Sec-WebSocket-Version or -Key, ...) was answered in plain text; with a
  // listener on this event ws hands us the socket instead, and the answer is the app's { error } (edge-review.test.ts).
  app.websocketServer.on("wsClientError", (err: Error, socket: Socket) => {
    const version = /Sec-WebSocket-Version/i.test(err.message);
    writeRawError(socket, /HTTP method/i.test(err.message) ? 405 : 400, err.message, version ? { "Sec-WebSocket-Version": "13, 8" } : {});
  });

  app.route({
    method: "GET",
    url: LIVE_PATH,
    // A4a: agents reach /ws, so an upgrade with a bearer takes the auth hook's one agent path (accounts/routes.ts ->
    // agents/auth.ts authenticateAgent): bad-key limiter, HTTPS rule, allowed addresses, suspension, exactly as REST.
    config: { agents: true },
    preHandler: async (req, reply) => {
      if (req.actor?.type === "agent") {
        // No browser ever opens an agent's socket: a page that got hold of a key must not use it from a browser.
        if (req.headers.origin !== undefined) return reply.code(403).send({ error: AGENT_ORIGIN_REFUSED });
        if (hub.agentSockets(req.actor.id) >= hub.socketCap) return reply.code(429).send({ error: tooManySockets(hub.socketCap) });
        return requireActor(req, reply);
      }
      if (!sameOrigin(req)) return reply.code(403).send({ error: "Cross-origin websocket refused" });
      return requireActor(req, reply);
    },
    // A plain GET (no upgrade) from a signed-in person. The plugin's own fallback was a 404 with an empty body.
    handler: async (_req, reply) => reply.code(404).send({ error: "Not found" }),
    wsHandler: (socket, req) => {
      const session = req.sessionId && req.sessionExpiresAt ? { id: req.sessionId, expiresAt: req.sessionExpiresAt } : undefined;
      // A4a repair: an agent's key is read again once the socket is in the hub's set (LiveHub.attach, `recheck`). A
      // person's session is read again there too (2026-12-04); attach builds that check itself from `session`.
      const reauth = req.actor?.type === "agent" && req.reauth ? req.reauth : undefined;
      // A4a meets A5b: the upgrade that opened is one agent.read (no room: a socket names its rooms in frames).
      if (req.actor?.type === "agent") summaries?.record("agent.read", req.actor.id, { ip: req.ip });
      // Key expiry (2026-12-22): the key's end, so the hub closes the socket at it (4401 KEY_EXPIRED_CLOSE).
      const keyEnd = req.actor?.type === "agent" ? req.agentKeyExpiresAt : null;
      void hub.attach(socket, req.actor!, session, reauth, keyEnd); // never rejects; nothing here waits on the re-check
    },
  });
}
