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
// A4a (2026-12-02): the hub (live/hub.ts) gates an agent's typing on assertCan(member, "typing") and shows an agent
// socket a message or reaction event only when isVisible says so (live/agents-live.test.ts); agentMentionsFor decides
// what an agent reads of MessageView.agentMentions, on its socket and its REST pages.
// A4b (2026-12-02): chat/wait.ts's reads and notifications/service.ts toViews (an agent's row is open only while it may
// see the message) join visibleSql too (chat/wait.test.ts, notifications/agents.test.ts).
// What makes it stale: a new verb (upload, speak: Phase 3) needs a line in assertCan; a new scope
// ("last N messages", Phase 3) must land in visibleSql AND isVisible together, or the twin test fails.
import { sql, type SQL } from "drizzle-orm";
import type { AgentPermissions, AgentScope } from "@commons/shared";
import type { MemberRow } from "./common.js";
import { HttpError } from "../errors.js";

export const SCOPES: readonly AgentScope[] = ["since_join", "mentions", "full"];

/** A new agent's permissions in a room with no room_agent_state row for it (open question 1: since_join). */
export const DEFAULT_AGENT_PERMISSIONS: AgentPermissions = { post: true, react: true, scope: "since_join", muted: false };

/**
 * What room_members.permissions lets this agent do. Field by field: anything that isn't exactly what it should be
 * reads as the narrower answer (post/react false, scope "mentions", muted only when exactly true: a muted flag
 * matters only for verbs post/react already gate). Any scope but "full" or "since_join" reads as "mentions" (A3).
 */
export function agentPerms(member: Pick<MemberRow, "permissions">): AgentPermissions {
  const p = (member.permissions && typeof member.permissions === "object" && !Array.isArray(member.permissions)
    ? member.permissions
    : {}) as Record<string, unknown>;
  return { post: p.post === true, react: p.react === true, scope: scopeOf(p.scope), muted: p.muted === true };
}

/** Any stored scope but "full" or "since_join" reads as "mentions" (also for room_agent_state.scope, a text column). */
export const scopeOf = (v: unknown): AgentScope => (v === "full" || v === "since_join" ? v : "mentions");

/** The stored shape: exactly these four keys, so agentPerms(row) reads back what was written. */
export const toPermissionsJson = (p: AgentPermissions): AgentPermissions =>
  ({ post: p.post, react: p.react, scope: p.scope, muted: p.muted });

export type AgentVerb = "post" | "edit" | "react" | "typing";

export const MUTED = "You are muted in this room";
export const CANT_POST = "You can't post in this room";
export const CANT_REACT = "You can't react in this room";

/** 403 unless this member may do `verb` here. People pass (their limits are roles, checked where they were). */
export function assertCan(member: Pick<MemberRow, "memberType" | "permissions">, verb: AgentVerb): void {
  if (member.memberType !== "agent") return;
  const p = agentPerms(member);
  if (p.muted) throw new HttpError(403, MUTED);
  if (verb === "react") {
    if (!p.react) throw new HttpError(403, CANT_REACT);
    return;
  }
  if (!p.post) throw new HttpError(403, CANT_POST); // post, edit and typing all need post
}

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
 */
export function visibleSql(m: string, rm: string): SQL {
  if (!ALIAS.test(m) || !ALIAS.test(rm)) throw new Error(`visibleSql: bad alias ${m} / ${rm}`);
  const M = sql.raw(`"${m}"`);
  const R = sql.raw(`"${rm}"`);
  return sql`(${R}.member_type = 'user'
    or (${M}.author_type = ${R}.member_type and ${M}.author_id = ${R}.member_id)
    or ${R}.permissions->>'scope' = 'full'
    or (date_trunc('milliseconds', ${M}.created_at) >= date_trunc('milliseconds', ${R}.joined_at)
        and (${R}.permissions->>'scope' = 'since_join'
             or exists (select 1 from message_mentions vis_mm
                        where vis_mm.message_id = ${M}.id and vis_mm.member_type = ${R}.member_type
                          and vis_mm.member_id = ${R}.member_id)
             or exists (select 1 from messages vis_rt
                        where vis_rt.id = ${M}.reply_to and vis_rt.author_type = ${R}.member_type
                          and vis_rt.author_id = ${R}.member_id))))`;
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
  const self = `${member.memberType}:${member.memberId}`;
  if (meta.authorKey === self) return true;
  const { scope } = agentPerms(member);
  if (scope === "full") return true;
  if (ms(meta.createdAt) < ms(member.joinedAt)) return false;
  if (scope === "since_join") return true;
  return meta.mentions.includes(self) || meta.replyToAuthorKey === self;
}
