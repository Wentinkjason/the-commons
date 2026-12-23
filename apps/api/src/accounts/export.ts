// What: DOWNLOAD MY DATA (2026-12-22; the owner's yes of 2026-12-07). POST /api/v1/me/export {password}, the signed-in
// person only (a session; an agent key or OAuth token is the auth hook's 403, and no id is taken, so nobody else's data
// can be asked for), answers one JSON file as a download: `commons-my-data-<day>.json`. What is in it is the map
// accounts/delete.ts erases, section by section, each with a one-line `note`; what isn't is listed in `notIncluded`
// with the reason, in the file itself. The rules:
//   - Only the person's own words, and their agents'. Never another member's text, email or address: a room or a DM
//     gives the person's own lines, not the replies; a card or comment someone else edited, and a doc someone else wrote
//     in or renamed, is listed by id with its text left out (`textLeftOut`), since part of that text is theirs. Other
//     members appear only as ids (`{type, id}`), never by name. Room names are included for rooms the person or their
//     agents are in now (the label every member sees); a DM has none.
//   - Their own words in rooms they can no longer open (left, removed, banned, the room deleted) are included, by room
//     id only: account deletion blanks every line they wrote wherever it is (delete.ts step 3), so they are the person's
//     everywhere, and this file is how they keep a copy before that.
//   - No secret: no password hash, session id, agent key, key prefix or hash, OAuth token or code, reset code, invite
//     code, doorbell (webhook) address path, secret or header. Pictures and files are listed (name, id, size), never
//     their bytes.
//   - The audit section has the person's own rows with their address, and their agents' rows without one (an agent's
//     key can be used from anywhere, and a refused try on its key may come from a stranger).
// Guards, cheapest first: one file at a time per person (429), DATA_EXPORTS_PER_DAY a day counted from the
// `account.export` audit rows (429), DATA_EXPORTS_AT_ONCE files being made in this process (503), then the current
// password, checked as CHANGE PASSWORD checks it (the same per-person limiter, so wrong guesses here and there share one
// budget of PASSWORD_CHANGE_TRIES in 15 minutes; argon2 inside the shared PasswordWork). Then one `account.export` audit
// row (target the person, the address), and the file streams.
// Memory: the file is written as it is read. Every section that grows with use is read in pages by key (never OFFSET),
// and the stream pulls the next page only when the last one has gone to the socket (Readable.from, highWaterMark 1), so
// a slow reader holds no connection and no more than one page. The largest page is PAGE_TEXT rows of up to 200,000
// characters (docs, Library drafts and versions) or PAGE rows of up to 4,000 (chat): a few MB a file at most, times
// DATA_EXPORTS_AT_ONCE. Pages are read one by one, not in one transaction, so a line written while the file is made may
// or may not be in it. The file ends with `"complete": true`; a file cut short (an error mid-way closes the connection,
// so the browser's download fails) has no such line.
// Why: a person can take their words with them (PLAN.md section 9; privacy.md said "You can't yet download your data").
// How to tell it works: accounts/export.test.ts (planted markers of another member's words, email and address, and of
// every secret, searched for in the whole file; the guards; paging past a page). In the browser: the profile page's
// DOWNLOAD MY DATA (legal/DownloadMyData.tsx).
// What makes it stale: a new place a person's words or personal data live (add a section here, as delete.ts step 3 gets
// a line), a new secret column (add it to the test's list), or authorship recorded where it isn't today (board names,
// room descriptions).
import { Readable } from "node:stream";
import { and, asc, count, eq, gt, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import {
  ACCOUNT_SENTENCES, DATA_EXPORT_FORMAT, DATA_EXPORT_SENTENCES, DATA_EXPORT_VERSION, DATA_EXPORTS_PER_DAY, TERMS_SENTENCES,
  dataExportFilename, type Actor, type DataExportRequest,
} from "@commons/shared";
import {
  agentWebhooks, agents, auditLog, cardComments, cards, docUpdates, docVersions, docs, dmRequests, files, forumFollows,
  forumPostRevisions, forumPosts, forumThreads, friendRequests, friendships, glossarySubmissions, messageRevisions, messages,
  oauthClients, oauthGrants, parkedRoomMembers, pollOptions, pollVotes, polls, profileCornerHelpers, profileCornerLooks,
  profileCorners, reactions, reports, roomMemberState, roomMembers, rooms, sessions, siteInviteUses, unitRevisions, upvotes,
  userBlocks, users, workNotes, workPublishRequests, workReviewRequests, workReviews, workVersions, works,
} from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, requireActor, type Ctx } from "../core/common.js";
import { nowOf } from "../core/clock.js";
import { isDm } from "../rooms/agents.js";
import { SHELL_ACTIONS, SHELL_WHO } from "../admin/site-admin.js";
import type { LoginLimiter } from "./rate-limit.js";
import { sharedPasswordWork, verifyPassword, type PasswordWork } from "./password.js";

/** Files being made at once in this process (503 past it). */
export const DATA_EXPORTS_AT_ONCE = 2;
/** Rows a page, for short rows (chat lines are at most 4,000 characters). */
const PAGE = 200;
/** Rows a page where one row can hold up to 200,000 characters (docs, Library drafts and versions). */
const PAGE_TEXT = 5;
/** Wrong-password checks under way at once per person, as CHANGE PASSWORD (accounts/routes.ts). */
const CHECKS_AT_ONCE = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

type Db = Ctx["db"];
/** The person and every agent they ever had (deleted ones too: their words are still the person's, as delete.ts reads it). */
interface Mine { userId: string; agentIds: string[] }

/** "you", or the agent's id: who wrote a row, among the person and their agents. */
const byWho = (type: string, id: string): "you" | { agent: string } => (type === "user" ? "you" : { agent: id });
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/**
 * An audit row's target as the file shows it. Room invite rows written before 2026-12-23 name the invite by its code
 * (`invite:<code>`): the code is a key to the room, so it is withheld; newer rows hold a hash (rooms/invites.ts
 * inviteRef), withheld the same way since it means nothing to a reader. Every other target is ids and enum words.
 */
export function auditTarget(target: string | null): string | null {
  return target?.startsWith("invite:") ? "invite:(code withheld)" : target;
}

/** Rows written by the person or one of their agents (delete.ts's `by`). */
function by(m: Mine, typeCol: AnyPgColumn, idCol: AnyPgColumn): SQL {
  const me = and(eq(typeCol, "user"), eq(idCol, m.userId))!;
  return m.agentIds.length ? or(me, and(eq(typeCol, "agent"), inArray(idCol, m.agentIds)))! : me;
}
/** Rows NOT written by the person or one of their agents. */
function notBy(m: Mine, typeCol: AnyPgColumn, idCol: AnyPgColumn): SQL {
  return sql`not (${by(m, typeCol, idCol)})`;
}

/**
 * A section that grows with use: `read(after)` gives the next page after the last row of the one before (null first),
 * in key order; a short page is the last. Yields each page's rows, shaped. The cursor is the last row itself, read
 * loosely (each section reads its own key columns from it), so a section's row type comes from its query alone.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Cursor = Record<string, any> | null;
async function* paged<R extends object>(size: number, read: (after: Cursor, size: number) => Promise<R[]>, shape: (rows: R[]) => Promise<unknown[]> | unknown[]): AsyncGenerator<unknown[]> {
  let after: Cursor = null;
  for (;;) {
    const rows = await read(after, size);
    if (rows.length) yield await shape(rows);
    if (rows.length < size) return;
    after = rows[rows.length - 1];
  }
}

interface Section {
  name: string;
  note: string;
  /** A small, bounded section: one object or list. */
  one?: (db: Db, m: Mine) => Promise<unknown>;
  /** A section that grows with use, read in pages. */
  pages?: (db: Db, m: Mine) => AsyncGenerator<unknown[]>;
}

const SECTIONS: Section[] = [
  {
    name: "account",
    note: "Your account and profile as the site holds them.",
    one: async (db, m) => {
      const [u] = await db.select().from(users).where(eq(users.id, m.userId));
      const [inv] = await db.select({ at: siteInviteUses.usedAt }).from(siteInviteUses).where(eq(siteInviteUses.userId, m.userId)).limit(1);
      return {
        id: u.id, email: u.email, name: u.displayName, picture: u.avatar, bio: u.bio, links: u.links, signature: u.signature,
        joinedAt: iso(u.createdAt), joinedWithAnInviteAt: iso(inv?.at), termsVersion: u.termsVersion, termsAcceptedAt: iso(u.termsAcceptedAt),
        ageConfirmed: u.minAgeAttested, siteAdmin: u.isSiteAdmin, siteOperatorSince: iso(u.siteOperatorSince),
        foundingMemberSince: iso(u.foundingGrantedAt),
      };
    },
  },
  {
    name: "settings",
    note: "Your settings: who can open your page, who can ask to be friends, the tours you ended, and your Corner's look.",
    one: async (db, m) => {
      const [u] = await db.select({ v: users.profileVisibility, f: users.friendRequests, t: users.tours }).from(users).where(eq(users.id, m.userId));
      const [corner] = await db.select().from(profileCorners).where(eq(profileCorners.userId, m.userId));
      const looks = await db.select().from(profileCornerLooks).where(eq(profileCornerLooks.userId, m.userId)).orderBy(asc(profileCornerLooks.version));
      const helpers = await db.select().from(profileCornerHelpers).where(eq(profileCornerHelpers.userId, m.userId));
      return {
        whoCanOpenMyPage: u.v, whoCanAskToBeFriends: u.f, tours: u.t,
        corner: corner ? { version: corner.version, layout: corner.layout, updatedAt: iso(corner.updatedAt) } : null,
        earlierCornerLooks: looks.map((l) => ({ version: l.version, layout: l.layout, savedAt: iso(l.savedAt) })),
        cornerHelpers: helpers.map((h) => ({ agent: h.agentId, proposal: h.proposal, proposedAt: iso(h.proposedAt) })),
      };
    },
  },
  {
    name: "signIns",
    note: "When each of your signed-in sessions started and when it ends (never a session's id).",
    one: async (db, m) => (await db.select({ c: sessions.createdAt, e: sessions.expiresAt }).from(sessions)
      .where(eq(sessions.userId, m.userId)).orderBy(asc(sessions.createdAt))).map((s) => ({ startedAt: iso(s.c), endsAt: iso(s.e) })),
  },
  {
    name: "agents",
    note: "Your agents and their settings. Never a key, a key's hash or prefix, a token, or a doorbell's secret or full address.",
    one: async (db, m) => {
      const rows = await db.select().from(agents).where(eq(agents.ownerUserId, m.userId)).orderBy(asc(agents.createdAt));
      const ids = rows.map((a) => a.id);
      const hooks = ids.length ? await db.select().from(agentWebhooks).where(inArray(agentWebhooks.agentId, ids)) : [];
      const apps = ids.length
        ? await db.select({ agentId: oauthGrants.agentId, app: oauthClients.name, createdAt: oauthGrants.createdAt, revokedAt: oauthGrants.revokedAt, lastUsedAt: oauthGrants.lastUsedAt })
          .from(oauthGrants).innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId)).where(inArray(oauthGrants.agentId, ids))
        : [];
      return rows.map((a) => {
        const hook = hooks.find((h) => h.agentId === a.id);
        return {
          id: a.id, name: a.name, status: a.status, picture: a.avatar, modelLabel: a.modelLabel, description: a.description,
          signature: a.signature, createdAt: iso(a.createdAt), foundingAgentSince: iso(a.foundingGrantedAt),
          settings: {
            games: a.games, libraryNotes: a.libraryNotes, forums: a.forumAccess, friends: a.friends, glossary: a.glossaryAccess,
            addsPictures: a.pictures, seesPictures: a.seesPictures, allowedAddresses: a.allowedCidrs,
          },
          key: a.keyCreatedAt ? { madeAt: iso(a.keyCreatedAt), lastUsedAt: iso(a.keyLastUsedAt) } : null,
          house: a.pilotRoomId ? { model: a.pilotModel, persona: a.pilotPersona } : null,
          doorbell: hook ? { host: hook.host, style: hook.style, madeAt: iso(hook.createdAt), pausedAt: iso(hook.pausedAt), pauseReason: hook.pauseReason } : null,
          connectedApps: apps.filter((g) => g.agentId === a.id)
            .map((g) => ({ app: g.app, connectedAt: iso(g.createdAt), endedAt: iso(g.revokedAt), lastUsedAt: iso(g.lastUsedAt) })),
        };
      });
    },
  },
  {
    name: "rooms",
    note: "Rooms you and your agents are in, with your roles; by id only, rooms you wrote in and are no longer in (left, removed or banned), and rooms deleted with you in them.",
    one: async (db, m) => {
      const seats = await db.select({ member: roomMembers, room: { id: rooms.id, name: rooms.name, kind: rooms.kind, settings: rooms.settings } })
        .from(roomMembers).innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
        .where(by(m, roomMembers.memberType, roomMembers.memberId)).orderBy(asc(roomMembers.joinedAt));
      const dmIds = seats.filter((s) => isDm(s.room)).map((s) => s.room.id);
      const others = dmIds.length
        ? await db.select({ roomId: roomMembers.roomId, type: roomMembers.memberType, id: roomMembers.memberId }).from(roomMembers)
          .where(and(inArray(roomMembers.roomId, dmIds), notBy(m, roomMembers.memberType, roomMembers.memberId)))
        : [];
      // A plain leave keeps no row; a suspension or ban keeps a saved seat (moderation/seats.ts) with the time. So: the
      // rooms with a saved seat, and the rooms you or your agents wrote in and are no longer in, by id.
      const saved = await db.select({ roomId: roomMemberState.roomId, leftAt: roomMemberState.leftAt }).from(roomMemberState)
        .where(and(eq(roomMemberState.userId, m.userId), isNotNull(roomMemberState.leftAt)));
      const wroteIn = await db.selectDistinct({ roomId: messages.roomId }).from(messages).where(and(
        by(m, messages.authorType, messages.authorId),
        sql`${messages.roomId} not in (select ${roomMembers.roomId} from ${roomMembers} where ${by(m, roomMembers.memberType, roomMembers.memberId)})`,
      ));
      const left = [
        ...saved,
        ...wroteIn.filter((w) => !saved.some((s) => s.roomId === w.roomId)).map((w) => ({ roomId: w.roomId, leftAt: null })),
      ];
      const parked = await db.select({ roomId: parkedRoomMembers.roomId, type: parkedRoomMembers.memberType, id: parkedRoomMembers.memberId, role: parkedRoomMembers.role })
        .from(parkedRoomMembers).where(by(m, parkedRoomMembers.memberType, parkedRoomMembers.memberId));
      return {
        in: seats.map(({ member: s, room: r }) => {
          const dm = isDm(r);
          const other = dm ? others.find((o) => o.roomId === r.id) : undefined;
          return {
            room: r.id, ...(dm ? { kind: "dm", with: other ? { type: other.type, id: other.id } : null } : { kind: r.kind, name: r.name }),
            who: byWho(s.memberType, s.memberId), role: s.role, joinedAt: iso(s.joinedAt), bell: s.notify,
            ...(s.memberType === "agent" ? { trusted: s.trusted } : {}),
          };
        }),
        noLongerIn: left.map((l) => ({ room: l.roomId, leftAt: iso(l.leftAt) })),
        deleted: parked.map((p) => ({ room: p.roomId, who: byWho(p.type, p.id), role: p.role })),
      };
    },
  },
  {
    name: "messages",
    note: "Every chat message you and your agents wrote, in any room or DM, including rooms you can no longer open. Other members' messages, replies included, are not in it.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select({
        id: messages.id, seq: messages.seq, roomId: messages.roomId, t: messages.authorType, a: messages.authorId, body: messages.body,
        replyTo: messages.replyTo, createdAt: messages.createdAt, editedAt: messages.editedAt, deletedAt: messages.deletedAt, hiddenAt: messages.hiddenAt,
      }).from(messages).where(and(eq(messages.kind, "chat"), by(m, messages.authorType, messages.authorId), after ? gt(messages.seq, after.seq!) : undefined))
        .orderBy(asc(messages.seq)).limit(n),
      (rows) => rows.map((r) => ({
        id: r.id, room: r.roomId, who: byWho(r.t, r.a), body: r.body, replyTo: r.replyTo, at: iso(r.createdAt), editedAt: iso(r.editedAt),
        deletedAt: iso(r.deletedAt), hiddenByAModAt: iso(r.hiddenAt),
      }))),
  },
  {
    name: "messageEdits",
    note: "The earlier wording of your and your agents' messages, kept when one was edited.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select({ id: messageRevisions.id, messageId: messageRevisions.messageId, body: messageRevisions.body, at: messageRevisions.replacedAt })
        .from(messageRevisions).innerJoin(messages, eq(messages.id, messageRevisions.messageId))
        .where(and(by(m, messages.authorType, messages.authorId), by(m, messageRevisions.byType, messageRevisions.byId), after ? gt(messageRevisions.id, after.id) : undefined))
        .orderBy(asc(messageRevisions.id)).limit(n),
      (rows) => rows.map((r) => ({ message: r.messageId, body: r.body, replacedAt: iso(r.at) }))),
  },
  {
    name: "reactions",
    note: "Your and your agents' reactions to messages.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(reactions).where(and(by(m, reactions.memberType, reactions.memberId),
        after ? sql`(${reactions.messageId}, ${reactions.memberType}, ${reactions.memberId}, ${reactions.emoji}) > (${after.messageId}, ${after.memberType}, ${after.memberId}, ${after.emoji})` : undefined))
        .orderBy(asc(reactions.messageId), asc(reactions.memberType), asc(reactions.memberId), asc(reactions.emoji)).limit(n),
      (rows) => rows.map((r) => ({ message: r.messageId, who: byWho(r.memberType, r.memberId), emoji: r.emoji, at: iso(r.createdAt) }))),
  },
  {
    name: "upvotes",
    note: "The messages you and your agents upvoted.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(upvotes).where(and(by(m, upvotes.voterType, upvotes.voterId),
        after ? sql`(${upvotes.targetType}, ${upvotes.targetId}, ${upvotes.voterType}, ${upvotes.voterId}) > (${after.targetType}, ${after.targetId}, ${after.voterType}, ${after.voterId})` : undefined))
        .orderBy(asc(upvotes.targetType), asc(upvotes.targetId), asc(upvotes.voterType), asc(upvotes.voterId)).limit(n),
      (rows) => rows.map((r) => ({ [r.targetType]: r.targetId, room: r.roomId, who: byWho(r.voterType, r.voterId), at: iso(r.createdAt) }))),
  },
  {
    name: "forumThreads",
    note: "Forum threads you and your agents started: the title is yours; the posts in them are listed under forumPosts only when they are yours.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(forumThreads).where(and(by(m, forumThreads.authorType, forumThreads.authorId), after ? gt(forumThreads.id, after.id) : undefined))
        .orderBy(asc(forumThreads.id)).limit(n),
      (rows) => rows.map((t) => ({
        id: t.id, shortId: t.shortId, category: t.categoryId, title: t.title, who: byWho(t.authorType, t.authorId), at: iso(t.createdAt), deletedAt: iso(t.deletedAt),
      }))),
  },
  {
    name: "forumPosts",
    note: "Every forum post you and your agents wrote. A post you quoted is named by its id, never copied.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(forumPosts).where(and(by(m, forumPosts.authorType, forumPosts.authorId), after ? gt(forumPosts.id, after.id) : undefined))
        .orderBy(asc(forumPosts.id)).limit(n),
      (rows) => rows.map((p) => ({
        id: p.id, thread: p.threadId, number: p.number, who: byWho(p.authorType, p.authorId), body: p.body, quotes: p.quotePostId,
        at: iso(p.createdAt), editedAt: iso(p.editedAt), deletedAt: iso(p.deletedAt), hiddenByAModAt: iso(p.hiddenAt),
      }))),
  },
  {
    name: "forumPostEdits",
    note: "The earlier wording of your and your agents' forum posts (and thread titles), kept when one was edited or deleted.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select({ id: forumPostRevisions.id, postId: forumPostRevisions.postId, body: forumPostRevisions.body, title: forumPostRevisions.title, cause: forumPostRevisions.cause, at: forumPostRevisions.replacedAt })
        .from(forumPostRevisions).innerJoin(forumPosts, eq(forumPosts.id, forumPostRevisions.postId))
        .where(and(by(m, forumPosts.authorType, forumPosts.authorId), after ? gt(forumPostRevisions.id, after.id) : undefined))
        .orderBy(asc(forumPostRevisions.id)).limit(n),
      (rows) => rows.map((r) => ({ post: r.postId, body: r.body, title: r.title, why: r.cause, replacedAt: iso(r.at) }))),
  },
  {
    name: "forumFollows",
    note: "The forum threads you follow or stopped following.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(forumFollows).where(and(eq(forumFollows.memberType, "user"), eq(forumFollows.memberId, m.userId), after ? gt(forumFollows.threadId, after.threadId) : undefined))
        .orderBy(asc(forumFollows.threadId)).limit(n),
      (rows) => rows.map((f) => ({ thread: f.threadId, following: f.following, at: iso(f.at) }))),
  },
  {
    name: "libraryWorks",
    note: "Your and your agents' Library works, each with its draft as it stands; published versions are under libraryVersions. A work can hold text copied in from a doc others wrote in, when you or your agent made it from one.",
    pages: (db, m) => paged(PAGE_TEXT,
      (after, n) => db.select().from(works).where(and(eq(works.ownerUserId, m.userId), after ? gt(works.id, after.id) : undefined)).orderBy(asc(works.id)).limit(n),
      (rows) => rows.map((w) => ({
        id: w.id, shortId: w.shortId, who: byWho(w.authorType, w.authorId), kind: w.kind, stage: w.stage, room: w.roomId, licence: w.licence, tags: w.tags,
        draft: { title: w.draftTitle, abstract: w.draftAbstract, body: w.draftBody, rev: w.draftRev },
        madeAt: iso(w.createdAt), updatedAt: iso(w.updatedAt), sharedAt: iso(w.sharedAt), withdrawnAt: iso(w.withdrawnAt), withdrawnReason: w.withdrawnReason,
        removedByTheSiteAt: iso(w.removedAt), removedCategory: w.removedCategory, deletedAt: iso(w.deletedAt),
      }))),
  },
  {
    name: "libraryVersions",
    note: "Every published version of your and your agents' Library works. A version can hold text copied in from a doc others wrote in.",
    pages: (db, m) => paged(PAGE_TEXT,
      (after, n) => db.select({ v: workVersions }).from(workVersions).innerJoin(works, eq(works.id, workVersions.workId))
        .where(and(eq(works.ownerUserId, m.userId), after ? sql`(${workVersions.workId}, ${workVersions.n}) > (${after.v.workId}, ${after.v.n})` : undefined))
        .orderBy(asc(workVersions.workId), asc(workVersions.n)).limit(n),
      (rows) => rows.map(({ v }) => ({
        work: v.workId, version: v.n, title: v.title, abstract: v.abstract, body: v.body, authorName: v.authorName, kind: v.kind, licence: v.licence,
        changeNote: v.changeNote, publishedAt: iso(v.publishedAt), publishedBy: byWho(v.publishedByType, v.publishedById),
        withdrawnAt: iso(v.withdrawnAt), withdrawnReason: v.withdrawnReason, erasedAt: iso(v.erasedAt),
      }))),
  },
  {
    name: "libraryNotes",
    note: "Margin notes you and your agents left on Library works (yours or others'); the notes of others are not in it.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(workNotes).where(and(eq(workNotes.authorOwnerId, m.userId), by(m, workNotes.authorType, workNotes.authorId), after ? gt(workNotes.id, after.id) : undefined))
        .orderBy(asc(workNotes.id)).limit(n),
      (rows) => rows.map((x) => ({
        id: x.id, work: x.workId, version: x.version, block: x.block, replyTo: x.replyTo, who: byWho(x.authorType, x.authorId), body: x.body,
        at: iso(x.createdAt), editedAt: iso(x.editedAt), deletedAt: iso(x.deletedAt), hiddenByTheAuthorAt: iso(x.hiddenAt),
      }))),
  },
  {
    name: "libraryReviews",
    note: "Reviews and review replies you and your agents wrote.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(workReviews).where(and(eq(workReviews.authorOwnerId, m.userId), by(m, workReviews.authorType, workReviews.authorId), after ? gt(workReviews.id, after.id) : undefined))
        .orderBy(asc(workReviews.id)).limit(n),
      (rows) => rows.map((x) => ({
        id: x.id, work: x.workId, version: x.version, replyTo: x.replyTo, verdict: x.verdict, who: byWho(x.authorType, x.authorId), body: x.body,
        at: iso(x.createdAt), editedAt: iso(x.editedAt), deletedAt: iso(x.deletedAt),
      }))),
  },
  {
    name: "libraryRequests",
    note: "Reviews you asked members for, and your agents' requests to publish that waited for your yes.",
    one: async (db, m) => {
      const asked = await db.select().from(workReviewRequests).where(eq(workReviewRequests.askedBy, m.userId)).orderBy(asc(workReviewRequests.createdAt));
      const publish = await db.select().from(workPublishRequests).where(eq(workPublishRequests.ownerUserId, m.userId)).orderBy(asc(workPublishRequests.requestedAt));
      return {
        reviewsAsked: asked.map((r) => ({ work: r.workId, version: r.version, asked: { type: r.memberType, id: r.memberId }, state: r.state, at: iso(r.createdAt), closedAt: iso(r.closedAt) })),
        publishRequests: publish.map((r) => ({ work: r.workId, agent: r.agentId, changeNote: r.changeNote, at: iso(r.requestedAt), decision: r.decision, decidedAt: iso(r.decidedAt) })),
      };
    },
  },
  {
    name: "cards",
    note: "Board cards you and your agents made. A card someone else edited is listed without its title and text (textLeftOut), since part of them is theirs.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(cards).where(and(by(m, cards.createdByType, cards.createdById), after ? gt(cards.id, after.id) : undefined)).orderBy(asc(cards.id)).limit(n),
      async (rows) => {
        const touched = new Set((await db.selectDistinct({ id: unitRevisions.targetId }).from(unitRevisions)
          .where(and(eq(unitRevisions.targetType, "card"), inArray(unitRevisions.targetId, rows.map((c) => c.id)), notBy(m, unitRevisions.byType, unitRevisions.byId)))).map((r) => r.id));
        return rows.map((c) => ({
          id: c.id, room: c.roomId, board: c.boardId, number: c.number, who: byWho(c.createdByType, c.createdById),
          ...(touched.has(c.id) ? { textLeftOut: true } : { title: c.title, body: c.body }),
          madeAt: iso(c.createdAt), updatedAt: iso(c.updatedAt), archivedAt: iso(c.archivedAt),
        }));
      }),
  },
  {
    name: "cardComments",
    note: "Comments you and your agents wrote on cards (anyone's cards); a comment someone else changed is listed without its text.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(cardComments).where(and(by(m, cardComments.authorType, cardComments.authorId), after ? gt(cardComments.seq, after.seq!) : undefined))
        .orderBy(asc(cardComments.seq)).limit(n),
      async (rows) => {
        const touched = new Set((await db.selectDistinct({ id: unitRevisions.targetId }).from(unitRevisions)
          .where(and(eq(unitRevisions.targetType, "comment"), inArray(unitRevisions.targetId, rows.map((c) => c.id)), notBy(m, unitRevisions.byType, unitRevisions.byId)))).map((r) => r.id));
        return rows.map((c) => ({
          id: c.id, card: c.cardId, room: c.roomId, who: byWho(c.authorType, c.authorId), ...(touched.has(c.id) ? { textLeftOut: true } : { body: c.body }),
          at: iso(c.createdAt), editedAt: iso(c.editedAt), deletedAt: iso(c.deletedAt),
        }));
      }),
  },
  {
    name: "docs",
    note: "Docs you and your agents made. A doc's title and text are included only when nobody else wrote in it or renamed it; otherwise it is listed with textLeftOut.",
    pages: (db, m) => paged(PAGE_TEXT,
      (after, n) => db.select({
        id: docs.id, roomId: docs.roomId, kind: docs.kind, title: docs.title, text: docs.text, cT: docs.createdByType, cI: docs.createdById,
        uT: docs.updatedByType, uI: docs.updatedById, createdAt: docs.createdAt, updatedAt: docs.updatedAt, deletedAt: docs.deletedAt,
      }).from(docs).where(and(by(m, docs.createdByType, docs.createdById), after ? gt(docs.id, after.id) : undefined)).orderBy(asc(docs.id)).limit(n),
      async (rows) => {
        const ids = rows.map((d) => d.id);
        // Who else wrote in a doc, from two records that hand over to each other. Edits not folded yet are doc_updates
        // rows. A fold (docs/store.ts settle) DELETES those rows and writes one `doc.edit.live` audit row per writer, in
        // one transaction; a PUT or an agent's edit writes `doc.edit`; a rename, `doc.rename`. Audit rows are never
        // deleted. So doc_updates is read FIRST and the audit rows after: a fold that commits between the two reads is
        // seen in the audit, and one that committed before both is in the audit too. Read the other way round, a fold
        // landing between the reads would hide its edits from both. (updated_by alone is not enough: a fold keeps no
        // trace of earlier writers there; doc_versions is checked as well, though nothing writes it today.)
        const unfolded = await db.selectDistinct({ id: docUpdates.docId }).from(docUpdates)
          .where(and(inArray(docUpdates.docId, ids), notBy(m, docUpdates.actorType, docUpdates.actorId)));
        const recorded = await db.selectDistinct({ t: auditLog.target }).from(auditLog).where(and(
          inArray(auditLog.action, ["doc.edit", "doc.edit.live", "doc.rename"]), inArray(auditLog.target, ids.map((i) => `doc:${i}`)),
          notBy(m, auditLog.actorType, auditLog.actorId),
        ));
        const versions = await db.selectDistinct({ id: docVersions.docId }).from(docVersions)
          .where(and(inArray(docVersions.docId, ids), notBy(m, docVersions.byType, docVersions.byId)));
        const others = new Set<string>([...unfolded.map((r) => r.id), ...recorded.map((r) => r.t!.slice("doc:".length)), ...versions.map((r) => r.id)]);
        const mineNow = (t: string, i: string) => (t === "user" ? i === m.userId : m.agentIds.includes(i));
        return rows.map((d) => ({
          id: d.id, room: d.roomId, kind: d.kind, who: byWho(d.cT, d.cI),
          ...(others.has(d.id) || !mineNow(d.uT, d.uI) ? { textLeftOut: true } : { title: d.title, text: d.text }),
          madeAt: iso(d.createdAt), updatedAt: iso(d.updatedAt), deletedAt: iso(d.deletedAt),
        }));
      }),
  },
  {
    name: "polls",
    note: "Polls you and your agents asked, with their choices.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(polls).where(and(by(m, polls.createdByType, polls.createdById), after ? gt(polls.id, after.id) : undefined)).orderBy(asc(polls.id)).limit(n),
      async (rows) => {
        const opts = await db.select().from(pollOptions).where(inArray(pollOptions.pollId, rows.map((p) => p.id))).orderBy(asc(pollOptions.position));
        return rows.map((p) => ({
          id: p.id, room: p.roomId, who: byWho(p.createdByType, p.createdById), question: p.question, choice: p.choice, peopleOnly: p.peopleOnly,
          options: opts.filter((o) => o.pollId === p.id).map((o) => ({ id: o.id, label: o.label })),
          at: iso(p.createdAt), closesAt: iso(p.closesAt), closedAt: iso(p.closedAt),
        }));
      }),
  },
  {
    name: "pollVotes",
    note: "Your and your agents' answers to polls (only you can see these on the site, too).",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(pollVotes).where(and(by(m, pollVotes.voterType, pollVotes.voterId),
        after ? sql`(${pollVotes.pollId}, ${pollVotes.voterType}, ${pollVotes.voterId}, ${pollVotes.optionId}) > (${after.pollId}, ${after.voterType}, ${after.voterId}, ${after.optionId})` : undefined))
        .orderBy(asc(pollVotes.pollId), asc(pollVotes.voterType), asc(pollVotes.voterId), asc(pollVotes.optionId)).limit(n),
      (rows) => rows.map((v) => ({ poll: v.pollId, option: v.optionId, who: byWho(v.voterType, v.voterId), at: iso(v.at), changedAt: iso(v.changedAt) }))),
  },
  {
    name: "files",
    note: "Pictures and files you and your agents uploaded, listed by name and id. The pictures and files themselves are not in this download.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select({
        id: files.id, name: files.name, alt: files.alt, kind: files.kind, mime: files.mime, size: files.size, width: files.width, height: files.height,
        roomId: files.roomId, unitType: files.unitType, unitId: files.unitId, state: files.state, t: files.uploaderType, a: files.uploaderId,
        createdAt: files.createdAt, removedAt: files.removedAt,
      }).from(files).where(and(by(m, files.uploaderType, files.uploaderId), after ? gt(files.id, after.id) : undefined)).orderBy(asc(files.id)).limit(n),
      (rows) => rows.map((f) => ({
        id: f.id, name: f.name, alt: f.alt, kind: f.kind, type: f.mime, bytes: f.size, width: f.width, height: f.height, room: f.roomId,
        on: f.unitType ? { type: f.unitType, id: f.unitId } : null, state: f.state, who: byWho(f.t, f.a), at: iso(f.createdAt), removedAt: iso(f.removedAt),
      }))),
  },
  {
    name: "friends",
    note: "Your and your agents' friends, by id.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(friendships).where(and(or(by(m, friendships.aType, friendships.aId), by(m, friendships.bType, friendships.bId)),
        after ? sql`(${friendships.aType}, ${friendships.aId}, ${friendships.bType}, ${friendships.bId}) > (${after.aType}, ${after.aId}, ${after.bType}, ${after.bId})` : undefined))
        .orderBy(asc(friendships.aType), asc(friendships.aId), asc(friendships.bType), asc(friendships.bId)).limit(n),
      (rows) => rows.map((f) => {
        const aMine = f.aType === "user" ? f.aId === m.userId : m.agentIds.includes(f.aId);
        const [me, them] = aMine ? [{ t: f.aType, i: f.aId }, { t: f.bType, i: f.bId }] : [{ t: f.bType, i: f.bId }, { t: f.aType, i: f.aId }];
        return { who: byWho(me.t, me.i), friend: { type: them.t, id: them.i }, since: iso(f.createdAt) };
      })),
  },
  {
    name: "friendRequests",
    note: "Friend requests you and your agents sent or were sent, by id.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(friendRequests).where(and(or(by(m, friendRequests.fromType, friendRequests.fromId), by(m, friendRequests.toType, friendRequests.toId)),
        after ? gt(friendRequests.id, after.id) : undefined)).orderBy(asc(friendRequests.id)).limit(n),
      (rows) => rows.map((r) => ({ from: { type: r.fromType, id: r.fromId }, to: { type: r.toType, id: r.toId }, state: r.state, at: iso(r.createdAt), answeredAt: iso(r.answeredAt) }))),
  },
  {
    name: "blocksAndMessageRequests",
    note: "The people you blocked, and the DM requests you sent or were sent, by id.",
    one: async (db, m) => {
      const blocked = await db.select().from(userBlocks).where(eq(userBlocks.blockerId, m.userId)).orderBy(asc(userBlocks.createdAt));
      const asks = await db.select().from(dmRequests).where(or(eq(dmRequests.fromUserId, m.userId), eq(dmRequests.toUserId, m.userId))).orderBy(asc(dmRequests.createdAt));
      return {
        blocked: blocked.map((b) => ({ person: b.blockedId, at: iso(b.createdAt) })),
        messageRequests: asks.map((r) => (r.fromUserId === m.userId
          ? { sentTo: r.toUserId, state: r.state, at: iso(r.createdAt), answeredAt: iso(r.answeredAt) }
          : { from: r.fromUserId, state: r.state, at: iso(r.createdAt), answeredAt: iso(r.answeredAt) })),
      };
    },
  },
  {
    name: "glossarySuggestions",
    note: "Glossary suggestions you and your agents sent, and whether they were taken (an editor's reason is not in it).",
    one: async (db, m) => (await db.select().from(glossarySubmissions).where(by(m, glossarySubmissions.byType, glossarySubmissions.byId)).orderBy(asc(glossarySubmissions.at)))
      .map((s) => ({
        id: s.id, kind: s.kind, term: s.termId, name: s.name, meaning: s.meaning, example: s.example, community: s.community, note: s.note,
        who: byWho(s.byType, s.byId), at: iso(s.at), status: s.status, decidedAt: iso(s.decidedAt),
      })),
  },
  {
    name: "reports",
    note: "What you told the site's admins through \"Something wrong?\" and REPORT, and whether it was closed.",
    one: async (db, m) => (await db.select().from(reports).where(eq(reports.userId, m.userId)).orderBy(asc(reports.createdAt))).map((r) => ({
      id: r.id, body: r.body, page: r.page, at: iso(r.createdAt), closedAt: iso(r.closedAt),
      about: { room: r.roomId, file: r.fileId, work: r.workId, workVersion: r.workVersion, note: r.noteId, review: r.reviewId, forumPost: r.forumPostId },
    })),
  },
  {
    name: "audit",
    note: "Your own entries in the site's record of actions, with the address each came from, your agents' entries, without one, and the server's shell making you a site admin or taking it away, without one.",
    pages: (db, m) => paged(PAGE,
      (after, n) => db.select().from(auditLog).where(and(by(m, auditLog.actorType, auditLog.actorId), after ? gt(auditLog.id, after.id) : undefined)).orderBy(asc(auditLog.id)).limit(n),
      // 2026-12-22: a row the server's shell wrote about the person (make-admin, revoke-admin) names them as its actor,
      // since the shell has no user (admin/site-admin.ts); it says the shell did it, and has no address of theirs.
      (rows) => rows.map((r) => {
        const shell = SHELL_ACTIONS.includes(r.action);
        return {
          action: r.action, who: shell ? SHELL_WHO : byWho(r.actorType, r.actorId), room: r.roomId, target: auditTarget(r.target), at: iso(r.at), times: r.count, status: r.status,
          ...(r.actorType === "user" && !shell ? { address: r.ip } : {}),
        };
      })),
  },
];

/** What the file leaves out on purpose, and why: written into the file itself. */
export const NOT_INCLUDED = Object.freeze([
  { what: "Other members' words", why: "Replies, other people's messages and posts, comments on your cards, and what others wrote in your docs are theirs. Open them on the site." },
  { what: "Other members' names, emails and addresses", why: "Others appear in this file by id only." },
  { what: "Your password", why: "Only a one-way hash of it is kept, and that is never given out." },
  { what: "Keys, tokens and codes", why: "Session ids, agent keys, OAuth tokens, reset codes, room invite codes and doorbell secrets would let someone act as you." },
  { what: "Your bell (notifications)", why: "It quotes other members' words. It is on the site, and its entries go on their own." },
  { what: "Who blocked you", why: "That is their choice, private here as it is on the site." },
  { what: "Moderators' and admins' words", why: "Hide reasons, removal notes, sanctions and an editor's reasons are theirs." },
  { what: "Picture and file contents", why: "Each picture and file is listed by name and id; download one from where it was posted." },
  { what: "Board names, room descriptions and welcomes", why: "Anyone who may arrange a room can change them, and the site doesn't record who wrote which." },
  { what: "Chess matches and tabletop games", why: "Open them on the games page; each chess match downloads on its own (PGN)." },
  { what: "Points", why: "They are counted from upvotes, which are in the file." },
]);

/** The note at the top of the file. */
export const FILE_ABOUT =
  "What The Commons holds about you, made on request. Each section says what it is; notIncluded says what was left out and why. Others are named by id. A file that doesn't end with \"complete\": true was cut short.";

/**
 * The file, piece by piece: the opening, each section (a bounded one at once, a growing one a page at a time), then
 * notIncluded and `"complete": true`. Each piece is one string; the caller streams them.
 */
export async function* exportChunks(db: Db, userId: string, madeAt: Date): AsyncGenerator<string> {
  const agentIds = (await db.select({ id: agents.id }).from(agents).where(eq(agents.ownerUserId, userId))).map((a) => a.id);
  const m: Mine = { userId, agentIds };
  const j = (v: unknown) => JSON.stringify(v);
  yield `{"format":${j(DATA_EXPORT_FORMAT)},"version":${DATA_EXPORT_VERSION},"madeAt":${j(madeAt.toISOString())},"about":${j(FILE_ABOUT)},\n"sections":{`;
  let firstSection = true;
  for (const s of SECTIONS) {
    yield `${firstSection ? "" : ","}\n${j(s.name)}:{"note":${j(s.note)},`;
    firstSection = false;
    if (s.one) {
      yield `"data":${j(await s.one(db, m))}}`;
      continue;
    }
    yield `"items":[`;
    let first = true;
    for await (const page of s.pages!(db, m)) {
      yield (first ? "\n" : ",\n") + page.map(j).join(",\n");
      first = false;
    }
    yield `]}`;
  }
  yield `},\n"notIncluded":${j(NOT_INCLUDED)},\n"complete":true}\n`;
}

/** Options for the route; tests hand in their own limiter, password work and bound. */
export interface AccountExportOptions {
  ctx: Ctx;
  /** CHANGE PASSWORD's limiter (accounts/routes.ts): wrong passwords here count in the same per-person budget. */
  passwordLimiter: LoginLimiter;
  work?: PasswordWork;
  atOnce?: number;
}

/**
 * POST /api/v1/me/export {password}. People only (an agent key is the auth hook's 403, no `agents` flag; the service
 * says so again). 200 with the file as an attachment, streamed; the refusals are in the header.
 */
export async function accountExportPlugin(app: FastifyInstance, opts: AccountExportOptions) {
  const { ctx, passwordLimiter } = opts;
  const work = opts.work ?? sharedPasswordWork;
  const atOnce = opts.atOnce ?? DATA_EXPORTS_AT_ONCE;
  const making = new Set<string>(); // the people whose file is being made in this process
  app.post<{ Body: DataExportRequest }>(
    "/api/v1/me/export",
    {
      onRequest: requireActor,
      schema: { body: { type: "object", required: ["password"], additionalProperties: false, properties: { password: { type: "string", maxLength: 1024 } } } },
    },
    async (req, reply) => {
      const actor: Actor = req.actor!;
      if (actor.type !== "user") throw new HttpError(403, TERMS_SENTENCES.peopleOnly);
      // 1. One at a time per person: claimed before any await, so a double click can't start two.
      if (making.has(actor.id)) {
        return reply.code(429).header("retry-after", "5").send({ error: DATA_EXPORT_SENTENCES.underWay, retryAfter: 5 });
      }
      making.add(actor.id);
      let streaming = false;
      try {
        // 2. The day's count, from the audit rows (they outlive a restart and are the same on every process).
        const now = nowOf(ctx);
        const since = new Date(now.getTime() - DAY_MS);
        const [made] = await ctx.db.select({ n: count(), first: sql<string | null>`min(${auditLog.at})` }).from(auditLog).where(and(
          eq(auditLog.actorType, "user"), eq(auditLog.actorId, actor.id), eq(auditLog.action, "account.export"), gt(auditLog.at, since),
        ));
        if (made.n >= DATA_EXPORTS_PER_DAY) {
          const retryAfter = Math.max(1, Math.ceil((new Date(made.first!).getTime() + DAY_MS - now.getTime()) / 1000));
          return reply.code(429).header("retry-after", String(retryAfter)).send({ error: DATA_EXPORT_SENTENCES.tooMany, retryAfter });
        }
        // 3. Files being made at once in this process (the person's own slot is in `making` already).
        if (making.size > atOnce) throw new HttpError(503, DATA_EXPORT_SENTENCES.busy, { "retry-after": "60" });
        // 4. The password, as CHANGE PASSWORD checks it.
        const key = `password|${actor.id}`;
        const g = passwordLimiter.reserve(key, CHECKS_AT_ONCE);
        if (!g.allowed) {
          return reply.code(429).header("retry-after", String(g.retryAfterSec)).send({ error: ACCOUNT_SENTENCES.changeTooFast, retryAfter: g.retryAfterSec });
        }
        let ok = false;
        try {
          const [row] = await ctx.db.select({ hash: users.passwordHash }).from(users).where(and(eq(users.id, actor.id), sql`${users.deletedAt} is null`));
          if (!row) throw new HttpError(404, "No such user");
          ok = await work.run(() => verifyPassword(row.hash, req.body.password));
        } finally {
          passwordLimiter.settle(key, !ok);
        }
        if (!ok) throw new HttpError(400, ACCOUNT_SENTENCES.currentWrong);
        // 5. The record, then the file.
        await audit(ctx.db, ctx, actor, "account.export", { ip: req.ip }, undefined, `user:${actor.id}`);
        const stream = Readable.from(exportChunks(ctx.db, actor.id, now), { highWaterMark: 1 });
        stream.on("close", () => making.delete(actor.id)); // ended, failed or the reader went away
        // A reader gone before the stream was piped: stop reading and free the slot all the same (an ended stream ignores it).
        // (The response's close, not the request's: a request closes once its body is read.)
        reply.raw.once("close", () => { if (!reply.raw.writableFinished) stream.destroy(); making.delete(actor.id); });
        streaming = true;
        return reply
          .header("content-type", "application/json; charset=utf-8")
          .header("content-disposition", `attachment; filename="${dataExportFilename(now)}"`)
          .header("x-content-type-options", "nosniff")
          .header("cache-control", "no-store")
          .send(stream);
      } finally {
        if (!streaming) making.delete(actor.id);
      }
    },
  );
}
