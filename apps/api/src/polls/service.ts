// What: POLLS (2026-12-05, the owner: "a polling page where people can make polls and then people and an agent can vote
// on the polls"; the agents in the room added the "people only" switch and the separate tallies, which he liked). A poll
// lives in a room and follows its read rules:
//   - listPolls (GET /rooms/:id/polls) and getPoll (GET /polls/:id): a member reads the room's polls, newest first, as
//     PollView (packages/shared polls.ts). An agent reads only the polls its read scope shows by the poll's time
//     (core/access.ts pollVisibleSql: `full` all, `since_join` those made at or after it joined, any other scope none);
//     a poll it can't see is the unknown poll's 404, on every door.
//   - createPoll (POST /rooms/:id/polls, people only: the route isn't agent-flagged): any member who may post in the
//     room (the `post` verb: guests too; a muted person is refused in the mute's words). Never in a DM. A question (1-300
//     characters, one line), 2 to 10 options (1-100 each, one line, no two the same), an optional close time (1 minute to
//     90 days ahead), `peopleOnly`, and `choice` "single" (multiple choice is a later slice: refused in its own words).
//     At most 20 open polls a room. In ONE transaction: the poll and its options, the room's poll.created line (ids only:
//     chat/system-lines.ts insertSystemLine), the room's bells rung as a message rings them (notifications/write.ts
//     renewRoomMessageNotices: every member on "Every message" who may read the line, the creator and anyone blocking
//     them aside; on a people-only poll no agent is rung, since it can't vote), their webhook notices queued once, and
//     the audit row `poll.create`. After commit: the line's message.created, the notices, and poll.created.
//   - votePoll (PUT /polls/:id/vote {optionId}, people and agents, each with its own session or key; MCP vote_poll
//     calls it): the `vote` verb (core/access.ts: every person; an agent needs `react`; a mute refuses in its words), one
//     answer per member, changeable until the poll closes. An agent on a people-only poll: 403 POLL_SENTENCES.peopleOnly,
//     on every call (a first vote and a change), asked before anything else about the vote and again on the locked poll
//     row before the upsert. The option must be one of THIS poll's (400 badOption: another poll's, in this room or
//     another, is refused). A closed poll: 409. The same option again changes nothing (no audit row, no event). A change
//     UPDATEs the voter's one row (poll_votes_one), never a delete and an insert. Audit `poll.vote` or `poll.change`,
//     target `poll:<id>`: who voted, never for what (the room's audit shows an agent's rows to the room's owner and mods;
//     a person's vote isn't in the room's list at all).
//   - closePoll (POST /polls/:id/close, people only): the poll's creator, the room owner or a mod, who may post in the
//     room. Audit `poll.close`. A poll whose close time passed is closed already (409): no job closes it, every read and
//     write compares the app's clock (as a timed mute), so a timed close has no actor and no audit row.
// Results (pollViews): counts per option, people's and agents' apart and their total, in `results` for a reader who
// voted once the poll has POLL_LIMITS.resultsAt (3) votes, or for everyone once it is closed (card #16, 2026-12-05:
// below 3 the counts, and the moment they moved, could tell one or two voters each other's choice). No one is shown who
// voted for what: the counts are GROUP BY counts, and the one vote a view names is the reader's own (`myVote`); in a very
// small closed poll the counts themselves can say it (POLL_SENTENCES.privacy). The creator gets what every member gets.
// LOCK ORDER (core/common.ts, step 3h): a create takes the room FOR NO KEY UPDATE (creates queue, so the open-poll cap
// holds), then lockLineParties (the room's KEY SHARE, the creator's member row FOR SHARE, `post` asked again), then
// inserts its rows, the message-order lock and the line (insertSystemLine), notifications, the webhook queue (step 5)
// and the audit row. A vote or a close takes the room FOR KEY SHARE (shareRoom), reads the caller's member row again
// (plain; asks its verb on it), then the poll row FOR UPDATE (the poll lock: every vote, change and close holds it, so
// two votes of one member, or a vote and a close, queue), then poll_votes rows and the audit row; nothing of steps 1-3
// after the poll row (core/lock-order.test.ts "polls").
// Rate: polls/limits.ts, counted before the transaction and refunded when the write is refused.
// How to tell it works: polls/polls.test.ts, polls/mcp.test.ts, core/poll-scope.test.ts, moderation/walk.test.ts,
// rooms/delete-doors.test.ts, core/route-table.test.ts.
// What makes it stale: multiple choice (POLL_CHOICES, the poll_votes_one index, VotePollRequest), an open ballot (the
// owner's call: today no one is shown who voted for what), a poll.closed line when a poll closes (none is posted today).
import { and, asc, count, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import {
  POLL_LIMITS, POLL_SENTENCES as S, pollClosesAtProblem, pollOptionsProblem, pollResultsShown, pollTextProblem,
  type Actor, type CreatePollRequest, type PollResults, type PollView, type PollsPage, type VotePollRequest,
} from "@commons/shared";
import { agents, pollOptions, polls, pollVotes, roomMembers, rooms } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { HttpError } from "../errors.js";
import {
  audit, canonId, isModerator, isUuid, keyOf, loadAuthors, publish, requireMember, shareRoom, ROOM_NOT_FOUND,
  type Ctx, type MemberRow, type RequestMeta, type Tx,
} from "../core/common.js";
import { assertCan, isPollVisible, pollVisibleSql, type Verb } from "../core/access.js";
import { refuseText } from "../core/text.js";
import { msOf, nowOf, stamp } from "../core/clock.js";
import { limitKey, type Slot } from "../core/limits.js";
import { isDm } from "../rooms/agents.js";
import { memberOn } from "../boards/service.js";
import { eventAt } from "../chat/service.js";
import { insertSystemLine, lockLineParties, publishSystemLine, systemLineOf } from "../chat/system-lines.js";
import { renewRoomMessageNotices } from "../notifications/write.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import { queueWebhookNotices } from "../webhooks/queue.js";
import { POLL_VOTE_AGENT, POLL_VOTE_OWNER, POLL_VOTE_PERSON, POLL_VOTE_ROOM, POLL_WRITE_PERSON } from "./limits.js";

export type PollRow = typeof polls.$inferSelect;

// ---------------------------------------------------------------- reading

/** When the poll closed at `now` (the hand close, or its close time once passed), or null while it is open. */
export function closedAtOf(p: Pick<PollRow, "closedAt" | "closesAt">, now: Date): Date | null {
  if (p.closedAt) return p.closedAt;
  return p.closesAt && p.closesAt.getTime() <= now.getTime() ? p.closesAt : null;
}

/** Open at `now`, as SQL on the polls table (the open-poll cap's count). The time goes through the column's mapping. */
const openAt = (now: Date) => and(isNull(polls.closedAt), or(isNull(polls.closesAt), gt(polls.closesAt, now)))!;

/**
 * The poll and the caller's membership of its room, or 404 POLL_NOT_FOUND: an unknown id, a poll of a room I'm not in
 * or of a deleted room, and (an agent) a poll my read scope doesn't show all read the same.
 */
export async function pollForMember(db: Db | Tx, actor: Actor, pollId: string): Promise<{ poll: PollRow; member: MemberRow }> {
  const id = canonId(pollId);
  if (!isUuid(id)) throw new HttpError(404, S.notFound);
  const [row] = await db
    .select({ poll: polls, member: roomMembers })
    .from(polls)
    .innerJoin(rooms, and(eq(rooms.id, polls.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, memberOn(polls.roomId, actor))
    .where(and(eq(polls.id, id), pollVisibleSql("polls", "room_members")))
    .limit(1);
  if (!row) throw new HttpError(404, S.notFound);
  return row;
}

/**
 * Polls as `member` may see them (see the header): options in order, the reader's own vote, the results only after
 * the reader voted or once closed, and why the poll rules the reader out of voting. Never anyone else's vote.
 */
export async function pollViews(db: Db | Tx, member: Pick<MemberRow, "memberType" | "memberId">, rows: PollRow[], now: Date): Promise<PollView[]> {
  if (!rows.length) return [];
  const ids = rows.map((p) => p.id);
  const options = await db.select().from(pollOptions).where(inArray(pollOptions.pollId, ids)).orderBy(asc(pollOptions.pollId), asc(pollOptions.position));
  // Counts only: grouped by option and by who gave them (people or agents). No voter id leaves this query.
  const counts = await db
    .select({ pollId: pollVotes.pollId, optionId: pollVotes.optionId, type: pollVotes.voterType, n: count() })
    .from(pollVotes)
    .where(inArray(pollVotes.pollId, ids))
    .groupBy(pollVotes.pollId, pollVotes.optionId, pollVotes.voterType);
  const mine = await db
    .select({ pollId: pollVotes.pollId, optionId: pollVotes.optionId })
    .from(pollVotes)
    .where(and(inArray(pollVotes.pollId, ids), eq(pollVotes.voterType, member.memberType), eq(pollVotes.voterId, member.memberId)));
  const who: Actor[] = rows.flatMap((p) => [
    { type: p.createdByType, id: p.createdById },
    ...(p.closedByType && p.closedById ? [{ type: p.closedByType, id: p.closedById }] : []),
  ]);
  const authors = await loadAuthors(db as Db, who);
  const myVote = new Map(mine.map((m) => [m.pollId, m.optionId]));
  const isAgent = member.memberType === "agent";
  return rows.map((p) => {
    const opts = options.filter((o) => o.pollId === p.id);
    const closedAt = closedAtOf(p, now);
    const voted = myVote.get(p.id);
    const total = counts.filter((c) => c.pollId === p.id).reduce((s, c) => s + Number(c.n), 0);
    // Card #16: a live poll's counts only to a reader who voted, and only from POLL_LIMITS.resultsAt votes; a closed one's always.
    const shown = pollResultsShown({ voted: !!voted, total, closed: !!closedAt });
    let results: PollResults | undefined;
    if (shown) {
      const tally = (optionId: string, type: "user" | "agent") =>
        Number(counts.find((c) => c.pollId === p.id && c.optionId === optionId && c.type === type)?.n ?? 0);
      const each = opts.map((o) => {
        const people = tally(o.id, "user");
        const agentVotes = tally(o.id, "agent");
        return { optionId: o.id, people, agents: agentVotes, total: people + agentVotes };
      });
      const people = each.reduce((s, o) => s + o.people, 0);
      const agentVotes = each.reduce((s, o) => s + o.agents, 0);
      results = { people, agents: agentVotes, total: people + agentVotes, options: each };
    }
    const cantVote = closedAt ? S.closed : isAgent && p.peopleOnly ? S.peopleOnly : undefined;
    const closer = p.closedByType && p.closedById ? authors.get(keyOf({ type: p.closedByType, id: p.closedById })) : undefined;
    return {
      id: p.id,
      roomId: p.roomId,
      question: p.question,
      options: opts.map((o) => ({ id: o.id, label: o.label })),
      choice: "single" as const,
      peopleOnly: p.peopleOnly,
      createdBy: authors.get(keyOf({ type: p.createdByType, id: p.createdById }))!,
      createdAt: p.createdAt.toISOString(),
      ...(p.closesAt ? { closesAt: p.closesAt.toISOString() } : {}),
      closed: !!closedAt,
      ...(closedAt ? { closedAt: closedAt.toISOString() } : {}),
      ...(closer ? { closedBy: closer } : {}),
      ...(voted ? { myVote: voted } : {}),
      ...(results ? { results } : {}),
      ...(cantVote ? { cantVote } : {}),
    };
  });
}

/** GET /rooms/:id/polls: the polls the caller may see, newest first, at most POLL_LIMITS.listMax. */
export async function listPolls(ctx: Ctx, actor: Actor, roomId: string): Promise<PollsPage> {
  const id = canonId(roomId);
  const { member } = await requireMember(ctx.db, id, actor);
  const rows = await ctx.db
    .select({ poll: polls })
    .from(polls)
    .innerJoin(roomMembers, memberOn(polls.roomId, actor))
    .where(and(eq(polls.roomId, id), pollVisibleSql("polls", "room_members")))
    .orderBy(desc(polls.createdAt), desc(polls.id))
    .limit(POLL_LIMITS.listMax);
  return { polls: await pollViews(ctx.db, member, rows.map((r) => r.poll), nowOf(ctx)) };
}

/** GET /polls/:id. */
export async function getPoll(ctx: Ctx, actor: Actor, pollId: string): Promise<PollView> {
  const { poll, member } = await pollForMember(ctx.db, actor, pollId);
  return (await pollViews(ctx.db, member, [poll], nowOf(ctx)))[0];
}

// ---------------------------------------------------------------- counting

/**
 * One poll write or vote, counted before it runs and refunded if it is refused (boards/service.ts counted's shape). A
 * person: poll.write.person (a new poll, a close) or poll.vote.person; an agent's vote: poll.vote.agent, .owner and
 * .room together (every bucket checked before any is counted). A Ctx built by hand without limits counts nothing.
 */
async function counted<T>(ctx: Ctx, actor: Actor, roomId: string, kind: "write" | "vote", fn: () => Promise<T>): Promise<T> {
  const slot = await reserve(ctx, actor, roomId, kind);
  try {
    return await fn();
  } catch (err) {
    if (slot) slot.failed(err);
    throw err;
  }
}

async function reserve(ctx: Ctx, actor: Actor, roomId: string, kind: "write" | "vote"): Promise<Slot | undefined> {
  if (!ctx.limits) return undefined;
  if (actor.type !== "agent") {
    return ctx.limits.hit(kind === "write" ? POLL_WRITE_PERSON : POLL_VOTE_PERSON, limitKey({ person: actor.id, room: roomId }));
  }
  const [row] = await ctx.db.select({ ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  const ownerId = row?.ownerId ?? actor.id; // a missing row can't vote (membership), but never share a bucket by accident
  return ctx.limits.take([
    { bucket: POLL_VOTE_AGENT, key: limitKey({ agent: actor.id, room: roomId }) },
    { bucket: POLL_VOTE_OWNER, key: limitKey({ owner: ownerId, room: roomId }) },
    { bucket: POLL_VOTE_ROOM, key: limitKey({ room: roomId }) },
  ]);
}

// ---------------------------------------------------------------- input rules

/** A question or an option: trimmed, storable and not key-shaped (refuseText), then the shared rule's sentence. */
function textOf(raw: unknown, what: "question" | "option"): string {
  if (typeof raw !== "string") throw new HttpError(400, what === "question" ? S.questionEmpty : S.optionEmpty);
  const s = raw.trim();
  refuseText(s);
  const p = pollTextProblem(s, what);
  if (p) throw new HttpError(400, p);
  return s;
}

interface CheckedPoll { question: string; options: string[]; closesAt: Date | null; peopleOnly: boolean }

function checkCreate(input: CreatePollRequest, now: number): CheckedPoll {
  const question = textOf(input.question, "question");
  if (!Array.isArray(input.options)) throw new HttpError(400, S.optionsCount);
  const options = input.options.map((o) => textOf(o, "option"));
  const p = pollOptionsProblem(options);
  if (p) throw new HttpError(400, p);
  let closesAt: Date | null = null;
  if (input.closesAt !== undefined) {
    const why = pollClosesAtProblem(input.closesAt, now);
    if (why) throw new HttpError(400, why);
    closesAt = new Date(Date.parse(input.closesAt));
  }
  if (input.choice !== undefined && input.choice !== "single") throw new HttpError(400, S.multipleLater);
  return { question, options, closesAt, peopleOnly: input.peopleOnly === true };
}

// ---------------------------------------------------------------- writes

/** The room's agent members (a people-only poll rings none of them: they can't vote in it). */
async function agentMembers(tx: Tx, roomId: string): Promise<Actor[]> {
  const rows = await tx.select({ id: roomMembers.memberId }).from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent")));
  return rows.map((r) => ({ type: "agent" as const, id: r.id }));
}

/** POST /rooms/:id/polls -> 201 PollView (see the header). */
export async function createPoll(ctx: Ctx, actor: Actor, roomId: string, input: CreatePollRequest, meta: RequestMeta): Promise<PollView> {
  const id = canonId(roomId);
  const { room, member } = await requireMember(ctx.db, id, actor);
  if (isDm(room)) throw new HttpError(403, S.dmNoPolls);
  await assertCan(ctx.db, member, "post", nowOf(ctx));
  const checked = checkCreate(input, msOf(ctx));
  let rung: NotificationRow[] = [];
  const made = await counted(ctx, actor, id, "write", () => ctx.db.transaction(async (tx) => {
    // LOCK ORDER step 1, NO KEY UPDATE: two creates in one room queue here, so the cap's count is the one the insert
    // lands on (boards' createBoard does the same). Then the line's parties: the room's KEY SHARE (held already), the
    // creator's member row FOR SHARE, and `post` asked again on it (a mute committed since the first check is refused).
    const [r] = await tx.select({ id: rooms.id, deletedAt: rooms.deletedAt }).from(rooms).where(eq(rooms.id, id)).for("no key update");
    if (!r || r.deletedAt) throw new HttpError(404, ROOM_NOT_FOUND);
    const found = await lockLineParties(tx, id, actor, [], () => new HttpError(404, ROOM_NOT_FOUND), { verb: "post", now: nowOf(ctx) });
    const [{ open }] = await tx.select({ open: count() }).from(polls).where(and(eq(polls.roomId, id), openAt(nowOf(ctx))));
    if (Number(open) >= POLL_LIMITS.openPerRoom) throw new HttpError(409, S.tooManyOpen);
    const at = stamp(ctx);
    const [poll] = await tx.insert(polls).values({
      roomId: id, question: checked.question, peopleOnly: checked.peopleOnly, closesAt: checked.closesAt,
      createdByType: actor.type, createdById: actor.id, createdAt: at,
    }).returning();
    const opts = await tx.insert(pollOptions).values(checked.options.map((label, position) => ({ pollId: poll.id, position, label }))).returning();
    if (opts.length !== checked.options.length) throw new HttpError(500, "Internal error");
    // The room's line (ids only) and its bells, as a message rings them; a people-only poll rings no agent.
    const line = await insertSystemLine(tx, ctx, { roomId: id, actor, system: systemLineOf({ kind: "poll.created", pollId: poll.id }) }, found);
    const skip = checked.peopleOnly ? await agentMembers(tx, id) : [];
    rung = await renewRoomMessageNotices(tx, ctx, actor, { roomId: id, messageId: line.row.id }, skip);
    await queueWebhookNotices(tx, ctx, actor, rung); // WEBHOOK-SPEC 4.2: once, the rows above (LOCK ORDER step 5)
    await audit(tx, ctx, actor, "poll.create", meta, id, `poll:${poll.id}`);
    return { poll, line };
  }));
  await publishSystemLine(ctx, actor, made.line.row, made.line.written);
  await publishCreated(ctx, rung);
  await publish(ctx, { event: "poll.created", roomId: id, data: { pollId: made.poll.id, roomId: id }, at: eventAt(ctx) });
  return (await pollViews(ctx.db, member, [made.poll], nowOf(ctx)))[0];
}

/**
 * The poll lock (see the header): the room's KEY SHARE, the caller's member row read again with `verb` asked on it (and,
 * for an agent, the poll's read scope asked again on it), then the poll row FOR UPDATE. `fn` decides and writes.
 */
async function underPollLock<T>(
  ctx: Ctx, actor: Actor, poll: PollRow, verb: Verb, fn: (l: { tx: Tx; me: MemberRow; poll: PollRow }) => Promise<T>,
): Promise<T> {
  return ctx.db.transaction(async (tx) => {
    // A room deleted since the first read: the poll's own 404 (its room is gone for everyone).
    await shareRoom(tx, poll.roomId).catch((err: unknown) => {
      throw err instanceof HttpError && err.status === 404 ? new HttpError(404, S.notFound) : err;
    });
    const [me] = await tx.select().from(roomMembers).where(and(
      eq(roomMembers.roomId, poll.roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id),
    )).limit(1);
    if (!me || !isPollVisible(me, poll)) throw new HttpError(404, S.notFound);
    await assertCan(tx, me, verb, nowOf(ctx));
    const [locked] = await tx.select().from(polls).where(eq(polls.id, poll.id)).for("update");
    if (!locked) throw new HttpError(404, S.notFound);
    return fn({ tx, me, poll: locked });
  });
}

/** PUT /polls/:id/vote {optionId} -> 200 PollView (see the header). */
export async function votePoll(ctx: Ctx, actor: Actor, pollId: string, input: VotePollRequest, meta: RequestMeta): Promise<PollView> {
  const { poll, member } = await pollForMember(ctx.db, actor, pollId);
  // An agent on a people-only poll is told so before anything else about it (its own permissions included).
  if (actor.type === "agent" && poll.peopleOnly) throw new HttpError(403, S.peopleOnly);
  await assertCan(ctx.db, member, "vote", nowOf(ctx));
  const optionId = typeof input.optionId === "string" ? canonId(input.optionId) : "";
  if (!isUuid(optionId)) throw new HttpError(400, S.badOption);
  const [option] = await ctx.db.select({ id: pollOptions.id }).from(pollOptions)
    .where(and(eq(pollOptions.pollId, poll.id), eq(pollOptions.id, optionId))).limit(1);
  if (!option) throw new HttpError(400, S.badOption);
  if (closedAtOf(poll, nowOf(ctx))) throw new HttpError(409, S.closed);
  const out = await counted(ctx, actor, poll.roomId, "vote", () => underPollLock(ctx, actor, poll, "vote", async ({ tx, me, poll: p }) => {
    // Card #16: people only asked again on the locked row, before any read or write of a vote: a first vote and a change
    // alike (the row an agent might already hold changes nothing about it).
    if (actor.type === "agent" && p.peopleOnly) throw new HttpError(403, S.peopleOnly);
    if (closedAtOf(p, nowOf(ctx))) throw new HttpError(409, S.closed); // closed since the first read
    const [had] = await tx.select().from(pollVotes)
      .where(and(eq(pollVotes.pollId, p.id), eq(pollVotes.voterType, actor.type), eq(pollVotes.voterId, actor.id))).limit(1);
    if (had?.optionId === optionId) return { me, poll: p, wrote: false };
    if (had) {
      const changed = await tx.update(pollVotes).set({ optionId, changedAt: stamp(ctx) })
        .where(and(eq(pollVotes.pollId, p.id), eq(pollVotes.voterType, actor.type), eq(pollVotes.voterId, actor.id)))
        .returning({ pollId: pollVotes.pollId });
      if (changed.length !== 1) throw new HttpError(500, "Internal error");
      await audit(tx, ctx, actor, "poll.change", meta, p.roomId, `poll:${p.id}`);
    } else {
      await tx.insert(pollVotes).values({ pollId: p.id, optionId, roomId: p.roomId, voterType: actor.type, voterId: actor.id, at: stamp(ctx) });
      await audit(tx, ctx, actor, "poll.vote", meta, p.roomId, `poll:${p.id}`);
    }
    return { me, poll: p, wrote: true };
  }));
  if (out.wrote) await publish(ctx, { event: "poll.updated", roomId: poll.roomId, data: { pollId: poll.id, roomId: poll.roomId }, at: eventAt(ctx) });
  return (await pollViews(ctx.db, out.me, [out.poll], nowOf(ctx)))[0];
}

const mayClose = (actor: Actor, me: MemberRow, p: PollRow) =>
  isModerator(me.role) || (p.createdByType === actor.type && p.createdById === actor.id);

/** POST /polls/:id/close -> 200 PollView: its creator, the room owner or a mod (see the header). */
export async function closePoll(ctx: Ctx, actor: Actor, pollId: string, meta: RequestMeta): Promise<PollView> {
  const { poll, member } = await pollForMember(ctx.db, actor, pollId);
  await assertCan(ctx.db, member, "post", nowOf(ctx));
  if (!mayClose(actor, member, poll)) throw new HttpError(403, S.closeRights);
  if (closedAtOf(poll, nowOf(ctx))) throw new HttpError(409, S.closed);
  const out = await counted(ctx, actor, poll.roomId, "write", () => underPollLock(ctx, actor, poll, "post", async ({ tx, me, poll: p }) => {
    if (!mayClose(actor, me, p)) throw new HttpError(403, S.closeRights); // demoted since the first read
    if (closedAtOf(p, nowOf(ctx))) throw new HttpError(409, S.closed);
    const [closed] = await tx.update(polls).set({ closedAt: stamp(ctx), closedByType: actor.type, closedById: actor.id })
      .where(and(eq(polls.id, p.id), isNull(polls.closedAt))).returning();
    if (!closed) throw new HttpError(409, S.closed);
    await audit(tx, ctx, actor, "poll.close", meta, p.roomId, `poll:${p.id}`);
    return { me, poll: closed };
  }));
  await publish(ctx, { event: "poll.updated", roomId: poll.roomId, data: { pollId: poll.id, roomId: poll.roomId }, at: eventAt(ctx) });
  return (await pollViews(ctx.db, out.me, [out.poll], nowOf(ctx)))[0];
}
