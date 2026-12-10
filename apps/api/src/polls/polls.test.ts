// What: POLLS over REST (2026-12-05, the owner: "a polling page where people can make polls and then people and an agent
// can vote on the polls"): making a poll (its rules and refusals, the room's line, its bells, the audit row), voting and
// changing a vote, closing (by hand and by the clock), the people-only refusal for agents, the mute, the read scope by
// the poll's time, the tallies split into people's and agents', the privacy of who voted for what, the live events and
// the buckets.
// Why: each rule here is one a person or an agent would otherwise get round: a vote after the close, an agent on a poll
// for people, a muted member's voice, an agent reading a poll from before it joined, anyone learning how a named member
// voted, a script flipping a vote hundreds of times a minute.
// How to tell it works: `npm test -w apps/api -- polls` (in-memory PGlite, app.inject, a fake clock, no port).
// What makes it stale: multiple choice (POLL_CHOICES), an open ballot, a number in POLL_LIMITS.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";
import {
  MOD_SENTENCES, POLL_LIMITS, POLL_SENTENCES as S,
  type CreatedAgentKey, type MessagePage, type NotificationsPage, type PollView, type PollsPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, messages, polls, pollVotes } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { CANT_VOTE } from "../core/access.js";
import { registeredBuckets } from "../core/limits.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { POLL_VOTE_AGENT, POLL_VOTE_OWNER, POLL_VOTE_PERSON, POLL_VOTE_ROOM, POLL_WRITE_PERSON } from "./limits.js";
import { mcpCall } from "../testing/mcp.js";
import { racingCtx } from "../testing/race.js";
import type { Ctx } from "../core/common.js";
import { createPoll, votePoll } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-05T12:00:00Z");
const clock = () => new Date(t);
const bus = new InProcessBus();
const events: BusEvent[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  bus.subscribe((ev) => void events.push(ev));
  app = buildApp({ db, clock, bus, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const refused = (res: Res, status: number, error: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json()).toEqual({ error });
};
const bearer = (key: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

/** Owner O, mod M, members A and B, one room. Each cast moves the clock a minute on, so no bucket carries over. */
async function cast() {
  t += 61_000;
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Mod"));
  const a = await person(app, unique("Ann"));
  const b = await person(app, unique("Ben"));
  const roomId = await roomWith(o, [m, a, b], unique("poll room"));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" }));
  return { o, m, a, b, roomId };
}
/** `owner` brings an agent; the room's owner `mod` sets its scope. */
async function agentIn(owner: Person, roomId: string, scope: "full" | "since_join" | "mentions", mod = owner): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Poll Bot") }), 201);
  ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  // Beta card #20 (2026-12-07): new agent members start at `mentions`; these tests hear every message ring (`all`).
  ok(await owner.req("PUT", `rooms/${roomId}/agents/${made.agent.id}/notify`, { notify: "all" }));
  ok(await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  return made;
}
const makePoll = async (p: Person, roomId: string, body: object = {}) =>
  ok<PollView>(await p.req("POST", `rooms/${roomId}/polls`, { question: unique("Where do we meet?"), options: ["The shop", "The porch", "The lake"], ...body }), 201);
const vote = (p: Person, poll: PollView, i: number) => p.req("PUT", `polls/${poll.id}/vote`, { optionId: poll.options[i].id });
const agentVote = (key: string, poll: PollView, i: number) => bearer(key, "PUT", `polls/${poll.id}/vote`, { optionId: poll.options[i].id });
const audits = async (pollId: string) =>
  (await db.select().from(auditLog).where(eq(auditLog.target, `poll:${pollId}`))).map((r) => ({ action: r.action, actor: `${r.actorType}:${r.actorId}` }));

describe("POLLS: making a poll", () => {
  it("a member makes one: the view (trimmed, in order, open, no results yet), the room's line, the audit row", async () => {
    const { a, b, roomId } = await cast();
    const made = ok<PollView>(await a.req("POST", `rooms/${roomId}/polls`, { question: "  Lunch where?  ", options: [" Soup ", "Salad", "Tacos"] }), 201);
    expect(made).toMatchObject({
      roomId, question: "Lunch where?", choice: "single", peopleOnly: false, closed: false,
      createdBy: { type: "user", id: a.id, name: a.name },
    });
    expect(made.options.map((o) => o.label)).toEqual(["Soup", "Salad", "Tacos"]);
    for (const k of ["results", "myVote", "closesAt", "closedAt", "closedBy", "cantVote"]) expect(made, k).not.toHaveProperty(k);
    // The room's line: ids only, the fixed words, the creator as its author; never the question.
    const page = ok<MessagePage>(await b.req("GET", `rooms/${roomId}/messages`));
    const line = page.messages[0];
    expect(line).toMatchObject({ body: "started a poll", system: { kind: "poll.created", pollId: made.id }, author: { id: a.id } });
    expect(JSON.stringify(line)).not.toContain("Lunch");
    expect(await audits(made.id)).toEqual([{ action: "poll.create", actor: `user:${a.id}` }]);
    // Listed for everyone in the room, newest first; GET /polls/:id the same view.
    t += 1000;
    const later = await makePoll(b, roomId);
    expect(ok<PollsPage>(await b.req("GET", `rooms/${roomId}/polls`)).polls.map((p) => p.id)).toEqual([later.id, made.id]);
    expect(ok<PollView>(await b.req("GET", `polls/${made.id}`))).toEqual(made);
  });

  it("a close time 1 minute to 90 days ahead; people only; every refusal in its own words, nothing written", async () => {
    const { o, a, roomId } = await cast();
    const at = new Date(t + 3_600_000).toISOString();
    const timed = await makePoll(a, roomId, { closesAt: at, peopleOnly: true });
    expect(timed).toMatchObject({ closesAt: at, peopleOnly: true, closed: false });
    const before = (await db.select().from(polls)).length;
    const cases: [object, string][] = [
      [{ question: "" }, S.questionEmpty],
      [{ question: "   " }, S.questionEmpty],
      [{ question: "x".repeat(POLL_LIMITS.questionMax + 1) }, S.questionLong],
      [{ question: "two\nlines" }, S.questionChars],
      [{ options: ["only one"] }, S.optionsCount],
      [{ options: Array.from({ length: POLL_LIMITS.optionsMax + 1 }, (_, i) => `option ${i}`) }, S.optionsCount],
      [{ options: ["Yes", " yes "] }, S.optionsSame],
      [{ options: ["Yes", ""] }, S.optionEmpty],
      [{ options: ["Yes", "y".repeat(POLL_LIMITS.optionMax + 1)] }, S.optionLong],
      [{ options: ["Yes", "no‮"] }, S.optionChars],
      [{ closesAt: "tomorrow" }, S.closesAt],
      [{ closesAt: new Date(t - 1000).toISOString() }, S.closesAt],
      [{ closesAt: new Date(t + 30_000).toISOString() }, S.closesAt],
      [{ closesAt: new Date(t + (POLL_LIMITS.closeMaxDays + 1) * 86_400_000).toISOString() }, S.closesAt],
      [{ choice: "multiple" }, S.multipleLater],
    ];
    for (const [body, error] of cases) {
      refused(await a.req("POST", `rooms/${roomId}/polls`, { question: "Q?", options: ["Yes", "No"], ...body }), 400, error);
    }
    const unknown = await a.req("POST", `rooms/${roomId}/polls`, { question: "Q?", options: ["Yes", "No"], multiple: true });
    expect([unknown.statusCode, unknown.json().error]).toEqual([400, "Unknown field: multiple"]);
    // A DM has no polls; an agent makes none (people only: the hook's 403); a stranger's room is the unknown room.
    const dmRes = await a.req("POST", "dms", { userId: o.id });
    expect([200, 201], dmRes.body).toContain(dmRes.statusCode);
    const dm = dmRes.json() as { id: string };
    refused(await a.req("POST", `rooms/${dm.id}/polls`, { question: "Q?", options: ["Yes", "No"] }), 403, S.dmNoPolls);
    const bot = await agentIn(o, roomId, "full");
    refused(await bearer(bot.key, "POST", `rooms/${roomId}/polls`, { question: "Q?", options: ["Yes", "No"] }), 403, NOT_FOR_AGENTS);
    const stranger = await person(app, unique("Stranger"));
    refused(await stranger.req("POST", `rooms/${roomId}/polls`, { question: "Q?", options: ["Yes", "No"] }), 404, "Room not found");
    expect((await db.select().from(polls)).length).toBe(before);
  });

  it("a guest makes a poll (any member who may post); the 21st open poll in a room is 409 until one closes", async () => {
    const { o, b, roomId } = await cast();
    ok(await o.req("PATCH", `rooms/${roomId}/members/user/${b.id}`, { role: "guest" }));
    const first = await makePoll(b, roomId);
    // A guest votes too (the `vote` verb: every person's role).
    expect(ok<PollView>(await vote(b, first, 0)).myVote).toBe(first.options[0].id);
    // Nineteen more, written straight in (the cap is the room's, not a person's; the bucket would stop one person at 10).
    await db.insert(polls).values(Array.from({ length: POLL_LIMITS.openPerRoom - 1 }, (_, i) => ({
      roomId, question: `filler ${i}`, createdByType: "user" as const, createdById: o.id, createdAt: new Date(t),
    })));
    refused(await o.req("POST", `rooms/${roomId}/polls`, { question: "One more?", options: ["Yes", "No"] }), 409, S.tooManyOpen);
    ok(await b.req("POST", `polls/${first.id}/close`));
    await makePoll(o, roomId);
  });
});

describe("POLLS: voting", () => {
  it("card #16, small polls: 1 and 2 votes show a voter no counts; the 3rd vote shows them to the voters; a change replaces mine; the same again writes nothing", async () => {
    const { o, m, a, b, roomId } = await cast();
    const poll = await makePoll(a, roomId);
    const first = ok<PollView>(await vote(b, poll, 1));
    expect(first.myVote).toBe(poll.options[1].id);
    expect(first).not.toHaveProperty("results"); // 1 vote: B's own count would be B's choice
    const second = ok<PollView>(await vote(m, poll, 1));
    expect(second).not.toHaveProperty("results"); // 2 votes: each of two voters could read the other's
    expect(ok<PollView>(await b.req("GET", `polls/${poll.id}`))).not.toHaveProperty("results");
    const third = ok<PollView>(await vote(o, poll, 2));
    expect(third.results).toEqual({
      people: 3, agents: 0, total: 3,
      options: poll.options.map((x, i) => ({ optionId: x.id, people: [0, 2, 1][i], agents: 0, total: [0, 2, 1][i] })),
    });
    expect(ok<PollView>(await b.req("GET", `polls/${poll.id}`)).results!.total).toBe(3); // the earlier voters too
    // A, who made it and hasn't voted, still sees no counts.
    expect(ok<PollView>(await a.req("GET", `polls/${poll.id}`))).not.toHaveProperty("results");
    const changed = ok<PollView>(await vote(b, poll, 2));
    expect(changed.myVote).toBe(poll.options[2].id);
    expect(changed.results!.options.map((x) => x.total)).toEqual([0, 1, 2]);
    const n0 = events.length;
    ok(await vote(b, poll, 2)); // the same again
    expect(events.length).toBe(n0);
    expect(await audits(poll.id)).toEqual([
      { action: "poll.create", actor: `user:${a.id}` }, { action: "poll.vote", actor: `user:${b.id}` }, { action: "poll.vote", actor: `user:${m.id}` },
      { action: "poll.vote", actor: `user:${o.id}` }, { action: "poll.change", actor: `user:${b.id}` },
    ]);
    // A poll closed at 1 vote: its counts to everyone, the voter and the rest alike.
    const tiny = await makePoll(a, roomId);
    ok(await vote(b, tiny, 0));
    expect(ok<PollView>(await b.req("GET", `polls/${tiny.id}`))).not.toHaveProperty("results");
    ok(await a.req("POST", `polls/${tiny.id}/close`));
    for (const who of [a, b, m]) expect(ok<PollView>(await who.req("GET", `polls/${tiny.id}`)).results, who.name).toMatchObject({ people: 1, total: 1 });
  });

  it("card #16, the option belongs to the poll: another poll's option (this room's or another room's), junk and an unknown poll are refused, nothing written", async () => {
    const { a, b, roomId } = await cast();
    const poll = await makePoll(a, roomId);
    const other = await makePoll(a, roomId);
    const elsewhere = await roomWith(b, [], unique("another room"));
    const far = await makePoll(b, elsewhere);
    refused(await b.req("PUT", `polls/${poll.id}/vote`, { optionId: other.options[0].id }), 400, S.badOption);
    refused(await b.req("PUT", `polls/${poll.id}/vote`, { optionId: far.options[0].id }), 400, S.badOption);
    refused(await b.req("PUT", `polls/${poll.id}/vote`, { optionId: "nope" }), 400, S.badOption);
    refused(await b.req("PUT", `polls/00000000-0000-4000-8000-000000000000/vote`, { optionId: poll.options[0].id }), 404, S.notFound);
    expect(await db.select().from(pollVotes).where(eq(pollVotes.pollId, poll.id))).toEqual([]);
    expect((await audits(poll.id)).map((x) => x.action)).toEqual(["poll.create"]);
  });

  it("the tallies: people's and agents' votes apart, with their totals, for the poll and each option", async () => {
    const { o, a, b, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    const bot2 = await agentIn(a, roomId, "full", o);
    const poll = await makePoll(a, roomId);
    ok(await vote(a, poll, 0));
    ok(await vote(b, poll, 1));
    const fromBot = ok<PollView>(await agentVote(bot.key, poll, 0));
    expect(fromBot.myVote).toBe(poll.options[0].id);
    ok(await agentVote(bot2.key, poll, 2));
    const seen = ok<PollView>(await o.req("GET", `polls/${poll.id}`));
    expect(seen).not.toHaveProperty("results"); // O hasn't voted
    const r = ok<PollView>(await vote(o, poll, 0)).results!;
    expect({ people: r.people, agents: r.agents, total: r.total }).toEqual({ people: 3, agents: 2, total: 5 });
    expect(r.options.map(({ people, agents, total }) => [people, agents, total])).toEqual([[2, 1, 3], [1, 0, 1], [0, 1, 1]]);
  });

  it("people only: an agent reads the poll, is refused a vote in words (before its own permissions), and reads the results once it closes", async () => {
    const { o, a, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    const poll = await makePoll(a, roomId, { peopleOnly: true });
    const read = ok<PollView>(await bearer(bot.key, "GET", `polls/${poll.id}`));
    expect(read).toMatchObject({ peopleOnly: true, cantVote: S.peopleOnly });
    expect(read).not.toHaveProperty("results");
    refused(await agentVote(bot.key, poll, 0), 403, S.peopleOnly);
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { react: false }));
    refused(await agentVote(bot.key, poll, 0), 403, S.peopleOnly);
    ok(await vote(o, poll, 1));
    ok(await a.req("POST", `polls/${poll.id}/close`));
    const after = ok<PollView>(await bearer(bot.key, "GET", `polls/${poll.id}`));
    expect(after).toMatchObject({ closed: true, cantVote: S.closed, results: { people: 1, agents: 0, total: 1 } });
    expect(after).not.toHaveProperty("myVote");
  });

  it("card #16, people only at every door: an agent's first vote and its CHANGED vote, over REST with its key and over MCP vote_poll, are 403 in words; nothing is written", async () => {
    const { o, a, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    const poll = await makePoll(a, roomId, { peopleOnly: true });
    const said = `403: ${S.peopleOnly}`;
    // A first vote: REST and MCP.
    refused(await agentVote(bot.key, poll, 0), 403, S.peopleOnly);
    expect(await mcpCall(app, bot.key, "vote_poll", { pollId: poll.id, optionId: poll.options[0].id })).toMatchObject({ isError: true, text: said });
    // A row the agent might hold already (no door writes one: put straight in, as if from before the rule): a change
    // over either door is refused the same, and the row stays as it was.
    await db.insert(pollVotes).values({ pollId: poll.id, optionId: poll.options[0].id, roomId, voterType: "agent", voterId: bot.agent.id, at: new Date(t) });
    expect(ok<PollView>(await bearer(bot.key, "GET", `polls/${poll.id}`)).myVote).toBe(poll.options[0].id);
    refused(await agentVote(bot.key, poll, 1), 403, S.peopleOnly);
    expect(await mcpCall(app, bot.key, "vote_poll", { pollId: poll.id, optionId: poll.options[1].id })).toMatchObject({ isError: true, text: said });
    refused(await agentVote(bot.key, poll, 0), 403, S.peopleOnly); // the same option again: still the refusal, not a no-op
    const rows = await db.select().from(pollVotes).where(eq(pollVotes.pollId, poll.id));
    expect(rows.map((r) => [r.voterType, r.optionId, r.changedAt])).toEqual([["agent", poll.options[0].id, null]]);
    expect((await audits(poll.id)).map((x) => x.action)).toEqual(["poll.create"]);
  });

  it("closing: the creator, the room owner or a mod; another member 403; twice 409; votes after it 409; an agent can't", async () => {
    const { o, m, a, b, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    const byA = await makePoll(a, roomId);
    refused(await b.req("POST", `polls/${byA.id}/close`), 403, S.closeRights);
    refused(await bearer(bot.key, "POST", `polls/${byA.id}/close`), 403, NOT_FOR_AGENTS);
    ok(await vote(b, byA, 0));
    const closed = ok<PollView>(await a.req("POST", `polls/${byA.id}/close`));
    expect(closed).toMatchObject({ closed: true, closedAt: new Date(t).toISOString(), closedBy: { id: a.id }, cantVote: S.closed });
    expect(closed.results).toMatchObject({ people: 1, total: 1 }); // closed: everyone sees the counts
    refused(await a.req("POST", `polls/${byA.id}/close`), 409, S.closed);
    refused(await vote(b, byA, 1), 409, S.closed);
    refused(await agentVote(bot.key, byA, 1), 409, S.closed);
    // The owner and a mod close another member's poll.
    for (const who of [o, m]) ok(await who.req("POST", `polls/${(await makePoll(b, roomId)).id}/close`));
    expect((await audits(byA.id)).map((x) => x.action)).toEqual(["poll.create", "poll.vote", "poll.close"]);
  });

  it("a close time: open until it passes, closed from then on by the clock alone (no job, no audit row)", async () => {
    const { a, b, roomId } = await cast();
    const at = t + 120_000;
    const poll = await makePoll(a, roomId, { closesAt: new Date(at).toISOString() });
    ok(await vote(b, poll, 0));
    t = at - 1;
    expect(ok<PollView>(await a.req("GET", `polls/${poll.id}`)).closed).toBe(false);
    t = at;
    const shut = ok<PollView>(await a.req("GET", `polls/${poll.id}`));
    expect(shut).toMatchObject({ closed: true, closedAt: new Date(at).toISOString(), results: { total: 1 } });
    expect(shut).not.toHaveProperty("closedBy");
    refused(await vote(b, poll, 1), 409, S.closed);
    refused(await a.req("POST", `polls/${poll.id}/close`), 409, S.closed);
    expect((await audits(poll.id)).map((x) => x.action)).toEqual(["poll.create", "poll.vote"]);
  });

  it("the mute: a muted person can't make, vote or close, in the mute's words; an agent of a muted owner, or with reactions off, can't vote", async () => {
    const { o, a, b, roomId } = await cast();
    const aBot = await agentIn(a, roomId, "full", o);
    const oBot = await agentIn(o, roomId, "full");
    const poll = await makePoll(a, roomId);
    ok(await o.req("POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: a.id }, kind: "mute", reason: "Cool off" }), 201);
    refused(await vote(a, poll, 0), 403, MOD_SENTENCES.muted);
    refused(await a.req("POST", `rooms/${roomId}/polls`, { question: "Still here?", options: ["Yes", "No"] }), 403, MOD_SENTENCES.muted);
    refused(await a.req("POST", `polls/${poll.id}/close`), 403, MOD_SENTENCES.muted);
    refused(await agentVote(aBot.key, poll, 0), 403, CANT_VOTE);
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${oBot.agent.id}`, { react: false }));
    refused(await agentVote(oBot.key, poll, 0), 403, CANT_VOTE);
    // Card #16: the vote's own words (the `vote` verb), never the reaction's, through MCP too.
    expect(CANT_VOTE).toBe("You can't vote in this room");
    expect(await mcpCall(app, oBot.key, "vote_poll", { pollId: poll.id, optionId: poll.options[0].id })).toMatchObject({ isError: true, text: `403: ${CANT_VOTE}` });
    expect(await mcpCall(app, aBot.key, "vote_poll", { pollId: poll.id, optionId: poll.options[0].id })).toMatchObject({ isError: true, text: `403: ${CANT_VOTE}` });
    // Reading is untouched, and B (not muted) votes.
    expect(ok<PollView>(await a.req("GET", `polls/${poll.id}`)).id).toBe(poll.id);
    ok(await vote(b, poll, 0));
    expect(ok<PollView>(await b.req("GET", `polls/${poll.id}`)).myVote).toBe(poll.options[0].id);
  });
});

describe("POLLS, card #16: races (another write lands between a service's checks and its transaction: testing/race.ts)", () => {
  const plain = () => ({ db, bus, now: clock }) as unknown as Ctx;
  const racing = (meanwhile: () => Promise<unknown>) => ({ ...racingCtx(db, bus, meanwhile), now: clock }) as unknown as Ctx;
  const me = (p: Person) => ({ type: "user" as const, id: p.id });
  const rowsOf = async (pollId: string) => db.select().from(pollVotes).where(eq(pollVotes.pollId, pollId));

  it("two first votes of one member at once: both answer, one row (the second UPDATEs it); two changes at once: one row, its first time kept (an UPDATE, never a delete and an insert)", async () => {
    const { a, b, roomId } = await cast();
    const poll = await makePoll(a, roomId);
    const opt = (i: number) => ({ optionId: poll.options[i].id });
    // B's vote for option 1 commits between B's vote for option 2's checks and its transaction: no 500, no second row.
    const answer = await votePoll(racing(() => votePoll(plain(), me(b), poll.id, opt(1), {})), me(b), poll.id, opt(2), {});
    expect(answer.myVote).toBe(poll.options[2].id);
    let rows = await rowsOf(poll.id);
    expect(rows.map((r) => r.optionId)).toEqual([poll.options[2].id]);
    const firstAt = rows[0].at.getTime();
    t += 1000;
    await votePoll(racing(() => votePoll(plain(), me(b), poll.id, opt(0), {})), me(b), poll.id, opt(1), {});
    rows = await rowsOf(poll.id);
    expect(rows.map((r) => r.optionId)).toEqual([poll.options[1].id]);
    expect(rows[0].at.getTime()).toBe(firstAt); // the same row, updated in place
    expect(rows[0].changedAt?.getTime()).toBe(t);
    expect((await audits(poll.id)).map((x) => x.action)).toEqual(["poll.create", "poll.vote", "poll.change", "poll.change", "poll.change"]);
  });

  it("the 20-open-polls cap is counted under the create's lock: a create landing between another's checks and its transaction takes the 20th place, and the other is 409", async () => {
    const { o, a, roomId } = await cast();
    await db.insert(polls).values(Array.from({ length: POLL_LIMITS.openPerRoom - 1 }, (_, i) => ({
      roomId, question: `filler ${i}`, createdByType: "user" as const, createdById: o.id, createdAt: new Date(t),
    })));
    const ask = (question: string) => ({ question, options: ["Yes", "No"] });
    await expect(createPoll(racing(() => createPoll(plain(), me(o), roomId, ask("The 20th?"), {})), me(a), roomId, ask("The 21st?"), {}))
      .rejects.toMatchObject({ status: 409, message: S.tooManyOpen });
    const open = await db.select().from(polls).where(eq(polls.roomId, roomId));
    expect(open).toHaveLength(POLL_LIMITS.openPerRoom);
    expect(open.map((p) => p.question)).toContain("The 20th?");
    expect(open.map((p) => p.question)).not.toContain("The 21st?");
  });
});

describe("POLLS: the read scope (by the poll's time)", () => {
  it("full sees every poll; since_join only those made after it joined; mentions none; a hidden poll is the unknown poll everywhere", async () => {
    const { o, m, a, roomId } = await cast();
    const old = await makePoll(a, roomId);
    t += 1000;
    const full = await agentIn(o, roomId, "full");
    const since = await agentIn(o, roomId, "since_join");
    const ment = await agentIn(m, roomId, "mentions", o); // a person brings at most 2 agents into a room
    t += 1000;
    const fresh = await makePoll(a, roomId);
    const listed = async (key: string) => ok<PollsPage>(await bearer(key, "GET", `rooms/${roomId}/polls`)).polls.map((p) => p.id);
    expect(await listed(full.key)).toEqual([fresh.id, old.id]);
    expect(await listed(since.key)).toEqual([fresh.id]);
    expect(await listed(ment.key)).toEqual([]);
    for (const [key, poll] of [[since.key, old], [ment.key, old], [ment.key, fresh]] as const) {
      refused(await bearer(key, "GET", `polls/${poll.id}`), 404, S.notFound);
      refused(await agentVote(key, poll, 0), 404, S.notFound);
    }
    ok(await agentVote(since.key, fresh, 0));
    ok(await agentVote(full.key, old, 0));
    // The room's poll.created lines follow the same scope (read_messages' rule): since_join reads the fresh one only.
    const lines = ok<MessagePage>(await bearer(since.key, "GET", `rooms/${roomId}/messages`)).messages
      .filter((m) => m.system?.kind === "poll.created").map((m) => (m.system as { pollId?: string }).pollId);
    expect(lines).toEqual([fresh.id]);
    // A person sees every poll of the room, whenever they joined.
    expect(ok<PollsPage>(await o.req("GET", `rooms/${roomId}/polls`)).polls).toHaveLength(2);
    // A stranger: the room's 404 and the poll's 404.
    const stranger = await person(app, unique("Stranger"));
    refused(await stranger.req("GET", `rooms/${roomId}/polls`), 404, "Room not found");
    refused(await stranger.req("GET", `polls/${old.id}`), 404, S.notFound);
  });
});

describe("POLLS: privacy (who voted for what)", () => {
  it("no answer, list or event names how anyone voted: counts only, and each reader's own vote; the audit says who voted, never for what", async () => {
    const { o, a, b, roomId } = await cast();
    const bot = await agentIn(b, roomId, "full", o);
    const poll = await makePoll(o, roomId);
    const n0 = events.length;
    ok(await vote(a, poll, 0));
    ok(await vote(b, poll, 1));
    ok(await agentVote(bot.key, poll, 1));
    // The creator, before voting: no counts at all; after: counts and only O's own vote.
    const creator = ok<PollView>(await o.req("GET", `polls/${poll.id}`));
    expect(creator).not.toHaveProperty("results");
    const after = ok<PollView>(await vote(o, poll, 2));
    const all = JSON.stringify([after, ok(await o.req("GET", `rooms/${roomId}/polls`)), ok(await a.req("GET", `polls/${poll.id}`)),
      ok(await bearer(bot.key, "GET", `polls/${poll.id}`)), events.slice(n0)]);
    for (const voter of [a.id, b.id, bot.agent.id, a.name, b.name, bot.agent.name]) expect(all).not.toContain(voter);
    expect(after.myVote).toBe(poll.options[2].id);
    expect(ok<PollView>(await a.req("GET", `polls/${poll.id}`)).myVote).toBe(poll.options[0].id);
    // The live events carry ids only: which poll, never a count.
    for (const ev of events.slice(n0)) expect(ev.data).toEqual({ pollId: poll.id, roomId });
    // The audit rows: the poll's id, never an option's.
    const rows = await db.select().from(auditLog).where(like(auditLog.target, `poll:${poll.id}%`));
    expect(rows.map((r) => r.target)).toEqual(rows.map(() => `poll:${poll.id}`));
    for (const r of rows) for (const opt of poll.options) expect(JSON.stringify(r)).not.toContain(opt.id);
    // The room's audit (owner and mods) lists the agent's vote, by the poll alone.
    const roomAudit = JSON.stringify(ok(await o.req("GET", `rooms/${roomId}/audit`)));
    expect(roomAudit).toContain(`poll:${poll.id}`);
    for (const opt of poll.options) expect(roomAudit).not.toContain(opt.id);
  });
});

describe("POLLS: the room hears of it", () => {
  it("a new poll rings members on Every message (not the creator, not those on mentions only); a people-only poll rings no agent; events", async () => {
    const { o, a, b, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    ok(await b.req("PUT", `rooms/${roomId}/notify`, { notify: "mentions" }));
    const n0 = events.length;
    const poll = await makePoll(a, roomId);
    const bell = async (p: Person | string) => (typeof p === "string"
      ? ok<NotificationsPage>(await bearer(p, "GET", "notifications"))
      : ok<NotificationsPage>(await p.req("GET", "notifications"))).notifications.filter((x) => x.kind === "message" && x.roomId === roomId);
    const [oRow] = await bell(o);
    expect(oRow).toMatchObject({ kind: "message", excerpt: "started a poll", by: { id: a.id } });
    expect(await bell(b)).toEqual([]);
    expect(await bell(a)).toEqual([]);
    const [botRow] = await bell(bot.key);
    expect(botRow).toMatchObject({ excerpt: "started a poll" });
    expect(events.slice(n0).map((e) => e.event)).toEqual(expect.arrayContaining(["message.created", "poll.created"]));
    // A people-only poll: O's row is renewed (count up), the agent's is not.
    t += 1000;
    await makePoll(a, roomId, { peopleOnly: true });
    expect((await bell(o))[0].count).toBe((oRow.count ?? 1) + 1);
    expect((await bell(bot.key))[0]).toEqual(botRow);
    // A vote and a close each send poll.updated (ids only).
    const n1 = events.length;
    ok(await vote(o, poll, 0));
    ok(await a.req("POST", `polls/${poll.id}/close`));
    expect(events.slice(n1).filter((e) => e.event === "poll.updated").map((e) => e.data)).toEqual([
      { pollId: poll.id, roomId }, { pollId: poll.id, roomId },
    ]);
    // The line is a system line: one in the room per poll, nothing else.
    const lines = await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")));
    expect(lines.filter((l) => (l.system as { kind?: string }).kind === "poll.created")).toHaveLength(2);
  });
});

describe("POLLS: the buckets", () => {
  it("registered with POLL_LIMITS' numbers", () => {
    const by = new Map(registeredBuckets().map((b) => [b.name, b]));
    expect([POLL_WRITE_PERSON, POLL_VOTE_PERSON, POLL_VOTE_AGENT, POLL_VOTE_OWNER, POLL_VOTE_ROOM].map((name) => {
      const b = by.get(name)!;
      return [name, b.limit, b.windowMs, b.keys.join("+")];
    })).toEqual([
      [POLL_WRITE_PERSON, POLL_LIMITS.writesPerPersonRoomPerMin, 60_000, "person+room"],
      [POLL_VOTE_PERSON, POLL_LIMITS.votesPerPersonRoomPerMin, 60_000, "person+room"],
      [POLL_VOTE_AGENT, POLL_LIMITS.votesPerAgentRoomPerMin, 60_000, "agent+room"],
      [POLL_VOTE_OWNER, POLL_LIMITS.votesPerOwnerRoomPerMin, 60_000, "owner+room"],
      [POLL_VOTE_ROOM, POLL_LIMITS.votesPerRoomPerMin, 60_000, "room"],
    ]);
  });

  it("the 11th poll write and the 31st vote in a minute are 429; an agent's 11th vote too; a refused write costs nothing", async () => {
    const { o, a, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    // A refused create (bad question) is refunded: ten real ones still fit after it.
    refused(await a.req("POST", `rooms/${roomId}/polls`, { question: "", options: ["Yes", "No"] }), 400, S.questionEmpty);
    const made: PollView[] = [];
    for (let i = 0; i < POLL_LIMITS.writesPerPersonRoomPerMin; i++) made.push(await makePoll(a, roomId));
    const slow = await a.req("POST", `rooms/${roomId}/polls`, { question: "One too many?", options: ["Yes", "No"] });
    expect([slow.statusCode, slow.json().error]).toEqual([429, "Slow down"]);
    const poll = made[0];
    for (let i = 0; i < POLL_LIMITS.votesPerPersonRoomPerMin; i++) ok(await vote(o, poll, i % 2));
    expect((await vote(o, poll, 2)).statusCode).toBe(429);
    for (let i = 0; i < POLL_LIMITS.votesPerAgentRoomPerMin; i++) ok(await agentVote(bot.key, poll, i % 2));
    expect((await agentVote(bot.key, poll, 2)).statusCode).toBe(429);
    t += 61_000;
    ok(await vote(o, poll, 2));
    ok(await agentVote(bot.key, poll, 2));
  });
});
