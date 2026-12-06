// What: reading the audit log and a message's history (PHASE2-SPEC A5b). listRoomAudit (GET /rooms/:id/audit, the
// room's owner and mods): the agent-related rows of one room, newest first, never an IP. listAgentAudit
// (GET /agents/:id/audit, the agent's owner): rows by the agent or targeting `agent:<id>`, with an IP only where the actor
// is the agent itself or its owner (a mod's or an admin's address never reaches an owner). messageHistory
// (GET /messages/:id/history, the room's owner and mods): every body an edit replaced, and a deleted message's kept body.
// saveRevision is what editMessage (chat/service.ts) calls inside its transaction to keep the replaced body.
// Why: an agent's owner and a room's mods need to see what an agent did and what was done to it, and an injection
// posted into a room must not be edit-able or delete-able out of the record.
// How to tell it works: audit/audit.test.ts.
// A7b (2026-12-02): messageHistory also carries agentMentions (the agents the message named by id), so the history
// view highlights what the room showed; tested in chat/mention-views.test.ts.
// PHASE3-SPEC B1 repair (2026-12-02, checker): a stored system line's history answers what its pages answer (`system`;
// once hidden, the hidden view and no agentMentions, for the owner and mods too); tested in chat/system-lines.test.ts.
// 2026-12-05 (owner's call TG 36722, "Keep it"): a hide's reason is stored on the line (messages.hidden_reason); the
// room's two lists fill it on each `message.hide` row (`?kind=moderation` now lists those rows too) and a hidden line's
// history carries it, all owner and mods only (chat/hide-reason.test.ts).
// What makes it stale: a new agent action outside the room filter's three clauses (it won't show in a room's audit),
// the web's AGENT ACTIVITY view (components/agent-activity.ts) needing a field (add it to the shared AuditEntry first),
// a person-facing audit view (Phase 3).
import { and, asc, desc, eq, inArray, isNotNull, like, or, sql, type SQL } from "drizzle-orm";
import type { Actor, AuditEntry, AuditPage, MessageHistory } from "@commons/shared";
import { agents, auditLog, messageMentions, messageRevisions, messages, roomMembers } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { stamp, type Clocked } from "../core/clock.js";
import { authorOf, canonId, isModerator, isUuid, keyOf, loadAuthors, requireMember, type Ctx, type Tx } from "../core/common.js";
// A cycle with chat/service.ts (it imports saveRevision): functions only, none called while either module loads.
import { isSystemRow, storedHideReason, toView, withLineRead } from "../chat/service.js";
import { arenaLineReads } from "../tabletop/arena-lines.js"; // 2026-12-05: an arena's roll named, as its pages show it
// MOD-CONTROLS-SPEC section 7: the sanction record behind each moderation row (only moderation/ reads the table).
import { sanctionFacts } from "../moderation/service.js";

export const DEFAULT_AUDIT_PAGE = 50;
export const MAX_AUDIT_PAGE = 100;
export const ROOM_AUDIT_MODS_ONLY = "Only the room owner and mods read its audit log";
export const HISTORY_MODS_ONLY = "Only the room owner and mods read message history";
export const BEFORE_NOT_HERE = "before is not an entry here";
const MESSAGE_NOT_FOUND = "Message not found";
const AGENT_NOT_FOUND = "Agent not found";
const PEOPLE_ONLY = "Only people read the audit log";

/**
 * The room filter, as the spec writes it (the room id is the caller's). Repair (2026-12-02, verifier): public rooms'
 * room.visibility (target room:<id>:<was>-><now>) and room.join (target room:<id>) rows were written but never shown.
 */
// PHASE3-SPEC B1 (2026-12-02): message.hide, a mod hiding a system line (M2a's filter names it; it lands with the action).
// UPLOADS-SPEC F1e (2026-12-03): file.remove.mod (a mod's removal, with or without a report: the log must not say who was
// reported) and file.restore.
const ROOM_ACTIONS = ["room.settings", "message.edit", "message.delete", "room.visibility", "room.join", "message.hide", "file.remove.mod", "file.restore"];
const roomFilter = (roomId: string) => and(
  eq(auditLog.roomId, roomId),
  or(eq(auditLog.actorType, "agent"), like(auditLog.action, "room.agent.%"), inArray(auditLog.action, ROOM_ACTIONS)),
)!;

// Room delete (2026-12-02): rows in a deleted room wait with the room (they come back with a restore; after a purge
// they read again, ids only, the room gone), so an agent's audit is no door to a deleted room either.
const agentFilter = (agentId: string) => and(
  or(and(eq(auditLog.actorType, "agent"), eq(auditLog.actorId, agentId)), eq(auditLog.target, `agent:${agentId}`)),
  sql`(${auditLog.roomId} is null or not exists (select 1 from rooms dr where dr.id = ${auditLog.roomId} and dr.deleted_at is not null))`,
)!;

type AuditRow = typeof auditLog.$inferSelect;

/**
 * One newest-first page of `filter`. Order (at desc, id desc); the cursor is an entry id that must itself pass the
 * filter (else 400), compared as the stored (at, id) pair in SQL, so microsecond timestamps never repeat or skip a row.
 */
async function page(ctx: Ctx, filter: SQL, opts: { before?: string; limit?: number }): Promise<{ rows: AuditRow[]; hasMore: boolean }> {
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_AUDIT_PAGE, 1), MAX_AUDIT_PAGE);
  let where = filter;
  const before = canonId(opts.before);
  if (before !== undefined) {
    if (!isUuid(before)) throw new HttpError(400, BEFORE_NOT_HERE);
    const [c] = await ctx.db.select({ id: auditLog.id }).from(auditLog).where(and(eq(auditLog.id, before), filter)).limit(1);
    if (!c) throw new HttpError(400, BEFORE_NOT_HERE);
    where = and(where, sql`(${auditLog.at}, ${auditLog.id}) < (select c.at, c.id from audit_log c where c.id = ${before})`)!;
  }
  const rows = await ctx.db.select().from(auditLog).where(where).orderBy(desc(auditLog.at), desc(auditLog.id)).limit(limit + 1);
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

async function toEntries(ctx: Ctx, rows: AuditRow[], showIp: (r: AuditRow) => boolean): Promise<AuditEntry[]> {
  const authors = await loadAuthors(ctx.db, rows.map((r) => ({ type: r.actorType, id: r.actorId })));
  return rows.map((r) => ({
    id: r.id,
    at: r.at.toISOString(),
    action: r.action,
    actor: authors.get(keyOf({ type: r.actorType, id: r.actorId }))!,
    ...(r.roomId ? { roomId: r.roomId } : {}),
    ...(r.target ? { target: r.target } : {}),
    ...(r.ip && showIp(r) ? { ip: r.ip } : {}),
    ...(r.count != null ? { count: r.count } : {}),
    ...(r.status != null ? { status: r.status } : {}),
  }));
}

/**
 * MOD-CONTROLS-SPEC (MC) section 7: `?kind=moderation` returns exactly the room's `room.sanction.*`, `invite.revoke` and
 * `member.return` rows (normal joins are not in it: they can't be told from a return by invite). 2026-12-05 (owner's call
 * TG 36722): and `message.hide`, a mod hiding a line, with the reason the hide stored.
 */
const moderationFilter = (roomId: string) => and(
  eq(auditLog.roomId, roomId),
  or(like(auditLog.action, "room.sanction.%"), inArray(auditLog.action, ["invite.revoke", "member.return", "message.hide"])),
)!;
export const AUDIT_KIND_RULE = "kind is moderation, or none";

/**
 * 2026-12-05 (owner's call TG 36722, "Keep it"): each `message.hide` entry in `entries` (target `message:<id>`) gets the
 * reason its hide stored on the line, when one was (as a sanction's reason is stored once, on the sanction, and each
 * audit row points at it). Only the room's lines are read (a target naming a line elsewhere fills nothing). Callers are
 * the room audit's two lists, owner and mods only.
 */
async function withHideReasons(ctx: Ctx, roomId: string, entries: AuditEntry[]): Promise<AuditEntry[]> {
  const lineOf = (e: AuditEntry) => (e.action === "message.hide" && e.target?.startsWith("message:") ? e.target.slice(8).toLowerCase() : undefined);
  const ids = [...new Set(entries.flatMap((e) => { const id = lineOf(e); return id && isUuid(id) ? [id] : []; }))];
  if (!ids.length) return entries;
  const rows = await ctx.db
    .select({ id: messages.id, reason: messages.hiddenReason })
    .from(messages)
    .where(and(inArray(messages.id, ids), eq(messages.roomId, roomId), eq(messages.kind, "system"), isNotNull(messages.hiddenAt)));
  const reasons = new Map(rows.flatMap((r) => (r.reason ? [[r.id, r.reason] as const] : [])));
  return entries.map((e) => {
    const reason = reasons.get(lineOf(e) ?? "");
    return reason ? { ...e, reason } : e;
  });
}

/**
 * GET /rooms/:id/audit: owner and mods (a member 403, anyone else 404). No IPs, no bodies (audit rows hold none).
 * MC section 7: `kind=moderation` lists the moderation rows instead, each `room.sanction.*` row carrying its sanction's
 * reason, person, kind and end (moderation/service.ts sanctionFacts: the reason is stored once, on the sanction).
 * 2026-12-05: a `message.hide` row, in either list, carries the reason stored on the line (withHideReasons).
 */
export async function listRoomAudit(
  ctx: Ctx, actor: Actor, roomId: string, opts: { before?: string; limit?: number; kind?: string },
): Promise<AuditPage> {
  roomId = canonId(roomId);
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  if (actor.type !== "user" || !isModerator(member.role)) throw new HttpError(403, ROOM_AUDIT_MODS_ONLY);
  if (opts.kind !== undefined && opts.kind !== "moderation") throw new HttpError(400, AUDIT_KIND_RULE);
  if (opts.kind === "moderation") {
    const { rows, hasMore } = await page(ctx, moderationFilter(room.id), opts);
    const entries = await toEntries(ctx, rows, () => false);
    const ids = rows.flatMap((r) => (r.action.startsWith("room.sanction.") && r.target?.startsWith("sanction:") ? [r.target.slice(9)] : []));
    const facts = await sanctionFacts(ctx.db, ids);
    const filled = entries.map((e) => {
      const f = e.action.startsWith("room.sanction.") && e.target?.startsWith("sanction:") ? facts.get(e.target.slice(9).toLowerCase()) : undefined;
      return f ? { ...e, reason: f.reason, subject: f.subject, sanctionKind: f.kind, ...(f.until ? { until: f.until } : {}) } : e;
    });
    return { entries: await withHideReasons(ctx, room.id, filled), hasMore };
  }
  const { rows, hasMore } = await page(ctx, roomFilter(room.id), opts);
  return { entries: await withHideReasons(ctx, room.id, await toEntries(ctx, rows, () => false)), hasMore };
}

/**
 * GET /agents/:id/audit: the agent's owner only (anyone else's agent, or a deleted one, is 404, like every :id route).
 * IPs only on rows whose actor is the agent itself or its owner.
 */
export async function listAgentAudit(ctx: Ctx, actor: Actor, agentId: string, opts: { before?: string; limit?: number }): Promise<AuditPage> {
  agentId = canonId(agentId);
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY);
  if (!isUuid(agentId)) throw new HttpError(404, AGENT_NOT_FOUND);
  const [agent] = await ctx.db
    .select({ id: agents.id, ownerUserId: agents.ownerUserId, status: agents.status })
    .from(agents)
    .where(eq(agents.id, agentId))
    .limit(1);
  if (!agent || agent.ownerUserId !== actor.id || agent.status === "deleted") throw new HttpError(404, AGENT_NOT_FOUND);
  const { rows, hasMore } = await page(ctx, agentFilter(agent.id), opts);
  const own = (r: AuditRow) =>
    (r.actorType === "agent" && r.actorId === agent.id) || (r.actorType === "user" && r.actorId === agent.ownerUserId);
  return { entries: await toEntries(ctx, rows, own), hasMore };
}

/**
 * Inside editMessage's transaction, before its UPDATE: lock the message row (FOR NO KEY UPDATE), refuse a message deleted meanwhile (409,
 * like the check before the transaction), and keep the body being replaced. Locks only the message row (LOCK ORDER
 * step 4: nothing else in the chain holds message rows).
 * Repair (2026-12-02): returns false, saving nothing, when the locked body already equals `newBody` (an identical edit
 * committed after the caller's no-op check): the caller then treats the edit as the no-op it is.
 */
export async function saveRevision(tx: Tx, messageId: string, by: Actor, newBody: string, clock: Clocked): Promise<boolean> {
  const [cur] = await tx
    .select({ body: messages.body, deletedAt: messages.deletedAt })
    .from(messages)
    .where(eq(messages.id, messageId))
    .for("no key update"); // the lock the UPDATE after it takes anyway: reactions' FK key shares aren't blocked
  if (!cur || cur.deletedAt) throw new HttpError(409, "That message was deleted");
  if (cur.body === newBody) return false;
  await tx.insert(messageRevisions).values({ messageId, body: cur.body, byType: by.type, byId: by.id, replacedAt: stamp(clock) });
  return true;
}

/**
 * GET /messages/:id/history: the room's owner and mods (a member 403; a message in a room I'm not in, or no such
 * message, 404). The body as stored, kept for a deleted message, and every replaced body oldest first.
 */
export async function messageHistory(ctx: Ctx, actor: Actor, messageId: string): Promise<MessageHistory> {
  messageId = canonId(messageId);
  if (!isUuid(messageId)) throw new HttpError(404, MESSAGE_NOT_FOUND);
  const [row] = await ctx.db
    .select({ msg: messages, role: roomMembers.role })
    .from(messages)
    .innerJoin(
      roomMembers,
      and(eq(roomMembers.roomId, messages.roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)),
    )
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!row) throw new HttpError(404, MESSAGE_NOT_FOUND);
  if (actor.type !== "user" || !isModerator(row.role)) throw new HttpError(403, HISTORY_MODS_ONLY);
  const { msg } = row;
  if (isSystemRow(msg)) {
    // PHASE3-SPEC B1 repair (2026-12-02, checker): a stored line answers what its pages answer (chat/service.ts toView):
    // its `system`, and once hidden the hidden view only, with no agentMentions. A line has no revisions to show.
    const author = await authorOf(ctx.db, { type: msg.authorType, id: msg.authorId });
    // 2026-12-05: an arena's roll reads as its pages show it, named from its own arena (tabletop/arena-lines.ts).
    const view = withLineRead(toView(msg, author), (await arenaLineReads(ctx.db, [msg])).get(msg.id));
    const named = view.hidden ? [] : await namedAgents(ctx, msg.id);
    // 2026-12-05 (TG 36722): the reason the hide stored, as the owner's and mods' pages show it (only they reach here).
    const reason = storedHideReason(msg);
    return {
      messageId: msg.id,
      roomId: msg.roomId,
      author,
      body: view.body,
      createdAt: view.createdAt,
      revisions: [],
      ...(named.length ? { agentMentions: named } : {}),
      ...(view.system ? { system: view.system } : {}),
      ...(view.hidden ? { hidden: true as const } : {}),
      ...(reason !== undefined ? { hiddenReason: reason } : {}),
    };
  }
  const revs = await ctx.db
    .select()
    .from(messageRevisions)
    .where(eq(messageRevisions.messageId, msg.id))
    .orderBy(asc(messageRevisions.replacedAt), asc(messageRevisions.id));
  const who = [{ type: msg.authorType, id: msg.authorId }, ...revs.map((r) => ({ type: r.byType, id: r.byId }))];
  const authors = await loadAuthors(ctx.db, who);
  // A7b: the agents it named by id, as pages and events carry them (MessageView.agentMentions), kept for a deleted
  // message as its body is. Only people reach this route, so every id is shown (A4a's agentMentionsFor is for agents).
  const named = await namedAgents(ctx, msg.id);
  return {
    messageId: msg.id,
    roomId: msg.roomId,
    author: authors.get(keyOf({ type: msg.authorType, id: msg.authorId }))!,
    body: msg.body,
    createdAt: msg.createdAt.toISOString(),
    ...(msg.editedAt ? { editedAt: msg.editedAt.toISOString() } : {}),
    ...(msg.deletedAt ? { deleted: true, deletedAt: msg.deletedAt.toISOString() } : {}),
    revisions: revs.map((r) => ({
      body: r.body,
      replacedAt: r.replacedAt.toISOString(),
      by: authors.get(keyOf({ type: r.byType, id: r.byId }))!,
    })),
    ...(named.length ? { agentMentions: named } : {}),
  };
}

/** The agents a message named by id (its message_mentions rows), ascending. */
async function namedAgents(ctx: Ctx, messageId: string): Promise<string[]> {
  const rows = await ctx.db
    .select({ id: messageMentions.memberId })
    .from(messageMentions)
    .where(and(eq(messageMentions.messageId, messageId), eq(messageMentions.memberType, "agent")))
    .orderBy(asc(messageMentions.memberId));
  return rows.map((r) => r.id);
}
