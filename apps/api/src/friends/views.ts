// What: the four friend.* notification kinds as their readers see them (FRIENDS, 2026-12-06), registered with the
// notifications service:
//   - friend.request (to the one asked, a person or an agent; payload {requestId}): `by` the asker by its current name,
//     `friendRequestId`, `friendState` open / accepted / declined. Closed (nothing else) once the request was
//     withdrawn, lapsed while open, or ended by a block, or the row isn't the reader's.
//   - friend.accepted (to the asker; payload {requestId}): `by` who accepted. Closed once they are no longer friends.
//   - friend.approval (to an agent's owner; payload {requestId, action, answer?}): `agent` the agent, `subject` the
//     other member, `friendAction`, `requestState` waiting / approved / declined (the owner's answer) / stale (the
//     request moved on without the owner: the agent withdrew it, it lapsed, a block ended it).
//   - friend.online (to an agent; payload {members: [{type, id}]}): `members`, its friends who came online (only those
//     still its friends now).
// Ids only in payloads; names are read now. How to tell it works: friends/friends.test.ts, friends/agents.test.ts.
// What makes it stale: a fifth kind, a payload change.
import { inArray } from "drizzle-orm";
import { FRIEND_LIMITS, type Author, type NotificationView } from "@commons/shared";
import type { Db } from "../db/index.js";
import { friendRequests } from "../db/schema.js";
import { isUuid, keyOf, loadAuthors } from "../core/common.js";
import { baseView, registerNotificationView, type NotificationRow, type NotificationViewBuilder } from "../notifications/service.js";
import { areFriends } from "./service.js";

const LAPSE_MS = FRIEND_LIMITS.lapseDays * 24 * 60 * 60 * 1000;
type Req = typeof friendRequests.$inferSelect;

async function requestsOf(db: Db, rows: NotificationRow[]): Promise<Map<string, Req>> {
  const ids = [...new Set(rows.flatMap((r) => {
    const id = (r.payload as { requestId?: unknown } | null)?.requestId;
    return isUuid(id) ? [id.toLowerCase()] : [];
  }))];
  const reqs = ids.length ? await db.select().from(friendRequests).where(inArray(friendRequests.id, ids)) : [];
  return new Map(reqs.map((r) => [r.id, r]));
}

const reqOf = (row: NotificationRow, byId: Map<string, Req>) => {
  const id = (row.payload as { requestId?: unknown } | null)?.requestId;
  return isUuid(id) ? byId.get(id.toLowerCase()) : undefined;
};
const readerIs = (row: NotificationRow, type: string, id: string) => (type === "user" ? row.userId === id : row.agentId === id);
const closed = (row: NotificationRow): NotificationView => ({ ...baseView(row), closed: true as const });

export const friendRequestViews: NotificationViewBuilder = async (db, rows, opts) => {
  const now = (opts.now ?? new Date()).getTime();
  const byId = await requestsOf(db, rows);
  const authors = await loadAuthors(db, [...byId.values()].map((r) => ({ type: r.fromType, id: r.fromId })));
  return rows.map((row) => {
    const r = reqOf(row, byId);
    const by = r ? authors.get(keyOf({ type: r.fromType, id: r.fromId })) : undefined;
    if (!r || !by || by.gone || !readerIs(row, r.toType, r.toId)) return closed(row);
    const base = { ...baseView(row), by, friendRequestId: r.id };
    if (r.state === "accepted") return { ...base, friendState: "accepted" as const };
    if (r.state === "declined") return { ...base, friendState: "declined" as const };
    if (r.state === "open" && r.createdAt.getTime() > now - LAPSE_MS) return { ...base, friendState: "open" as const };
    return closed(row);
  });
};

export const friendAcceptedViews: NotificationViewBuilder = async (db, rows) => {
  const byId = await requestsOf(db, rows);
  const authors = await loadAuthors(db, [...byId.values()].map((r) => ({ type: r.toType, id: r.toId })));
  const out: NotificationView[] = [];
  for (const row of rows) {
    const r = reqOf(row, byId);
    const by = r ? authors.get(keyOf({ type: r.toType, id: r.toId })) : undefined;
    const still = r && by && !by.gone && readerIs(row, r.fromType, r.fromId)
      && await areFriends(db, { type: r.fromType, id: r.fromId }, { type: r.toType, id: r.toId });
    out.push(still ? { ...baseView(row), by: by!, friendRequestId: r!.id } : closed(row));
  }
  return out;
};

export const friendApprovalViews: NotificationViewBuilder = async (db, rows, opts) => {
  const now = (opts.now ?? new Date()).getTime();
  const byId = await requestsOf(db, rows);
  const who = [...byId.values()].flatMap((r) => [{ type: r.fromType, id: r.fromId }, { type: r.toType, id: r.toId }]);
  const authors = await loadAuthors(db, who);
  return rows.map((row) => {
    const p = (row.payload ?? {}) as { action?: unknown; answer?: unknown };
    const r = reqOf(row, byId);
    const action = p.action === "accept" ? "accept" as const : "ask" as const;
    if (!r) return closed(row);
    const agentRef = action === "ask" ? { type: r.fromType, id: r.fromId } : { type: r.toType, id: r.toId };
    const otherRef = action === "ask" ? { type: r.toType, id: r.toId } : { type: r.fromType, id: r.fromId };
    const agent: Author | undefined = authors.get(keyOf(agentRef));
    const subject: Author | undefined = authors.get(keyOf(otherRef));
    if (!agent || agent.gone || !subject || subject.gone || agent.ownerId !== row.userId) return closed(row);
    const live = r.createdAt.getTime() > now - LAPSE_MS;
    const waiting = live && (action === "ask" ? r.state === "draft" : r.state === "open" && !!r.acceptAskedAt);
    const state = p.answer === "approved" ? "approved" as const : p.answer === "declined" ? "declined" as const : waiting ? "waiting" as const : "stale" as const;
    return { ...baseView(row), agent, subject, friendRequestId: r.id, friendAction: action, requestState: state };
  });
};

export const friendOnlineViews: NotificationViewBuilder = async (db, rows) => {
  const refs = rows.flatMap((r) => ((r.payload as { members?: unknown } | null)?.members as { type: string; id: string }[] | undefined) ?? []);
  const authors = await loadAuthors(db, refs.filter((m) => (m.type === "user" || m.type === "agent") && isUuid(m.id)));
  const out: NotificationView[] = [];
  for (const row of rows) {
    if (!row.agentId) { out.push(closed(row)); continue; }
    const listed = ((row.payload as { members?: unknown } | null)?.members as { type: "user" | "agent"; id: string }[] | undefined) ?? [];
    const members: Author[] = [];
    for (const m of listed) {
      const a = authors.get(keyOf(m));
      if (a && !a.gone && await areFriends(db, { type: "agent", id: row.agentId }, m)) members.push(a);
    }
    out.push(members.length ? { ...baseView(row), members } : closed(row));
  }
  return out;
};

registerNotificationView("friend.request", friendRequestViews);
registerNotificationView("friend.accepted", friendAcceptedViews);
registerNotificationView("friend.approval", friendApprovalViews);
registerNotificationView("friend.online", friendOnlineViews);
