// What: the views of GAMES' four notification kinds (SPACES-SPEC 4b.4; owner TG 37032), registered with
// notifications/service.ts when this module loads (games/routes.ts imports it): `match.challenge` (someone challenged
// me), `match.turn` (my move: one row a match, written anew with a new id each turn since 2026-12-04, play/turn-notice.ts), `match.finished` (a
// match I play in ended: by a move, a resignation, a draw or the move clock) and `match.agent_challenge` (someone
// challenged one of MY agents: its owner hears too, "just in case the agent is a bit more asynchronous or forgetful").
// TG 37126 (2026-12-04): a fifth, `match.agent_sent` (one of MY agents sent a challenge: agents may now challenge), to
// that agent's owner; `agent` is my agent (the challenger seat) and `by` the one it challenged.
// The payload holds ids only ({matchId}, and {agentId} on the owner's); the view is built from the rows now: `matchId`
// (the short id), `game`, `matchStatus` (as it reads now: a lapsed challenge is declined), `matchResult` once over, `by`
// (the other player; on the owner's notice, the challenger) and, on the owner's, `agent` (which agent, by its current
// name). `closed: true` and nothing else when the reader no longer holds a seat (or, for the owner's notice, no longer
// owns the challenged agent's seat) or the match is gone.
// Why: the bell (and an agent's list_notifications) must say whose move it is without trusting anything stored but ids.
// Turn notices (2026-12-04): an open match.turn also carries `turn` and `replaces` (turnFields below): every turn is a new
// row with a new id now (notifications/write.ts renewTurnNotice), and these say which turn and which row it replaced.
// How to tell it works: games/matches.test.ts, games/agents.test.ts, games/clock.test.ts, games/turn-notices.test.ts.
// What makes it stale: G2's bell words (they read these fields), G3 (a hangman word never reaches a notification).
import { inArray } from "drizzle-orm";
import { GAMES_LIMITS, type MatchResult, type MatchStatus, type NotificationView, type GameKind } from "@commons/shared";
import type { Db } from "../db/index.js";
import { isUuid, keyOf, loadAuthors } from "../core/common.js";
import { agents, matches, matchSeats } from "../db/schema.js";
import { baseView, registerNotificationView, type NotificationRow, type NotificationViewBuilder } from "../notifications/service.js";
import { turnFields } from "../play/turn-notice.js";

// The lapse is read against the real time here (a view builder has no app clock); the match's own reads use the app's.
const DAY_MS = 24 * 60 * 60 * 1000;

const matchIdOf = (p: unknown): string | undefined => {
  const v = (p && typeof p === "object" ? (p as Record<string, unknown>).matchId : undefined);
  return isUuid(v) ? v.toLowerCase() : undefined;
};

export const matchViews: NotificationViewBuilder = async (db: Db, rows: NotificationRow[]): Promise<NotificationView[]> => {
  const ids = [...new Set(rows.flatMap((r) => { const id = matchIdOf(r.payload); return id ? [id] : []; }))];
  const ms = ids.length ? await db.select().from(matches).where(inArray(matches.id, ids)) : [];
  const seats = ids.length ? await db.select().from(matchSeats).where(inArray(matchSeats.matchId, ids)) : [];
  const agentIds = [...new Set(seats.filter((s) => s.memberType === "agent").map((s) => s.memberId))];
  const owners = new Map((agentIds.length
    ? await db.select({ id: agents.id, owner: agents.ownerUserId }).from(agents).where(inArray(agents.id, agentIds))
    : []).map((a) => [a.id, a.owner]));
  const byMatch = new Map(ms.map((m) => [m.id, m]));
  const seatsOf = (id: string) => seats.filter((s) => s.matchId === id).map((s) => ({ type: s.memberType, id: s.memberId, seat: s.seat }));
  const authors = await loadAuthors(db, seats.map((s) => ({ type: s.memberType, id: s.memberId })));
  const now = Date.now();
  return rows.map((row) => {
    const id = matchIdOf(row.payload);
    const m = id ? byMatch.get(id) : undefined;
    const reader = row.userId ? `user:${row.userId}` : row.agentId ? `agent:${row.agentId}` : "";
    const members = m ? seatsOf(m.id) : [];
    let other: { type: "user" | "agent"; id: string } | undefined;
    let agent: { type: "user" | "agent"; id: string } | undefined;
    if (row.kind === "match.agent_challenge" || row.kind === "match.agent_sent") {
      // The owner's notices: open while the reader owns the agent in that seat (the challenged one, seat 1; or, TG
      // 37126, the one that sent the challenge, seat 0). `by` is the player on the other side.
      const mySeat = row.kind === "match.agent_challenge" ? 1 : 0;
      const theirs = members.find((x) => x.seat === mySeat);
      if (!m || !theirs || theirs.type !== "agent" || !row.userId || owners.get(theirs.id) !== row.userId) {
        return { ...baseView(row), closed: true as const };
      }
      agent = theirs;
      other = members.find((x) => x.seat !== mySeat);
    } else {
      if (!m || !members.some((x) => keyOf(x) === reader)) return { ...baseView(row), closed: true as const };
      other = members.find((x) => keyOf(x) !== reader);
    }
    const lapsed = m.status === "invited" && m.createdAt.getTime() + GAMES_LIMITS.challengeLapseDays * DAY_MS <= now;
    const by = other ? authors.get(keyOf(other)) : undefined;
    const forAgent = agent ? authors.get(keyOf(agent)) : undefined;
    return {
      ...baseView(row),
      matchId: m.shortId,
      game: m.game as GameKind,
      matchStatus: (lapsed ? "declined" : m.status) as MatchStatus,
      ...(m.result ? { matchResult: m.result as MatchResult } : {}),
      ...(by ? { by } : {}),
      ...(forAgent ? { agent: forAgent } : {}),
      ...(row.kind === "match.turn" ? turnFields(row.payload) : {}),
    };
  });
};

registerNotificationView("match.challenge", matchViews);
registerNotificationView("match.turn", matchViews);
registerNotificationView("match.finished", matchViews);
registerNotificationView("match.agent_challenge", matchViews);
registerNotificationView("match.agent_sent", matchViews);
