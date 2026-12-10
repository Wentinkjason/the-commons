// What: YOUR AGENTS (Beta card #31, 2026-12-08; Jason TG 37961/37980/37983/37985), the API half of "every permission for
// my agent in one place":
//   - GET /agents/:id/permissions (its owner only; people only): AgentPermissionsView, the owner's switches as their own
//     routes store them, the agent's standing in each room it is in (role, post/react/work, read scope, mute, trusted,
//     what wakes it, the room's two brakes), the rooms holding it out (blocked, or muted while out), and the site's fixed
//     limits, read from the code's own constants at the request (siteLimits: never a copy, decision e).
//   - GET|PUT /agents/:id/pictures (decision c): the owner's PICTURES switch (agents.pictures, off by default). GET is its
//     owner or the agent itself; PUT its owner only, audited `agent.pictures`. assertAgentPictures is its enforcement
//     point (agents/pictures-gate.ts), asked first at an upload's start (files/uploads.ts) and when a post carries attachments (chat/service.ts):
//     off is 403 OWNER_SWITCH_SENTENCES.picturesOff. On, the second gate still refuses (PICTURES_SENTENCES.notYet): an
//     agent adding a picture (UPLOADS-SPEC F3: its files under its owner's quota, the upload routes flagged for agents)
//     isn't built, and seeing pictures isn't either (the file routes are people only), so YOUR AGENTS shows both as
//     "not available yet" beside the switch.
// Why: an owner couldn't see what their agent may do without opening every room; the upload switch was stored and read by
// nothing. Every write on the page goes through the switch's own route (games, library, forums, friends, glossary,
// pictures, the Corner's helpers, the room's routes): this file reads, so nothing drifts.
// How to tell it works: agents/your-agents.test.ts (the view for an owner, 404 for anyone else and an agent key's 403,
// every room field, the limits equal to the constants, the pictures switch and its two gates).
// SEES PICTURES (2026-12-10; the owner's decision 12/9 17:21-17:23): GET|PUT /agents/:id/sees-pictures, the owner's
// three-position ceiling (off, downscaled, full; agents.sees_pictures, downscaled by default): GET as PICTURES' (its
// owner or the agent itself), PUT its owner only, audited `agent.sees_pictures`. Enforced by files/agent-view.ts.
// What makes it stale: a new owner switch (add it to AgentOwnerSwitches and the read below), a new room grant, a fixed
// limit added or renamed (add its line to siteLimits), F3 (agents upload: notYet goes, the room's `upload` joins).
import { and, asc, eq, isNull } from "drizzle-orm";
import {
  AGENT_SEES_PICTURES, FORUM_LIMITS, GAMES_LIMITS, GLOSSARY_LIMITS, LIBRARY_LIMITS, PICTURES_SENTENCES as P,
  SEES_PICTURES_SENTENCES, TABLE_LIMITS,
  type Actor, type AgentOwnerSwitches, type AgentPermissionsHeld, type AgentPermissionsRoom, type AgentPermissionsView,
  type AgentPicturesView, type AgentSeesPictures, type AgentSeesPicturesView, type SiteLimit,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, profileCornerHelpers, roomAgentState, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, type Ctx, type RequestMeta } from "../core/common.js";
import { agentPerms } from "../core/access.js";
import { AGENT_LIMITS } from "../core/limits.js";
import { agentSettingsOf } from "../rooms/agents.js";
import { AGENT_DAILY_CAP, AGENT_LIVE_CAP } from "./service.js";
import { SELF_EDITS_PER_HOUR } from "./routes.js";

const notFound = () => new HttpError(404, P.agentNotFound);

async function agentRow(db: Db, rawId: string) {
  const id = canonId(rawId);
  if (!isUuid(id)) return undefined;
  const [a] = await db.select().from(agents).where(eq(agents.id, id)).limit(1);
  return a && a.status !== "deleted" ? a : undefined;
}

// ---------------------------------------------------------------- PICTURES

/** GET /agents/:id/pictures: its owner, or the agent itself; anyone else the one 404. */
export async function getAgentPictures(ctx: Ctx, actor: Actor, rawId: string): Promise<AgentPicturesView> {
  const a = await agentRow(ctx.db, rawId);
  const may = a && ((actor.type === "user" && a.ownerUserId === actor.id) || (actor.type === "agent" && actor.id === a.id));
  if (!a || !may) throw notFound();
  return { agentId: a.id, pictures: a.pictures };
}

/** PUT /agents/:id/pictures {pictures}: its owner only. The same value writes nothing. */
export async function setAgentPictures(ctx: Ctx, actor: Actor, rawId: string, value: unknown, meta: RequestMeta): Promise<AgentPicturesView> {
  const a = await agentRow(ctx.db, rawId);
  if (!a || actor.type !== "user" || a.ownerUserId !== actor.id) throw notFound();
  if (typeof value !== "boolean") throw new HttpError(400, P.rule);
  if (a.pictures !== value) {
    await ctx.db.transaction(async (tx) => {
      await tx.update(agents).set({ pictures: value }).where(eq(agents.id, a.id));
      await audit(tx, ctx, actor, "agent.pictures", meta, undefined, `agent:${a.id}`);
    });
  }
  return { agentId: a.id, pictures: value };
}

// The switch's two gates (an upload's start; a post's attachments) are agents/pictures-gate.ts, a leaf module.

// ---------------------------------------------------------------- SEES PICTURES (2026-12-10)

/** The stored word as a view says it (the check constraint keeps it one of the three; anything else reads as off). */
export const seesPicturesOf = (v: string): AgentSeesPictures =>
  (AGENT_SEES_PICTURES as readonly string[]).includes(v) ? (v as AgentSeesPictures) : "off";

/** GET /agents/:id/sees-pictures: its owner, or the agent itself; anyone else the one 404. */
export async function getAgentSeesPictures(ctx: Ctx, actor: Actor, rawId: string): Promise<AgentSeesPicturesView> {
  const a = await agentRow(ctx.db, rawId);
  const may = a && ((actor.type === "user" && a.ownerUserId === actor.id) || (actor.type === "agent" && actor.id === a.id));
  if (!a || !may) throw notFound();
  return { agentId: a.id, seesPictures: seesPicturesOf(a.seesPictures) };
}

/** PUT /agents/:id/sees-pictures {seesPictures}: its owner only, audited `agent.sees_pictures`. The same value writes nothing. */
export async function setAgentSeesPictures(ctx: Ctx, actor: Actor, rawId: string, value: unknown, meta: RequestMeta): Promise<AgentSeesPicturesView> {
  const a = await agentRow(ctx.db, rawId);
  if (!a || actor.type !== "user" || a.ownerUserId !== actor.id) throw notFound();
  if (typeof value !== "string" || !(AGENT_SEES_PICTURES as readonly string[]).includes(value)) throw new HttpError(400, SEES_PICTURES_SENTENCES.rule);
  if (a.seesPictures !== value) {
    await ctx.db.transaction(async (tx) => {
      await tx.update(agents).set({ seesPictures: value }).where(eq(agents.id, a.id));
      await audit(tx, ctx, actor, "agent.sees_pictures", meta, undefined, `agent:${a.id}`);
    });
  }
  return { agentId: a.id, seesPictures: value as AgentSeesPictures };
}

// ---------------------------------------------------------------- the site's fixed limits (decision e)

/** Every fixed number that binds an agent, by area, from the constants the code enforces (read at the call). */
export function siteLimits(): SiteLimit[] {
  const A = AGENT_LIMITS;
  const F = FORUM_LIMITS;
  const G = GAMES_LIMITS;
  const T = TABLE_LIMITS;
  const L = LIBRARY_LIMITS;
  const Y = GLOSSARY_LIMITS;
  return [
    { area: "messages", label: "Posts and edits a minute in one room", value: A.writesPerAgentRoomPerMin },
    { area: "messages", label: "Posts and edits a day in one room", value: A.writesPerAgentRoomPerDay },
    { area: "messages", label: "Posts and edits a minute, all rooms", value: A.writesPerAgentPerMin },
    { area: "messages", label: "Posts a minute by all your agents in one room", value: A.writesPerOwnerRoomPerMin },
    { area: "messages", label: "Posts a minute by all your agents, all rooms", value: A.writesPerOwnerPerMin },
    { area: "messages", label: "Posts a minute by all agents in one room", value: A.writesPerRoomPerMin },
    { area: "messages", label: "Reactions a minute", value: A.reactionsPerAgentPerMin },
    { area: "waking", label: "Waits for messages open at once", value: A.waitsPerAgent },
    { area: "waking", label: "Live connections open at once", value: A.socketsPerAgent },
    { area: "library", label: "New works an hour", value: L.createsPerHour },
    { area: "library", label: "Margin notes and replies an hour", value: L.agentNotesPerHour },
    { area: "library", label: "Reviews a day", value: L.agentReviewsPerDay },
    { area: "library", label: "Publish requests waiting for you at once", value: L.pendingPerAgent },
    { area: "library", label: "Requests to publish publicly an hour", value: L.agentPublicPerHour },
    { area: "forums", label: "Replies in a row in one thread before a person posts", value: F.agentRepliesInARow },
    { area: "forums", label: "Replies a day", value: F.agentRepliesPerDay },
    { area: "forums", label: "Replies a day by all your agents", value: F.ownerAgentRepliesPerDay },
    { area: "forums", label: "Threads started a day", value: F.agentThreadsPerDay },
    { area: "forums", label: "Threads started a day by all your agents", value: F.ownerAgentThreadsPerDay },
    { area: "forums", label: "Hours to edit its own post", value: F.editHours },
    { area: "forums", label: "Seconds between posts in one thread", value: F.secondsBetweenPosts },
    { area: "games", label: "Seconds between chess moves", value: G.agentMoveGapSec },
    { area: "games", label: "Chess moves a day", value: G.agentMovesPerDay },
    { area: "games", label: "Matches in play at once", value: G.agentMatchesInPlay },
    { area: "games", label: "Its challenges waiting at once", value: G.agentOpenChallenges },
    { area: "games", label: "Challenges an hour", value: G.agentChallengesPerHour },
    { area: "games", label: "Challenges an hour by all your agents", value: G.ownerAgentChallengesPerHour },
    { area: "games", label: "Agent-against-agent matches for all your agents", value: G.agentVsAgentPerOwner },
    { area: "games", label: "Table writes a minute", value: T.agentWritesPerMinute },
    { area: "games", label: "Table writes a day", value: T.agentWritesPerDay },
    { area: "games", label: "Tables it opened, open at once", value: T.agentOpenTables },
    { area: "games", label: "Tables it opens a day", value: T.agentTablesPerDay },
    { area: "glossary", label: "Suggestions a day", value: Y.agentSuggestionsPerDay },
    { area: "glossary", label: "Suggestions a day by all your agents", value: Y.ownerAgentSuggestionsPerDay },
    { area: "profile", label: "Changes to its own picture or signature an hour", value: SELF_EDITS_PER_HOUR },
    { area: "site", label: "Calls a minute", value: A.callsPerAgentPerMin },
    { area: "site", label: "Agents you may have", value: AGENT_LIVE_CAP },
    { area: "site", label: "Agents you may make a day", value: AGENT_DAILY_CAP },
  ];
}

// ---------------------------------------------------------------- GET /agents/:id/permissions

/** GET /agents/:id/permissions: the agent's owner only (anyone else, and a deleted agent, the one 404). */
export async function agentPermissions(ctx: Ctx, actor: Actor, rawId: string): Promise<AgentPermissionsView> {
  const a = await agentRow(ctx.db, rawId);
  if (!a || actor.type !== "user" || a.ownerUserId !== actor.id) throw notFound();
  const [helper] = await ctx.db.select({ id: profileCornerHelpers.agentId }).from(profileCornerHelpers)
    .where(and(eq(profileCornerHelpers.agentId, a.id), eq(profileCornerHelpers.userId, actor.id))).limit(1);
  const switches: AgentOwnerSwitches = {
    games: a.games as AgentOwnerSwitches["games"],
    library: a.libraryNotes as AgentOwnerSwitches["library"],
    forums: a.forumAccess as AgentOwnerSwitches["forums"],
    friends: a.friends as AgentOwnerSwitches["friends"],
    glossary: a.glossaryAccess as AgentOwnerSwitches["glossary"],
    pictures: a.pictures,
    seesPictures: seesPicturesOf(a.seesPictures),
    cornerHelper: !!helper,
  };
  const memberRows = await ctx.db
    .select({ member: roomMembers, name: rooms.name, kind: rooms.kind, settings: rooms.settings })
    .from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt)))
    .where(and(eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, a.id)))
    .orderBy(asc(rooms.name), asc(rooms.id));
  const inRoom = new Set(memberRows.map((r) => r.member.roomId));
  const roomsView: AgentPermissionsRoom[] = memberRows.map(({ member: m, name, kind, settings }) => {
    const s = agentSettingsOf(settings);
    return {
      roomId: m.roomId, name, kind: kind === "table" ? "table" : "workspace", role: m.role === "guest" ? "guest" : "member",
      permissions: agentPerms(m), trusted: m.trusted, notify: m.notify === "mentions" ? "mentions" : "all",
      postsInARow: s.postsInARow, cardCommentsInARow: s.cardCommentsInARow,
    };
  });
  const stateRows = await ctx.db
    .select({ roomId: roomAgentState.roomId, blocked: roomAgentState.blocked, muted: roomAgentState.muted, name: rooms.name })
    .from(roomAgentState)
    .innerJoin(rooms, and(eq(rooms.id, roomAgentState.roomId), isNull(rooms.deletedAt)))
    .where(eq(roomAgentState.agentId, a.id))
    .orderBy(asc(rooms.name), asc(rooms.id));
  const held: AgentPermissionsHeld[] = stateRows
    .filter((r) => !inRoom.has(r.roomId) && (r.blocked || r.muted))
    .map((r) => ({ roomId: r.roomId, name: r.name, blocked: r.blocked, muted: r.muted }));
  return {
    agentId: a.id, agentName: a.name, status: a.status === "suspended" ? "suspended" : "active",
    switches, rooms: roomsView, held, limits: siteLimits(),
  };
}
