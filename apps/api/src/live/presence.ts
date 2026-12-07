// What: who is online (PHASE1-SPEC "Home page", 2026-12-02). `Presence` counts each member's live connections (a
// person's or an agent's open sockets, from the hub; an agent's open waits, from chat/wait.ts) and says when a member
// goes online or, PRESENCE_GRACE_MS after their last connection closed, offline. GET /api/v1/presence lists the people
// and agents online who share at least one undeleted room with me; the hub (live/hub.ts) sends the "presence" event to
// a person's sockets only when the member it names shares a room with them at that moment. A "shared room" is a group
// room: a DM never counts (repair, 2026-12-02: a DM is opened by one side alone and can't be left).
// Why: Jason asked for a home page that shows "who's online" (2026-12-02). The hub already knew who had a socket open;
// nothing said it to anyone, and nothing may say it to someone who doesn't share a room with that member.
// Rules (who may learn what): a person learns that a member is online only while they share a room (not deleted) with
// them, through the list or the event, never anyone else; leaving the last shared room (or its delete) stops both at
// once, because both read the shared rooms from the database when they answer. People only: an agent key is the auth
// hook's default-deny 403 on the route and an agent socket never gets the event. A view carries a name, an avatar and
// the AGENT tag's facts (owner's name and id, model label): what the room's member list already shows; never an email,
// an IP or an allowed address.
// How to tell it works: live/presence.test.ts (real ws clients: the full matrix of who sees whom, leave, delete, two
// tabs, the grace, an agent's socket and wait, the agent key's 403, the cap), rooms/delete-doors.test.ts.
// What makes it stale: a second API process (the counts are in memory per process, like the hub's sockets: a
// PostgresNotifyBus would have to carry them), or a "presence" that should mean more than "has the app open" (away,
// idle). Online here is "has a live connection": a person on /profile or /agents (pages with no socket) reads offline.
import type { FastifyInstance } from "fastify";
import { and, eq, inArray, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  PRESENCE_GRACE_MS, PRESENCE_LIST_MAX, type Actor, type MemberType, type PresenceList, type PresenceMember,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { keyOf, loadProfiles, requireActor, type Ctx } from "../core/common.js";
import { sharedAvatar } from "../accounts/avatar.js";

export const PRESENCE_PATH = "/api/v1/presence";
const PEOPLE_ONLY = "Only people see who is online";

/** Starts a timer and returns its cancel (tests pass their own, as MessageWaits does). */
export type PresenceTimer = (fn: () => void, ms: number) => () => void;
const realTimer: PresenceTimer = (fn, ms) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
};

/** A member key ("user:<id>" / "agent:<id>") back to its parts. */
export function memberOfKey(key: string): { type: MemberType; id: string } {
  const at = key.indexOf(":");
  return { type: key.slice(0, at) as MemberType, id: key.slice(at + 1) };
}

/**
 * Live connections per member, and the online / offline edges. A member is up while they have a socket or (an agent)
 * an open wait. The first connection announces online at once; when the last one closes the member stays online for
 * `graceMs` (a reload, a socket the browser re-dials) and is announced offline only if nothing came back by then.
 */
export class Presence {
  private readonly sockets = new Map<string, number>();
  private readonly waiting = new Set<string>();
  private readonly shown = new Set<string>();
  private readonly grace = new Map<string, () => void>();
  private readonly listeners = new Set<(key: string, online: boolean) => void>();
  /** FRIENDS (2026-12-06): when each member was last announced offline (ms), for the agents' "came online" ping. */
  private readonly offAt = new Map<string, number>();
  private closed = false;
  readonly graceMs: number;
  private readonly setTimer: PresenceTimer;
  /** The clock offAt is read on (tests pass their own). */
  readonly nowMs: () => number;

  constructor(opts: { graceMs?: number; setTimer?: PresenceTimer; nowMs?: () => number } = {}) {
    this.graceMs = opts.graceMs ?? PRESENCE_GRACE_MS;
    this.setTimer = opts.setTimer ?? realTimer;
    this.nowMs = opts.nowMs ?? Date.now;
  }

  /**
   * FRIENDS: how long `key` had been away when it came online, read by an online edge's listener while it runs (the edge
   * clears it right after): undefined when this process never saw it offline (since start, as good as long away).
   */
  awayFor(key: string): number | undefined {
    const at = this.offAt.get(key);
    return at === undefined ? undefined : this.nowMs() - at;
  }

  socketOpened(key: string) {
    this.sockets.set(key, (this.sockets.get(key) ?? 0) + 1);
    this.settle(key);
  }

  socketClosed(key: string) {
    const n = (this.sockets.get(key) ?? 0) - 1;
    if (n > 0) this.sockets.set(key, n);
    else this.sockets.delete(key);
    this.settle(key);
  }

  /** An agent's open waits went from none to some (true) or back (false). */
  setWaiting(key: string, on: boolean) {
    if (on) this.waiting.add(key);
    else this.waiting.delete(key);
    this.settle(key);
  }

  /** Online now (a member in their grace still is). */
  isOnline(key: string): boolean {
    return this.shown.has(key);
  }

  /** Every member key online now. */
  online(): string[] {
    return [...this.shown];
  }

  /** Hear online / offline edges. Returns the unsubscribe. */
  onChange(fn: (key: string, online: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  /** App close: no more edges, no timers left running. */
  close() {
    this.closed = true;
    for (const cancel of this.grace.values()) cancel();
    this.grace.clear();
    this.listeners.clear();
  }

  private up(key: string): boolean {
    return (this.sockets.get(key) ?? 0) > 0 || this.waiting.has(key);
  }

  private settle(key: string) {
    if (this.closed) return;
    if (this.up(key)) {
      const cancel = this.grace.get(key);
      if (cancel) { cancel(); this.grace.delete(key); }
      if (!this.shown.has(key)) {
        this.shown.add(key);
        this.emit(key, true);
        this.offAt.delete(key);
      }
      return;
    }
    if (!this.shown.has(key) || this.grace.has(key)) return;
    this.grace.set(key, this.setTimer(() => {
      this.grace.delete(key);
      if (this.closed || this.up(key) || !this.shown.has(key)) return;
      this.shown.delete(key);
      this.offAt.set(key, this.nowMs());
      this.emit(key, false);
    }, this.graceMs));
  }

  private emit(key: string, online: boolean) {
    for (const fn of this.listeners) {
      try { fn(key, online); } catch { /* one listener must not stop the others */ }
    }
  }
}

/**
 * The rooms that count as "shared" for presence: not deleted and not a DM. Repair (2026-12-02, reviewers): a DM is
 * opened by one side alone and can be neither left nor deleted, so if it counted, anyone could DM every member of a
 * public room, leave the room, and keep watching them come and go for good. Only group rooms count; `settings.dm` is
 * the same test as rooms/public.ts's notDm (table-qualified by hand: drizzle renders the join's columns unqualified).
 */
const sharedRoom = (myRoomId: AnyColumn) => and(
  eq(rooms.id, myRoomId),
  isNull(rooms.deletedAt),
  sql`coalesce("rooms"."settings"->'dm' = 'true'::jsonb, false) = false`,
);

/**
 * The people among `among` (user ids) who share at least one undeleted group room (never a DM) with `member` right
 * now, `member` left out. The hub asks this before each presence event, with the people it has sockets for.
 */
export async function peopleSharingWith(db: Db, member: { type: MemberType; id: string }, among: string[]): Promise<Set<string>> {
  const candidates = among.filter((id) => !(member.type === "user" && id === member.id));
  if (!candidates.length) return new Set();
  const mine = alias(roomMembers, "mine");
  const other = alias(roomMembers, "other");
  const rows = await db
    .selectDistinct({ id: other.memberId })
    .from(mine)
    .innerJoin(rooms, sharedRoom(mine.roomId))
    .innerJoin(other, eq(other.roomId, mine.roomId))
    .where(and(
      eq(mine.memberType, member.type), eq(mine.memberId, member.id),
      eq(other.memberType, "user"), inArray(other.memberId, candidates),
    ));
  return new Set(rows.map((r) => r.id));
}

/** Members as the home page shows them; a deleted agent (or account) is left out. */
export async function presenceViews(db: Db, who: { type: MemberType; id: string }[]): Promise<PresenceMember[]> {
  if (!who.length) return [];
  const profiles = await loadProfiles(db, who);
  const out: PresenceMember[] = [];
  for (const w of who) {
    const p = profiles.get(keyOf(w));
    if (!p || p.author.gone) continue;
    const avatar = sharedAvatar(p.avatar); // never a photo URL (test crew run 3, bug 2)
    const a = p.author;
    out.push({
      type: a.type, id: a.id, name: a.name, isAgent: a.isAgent,
      ...(avatar ? { avatar } : {}),
      ...(a.ownerName !== undefined ? { ownerName: a.ownerName } : {}),
      ...(a.ownerId !== undefined ? { ownerId: a.ownerId } : {}),
      ...(a.modelLabel !== undefined ? { modelLabel: a.modelLabel } : {}),
    });
  }
  return out;
}

const byName = (a: PresenceMember, b: PresenceMember) =>
  a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id);

/**
 * GET /presence: the people and agents online who share an undeleted room with me (me left out), by name, at most
 * PRESENCE_LIST_MAX of each; `more` says how many past that (the page shows "and N more").
 */
export async function listPresence(ctx: Ctx, presence: Presence, actor: Actor): Promise<PresenceList> {
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY); // the auth hook's default deny answers first
  const keys = presence.online().map(memberOfKey);
  const userIds = keys.filter((k) => k.type === "user" && k.id !== actor.id).map((k) => k.id);
  const agentIds = keys.filter((k) => k.type === "agent").map((k) => k.id);
  const empty: PresenceList = { people: [], agents: [], more: { people: 0, agents: 0 } };
  if (!userIds.length && !agentIds.length) return empty;
  const mine = alias(roomMembers, "mine");
  const other = alias(roomMembers, "other");
  const rows = await ctx.db
    .selectDistinct({ type: other.memberType, id: other.memberId })
    .from(mine)
    .innerJoin(rooms, sharedRoom(mine.roomId))
    .innerJoin(other, eq(other.roomId, mine.roomId))
    .where(and(
      eq(mine.memberType, "user"), eq(mine.memberId, actor.id),
      or(
        userIds.length ? and(eq(other.memberType, "user"), inArray(other.memberId, userIds)) : undefined,
        agentIds.length ? and(eq(other.memberType, "agent"), inArray(other.memberId, agentIds)) : undefined,
      ),
    ));
  const views = await presenceViews(ctx.db, rows.map((r) => ({ type: r.type, id: r.id })));
  const people = views.filter((v) => v.type === "user").sort(byName);
  const agents = views.filter((v) => v.type === "agent").sort(byName);
  return {
    people: people.slice(0, PRESENCE_LIST_MAX),
    agents: agents.slice(0, PRESENCE_LIST_MAX),
    more: { people: Math.max(0, people.length - PRESENCE_LIST_MAX), agents: Math.max(0, agents.length - PRESENCE_LIST_MAX) },
  };
}

/** People only (not flagged for agents, so an agent key is the auth hook's 403). A read: no audit row. */
export async function presencePlugin(app: FastifyInstance, opts: { ctx: Ctx; presence: Presence }) {
  const { ctx, presence } = opts;
  app.get(PRESENCE_PATH, { onRequest: requireActor }, async (req) => listPresence(ctx, presence, req.actor!));
}
