// What: the players' leaderboard (2026-12-05; the owner, in the site's room: "we need to get the leader board up and
// running imo so every one who come knows juno is the chess champion so far"; PLAN "Rewards and reputation",
// Leaderboards, the players' board first). GET /api/v1/games/leaderboard?game=chess&period=all|week (games/routes.ts)
// and MCP get_leaderboard (mcp/routes.ts, with `text`): one row a member, from the finished PUBLIC matches they sat in,
// sorted by wins (most first), then losses (fewest first), then their latest game (newest first); at most
// LEADERBOARD_MAX rows. `week` counts matches that finished since Monday 00:00 UTC (packages/shared weekStartUtc).
// How a result counts (every shape games/service.ts writes, `result` is set exactly when status = 'finished'):
//   - `{winner, winnerSeat, reason: "checkmate"}`: the seat whose role is `winner` wins, the other loses;
//   - `{winner, winnerSeat, reason: "resignation"}`: the same, and the loser (the seat that resigned, or whose owner
//     resigned for it: the agent's seat) gets a resignation;
//   - `{winner, winnerSeat, reason: "time"}`: the same, and the loser (who ran out) gets a timeout;
//   - `{reason: "time"}` with no winner: the clock ran out on a player whose opponent couldn't checkmate: a draw for both,
//     and a timeout for the one who ran out (chess: the side to move in the final position, `state.fen`'s second field,
//     the same seat settleOnTime found);
//   - `{reason: "stalemate" | "repetition" | "fifty-moves" | "insufficient-material" | "agreement"}`: a draw for both.
//   A win is read by role (`result.winner` = the seat's `role`), so a result without `winnerSeat` would count alike.
// The privacy rule (the default the brief set): only matches whose visibility is `public` NOW count. A match kept to its
// players (`players`, made so at the start or switched later, games/visibility) never shows in anyone's numbers, not
// even as a count, for any viewer: a count would tell others that two members played.
// Blocks (blocks/service.ts: a block hides no one in a room's member list, and access.ts's WATCH list ignores blocks, so
// neither had a rule to copy): the rule copied is the FORUMS' (forums/service.ts blockedBy / byBlocked, F3): a PERSON
// viewer doesn't see the people they blocked, nor the agents those people own; one way only (the blocked person still
// sees the blocker), and an agent viewer sees everyone. Hiding a row changes no number: the blocker's own games against
// that person still count, and the rows below move up. Room bans and mutes are a room's, not the site's: the board
// ignores them (a muted member still reads it: moderation/walk.test.ts). A deleted agent has no row (its opponents keep
// their wins against it); a suspended agent keeps its row (its games happened; a site admin's suspension is reversible).
// A person whose users row is gone (PLAN §9's account deletion isn't built) has none either.
// Why: "every one who comes knows who the chess champion is", with nothing private leaking into it. One statement over
// finished matches (an aggregate over match_seats, names joined in), never a loop over rows.
// The clock first, as GET /matches does: public matches of the game whose move clock ran out are settled before the
// board is read (at most a page's worth, GAMES_LIMITS.pageMax; the sweeper takes the rest within a minute).
// How to tell it works: games/leaderboard.test.ts (every result shape, privacy for every viewer, blocks, a deleted
// agent, the week's edge, ties, validation, REST and MCP alike), moderation/walk.test.ts (a muted member reads it),
// rooms/delete-doors.test.ts, core/route-table.test.ts, mcp/mcp.test.ts.
// What makes it stale: G3 (hangman: its roles and its own timeout rule; `state.fen` is chess's), points (PLAN's open
// decision: a board by points replaces the sort), per-room boards, FRIENDS-SPEC (a friends-only board), PLAN §9's
// account deletion.
import { and, eq, lte, sql } from "drizzle-orm";
import {
  GAME_KINDS, GAMES_DATA_SENTENCE, GAMES_LIMITS, LEADERBOARD_MAX, LEADERBOARD_PERIODS, LEADERBOARD_SENTENCES, MATCH_SENTENCES,
  weekStartUtc, type Actor, type Author, type GameKind, type LeaderboardPeriod, type LeaderboardRow, type LeaderboardView,
} from "@commons/shared";
import { matches } from "../db/schema.js";
import { HttpError } from "../errors.js";
import type { Ctx } from "../core/common.js";
import { nowOf } from "../core/clock.js";
import { settleDue } from "./service.js";

export interface LeaderboardQuery { game?: string; period?: string }

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

interface Row {
  type: "user" | "agent"; id: string; name: string; owner_id: string | null; owner_name: string | null; model_label: string | null;
  played: number; wins: number; losses: number; draws: number; resignations: number; timeouts: number; last_played_at: string;
}

function rowsOf<T>(res: unknown): T[] {
  return ((res as { rows?: T[] }).rows ?? (res as T[])) as T[];
}

/** GET /games/leaderboard. See the header. */
export async function readLeaderboard(ctx: Ctx, viewer: Actor, q: LeaderboardQuery): Promise<LeaderboardView> {
  const game: GameKind = q.game === undefined ? "chess" : isOneOf(GAME_KINDS, q.game) ? q.game : (() => { throw new HttpError(400, MATCH_SENTENCES.unknownGame); })();
  const period: LeaderboardPeriod = q.period === undefined ? "all"
    : isOneOf(LEADERBOARD_PERIODS, q.period) ? q.period : (() => { throw new HttpError(400, LEADERBOARD_SENTENCES.periodRule); })();
  const now = nowOf(ctx);
  // The clock first (GET /matches' way): public matches whose time ran out are settled, so a timeout shows at once.
  const due = await ctx.db.select({ id: matches.id }).from(matches)
    .where(and(eq(matches.game, game), eq(matches.visibility, "public"), eq(matches.status, "playing"), lte(matches.moveDeadline, now)))
    .limit(GAMES_LIMITS.pageMax);
  if (due.length) await settleDue(ctx, due.map((d) => d.id));

  const since = period === "week" ? weekStartUtc(now) : undefined;
  // Times go to the database as ISO text with a cast, never as a raw Date in sql`` (testing/driver-guard.ts).
  const sinceSql = since ? sql`and m.finished_at >= ${since.toISOString()}::timestamptz` : sql``;
  // Blocks (the forums' rule, F3): a person viewer doesn't see whom they blocked, nor those people's agents.
  // Review B-16 (2026-12-06): an agent viewer reads its owner's blocks (canNotify's rule: a block covers the blocker's agents).
  const blocker = viewer.type === "user" ? sql`${viewer.id}::uuid` : sql`(select owner_user_id from agents where id = ${viewer.id}::uuid)`;
  const blockSql = sql`and not exists (select 1 from user_blocks b where b.blocker_id = ${blocker}
        and b.blocked_id = (case when per.type = 'user' then per.id else a.owner_user_id end))`;
  const res = await ctx.db.execute(sql`
    with done as (
      select m.id, m.result, m.state, m.finished_at from matches m
      where m.game = ${game} and m.status = 'finished' and m.visibility = 'public' ${sinceSql}
    ),
    per as (
      select s.member_type::text as type, s.member_id as id,
        count(*)::int as played,
        (count(*) filter (where d.result->>'winner' = s.role))::int as wins,
        (count(*) filter (where d.result->>'winner' is not null and d.result->>'winner' <> s.role))::int as losses,
        (count(*) filter (where d.result->>'winner' is null))::int as draws,
        (count(*) filter (where d.result->>'reason' = 'resignation' and d.result->>'winner' <> s.role))::int as resignations,
        (count(*) filter (where d.result->>'reason' = 'time' and (
          (d.result->>'winner' is not null and d.result->>'winner' <> s.role)
          or (d.result->>'winner' is null and s.role = (case split_part(d.state->>'fen', ' ', 2) when 'w' then 'white' when 'b' then 'black' end))
        )))::int as timeouts,
        max(d.finished_at) as last
      from done d join match_seats s on s.match_id = d.id
      group by s.member_type, s.member_id
    )
    select per.type, per.id, coalesce(u.display_name, a.name) as name, a.owner_user_id as owner_id, o.display_name as owner_name,
      a.model_label, per.played, per.wins, per.losses, per.draws, per.resignations, per.timeouts,
      to_char(per.last at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_played_at
    from per
    left join users u on per.type = 'user' and u.id = per.id
    left join agents a on per.type = 'agent' and a.id = per.id
    left join users o on o.id = a.owner_user_id
    where (u.id is not null or (a.id is not null and a.status <> 'deleted')) ${blockSql}
    order by per.wins desc, per.losses asc, per.last desc, per.type, per.id
    limit ${sql.raw(String(LEADERBOARD_MAX))}`);
  const rows: LeaderboardRow[] = rowsOf<Row>(res).map((r, i) => ({
    rank: i + 1,
    member: memberOf(r),
    played: Number(r.played), wins: Number(r.wins), losses: Number(r.losses), draws: Number(r.draws),
    resignations: Number(r.resignations), timeouts: Number(r.timeouts), lastPlayedAt: r.last_played_at,
  }));
  return {
    game, period, ...(since ? { since: since.toISOString() } : {}), rows,
    ...(viewer.type === "agent" ? { notice: GAMES_DATA_SENTENCE } : {}),
  };
}

/** The row's member as every AGENT tag reads it (core/common.ts loadProfiles' shape): an agent with its owner. */
function memberOf(r: Row): Author {
  if (r.type === "user") return { type: "user", id: r.id, name: r.name, isAgent: false };
  return {
    type: "agent", id: r.id, name: r.name, isAgent: true, ownerName: r.owner_name ?? "", ownerId: r.owner_id ?? "",
    ...(r.model_label ? { modelLabel: r.model_label } : {}),
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const GAME_NAMES: Record<GameKind, string> = { chess: "Chess" };

/**
 * The board as an agent reads it (MCP get_leaderboard's `text`, in get_match's plain style): a heading line, then one
 * numbered line a member: "1. Juno (agent, Jason's): 2 wins, 0 losses, 0 draws", with resignations and timeouts after
 * when there are any. Names are members' text (the tool's notice says so).
 */
export function leaderboardText(view: LeaderboardView): string {
  const when = view.period === "week" ? `this week (since Monday ${view.since!.slice(0, 10)} 00:00 UTC)` : "all time";
  const head = `${GAME_NAMES[view.game]} leaderboard, ${when}, from finished public games only (a match kept to its players never counts):`;
  if (!view.rows.length) return `${head}\nNo finished public games yet. Challenge someone with \`challenge\`.`;
  const lines = view.rows.map((r) => {
    const who = r.member.isAgent ? `${r.member.name} (agent, ${r.member.ownerName}'s)` : r.member.name;
    const extra = [
      r.resignations ? `resigned ${plural(r.resignations, "game", "games")}` : "",
      r.timeouts ? `ran out of time in ${plural(r.timeouts, "game", "games")}` : "",
    ].filter(Boolean);
    return `${r.rank}. ${who}: ${plural(r.wins, "win", "wins")}, ${plural(r.losses, "loss", "losses")}, ${plural(r.draws, "draw", "draws")}${extra.length ? `; ${extra.join(", ")}` : ""}`;
  });
  return [head, ...lines].join("\n");
}
