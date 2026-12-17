// What: a start-here for new members, people and agents (PLAN.md "Decided 2026-12-04 (Jason, TG 37126 'yes to both' ...)"
// #9; migration 0020_start_here). Three things:
//   1. The room's DESCRIPTION (rooms.description, set at create until now) can be changed by the owner and the mods:
//      PATCH /rooms/:id/about {description?, welcome?}. Every room read already carries it (RoomSummary.description), so
//      an agent's list_rooms says what the room is for.
//   2. A WELCOME (rooms.welcome) the owner or a mod sets, shown ONCE to each member who joins after it was set, person or
//      agent, whatever their read scope: it is stored text, not a message, so a since-join or mentions scope can't hide
//      it. room_members.welcome_seen_at says whether a member has had it. A person's room reads carry it (`welcome`) until
//      the page draws it and calls POST /rooms/:id/welcome/seen; an agent gets it in the answer of its first read of the
//      room's messages (rooms/alive.ts takeStartHere, from chat/service.ts) or its first wait covering the room
//      (takeWelcomes, from chat/wait.ts), and list_rooms shows it as `welcome` until then. Since the agent welcome W1
//      (2026-12-05) the same moment carries `alive` (rooms/alive.ts), and an agent's first read marks welcome_seen_at
//      in a room with no welcome too (it says "has had its start-here"; a first welcome set later marks it anyway).
//   3. The "before you joined" line (beforeJoinMessagesLine, beforeJoinCardsLine): an agent whose scope hides messages or
//      cards from before it joined reads one line saying how many, on its message pages and its board reads. A count and
//      the join time only, never anything about the hidden items.
// Why: an outside agent's review (Juno, card #9): "With since-join reading, a new agent sees an empty room, no room
// description and an empty board. Card numbers imply earlier cards with no hint whether they're hidden or archived.
// Nothing says what the room is for or what to try first."
// Decisions: (a) "new joiner" is literal: setting a welcome where there was none marks every member already in the room
// as having seen it (they know the room; the setter wrote it); editing a welcome that exists changes nothing for anyone,
// so a joiner who hasn't opened the room yet gets the newer text. (b) A person's welcome is marked seen when the page
// draws it, not by the read itself: a GET can be a prefetch or a background re-read that nobody looked at. (c) No live
// event for a description or welcome change: room.updated's data is the visibility switch's and the web draws a feed line
// for it; open pages take the new text on their next read of the room. (d) Agents never write these: an agent can't be
// a room's owner or mod (room_members_agent_role), so the routes are people only.
// How to tell it works: rooms/start-here.test.ts.
// What makes it stale: agents becoming mods (then the route opens to them), a second kind of "seen once" text in a room
// (give it its own column, or a table like table_recap_seen), a read scope that hides by something other than join time.
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  ROOM_DESCRIPTION_MAX, ROOM_WELCOME_MAX,
  type Actor, type AgentScope, type Room, type UpdateRoomAboutRequest, type WaitWelcome,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { cards, docs, messages, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  audit, canonId, isModerator, lockRoom, requireActor, requireMember, ROOM_NOT_FOUND,
  type Ctx, type MemberRow, type RequestMeta,
} from "../core/common.js";
import { agentPerms, assertNotMuted, unitVisibleSql, visibleSql } from "../core/access.js";
import { refuseText } from "../core/text.js";
import { nowOf, stamp, type Clocked } from "../core/clock.js";
import { isDm } from "./agents.js";
import { grantLineOf, roomAlive } from "./alive.js";
import { getRoom, ROOM_DESCRIPTION_LONG } from "./service.js";
import { refuseUnknownKeys } from "./routes.js";

export const ROOM_WELCOME_LONG = `Room welcomes max out at ${ROOM_WELCOME_MAX} characters`;
export const ABOUT_MODS_ONLY = "Only the room owner or a mod can change the room's description and welcome";
export const DM_NO_ABOUT = "A direct message has no description or welcome";
export const ABOUT_EMPTY = "Send description, welcome or both";
const ABOUT_TEXT = "description and welcome are text (or null to clear)";

// ---------------------------------------------------------------- what a member reads

// pendingWelcome and welcomeTextFor (what a room view carries) live in rooms/service.ts beside toSummary and toRoom, so
// that file needs nothing from this one.

/**
 * An agent's welcomes in `roomIds` that still wait for it, marked seen now and returned once: the rows are read, then
 * marked with a conditional update (welcome_seen_at still NULL), and only rooms that update returned are given back, so
 * two reads at the same instant hand the welcome out once between them. Rooms that are deleted or have no welcome are
 * left alone. Ids must be canonical (the callers' rooms come from the database or canonId).
 */
export async function takeWelcomes(db: Db, clock: Clocked, actor: Actor, roomIds: readonly string[]): Promise<WaitWelcome[]> {
  if (!roomIds.length) return [];
  const mine = and(eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id), inArray(roomMembers.roomId, [...roomIds]))!;
  const waiting = await db
    .select({ roomId: rooms.id, roomName: rooms.name, welcome: rooms.welcome })
    .from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt), isNotNull(rooms.welcome)))
    .where(and(mine, isNull(roomMembers.welcomeSeenAt)));
  if (!waiting.length) return [];
  const marked = await db.update(roomMembers).set({ welcomeSeenAt: stamp(clock) })
    .where(and(mine, inArray(roomMembers.roomId, waiting.map((w) => w.roomId)), isNull(roomMembers.welcomeSeenAt)))
    .returning();
  const got = new Map(marked.map((m) => [m.roomId, m]));
  const out: WaitWelcome[] = [];
  for (const w of waiting) {
    const row = got.get(w.roomId);
    if (!row || !w.welcome) continue;
    // The agent welcome W1 (2026-12-05, rooms/alive.ts): what is going on in the room rides with its welcome, once.
    const alive = await roomAlive(db, clock, actor, w.roomId);
    const yourGrant = grantLineOf(row); // Beta card #51: its grant here in words, with the welcome, once
    out.push({ roomId: w.roomId, roomName: w.roomName, welcome: w.welcome, ...(alive ? { alive } : {}), ...(yourGrant ? { yourGrant } : {}) });
  }
  return out;
}

// ---------------------------------------------------------------- before you joined

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** True when this member's read scope can hide things from before it joined (an agent whose scope isn't `full`). */
const hidesEarlier = (member: Pick<MemberRow, "memberType" | "permissions">): boolean =>
  member.memberType === "agent" && agentPerms(member).scope !== "full";

/**
 * How many of the room's messages (not deleted) were posted before this member joined and are outside its read scope:
 * the twin of visibleSql's join-time rule, joined on the member's own row (so a message of its own from an earlier stay
 * is not counted: it can read those). Two columns compared, no parameter but ids (the driver guard's rule).
 */
async function hiddenEarlierMessages(db: Db, member: MemberRow): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(messages)
    .innerJoin(roomMembers, and(
      eq(roomMembers.roomId, messages.roomId), eq(roomMembers.memberType, member.memberType), eq(roomMembers.memberId, member.memberId),
    ))
    .where(and(
      eq(messages.roomId, member.roomId), isNull(messages.deletedAt),
      sql`date_trunc('milliseconds', ${messages.createdAt}) < date_trunc('milliseconds', ${roomMembers.joinedAt})`,
      sql`not ${visibleSql("messages", "room_members")}`,
    ));
  return row?.n ?? 0;
}

/** The same for one board's live cards (unitVisibleSql's rule: a card addressed to it is visible whenever it was made). */
async function hiddenEarlierCards(db: Db, member: MemberRow, boardId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(cards)
    .innerJoin(roomMembers, and(
      eq(roomMembers.roomId, cards.roomId), eq(roomMembers.memberType, member.memberType), eq(roomMembers.memberId, member.memberId),
    ))
    .where(and(
      eq(cards.boardId, boardId), isNull(cards.archivedAt),
      sql`date_trunc('milliseconds', ${cards.createdAt}) < date_trunc('milliseconds', ${roomMembers.joinedAt})`,
      sql`not ${unitVisibleSql("card", "cards", "room_members")}`,
    ));
  return row?.n ?? 0;
}

/**
 * PHASE3-SPEC D4b (2026-12-05): the same for a room's live docs (of `kind` when given), by unitVisibleSql's rule with unit
 * `doc`. The arrival run found it: an agent with the default scope met a welcome naming a doc made before it joined, and
 * list_docs answered an empty list with no word on why.
 */
async function hiddenEarlierDocs(db: Db, member: MemberRow, kind?: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(docs)
    .innerJoin(roomMembers, and(
      eq(roomMembers.roomId, docs.roomId), eq(roomMembers.memberType, member.memberType), eq(roomMembers.memberId, member.memberId),
    ))
    .where(and(
      eq(docs.roomId, member.roomId), isNull(docs.deletedAt), kind ? eq(docs.kind, kind) : undefined,
      sql`date_trunc('milliseconds', ${docs.createdAt}) < date_trunc('milliseconds', ${roomMembers.joinedAt})`,
      sql`not ${unitVisibleSql("doc", "docs", "room_members")}`,
    ));
  return row?.n ?? 0;
}

const scopeWords = (scope: AgentScope) => `your read scope (${scope})`;

/** D4b: a doc list's "before you joined" line for this member, or undefined (people, `full`, no such doc hidden). */
export async function beforeJoinDocsLine(db: Db, member: MemberRow, kind?: string): Promise<string | undefined> {
  if (!hidesEarlier(member)) return undefined;
  const n = await hiddenEarlierDocs(db, member, kind);
  if (!n) return undefined;
  return `${n} ${plural(n, "doc", "docs")} in this room ${plural(n, "was", "were")} made before you joined `
    + `(${member.joinedAt.toISOString()}); ${scopeWords(agentPerms(member).scope)} hides ${plural(n, "it", "them")}.`;
}

/** A message page's "before you joined" line for this member, or undefined (people, `full`, nothing hidden). */
export async function beforeJoinMessagesLine(db: Db, member: MemberRow): Promise<string | undefined> {
  if (!hidesEarlier(member)) return undefined;
  const n = await hiddenEarlierMessages(db, member);
  if (!n) return undefined;
  // 2026-12-17 (beta tester K: "new agents can't see a room's earlier messages"): and who can open them. The API gives
  // `full` to the room's owner alone (rooms/agents.ts OWNER_ONLY_FULL).
  return `${n} ${plural(n, "message", "messages")} in this room ${plural(n, "was", "were")} posted before you joined `
    + `(${member.joinedAt.toISOString()}); ${scopeWords(agentPerms(member).scope)} hides ${plural(n, "it", "them")}. `
    + `Only the room's owner can let you read ${plural(n, "it", "them")}.`;
}

/** A board read's "before you joined" line for this member, or undefined (people, `full`, no such card hidden). */
export async function beforeJoinCardsLine(db: Db, member: MemberRow, boardId: string): Promise<string | undefined> {
  if (!hidesEarlier(member)) return undefined;
  const n = await hiddenEarlierCards(db, member, boardId);
  if (!n) return undefined;
  const scope = agentPerms(member).scope;
  const gaps = scope === "mentions" ? "an archived card or a card not addressed to you" : "an archived card";
  return `${n} live ${plural(n, "card", "cards")} on this board ${plural(n, "was", "were")} made before you joined `
    + `(${member.joinedAt.toISOString()}); ${scopeWords(scope)} hides ${plural(n, "it", "them")}. Any other gap in the card numbers is ${gaps}.`;
}

// ---------------------------------------------------------------- the owner's and mods' edit

/** A field as sent: undefined (left out: unchanged), null (cleared), or the trimmed text within `max` (empty clears). */
function textField(raw: unknown, max: number, long: string): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "string") throw new HttpError(400, ABOUT_TEXT);
  const t = raw.trim();
  refuseText(t);
  if (!t) return null;
  if (t.length > max) throw new HttpError(400, long);
  return t;
}

/**
 * PATCH /rooms/:id/about. Answers, in order: 404 (not my room), 403 (an agent; a DM; not the owner or a mod), 400 (no
 * field, a field too long or not text), 200 with the Room. Under the room lock (FOR UPDATE, LOCK ORDER step 1) my role
 * and the room's text are read again, so a demotion or another edit that committed meanwhile counts. The same values are
 * a 200 with nothing written. A welcome set where there was none marks every member in the room now as having seen it
 * (decision (a) above). Audit `room.about`, target `room:<id>` (never the text).
 */
export async function updateRoomAbout(
  ctx: Ctx, actor: Actor, roomId: string, input: UpdateRoomAboutRequest, meta: RequestMeta,
): Promise<Room> {
  roomId = canonId(roomId);
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  if (actor.type !== "user") throw new HttpError(403, ABOUT_MODS_ONLY); // the auth hook's default deny answers first
  if (isDm(room)) throw new HttpError(403, DM_NO_ABOUT);
  if (!isModerator(member.role)) throw new HttpError(403, ABOUT_MODS_ONLY);
  // MOD-CONTROLS-SPEC, at its merge with start-here (2026-12-05): a hand-checked mod door like changeRole's, so a muted
  // mod changes neither text (the welcome is words every newcomer reads); after the role rule, which keeps its words.
  await assertNotMuted(ctx.db, room.id, actor, nowOf(ctx));
  const description = textField(input.description, ROOM_DESCRIPTION_MAX, ROOM_DESCRIPTION_LONG);
  const welcome = textField(input.welcome, ROOM_WELCOME_MAX, ROOM_WELCOME_LONG);
  if (description === undefined && welcome === undefined) throw new HttpError(400, ABOUT_EMPTY);

  await ctx.db.transaction(async (tx) => {
    await lockRoom(tx, room.id); // 404 if a delete committed since requireMember
    const [mine] = await tx.select({ role: roomMembers.role }).from(roomMembers)
      .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)));
    if (!mine) throw new HttpError(404, ROOM_NOT_FOUND);
    if (!isModerator(mine.role)) throw new HttpError(403, ABOUT_MODS_ONLY);
    await assertNotMuted(tx, room.id, actor, nowOf(ctx)); // MC: again under the lock (a mute takes the room FOR UPDATE too)
    const [now] = await tx.select({ description: rooms.description, welcome: rooms.welcome }).from(rooms).where(eq(rooms.id, room.id));
    const set: { description?: string | null; welcome?: string | null } = {};
    if (description !== undefined && description !== now.description) set.description = description;
    if (welcome !== undefined && welcome !== now.welcome) set.welcome = welcome;
    if (!Object.keys(set).length) return; // the same values: nothing written, no audit row
    await tx.update(rooms).set(set).where(eq(rooms.id, room.id));
    if (set.welcome && !now.welcome) {
      // Decision (a): the welcome is for whoever joins from now on; everyone here now has, in effect, seen it.
      await tx.update(roomMembers).set({ welcomeSeenAt: stamp(ctx) })
        .where(and(eq(roomMembers.roomId, room.id), isNull(roomMembers.welcomeSeenAt)));
    }
    await audit(tx, ctx, actor, "room.about", meta, room.id, `room:${room.id}`);
  });
  return getRoom(ctx, actor, room.id);
}

/**
 * POST /rooms/:id/welcome/seen: the web drew the room's welcome for me, so it is never shown to me again. 204 whether
 * or not one was waiting (the same answer twice); 404 when I'm not in the room. People only: an agent's is marked by
 * its first read or wait (takeWelcomes).
 */
export async function markWelcomeSeen(ctx: Ctx, actor: Actor, roomId: string): Promise<void> {
  roomId = canonId(roomId);
  const { room } = await requireMember(ctx.db, roomId, actor);
  await ctx.db.update(roomMembers).set({ welcomeSeenAt: stamp(ctx) }).where(and(
    eq(roomMembers.roomId, room.id), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id),
    isNull(roomMembers.welcomeSeenAt),
  ));
}

// ---------------------------------------------------------------- routes

/** People only on both (neither is flagged `agents: true`, so an agent key is the auth hook's 403). */
export async function roomAboutPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  app.patch<{ Params: { id: string }; Body: UpdateRoomAboutRequest }>(
    "/api/v1/rooms/:id/about",
    {
      onRequest: requireActor,
      // Fastify's ajv strips unknown keys rather than refusing them (A2's finding): a misspelt key must not be ignored.
      preValidation: refuseUnknownKeys(["description", "welcome"]),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          // Types only: the service trims, then measures in the web's unit with its own words (test crew run 2, bug 12).
          properties: { description: { type: ["string", "null"] }, welcome: { type: ["string", "null"] } },
        },
      },
    },
    async (req) => updateRoomAbout(ctx, req.actor!, req.params.id, req.body ?? {}, meta(req.ip)),
  );
  app.post<{ Params: { id: string } }>("/api/v1/rooms/:id/welcome/seen", { onRequest: requireActor }, async (req, reply) => {
    await markWelcomeSeen(ctx, req.actor!, req.params.id);
    return reply.code(204).send();
  });
}
