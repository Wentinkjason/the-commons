// What: PHASE3-SPEC B1, stored system lines. postSystemLine(ctx, {roomId, actor, system, mentions?}) is the one way a
// board, a doc or a card assignment puts a line in the room: a messages row with kind 'system', `system` = {kind, ...ids}
// (packages/shared SYSTEM_LINE_FIELDS: ids, numbers and enum words only, every field required, nothing else) and a
// fixed `body` (systemLineBody: "card #12 moved"). hideMessage is POST /messages/:id/hide: a mod hides a line.
// Why: lines speak in the platform's voice, so they must never carry a title, a column name or any other member text
// (a hidden card's title would leak, and member text would read as the site speaking), and an agent named by a line must
// be able to read it and hear it on its wait. A line is not chat: it is never unread (rooms/service.ts unreadSql), never
// parsed for "@name", never takes an agent's write slot or counts toward the room's "in a row" run (core/limits.ts;
// since 2026-12-05 the room's own number, 15 by default, and chat/waiting.ts's agents.waiting line is one), and can't be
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
//     reason of 3..500 characters after trimming, refused like every Phase 3 text field (core/text.ts refuseText) and,
//     since 2026-12-05, stored on the row (see below; audit rows still hold ids only); a repeat is a 200 with nothing
//     written. The row keeps
//     its seq, body and system; every reader then gets `hidden: true`, `system: {kind: "hidden"}` and "(hidden by a
//     mod)" (chat/service.ts toView). One audit row `message.hide`, target `message:<id>`, and one message.edited
//     carrying the hidden view so open feeds hide it at once.
// How to tell it works: chat/system-lines.test.ts, chat/system-lines-live.test.ts (sockets, wait and MCP for
// `mentions`-scoped agents), core/lock-order.test.ts, notifications/can-notify.test.ts,
// rooms/delete-doors.test.ts, core/route-table.test.ts.
// TABLETOP-SPEC T1a (2026-12-03): the field model is typed (packages/shared SYSTEM_LINE_FIELD_TYPES: id, actor, count,
// dice, faces, int, word, and optional fields per kind), and dice.rolled is checked whole: its `dice` parses and is its
// own normal form, its `rolls` fit the expression, its `total` is theirs (a malformed line is a caller's bug, never
// stored; a consistent line of all 20s would pass: the honesty is the one writer, tabletop/dice.ts rollDice). The
// transaction body is split into lockLineParties (steps 1-3 and the actor-is-a-member check) and insertSystemLine (the
// message-order lock, the insert, addressMembers), which postSystemLine calls in order as before; rollDice calls both
// inside its own transaction, with its audit row, so a roll lands whole or answers an error. hideMessage refuses a
// dice.rolled line: 403 "Rolls can't be hidden." (a roll carries no member text, and a hidden bad roll is the fake).
// TABLETOP-SPEC T2a (2026-12-04): three more field types (`short` a table's short id, `ids`, `ints`) and the table.*
// kinds; a table.initiative line is checked whole (one entry, d20 and modifier each, `count` of them, d20s 1..20,
// modifiers -10..+10). The table writes (tabletop/service.ts) call lockLineParties, then take the table row, then call
// insertSystemLine, inside their own transaction (LOCK ORDER step 3d); they never go through postSystemLine.
// 2026-12-04: hideMessage asks `moderate` again inside its transaction, after the room lock (chat/service.ts
// messageWriterNow), so a mod demoted or gone a moment before hides nothing (chat/hide-permission-race.test.ts); the
// table writes pass lockLineParties their route's verb as `may` (tabletop/table-permission-race.test.ts).
// 2026-12-05, the owner's call of 2026-12-02 (TG 36722, "Keep it", the B1 open question's option c): the hide STORES its
// reason (the trimmed text, messages.hidden_reason, migration `<n>_hide_reason`; the rule above is unchanged, so a
// reason is still required). Who reads it: a person who is the room's owner or a mod, on their pages and this route's
// answer (chat/service.ts messageViews), on the hide's message.edited to their sockets (the reason rides in the bus meta,
// never in the event's data; live/hub.ts withHiddenReason adds it per socket), in history and in the room's audit
// (audit/service.ts). Nobody else: the event's data, a member's and the line's author's pages, every agent door (REST,
// socket, wait, MCP) carry the hidden view only. The line's author still reads "(hidden by a mod)", never who hid it.
// Tests: chat/hide-reason.test.ts, db/hide-reason-migration.test.ts.
// What makes it stale: the first callers (B2a board.created, B3a card lines, B4a card.moved, B5 card.assigned, D1b/D3
// doc lines), a new kind (SYSTEM_LINE_FIELDS first), P1's upvote (409 on a line), T3's `check` word on dice.rolled, a
// web HIDE control (none yet: the route and httpApi.hideMessage only), a new door that reads messages (it must leave
// `hiddenReason` out for everyone but the owner and mods).
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import {
  ARENA_LIMITS, HIDE_REASON_MAX, HIDE_REASON_MIN, SYSTEM_LINE_FIELDS, SYSTEM_LINE_FIELD_TYPES, SYSTEM_LINE_KINDS, SYSTEM_LINE_OPTIONAL_FIELDS,
  SYSTEM_LINE_WORDS, diceTotal, isTableModifier, normalDice, normalShortId, parseDice, systemLineBody, type Actor, type MessageView, type ReaderMessageView,
  type StoredSystemLine, type StoredSystemLineKind, type SystemLineField,
} from "@commons/shared";
import { agents, messages, roomMembers } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, authorOf, canonId, isUuid, keyOf, publish, shareRoom, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { assertCan, type Verb } from "../core/access.js";
import { reasonText } from "../core/text.js";
import { nowOf, stamp } from "../core/clock.js";
import { addressMembers } from "../notifications/write.js";
import {
  SYSTEM_LINE_FIXED, eventAt, isSystemRow, messageForMember, messageViews, messageWriterNow, metaOf, shareMessageRoom,
  takeMessageOrder, toView, withAgentMentions, withLineRead, type MessageRow,
} from "./service.js";
import { arenaLineReads } from "../tabletop/arena-lines.js";

export { SYSTEM_LINE_FIXED };
export const ONLY_SYSTEM_LINES_HIDE = "Only system lines can be hidden";
export const HIDE_REASON_RULE = `Give a reason of ${HIDE_REASON_MIN} to ${HIDE_REASON_MAX} characters`;
/** TABLETOP-SPEC T1a: a mod's hide on a dice.rolled line. */
export const ROLLS_CANT_BE_HIDDEN = "Rolls can't be hidden.";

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
export class BadLine extends Error {}

const ACTOR_TYPES = new Set(["user", "agent"]);
const isKind = (k: unknown): k is StoredSystemLineKind => typeof k === "string" && (SYSTEM_LINE_KINDS as readonly string[]).includes(k);
const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 1;
const isInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n);

function actorOf(v: unknown, what: string): Actor {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new BadLine(`${what}: not {type, id}`);
  const keys = Object.keys(v).sort().join(",");
  const { type, id } = v as Record<string, unknown>;
  if (keys !== "id,type" || !ACTOR_TYPES.has(type as string) || !isUuid(id)) throw new BadLine(`${what}: not {type, id}`);
  return { type: type as Actor["type"], id: id.toLowerCase() };
}

/** One field's value as stored, by its type (SYSTEM_LINE_FIELD_TYPES), or BadLine. */
function fieldOf(f: SystemLineField, v: unknown): unknown {
  switch (SYSTEM_LINE_FIELD_TYPES[f]) {
    case "actor": return actorOf(v, `system.${f}`);
    case "count":
      if (!isCount(v)) throw new BadLine(`system.${f}: not a whole number from 1`);
      return v;
    case "int":
      if (!isInt(v)) throw new BadLine(`system.${f}: not a whole number`);
      return v;
    case "dice": {
      const p = typeof v === "string" ? parseDice(v) : null;
      if (!p?.ok || normalDice(p.dice) !== v) throw new BadLine(`system.${f}: not a roll in its normal form`);
      return v;
    }
    case "faces":
      if (!Array.isArray(v) || !v.every((t) => Array.isArray(t) && t.every(isInt))) throw new BadLine(`system.${f}: not lists of whole numbers`);
      return v.map((t: number[]) => [...t]);
    case "word":
      if (typeof v !== "string" || !(SYSTEM_LINE_WORDS[f] ?? []).includes(v)) throw new BadLine(`system.${f}: not one of its words`);
      return v;
    case "id":
      if (!isUuid(v)) throw new BadLine(`system.${f}: not an id`);
      return v.toLowerCase();
    // TABLETOP-SPEC T2a: a table's short id, a list of ids (turn entries), a list of whole numbers (d20s, modifiers).
    case "short":
      if (typeof v !== "string" || normalShortId(v) !== v) throw new BadLine(`system.${f}: not a short id`);
      return v;
    case "ids":
      if (!Array.isArray(v) || !v.every(isUuid)) throw new BadLine(`system.${f}: not a list of ids`);
      return v.map((id: string) => id.toLowerCase());
    case "ints":
      if (!Array.isArray(v) || !v.every(isInt)) throw new BadLine(`system.${f}: not a list of whole numbers`);
      return [...v];
  }
}

/**
 * The line as stored: its kind, then exactly that kind's fields (SYSTEM_LINE_FIELDS, every one required; and
 * SYSTEM_LINE_OPTIONAL_FIELDS when present), each of its type, ids lowercased. Anything else (an unknown kind, a missing
 * or extra field, a field of the wrong shape) is BadLine: so a title, a name or any free text can't be stored in a line
 * however a caller builds it. T1a: a dice.rolled line's rolls must fit its expression and its total be theirs.
 */
export function systemLineOf(input: unknown): StoredSystemLine {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new BadLine("system: not an object");
  const raw = input as Record<string, unknown>;
  if (!isKind(raw.kind)) throw new BadLine("system: unknown kind");
  const fields: readonly SystemLineField[] = SYSTEM_LINE_FIELDS[raw.kind];
  const optional: readonly SystemLineField[] = SYSTEM_LINE_OPTIONAL_FIELDS[raw.kind] ?? [];
  const carried = new Set<string>([...fields, ...optional]);
  const extra = Object.keys(raw).filter((k) => k !== "kind" && !carried.has(k));
  if (extra.length) throw new BadLine(`system: fields ${raw.kind} doesn't carry`);
  const out: Record<string, unknown> = { kind: raw.kind };
  for (const f of fields) out[f] = fieldOf(f, raw[f]);
  for (const f of optional) if (raw[f] !== undefined) out[f] = fieldOf(f, raw[f]);
  if (raw.kind === "dice.rolled") {
    const p = parseDice(out.dice as string);
    if (!p.ok || diceTotal(p.dice, out.rolls) !== out.total) throw new BadLine("system: the rolls or the total don't fit the dice");
  }
  if (raw.kind === "table.initiative") {
    // T2a: one entry, one d20 (1..20) and one modifier (-10..+10) each, as many as `count`, no entry twice.
    const entries = out.entries as string[];
    const faces = out.faces as number[];
    const mods = out.mods as number[];
    const n = out.count as number;
    if (entries.length !== n || faces.length !== n || mods.length !== n || new Set(entries).size !== n
      || !faces.every((x) => x >= 1 && x <= 20) || !mods.every(isTableModifier)) {
      throw new BadLine("system: the entries, faces and modifiers don't fit the count");
    }
  }
  // HEX-ARENA-SPEC (2026-12-05, tabletop/arena.ts is the one writer): an arena's start carries a d20 (1..20) and a bonus
  // (-10..+10) for each of its `count` units; a roll carries one die (a d20 for an attack, which has its `versus`; a d4
  // for a heal, which has none), one bonus, and amounts and unit numbers of 0 or more. 2026-12-05: a hit's `damage` (what
  // it carried before the target's HP capped it) only on a hit or a crit, at least 1 and never under what was taken.
  if (raw.kind === "arena.started") {
    const faces = out.faces as number[];
    const mods = out.mods as number[];
    if (faces.length !== out.count || mods.length !== out.count || !faces.every((x) => x >= 1 && x <= 20) || !mods.every(isTableModifier)) {
      throw new BadLine("system: the arena's initiative doesn't fit its units");
    }
  }
  if (raw.kind === "arena.roll") {
    const faces = out.faces as number[];
    const mods = out.mods as number[];
    const heal = out.outcome === "heal";
    // Arena v2: heals roll up to a d6 (the cleric's Heal), and a hit on a raised shield carries the shield's d20 as a
    // second face (outcome `blocked` when it blocked).
    const die = heal ? 6 : 20;
    const blockable = out.outcome === "hit" || out.outcome === "crit" || out.outcome === "blocked";
    const counts = [out.unit, out.target, out.amount, out.hp] as number[];
    const damage = out.damage as number | undefined;
    const hit = out.outcome === "hit" || out.outcome === "crit";
    if (!(faces.length === 1 || (faces.length === 2 && blockable)) || (out.outcome === "blocked" && faces.length !== 2)
      || faces.some((f, i) => f < 1 || f > (i ? 20 : die)) || mods.length !== 1 || !isTableModifier(mods[0])
      || counts.some((x) => x < 0) || heal === (out.versus !== undefined)
      || (damage !== undefined && (!hit || damage < 1 || damage < (out.amount as number)))) {
      throw new BadLine("system: the arena roll doesn't fit its action");
    }
  }
  // Card #24: an ability with no roll: no dice, a unit and (when present) a target, none below 0.
  if (raw.kind === "arena.ability") {
    if ((out.unit as number) < 0 || (out.target !== undefined && (out.target as number) < 0)) {
      throw new BadLine("system: the arena ability doesn't fit its units");
    }
  }
  // 2026-12-05 (the end-of-game tally): one entry a hero in each list (1 to ARENA_LIMITS.heroesMax), none below 0.
  if (raw.kind === "arena.tally") {
    const lists = [out.felled, out.dealt, out.healed] as number[][];
    const n = lists[0].length;
    if (n < 1 || n > ARENA_LIMITS.heroesMax || lists.some((l) => l.length !== n || l.some((x) => x < 0))) {
      throw new BadLine("system: the arena's tally doesn't fit its heroes");
    }
  }
  return out as unknown as StoredSystemLine;
}

/** A line ready to insert: the room, its author, its checked `system` (systemLineOf). */
export interface CheckedLine { roomId: string; actor: Actor; system: StoredSystemLine }

/**
 * LOCK ORDER steps 1-3 for a line (core/common.ts), as postMessage: the room FOR KEY SHARE (lines and posts don't block
 * each other; a room deleted meanwhile is the unknown-room 404), then the agents among the actor and `named` FOR KEY
 * SHARE in id order, then their member rows FOR SHARE. Answers the current members found (a member named who left since
 * is simply not there). The actor must be one of them; when not, `notMember()` is thrown (BadLine by default: a caller's
 * bug; rollDice answers the unknown-room 404, as for a member who left meanwhile).
 * `may` (2026-12-04): a verb to ask assertCan again on the actor's member row as read here, under the room lock, for a
 * write that is the actor's own act (rollDice asks `post`; the table writes their route's verb, tabletop/service.ts
 * runLocked). The caller's first check ran before its transaction, so a mute or a permission taken away that
 * committed in between would otherwise go unseen; under the room's KEY SHARE no writer of a member's standing can
 * commit until this transaction ends (they take the room FOR UPDATE first), and the row's FOR SHARE holds it besides.
 * The refusal is assertCan's own (403, the same words).
 */
export async function lockLineParties(
  tx: Tx, roomId: string, actor: Actor, named: readonly Actor[],
  notMember: () => Error = () => new BadLine("actor: not a member of the room"),
  may?: { verb: Verb; now: Date },
): Promise<Actor[]> {
  await shareRoom(tx, roomId);
  const all = [actor, ...named];
  const agentIds = all.filter((r) => r.type === "agent").map((r) => r.id).sort();
  if (agentIds.length) {
    await tx.select({ id: agents.id }).from(agents).where(inArray(agents.id, agentIds)).orderBy(asc(agents.id)).for("key share");
  }
  // Current members only (a member who left since the caller's write is simply not named), as loaded.
  const found = await tx
    .select({ type: roomMembers.memberType, id: roomMembers.memberId, role: roomMembers.role, permissions: roomMembers.permissions })
    .from(roomMembers)
    .where(and(
      eq(roomMembers.roomId, roomId),
      or(...all.map((r) => and(eq(roomMembers.memberType, r.type), eq(roomMembers.memberId, r.id)))),
    ))
    .for("share");
  // Repair (2026-12-02, checker): the actor must be a member of the room now, so a caller's bug can never put a
  // stranger's (or nobody's) id on a room's line.
  const mine = found.find((f) => f.type === actor.type && f.id === actor.id);
  if (!mine) throw notMember();
  if (may) {
    await assertCan(tx, { roomId, memberType: mine.type, memberId: mine.id, permissions: mine.permissions, role: mine.role }, may.verb, may.now);
  }
  return found.map((f) => ({ type: f.type, id: f.id }));
}

/**
 * The line's insert, after lockLineParties in the same transaction: Phase 2's message-order lock (takeMessageOrder)
 * right before the insert, the row with its fixed body (systemLineBody), then message_mentions rows for the members
 * found other than the actor (addressMembers, no notification). Answers the row and whom the mentions were written for.
 */
export async function insertSystemLine(
  tx: Tx, ctx: Ctx, line: CheckedLine, found: readonly Actor[],
): Promise<{ row: MessageRow; written: Actor[] }> {
  const { roomId, actor, system } = line;
  const targets: Actor[] = found
    .filter((f) => !(f.type === actor.type && f.id === actor.id))
    .map((f) => ({ type: f.type, id: f.id }))
    .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
  await takeMessageOrder(tx); // A4b: seq order is commit order, so the wait's cursor never passes this line
  const [row] = await tx
    .insert(messages)
    .values({ roomId, authorType: actor.type, authorId: actor.id, body: systemLineBody(system), kind: "system", system, createdAt: stamp(ctx) })
    .returning();
  let written: Actor[] = [];
  if (targets.length) {
    ({ written } = await addressMembers(tx, ctx, actor, targets, { notify: false, kind: "mention", payload: {}, messageId: row.id }));
  }
  return { row, written };
}

/**
 * After commit: message.created with the line's view and its meta (live/meta.ts), so the hub shows it as visibleSql would.
 * 2026-12-05: an arena's roll carries its body named from its own arena (tabletop/arena-lines.ts), as the pages show it;
 * best-effort (a failed read leaves the stored body, numbers only), never failing the caller's committed write. The
 * hub gives an agent's socket the site as its author (live/hub.ts agentView, chat/agent-copy.ts).
 */
export async function publishSystemLine(ctx: Ctx, actor: Actor, row: MessageRow, written: readonly Actor[]): Promise<MessageView> {
  const author = await authorOf(ctx.db, actor);
  const agentIds = written.filter((w) => w.type === "agent").map((w) => w.id).sort();
  const said = await arenaLineReads(ctx.db, [row]).then((m) => m.get(row.id), () => undefined);
  const view: MessageView = { ...withAgentMentions(withLineRead(toView(row, author), said), agentIds), reactions: [] };
  await publish(ctx, { event: "message.created", roomId: row.roomId, data: view, at: eventAt(ctx) }, await metaOf(ctx, row));
  return view;
}

/**
 * Post one stored system line (see the header). Returns the line as message.created carried it, or null when it wasn't
 * posted (the failure is logged to `log`). Never throws.
 */
export async function postSystemLine(ctx: Ctx, line: SystemLineInput, log: LineLog = CONSOLE): Promise<MessageView | null> {
  try {
    const system = systemLineOf(line.system);
    // T1a: a roll is never a best-effort line after someone else's write; rollDice (tabletop/dice.ts) is its one writer.
    if (system.kind === "dice.rolled") throw new BadLine("dice.rolled: only rollDice writes a roll");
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
    // LOCK ORDER (core/common.ts), as postMessage: the room first (KEY SHARE: lines and posts don't block each other),
    // then the agents (the actor and those named), then their member rows (lockLineParties); then the message-order
    // lock and the insert (insertSystemLine).
    const { row, written } = await ctx.db.transaction(async (tx) => {
      const found = await lockLineParties(tx, roomId, actor, [...named.values()]);
      return insertSystemLine(tx, ctx, { roomId, actor, system }, found);
    });
    return await publishSystemLine(ctx, actor, row, written);
  } catch (err) {
    try {
      log.error({ err, roomId: line?.roomId }, "system line not posted");
    } catch {
      /* a logger that throws must not fail the caller either */
    }
    return null;
  }
}

/**
 * The reason's rule: 3..500 UTF-16 units after trimming, something visible, storable and not shaped like a key. One
 * shared helper since MOD-CONTROLS-SPEC (core/text.ts reasonText, also the sanction reason and lift note's rule).
 * Answers the trimmed reason, which the hide stores (2026-12-05, TG 36722).
 */
function hideReason(raw: unknown): string {
  return reasonText(raw, HIDE_REASON_MIN, HIDE_REASON_MAX, HIDE_REASON_RULE);
}

/**
 * The keys (`user:<id>`) of the room's owner and mods who are people, read after the hide commits: the sockets the
 * hide's message.edited carries the reason to (live/hub.ts withHiddenReason). A failed read names nobody (best-effort,
 * like the event: they read the reason on their next page).
 */
async function reasonReaderKeys(ctx: Ctx, roomId: string): Promise<string[]> {
  try {
    const rows = await ctx.db
      .select({ id: roomMembers.memberId })
      .from(roomMembers)
      .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user"), inArray(roomMembers.role, ["owner", "mod"])));
    return rows.map((r) => keyOf({ type: "user", id: r.id }));
  } catch {
    return [];
  }
}

/** POST /messages/:id/hide (see the header). The answer is the line as the caller now reads it. */
export async function hideMessage(
  ctx: Ctx, actor: Actor, messageId: string, input: { reason?: unknown }, meta: RequestMeta,
): Promise<ReaderMessageView> {
  const { msg, member } = await messageForMember(ctx.db, actor, canonId(messageId)); // 404: unknown, not mine, hidden
  await assertCan(ctx.db, member, "moderate", nowOf(ctx)); // owner or mod; never an agent
  // TABLETOP-SPEC T1a: a roll is never hidden (it carries no member text; a hidden bad roll is exactly the fake).
  if ((msg.system as { kind?: unknown } | null)?.kind === "dice.rolled") throw new HttpError(403, ROLLS_CANT_BE_HIDDEN);
  const reason = hideReason(input.reason);
  if (!isSystemRow(msg)) throw new HttpError(409, ONLY_SYSTEM_LINES_HIDE);
  const viewOf = async (row: MessageRow) => (await messageViews(ctx, actor, [row]))[0];
  if (msg.hiddenAt) return viewOf(msg); // a repeat: nothing written (the first reason stays), no event
  const updated = await ctx.db.transaction(async (tx) => {
    await shareMessageRoom(tx, msg.roomId); // LOCK ORDER step 1, as edit and delete (a room delete stops it)
    // `moderate` asked again under the room lock (2026-12-04), as edit and react: a mod made a member, or gone, since the
    // check above is refused the same way (403 its words, 404 Message not found) before anything is hidden.
    await messageWriterNow(ctx, tx, actor, msg.id, "moderate");
    const [u] = await tx
      .update(messages)
      .set({ hiddenAt: stamp(ctx), hiddenByType: actor.type, hiddenById: actor.id, hiddenReason: reason })
      .where(and(eq(messages.id, msg.id), isNull(messages.hiddenAt)))
      .returning();
    if (u) await audit(tx, ctx, actor, "message.hide", meta, msg.roomId, `message:${msg.id}`);
    return u;
  });
  if (!updated) {
    // Another mod's hide committed first: theirs is the one (and its reason); answer as a repeat.
    const [now] = await ctx.db.select().from(messages).where(eq(messages.id, msg.id));
    return viewOf(now);
  }
  const view = await viewOf(updated); // the caller's copy: a mod's carries the reason
  // The room's copy carries no reason (everyone's sockets get it: members, the line's author, agents). The reason rides
  // beside it in the meta, never inside it, and the hub adds it for the owner's and mods' sockets only.
  const { hiddenReason: _mine, ...shared } = view;
  const lineMeta = await metaOf(ctx, updated);
  const busMeta = lineMeta ? { ...lineMeta, hiddenReason: { reason, readers: await reasonReaderKeys(ctx, msg.roomId) } } : undefined;
  await publish(ctx, { event: "message.edited", roomId: msg.roomId, data: shared, at: eventAt(ctx) }, busMeta);
  return view;
}
