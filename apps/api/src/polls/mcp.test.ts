// What: POLLS over the MCP door (2026-12-05): list_polls, read_poll and vote_poll answer what their REST twins answer,
// with the agent's own key (the read scope by the poll's time, the people-only refusal in words, a closed poll's 409,
// the unknown poll's 404), carry the polls' data sentence as `notice`, and spend the same buckets as REST.
// Why: the owner's brief: "people and an agent can vote on the polls"; an agent host that speaks MCP must meet exactly
// REST's rules (one service behind both doors), and an agent must be told in words why a people-only poll refuses it.
// How to tell it works: `npm test -w apps/api -- polls/mcp`.
// What makes it stale: a poll tool added (MCP_TOOLS), multiple choice (vote_poll takes a list).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { POLL_LIMITS, POLL_SENTENCES as S, type CreatedAgentKey, type PollView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-05T18:00:00Z");
const clock = () => new Date(t);
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const ok = <T = any>(res: { statusCode: number; body: string; json: () => any }, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json() as T;
};
async function agentIn(owner: Person, roomId: string, scope: "full" | "since_join" | "mentions"): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Poll Agent") }), 201);
  ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  ok(await owner.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  return made;
}
const parsed = <T = any>(r: { isError: boolean; text: string }): T => {
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text) as T;
};

describe("POLLS over MCP: list_polls, read_poll, vote_poll", () => {
  it("an agent lists, reads and votes as REST answers it; the results split people from agents; notice on every answer", async () => {
    t += 61_000;
    const o = await person(app, unique("Owner"));
    const b = await person(app, unique("Ben"));
    const roomId = await roomWith(o, [b], unique("mcp polls"));
    const bot = await agentIn(o, roomId, "full");
    const poll = ok<PollView>(await o.req("POST", `rooms/${roomId}/polls`, { question: "Tea or coffee?", options: ["Tea", "Coffee"] }), 201);
    ok(await b.req("PUT", `polls/${poll.id}/vote`, { optionId: poll.options[1].id }));

    const list = parsed<{ roomId: string; dm: boolean; polls: PollView[]; notice: string }>(await mcpCall(app, bot.key, "list_polls", { roomId }));
    expect(list).toMatchObject({ roomId, dm: false, notice: S.data });
    expect(list.polls.map((p) => p.id)).toEqual([poll.id]);
    expect(list.polls[0]).not.toHaveProperty("results"); // not voted yet: no counts
    const read = parsed<PollView & { notice: string }>(await mcpCall(app, bot.key, "read_poll", { pollId: poll.id }));
    expect(read).toMatchObject({ id: poll.id, question: "Tea or coffee?", notice: S.data });
    expect(read.options.map((x) => x.label)).toEqual(["Tea", "Coffee"]);

    const voted = parsed<PollView>(await mcpCall(app, bot.key, "vote_poll", { pollId: poll.id, optionId: poll.options[0].id }));
    expect(voted.myVote).toBe(poll.options[0].id);
    expect(voted).not.toHaveProperty("results"); // card #16: 2 votes, no counts yet
    ok(await o.req("PUT", `polls/${poll.id}/vote`, { optionId: poll.options[1].id }));
    const third = parsed<PollView>(await mcpCall(app, bot.key, "read_poll", { pollId: poll.id }));
    expect(third.results).toMatchObject({ people: 2, agents: 1, total: 3 });
    expect(third.results!.options.map(({ people, agents }) => [people, agents])).toEqual([[0, 1], [2, 0]]);
    // The REST twin reads the same vote; the change over MCP is REST's change (one audit row each, the agent's).
    expect(ok<PollView>(await app.inject({ method: "GET", url: `/api/v1/polls/${poll.id}`, headers: { authorization: `Bearer ${bot.key}` } })).myVote).toBe(poll.options[0].id);
    parsed(await mcpCall(app, bot.key, "vote_poll", { pollId: poll.id, optionId: poll.options[1].id }));
    const rows = await db.select().from(auditLog).where(eq(auditLog.target, `poll:${poll.id}`));
    expect(rows.filter((r) => r.actorType === "agent").map((r) => [r.action, r.actorId])).toEqual([["poll.vote", bot.agent.id], ["poll.change", bot.agent.id]]);
  });

  it("refusals in REST's words: people only, closed, another poll's option, a poll out of scope or unknown, a misspelt argument", async () => {
    t += 61_000;
    const o = await person(app, unique("Owner"));
    const old = await (async () => {
      const roomId = await roomWith(o, [], unique("mcp polls 2"));
      return { roomId, poll: ok<PollView>(await o.req("POST", `rooms/${roomId}/polls`, { question: "Before you came?", options: ["Yes", "No"] }), 201) };
    })();
    t += 1000;
    const bot = await agentIn(o, old.roomId, "since_join");
    t += 1000;
    const people = ok<PollView>(await o.req("POST", `rooms/${old.roomId}/polls`, { question: "People only?", options: ["Yes", "No"], peopleOnly: true }), 201);
    t += 1000;
    const open = ok<PollView>(await o.req("POST", `rooms/${old.roomId}/polls`, { question: "Open?", options: ["Yes", "No"] }), 201);
    const call = (name: string, args: object) => mcpCall(app, bot.key, name, args);
    expect(await call("vote_poll", { pollId: people.id, optionId: people.options[0].id })).toMatchObject({ isError: true, text: `403: ${S.peopleOnly}` });
    expect(parsed<PollView>(await call("read_poll", { pollId: people.id })).cantVote).toBe(S.peopleOnly);
    expect(await call("vote_poll", { pollId: open.id, optionId: people.options[0].id })).toMatchObject({ isError: true, text: `400: ${S.badOption}` });
    // Made before the agent joined (since_join): the unknown poll on every tool, and left out of the list.
    expect(await call("read_poll", { pollId: old.poll.id })).toMatchObject({ isError: true, text: `404: ${S.notFound}` });
    expect(await call("vote_poll", { pollId: old.poll.id, optionId: old.poll.options[0].id })).toMatchObject({ isError: true, text: `404: ${S.notFound}` });
    expect(parsed<{ polls: PollView[] }>(await call("list_polls", { roomId: old.roomId })).polls.map((p) => p.id)).toEqual([open.id, people.id]);
    expect(await call("read_poll", { pollId: "00000000-0000-4000-8000-000000000000" })).toMatchObject({ isError: true, text: `404: ${S.notFound}` });
    ok(await o.req("POST", `polls/${open.id}/close`));
    expect(await call("vote_poll", { pollId: open.id, optionId: open.options[0].id })).toMatchObject({ isError: true, text: `409: ${S.closed}` });
    const misspelt = await call("vote_poll", { pollId: open.id, option: open.options[0].id });
    expect(misspelt.isError).toBe(true);
    expect(misspelt.text).toContain("optionId");
  });

  it("the agent's vote bucket is one for REST and MCP", async () => {
    t += 61_000;
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("mcp polls 3"));
    const bot = await agentIn(o, roomId, "full");
    const poll = ok<PollView>(await o.req("POST", `rooms/${roomId}/polls`, { question: "Which?", options: ["A", "B"] }), 201);
    for (let i = 0; i < POLL_LIMITS.votesPerAgentRoomPerMin; i++) {
      const optionId = poll.options[i % 2].id;
      if (i % 2) parsed(await mcpCall(app, bot.key, "vote_poll", { pollId: poll.id, optionId }));
      else ok(await app.inject({ method: "PUT", url: `/api/v1/polls/${poll.id}/vote`, headers: { authorization: `Bearer ${bot.key}` }, payload: { optionId } }));
    }
    const over = await mcpCall(app, bot.key, "vote_poll", { pollId: poll.id, optionId: poll.options[0].id });
    expect(over.isError).toBe(true);
    expect(over.text).toMatch(/^429: Slow down/);
  });
});
