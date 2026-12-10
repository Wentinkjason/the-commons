// What: the second of Phase 2's two enforcement points (PHASE2-SPEC: "What they may do or see in a room:
// core/access.ts, called by the services"). A2 puts here what a room lets an agent DO: agentPerms() is the only
// JavaScript reader of room_members.permissions, and assertCan() is called by postMessage, editMessage and setReaction
// (chat/service.ts) and nowhere else decides it. Plus the agent reaction rule (one emoji, or +1 / -1).
// Why: REST, the websocket and MCP all reach those services, so one gate here covers every door. Reading the jsonb in
// one place means a junk value can only ever make an agent weaker: anything unreadable is no post, no react, and the
// narrowest scope (mentions).
// A3 adds what a room lets an agent SEE: visibleSql(m, rm), the one SQL predicate every message read joins (pages,
// cursors, single messages, reply and read-marker targets, unread counts; A4b's wait), and isVisible(member, meta), its
// JavaScript twin for events that never touch SQL (A4a's socket filter). Scopes: `full` sees everything; `since_join`
// (the default) sees what was posted at or after its joined_at; `mentions` only those of them that mention it or reply
// to one of its messages. Its own messages are always visible; people see everything (their limits are membership).
// "Mention it" = a message_mentions row for it, which since "A3 mentions by id" (PHASE2-SPEC) only a `mentions` id at
// post time writes: typed "@name" text reaches people only, so nothing typed can open a message to an agent.
// How to tell it works: rooms/agents.test.ts (mute, post:false, the junk cases, agent reacting with a word 400);
// chat/scope.test.ts (visibleSql equals isVisible over one fixture with `{}` and junk scopes, for list and unread; the
// three scopes across list, cursor, react, reply, edit and unread).
// A4a (2026-12-02): the hub (live/hub.ts) gates an agent's typing on assertCan's "typing" verb and shows an agent
// socket a message or reaction event only when isVisible says so (live/agents-live.test.ts); agentMentionsFor decides
// what an agent reads of MessageView.agentMentions, on its socket and its REST pages.
// A4b (2026-12-02): chat/wait.ts's reads and notifications/service.ts toViews (an agent's row is open only while it may
// see the message) join visibleSql too (chat/wait.test.ts, notifications/agents.test.ts).
// Phase 3 C0b (2026-12-02, PHASE3-SPEC "C0b"): six more verbs (work, comment, upvote, invite, bring_agent, moderate),
// the room permission `work` (agentPerms; new agents get it, the migration copied `post` into it), and the read scope for
// cards and docs: unitVisibleSql(unitType, u, rm) and its JavaScript twin isUnitVisible(member, meta)
// (core/verbs.test.ts, core/unit-scope.test.ts). Each later slice asks for its own verbs; the first is B1 (2026-12-02):
// chat/system-lines.ts hideMessage asks for `moderate`.
// MODEL-DOCS-SPEC CAD1c part 2 (2026-12-03, decision 17): visibleSql and isVisible leave out, for an agent, a system line
// whose `docId` names a doc it can't see (D1b's doc.* lines and CAD1c's model.* lines), on REST, MCP, the wait and the
// socket alike (chat/scope.test.ts, models/live.test.ts).
// Beta card #8 (2026-12-10): and a system line whose `cardId` names a card it can't see (every card.* line), the same
// way (`cardLine`; live/meta.ts carries the card's facts for the socket; boards/card-lines.test.ts).
// MOD-CONTROLS-SPEC MC-A1 (2026-12-04): assertCan reads people's mutes (room_sanctions, at the caller's `now`, through
// the caller's transaction): a muted person fails every verb after their role's rule, and an agent whose owner is muted
// fails after its own checks, in the words it gets when that permission is off. assertNotMuted is the same check for the
// seven doors that check a role by hand. This file and apps/api/src/moderation/ are the only readers of the sanction
// tables (moderation/mute.test.ts, moderation/walk.test.ts).
// AGENT-PERMISSIONS-SPEC P1 (2026-12-05, the trusted agent): an eleventh verb, `arrange` (make, rename, reorder,
// archive and bring back a room's boards and columns). People: as `work` (not a guest), so nothing changes for them.
// Agents: `work`'s rule AND the member row's `trusted` (rooms/trusted.ts sets it; the owner or a mod grants it), else 403
// TRUSTED_SENTENCES.notTrusted; a muted agent, or one whose owner is muted, is refused as for `work`. assertCan reads
// `trusted` from the member row it is handed, so the board lock's re-read under the room lock sees a grant taken away
// meanwhile (core/verbs.test.ts, rooms/trusted.test.ts).
// POLLS (2026-12-05, polls/service.ts): the eleventh verb, `vote` (a person of any role, guests too: a vote is a member's
// voice, as a reaction is; an agent needs `react`, the room's permission for a small signal; CANT_VOTE), and a poll's read
// scope, pollVisibleSql(p, rm) with its JavaScript twin isPollVisible: people always; an agent by the poll's TIME alone,
// `full` every poll, `since_join` a poll made at or after it joined, any other scope none (a poll addresses no one, and
// agents make none). core/poll-scope.test.ts holds the two equal.
// What makes it stale: a new verb (upload, speak) needs a line in assertCan, in AGENT_OFF and in core/verbs.test.ts; a
// new scope ("last N messages") must land in visibleSql AND isVisible (and unitVisibleSql AND isUnitVisible) together, or
// the twin tests fail; a door that checks a role by hand without assertNotMuted lets a muted person through it.
import { and, asc, eq, gt, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { TRUSTED_SENTENCES, type AgentPermissions, type AgentScope, type RoomRole } from "@commons/shared";
import type { MemberRow, Tx } from "./common.js";
import type { Db } from "../db/index.js";
import { agents, roomSanctions } from "../db/schema.js";
import { HttpError } from "../errors.js";

export const SCOPES: readonly AgentScope[] = ["since_join", "mentions", "full"];

/**
 * A new agent's permissions in a room with no room_agent_state row for it (open question 1: since_join). Phase 3 C0b:
 * `work` true beside post and react (PHASE3-SPEC "C0b": "New agents get work: true").
 */
export const DEFAULT_AGENT_PERMISSIONS: AgentPermissions = { post: true, react: true, work: true, scope: "since_join", muted: false };

/**
 * What room_members.permissions lets this agent do. Field by field: anything that isn't exactly what it should be
 * reads as the narrower answer (post/react/work false, scope "mentions", muted only when exactly true: a muted flag
 * matters only for verbs post/react already gate). Any scope but "full" or "since_join" reads as "mentions" (A3).
 * A row written before Phase 3's migration has no `work` key: it reads false (the migration filled it from `post`).
 */
export function agentPerms(member: Pick<MemberRow, "permissions">): AgentPermissions {
  const p = (member.permissions && typeof member.permissions === "object" && !Array.isArray(member.permissions)
    ? member.permissions
    : {}) as Record<string, unknown>;
  return { post: p.post === true, react: p.react === true, work: p.work === true, scope: scopeOf(p.scope), muted: p.muted === true };
}

/** Any stored scope but "full" or "since_join" reads as "mentions" (also for room_agent_state.scope, a text column). */
export const scopeOf = (v: unknown): AgentScope => (v === "full" || v === "since_join" ? v : "mentions");

/** The stored shape: exactly these five keys, so agentPerms(row) reads back what was written. */
export const toPermissionsJson = (p: AgentPermissions): AgentPermissions =>
  ({ post: p.post, react: p.react, work: p.work, scope: p.scope, muted: p.muted });

/**
 * Phase 2's verbs (post, edit, react, typing) and Phase 3's (PHASE3-SPEC C0b): `work` (board, card, doc and canvas
 * writes), `comment` (card comments), `upvote`, `invite` (create codes), `bring_agent` (add an own agent to the room),
 * `moderate` (sanctions, lifts, deleting or hiding another's message, patching agents). AGENT-PERMISSIONS-SPEC P1
 * (2026-12-05): `arrange` (a board's or column's own make, rename, reorder, archive and restore), `work` for people and
 * `work` plus the room's trust for agents.
 * POLLS (2026-12-05): `vote` (a vote on a room's poll, or a change of one).
 */
export const ALL_VERBS = ["post", "edit", "react", "typing", "work", "comment", "upvote", "invite", "bring_agent", "moderate", "arrange", "vote"] as const;
export type Verb = (typeof ALL_VERBS)[number];
/** Phase 2's name for the verbs it had; kept so its callers read as before. */
export type AgentVerb = Verb;

/**
 * What assertCan is told about the member: which room, who (type and id), the room's permissions for it, and its role
 * (Phase 3: people's rules are by role). A member handed in without a role reads as a guest, the narrowest: the hub's
 * typing gate has none and needs none (typing isn't decided by role). AGENT-PERMISSIONS-SPEC P1: `trusted` (the member
 * row's), read only for an agent's `arrange`; left out, it reads as false (the narrowest), like a missing role.
 */
export type AssertCanMember = Pick<MemberRow, "roomId" | "memberType" | "memberId" | "permissions"> & { role?: RoomRole; trusted?: boolean };

export const MUTED = "You are muted in this room";
export const CANT_POST = "You can't post in this room";
export const CANT_REACT = "You can't react in this room";
/** Phase 3 C0b's refusals. A slice that calls a verb may say it more exactly; these are the defaults. */
export const CANT_WORK = "You can't change boards or docs in this room";
export const CANT_COMMENT = "You can't comment in this room";
export const CANT_UPVOTE = "You can't upvote in this room";
export const CANT_INVITE = "Guests can't invite people";
export const CANT_BRING_AGENT = "Guests can't bring agents";
export const CANT_MODERATE = "Only the room owner or a mod can do that";
/** POLLS (2026-12-05): an agent whose room permission `react` is off (or whose owner is muted here). */
export const CANT_VOTE = "You can't vote in this room";
export const AGENTS_DONT = "Agents can't do that";
/** AGENT-PERMISSIONS-SPEC P1: an agent's `arrange` in a room where it isn't trusted. */
export const NOT_TRUSTED = TRUSTED_SENTENCES.notTrusted;

const isMod = (role: RoomRole | undefined) => role === "owner" || role === "mod";
const notGuest = (role: RoomRole | undefined) => role === "owner" || role === "mod" || role === "member";

/** People's rules (PHASE3-SPEC C0b), by role. Phase 2's verbs pass for every role, as they always did. */
function personRefusal(role: RoomRole | undefined, verb: Verb): string | null {
  switch (verb) {
    case "post": case "edit": case "react": case "typing": case "comment": case "vote":
      return null;
    case "work": case "arrange": return notGuest(role) ? null : CANT_WORK; // P1: arrange is work for people
    case "upvote": return notGuest(role) ? null : CANT_UPVOTE;
    case "invite": return notGuest(role) ? null : CANT_INVITE;
    case "bring_agent": return notGuest(role) ? null : CANT_BRING_AGENT; // the room's policy still narrows it (rooms/agents.ts)
    case "moderate": return isMod(role) ? null : CANT_MODERATE;
  }
}

/**
 * Agents' rules (PHASE3-SPEC C0b), after the mute: `work` needs a role other than guest and permissions.work; `comment`
 * needs work and post; `upvote` needs react; invite, bring_agent and moderate never. Phase 2's post, edit and typing
 * need post and react needs react, with no role rule (as in Phase 2). AGENT-PERMISSIONS-SPEC P1: `arrange` needs work's
 * rule and the room's trust (the member row's `trusted`, exactly true).
 */
function agentRefusal(role: RoomRole | undefined, p: AgentPermissions, verb: Verb, trusted: boolean): string | null {
  switch (verb) {
    case "post": case "edit": case "typing": return p.post ? null : CANT_POST;
    case "react": return p.react ? null : CANT_REACT;
    case "work": return p.work && notGuest(role) ? null : CANT_WORK;
    case "arrange": return !(p.work && notGuest(role)) ? CANT_WORK : trusted ? null : NOT_TRUSTED;
    case "comment": return p.work && notGuest(role) && p.post ? null : CANT_COMMENT;
    case "upvote": return p.react ? null : CANT_UPVOTE;
    case "vote": return p.react ? null : CANT_VOTE; // POLLS: a vote is a small signal, as a reaction (no role rule)
    case "invite": case "bring_agent": case "moderate": return AGENTS_DONT;
  }
}

/**
 * 403 unless this member may do `verb` here. People: their role's rule (PHASE3-SPEC C0b), then (MOD-CONTROLS-SPEC MC-A1,
 * 2026-12-04) an open mute fails every verb, in its own words with its end time. Agents: their own mute and permissions,
 * then MC-A1: an agent whose OWNER is muted in this room fails too, in the fixed words it gets when that permission is
 * switched off (AGENT_OFF: it is never told its owner is muted, and never sees the reason).
 * Async from PHASE3-SPEC C0a: `await assertCan(db | tx, member, verb, now)`, every caller converted (REST through
 * chat/service.ts, the hub's typing path; MCP reaches it through the same services), so the mute check reads the
 * sanction table through `db` (the caller's transaction, when it has one) at `now` without touching a caller. A test
 * (core/assert-can-scan.test.ts) fails on any call not preceded by `await` or `return`: a forgotten await would turn
 * every refusal into an unhandled rejection and let the write through.
 * C0a repair: `member` carries the room and the member's id as well (AssertCanMember), and the hub calls this for
 * people's typing too (live/typing-assert-can.test.ts), so openMute(db, roomId, userId, now) needs nothing more
 * from any caller.
 */
export async function assertCan(
  db: Db | Tx, member: AssertCanMember, verb: Verb, now: Date,
): Promise<void> {
  if (member.memberType !== "agent") {
    const refusal = personRefusal(member.role, verb);
    if (refusal) throw new HttpError(403, refusal);
    await refuseIfMuted(db, member.roomId, member.memberId, now);
    return;
  }
  const p = agentPerms(member);
  if (p.muted) throw new HttpError(403, MUTED);
  const refusal = agentRefusal(member.role, p, verb, member.trusted === true);
  if (refusal) throw new HttpError(403, refusal);
  if (await ownerMuted(db, member.roomId, member.memberId, now)) throw new HttpError(403, AGENT_OFF[verb]);
}

// ---------------------------------------------------------------- MC-A1: people's mutes (room_sanctions)

/**
 * MOD-CONTROLS-SPEC 4, "in force": not ended and not run out at `now` (every check compares the clock at that moment,
 * so a timed mute or suspension stops counting the second it runs out; there is no background job). The time goes
 * through the column's own mapping (gt on a column: testing/driver-guard.ts, never a raw Date in a template).
 */
export const inForce = (now: Date): SQL =>
  and(isNull(roomSanctions.endedAt), or(isNull(roomSanctions.expiresAt), gt(roomSanctions.expiresAt, now)))!;

/** The person's mute in force in this room at `now`, or null. One indexed read (room_sanctions_open). */
export async function openMute(db: Db | Tx, roomId: string, userId: string, now: Date): Promise<{ id: string; expiresAt: Date | null } | null> {
  const [row] = await db.select({ id: roomSanctions.id, expiresAt: roomSanctions.expiresAt }).from(roomSanctions).where(and(
    eq(roomSanctions.roomId, roomId), eq(roomSanctions.targetType, "user"), eq(roomSanctions.targetId, userId),
    eq(roomSanctions.kind, "mute"), inForce(now),
  )).limit(1);
  return row ?? null;
}

/** MC section 8: a muted person's refusal, with its end when it has one. */
export const mutedWords = (expiresAt: Date | null) => (expiresAt ? `${MUTED} until ${expiresAt.toISOString()}` : MUTED);

/**
 * A person muted in any of `roomIds` at `now`: 403 in that mute's words (the room with the lowest id when there are
 * several, so the answer is the same each time). For a write that speaks into rooms it names by their members rather
 * than by one room id: a review request to a member of a room the asker is muted in (the coordinator's decision at the
 * merge, 2026-12-05). One indexed read; nothing for an agent (an agent's owner's mute is assertCan's).
 */
export async function assertNotMutedInAny(db: Db | Tx, roomIds: readonly string[], actor: { type: string; id: string }, now: Date): Promise<void> {
  if (actor.type !== "user" || !roomIds.length) return;
  const [row] = await db.select({ expiresAt: roomSanctions.expiresAt }).from(roomSanctions).where(and(
    inArray(roomSanctions.roomId, [...roomIds]), eq(roomSanctions.targetType, "user"), eq(roomSanctions.targetId, actor.id),
    eq(roomSanctions.kind, "mute"), inForce(now),
  )).orderBy(asc(roomSanctions.roomId)).limit(1);
  if (row) throw new HttpError(403, mutedWords(row.expiresAt));
}

async function refuseIfMuted(db: Db | Tx, roomId: string, userId: string, now: Date): Promise<void> {
  const mute = await openMute(db, roomId, userId, now);
  if (mute) throw new HttpError(403, mutedWords(mute.expiresAt));
}

/** Is this agent's owner muted in this room at `now`? (One read: the agent's owner joined to the mute.) */
async function ownerMuted(db: Db | Tx, roomId: string, agentId: string, now: Date): Promise<boolean> {
  const rows = await db.select({ id: roomSanctions.id }).from(roomSanctions)
    .innerJoin(agents, eq(agents.ownerUserId, roomSanctions.targetId))
    .where(and(
      eq(agents.id, agentId), eq(roomSanctions.roomId, roomId), eq(roomSanctions.targetType, "user"),
      eq(roomSanctions.kind, "mute"), inForce(now),
    )).limit(1);
  return rows.length > 0;
}

/**
 * MC-A1, the seven doors that check a role by hand and skip assertCan (make an invite, bring an agent, change a role,
 * change an agent's settings (twice), remove someone else's agent, delete someone else's message): each calls this right
 * after its own role check, which keeps its own words. A muted person is 403 in the mute's words. People only: none of
 * those doors lets an agent past its role check, so an agent caller is passed through. A scan
 * (core/assert-can-scan.test.ts) fails on a call that is not awaited.
 */
export async function assertNotMuted(db: Db | Tx, roomId: string, actor: { type: string; id: string }, now: Date): Promise<void> {
  if (actor.type !== "user") return;
  await refuseIfMuted(db, roomId, actor.id, now);
}

/** An agent whose owner is muted: the words it gets when that permission is off (MC section 6), verb by verb. */
const AGENT_OFF: Record<Verb, string> = {
  post: CANT_POST, edit: CANT_POST, typing: CANT_POST, react: CANT_REACT, work: CANT_WORK, comment: CANT_COMMENT,
  upvote: CANT_UPVOTE, invite: AGENTS_DONT, bring_agent: AGENTS_DONT, moderate: AGENTS_DONT, vote: CANT_VOTE,
  arrange: CANT_WORK, // P1: a trusted agent whose owner is muted gets work's switched-off words
};

// One emoji: an RGI emoji sequence (flags, skin tones and ZWJ families included), so a reaction can't carry text.
// Built with the constructor: TypeScript refuses a /v literal below an ES2024 target. Verified on Node 24.19 (V8 13.6,
// Unicode 17): 👍 👍🏽 👨‍👩‍👧 🇺🇸 ❤️ #️⃣ pass; "hello", "+1", "👍👍", "a", "1", "😀x" and an unqualified "❤" fail.
const ONE_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");
export const AGENT_REACTION_RULE = "Agents react with one emoji, +1 or -1";

/** An agent's reaction: one emoji, or the shortcodes +1 / -1. People keep S3's looser rule. */
export const agentEmojiOk = (emoji: string) => emoji === "+1" || emoji === "-1" || ONE_EMOJI.test(emoji);

// ---------------------------------------------------------------- A3: read scope

const ALIAS = /^[a-z_][a-z0-9_]*$/;

/**
 * True where message alias `m` is visible to room_members alias `rm` (same room is the caller's join; this decides
 * scope only). Mirrors agentPerms(): a `permissions` that isn't an object, or a scope that isn't exactly "full" or
 * "since_join", reads as `mentions` (`->>` on a non-object is NULL). Times compare at millisecond precision because
 * that is all a JavaScript Date (isVisible's input) holds; Postgres keeps microseconds.
 * Aliases are code constants, never input: anything but a plain lowercase identifier throws.
 * Always true or false, never NULL (C0b repair, checker finding 2): `->>` on junk permissions is NULL, and an OR of
 * NULLs and falses is NULL, which a WHERE drops but `NOT (...)`, `= false` or a selected column would misread; the
 * whole is wrapped in coalesce(..., false). chat/scope.test.ts compares the selected value with isVisible.
 */
export function visibleSql(m: string, rm: string): SQL {
  if (!ALIAS.test(m) || !ALIAS.test(rm)) throw new Error(`visibleSql: bad alias ${m} / ${rm}`);
  const M = sql.raw(`"${m}"`);
  const R = sql.raw(`"${rm}"`);
  // MODEL-DOCS-SPEC CAD1c (decision 17): a system line naming a doc (D1b's doc.* lines, CAD1c's model.* lines) is left
  // out for an agent when that doc exists and is not visible to it (unitVisibleSql). An id no doc has names nothing
  // (lines are written by the server about its own docs; a room's purge takes its lines with it). People are unaffected
  // (they see every doc in their room).
  const docLine = sql`(${R}.member_type = 'user' or ${M}.kind <> 'system' or (${M}.system->>'docId') is null
    or not exists (select 1 from docs vis_d where vis_d.id::text = ${M}.system->>'docId'
                   and not ${unitVisibleSql("doc", "vis_d", rm)}))`;
  // Beta card #8 (2026-12-10): the same for a line naming a card (card.created, moved, edited, commented, archived,
  // assigned, waiting): left out for an agent when that card exists and is not visible to it, so no line tells an
  // agent of a card its scope hides (not even "card #12 edited").
  const cardLine = sql`(${R}.member_type = 'user' or ${M}.kind <> 'system' or (${M}.system->>'cardId') is null
    or not exists (select 1 from cards vis_c where vis_c.id::text = ${M}.system->>'cardId'
                   and not ${unitVisibleSql("card", "vis_c", rm)}))`;
  return sql`coalesce(((${R}.member_type = 'user'
    or (${M}.author_type = ${R}.member_type and ${M}.author_id = ${R}.member_id)
    or ${R}.permissions->>'scope' = 'full'
    or (date_trunc('milliseconds', ${M}.created_at) >= date_trunc('milliseconds', ${R}.joined_at)
        and (${R}.permissions->>'scope' = 'since_join'
             or exists (select 1 from message_mentions vis_mm
                        where vis_mm.message_id = ${M}.id and vis_mm.member_type = ${R}.member_type
                          and vis_mm.member_id = ${R}.member_id)
             or exists (select 1 from messages vis_rt
                        where vis_rt.id = ${M}.reply_to and vis_rt.author_type = ${R}.member_type
                          and vis_rt.author_id = ${R}.member_id))))
    and ${docLine} and ${cardLine}), false)`;
}

/**
 * What isVisible needs to know about a message, and what A4a's socket events carry as `meta` (never serialized to a
 * client): when it was posted, who wrote it, who it @mentions (message_mentions, as member keys), and who wrote the
 * message it replies to.
 */
export interface VisibilityMeta {
  createdAt: Date | string;
  authorKey: string;
  mentions: readonly string[];
  replyToAuthorKey?: string | null;
  /**
   * MODEL-DOCS-SPEC CAD1c: for a system line naming a doc that exists, that doc's UnitVisibilityMeta; absent for every
   * other message. An agent sees the line only when it may see the doc.
   */
  doc?: UnitVisibilityMeta;
  /** Beta card #8 (2026-12-10): the same for a system line naming a card that exists (its card_assignees count too). */
  card?: UnitVisibilityMeta;
}

const ms = (t: Date | string) => Math.floor((typeof t === "string" ? new Date(t) : t).getTime());

/**
 * A4a, decided (PHASE2-SPEC "A4a. Live"): what an agent reads of MessageView.agentMentions, on its socket and its REST
 * pages alike. A person reads every id. An agent reads every id on its own messages (it chose them), else only its own
 * id when the message mentions it: which OTHER agents a message names is not something its member list already tells
 * it (the list says who is in the room, not who was addressed, and a mentioned agent may have left since), so it isn't
 * shown. Returns undefined for "no field".
 */
export function agentMentionsFor(viewerKey: string, authorKey: string, ids: readonly string[] | undefined): string[] | undefined {
  if (!ids?.length) return undefined;
  if (!viewerKey.startsWith("agent:") || viewerKey === authorKey) return [...ids];
  const self = viewerKey.slice("agent:".length);
  return ids.includes(self) ? [self] : undefined;
}

/** visibleSql in JavaScript: the same answer for the same member row and message (chat/scope.test.ts holds them equal). */
export function isVisible(
  member: Pick<MemberRow, "memberType" | "memberId" | "permissions" | "joinedAt">, meta: VisibilityMeta,
): boolean {
  if (member.memberType === "user") return true;
  if (!scopeShows(member, meta)) return false;
  // CAD1c: a line naming a doc, only when the doc is visible too (visibleSql's docLine).
  if (meta.doc !== undefined && !isUnitVisible(member, meta.doc)) return false;
  // Beta card #8: a line naming a card, only when the card is visible too (visibleSql's cardLine).
  return meta.card === undefined || isUnitVisible(member, meta.card);
}

/** An agent's scope alone (isVisible before the doc-line rule). */
function scopeShows(member: Pick<MemberRow, "memberType" | "memberId" | "permissions" | "joinedAt">, meta: VisibilityMeta): boolean {
  const self = `${member.memberType}:${member.memberId}`;
  if (meta.authorKey === self) return true;
  const { scope } = agentPerms(member);
  if (scope === "full") return true;
  if (ms(meta.createdAt) < ms(member.joinedAt)) return false;
  if (scope === "since_join") return true;
  return meta.mentions.includes(self) || meta.replyToAuthorKey === self;
}

// ---------------------------------------------------------------- Phase 3 C0b: read scope for cards and docs

/** The units Phase 3 scopes: a card (boards lane) or a doc (docs lane; a canvas is a doc). */
export type UnitType = "card" | "doc";
const UNIT_TYPES: readonly UnitType[] = ["card", "doc"];

/**
 * PHASE3-SPEC C0b: true where unit alias `u` (a `cards` or `docs` row: id, created_at, created_by_type, created_by_id)
 * is visible to room_members alias `rm` (same room is the caller's join; this decides scope only). People: always.
 * `full`: always. `since_join`: made at or after its joined_at, or addressed. Any other scope (`{}`, junk, `mentions`,
 * as agentPerms reads them): addressed. ADDRESSED = a card_assignees row for it (cards only), a unit_mentions row for
 * the unit, or made by it at or after its joined_at (this stay only, so a re-added agent starts clean). A visible unit
 * is visible whole. Times compare at millisecond precision, as visibleSql does (a JavaScript Date holds no more).
 * Aliases are code constants, never input: anything but a plain lowercase identifier throws, as does an unknown type.
 * Always true or false, never NULL, as visibleSql (coalesce(..., false); core/unit-scope.test.ts selects the value).
 */
export function unitVisibleSql(unitType: UnitType, u: string, rm: string): SQL {
  if (!ALIAS.test(u) || !ALIAS.test(rm)) throw new Error(`unitVisibleSql: bad alias ${u} / ${rm}`);
  if (!UNIT_TYPES.includes(unitType)) throw new Error(`unitVisibleSql: unknown unit type ${String(unitType)}`);
  const U = sql.raw(`"${u}"`);
  const R = sql.raw(`"${rm}"`);
  const joined = sql`date_trunc('milliseconds', ${U}.created_at) >= date_trunc('milliseconds', ${R}.joined_at)`;
  const assigned = unitType === "card"
    ? sql`or exists (select 1 from card_assignees vis_ca
                     where vis_ca.card_id = ${U}.id and vis_ca.member_type = ${R}.member_type and vis_ca.member_id = ${R}.member_id)`
    : sql``;
  return sql`coalesce((${R}.member_type = 'user'
    or ${R}.permissions->>'scope' = 'full'
    or (${R}.permissions->>'scope' = 'since_join' and ${joined})
    or (${U}.created_by_type = ${R}.member_type and ${U}.created_by_id = ${R}.member_id and ${joined})
    or exists (select 1 from unit_mentions vis_um
               where vis_um.unit_type = ${sql.raw(`'${unitType}'`)} and vis_um.unit_id = ${U}.id
                 and vis_um.member_type = ${R}.member_type and vis_um.member_id = ${R}.member_id)
    ${assigned}), false)`;
}

/**
 * What isUnitVisible needs about a card or doc, and what Phase 3's card.* and doc.* events carry as `meta` beside the
 * event (never serialised to a client): when it was made, who made it (member key), and every member key it is
 * addressed to (its card_assignees rows, cards only, and its unit_mentions rows).
 */
export interface UnitVisibilityMeta {
  createdAt: Date | string;
  creatorKey: string;
  addressed: readonly string[];
}

// ---------------------------------------------------------------- POLLS (2026-12-05): read scope for polls

/**
 * True where poll alias `p` (a `polls` row: created_at) is visible to room_members alias `rm` (same room is the
 * caller's join; this decides scope only). People: always. Agents by the poll's time: `full` always, `since_join` a poll
 * made at or after its joined_at (millisecond precision, as visibleSql), any other scope (`mentions`, `{}`, junk) never:
 * a poll addresses no one, so nothing opens it to a `mentions` agent, and agents make no polls. Its poll.created line is
 * posted in the same transaction at the poll's own time, so an agent that reads the line can read the poll. Aliases
 * are code constants (a bad one throws); always true or false (coalesce), as visibleSql.
 */
export function pollVisibleSql(p: string, rm: string): SQL {
  if (!ALIAS.test(p) || !ALIAS.test(rm)) throw new Error(`pollVisibleSql: bad alias ${p} / ${rm}`);
  const P = sql.raw(`"${p}"`);
  const R = sql.raw(`"${rm}"`);
  return sql`coalesce((${R}.member_type = 'user'
    or ${R}.permissions->>'scope' = 'full'
    or (${R}.permissions->>'scope' = 'since_join'
        and date_trunc('milliseconds', ${P}.created_at) >= date_trunc('milliseconds', ${R}.joined_at))), false)`;
}

/** pollVisibleSql in JavaScript: the same answer for the same member row and poll (core/poll-scope.test.ts). */
export function isPollVisible(
  member: Pick<MemberRow, "memberType" | "permissions" | "joinedAt">, poll: { createdAt: Date | string },
): boolean {
  if (member.memberType === "user") return true;
  const { scope } = agentPerms(member);
  if (scope === "full") return true;
  return scope === "since_join" && ms(poll.createdAt) >= ms(member.joinedAt);
}

/** unitVisibleSql in JavaScript: the same answer for the same member row and unit (core/unit-scope.test.ts). */
export function isUnitVisible(
  member: Pick<MemberRow, "memberType" | "memberId" | "permissions" | "joinedAt">, meta: UnitVisibilityMeta,
): boolean {
  if (member.memberType === "user") return true;
  const self = `${member.memberType}:${member.memberId}`;
  const { scope } = agentPerms(member);
  if (scope === "full") return true;
  if (meta.addressed.includes(self)) return true;
  const joined = ms(meta.createdAt) >= ms(member.joinedAt);
  if (scope === "since_join" && joined) return true;
  return meta.creatorKey === self && joined;
}
