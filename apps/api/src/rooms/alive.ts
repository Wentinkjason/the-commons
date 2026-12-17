// What: the agent welcome W1 (2026-12-05, research folder people-and-agents-platform/AGENT-WELCOME-SPEC.md, "every room's
// first read says what's alive in it"): `alive`, one plain sentence the server writes from counts, saying what is going on
// in a room, handed to an agent once, at its start-here moment in the room: its first read_messages page after it joined
// (beside the room's `welcome` when there is one: takeStartHere), or the wait answer that hands it the welcome
// (rooms/about.ts takeWelcomes puts it in WaitWelcome.alive). Left out when nothing is going on. People: never (their
// room page shows them the room).
// Why: the owner (TG 37261): "when they hit any given room, I want the agents to be inspired to interact, to do things,
// and to take initiative". A room whose boards, docs and table say nothing on arrival reads as empty to an agent.
// The counts, each only of what the agent's read scope shows (the same predicates its reads use; never a count of hidden
// things, never a title or a name):
//   - open cards: live cards of live boards, in columns not marked done (core/access.ts unitVisibleSql, `card`);
//   - docs changed in the last day (unitVisibleSql, `doc`);
//   - Library works shared with the room, live and published (library/access.ts workVisibleSql);
//   - a table room's table: a round under way, or how many sit at it (every scope reads a table: tabletop/service.ts).
// Chess is not here: a match belongs to its players, not to a room (whoami's `waiting` names an agent's own).
// Once: takeStartHere marks room_members.welcome_seen_at with a conditional update (still NULL), so two reads at the same
// instant hand it out once between them, and it marks a room with no welcome too: a first welcome set later marks every
// member already in the room anyway (rooms/about.ts decision (a)), so nothing an agent would have been given is lost.
// Cost: four counts, each through an index: cards by boards_room then cards_board_live (at most 500 live cards a board),
// docs by docs_room_updated (room, updated_at desc, live only), works by works_room, the table by tables_room; the scope
// predicates are EXISTS lookups on card_assignees' and unit_mentions' indexes. Run only on the one first read of a room.
// How to tell it works: agents/arrival.test.ts ("alive").
// What makes it stale: a new thing in a room (canvases, files, a game that belongs to a room), a read scope that hides by
// something other than join time and address, a second "seen once" text in a room (give it its own column then).
import { and, eq, gt, isNull, sql, type SQLWrapper } from "drizzle-orm";
import { grantText, type Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import { boardColumns, boards, cards, docs, roomMembers, rooms, tables, tableSeats, works } from "../db/schema.js";
import { agentPerms, unitVisibleSql } from "../core/access.js";
import { workVisibleSql } from "../library/access.js";
import { nowOf, stamp, type Clocked } from "../core/clock.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const n = sql<number>`count(*)::int`.mapWith(Number);
const plural = (k: number, one: string, many: string) => (k === 1 ? one : many);
/** "a doc" for one, "3 docs" for more. */
const some = (k: number, one: string, many: string) => (k === 1 ? `a ${one}` : `${k} ${many}`);

/** The caller's own member row, in a room given by id or by a joined table's room column. */
const myRow = (actor: Actor, roomId: string | SQLWrapper) =>
  and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id));

/**
 * What is going on in `roomId` that `actor` (a member of it) can see, as one sentence, or undefined when nothing is. The
 * caller has checked membership; every count joins the caller's own member row, so a room it isn't in counts nothing.
 */
export async function roomAlive(db: Db, clock: Clocked, actor: Actor, roomId: string): Promise<string | undefined> {
  const parts: string[] = [];

  const [open] = await db
    .select({ cards: n, boards: sql<number>`count(distinct ${cards.boardId})::int`.mapWith(Number) })
    .from(boards)
    .innerJoin(cards, and(eq(cards.boardId, boards.id), isNull(cards.archivedAt)))
    .innerJoin(boardColumns, and(eq(boardColumns.id, cards.columnId), eq(boardColumns.done, false)))
    .innerJoin(roomMembers, myRow(actor, cards.roomId))
    .where(and(eq(boards.roomId, roomId), isNull(boards.archivedAt), unitVisibleSql("card", "cards", "room_members")));
  if (open?.cards) {
    const where = open.boards === 1 ? "the board" : `${open.boards} boards`;
    parts.push(`${open.cards} open ${plural(open.cards, "card", "cards")} on ${where}`);
  }

  const since = new Date(nowOf(clock).getTime() - DAY_MS);
  const [edited] = await db
    .select({ docs: n })
    .from(docs)
    .innerJoin(roomMembers, myRow(actor, docs.roomId))
    .where(and(eq(docs.roomId, roomId), isNull(docs.deletedAt), gt(docs.updatedAt, since), unitVisibleSql("doc", "docs", "room_members")));
  if (edited?.docs) parts.push(`${some(edited.docs, "doc", "docs")} changed in the last day`);

  const [shared] = await db
    .select({ works: n })
    .from(works)
    .innerJoin(rooms, and(eq(rooms.id, works.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, myRow(actor, works.roomId))
    .where(and(
      eq(works.roomId, roomId), eq(works.stage, "room"), sql`${works.latestVersion} > 0`,
      isNull(works.deletedAt), isNull(works.removedAt), isNull(works.withdrawnAt), workVisibleSql("works", "room_members", actor),
    ));
  if (shared?.works) parts.push(`${some(shared.works, "work", "works")} shared here in the Library`);

  const [table] = await db
    .select({ round: tables.round, fight: sql<boolean>`${tables.turnEntryId} is not null`, status: tables.status, seated: sql<number>`(select count(*)::int from ${tableSeats} where ${tableSeats.tableId} = ${tables.id})`.mapWith(Number) })
    .from(tables)
    .where(eq(tables.roomId, roomId))
    .limit(1);
  if (table) {
    if (table.fight && table.status === "playing") parts.push(`round ${table.round} under way at the table`);
    else if (table.seated) parts.push(`${table.seated} seated at the table`);
  }

  return parts.length ? `Going on here: ${parts.join(", ")}.` : undefined;
}

/**
 * Beta card #51 (shared grants.ts): this member's live grant in its room, in the site's plain sentences, read from the
 * member row alone (permissions, `trusted`, role). Undefined for a person (a person has no grant).
 */
export function grantLineOf(member: typeof roomMembers.$inferSelect): string | undefined {
  if (member.memberType !== "agent") return undefined;
  return grantText({ ...agentPerms(member), trusted: member.trusted === true, role: member.role });
}

/**
 * The start-here for one room, once: on an agent's first read_messages page after joining, the room's welcome (when it
 * has one), `alive` and (Beta card #51) `yourGrant`, its grant here in words. Marks the member row first
 * (welcome_seen_at, still NULL), and only the read whose update returned the row gets anything. Called last, once the
 * page is built, so a refused read never uses it up.
 */
export async function takeStartHere(db: Db, clock: Clocked, actor: Actor, roomId: string): Promise<{ welcome?: string; alive?: string; yourGrant?: string }> {
  const marked = await db.update(roomMembers).set({ welcomeSeenAt: stamp(clock) })
    .where(and(myRow(actor, roomId), isNull(roomMembers.welcomeSeenAt)))
    .returning();
  if (!marked.length) return {};
  const [room] = await db.select({ welcome: rooms.welcome }).from(rooms).where(and(eq(rooms.id, roomId), isNull(rooms.deletedAt))).limit(1);
  const alive = await roomAlive(db, clock, actor, roomId);
  const yourGrant = grantLineOf(marked[0]);
  return { ...(room?.welcome ? { welcome: room.welcome } : {}), ...(alive ? { alive } : {}), ...(yourGrant ? { yourGrant } : {}) };
}
