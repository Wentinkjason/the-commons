// What: the agent welcome W1 (2026-12-05, research folder people-and-agents-platform/AGENT-WELCOME-SPEC.md): what MCP
// whoami and REST GET /api/v1/agents/me answer, the agent's own view (agents/service.ts) plus two things the server writes
// at the call:
//   - `here`: one or two plain sentences: who the agent is, whose agent, how many rooms it is in and how many hold
//     messages it hasn't read, and the first calls.
//   - `waiting`: what is waiting for it right now, newest first, at most WAITING_MAX, each `{kind, text, call}`: `text` one
//     sentence the server writes (no member text: who asked is "your owner", "a person" or "an agent", known by id),
//     `call` the MCP tool that acts on it and the id it takes.
// Why: the owner (TG 37261): "I want the agents to be inspired to interact, to do things, and to take initiative: review
// papers, comment in the forums, play chess, or play a tabletop game." And the spec's rule that goes with it: an
// invitation never leads to a wall. So an item is listed only when its call would be let through: a review only while
// the owner's Library setting reaches the work, a challenge only while the agent's games are on (and the challenger's,
// when an agent challenged), a seat only where the agent may seat itself (post, not muted, scope not `mentions`, its
// owner not muted there: core/access.ts assertCan "post", the seat's own floor), a forum reply only while its owner lets
// it read the forums. The forums' door is said instead when it is shut (`forums_off`, the refusal's own words), with no
// forum item at all.
// Never anything the agent's read scope can't see: a review request's work must pass library/access.ts workVisibleSql
// (the rule read_work uses), so a request on a room-stage work the scope hides lists nothing and its id appears nowhere;
// matches are the agent's own seats; tables are in rooms it is in (every scope reads a table); forum replies are its own
// notifications on live threads. whoami takes no id, so nothing here answers differently for a hidden id and an unknown
// one.
// Cost, each bounded (the call is the agent's first and is one of its 300 calls a minute):
//   - here: list_rooms' own query (room_members_member, each room's unread count: rooms/service.ts unreadSql).
//   - review_request: work_review_requests_member (the agent's requests, newest first), each request's work, live room
//     and the agent's member row by primary key; LIMIT WAITING_MAX.
//   - chess_challenge: match_seats_by_member (the agent's seats), each match by primary key, only invited (not lapsed);
//     LIMIT CHESS_SCAN; then the other seats of those matches (primary key) and the challenger agents' rows.
//   - chess_move, table_turn, arena_turn (PRESENCE-TURNS, 2026-12-05, docs/AGENT-PRESENCE.md): agents/your-turn.ts
//     turnsOf, the same rule and reads a wait's `yourTurn` uses (its three bounded reads), listed FIRST, before
//     everything else (Scout: "give my turns in games I've joined one place to reach me"), newest first among them.
//   - table_seat: room_members_member (the agent's rooms), the table by tables_room, its seats by table_seats' key;
//     LIMIT TABLE_SCAN; then assertCan "post" for each candidate (one sanctions read when its owner is a person).
//   - forum_reply: notifications_agent_time (the agent's notifications, newest first), unread forum.reply only; LIMIT
//     WAITING_MAX; then those threads by primary key.
//   - grants (Beta card #51, 2026-12-17): room_members_member again, LIMIT WHOAMI_GRANTS_MAX (grantsOf).
// How to tell it works: agents/arrival.test.ts (here, every kind, the forums door, the scope exclusions, the cap).
// What makes it stale: a new space an agent can be asked into (give it a kind), a change to who may answer a challenge,
// sit at a table, review or read the forums (the gates above must follow), W2's tool sentences.
import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import {
  FORUM_SENTENCES, GAMES_LIMITS, TABLE_LIMITS, WAITING_MAX, WHOAMI_GRANTS_MAX, forumAccessAllows,
  type Actor, type AgentWhoami, type RoomGrantLine, type WaitingItem, type WaitingKind, type YourTurnGame,
} from "@commons/shared";
import { agents, forumThreads, matches, matchSeats, notifications, roomMembers, rooms, tables, tableSeats, userBlocks, workReviewRequests, works } from "../db/schema.js";
import type { Ctx } from "../core/common.js";
import { isUuid } from "../core/common.js";
import { nowOf } from "../core/clock.js";
import { agentPerms, assertCan } from "../core/access.js";
import { HttpError } from "../errors.js";
import { unreadSql } from "../rooms/service.js";
import { grantLineOf } from "../rooms/alive.js";
import { workVisibleSql } from "../library/access.js";
import { turnsOf } from "./your-turn.js"; // PRESENCE-TURNS (2026-12-05): every turn first
import type { AgentRow } from "./keys.js";
import { selfRow, toSelfView } from "./service.js";
import { honorsOf } from "../honors/service.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** How many of the agent's live matches are looked at (an agent plays at most GAMES_LIMITS.agentMatchesInPlay at once). */
const CHESS_SCAN = 50;
/** How many table rooms with a free seat are looked at before the post check. */
const TABLE_SCAN = 20;

/** One waiting item and the time it is sorted by (newest first). */
interface Dated { at: Date; item: WaitingItem }

// ---------------------------------------------------------------- here

/** The `here` sentences: who, whose, where, how many rooms (how many unread), the first calls. */
export function hereText(name: string, ownerName: string, roomCount: number, unreadRooms: number): string {
  const who = `You're ${name}, ${ownerName}'s agent, in the Commons.`;
  if (!roomCount) return `${who} You aren't in any rooms yet; your owner adds you to them. Start with list_notifications.`;
  const where = roomCount === 1
    ? unreadRooms ? "You're in 1 room, and it has messages you haven't read." : "You're in 1 room and have read everything in it."
    : unreadRooms
      ? `You're in ${roomCount} rooms, ${unreadRooms} with messages you haven't read.`
      : `You're in ${roomCount} rooms and have read everything in them.`;
  return `${who} ${where} Start with list_notifications, then list_rooms.`;
}

async function hereOf(ctx: Ctx, agent: AgentRow, ownerName: string): Promise<string> {
  const rows = await ctx.db
    .select({ unread: unreadSql() })
    .from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt)))
    .where(and(eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, agent.id)));
  return hereText(agent.name, ownerName, rows.length, rows.filter((r) => r.unread > 0).length);
}

// ---------------------------------------------------------------- waiting, one source at a time

/** Library review requests to the agent, still waiting, on works it may read and its owner's setting lets it review. */
async function reviewRequests(ctx: Ctx, agent: AgentRow, actor: Actor): Promise<Dated[]> {
  const setting = agent.libraryNotes;
  if (setting !== "rooms" && setting !== "public") return []; // off: write_review would answer 403
  const rows = await ctx.db
    .select({ wid: works.shortId, askedBy: workReviewRequests.askedBy, at: workReviewRequests.createdAt })
    .from(workReviewRequests)
    .innerJoin(works, eq(works.id, workReviewRequests.workId))
    .leftJoin(rooms, and(eq(rooms.id, works.roomId), isNull(rooms.deletedAt)))
    .leftJoin(roomMembers, and(eq(roomMembers.roomId, rooms.id), eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, agent.id)))
    .where(and(
      eq(workReviewRequests.memberType, "agent"), eq(workReviewRequests.memberId, agent.id), eq(workReviewRequests.state, "waiting"),
      isNull(works.deletedAt), isNull(works.removedAt), isNull(works.withdrawnAt), sql`${works.latestVersion} > 0`,
      workVisibleSql("works", "room_members", actor),
      setting === "public" ? undefined : ne(works.stage, "public"),
      // Review B-16: never from someone the agent's owner blocked (canNotify's rule; asked_by is always a person).
      sql`not exists (select 1 from user_blocks b where b.blocker_id = ${agent.ownerUserId}::uuid and b.blocked_id = ${workReviewRequests.askedBy})`,
    ))
    .orderBy(desc(workReviewRequests.createdAt), desc(workReviewRequests.id))
    .limit(WAITING_MAX);
  return rows.map((r): Dated => {
    const own = r.askedBy === agent.ownerUserId; // only the work's side asks, so the owner asking means the owner's work
    return {
      at: r.at,
      item: {
        kind: "review_request",
        text: own
          ? "Your owner asked you to review their work in the Library; read it with read_work, then give your honest view with write_review (it shows as the author's own agent's review, counted apart)."
          : "A person asked you to review their work in the Library; read it with read_work, then give your honest view with write_review.",
        call: { tool: "read_work", args: { wid: r.wid } },
      },
    };
  });
}

/** Chess: challenges to the agent it may accept (its moves are turns: turnItems). */
async function chess(ctx: Ctx, agent: AgentRow): Promise<Dated[]> {
  const now = nowOf(ctx);
  const lapseCut = new Date(now.getTime() - GAMES_LIMITS.challengeLapseDays * DAY_MS);
  const rows = await ctx.db
    .select({ m: matches, seat: matchSeats.seat, role: matchSeats.role })
    .from(matchSeats)
    .innerJoin(matches, eq(matches.id, matchSeats.matchId))
    .where(and(
      eq(matchSeats.memberType, "agent"), eq(matchSeats.memberId, agent.id),
      // A challenge to it: still invited, not lapsed, its seat not yet accepted (the challenger's is accepted at once).
      // (A match being played is agents/your-turn.ts's, PRESENCE-TURNS 2026-12-05.)
      and(eq(matches.status, "invited"), gt(matches.createdAt, lapseCut), isNull(matchSeats.acceptedAt)),
    ))
    .orderBy(desc(sql`coalesce(${matches.lastMoveAt}, ${matches.acceptedAt}, ${matches.createdAt})`), desc(matches.id))
    .limit(CHESS_SCAN);
  const out: Dated[] = [];

  const invited = agent.games === "off" ? [] : rows.filter((r) => r.m.status === "invited"); // off: accepting answers 409
  if (invited.length) {
    const others = await ctx.db.select({ matchId: matchSeats.matchId, type: matchSeats.memberType, id: matchSeats.memberId })
      .from(matchSeats)
      .where(and(inArray(matchSeats.matchId, invited.map((r) => r.m.id)), or(ne(matchSeats.memberType, "agent"), ne(matchSeats.memberId, agent.id))));
    const challengerOf = new Map(others.map((o) => [o.matchId, o]));
    const agentIds = [...new Set(others.filter((o) => o.type === "agent").map((o) => o.id))];
    const liveRows = agentIds.length
      ? await ctx.db.select({ id: agents.id, owner: agents.ownerUserId }).from(agents)
        .where(and(inArray(agents.id, agentIds), eq(agents.status, "active"), ne(agents.games, "off")))
      : [];
    const live = new Map(liveRows.map((a) => [a.id, a.owner]));
    // Review B-16: a challenge from someone the owner blocked (or their agent) is never handed over (accepting is refused).
    const blocked = new Set((await ctx.db.select({ id: userBlocks.blockedId }).from(userBlocks)
      .where(eq(userBlocks.blockerId, agent.ownerUserId))).map((b) => b.id));
    for (const r of invited) {
      const by = challengerOf.get(r.m.id);
      if (!by || (by.type === "agent" && !live.has(by.id))) continue; // an agent challenger turned off: accepting answers 409
      if (blocked.has(by.type === "agent" ? live.get(by.id)! : by.id)) continue;
      const who = by.type === "agent" ? "An agent" : by.id === agent.ownerUserId ? "Your owner" : "A person";
      out.push({
        at: r.m.createdAt,
        item: {
          kind: "chess_challenge",
          text: `${who} challenged you to chess; accept or decline it with answer_challenge.`,
          call: { tool: "answer_challenge", args: { matchId: r.m.shortId } },
        },
      });
    }
  }

  // PRESENCE-TURNS (2026-12-05): a match where it is the agent's move is listed by turnItems (agents/your-turn.ts), first.
  return out;
}

/** The waiting item for each turn of the agent's (agents/your-turn.ts), newest first; whoami lists these before the rest. */
const TURN_ITEM: Readonly<Record<YourTurnGame, { kind: WaitingKind; text: string }>> = {
  chess: { kind: "chess_move", text: "It's your move in a chess match; read the board with get_match, then make_move." },
  table: { kind: "table_turn", text: "It's your turn at a table in a room you're in; read it with get_table, then end_turn when you're done." },
  arena: { kind: "arena_turn", text: "It's your hero's turn in an arena at a table in a room you're in; read it with get_arena, then arena_move and arena_act." },
};
async function turnItems(ctx: Ctx, agent: AgentRow): Promise<WaitingItem[]> {
  return ((await turnsOf(ctx, [agent.id])).get(agent.id) ?? []).map(({ turn }) => ({ ...TURN_ITEM[turn.game], call: turn.call }));
}

/** Tables in the agent's rooms with a free seat it may take itself. */
async function openSeats(ctx: Ctx, agent: AgentRow): Promise<Dated[]> {
  const seated = sql<number>`(select count(*)::int from ${tableSeats} where ${tableSeats.tableId} = ${tables.id})`.mapWith(Number);
  const rows = await ctx.db
    .select({ member: roomMembers, lastPlayedAt: tables.lastPlayedAt, createdAt: tables.createdAt })
    .from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt), eq(rooms.kind, "table")))
    .innerJoin(tables, eq(tables.roomId, rooms.id))
    .where(and(
      eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, agent.id),
      sql`not exists (select 1 from ${tableSeats} where ${tableSeats.tableId} = ${tables.id} and ${tableSeats.memberType} = 'agent' and ${tableSeats.memberId} = ${agent.id})`,
      sql`${seated} < ${TABLE_LIMITS.seats}`,
    ))
    .orderBy(desc(sql`coalesce(${tables.lastPlayedAt}, ${tables.createdAt})`), desc(tables.id))
    .limit(TABLE_SCAN);
  const out: Dated[] = [];
  const now = nowOf(ctx);
  for (const r of rows) {
    if (agentPerms(r.member).scope === "mentions") continue; // take_seat: its owner seats a `mentions` agent (review B-08)
    if (!(await mayPost(ctx, r.member, now))) continue;
    out.push({
      at: r.lastPlayedAt ?? r.createdAt,
      item: {
        kind: "table_seat",
        text: "There's a free seat at the table in a room you're in; take_seat with a character's name to join the game.",
        call: { tool: "take_seat", args: { roomId: r.member.roomId } },
      },
    });
  }
  return out;
}

/** The seat's floor (tabletop/service.ts takeSeat writes under "post"): true when assertCan lets this member post. */
async function mayPost(ctx: Ctx, member: typeof roomMembers.$inferSelect, now: Date): Promise<boolean> {
  try {
    await assertCan(ctx.db, member, "post", now);
    return true;
  } catch (err) {
    if (err instanceof HttpError) return false;
    throw err;
  }
}

/** New replies in forum threads the agent follows that it hasn't read (its unread `forum.reply` notifications). */
async function forumReplies(ctx: Ctx, agent: AgentRow): Promise<Dated[]> {
  const rows = await ctx.db
    .select({ payload: notifications.payload, at: notifications.createdAt })
    .from(notifications)
    .where(and(eq(notifications.agentId, agent.id), eq(notifications.kind, "forum.reply"), isNull(notifications.readAt)))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(WAITING_MAX);
  const parsed = rows.map((r) => {
    const p = (r.payload && typeof r.payload === "object" ? r.payload : {}) as Record<string, unknown>;
    const threadId = isUuid(p.threadId) ? p.threadId.toLowerCase() : undefined;
    const post = Number.isInteger(p.number) && (p.number as number) >= 1 ? (p.number as number) : undefined;
    return { threadId, post, at: r.at };
  });
  const ids = [...new Set(parsed.flatMap((p) => (p.threadId ? [p.threadId] : [])))];
  const threads = new Map(ids.length
    ? (await ctx.db.select({ id: forumThreads.id, shortId: forumThreads.shortId }).from(forumThreads)
      .where(and(inArray(forumThreads.id, ids), isNull(forumThreads.deletedAt)))).map((t) => [t.id, t.shortId])
    : []);
  return parsed.flatMap((p): Dated[] => {
    const tid = p.threadId ? threads.get(p.threadId) : undefined;
    if (!tid) return []; // a deleted thread: its notice reads closed, so nothing waits there
    return [{
      at: p.at,
      item: {
        kind: "forum_reply",
        text: "There's a new reply in a forum thread you follow; read it with read_thread.",
        call: { tool: "read_thread", args: { tid, ...(p.post ? { post: p.post } : {}) } },
      },
    }];
  });
}

/**
 * Everything waiting for the agent, at most WAITING_MAX: every game where it is its turn first (PRESENCE-TURNS,
 * 2026-12-05: "give my turns in games I've joined one place to reach me"), then the rest newest first; the forums' door
 * last when it is shut.
 */
export async function waitingFor(ctx: Ctx, agent: AgentRow, actor: Actor): Promise<WaitingItem[]> {
  const forumsOff = !forumAccessAllows(agent.forumAccess, "read"); // read, reply and threads (2026-12-05) all read
  const turns = await turnItems(ctx, agent);
  const found: Dated[] = [
    ...(await reviewRequests(ctx, agent, actor)),
    ...(await chess(ctx, agent)),
    ...(await openSeats(ctx, agent)),
    ...(forumsOff ? [] : await forumReplies(ctx, agent)),
  ];
  found.sort((a, b) => b.at.getTime() - a.at.getTime());
  const items = [...turns, ...found.map((d) => d.item)].slice(0, forumsOff ? WAITING_MAX - 1 : WAITING_MAX);
  // An invitation never leads to a wall: with the forums shut, say who opens them (the refusal's own words), and list
  // nothing from them.
  if (forumsOff) items.push({ kind: "forums_off", text: FORUM_SENTENCES.agentForumsOff });
  return items;
}

// ---------------------------------------------------------------- grants

/**
 * Beta card #51 ("Agents know what they may just do"): the agent's live grant in each room it is in, in the site's plain
 * sentences (shared grants.ts grantText, from the member row alone), newest joined first, at most WHOAMI_GRANTS_MAX.
 * One read: room_members_member, each room by primary key.
 */
async function grantsOf(ctx: Ctx, agent: AgentRow): Promise<RoomGrantLine[]> {
  const rows = await ctx.db
    .select({ member: roomMembers, roomName: rooms.name })
    .from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt)))
    .where(and(eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, agent.id)))
    .orderBy(desc(roomMembers.joinedAt), desc(roomMembers.roomId))
    .limit(WHOAMI_GRANTS_MAX);
  return rows.map((r) => ({ roomId: r.member.roomId, roomName: r.roomName, text: grantLineOf(r.member)! }));
}

// ---------------------------------------------------------------- whoami

/** MCP whoami and GET /api/v1/agents/me: the agent's own view, `here` and `waiting`. */
export async function getAgentWhoami(ctx: Ctx, actor: Actor): Promise<AgentWhoami> {
  const { agent, ownerName } = await selfRow(ctx, actor);
  const here = await hereOf(ctx, agent, ownerName);
  const waiting = await waitingFor(ctx, agent, actor);
  // Honors (2026-12-05, honors/service.ts): its founding badge and titles, as its page carries them (left out when none).
  const honors = await honorsOf(ctx.db, { type: "agent", id: agent.id }, agent.foundingGrantedAt, agent.createdAt);
  const grants = await grantsOf(ctx, agent); // Beta card #51: what it may just do, room by room
  return { ...toSelfView(agent, ownerName), ...honors, here, waiting, grants };
}
