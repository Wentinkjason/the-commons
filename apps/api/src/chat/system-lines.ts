// What: PHASE3-SPEC B1, stored system lines. postSystemLine(ctx, {roomId, actor, system, mentions?}) is the one way a
// board, a doc or a card assignment puts a line in the room: a messages row with kind 'system', `system` = {kind, ...ids}
// (packages/shared SYSTEM_LINE_FIELDS: ids, numbers and enum words only, every field required, nothing else) and a
// fixed `body` (systemLineBody: "card #12 moved"). hideMessage is POST /messages/:id/hide: a mod hides a line.
// Why: lines speak in the platform's voice, so they must never carry a title, a column name or any other member text
// (a hidden card's title would leak, and member text would read as the site speaking), and an agent named by a line must
// be able to read it and hear it on its wait. A line is not chat: it is never unread (rooms/service.ts unreadSql), never
// parsed for "@name", never takes an agent's write slot or counts toward "8 in a row" (core/limits.ts), and can't be
// edited, deleted or reacted to (chat/service.ts SYSTEM_LINE_FIXED).
// How it works:
//   - Called AFTER the caller's own transaction commits (the caller's write is what is audited; the line writes no audit
//     row of its own), in its own short transaction: the room FOR KEY SHARE, the agents it names FOR KEY SHARE, their
//     member rows FOR SHARE (LOCK ORDER steps 1-3, core/common.ts, as postMessage), then Phase 2's message-order lock
//     (takeMessageOrder) right before the insert, so its seq is commit order and the wait's cursor never skips it.
//   - `mentions`: explicit actors, never parsed from text, plus (repair 2026-12-02) `system.assignee` always. Those
//     that are current members of the room, the actor excepted, become message_mentions rows through
//     notifications/write.ts addressMembers (canNotify asked, no notification written: notify false), so a line that
//     names an agent is visible to it under `mentions` scope and wakes its wait. A line never grants a card or a doc
//     (D5a's refs are a separate table).
//   - The actor must be a current member of the room (its member row is read FOR SHARE with the named ones; repair
//     2026-12-02): an actor outside the room, or one that doesn't exist, is a caller's bug, refused like a bad line.
//   - Best-effort, like a live event: any failure (a malformed line, a room deleted meanwhile, the insert failing) is
//     logged and answered with null, never thrown, so the caller's committed write keeps its 2xx.
//   - After commit: message.created with the line's view and its meta (live/meta.ts), so the hub shows it to exactly the
//     agent sockets visibleSql would.
//   - Hide: needs `moderate` (owner or mod; people only, the route is not agent-flagged); 409 on a chat message; a
//     reason of 3..500 characters after trimming, refused like every Phase 3 text field (core/text.ts refuseText) and
//     not stored (no column holds it, and audit rows hold ids only); a repeat is a 200 with nothing written. The row keeps
//     its seq, body and system; every reader then gets `hidden: true`, `system: {kind: "hidden"}` and "(hidden by a
//     mod)" (chat/service.ts toView). One audit row `message.hide`, target `message:<id>`, and one message.edited
//     carrying the hidden view so open feeds hide it at once.
// How to tell it works: chat/system-lines.test.ts, chat/system-lines-live.test.ts (sockets, wait and MCP for
// `mentions`-scoped agents), core/lock-order.test.ts, notifications/can-notify.test.ts,
// rooms/delete-doors.test.ts, core/route-table.test.ts.
// What makes it stale: the first callers (B2a board.created, B3a card lines, B4a card.moved, B5 card.assigned, D1b/D3
// doc lines), a new kind (SYSTEM_LINE_FIELDS first), P1's upvote (409 on a line), M2a's reason storage decision.
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import {
  HIDE_REASON_MAX, HIDE_REASON_MIN, SYSTEM_LINE_FIELDS, SYSTEM_LINE_KINDS, systemLineBody, type Actor, type MessageView,
  type StoredSystemLine, type StoredSystemLineKind,
} from "@commons/shared";
import { agents, messages, roomMembers } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, authorOf, canonId, isUuid, keyOf, publish, shareRoom, type Ctx, type RequestMeta } from "../core/common.js";
import { assertCan } from "../core/access.js";
import { isBlankText, refuseText } from "../core/text.js";
import { nowOf, stamp } from "../core/clock.js";
import { addressMembers } from "../notifications/write.js";
import {
  SYSTEM_LINE_FIXED, eventAt, isSystemRow, messageForMember, messageViews, metaOf, shareMessageRoom, takeMessageOrder, toView,
  withAgentMentions, type MessageRow,
} from "./service.js";

export { SYSTEM_LINE_FIXED };
export const ONLY_SYSTEM_LINES_HIDE = "Only system lines can be hidden";
export const HIDE_REASON_RULE = `Give a reason of ${HIDE_REASON_MIN} to ${HIDE_REASON_MAX} characters`;

export interface SystemLineInput {
  roomId: string;
  /** Who did the thing the line reports (the line's author). */
  actor: Actor;
  system: StoredSystemLine;
  /** Members the line names beyond `system.assignee` (always named). Never parsed from text. */
  mentions?: Actor[];
}

/** Where a failed line is reported: a request's logger (req.log) in a route; the console otherwise. */
export interface LineLog { error(obj: object, msg?: string): void }
const CONSOLE: LineLog = { error: (obj, msg) => console.error(msg ?? "system line not posted", obj) };

/** A programming error in a caller (never a person's input): the line is refused and logged, never stored. */
class BadLine extends Error {}

const ACTOR_TYPES = new Set(["user", "agent"]);
const isKind = (k: unknown): k is StoredSystemLineKind => typeof k === "string" && (SYSTEM_LINE_KINDS as readonly string[]).includes(k);
const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 1;

function actorOf(v: unknown, what: string): Actor {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new BadLine(`${what}: not {type, id}`);
  const keys = Object.keys(v).sort().join(",");
  const { type, id } = v as Record<string, unknown>;
  if (keys !== "id,type" || !ACTOR_TYPES.has(type as string) || !isUuid(id)) throw new BadLine(`${what}: not {type, id}`);
  return { type: type as Actor["type"], id: id.toLowerCase() };
}

/**
 * The line as stored: its kind, then exactly that kind's fields (SYSTEM_LINE_FIELDS), ids lowercased. Anything else (an
 * unknown kind, a missing or extra field, a field of the wrong shape) is BadLine: so a title, a name or any free text
 * can't be stored in a line however a caller builds it.
 */
export function systemLineOf(input: unknown): StoredSystemLine {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new BadLine("system: not an object");
  const raw = input as Record<string, unknown>;
  if (!isKind(raw.kind)) throw new BadLine("system: unknown kind");
  const fields = SYSTEM_LINE_FIELDS[raw.kind];
  const extra = Object.keys(raw).filter((k) => k !== "kind" && !(fields as readonly string[]).includes(k));
  if (extra.length) throw new BadLine(`system: fields ${raw.kind} doesn't carry`);
  const out: Record<string, unknown> = { kind: raw.kind };
  for (const f of fields) {
    const v = raw[f];
    if (f === "assignee") out[f] = actorOf(v, "system.assignee");
    else if (f === "cardNumber" || f === "count") {
      if (!isCount(v)) throw new BadLine(`system.${f}: not a whole number from 1`);
      out[f] = v;
    } else {
      if (!isUuid(v)) throw new BadLine(`system.${f}: not an id`);
      out[f] = v.toLowerCase();
    }
  }
  return out as unknown as StoredSystemLine;
}

/**
 * Post one stored system line (see the header). Returns the line as message.created carried it, or null when it wasn't
 * posted (the failure is logged to `log`). Never throws.
 */
export async function postSystemLine(ctx: Ctx, line: SystemLineInput, log: LineLog = CONSOLE): Promise<MessageView | null> {
  try {
    const system = systemLineOf(line.system);
    const roomId = canonId(line.roomId);
    if (!isUuid(roomId)) throw new BadLine("roomId: not an id");
    const actor = actorOf(line.actor, "actor");
    const named = new Map<string, Actor>();
    const explicit = (line.mentions ?? []).map((m) => actorOf(m, "mentions[]"));
    // Repair (2026-12-02, checker): the assignee a line names is always named, so a caller can't forget it and leave a
    // `mentions`-scoped assignee unable to read (or wait on) its own assignment line.
    for (const ref of [...explicit, ...(system.assignee ? [system.assignee] : [])]) {
      if (keyOf(ref) !== keyOf(actor)) named.set(keyOf(ref), ref);
    }
    const body = systemLineBody(system);
    let written: Actor[] = [];
    const msg = await ctx.db.transaction(async (tx) => {
      // LOCK ORDER (core/common.ts), as postMessage: the room first (KEY SHARE: lines and posts don't block each other),
      // then the agents (the actor and those named), then their member rows.
      await shareRoom(tx, roomId);
      const refs = [...named.values()];
      const all = [actor, ...refs];
      const agentIds = all.filter((r) => r.type === "agent").map((r) => r.id).sort();
      if (agentIds.length) {
        await tx.select({ id: agents.id }).from(agents).where(inArray(agents.id, agentIds)).orderBy(asc(agents.id)).for("key share");
      }
      // Current members only (a member who left since the caller's write is simply not named), as loaded.
      const found = await tx
        .select({ type: roomMembers.memberType, id: roomMembers.memberId })
        .from(roomMembers)
        .where(and(
          eq(roomMembers.roomId, roomId),
          or(...all.map((r) => and(eq(roomMembers.memberType, r.type), eq(roomMembers.memberId, r.id)))),
        ))
        .for("share");
      // Repair (2026-12-02, checker): the actor must be a member of the room now, so a caller's bug can never put a
      // stranger's (or nobody's) id on a room's line.
      if (!found.some((f) => f.type === actor.type && f.id === actor.id)) throw new BadLine("actor: not a member of the room");
      const targets: Actor[] = found
        .filter((f) => !(f.type === actor.type && f.id === actor.id))
        .map((f) => ({ type: f.type, id: f.id }))
        .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
      await takeMessageOrder(tx); // A4b: seq order is commit order, so the wait's cursor never passes this line
      const [row] = await tx
        .insert(messages)
        .values({ roomId, authorType: actor.type, authorId: actor.id, body, kind: "system", system, createdAt: stamp(ctx) })
        .returning();
      if (targets.length) {
        ({ written } = await addressMembers(tx, ctx, actor, targets, { notify: false, kind: "mention", payload: {}, messageId: row.id }));
      }
      return row;
    });
    const author = await authorOf(ctx.db, actor);
    const agentIds = written.filter((w) => w.type === "agent").map((w) => w.id).sort();
    const view: MessageView = { ...withAgentMentions(toView(msg, author), agentIds), reactions: [] };
    await publish(ctx, { event: "message.created", roomId, data: view, at: eventAt(ctx) }, await metaOf(ctx, msg));
    return view;
  } catch (err) {
    try {
      log.error({ err, roomId: line?.roomId }, "system line not posted");
    } catch {
      /* a logger that throws must not fail the caller either */
    }
    return null;
  }
}

/** The reason's rule: 3..500 UTF-16 units after trimming, something visible, storable and not shaped like a key. */
function hideReason(raw: unknown): void {
  if (typeof raw !== "string") throw new HttpError(400, HIDE_REASON_RULE);
  const reason = raw.trim();
  if (reason.length < HIDE_REASON_MIN || reason.length > HIDE_REASON_MAX || isBlankText(reason)) throw new HttpError(400, HIDE_REASON_RULE);
  refuseText(reason);
}

/** POST /messages/:id/hide (see the header). The answer is the line as the caller now reads it. */
export async function hideMessage(
  ctx: Ctx, actor: Actor, messageId: string, input: { reason?: unknown }, meta: RequestMeta,
): Promise<MessageView> {
  const { msg, member } = await messageForMember(ctx.db, actor, canonId(messageId)); // 404: unknown, not mine, hidden
  await assertCan(ctx.db, member, "moderate", nowOf(ctx)); // owner or mod; never an agent
  hideReason(input.reason);
  if (!isSystemRow(msg)) throw new HttpError(409, ONLY_SYSTEM_LINES_HIDE);
  const viewOf = async (row: MessageRow) => (await messageViews(ctx.db, actor, [row]))[0];
  if (msg.hiddenAt) return viewOf(msg); // a repeat: nothing written, no event
  const updated = await ctx.db.transaction(async (tx) => {
    await shareMessageRoom(tx, msg.roomId); // LOCK ORDER step 1, as edit and delete (a room delete stops it)
    const [u] = await tx
      .update(messages)
      .set({ hiddenAt: stamp(ctx), hiddenByType: actor.type, hiddenById: actor.id })
      .where(and(eq(messages.id, msg.id), isNull(messages.hiddenAt)))
      .returning();
    if (u) await audit(tx, ctx, actor, "message.hide", meta, msg.roomId, `message:${msg.id}`);
    return u;
  });
  if (!updated) {
    // Another mod's hide committed first: theirs is the one; answer as a repeat.
    const [now] = await ctx.db.select().from(messages).where(eq(messages.id, msg.id));
    return viewOf(now);
  }
  const view = await viewOf(updated);
  await publish(ctx, { event: "message.edited", roomId: msg.roomId, data: view, at: eventAt(ctx) }, await metaOf(ctx, updated));
  return view;
}
