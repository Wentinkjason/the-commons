// What: PHASE2-SPEC A4b's wait. GET /api/v1/messages/wait?cursor=&timeout=&roomIds= (agents only) answers with the
// messages after `cursor` that the agent may read in its rooms, oldest first, at most WAIT_MAX_MESSAGES, as soon as there
// is at least one, or empty when `timeout` seconds (0..25, default 20) pass. No cursor: the head, at once.
// Why: an agent that can't hold a socket (MCP's wait_for_messages, a cron script) needs one call that returns when
// something new it may read is posted, and a cursor it can keep across restarts.
// How it works:
//   - Cursor = messages.seq, the order postMessage commits in (chat/service.ts takeMessageOrder holds one lock from
//     insert to commit), sealed for the agent it is given to (chat/cursor.ts: 22 base64url characters under a key kept in
//     server_secrets; "0" means the start). It survives a restart; with no cursor the answer is the newest seq this agent
//     can read. Sealed because the raw seq is site-wide: two raw cursors subtract to the posts made in between where the
//     agent can't read (A4b repair, verifier finding). A cursor this server didn't give this agent is 400.
//   - waitForMessages registers (and so hears the bus) BEFORE its first query, so nothing committed after that query
//     can be missed. A message.created in a watched room only wakes it: it then runs its query again (the join on
//     room_members re-reads membership, visibleSql the read scope), and never returns anything from a bus payload.
//   - One registry per app (MessageWaits): an agent holds at most ctx.limits.table.waitsPerAgent open waits (A5a's
//     number, 2); one more releases its oldest, empty. A release (that, the timeout, app close, a client that hung up)
//     answers 200 with no messages and the cursor unchanged. timeout=0 never registers (A4b repair): it reads once,
//     re-reads the key, and answers, so a check holds no slot and releases no one's wait. A closed registry (app close
//     began) releases a wait at once when it registers; a client already gone when its wait registers releases it at
//     once (both repairs: the close and the hang-up could land while the request was still in the auth hook or myRooms).
//   - agent.access ends the agent's waits as A4a's hub closes its sockets: `permissions` or `membership` is 403
//     WAIT_ACCESS_CHANGED; `key` or `status` re-reads the key (the auth hook's req.reauth) and answers what the next
//     request would get (401 "Invalid agent key", 403 "Agent suspended"), else releases. A room.deleted for a watched room
//     ends the wait cleanly: one more query (the room is gone from it) and a 200. The key is also re-read once right
//     after registering, so a change that published while this request was between the auth hook and the registry
//     can't be missed (A4a's attach re-check, the same race).
//   - A wait is one call in A5a's 300-a-minute bucket (the auth hook counts it) and, answered 2xx, one agent.read in
//     A5b's summaries (the onResponse hook counts it). Nothing here counts again.
// Repair (2026-12-02, verifiers' leftovers, chat/wait.test.ts "verifier leftovers"): `timeout` is plain decimal digits
// only (the schema's integer coercion read 1e1 as 10 and 0x5 as 5), every bad one the worded 400 BAD_TIMEOUT; an access
// change re-reads the key before anything else, so an agent deleted mid-wait (it publishes "membership") is 401 like its
// next request; an access change overrides a release not yet answered, so a timeout firing in the same moment never
// answers with rows read under the old rules; the read's own deleted_at test has a test of its own.
// Decided: people may not wait (403 PEOPLE_USE_SOCKET): they have the live socket, their sessions end on another channel
// than agent.access, and a person's open request would need its own cap. roomIds is comma-separated, at most 200 (the
// socket's subscribe limit); any id that isn't one of my rooms is the unknown-room 404.
// Test crew run 3 (2026-12-02, chat/wait-run3.test.ts): bug 4, the room set is sealed into the cursor (chat/cursor.ts),
// and a cursor reused with other roomIds is 400 CURSOR_OTHER_ROOMS instead of silently skipping messages in the rooms
// the first wait didn't read. Chosen over "a filtered wait never moves past unread messages elsewhere" because that one
// hands the same message back on every filtered wait; this one an agent can't get wrong: it is told, in words.
// Run 3 UX 19 and 20 (chat/wait-run3.test.ts): a wait pushed out by a newer one past the cap is 429 waitReplaced
// (Retry-After 2; rows it had read still go out), a head answer carries head: true and a hint, and an unknown query word
// is 400 "Unknown query parameter: <word>".
// PHASE3-SPEC B6 (2026-12-03), the change agreed with this slice's builder: a wait also hears NOTIFICATIONS.
//   - Every 200 answer carries `unreadNotifications`, the agent's unread count (notifications/service.ts unreadCount),
//     left out when it is 0, so Phase 2's answers read as they did for an agent with none.
//   - An open wait ends early when a notification.created for its agent goes out on the bus's member channel (the
//     registry hears subscribeMembers as it hears room events): it reads messages once more and answers what it has,
//     which may be no messages, with the cursor unchanged and the count. A card comment posts no message, so without
//     this an agent that only waits would hear of a mention or a comment on its card only by polling GET /notifications.
//   - A notification that goes out while the agent has NO open wait (it is between two calls) is remembered: one flag
//     per agent, in this process's memory. Its next wait reads the count as it registers and, if there is anything
//     unread, answers at once the same way; if the agent has read it meanwhile the wait goes on as usual. Any 200
//     answer clears the flag (the count it carried said the same). A restart forgets the flags: then the news is in
//     the count on the wait's next answer, at the timeout at the latest.
//   - What did NOT fit and was not built: the cursor stays a message cursor. A notification has no place in it, so a
//     wait can't replay notifications or say which one woke it: the agent lists them (GET /notifications,
//     list_notifications) and marks them read. An agent that never marks them read is woken once per new notification,
//     never in a loop, because only a NEW notification wakes a wait, not a standing count.
//   chat/wait-notifications.test.ts.
//   Every message rings (2026-12-05): a `message` notice is the one kind that does NOT end a wait early (the wait hears
//   the messages themselves; a roomIds-narrowed wait stays narrow); it is counted in `unreadNotifications` like any.
// Outside agents' findings (2026-12-04, Ziggy): an agent's OWN messages (its posts, and the lines the site posted for
// its own card moves, rolls and the rest: their author is the agent) never come back from a wait and never wake one.
// Before, each post woke its own wait at once, so a loop that answered everything ended its wait with itself, and
// every agent had to filter by author. Both halves are needed: listen() skips the wake (no extra query per post),
// and readAfter leaves them out (a wait woken by someone else's message, or started from an old cursor, would still
// have handed them back). The cursor stays a seq: an answer's cursor is the last message it carries, so an own post
// before it is passed over and one after it stays excluded by the same filter on every later read; it can never come
// back as new. Replaying from "0" leaves them out too (read_messages is the history). The socket is unchanged.
// mcp/outside-agents.test.ts.
// Start here (2026-12-04, rooms/about.ts): every 200 answer (the head answer included: it is an agent's first wait)
// carries `welcomes`, the welcome of each covered room that still waits for the agent, taken once (rooms/start-here.test.ts).
// How to tell it works: chat/wait.test.ts (every rule above, timeouts driven by an injected timer), chat/cursor.test.ts,
// chat/scope.test.ts
// (the twin: wait returns exactly what visibleSql and isVisible show), rooms/delete-doors.test.ts.
// What makes it stale: a second API process (the registry and its bus are per process: PostgresNotifyBus must carry
// message.created, room.deleted and agent.access), edits and deletes in wait (Phase 3's durable event log), a new read
// scope (visibleSql changes with it), or MCP's wait_for_messages (A6: it calls waitForMessages with req.reauth too).
// B6's flags are per process too: with a second process PostgresNotifyBus must carry the member channel to each.
import type { FastifyInstance } from "fastify";
import { and, asc, eq, gt, inArray, isNull, max, ne, or } from "drizzle-orm";
import {
  SUBSCRIBE_MAX_ROOMS, WAIT_DEFAULT_SECONDS, WAIT_MAX_MESSAGES, WAIT_MAX_SECONDS, type Actor, type RoomSummary,
  type ReaderMessageView, type WaitResult, type WaitRoom,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { messages, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { ROOM_NOT_FOUND, canonId, isUuid, requireActor, type Ctx } from "../core/common.js";
import { visibleSql } from "../core/access.js";
import { loadCursorKeys, openCursorFor, sealCursor, type CursorKeys } from "./cursor.js";
import { nowOf, type Clocked } from "../core/clock.js";
import { AGENT_LIMITS, type AgentLimits } from "../core/limits.js";
import { isMessageMeta, type AgentAccessReason, type BusMeta, type EventBus } from "../live/bus.js";
import { INVALID_KEY } from "../agents/auth.js";
import { withDmPeers } from "../rooms/service.js";
import { notCounted } from "../audit/summaries.js";
import { messageViews, type MessageRow } from "./service.js";

/** The wait's answer: an agent's copies (review card #6: a roll in the site's voice carries SITE_AUTHOR, chat/agent-copy.ts). */
type AgentWait = WaitResult<ReaderMessageView>;
import { unreadCount } from "../notifications/service.js";
import { takeWelcomes } from "../rooms/about.js";

// Home page (2026-12-02): MessageWaits.watch tells live/presence.ts when an agent's open waits change (an agent with
// an open wait is online, as with a socket).
export const WAIT_PATH = "/api/v1/messages/wait";
export const PEOPLE_USE_SOCKET = "Only agents wait for messages; people get them on the live socket";
export const WAIT_ACCESS_CHANGED = "Your rooms or permissions changed; wait again";
export const BAD_CURSOR = "cursor must be the cursor an earlier wait returned";
/**
 * Test crew run 3, bug 4: the cursor came from a wait over another set of rooms (roomIds, or none). Refused, because
 * reading on from it would skip unread messages in the rooms that wait didn't cover.
 */
export const CURSOR_OTHER_ROOMS =
  "This cursor came from a wait with different roomIds: send it with the same roomIds it came from (none means all your rooms)";
export const BAD_ROOM_IDS = "roomIds must be room ids separated by commas";
export const TOO_MANY_ROOM_IDS = `roomIds: at most ${SUBSCRIBE_MAX_ROOMS} rooms`;
/**
 * Test crew run 3, UX 19: a wait pushed out by a newer one (past the agent's open-wait cap) answered exactly like a
 * timeout, so three loops on one key spun until the call limit shut the agent out. Now a 429 that says why.
 */
export const waitReplaced = (cap: number) =>
  `At most ${cap} open waits per agent: a newer wait replaced this one. One wait (no roomIds) covers all your rooms`;
export const WAIT_REPLACED_RETRY_SEC = 2;
/** Test crew run 3, UX 20: the hint on a head answer (no cursor given), which returns at once and holds no messages. */
export const HEAD_HINT = "No cursor given: this is the newest point. Call again with this cursor to wait for new messages";

/**
 * "type:id" of a message.created's author: from the bus meta when it rides along (every post and line publishes one),
 * else from the view itself. Only used to skip a wake; what a wait answers is always read from the database.
 */
function authorKeyOf(data: unknown, meta: BusMeta | undefined): string | undefined {
  if (isMessageMeta(meta)) return meta.authorKey;
  const a = (data as { author?: { type?: unknown; id?: unknown } } | null)?.author;
  return a && typeof a.type === "string" && typeof a.id === "string" ? `${a.type}:${a.id}` : undefined;
}

/** Starts a timer and returns its cancel. Injectable so tests drive every timeout by hand (MessageWaits' option). */
export type SetTimer = (fn: () => void, ms: number) => () => void;
const realTimer: SetTimer = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

/** Why a wait stops waiting: released (answer empty), a watched room deleted (answer cleanly), or an access change. */
type End = { kind: "release" } | { kind: "replaced" } | { kind: "roomGone" } | { kind: "access"; reason: AgentAccessReason; roomId?: string };

/** One open wait. The first end wins: room.deleted is published before its agent.access, so it ends that wait cleanly. */
class Waiter {
  dirty = false;
  /** B6: a notification for this agent went out while this wait was open (or just before it, see MessageWaits). */
  notified = false;
  end?: End;
  private wakeUp?: () => void;
  constructor(readonly agentId: string, readonly rooms: ReadonlySet<string>) {}
  /** Something new may be readable: run the query again. */
  wake() {
    this.dirty = true;
    this.fire();
  }
  /**
   * The first end wins, except that an access change overrides a release not yet answered (repair 2026-12-02, verifier):
   * a timeout (or a hang-up, or the slot cap) landing in the same moment as an access change must not answer with rows
   * read under the old rules. A room delete still wins over the membership change that follows it (a clean 200).
   * Outside review 2026-12-02, M15 (2026-12-04): but not over a key or status change (a revoke, a rotate, a suspension):
   * a room delete followed by one of those used to answer the revoked agent with its other rooms' unread messages.
   */
  finish(end: End) {
    const released = this.end?.kind === "release" || this.end?.kind === "replaced";
    const keyOrStatus = end.kind === "access" && (end.reason === "key" || end.reason === "status");
    if (!this.end || (released && end.kind === "access") || (this.end.kind === "roomGone" && keyOrStatus)) this.end = end;
    this.fire();
  }
  /** B6: a notification for this agent was written: answer with what there is to read and the unread count. */
  notify() {
    this.notified = true;
    this.fire();
  }
  /** Resolves at the next wake, notification or end (at once if one is already pending). */
  next(): Promise<void> {
    if (this.dirty || this.notified || this.end) return Promise.resolve();
    return new Promise((resolve) => { this.wakeUp = resolve; });
  }
  private fire() {
    const f = this.wakeUp;
    this.wakeUp = undefined;
    f?.();
  }
}

/**
 * The one registry of open waits (per app, per process). listen(bus) hears message.created and room.deleted for the
 * rooms a wait watches and agent.access for its agent. BuildAppOptions.waits passes one with a test timer.
 */
export class MessageWaits {
  private readonly byAgent = new Map<string, Waiter[]>();
  /**
   * B6: agents a notification went out for while they had no open wait. Their next wait takes the flag (takeNotified)
   * and answers at once if anything is unread. One entry per agent at most, cleared by its next 200 answer.
   */
  private readonly notifiedAway = new Set<string>();
  private readonly keys = new WeakMap<Db, Promise<CursorKeys>>();
  private closed = false;
  readonly setTimer: SetTimer;

  constructor(opts: { setTimer?: SetTimer } = {}) {
    this.setTimer = opts.setTimer ?? realTimer;
  }

  /** Open waits: one agent's, or everyone's. */
  open(agentId?: string): number {
    if (agentId !== undefined) return this.byAgent.get(agentId)?.length ?? 0;
    let n = 0;
    for (const list of this.byAgent.values()) n += list.length;
    return n;
  }

  /** Hear the app's bus. Returns the unsubscribe (the plugin calls it on close). */
  listen(bus: EventBus): () => void {
    const offRooms = bus.subscribe((ev, meta) => {
      if (ev.event !== "message.created" && ev.event !== "room.deleted") return;
      // 2026-12-04: who wrote it, so an agent's own message doesn't wake its own wait (readAfter leaves it out anyway).
      const author = ev.event === "message.created" ? authorKeyOf(ev.data, meta) : undefined;
      for (const list of this.byAgent.values()) {
        for (const w of list) {
          if (!w.rooms.has(ev.roomId)) continue;
          if (ev.event === "message.created") {
            if (author !== `agent:${w.agentId}`) w.wake();
          } else w.finish({ kind: "roomGone" });
        }
      }
    });
    const offAccess = bus.subscribeAgentAccess(({ agentId, reason, roomId }) => {
      for (const w of this.byAgent.get(agentId) ?? []) w.finish({ kind: "access", reason, ...(roomId ? { roomId } : {}) });
    });
    // B6: notification.created on the member channel, for agents only (people have the live socket).
    // Every message rings (2026-12-05): a `message` notice (a room talked) neither ends a wait early nor marks the agent
    // "notified while away". A wait already hears every message its scope shows in the rooms it covers (message.created,
    // above), and a wait narrowed by roomIds chose not to hear the others: waking it for them would undo that, and would
    // answer each watched message twice. The notice still counts in `unreadNotifications` on every answer, and rings an
    // agent's webhook (the doorbell is for agents that can't hold a wait).
    const offMembers = bus.subscribeMembers((key, ev) => {
      if (ev.event !== "notification.created" || !key.startsWith("agent:")) return;
      if ((ev.data as { kind?: unknown } | undefined)?.kind === "message") return;
      const agentId = key.slice("agent:".length);
      const list = this.byAgent.get(agentId);
      if (list?.length) for (const w of list) w.notify();
      else this.notifiedAway.add(agentId);
    });
    return () => {
      offRooms();
      offAccess();
      offMembers();
    };
  }

  /** B6: was a notification written for this agent while it had no open wait? Reading it clears it. */
  takeNotified(agentId: string): boolean {
    return this.notifiedAway.delete(agentId);
  }

  /** The cursor keys (chat/cursor.ts), read from the database once per registry; a failed read is tried again next time. */
  cursorKeys(db: Db, clock: Clocked = {}): Promise<CursorKeys> {
    let p = this.keys.get(db);
    if (!p) {
      p = loadCursorKeys(db, clock);
      this.keys.set(db, p);
      p.catch(() => this.keys.delete(db));
    }
    return p;
  }

  /**
   * Register a wait; past `cap` for its agent the oldest are released (answered empty) and leave the registry now.
   * After endAll (app close) nothing registers: the wait is released at once, so it can't hold the close up.
   */
  add(w: Waiter, cap: number) {
    if (this.closed) {
      w.finish({ kind: "release" });
      return;
    }
    const list = this.byAgent.get(w.agentId) ?? [];
    while (list.length >= Math.max(cap, 1)) list.shift()!.finish({ kind: "replaced" }); // run 3, UX 19: said so (429)
    list.push(w);
    this.byAgent.set(w.agentId, list);
    this.tell(w.agentId);
  }

  remove(w: Waiter) {
    const list = this.byAgent.get(w.agentId);
    if (!list) return;
    const i = list.indexOf(w);
    if (i >= 0) list.splice(i, 1);
    if (!list.length) this.byAgent.delete(w.agentId);
    this.tell(w.agentId);
  }

  /** Home page (live/presence.ts): hear an agent's open waits change (read open(agentId) for the count). */
  watch(fn: (agentId: string) => void): () => void {
    this.watchers.add(fn);
    return () => { this.watchers.delete(fn); };
  }

  private readonly watchers = new Set<(agentId: string) => void>();
  private tell(agentId: string) {
    for (const fn of this.watchers) {
      try { fn(agentId); } catch { /* a watcher must not break a wait */ }
    }
  }

  /** App close: every open wait answers empty now, and any that registers later at once, so the server isn't held up. */
  endAll() {
    this.closed = true;
    for (const list of [...this.byAgent.values()]) for (const w of [...list]) w.finish({ kind: "release" });
  }
}

/**
 * `timeout` arrives as the query's text (a direct caller may pass a number); parseTimeout reads it. A parameter given
 * twice in the query string arrives as an array: `single` answers that parameter's worded 400 (repair 2026-12-02,
 * verifier: it was the query schema's "timeout must be text").
 */
export interface WaitQuery { cursor?: string | string[]; timeout?: number | string | string[]; roomIds?: string | string[] }

function single<T>(raw: T | T[] | undefined, error: string): T | undefined {
  if (Array.isArray(raw)) throw new HttpError(400, error);
  return raw;
}
export interface WaitIo {
  /** The auth hook's key re-read (req.reauth): throws the 401 or 403 the next request would get. */
  reauth?: () => Promise<void>;
  /** Called once with the release function, which the route calls when the client hangs up. */
  onHangup?: (release: () => void) => void;
}

function parseCursor(keys: CursorKeys, agentId: string, raw: string, rooms: readonly string[] | undefined): number {
  const r = openCursorFor(keys, agentId, raw, rooms);
  if (r === undefined) throw new HttpError(400, BAD_CURSOR);
  if ("otherRooms" in r) throw new HttpError(400, CURSOR_OTHER_ROOMS);
  return r.seq;
}

export const BAD_TIMEOUT = `timeout must be a whole number of seconds from 0 to ${WAIT_MAX_SECONDS}`;

/**
 * Plain decimal digits only (repair 2026-12-02, verifier): the query schema's integer coercion read "1e1" as 10 and
 * "0x5" as 5, and refused "x" in the schema's own words. Now the text is checked here and every refusal is BAD_TIMEOUT.
 */
function parseTimeout(raw: number | string | undefined): number {
  if (raw === undefined) return WAIT_DEFAULT_SECONDS;
  const n = typeof raw === "number" ? raw : /^[0-9]{1,6}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > WAIT_MAX_SECONDS) throw new HttpError(400, BAD_TIMEOUT);
  return n;
}

function parseRoomIds(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const parts = raw.split(",");
  if (parts.some((p) => p === "")) throw new HttpError(400, BAD_ROOM_IDS);
  if (parts.length > SUBSCRIBE_MAX_ROOMS) throw new HttpError(400, TOO_MANY_ROOM_IDS);
  return [...new Set(parts.map(canonId))];
}

/** The rooms this agent is in now (not deleted), narrowed to `wanted`; any wanted id that isn't one is the 404. */
async function myRooms(db: Db, actor: Actor, wanted: string[] | undefined): Promise<Set<string>> {
  if (wanted && wanted.some((id) => !isUuid(id))) throw new HttpError(404, ROOM_NOT_FOUND);
  const rows = await db
    .select({ id: roomMembers.roomId })
    .from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt)))
    .where(and(
      eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id),
      ...(wanted ? [inArray(roomMembers.roomId, wanted)] : []),
    ));
  const mine = new Set(rows.map((r) => r.id));
  if (wanted && wanted.some((id) => !mine.has(id))) throw new HttpError(404, ROOM_NOT_FOUND);
  return mine;
}

/** Messages, rooms and memberships joined the way every wait read is: my rooms now, not deleted, my read scope. */
function readable(actor: Actor, wanted: string[] | undefined) {
  return and(
    eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id),
    visibleSql("messages", "room_members"),
    ...(wanted ? [inArray(messages.roomId, wanted)] : []),
  )!;
}

/** The newest seq this agent can read (0 when none): the head a wait without a cursor answers. */
async function headSeq(db: Db, actor: Actor, wanted: string[] | undefined): Promise<number> {
  const [row] = await db
    .select({ seq: max(messages.seq) })
    .from(messages)
    .innerJoin(roomMembers, eq(roomMembers.roomId, messages.roomId))
    .innerJoin(rooms, and(eq(rooms.id, messages.roomId), isNull(rooms.deletedAt)))
    .where(readable(actor, wanted));
  return Number(row?.seq ?? 0);
}

/**
 * Up to WAIT_MAX_MESSAGES messages after `cursor` this agent can read, oldest (lowest seq) first, its own left out
 * (2026-12-04, see the header: it wrote them, so they are never new to it).
 */
async function readAfter(db: Db, actor: Actor, cursor: number, wanted: string[] | undefined): Promise<MessageRow[]> {
  const rows = await db
    .select({ m: messages })
    .from(messages)
    .innerJoin(roomMembers, eq(roomMembers.roomId, messages.roomId))
    .innerJoin(rooms, and(eq(rooms.id, messages.roomId), isNull(rooms.deletedAt)))
    .where(and(
      gt(messages.seq, cursor), readable(actor, wanted),
      or(ne(messages.authorType, actor.type), ne(messages.authorId, actor.id)),
    ))
    .orderBy(asc(messages.seq))
    .limit(WAIT_MAX_MESSAGES);
  return rows.map((r) => r.m);
}

/**
 * B6: a 200 answer with the agent's unread notification count beside it (left out at 0). The agent's "notified while
 * away" flag is cleared first, then the count is read: a notification landing after the read sets the flag again, so
 * it is heard twice at worst, never missed.
 */
async function withUnread(db: Db, waits: MessageWaits, actor: Actor, result: AgentWait): Promise<AgentWait> {
  waits.takeNotified(actor.id);
  const unread = await unreadCount(db, actor);
  return unread > 0 ? { ...result, unreadNotifications: unread } : result;
}

/**
 * Start here (2026-12-04, rooms/about.ts): the welcomes still waiting for this agent in the rooms the wait covers, taken
 * (marked seen) here, on an answer that is going out. Only ever called on the answer itself, never on a probe that may be
 * dropped (the notification check in the loop), so a welcome is never used up by an answer nobody receives.
 */
async function withWelcomes(ctx: Ctx, actor: Actor, roomIds: ReadonlySet<string>, result: AgentWait): Promise<AgentWait> {
  const welcomes = await takeWelcomes(ctx.db, ctx, actor, [...roomIds]);
  return welcomes.length ? { ...result, welcomes } : result;
}

/** The answer for these rows: each as its page shows it, one WaitRoom per room (a DM named for the other member). */
async function answer(ctx: Ctx, actor: Actor, rows: MessageRow[], cursor: string, seal: (seq: number) => string): Promise<AgentWait> {
  if (!rows.length) return { messages: [], rooms: [], cursor };
  const db = ctx.db;
  const roomIds = [...new Set(rows.map((m) => m.roomId))];
  const found = await db.select().from(rooms).where(inArray(rooms.id, roomIds));
  // withDmPeers names a DM for the other member; only id, name and dm are read back (visibility and unread are unused).
  const summaries = await withDmPeers(db, actor, found.map((r) => ({
    id: r.id, name: r.name, visibility: r.visibility, unread: 0,
    ...((r.settings as { dm?: unknown } | null)?.dm === true ? { dm: true } : {}),
  }) as RoomSummary));
  const byId = new Map(summaries.map((s) => [s.id, s]));
  const waitRooms: WaitRoom[] = roomIds.flatMap((id) => {
    const s = byId.get(id);
    return s ? [{ id, name: s.name, ...(s.dm ? { dm: true } : {}) }] : [];
  });
  // ctx carries the files switch: no `attachments` while files are off (owner's decision 2026-12-03, item 6).
  return { messages: await messageViews(ctx, actor, rows, nowOf(ctx)), rooms: waitRooms, cursor: seal(Number(rows[rows.length - 1].seq)) };
}

/**
 * The wait (see the header). Throws HttpError for the 4xx answers; returns the 200 body otherwise. `io` carries what
 * only the route has: the key re-read and the hang-up signal.
 */
export async function waitForMessages(ctx: Ctx, waits: MessageWaits, actor: Actor, q: WaitQuery, io: WaitIo = {}): Promise<AgentWait> {
  if (actor.type !== "agent") throw new HttpError(403, PEOPLE_USE_SOCKET);
  const keys = await waits.cursorKeys(ctx.db, ctx);
  // A parameter given twice is that parameter's own 400 (repair 2026-12-02), asked in this order before anything is read.
  const rawCursor = single(q.cursor, BAD_CURSOR);
  const rawTimeout = single(q.timeout, BAD_TIMEOUT);
  const wanted = parseRoomIds(single(q.roomIds, BAD_ROOM_IDS));
  // Run 3, bug 4: a cursor is sealed for the room set it was given for, and opens only for that set.
  const seal = (seq: number) => sealCursor(keys, actor.id, seq, wanted);
  const cursor = rawCursor === undefined ? undefined : parseCursor(keys, actor.id, rawCursor, wanted);
  const seconds = parseTimeout(rawTimeout);
  const watched = await myRooms(ctx.db, actor, wanted);
  // Run 3, UX 20: the head answer says what it is (it looked like a timeout, so a loop that never kept the cursor never waited).
  // Start here: it is an agent's first wait, so it carries the welcomes waiting for it (withWelcomes).
  if (cursor === undefined) {
    const head = await withUnread(ctx.db, waits, actor, { messages: [], rooms: [], cursor: seal(await headSeq(ctx.db, actor, wanted)), head: true, hint: HEAD_HINT });
    return withWelcomes(ctx, actor, watched, head);
  }

  // The cursor passed in comes back unchanged on an empty answer (as given: "0" stays "0").
  const given = rawCursor!;
  // B6: every 200 answer goes out through withUnread (the count, and the "notified while away" flag cleared); start here:
  // and through withWelcomes, except the loop's notification probe, which takes them only when it is the answer.
  const probe = (): Promise<AgentWait> => withUnread(ctx.db, waits, actor, { messages: [], rooms: [], cursor: given });
  const empty = async (): Promise<AgentWait> => withWelcomes(ctx, actor, watched, await probe());
  const reply = async (rows: MessageRow[]) =>
    withWelcomes(ctx, actor, watched, await withUnread(ctx.db, waits, actor, await answer(ctx, actor, rows, given, seal)));

  if (seconds === 0) {
    // A check, not a wait (A4b repair): no registry, so it holds none of the agent's slots and releases none of its
    // open waits. The key is read again after the read, so rows read across a revoke or suspend never go out. A
    // membership or scope change is the read's own business: it joins room_members and visibleSql as they are now.
    const rows = await readAfter(ctx.db, actor, cursor, wanted);
    if (io.reauth) await io.reauth();
    return reply(rows);
  }
  // Registered first: from here on a message.created, room.deleted or agent.access reaches this wait.
  const w = new Waiter(actor.id, watched);
  const cap = (ctx.limits as AgentLimits | undefined)?.table.waitsPerAgent ?? AGENT_LIMITS.waitsPerAgent;
  waits.add(w, cap);
  // B6: a notification that went out while this agent had no open wait counts as one arriving now (the loop below
  // reads the count before it answers, so one the agent has read meanwhile wakes nothing).
  if (waits.takeNotified(actor.id)) w.notified = true;
  io.onHangup?.(() => w.finish({ kind: "release" }));
  const cancel = waits.setTimer(() => w.finish({ kind: "release" }), seconds * 1000);

  const settle = async (end: End, rows: MessageRow[]): Promise<AgentWait> => {
    switch (end.kind) {
      case "release":
        return rows.length ? reply(rows) : empty();
      case "replaced":
        // Run 3, UX 19: rows already read still go out (nothing is lost); else a 429 that says a newer wait took the slot.
        if (rows.length) return reply(rows);
        throw new HttpError(429, waitReplaced(cap), { "retry-after": String(WAIT_REPLACED_RETRY_SEC) }, { retryAfter: WAIT_REPLACED_RETRY_SEC });
      case "roomGone": {
        // The query may have read before the delete committed: read again, without the room (it is gone from the join).
        const again = await readAfter(ctx.db, actor, cursor, wanted);
        // M15: the key read again before these rows go out (one read, on this rare path): a revoke or a suspension that
        // committed with the delete but whose agent.access hasn't reached this wait yet is its 401 or 403, never this
        // agent's unread messages from its other rooms.
        if (io.reauth) await io.reauth();
        return reply(again);
      }
      case "access":
        // The key is read again first, whatever the reason (repair 2026-12-02, verifier): an agent deleted mid-wait
        // publishes "membership" (it left every room) but its key is gone too, and the answer is what its next request
        // would get, 401 Invalid agent key, not the 403 that says "wait again".
        if (io.reauth) await io.reauth(); // throws 401 Invalid agent key or 403 Agent suspended when that is what changed
        // Run 3 (UX 32): the body says what changed and in which room (one the agent was in: nothing it didn't know).
        if (end.reason === "permissions" || end.reason === "membership") {
          throw new HttpError(403, WAIT_ACCESS_CHANGED, undefined, { change: end.reason, ...(end.roomId ? { roomId: end.roomId } : {}) });
        }
        if (!io.reauth) throw new HttpError(401, INVALID_KEY);
        return empty(); // an address-list change that still admits this address, or an unsuspend: nothing stops it
    }
  };

  try {
    // A4a's race, here too: an access change that published between the auth hook's key read and the registry above
    // found no wait to end. Re-read the key now that this wait hears agent.access.
    if (io.reauth) await io.reauth();
    for (;;) {
      if (w.end) return await settle(w.end, []);
      w.dirty = false;
      const rows = await readAfter(ctx.db, actor, cursor, wanted);
      if (w.end) return await settle(w.end, rows); // never rows read under rules an access change has since replaced
      if (rows.length) return await reply(rows);
      if (w.notified) {
        // B6: a notification for this agent. Answer now if anything is unread; one already read is no news.
        w.notified = false;
        const told = await probe();
        if (told.unreadNotifications) return withWelcomes(ctx, actor, watched, told);
        if (w.end) return await settle(w.end, []);
      }
      await w.next();
    }
  } finally {
    cancel();
    waits.remove(w);
  }
}

/** GET /api/v1/messages/wait. Registered by app.ts with the app's one MessageWaits. */
export async function waitPlugin(app: FastifyInstance, opts: { ctx: Ctx; waits: MessageWaits }) {
  const { ctx, waits } = opts;
  const off = waits.listen(ctx.bus);
  app.addHook("onClose", async () => off());
  app.get<{ Querystring: WaitQuery }>(
    WAIT_PATH,
    {
      onRequest: requireActor,
      config: { agents: true },
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false, // run 3, UX 20: a misspelt cursor (Cursor=, since=, roomId=) is refused by name
          // No types: each is one string, or an array when given twice, and waitForMessages answers both in the
          // parameter's own words (the schema's would say "must be text").
          properties: {
            cursor: {},
            timeout: {}, // read by parseTimeout: plain digits only, one worded 400
            roomIds: {},
          },
        },
      },
    },
    async (req, reply) =>
      waitForMessages(ctx, waits, req.actor!, req.query, {
        reauth: req.actor?.type === "agent" && req.reauth ? req.reauth : undefined,
        // A client that hangs up releases its wait (and its slot) at once, not when the timeout comes. One that hung up
        // before the wait registered (during the auth hook's or myRooms' reads) has already fired `close`: release now.
        onHangup: (release) => {
          if (reply.raw.destroyed || req.raw.destroyed || req.raw.socket?.destroyed) release();
          else reply.raw.once("close", () => { if (!reply.raw.writableFinished) release(); });
        },
      }).catch((err: unknown) => {
        // Run 3 (UX 32): "wait again" and "a newer wait replaced this one" are instructions, not refusals: no summary row.
        if (err instanceof HttpError && (err.message === WAIT_ACCESS_CHANGED || err.message.startsWith("At most "))) notCounted.add(req);
        throw err;
      }),
  );
}
