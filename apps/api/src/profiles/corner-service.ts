// A new, visitor-safe presentation of the existing person profile. A pin is a pointer, never permission.
import { and, desc, eq, isNull, lte, or, sql } from "drizzle-orm";
import {
  checkCornerAppearance, checkCornerLayout, CORNER_LOOK_LIMIT, cornerAppearance, cornerShelfFor, cornerSlot, starterCorner,
  OWNER_SWITCH_SENTENCES, siteContrastIssues, type Actor, type CornerImageRefs, type CornerHelperSetting, type CornerLayout, type CornerLookSummary, type CornerPin, type CornerPinView, type CornerView,
} from "@commons/shared";
import { audit, canonId, isUuid, type Ctx, type RequestMeta } from "../core/common.js";
import { nowOf, stamp } from "../core/clock.js";
import { agents, forumPosts, forumThreads, profileCornerHelpers, profileCornerLooks, profileCorners, roomMembers, rooms, tables, userBlocks, users, works } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { areFriends } from "../friends/service.js";
import { readMatch } from "../games/service.js";
import { resolveLinks } from "../library/resolve.js";
import { cornerImageChoices, mediaOn, requireCornerImages, visibleCornerMedia } from "./corner-media.js";
import { inAnyRoom, personAllowed, PROFILE_NOT_FOUND, viewerGroupRooms } from "./service.js";

export const CORNER_LAYOUT_BAD = "Use only the available Corner options and up to three distinct Commons pins";
export const CORNER_VERSION_BAD = "baseVersion must be a non-negative integer";
export const CORNER_STALE = "Your Corner has changed. Refresh before applying this layout.";
const missing = () => new HttpError(404, PROFILE_NOT_FOUND);
/**
 * SITE THEME (2026-12-10, shared/site-theme.ts): picked site colours become the person's whole site, so a save or an
 * agent's draft below WCAG AA (4.5:1) is refused in words; the editor offers the one-click fix before it gets here.
 */
export const SITE_COLORS_UNREADABLE = "Those site colours aren't readable: ";
function needReadableSite(layout: { design?: CornerLayout["design"] }) {
  const issues = layout.design?.siteColors ? siteContrastIssues(layout.design.siteColors) : [];
  if (issues.length) throw new HttpError(400, SITE_COLORS_UNREADABLE + issues.map((i) => i.message).join(" "));
}

function personOnly(actor: Actor) {
  if (actor.type !== "user") throw new HttpError(403, "Only people can use this Corner control");
}

async function mayOpen(ctx: Ctx, actor: Actor, id: string) {
  // Fix the read shape for valid UUIDs, including missing and blocked subjects, as the existing profile does.
  const groupRooms = await viewerGroupRooms(ctx, actor);
  const [subject] = await ctx.db.select({ id: users.id, visibility: users.profileVisibility, deletedAt: users.deletedAt })
    .from(users).where(eq(users.id, id)).limit(1);
  const shares = await inAnyRoom(ctx, groupRooms, "user", id);
  const friends = await areFriends(ctx.db, actor, { type: "user", id });
  const [block] = await ctx.db.select({ blocker: userBlocks.blockerId }).from(userBlocks).where(or(
    and(eq(userBlocks.blockerId, actor.id), eq(userBlocks.blockedId, id)),
    and(eq(userBlocks.blockerId, id), eq(userBlocks.blockedId, actor.id)),
  )).limit(1);
  if (!subject || subject.deletedAt || block || !(personAllowed(actor, null, subject, shares) || friends)) throw missing();
}

/** Must still be discoverable: being a mutual member is not enough for a private room to appear on Corner. */
async function publicRoomTitle(ctx: Ctx, viewer: Actor, owner: string, roomId: string, kind: "workspace" | "table") {
  const [row] = await ctx.db.select({ name: rooms.name }).from(rooms)
    .innerJoin(roomMembers, and(eq(roomMembers.roomId, rooms.id), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, owner)))
    .where(and(eq(rooms.id, roomId), eq(rooms.kind, kind), eq(rooms.visibility, "public"), isNull(rooms.deletedAt),
      sql`coalesce(${rooms.settings}->'dm' = 'true'::jsonb, false) = false`,
      sql`not exists (
        select 1 from room_sanctions s where s.room_id = ${rooms.id} and s.target_type = 'user'
        and s.target_id = ${viewer.id} and s.kind in ('ban', 'suspend') and s.ended_at is null
        and (s.expires_at is null or s.expires_at > ${nowOf(ctx).toISOString()}::timestamptz)
      )`)).limit(1);
  return row?.name;
}

async function visiblePinTitle(ctx: Ctx, viewer: Actor, owner: string, pin: CornerPin): Promise<string | undefined> {
  switch (pin.type) {
    case "room": return publicRoomTitle(ctx, viewer, owner, pin.id, "workspace");
    case "table": {
      const [table] = await ctx.db.select({ room: tables.roomId }).from(tables).where(eq(tables.shortId, pin.id)).limit(1);
      return table ? publicRoomTitle(ctx, viewer, owner, table.room, "table") : undefined;
    }
    case "match": {
      const found = await readMatch(ctx.db, viewer, pin.id);
      if (!found || found.match.visibility !== "public" || !["playing", "finished"].includes(found.match.status) ||
          !found.seats.some(({ member }) => member.type === "user" && member.id === owner)) return;
      // Do not copy opponent names, thumbnails, move counts, or turn information onto the profile.
      return "Chess match";
    }
    case "card":
    case "doc": {
      const room = pin.room;
      if (!room || !await publicRoomTitle(ctx, viewer, owner, room, "workspace")) return;
      const linked = (await resolveLinks(ctx, viewer, [pin])).results[0];
      // The source resolver also checks the viewer's member scope and that the ID belongs to this room.
      if (linked.state === "ok" && await publicRoomTitle(ctx, viewer, owner, room, "workspace")) return linked.title;
      return;
    }
    case "work": {
      const publicMine = () => ctx.db.select({ id: works.id }).from(works).where(and(
        eq(works.shortId, pin.id), eq(works.authorType, "user"), eq(works.authorId, owner),
        eq(works.stage, "public"), isNull(works.deletedAt), isNull(works.withdrawnAt), isNull(works.removedAt),
      )).limit(1);
      if (!(await publicMine()).length) return;
      const linked = (await resolveLinks(ctx, viewer, [pin])).results[0];
      if (linked.state === "ok" && (await publicMine()).length) return linked.title;
      return;
    }
    case "thread":
    case "post": {
      const [row] = await ctx.db.select({ title: forumThreads.title }).from(forumThreads)
        .innerJoin(forumPosts, and(eq(forumPosts.threadId, forumThreads.id), eq(forumPosts.number, pin.number ?? 1)))
        .where(and(eq(forumThreads.shortId, pin.id), isNull(forumThreads.deletedAt), eq(forumPosts.authorType, "user"),
          eq(forumPosts.authorId, owner), isNull(forumPosts.deletedAt), isNull(forumPosts.hiddenAt))).limit(1);
      // A reply can be pinned without recopying the other author's title.
      return row ? (pin.type === "post" ? "Forum reply" : row.title) : undefined;
    }
  }
}

export async function cornerPresentation(ctx: Ctx, viewer: Actor, ownerId: string, layout: CornerLayout): Promise<CornerView> {
  const pins: CornerPinView[] = [];
  for (const pin of layout.pins) {
    const shelf = cornerShelfFor(pin);
    if (!layout.shelves.includes(shelf) || cornerSlot(layout.design, shelf) === "hidden") continue;
    const title = await visiblePinTitle(ctx, viewer, ownerId, pin);
    if (title) pins.push({ ...pin, title });
  }
  const { images: _raw, ...appearance } = cornerAppearance(layout);
  const media = await visibleCornerMedia(ctx, ownerId, layout);
  return { ...appearance, pins, ...(media ? { media } : {}) };
}

function imageRefsFrom(media: Awaited<ReturnType<typeof visibleCornerMedia>>): CornerImageRefs {
  return { ...(media?.banner ? { banner: media.banner.id } : {}),
    ...(media?.photo ? { photo: media.photo.id } : {}), gallery: (media?.gallery ?? []).map((r) => r.id) };
}
async function editorLook(ctx: Ctx, ownerId: string, layout: CornerLayout): Promise<CornerLayout> {
  const { images: _raw, ...base } = layout;
  return mediaOn(ctx) ? { ...base, images: imageRefsFrom(await visibleCornerMedia(ctx, ownerId, layout, false)) } : base;
}

export async function readCorner(ctx: Ctx, actor: Actor, rawId: string): Promise<CornerView> {
  personOnly(actor);
  const id = canonId(rawId);
  if (!isUuid(id)) throw missing();
  await mayOpen(ctx, actor, id);
  const [stored] = await ctx.db.select().from(profileCorners).where(eq(profileCorners.userId, id)).limit(1);
  const layout = checkCornerLayout(stored?.layout) ?? starterCorner();
  const view = await cornerPresentation(ctx, actor, id, layout);
  return actor.id === id ? { ...view, editor: { version: stored?.version ?? 0, layout: await editorLook(ctx, id, layout) } } : view;
}
export function needCornerLayout(raw: unknown): CornerLayout {
  const layout = checkCornerLayout(raw);
  if (!layout) throw new HttpError(400, CORNER_LAYOUT_BAD);
  return layout;
}
export function needCornerVersion(v: unknown): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 2_147_483_646) throw new HttpError(400, CORNER_VERSION_BAD);
  return v;
}

export async function previewCorner(ctx: Ctx, actor: Actor, raw: unknown): Promise<CornerView> {
  personOnly(actor);
  const layout = needCornerLayout(raw);
  await requireCornerImages(ctx, ctx.db, actor.id, layout.images);
  return cornerPresentation(ctx, actor, actor.id, layout);
}
export async function listCornerLooks(ctx: Ctx, actor: Actor): Promise<{ looks: CornerLookSummary[] }> {
  personOnly(actor);
  const rows = await ctx.db.select().from(profileCornerLooks)
    .where(eq(profileCornerLooks.userId, actor.id)).orderBy(desc(profileCornerLooks.version)).limit(CORNER_LOOK_LIMIT);
  const looks = rows.flatMap((row) => {
    const layout = checkCornerLayout(row.layout);
    return layout ? [{ version: row.version, savedAt: row.savedAt.toISOString(), template: layout.template }] : [];
  });
  return { looks };
}
export async function openCornerLook(ctx: Ctx, actor: Actor, rawVersion: string): Promise<CornerView> {
  personOnly(actor);
  if (!/^[1-9][0-9]{0,9}$/.test(rawVersion)) throw missing();
  const chosen = Number(rawVersion);
  if (chosen > 2_147_483_647) throw missing();
  const [row] = await ctx.db.select({ oldLayout: profileCornerLooks.layout, baseVersion: profileCorners.version })
    .from(profileCornerLooks).innerJoin(profileCorners, eq(profileCorners.userId, profileCornerLooks.userId))
    .where(and(eq(profileCornerLooks.userId, actor.id), eq(profileCornerLooks.version, chosen))).limit(1);
  const layout = row && checkCornerLayout(row.oldLayout);
  if (!row || !layout) throw missing();
  return { ...await cornerPresentation(ctx, actor, actor.id, layout), editor: { version: row.baseVersion, layout: await editorLook(ctx, actor.id, layout) } };
}
// YOUR AGENTS (2026-12-08): the owner's switch named, and where it is changed (OWNER_SWITCH_SENTENCES.cornerOff).
const suggestionOff = () => new HttpError(403, OWNER_SWITCH_SENTENCES.cornerOff);
const CLEARED_PROPOSAL = { proposalId: null, proposal: null, baseVersion: null, proposedAt: null } as const;

export async function cornerHelperSettings(ctx: Ctx, actor: Actor): Promise<{ agents: CornerHelperSetting[] }> {
  personOnly(actor);
  const rows = await ctx.db.select({ row: profileCornerHelpers }).from(profileCornerHelpers)
    .innerJoin(agents, and(eq(agents.id, profileCornerHelpers.agentId), eq(agents.ownerUserId, actor.id), eq(agents.status, "active")))
    .where(eq(profileCornerHelpers.userId, actor.id)).orderBy(profileCornerHelpers.agentId);
  return { agents: rows.map(({ row }) => {
    const layout = checkCornerAppearance(row.proposal);
    if (layout && !mediaOn(ctx)) delete layout.images;
    return row.proposalId && row.baseVersion !== null && layout && row.proposedAt
      ? { agentId: row.agentId, proposal: { id: row.proposalId, baseVersion: row.baseVersion, layout, proposedAt: row.proposedAt.toISOString() } }
      : { agentId: row.agentId };
  }) };
}
export async function setCornerHelper(ctx: Ctx, actor: Actor, rawId: string, enabled: boolean, meta: RequestMeta) {
  personOnly(actor);
  if (!isUuid(rawId)) throw missing();
  const id = canonId(rawId);
  return ctx.db.transaction(async (tx) => {
    const [user] = await tx.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, actor.id)).for("update");
    if (!user || user.deletedAt) throw missing();
    const [helper] = await tx.select({ id: agents.id }).from(agents)
      .where(and(eq(agents.id, id), eq(agents.ownerUserId, actor.id), eq(agents.status, "active"))).limit(1);
    if (!helper) throw missing();
    if (enabled) {
      await tx.insert(profileCornerHelpers).values({ agentId: id, userId: actor.id }).onConflictDoNothing();
    } else {
      await tx.delete(profileCornerHelpers)
        .where(and(eq(profileCornerHelpers.agentId, id), eq(profileCornerHelpers.userId, actor.id)));
    }
    await audit(tx, ctx, actor, "profile.corner_helper", meta);
    return { agentId: id, enabled };
  });
}
export async function dismissCornerProposal(ctx: Ctx, actor: Actor, agent: string, proposal: string, meta: RequestMeta) {
  personOnly(actor);
  if (!isUuid(agent) || !isUuid(proposal)) throw missing();
  return ctx.db.transaction(async (tx) => {
    const [user] = await tx.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, actor.id)).for("update");
    if (!user || user.deletedAt) throw missing();
    const [row] = await tx.update(profileCornerHelpers).set(CLEARED_PROPOSAL)
      .where(and(eq(profileCornerHelpers.userId, actor.id), eq(profileCornerHelpers.agentId, canonId(agent)),
        eq(profileCornerHelpers.proposalId, canonId(proposal)))).returning({ agentId: profileCornerHelpers.agentId });
    if (!row) throw missing();
    await audit(tx, ctx, actor, "profile.corner_dismiss", meta);
    return { agentId: row.agentId, dismissed: true };
  });
}
export async function ownCornerForAgent(ctx: Ctx, actor: Actor) {
  if (actor.type !== "agent") throw suggestionOff();
  const [row] = await ctx.db.select({ version: profileCorners.version, layout: profileCorners.layout, ownerId: agents.ownerUserId })
    .from(profileCornerHelpers)
    .innerJoin(agents, and(eq(agents.id, profileCornerHelpers.agentId), eq(agents.ownerUserId, profileCornerHelpers.userId), eq(agents.status, "active")))
    .innerJoin(users, and(eq(users.id, profileCornerHelpers.userId), isNull(users.deletedAt)))
    .leftJoin(profileCorners, eq(profileCorners.userId, profileCornerHelpers.userId))
    .where(eq(profileCornerHelpers.agentId, actor.id)).limit(1);
  if (!row) throw suggestionOff();
  const layout = await editorLook(ctx, row.ownerId, checkCornerLayout(row.layout) ?? starterCorner());
  const imageChoices = mediaOn(ctx) ? await cornerImageChoices(ctx, row.ownerId) : undefined;
  return { version: row.version ?? 0, layout: cornerAppearance(layout), ...(imageChoices ? { imageChoices } : {}) };
}
export async function proposeCorner(ctx: Ctx, actor: Actor, raw: unknown, version: unknown, meta: RequestMeta) {
  if (actor.type !== "agent") throw suggestionOff();
  const layout = checkCornerAppearance(raw);
  if (!layout) throw new HttpError(400, "Use the built-in Corner template, accent, font and shelves only");
  needReadableSite(layout);
  const baseVersion = needCornerVersion(version);
  return ctx.db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: agents.ownerUserId }).from(agents)
      .where(and(eq(agents.id, actor.id), eq(agents.status, "active"))).limit(1);
    if (!owner) throw suggestionOff();
    const [user] = await tx.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, owner.id)).for("update");
    if (!user || user.deletedAt) throw suggestionOff();
    // Outside review 33 (2026-12-08, GPT 12/8 handoff, MC03): the agent's own row is held FOR SHARE while `active` is
    // checked, so a suspension (admin/service.ts, an UPDATE of that row) can't commit between this check and the write
    // below; it waits for this commit, or this waits for it and reads it suspended. After the owner's users row, as Delete
    // My Account takes them. Test: core/review33-races.test.ts.
    const [grant] = await tx.select({ id: profileCornerHelpers.agentId }).from(profileCornerHelpers)
      .innerJoin(agents, and(eq(agents.id, profileCornerHelpers.agentId), eq(agents.ownerUserId, owner.id), eq(agents.status, "active")))
      .where(and(eq(profileCornerHelpers.userId, owner.id), eq(profileCornerHelpers.agentId, actor.id))).limit(1)
      .for("share", { of: agents });
    if (!grant) throw suggestionOff();
    const [current] = await tx.select({ version: profileCorners.version }).from(profileCorners)
      .where(eq(profileCorners.userId, owner.id)).limit(1);
    if ((current?.version ?? 0) !== baseVersion) throw new HttpError(409, CORNER_STALE);
    await requireCornerImages(ctx, tx, owner.id, layout.images);
    const id = crypto.randomUUID();
    await tx.update(profileCornerHelpers).set({ proposalId: id, baseVersion, proposal: layout, proposedAt: stamp(ctx) })
      .where(and(eq(profileCornerHelpers.userId, owner.id), eq(profileCornerHelpers.agentId, actor.id)));
    await audit(tx, ctx, actor, "profile.corner_proposal", meta);
    return { id, baseVersion, status: "pending-owner-review" };
  });
}
export async function saveCorner(ctx: Ctx, actor: Actor, raw: unknown, baseVersion: unknown, meta: RequestMeta, proposalId?: unknown): Promise<CornerView> {
  personOnly(actor);
  const draft = needCornerLayout(raw);
  needReadableSite(draft);
  const expected = needCornerVersion(baseVersion);
  if (proposalId !== undefined && (typeof proposalId !== "string" || !isUuid(proposalId))) {
    throw new HttpError(400, "Invalid Corner proposal ID");
  }
  const { version, layout } = await ctx.db.transaction(async (tx) => {
    // Use the same first lock as Delete My Account, which erases this row in its transaction.
    const [user] = await tx.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, actor.id)).for("update");
    if (!user || user.deletedAt) throw missing();
    const [current] = await tx.select().from(profileCorners).where(eq(profileCorners.userId, actor.id)).limit(1);
    if ((current?.version ?? 0) !== expected) throw new HttpError(409, CORNER_STALE);
    if (typeof proposalId === "string") {
      const [proposal] = await tx.select({ id: profileCornerHelpers.proposalId }).from(profileCornerHelpers)
        .innerJoin(agents, and(eq(agents.id, profileCornerHelpers.agentId), eq(agents.ownerUserId, actor.id), eq(agents.status, "active")))
        .where(and(eq(profileCornerHelpers.userId, actor.id), eq(profileCornerHelpers.proposalId, canonId(proposalId)),
          eq(profileCornerHelpers.baseVersion, expected))).limit(1);
      if (!proposal) throw new HttpError(409, "That agent draft is no longer available");
    }
    await requireCornerImages(ctx, tx, actor.id, draft.images);
    const last = checkCornerLayout(current?.layout);
    const layout = draft.images === undefined && last?.images ? { ...draft, images: last.images } : draft;
    const next = expected + 1;
    const updatedAt = stamp(ctx);
    if (current) {
      await tx.insert(profileCornerLooks).values({
        userId: actor.id, version: current.version, layout: current.layout, savedAt: current.updatedAt,
      });
      await tx.delete(profileCornerLooks).where(and(eq(profileCornerLooks.userId, actor.id),
        lte(profileCornerLooks.version, current.version - CORNER_LOOK_LIMIT)));
    }
    await tx.insert(profileCorners).values({ userId: actor.id, version: next, layout, updatedAt })
      .onConflictDoUpdate({ target: profileCorners.userId, set: { version: next, layout, updatedAt } });
    await tx.update(profileCornerHelpers).set(CLEARED_PROPOSAL)
      .where(and(eq(profileCornerHelpers.userId, actor.id), lte(profileCornerHelpers.baseVersion, expected)));
    await audit(tx, ctx, actor, "profile.corner", meta); // no layout, pin IDs, or titles in the audit row
    return { version: next, layout };
  });
  return { ...await cornerPresentation(ctx, actor, actor.id, layout), editor: { version, layout: await editorLook(ctx, actor.id, layout) } };
}
