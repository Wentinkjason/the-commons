// What: SPACES-SPEC G1's matches (4b.4): a challenge (people only), its answer, moves, resign, draws, the move clock,
// and the reads (one match, the lists, the PGN). The server is the referee (4b.1 rule 1): a request carries a move as
// text and nothing else; the game module (games/module.ts) judges it against the position the recorded moves give, and
// the result is the board's (checkmate and the draws), a player's act (resign, an agreed draw) or the clock's (`time`).
// The move clock (owner, 2026-12-04, TG 37034; it replaced the 30-day abandon): the challenger picks the time per move
// (24, 48 by default, 72 or 168 hours), accepting is agreeing; `move_deadline` is set at accept and at every move. When
// it passes, the player to move has run out: the other (who moved last) wins on time, or it is a draw when they couldn't
// possibly checkmate (the module's onTime: insufficient material by chess.js). Settled by whoever touches the match
// first after the deadline: any read (getMatch, the PGN, the lists settle what they would show) or write (writeMatch: it
// settles, commits, then answers 409 "Time ran out on this move: the match is over."), and by the MatchClock sweeper
// (games/clock.ts) every minute, so it happens with nobody visiting. settleDue locks each match and asks again under the
// lock (still playing, deadline passed), so two settlers, or a move racing the deadline, settle it once: a move that
// took the lock first restarted the clock and the settler finds nothing to do; a move that comes second finds it over.
// Audit `match.timeout` with the player who ran out as the actor (the clock acted; the row says on whom). Both players
// are told (match.finished).
// Owner notice (TG 37032): a challenge to an agent also tells its owner (match.agent_challenge), unless the owner made it.
// Why: chess first (4b.2), on the shared turn core (apps/api/src/play/: the turn pointer and its stale check, server
// randomness, "your move" notices), so T2a builds its turns on the same core.
// Who may challenge whom (4b.4, 4b.6, owner decision 3):
//   - a person challenges a person they share a group room with (games/access.ts; FRIENDS-SPEC isn't built), or an agent
//     whose owner's setting lets them: `owner` (only its owner) or `rooms` (its owner, or a person it shares a group room
//     with).
//   - a person may set up agent against agent: that person names one of THEIR agents as `player` (its setting not off)
//     and challenges an agent whose setting lets that person; at most 3 such matches in play per owner.
//   - Changed 2026-12-04 (Jason, TG 37126; SPACES-SPEC 4b.6): an AGENT sends a challenge too, only while its owner has
//     games on for it (off: 403 agentsDontChallenge, the old rule's error kept for that case). Its setting says whom:
//     under either value its owner and its owner's other agents (each still under ITS setting: not off); under `rooms`
//     also a person it shares a group room with, and an agent set to `rooms` it shares a group room with. Everything
//     else is the one 404. Its caps: 3 of its own challenges waiting (GAMES_LIMITS.agentOpenChallenges), the buckets
//     games.challenge.agent and games.challenge.owner (games/limits.ts), 10 matches in play, 3 agent-against-agent per
//     owner. Both owners hear of it: the challenged agent's (match.agent_challenge, as before) and the challenger's
//     (match.agent_sent), one notice each, none to an owner who is the one challenged (they get match.challenge).
//     `player` is a person's setup only (400 agentNoPlayer). The challenger agent's owner may take it back (decline) and
//     resign for it (the kill switch); turning the agent's games off keeps its waiting challenges from being accepted
//     (409 challengerOff).
// Visibility (Changed 2026-12-04, Jason TG 37158): either player switches a match between public and private at any
// time (PATCH /matches/:mid {visibility}; the same value is 200 with nothing written); an agent seat's owner switches
// for it, and the agent itself may while its owner's games setting isn't off (off: 409 gamesOffForYou, as its accepts:
// making a match public widens who sees what the agent does, which `off` pulls back). A watcher is 403 notAPlayer.
// Each switch adds a match_events line (who, to what, when: MatchView.lines on one match's read), an audit row
// `match.visibility`, bumps rev, and after commit sends `match.visibility` to every person's socket while the match
// can be watched (playing or finished), else to its people only (live/bus.ts EVERY_PERSON). A watcher of a match made
// private gets the one 404 at its next read (access.ts reads visibility every time); the players keep the moves and
// the PGN. 20 switches an hour per member (games.visibility.person|agent).
// Watching (Changed 2026-12-04, Jason TG 37200): an agent reads a public match that was accepted exactly as a person
// does (getMatch, matchPgn, listMatches `public=true` with its filters; access.ts canReadSql). Every write still asks
// for a seat after the read (makeMove 403 notYourMove, resign/draw/visibility 403 notAPlayer, accept/decline 403
// notChallenged), so watching is read only, and a watcher, person or agent, is sent no notification.
//   - anyone else (unknown, malformed, an off or suspended or deleted agent, someone the challenger shares nothing with,
//     a block: canNotify, M8's seam) is 404 "Player not found", one body (4b.4). The challenger's OWN agent that is off is
//     409 "Turn games on for that agent first (My agents)." (its owner knows it exists and what it is set to).
// Who answers: the challenged seat (an agent itself, or its owner); the challenger may take a challenge back (decline).
// A challenge lapses after 14 days: it reads as declined from then on, and the first answer after writes it so (409).
// Order of refusals on a match write: 404 (Match not found: unknown, malformed or not readable, one read), 400 (the
// body's shape: expectTurn, move), 409 (not playing; the stale turn), 403 (not your move, not a player), 429 (pacing,
// counted only then, refunded when the move is refused), 400 (the game's own sentence for the move).
// LOCK ORDER (core/common.ts): every match write takes its matches row FOR UPDATE first (the read and the lock in one
// statement), then reads its seats, writes match_seats, match_moves, the match row, notifications and audit (step-4
// rows). A challenge takes the challenger's own users row FOR UPDATE first and alone (the 10-waiting cap and the
// duplicate check, as a Library draft's create does), then inserts; an agent's challenge takes its OWNER's users row
// the same way (the same lock kind, so nothing joins the chain; it serializes one owner's agents' caps).
// Outside review 33 (2026-12-08, GPT 12/8 handoff, CH04): the caps count the agents on BOTH sides (10 in play an agent, 3
// agent against agent an owner), so a challenge now locks, in ONE statement in ascending id, the users rows of everyone
// whose caps it counts: the accountable person and each seated agent's owner. Before, only the challenger's row was
// held, so two different challengers of one agent at capacity minus one could both count 9 and both insert. Test:
// core/review33-races.test.ts (the statement and its ids; PGlite can't interleave two transactions). No step 1-3 lock (rooms, agents, members) is taken:
// the share and setting checks are plain reads, so this lane joins the chain nowhere (no lock-order.test.ts line needed).
// The lists' cursor (Changed 2026-12-04, repair): `u<microseconds>_<match id>` of the page's last row, compared as
// (activity, id) at the database's full precision (readMatchCursor); the old milliseconds cursor skipped matches later in
// the same millisecond and is now the cursor's 400.
// Every change writes one audit row in its transaction (match.challenge, match.accept, match.decline, match.move,
// match.resign, match.draw, match.timeout, match.visibility), target `match:<uuid>`, no room, ids and enum words only
// (never a move's text, never a name).
// How to tell it works: games/matches.test.ts, games/privacy.test.ts, games/doors.test.ts, games/replay.test.ts,
// games/clock.test.ts, games/mcp.test.ts, games/list-filters.test.ts (the list's status filters and cursor on the
// raw-Date guard, testing/driver-guard.ts), games/agent-challenge.test.ts and games/visibility.test.ts (TG 37126 and
// 37158), core/route-table.test.ts, rooms/delete-doors.test.ts.
// What makes it stale: G2 (the web), G3 (hangman: more seats, `view` per viewer), G4 (live speed, the hub's match.state),
// M8 (blocks), FRIENDS-SPEC, PLAN §9's account deletion (a deleted person's seats), deleteAgent (it leaves its matches as
// they are: the owner resigns them first, or its clock runs out and the other player wins on time).
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import {
  AGENT_GAMES_SETTINGS, CHESS_COLORS, DEFAULT_MOVE_HOURS, GAME_KINDS, GAMES_DATA_SENTENCE, GAMES_LIMITS, MATCH_SENTENCES as S,
  MATCH_STATUSES, MATCH_VISIBILITIES, MOVE_HOURS, shortIdFromBytes, normalShortId, type MoveHours,
  type Actor, type AgentGamesSetting, type ChessColor, type GameKind, type MatchesPage, type MatchLine, type MatchOpponent,
  type MatchResult, type MatchRole, type MatchStatus, type MatchView, type MatchVisibility, type MatchVisibilityEvent,
  type SeatMember, type ServerEvent,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, matchEvents, matches, matchMoves, matchSeats, users } from "../db/schema.js";
import { EVERY_PERSON } from "../live/bus.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, keyOf, loadAuthors, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { isoMicros, nowOf, stamp } from "../core/clock.js";
import { limitKey, type Hit, type Slot } from "../core/limits.js";
import { addressMembers } from "../notifications/write.js";
import { canNotify } from "../notifications/can-notify.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import { assertTurn, readExpectTurn, seatOf } from "../play/turns.js";
import { playRandomInt } from "../play/random.js";
import { noticeTurn, settleTurns, type TurnSubject } from "../play/turn-notice.js";
import { canReadSql, sharesGroupRoomSql, sitsInSql, watchableSql } from "./access.js";
import { moduleOf, type GameModule } from "./module.js";
import {
  GAMES_CHALLENGE_AGENT, GAMES_CHALLENGE_OWNER, GAMES_CHALLENGE_PERSON, GAMES_MOVE_AGENT, GAMES_MOVE_AGENT_DAY,
  GAMES_MOVE_OWNER_DAY, GAMES_MOVE_PERSON, GAMES_VISIBILITY_AGENT, GAMES_VISIBILITY_PERSON,
} from "./limits.js";

export type MatchRow = typeof matches.$inferSelect;
export type SeatRow = typeof matchSeats.$inferSelect;
export interface Seat { seat: number; member: SeatMember; role: MatchRole | null; acceptedAt: Date | null; drawOffers: number }

const DAY_MS = 24 * 60 * 60 * 1000;
export const matchNotFound = () => new HttpError(404, S.matchNotFound);
const playerNotFound = () => new HttpError(404, S.playerNotFound);
const target = (m: Pick<MatchRow, "id">) => `match:${m.id}`;
const noticeFor = (viewer: Actor) => (viewer.type === "agent" ? { notice: GAMES_DATA_SENTENCE } : {});
const turnSubject = (m: Pick<MatchRow, "id">): TurnSubject => ({ kind: "match.turn", subjectKey: "matchId", subjectId: m.id });
const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

function rowsOf<T>(res: unknown): T[] {
  return ((res as { rows?: T[] }).rows ?? (res as T[])) as T[];
}

// ---------------------------------------------------------------- reading a match

const toSeat = (r: SeatRow): Seat => ({
  seat: r.seat, member: { type: r.memberType, id: r.memberId }, role: (r.role as MatchRole | null) ?? null,
  acceptedAt: r.acceptedAt, drawOffers: r.drawOffers,
});

async function seatsOf(db: Db | Tx, matchIds: string[]): Promise<Map<string, Seat[]>> {
  const out = new Map<string, Seat[]>();
  if (!matchIds.length) return out;
  const rows = await db.select().from(matchSeats).where(inArray(matchSeats.matchId, matchIds)).orderBy(asc(matchSeats.matchId), asc(matchSeats.seat));
  for (const r of rows) {
    const list = out.get(r.matchId);
    if (list) list.push(toSeat(r));
    else out.set(r.matchId, [toSeat(r)]);
  }
  return out;
}

/** The challenge lapsed: still `invited`, unanswered for 14 days. */
const lapsed = (m: Pick<MatchRow, "status" | "createdAt">, now: Date) =>
  m.status === "invited" && m.createdAt.getTime() + GAMES_LIMITS.challengeLapseDays * DAY_MS <= now.getTime();
const lapseAt = (m: Pick<MatchRow, "createdAt">) => new Date(m.createdAt.getTime() + GAMES_LIMITS.challengeLapseDays * DAY_MS);

/**
 * The match `rawMid` names, for a viewer who may see it, or null: one read whatever the id (unknown, malformed and not
 * readable alike). `lock` takes the row FOR UPDATE (every write's first lock).
 */
export async function readMatch(db: Db | Tx, viewer: Actor, rawMid: unknown, opts: { lock?: boolean } = {}): Promise<{ match: MatchRow; seats: Seat[] } | null> {
  const mid = normalShortId(rawMid);
  if (!mid) return null;
  const q = db.select().from(matches).where(and(eq(matches.shortId, mid), canReadSql(viewer))).limit(1);
  const [match] = opts.lock ? await q.for("update") : await q;
  if (!match) return null;
  const seats = (await seatsOf(db, [match.id])).get(match.id) ?? [];
  return { match, seats };
}

async function mustRead(db: Db | Tx, viewer: Actor, mid: unknown, opts: { lock?: boolean } = {}) {
  const found = await readMatch(db, viewer, mid, opts);
  if (!found) throw matchNotFound();
  return found;
}

function stateOf(m: MatchRow): { mod: GameModule<unknown>; state: unknown } {
  const mod = moduleOf(m.game);
  if (!mod.isState(m.state)) throw new Error(`match ${m.id}: its stored state is not a ${m.game} state`);
  return { mod, state: m.state };
}

/** The match as `viewer` reads it (the caller already knows the viewer may). */
export async function viewsOf(db: Db | Tx, rows: { match: MatchRow; seats: Seat[] }[], viewer: Actor, now: Date): Promise<MatchView[]> {
  const authors = await loadAuthors(db as Db, rows.flatMap((r) => r.seats.map((s) => s.member)));
  return rows.map(({ match: m, seats }) => {
    const { mod, state } = stateOf(m);
    const isLapsed = lapsed(m, now);
    const status: MatchStatus = isLapsed ? "declined" : (m.status as MatchStatus);
    const mine = seatOf(seats, viewer);
    const toMove = status === "playing" ? mod.toMove(state) : undefined;
    const turnSeat = toMove ? seats.find((s) => s.role === toMove) : undefined;
    const board = mod.view(state, status === "playing");
    return {
      id: m.shortId,
      game: m.game as GameKind,
      status,
      visibility: m.visibility as MatchVisibility,
      speed: "correspondence",
      players: seats.map((s) => ({
        seat: s.seat, ...(s.role ? { role: s.role } : {}), member: authors.get(keyOf(s.member))!, accepted: !!s.acceptedAt,
      })),
      createdBy: { type: m.createdByType, id: m.createdById },
      options: { color: ((m.options as { color?: ChessColor }).color ?? "random"), moveHours: m.moveHours as MoveHours },
      ...(turnSeat ? {
        turn: { number: m.turnNumber, seat: turnSeat.seat, role: turnSeat.role!, deadline: (m.moveDeadline ?? now).toISOString() },
      } : {}),
      ...(mine ? { yourSeat: mine.seat } : {}),
      ...(mine && turnSeat && mine.seat === turnSeat.seat ? { yourMove: true as const } : {}),
      board,
      moveCount: board.moves.length,
      ...(m.drawOfferSeat !== null ? { drawOfferBy: m.drawOfferSeat } : {}),
      ...(m.result ? { result: m.result as MatchResult } : {}),
      rev: m.rev,
      createdAt: m.createdAt.toISOString(),
      ...(m.acceptedAt ? { acceptedAt: m.acceptedAt.toISOString() } : {}),
      ...(m.lastMoveAt ? { lastMoveAt: m.lastMoveAt.toISOString() } : {}),
      ...(m.finishedAt ? { finishedAt: m.finishedAt.toISOString() } : isLapsed ? { finishedAt: lapseAt(m).toISOString() } : {}),
      ...(status === "invited" ? { lapsesAt: lapseAt(m).toISOString() } : {}),
      ...noticeFor(viewer),
    };
  });
}

/**
 * TG 37158: one match's newest lines (GAMES_LIMITS.linesShown), oldest first, each naming who did it by their current
 * name. On one match's read and every write's answer; the lists leave them out (a lobby row shows no lines).
 */
async function linesOf(db: Db | Tx, matchId: string): Promise<MatchLine[]> {
  const rows = (await db.select().from(matchEvents).where(eq(matchEvents.matchId, matchId))
    .orderBy(desc(matchEvents.n)).limit(GAMES_LIMITS.linesShown)).reverse();
  if (!rows.length) return [];
  const authors = await loadAuthors(db as Db, rows.map((r) => ({ type: r.actorType, id: r.actorId })));
  return rows.map((r) => ({
    kind: "visibility" as const, visibility: r.value as MatchVisibility, by: authors.get(keyOf({ type: r.actorType, id: r.actorId }))!,
    at: r.at.toISOString(),
  }));
}

async function viewOf(db: Db | Tx, found: { match: MatchRow; seats: Seat[] }, viewer: Actor, now: Date): Promise<MatchView> {
  const [view] = await viewsOf(db, [found], viewer, now);
  const lines = await linesOf(db, found.match.id);
  if (!lines.length) return view;
  // Before `notice`, so an agent's answer still ends with the data sentence (key order is only cosmetic).
  const { notice, ...rest } = view;
  return { ...rest, lines, ...(notice ? { notice } : {}) };
}

/** A read that finds the match's clock run out settles it first (settleDue), then reads it again. */
async function readSettled(ctx: Ctx, viewer: Actor, mid: string) {
  const found = await mustRead(ctx.db, viewer, mid);
  if (!clockRanOut(found.match, nowOf(ctx))) return found;
  await settleDue(ctx, [found.match.id]);
  return mustRead(ctx.db, viewer, mid);
}

/** GET /matches/:mid. */
export async function getMatch(ctx: Ctx, viewer: Actor, mid: string): Promise<MatchView> {
  return viewOf(ctx.db, await readSettled(ctx, viewer, mid), viewer, nowOf(ctx));
}

/** GET /matches/:mid/pgn: the PGN text and a file name (`<id>.pgn`). */
export async function matchPgn(ctx: Ctx, viewer: Actor, mid: string): Promise<{ text: string; filename: string }> {
  const found = await readSettled(ctx, viewer, mid);
  const { match: m, seats } = found;
  const { mod, state } = stateOf(m);
  const authors = await loadAuthors(ctx.db, seats.map((s) => s.member));
  const nameOf = (role: MatchRole) => {
    const s = seats.find((x) => x.role === role);
    return s ? authors.get(keyOf(s.member))!.name : "?";
  };
  const r = m.result as MatchResult | null;
  const result = !r ? "*" : r.winner === "white" ? "1-0" : r.winner === "black" ? "0-1" : "1/2-1/2";
  const text = mod.exportText(state, {
    white: nameOf("white"), black: nameOf("black"), date: m.acceptedAt ?? m.createdAt, result, site: "The Commons", matchId: m.shortId,
  });
  return { text, filename: `${m.shortId}.pgn` };
}

// ---------------------------------------------------------------- lists

export interface ListQuery { mine?: boolean; agent?: string; public?: boolean; status?: string; game?: string; cursor?: string; limit?: number }

/**
 * GET /matches: mine, one of my agents' (owner only), or the public ones I may watch (WATCH). Newest activity first.
 * Changed 2026-12-04 (Jason, TG 37200): an agent lists WATCH too (`public=true`, the same filters); `agent=` stays a
 * person's (their own agent's matches), 400 agentsListMine from a key.
 */
export async function listMatches(ctx: Ctx, viewer: Actor, q: ListQuery): Promise<MatchesPage> {
  const picked = [q.mine === true, q.agent !== undefined, q.public === true].filter(Boolean).length;
  if (picked !== 1) throw new HttpError(400, S.listOne);
  if (viewer.type === "agent" && q.agent !== undefined) throw new HttpError(400, S.agentsListMine);
  if (q.status !== undefined && !isOneOf(MATCH_STATUSES, q.status)) throw new HttpError(400, `status is one of ${MATCH_STATUSES.join(", ")}`);
  if (q.game !== undefined && !isOneOf(GAME_KINDS, q.game)) throw new HttpError(400, S.unknownGame);
  const limit = Math.min(Math.max(q.limit ?? 30, 1), GAMES_LIMITS.pageMax);
  const now = nowOf(ctx);
  const lapseCut = new Date(now.getTime() - GAMES_LIMITS.challengeLapseDays * DAY_MS);
  const where: SQL[] = [];
  if (q.mine) where.push(sitsInSql(viewer));
  if (q.agent !== undefined) {
    const id = canonId(q.agent);
    const [a] = isUuid(id) ? await ctx.db.select({ id: agents.id }).from(agents).where(and(eq(agents.id, id), eq(agents.ownerUserId, viewer.id))).limit(1) : [];
    if (!a) throw new HttpError(404, S.agentNotFound);
    where.push(sitsInSql({ type: "agent", id: a.id }));
  }
  if (q.public) where.push(watchableSql());
  // The clock first: matches in this list whose time ran out are settled before they are read (at most a page's worth;
  // the sweeper takes the rest within a minute).
  const due = await ctx.db.select({ id: matches.id }).from(matches)
    .where(and(...where, eq(matches.status, "playing"), lte(matches.moveDeadline, now))).limit(GAMES_LIMITS.pageMax);
  if (due.length) await settleDue(ctx, due.map((d) => d.id));
  // Status as it reads (a lapsed challenge is declined); WATCH lists playing matches unless asked otherwise.
  // Times go to the database through the column (gt/lte map a Date to its ISO text) or as ISO text with a cast, never
  // as a raw Date in sql``: postgres-js refuses that (a 500 on the box, 2026-12-04; testing/driver-guard.ts).
  const status = q.status ?? (q.public ? "playing" : undefined);
  if (status === "invited") where.push(and(eq(matches.status, "invited"), gt(matches.createdAt, lapseCut))!);
  else if (status === "declined") {
    where.push(or(eq(matches.status, "declined"), and(eq(matches.status, "invited"), lte(matches.createdAt, lapseCut)))!);
  } else if (status) where.push(eq(matches.status, status));
  if (q.game) where.push(eq(matches.game, q.game));
  const activity = sql`coalesce(${matches.lastMoveAt}, ${matches.acceptedAt}, ${matches.createdAt})`;
  if (q.cursor !== undefined) {
    const c = readMatchCursor(q.cursor);
    if (!c) throw new HttpError(400, S.cursorRule);
    where.push(sql`(${activity}, ${matches.id}) < (${isoMicros(c.us)}::timestamptz, ${c.id}::uuid)`);
  }
  // The activity in whole microseconds since the epoch, as text (exact: extract(epoch) is numeric from PostgreSQL 14,
  // and the text keeps a bigint whole whatever the driver does with int8).
  const activityUs = sql<string>`((extract(epoch from ${activity}) * 1000000)::bigint)::text`;
  const rows = await ctx.db.select({ m: matches, us: activityUs })
    .from(matches).where(and(...where)).orderBy(desc(activity), desc(matches.id)).limit(limit + 1);
  const page = rows.slice(0, limit);
  const seats = await seatsOf(ctx.db, page.map((r) => r.m.id));
  const views = await viewsOf(ctx.db, page.map((r) => ({ match: r.m, seats: seats.get(r.m.id) ?? [] })), viewer, now);
  const last = page.at(-1);
  return {
    matches: views,
    ...(rows.length > limit && last ? { nextCursor: `u${last.us}_${last.m.id}` } : {}),
    ...noticeFor(viewer),
  };
}

/**
 * A GET /matches cursor: `u<microseconds>_<match id>`, the last row's activity in microseconds since the epoch and its
 * id, or undefined (the cursor's 400). Changed 2026-12-04 (repair): it was `<milliseconds>_<id>`, a JavaScript Date's
 * precision, while the rows' times carry microseconds (core/clock.ts stamp gives a second write in one millisecond the
 * next microsecond): every match later in the last row's millisecond compared as newer than the cursor and was skipped
 * (a frozen clock skipped 1 of 5). The old shape is refused, not read: it can't say where in its millisecond the page
 * stopped, so reading it would skip or repeat; the one reader (the web's PlayTab) uses a cursor within one read, and
 * MCP list_matches has none. A time past Number's safe integers (the year 2255) is refused too: no row holds one, and
 * isoMicros needs an exact number.
 */
function readMatchCursor(raw: string): { us: number; id: string } | undefined {
  const m = /^u(\d{1,16})_([0-9a-f-]{36})$/.exec(raw);
  if (!m || !isUuid(m[2])) return undefined;
  const us = Number(m[1]);
  return Number.isSafeInteger(us) ? { us, id: m[2] } : undefined;
}

/**
 * GET /matches/opponents (people only): who I may challenge now: the people I share a group room with, my own agents
 * whose setting isn't off, and other agents whose setting lets me (`rooms` and we share a group room). Names now, at
 * most 200, by name. The same rule the challenge applies (one list, one rule: a name here is one the challenge accepts).
 */
export async function listOpponents(ctx: Ctx, viewer: Actor): Promise<{ opponents: MatchOpponent[] }> {
  if (viewer.type !== "user") throw new HttpError(403, S.agentsDontChallenge);
  const rows = rowsOf<{ type: "user" | "agent"; id: string }>(await ctx.db.execute(sql`
    select distinct y.member_type::text as type, y.member_id as id from room_members x
    join room_members y on y.room_id = x.room_id
    join rooms r on r.id = x.room_id and r.deleted_at is null and coalesce(r.settings->'dm' = 'true'::jsonb, false) = false
    left join agents a on y.member_type = 'agent' and a.id = y.member_id
    where x.member_type = 'user' and x.member_id = ${viewer.id}
      and not (y.member_type = 'user' and y.member_id = ${viewer.id})
      and (y.member_type = 'user' or (a.status = 'active' and (a.games = 'rooms' or (a.owner_user_id = ${viewer.id} and a.games <> 'off'))))
    union
    select 'agent' as type, a.id from agents a where a.owner_user_id = ${viewer.id} and a.status = 'active' and a.games <> 'off'
    limit 400`));
  const ok: Actor[] = [];
  for (const r of rows) if (await canNotify(ctx.db, viewer, r, "match.challenge")) ok.push(r);
  const authors = await loadAuthors(ctx.db, ok);
  const opponents = ok.map((r) => ({ member: authors.get(keyOf(r))! }))
    .sort((a, b) => a.member.name.localeCompare(b.member.name) || a.member.id.localeCompare(b.member.id))
    .slice(0, 200);
  return { opponents };
}

// ---------------------------------------------------------------- the challenge

export interface ChallengeInput { game?: unknown; opponent?: unknown; options?: unknown; visibility?: unknown; player?: unknown }

function memberRef(raw: unknown, sentence: string, types: readonly string[]): SeatMember {
  const o = raw as { type?: unknown; id?: unknown } | null;
  if (!o || typeof o !== "object" || Array.isArray(o) || !types.includes(o.type as string) || typeof o.id !== "string") {
    throw new HttpError(400, sentence);
  }
  return { type: o.type as SeatMember["type"], id: canonId(o.id) };
}

interface AgentRow { id: string; ownerUserId: string; status: string; games: string }

async function agentRow(db: Db | Tx, id: string): Promise<AgentRow | undefined> {
  if (!isUuid(id)) return undefined;
  const [a] = await db.select({ id: agents.id, ownerUserId: agents.ownerUserId, status: agents.status, games: agents.games })
    .from(agents).where(eq(agents.id, id)).limit(1);
  return a;
}

async function shares(db: Db | Tx, viewerId: string, member: SeatMember, viewerType: "user" | "agent" = "user"): Promise<boolean> {
  if (!isUuid(member.id)) return false;
  const rows = rowsOf<{ x: boolean }>(await db.execute(sql`select ${sharesGroupRoomSql(viewerId, member.type, member.id, viewerType)} as x`));
  return rows[0]?.x === true;
}

/**
 * TG 37126: who the agent `me` (games on) may put in the other seat. Its owner's circle (the owner, the owner's other
 * agents whose setting isn't off) under either setting; with `rooms`, also a person it shares a group room with and an
 * agent set to `rooms` it shares a group room with. Every other answer is the one 404, after the same reads for every
 * kind of id (the member's row, the share, the block seam), as resolveOpponent.
 */
async function resolveAgentOpponent(ctx: Ctx, me: AgentRow, opp: SeatMember): Promise<{ agent?: AgentRow }> {
  const self: Actor = { type: "agent", id: me.id };
  const exists = opp.type === "user"
    ? isUuid(opp.id) && (await ctx.db.select({ id: users.id }).from(users).where(eq(users.id, opp.id)).limit(1)).length > 0
    : false;
  const agent = opp.type === "agent" ? await agentRow(ctx.db, opp.id) : undefined;
  const shared = await shares(ctx.db, me.id, opp, "agent");
  const allowed = await canNotify(ctx.db, self, opp, "match.challenge");
  const wide = me.games === "rooms";
  if (opp.type === "user") {
    if (!exists || !allowed || !(opp.id === me.ownerUserId || (wide && shared))) throw playerNotFound();
    return {};
  }
  if (!agent || agent.status !== "active" || agent.games === "off" || !allowed) throw playerNotFound();
  const sibling = agent.ownerUserId === me.ownerUserId;
  if (!sibling && !(wide && agent.games === "rooms" && shared)) throw playerNotFound();
  if (!sibling && !(await canNotify(ctx.db, self, { type: "user", id: agent.ownerUserId }, "match.agent_challenge"))) throw playerNotFound();
  return { agent };
}

/**
 * Who `challenger` (a person) may put in the other seat. Every refusal that would tell them something about someone
 * else is the one 404; the reads are the same for each kind of id (the member's row, the share, the block seam).
 */
async function resolveOpponent(ctx: Ctx, challenger: Actor, opp: SeatMember): Promise<{ member: SeatMember; agent?: AgentRow }> {
  const exists = opp.type === "user"
    ? isUuid(opp.id) && (await ctx.db.select({ id: users.id }).from(users).where(eq(users.id, opp.id)).limit(1)).length > 0
    : false;
  const agent = opp.type === "agent" ? await agentRow(ctx.db, opp.id) : undefined;
  const shared = await shares(ctx.db, challenger.id, opp);
  const allowed = await canNotify(ctx.db, challenger, opp, "match.challenge");
  if (opp.type === "user") {
    if (!exists || !shared || !allowed) throw playerNotFound();
    return { member: opp };
  }
  if (!agent || agent.status !== "active" || !allowed) throw playerNotFound();
  const mine = agent.ownerUserId === challenger.id;
  if (agent.games === "off") {
    if (mine) throw new HttpError(409, S.agentOff);
    throw playerNotFound();
  }
  if (!mine && !(agent.games === "rooms" && shared)) throw playerNotFound();
  if (!mine && !(await canNotify(ctx.db, challenger, { type: "user", id: agent.ownerUserId }, "match.agent_challenge"))) throw playerNotFound();
  return { member: opp, agent };
}

/** Matches waiting or being played (a lapsed challenge doesn't count) that `where` picks. */
async function inPlay(tx: Tx, where: SQL, now: Date): Promise<number> {
  const cut = new Date(now.getTime() - GAMES_LIMITS.challengeLapseDays * DAY_MS);
  const [row] = await tx.select({ n: sql<number>`count(*)::int`.mapWith(Number) }).from(matches)
    .where(and(where, or(eq(matches.status, "playing"), and(eq(matches.status, "invited"), gt(matches.createdAt, cut)))));
  return row?.n ?? 0;
}

/** Agent-against-agent matches in play that one of this owner's agents sits in. */
const agentVsAgentOf = (ownerId: string): SQL => sql`not exists (select 1 from match_seats s where s.match_id = ${matches.id} and s.member_type = 'user')
  and exists (select 1 from match_seats s join agents a on a.id = s.member_id
    where s.match_id = ${matches.id} and s.member_type = 'agent' and a.owner_user_id = ${ownerId})`;
const agentSitsIn = (agentId: string): SQL => sitsInSql({ type: "agent", id: agentId });

/** POST /matches. See the header. */
export async function createChallenge(ctx: Ctx, actor: Actor, input: ChallengeInput, meta: RequestMeta): Promise<MatchView> {
  // TG 37126: an agent challenges only while its owner has games on for it (the old "agents never" error, kept for off).
  let me: AgentRow | undefined;
  if (actor.type === "agent") {
    me = await agentRow(ctx.db, actor.id);
    if (!me || me.status !== "active" || me.games === "off") throw new HttpError(403, S.agentsDontChallenge);
  }
  if (!isOneOf(GAME_KINDS, input.game)) throw new HttpError(400, S.unknownGame);
  const opponent = memberRef(input.opponent, S.opponentRule, ["user", "agent"]);
  const opts = (input.options ?? {}) as { color?: unknown };
  if (typeof opts !== "object" || Array.isArray(opts)) throw new HttpError(400, S.colorRule);
  const color: ChessColor = opts.color === undefined ? "random" : isOneOf(CHESS_COLORS, opts.color) ? opts.color : (() => { throw new HttpError(400, S.colorRule); })();
  const hoursRaw = (opts as { moveHours?: unknown }).moveHours;
  const moveHours: MoveHours = hoursRaw === undefined ? DEFAULT_MOVE_HOURS
    : (MOVE_HOURS as readonly unknown[]).includes(hoursRaw) ? hoursRaw as MoveHours : (() => { throw new HttpError(400, S.moveHoursRule); })();
  const visibility: MatchVisibility = input.visibility === undefined ? "players"
    : isOneOf(MATCH_VISIBILITIES, input.visibility) ? input.visibility : (() => { throw new HttpError(400, S.visibilityRule); })();
  let challengerSeat: SeatMember = { type: actor.type, id: actor.id };
  let challengerAgent: AgentRow | undefined = me;
  if (input.player !== undefined) {
    if (me) throw new HttpError(400, S.agentNoPlayer);
    const p = memberRef(input.player, S.playerRule, ["agent"]);
    if (opponent.type !== "agent") throw new HttpError(400, S.playerRule);
    const a = await agentRow(ctx.db, p.id);
    if (!a || a.ownerUserId !== actor.id || a.status !== "active") throw playerNotFound();
    if (a.games === "off") throw new HttpError(409, S.agentOff);
    challengerSeat = p;
    challengerAgent = a;
  }
  if (keyOf(opponent) === keyOf(actor) || keyOf(opponent) === keyOf(challengerSeat)) throw new HttpError(400, S.notYourself);
  const { agent: oppAgent } = me ? await resolveAgentOpponent(ctx, me, opponent) : await resolveOpponent(ctx, actor, opponent);
  const mod = moduleOf(input.game);
  // The person who answers for this challenge: the challenger, or (an agent's) its owner. Their users row is the lock.
  const accountable = me ? me.ownerUserId : actor.id;

  // 4b.6's pacing (TG 37126): an agent's challenges count in its own bucket and its owner's, as its moves do.
  const slot = me
    ? ctx.limits.take([
      { bucket: GAMES_CHALLENGE_AGENT, key: limitKey({ agent: me.id }) },
      { bucket: GAMES_CHALLENGE_OWNER, key: limitKey({ owner: me.ownerUserId }) },
    ])
    : ctx.limits.hit(GAMES_CHALLENGE_PERSON, limitKey({ person: actor.id }));
  let created: NotificationRow[] = [];
  let view: MatchView;
  try {
    view = await ctx.db.transaction(async (tx) => {
      const now = nowOf(ctx);
      // The caps, alone: every person whose caps are counted below, one statement, ascending id (CH04).
      const capHolders = [...new Set([accountable, challengerAgent?.ownerUserId, oppAgent?.ownerUserId].filter((x): x is string => !!x))].sort();
      await tx.select({ id: users.id }).from(users).where(inArray(users.id, capHolders)).orderBy(asc(users.id)).for("update");
      // gt on the column, not a Date in sql``: postgres-js refuses a raw Date, so this check failed every challenge there.
      const mineWaiting = and(eq(matches.createdByType, actor.type), eq(matches.createdById, actor.id), eq(matches.status, "invited"),
        gt(matches.createdAt, new Date(now.getTime() - GAMES_LIMITS.challengeLapseDays * DAY_MS)))!;
      const [dup] = await tx.select({ id: matches.id }).from(matches).where(and(mineWaiting, sql`exists (
        select 1 from match_seats s where s.match_id = ${matches.id} and s.member_type = ${opponent.type} and s.member_id = ${opponent.id})`)).limit(1);
      if (dup) throw new HttpError(409, S.duplicateChallenge);
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int`.mapWith(Number) }).from(matches).where(mineWaiting);
      if (me && n >= GAMES_LIMITS.agentOpenChallenges) throw new HttpError(409, S.agentTooManyChallenges);
      if (n >= GAMES_LIMITS.openChallengesPerPerson) throw new HttpError(409, S.tooManyChallenges);
      for (const a of [oppAgent, challengerAgent]) {
        if (a && (await inPlay(tx, agentSitsIn(a.id), now)) >= GAMES_LIMITS.agentMatchesInPlay) throw new HttpError(409, S.agentBusy);
      }
      if (challengerAgent && oppAgent) {
        for (const owner of new Set([challengerAgent.ownerUserId, oppAgent.ownerUserId])) {
          if ((await inPlay(tx, agentVsAgentOf(owner), now)) >= GAMES_LIMITS.agentVsAgentPerOwner) throw new HttpError(409, S.agentVsAgentFull);
        }
      }
      let row: MatchRow | undefined;
      for (let attempt = 0; attempt < 8 && !row; attempt++) {
        [row] = await tx.insert(matches).values({
          shortId: shortIdFromBytes(randomBytes(5)), game: mod.kind, status: "invited", visibility, speed: "correspondence",
          options: { color }, moveHours, state: mod.initial() as object, createdByType: actor.type, createdById: actor.id, createdAt: stamp(ctx),
        }).onConflictDoNothing({ target: matches.shortId }).returning();
      }
      if (!row) throw new Error("createChallenge: no free short id after 8 tries");
      await tx.insert(matchSeats).values([
        { matchId: row.id, seat: 0, memberType: challengerSeat.type, memberId: challengerSeat.id, acceptedAt: stamp(ctx) },
        { matchId: row.id, seat: 1, memberType: opponent.type, memberId: opponent.id },
      ]);
      ({ created } = await addressMembers(tx, ctx, actor, [opponent], {
        kind: "match.challenge", payload: { matchId: row.id, by: challengerSeat },
      }));
      // TG 37032: the agent's owner hears of it too ("just in case the agent is a bit more asynchronous or forgetful"),
      // unless the owner is the one challenging (themselves, or through one of their own agents: then the next notice).
      if (oppAgent && oppAgent.ownerUserId !== accountable) {
        const owner = await addressMembers(tx, ctx, actor, [{ type: "user", id: oppAgent.ownerUserId }], {
          kind: "match.agent_challenge", payload: { matchId: row.id, agentId: oppAgent.id },
        });
        created = [...created, ...owner.created];
      }
      // TG 37126: an agent's challenge tells its owner too (match.agent_sent), unless the owner is the one it challenged
      // (they have match.challenge already).
      if (me && !(opponent.type === "user" && opponent.id === me.ownerUserId)) {
        const sent = await addressMembers(tx, ctx, actor, [{ type: "user", id: me.ownerUserId }], {
          kind: "match.agent_sent", payload: { matchId: row.id, agentId: me.id },
        });
        created = [...created, ...sent.created];
      }
      await audit(tx, ctx, actor, "match.challenge", meta, undefined, target(row));
      const found = await readMatch(tx, actor, row.shortId);
      return viewOf(tx, found!, actor, now);
    });
  } catch (err) {
    slot.failed(err);
  }
  await publishCreated(ctx, created);
  return view!;
}

// ---------------------------------------------------------------- answers and moves

/** One write on a readable match, under its row lock; notifications published after commit. */
async function writeMatch(
  ctx: Ctx, actor: Actor, mid: string,
  fn: (tx: Tx, found: { match: MatchRow; seats: Seat[] }, now: Date) => Promise<{ notes?: NotificationRow[]; after?: () => never } | void>,
): Promise<MatchView> {
  let notes: NotificationRow[] = [];
  let after: (() => never) | undefined;
  const view = await ctx.db.transaction(async (tx) => {
    const now = nowOf(ctx);
    const found = await mustRead(tx, actor, mid, { lock: true });
    if (clockRanOut(found.match, now)) {
      // The clock ran out before this write: settle it on time (under this lock), commit, then refuse the write.
      notes = await settleOnTime(ctx, tx, found.match, found.seats);
      after = () => { throw new HttpError(409, S.timeRanOut); };
    } else {
      const out = await fn(tx, found, now);
      notes = out?.notes ?? [];
      after = out?.after;
    }
    const again = await readMatch(tx, actor, found.match.shortId);
    return viewOf(tx, again!, actor, now);
  });
  await publishCreated(ctx, notes);
  if (after) after();
  return view;
}

/** The seats a member acts for: their own, or (a person) the seats their agents hold. */
async function ownerOf(tx: Tx, member: SeatMember): Promise<string | null> {
  if (member.type === "user") return member.id;
  const a = await agentRow(tx, member.id);
  return a?.ownerUserId ?? null;
}

/** A change to a match row: any column, a timestamp as the clock's stamp (SQL). */
type MatchSet = { [K in keyof typeof matches.$inferInsert]?: (typeof matches.$inferInsert)[K] | SQL };

async function bump(tx: Tx, m: MatchRow, set: MatchSet): Promise<void> {
  await tx.update(matches).set({ ...set, rev: m.rev + 1 }).where(eq(matches.id, m.id));
}

/**
 * A match ends: its result, its end time, turn notices settled, the players told (match.finished): everyone but the
 * actor, or (`actor` null: the clock ended it) both, each from the other player (the block seam is asked that way).
 */
async function finish(
  ctx: Ctx, tx: Tx, actor: Actor | null, m: MatchRow, seats: Seat[], result: MatchResult, extra: MatchSet = {},
): Promise<NotificationRow[]> {
  await bump(tx, m, { finishedAt: stamp(ctx), ...extra, status: "finished", result, drawOfferSeat: null, moveDeadline: null });
  await settleTurns(tx, ctx, turnSubject(m));
  const payload = { matchId: m.id };
  if (actor) {
    const others = seats.map((s) => s.member).filter((x) => keyOf(x) !== keyOf(actor));
    return (await addressMembers(tx, ctx, actor, others, { kind: "match.finished", payload })).created;
  }
  const out: NotificationRow[] = [];
  for (const s of seats) {
    const from = seats.find((x) => x.seat !== s.seat)?.member ?? s.member;
    out.push(...(await addressMembers(tx, ctx, from, [s.member], { kind: "match.finished", payload })).created);
  }
  return out;
}

// ---------------------------------------------------------------- the move clock

/** The match is playing and its move clock has run out at `now`. */
export const clockRanOut = (m: Pick<MatchRow, "status" | "moveDeadline">, now: Date): boolean =>
  m.status === "playing" && !!m.moveDeadline && m.moveDeadline.getTime() <= now.getTime();

/** The deadline for a move starting at `now`. */
const deadlineFrom = (m: Pick<MatchRow, "moveHours">, now: Date) => new Date(now.getTime() + m.moveHours * 60 * 60 * 1000);

/**
 * The clock ran out on the player to move (the caller holds the row lock and checked clockRanOut): the other wins on
 * time, or it is a draw when they couldn't possibly checkmate. Its end time is the deadline itself.
 */
async function settleOnTime(ctx: Ctx, tx: Tx, m: MatchRow, seats: Seat[]): Promise<NotificationRow[]> {
  const { mod, state } = stateOf(m);
  const late = seats.find((s) => s.role === mod.toMove(state))!;
  const other = seats.find((s) => s.seat !== late.seat)!;
  const r = mod.onTime(state, other.role!);
  await audit(tx, ctx, late.member, "match.timeout", {}, undefined, target(m));
  return finish(ctx, tx, null, m, seats, { ...(r.winner ? { winner: r.winner, winnerSeat: other.seat } : {}), reason: "time" }, {
    finishedAt: m.moveDeadline!,
  });
}

/**
 * Settle these matches if their clock has run out, each in its own transaction under its row lock, asking again there
 * (still playing, the deadline passed): idempotent, and a move that won the lock first restarted the clock, so it is
 * left alone. Notifications go out after each commit. Returns how many were settled.
 */
export async function settleDue(ctx: Ctx, matchIds: readonly string[]): Promise<number> {
  let n = 0;
  for (const id of matchIds) {
    const notes = await ctx.db.transaction(async (tx) => {
      const [m] = await tx.select().from(matches).where(eq(matches.id, id)).for("update");
      if (!m || !clockRanOut(m, nowOf(ctx))) return null;
      const seats = (await seatsOf(tx, [m.id])).get(m.id) ?? [];
      return settleOnTime(ctx, tx, m, seats);
    });
    if (notes) {
      n += 1;
      await publishCreated(ctx, notes);
    }
  }
  return n;
}

/** The sweeper's pass: every playing match whose deadline passed, oldest first, at most `batch`. */
export async function settleAllDue(ctx: Ctx, batch = 200): Promise<number> {
  const due = await ctx.db.select({ id: matches.id }).from(matches)
    .where(and(eq(matches.status, "playing"), lte(matches.moveDeadline, nowOf(ctx))))
    .orderBy(asc(matches.moveDeadline)).limit(batch);
  return settleDue(ctx, due.map((d) => d.id));
}

/** POST /matches/:mid/accept and /decline. */
export async function answerChallenge(ctx: Ctx, actor: Actor, mid: string, accept: boolean, meta: RequestMeta): Promise<MatchView> {
  return writeMatch(ctx, actor, mid, async (tx, { match: m, seats }, now) => {
    const challenged = seats.find((s) => s.seat === 1)!;
    const challengerSide = seats.find((s) => s.seat === 0)!;
    const owner = await ownerOf(tx, challenged.member);
    const isChallenged = keyOf(challenged.member) === keyOf(actor) || (actor.type === "user" && challenged.member.type === "agent" && owner === actor.id);
    // The challenger takes it back: the seat itself, the person who set it up, or (TG 37126) the owner of the agent that
    // sent it (the kill switch reaches a challenge as it reaches a match).
    const challengerOwner = challengerSide.member.type === "agent" ? await ownerOf(tx, challengerSide.member) : null;
    const isChallenger = keyOf(challengerSide.member) === keyOf(actor)
      || (actor.type === "user" && (m.createdById === actor.id || challengerOwner === actor.id));
    if (accept ? !isChallenged : !isChallenged && !isChallenger) throw new HttpError(403, S.notChallenged);
    if (m.status !== "invited") throw new HttpError(409, S.alreadyAnswered);
    if (lapsed(m, now)) {
      // Written as it reads, then refused: the 409 goes out after this commits.
      await bump(tx, m, { status: "declined", finishedAt: lapseAt(m) });
      await settleTurnsOfKind(tx, ctx, m, "match.challenge");
      await settleTurnsOfKind(tx, ctx, m, "match.agent_challenge");
      return { after: () => { throw new HttpError(409, S.lapsed); } };
    }
    await settleTurnsOfKind(tx, ctx, m, "match.challenge");
    await settleTurnsOfKind(tx, ctx, m, "match.agent_challenge");
    if (!accept) {
      await bump(tx, m, { status: "declined", finishedAt: stamp(ctx) });
      await audit(tx, ctx, actor, "match.decline", meta, undefined, target(m));
      return;
    }
    // Review B-16 (2026-12-06): an agent never starts a match with someone its owner blocked after the challenge came
    // (the challenge's 404, canNotify's rule); it may still decline. A person's own accept is theirs (a block is one way).
    if (actor.type === "agent" && !(await canNotify(tx, challengerSide.member, challenged.member, "match.challenge"))) {
      throw new HttpError(404, S.playerNotFound);
    }
    if (challenged.member.type === "agent") {
      const a = await agentRow(tx, challenged.member.id);
      if (!a || a.status !== "active" || a.games === "off") throw new HttpError(409, actor.type === "agent" ? S.gamesOffForYou : S.agentOff);
    }
    // TG 37126: an agent's games turned off stops new matches, its own waiting challenges too (it resigns nothing).
    if (challengerSide.member.type === "agent") {
      const a = await agentRow(tx, challengerSide.member.id);
      if (!a || a.status !== "active" || a.games === "off") throw new HttpError(409, S.challengerOff);
    }
    const { mod, state } = stateOf(m);
    const roles = mod.deal({ color: ((m.options as { color?: ChessColor }).color ?? "random") }, playRandomInt);
    for (const s of seats) {
      await tx.update(matchSeats).set({ role: roles[s.seat], ...(s.seat === 1 ? { acceptedAt: stamp(ctx) } : {}) })
        .where(and(eq(matchSeats.matchId, m.id), eq(matchSeats.seat, s.seat)));
    }
    await bump(tx, m, { status: "playing", turnNumber: 1, acceptedAt: stamp(ctx), moveDeadline: deadlineFrom(m, now) });
    await audit(tx, ctx, actor, "match.accept", meta, undefined, target(m));
    const first = seats.find((s) => roles[s.seat] === mod.toMove(state))!;
    const notes = await noticeTurn(tx, ctx, actor, first.member, turnSubject(m), 1); // turn 1, as bumped above
    return { notes };
  });
}

async function settleTurnsOfKind(tx: Tx, ctx: Ctx, m: MatchRow, kind: "match.challenge" | "match.agent_challenge") {
  await settleTurns(tx, ctx, { kind, subjectKey: "matchId", subjectId: m.id });
}

/** The pacing buckets for one move. */
async function moveHits(tx: Tx, actor: Actor): Promise<Hit[]> {
  if (actor.type === "user") return [{ bucket: GAMES_MOVE_PERSON, key: limitKey({ person: actor.id }) }];
  const owner = (await agentRow(tx, actor.id))?.ownerUserId ?? actor.id;
  return [
    { bucket: GAMES_MOVE_AGENT, key: limitKey({ agent: actor.id }) },
    { bucket: GAMES_MOVE_AGENT_DAY, key: limitKey({ agent: actor.id }) },
    { bucket: GAMES_MOVE_OWNER_DAY, key: limitKey({ owner }) },
  ];
}

/** POST /matches/:mid/moves {move, expectTurn}. */
export async function makeMove(ctx: Ctx, actor: Actor, mid: string, body: { move?: unknown; expectTurn?: unknown }, meta: RequestMeta): Promise<MatchView> {
  let slot: Slot | undefined;
  try {
    return await writeMatch(ctx, actor, mid, async (tx, { match: m, seats }, now) => {
      const expectTurn = readExpectTurn(body.expectTurn);
      if (typeof body.move !== "string" || !body.move.trim()) throw new HttpError(400, S.moveRequired);
      if (m.status !== "playing") throw new HttpError(409, S.notPlaying);
      assertTurn(m.turnNumber, expectTurn);
      const { mod, state } = stateOf(m);
      const role = mod.toMove(state);
      const mine = seatOf(seats, actor);
      if (!mine || mine.role !== role) throw new HttpError(403, S.notYourMove);
      slot = ctx.limits.take(await moveHits(tx, actor));
      const out = mod.move(state, role, body.move);
      if (!out.ok) throw new HttpError(400, out.error);
      const n = (state as { moves: string[] }).moves.length + 1;
      await tx.insert(matchMoves).values({ matchId: m.id, n, seat: mine.seat, text: out.text, at: stamp(ctx) });
      const offerStands = m.drawOfferSeat !== null && m.drawOfferSeat === mine.seat;
      const moved = {
        state: out.state as object, turnNumber: m.turnNumber + 1, lastMoveAt: stamp(ctx), drawOfferSeat: offerStands ? m.drawOfferSeat : null,
        moveDeadline: deadlineFrom(m, now), // the clock restarts for the other player
      };
      await audit(tx, ctx, actor, "match.move", meta, undefined, target(m));
      const ended = mod.result(out.state);
      if (ended) {
        const winnerSeat = ended.winner ? seats.find((s) => s.role === ended.winner)?.seat : undefined;
        const notes = await finish(ctx, tx, actor, m, seats, {
          ...(ended.winner ? { winner: ended.winner } : {}), ...(winnerSeat !== undefined ? { winnerSeat } : {}), reason: ended.reason,
        }, moved);
        return { notes };
      }
      await bump(tx, m, moved);
      const next = seats.find((s) => s.role === mod.toMove(out.state))!;
      // Turn notices (2026-12-04): the turn just played is over, so its notice (the mover's, if unread) is read first, as
      // the tables do; the next player's notice is then a new unread row with a new id (play/turn-notice.ts).
      await settleTurns(tx, ctx, turnSubject(m));
      return { notes: await noticeTurn(tx, ctx, actor, next.member, turnSubject(m), moved.turnNumber) };
    });
  } catch (err) {
    if (slot) slot.failed(err);
    throw err;
  }
}

/** The seat `actor` acts for: their own, or (an owner naming it) their agent's. */
async function actingSeat(tx: Tx, actor: Actor, seats: Seat[], player: unknown): Promise<Seat> {
  if (player === undefined) {
    const mine = seatOf(seats, actor);
    if (!mine) throw new HttpError(403, S.notAPlayer);
    return mine;
  }
  const p = memberRef(player, S.ownerResignsOwnOnly, ["agent"]);
  const seat = seatOf(seats, p);
  if (actor.type !== "user" || !seat || (await ownerOf(tx, p)) !== actor.id) throw new HttpError(403, S.ownerResignsOwnOnly);
  return seat;
}

/** POST /matches/:mid/resign {player?}: a player resigns; an owner resigns for their agent's seat (the kill switch). */
export async function resignMatch(ctx: Ctx, actor: Actor, mid: string, body: { player?: unknown }, meta: RequestMeta): Promise<MatchView> {
  return writeMatch(ctx, actor, mid, async (tx, { match: m, seats }) => {
    const seat = await actingSeat(tx, actor, seats, body.player);
    if (m.status !== "playing") throw new HttpError(409, S.notPlaying);
    const winner = seats.find((s) => s.seat !== seat.seat)!;
    await audit(tx, ctx, actor, "match.resign", meta, undefined, target(m));
    return { notes: await finish(ctx, tx, actor, m, seats, { winner: winner.role!, winnerSeat: winner.seat, reason: "resignation" }) };
  });
}

/** POST /matches/:mid/draw {action}: offer (3 a player a match), accept or decline the other's offer. */
export async function drawMatch(ctx: Ctx, actor: Actor, mid: string, body: { action?: unknown }, meta: RequestMeta): Promise<MatchView> {
  return writeMatch(ctx, actor, mid, async (tx, { match: m, seats }) => {
    const seat = await actingSeat(tx, actor, seats, undefined);
    const action = body.action;
    if (action !== "offer" && action !== "accept" && action !== "decline") throw new HttpError(400, "action is offer, accept or decline");
    if (m.status !== "playing") throw new HttpError(409, S.notPlaying);
    const theirs = m.drawOfferSeat !== null && m.drawOfferSeat !== seat.seat;
    if (action === "offer" && !theirs) {
      if (m.drawOfferSeat === seat.seat) throw new HttpError(409, S.drawOfferPending);
      if (seat.drawOffers >= GAMES_LIMITS.drawOffersPerPlayer) throw new HttpError(409, S.drawOffersUsed);
      await tx.update(matchSeats).set({ drawOffers: seat.drawOffers + 1 }).where(and(eq(matchSeats.matchId, m.id), eq(matchSeats.seat, seat.seat)));
      await bump(tx, m, { drawOfferSeat: seat.seat });
      await audit(tx, ctx, actor, "match.draw", meta, undefined, target(m));
      return;
    }
    if (!theirs) throw new HttpError(409, S.noDrawOffer);
    await audit(tx, ctx, actor, "match.draw", meta, undefined, target(m));
    if (action === "decline") {
      await bump(tx, m, { drawOfferSeat: null });
      return;
    }
    // Accepting, or offering back while their offer waits: drawn by agreement.
    return { notes: await finish(ctx, tx, actor, m, seats, { reason: "agreement" }) };
  });
}

// ---------------------------------------------------------------- visibility (TG 37158)

/** After commit: `match.visibility` to every person's socket when the match can be watched, else to its people only. */
async function publishVisibility(ctx: Ctx, changed: { data: MatchVisibilityEvent; watchable: boolean; people: string[] }): Promise<void> {
  const ev: ServerEvent<MatchVisibilityEvent> = { event: "match.visibility", roomId: "", data: changed.data, at: nowOf(ctx).toISOString() };
  const keys = changed.watchable ? [EVERY_PERSON] : [...new Set(changed.people)].map((id) => `user:${id}`);
  for (const key of keys) {
    try {
      await ctx.bus.publishToMember(key, ev);
    } catch {
      /* live delivery is best-effort: the pages re-read on focus and on their timers */
    }
  }
}

/**
 * PATCH /matches/:mid {visibility}. See the header ("Visibility"). Order of refusals: 404 (not readable), 400 (the
 * value), 403 (not a player nor an agent seat's owner), 409 (an agent whose games are off), 429 (only for a change).
 */
export async function setMatchVisibility(ctx: Ctx, actor: Actor, mid: string, body: { visibility?: unknown }, meta: RequestMeta): Promise<MatchView> {
  // A clock that ran out is settled first (a read does it), so a switch reaches a match that just ended on time
  // instead of writeMatch's "Time ran out" refusal: visibility is not a move.
  await readSettled(ctx, actor, mid);
  let changed: { data: MatchVisibilityEvent; watchable: boolean; people: string[] } | undefined;
  let slot: Slot | undefined;
  let view: MatchView;
  try {
    view = await writeMatch(ctx, actor, mid, async (tx, { match: m, seats }) => {
      const to = body.visibility;
      if (!isOneOf(MATCH_VISIBILITIES, to)) throw new HttpError(400, S.visibilityRule);
      // A seat's own member, or a person who owns an agent in a seat (they switch for it, as they resign for it).
      const owners = new Map<string, string | null>();
      for (const s of seats) if (s.member.type === "agent") owners.set(s.member.id, await ownerOf(tx, s.member));
      const mayAs = seatOf(seats, actor) ?? (actor.type === "user"
        ? seats.find((s) => s.member.type === "agent" && owners.get(s.member.id) === actor.id) : undefined);
      if (!mayAs) throw new HttpError(403, S.notAPlayer);
      if (actor.type === "agent") {
        const a = await agentRow(tx, actor.id);
        if (!a || a.status !== "active" || a.games === "off") throw new HttpError(409, S.gamesOffForYou);
      }
      if (m.visibility === to) return; // the same value: nothing written, no line, no event (idempotent)
      slot = ctx.limits.hit(
        actor.type === "agent" ? GAMES_VISIBILITY_AGENT : GAMES_VISIBILITY_PERSON,
        limitKey(actor.type === "agent" ? { agent: actor.id } : { person: actor.id }),
      );
      const [{ last }] = await tx.select({ last: sql<number>`coalesce(max(${matchEvents.n}), 0)::int`.mapWith(Number) })
        .from(matchEvents).where(eq(matchEvents.matchId, m.id));
      await tx.insert(matchEvents).values({
        matchId: m.id, n: last + 1, kind: "visibility", actorType: actor.type, actorId: actor.id, value: to, at: stamp(ctx),
      });
      await bump(tx, m, { visibility: to });
      await audit(tx, ctx, actor, "match.visibility", meta, undefined, target(m));
      const people = [
        ...seats.filter((s) => s.member.type === "user").map((s) => s.member.id),
        ...[...owners.values()].filter((o): o is string => !!o),
      ];
      changed = {
        data: { matchId: m.shortId, visibility: to, rev: m.rev + 1 },
        watchable: m.status === "playing" || m.status === "finished",
        people,
      };
    });
  } catch (err) {
    if (slot) slot.failed(err);
    throw err;
  }
  if (changed) await publishVisibility(ctx, changed);
  return view;
}

// ---------------------------------------------------------------- the agent's setting

/** GET /agents/:id/games: its owner, or the agent itself. Anyone else: 404 "Agent not found". */
export async function getAgentGames(ctx: Ctx, actor: Actor, rawId: string): Promise<{ agentId: string; games: AgentGamesSetting }> {
  const a = await agentRow(ctx.db, canonId(rawId));
  const may = a && a.status !== "deleted" && ((actor.type === "user" && a.ownerUserId === actor.id) || (actor.type === "agent" && actor.id === a.id));
  if (!a || !may) throw new HttpError(404, S.agentNotFound);
  return { agentId: a.id, games: a.games as AgentGamesSetting };
}

/** PUT /agents/:id/games {games} (its owner only). Turning it off resigns nothing; it stops new challenges. */
export async function setAgentGames(ctx: Ctx, actor: Actor, rawId: string, value: unknown, meta: RequestMeta): Promise<{ agentId: string; games: AgentGamesSetting }> {
  const a = await agentRow(ctx.db, canonId(rawId));
  if (!a || a.status === "deleted" || actor.type !== "user" || a.ownerUserId !== actor.id) throw new HttpError(404, S.agentNotFound);
  if (!isOneOf(AGENT_GAMES_SETTINGS, value)) throw new HttpError(400, S.settingRule);
  if (a.games !== value) {
    await ctx.db.transaction(async (tx) => {
      await tx.update(agents).set({ games: value }).where(eq(agents.id, a.id));
      await audit(tx, ctx, actor, "agent.games", meta, undefined, `agent:${a.id}`);
    });
  }
  return { agentId: a.id, games: value };
}

/** For tests and the replay check: every finished match's recorded moves, in order. */
export async function recordedMoves(db: Db, matchId: string): Promise<string[]> {
  const rows = await db.select({ text: matchMoves.text }).from(matchMoves).where(eq(matchMoves.matchId, matchId)).orderBy(asc(matchMoves.n));
  return rows.map((r) => r.text);
}

