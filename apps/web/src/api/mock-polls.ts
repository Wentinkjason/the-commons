// What: the mock API's POLLS (2026-12-05), with the API's rules and sentences (apps/api polls/service.ts; packages/shared
// POLL_SENTENCES and the text rules): make a poll (the question and options checked with the shared rules, a close time,
// people only, no DM, at most 20 open), vote and change a vote (one answer per member, refused when closed), close (the
// creator, the room owner or a mod), and the views: results once I voted and the poll has 3 votes, or once closed
// (packages/shared pollResultsShown, card #16), people's and agents' apart, never anyone's vote but mine. A close time closes by the clock. Seeded: one open poll in a room, with a few
// votes from the mock's people and agents, so the page shows bars as soon as I vote.
// Why: every page works in mock mode (the house rule); POLLS renders against this before and beside the real API.
// How to tell it works: api/polls.test.ts ("mockPolls").
// What makes it stale: a rule or a sentence of the API's changing, multiple choice.
import {
  POLL_LIMITS, POLL_SENTENCES as S, pollClosesAtProblem, pollOptionsProblem, pollResultsShown, pollTextProblem,
  type Author, type CreatePollRequest, type PollView, type PollsPage, type RoomRole,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { PollsApi } from "./polls";

export interface MockPollsDeps {
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  /** Me, as an author (a person). */
  me: () => Author;
  /** The room as I see it, or it throws the room's 404. */
  room: (id: string) => { id: string; dm?: boolean; myRole: RoomRole };
  emit: (event: "poll.created" | "poll.updated", roomId: string, data: { pollId: string; roomId: string }) => void;
  /** One open poll seeded in this room, with votes from these members (type and the option's index). */
  seed?: { roomId: string; by: Author; question: string; options: string[]; votes: { who: Author; option: number }[] };
  now?: () => number;
}

interface MockPoll {
  id: string; roomId: string; question: string; options: { id: string; label: string }[]; peopleOnly: boolean;
  createdBy: Author; createdAt: number; closesAt?: number; closedAt?: number; closedBy?: Author;
  /** Member key ("user:<id>") -> option id. Read only to count, and for my own vote. */
  votes: Map<string, string>;
}

const keyOf = (a: { type: string; id: string }) => `${a.type}:${a.id}`;
const fail = (status: number, error: string): never => { throw new ApiRequestError(status, error, error); };

export function mockPolls(deps: MockPollsDeps): { api: PollsApi; polls: MockPoll[] } {
  const now = deps.now ?? Date.now;
  const polls: MockPoll[] = [];
  let n = 0;
  const newId = (what: string) => `${what}_${++n}_${Math.random().toString(36).slice(2, 8)}`;
  if (deps.seed) {
    const s = deps.seed;
    const p: MockPoll = {
      id: newId("poll"), roomId: s.roomId, question: s.question, options: s.options.map((label) => ({ id: newId("opt"), label })),
      peopleOnly: false, createdBy: s.by, createdAt: now() - 40 * 60_000, votes: new Map(),
    };
    for (const v of s.votes) p.votes.set(keyOf(v.who), p.options[v.option].id);
    polls.push(p);
  }

  const closedAt = (p: MockPoll, t = now()) => p.closedAt ?? (p.closesAt !== undefined && p.closesAt <= t ? p.closesAt : undefined);
  const view = (p: MockPoll): PollView => {
    const mine = p.votes.get(keyOf(deps.me()));
    const shut = closedAt(p);
    const count = (optionId: string, type: "user" | "agent") =>
      [...p.votes].filter(([k, o]) => o === optionId && k.startsWith(`${type}:`)).length;
    const each = p.options.map((o) => {
      const people = count(o.id, "user");
      const agents = count(o.id, "agent");
      return { optionId: o.id, people, agents, total: people + agents };
    });
    const people = each.reduce((a, o) => a + o.people, 0);
    const agents = each.reduce((a, o) => a + o.agents, 0);
    const shown = pollResultsShown({ voted: !!mine, total: people + agents, closed: shut !== undefined });
    return {
      id: p.id, roomId: p.roomId, question: p.question, options: p.options.map((o) => ({ ...o })), choice: "single",
      peopleOnly: p.peopleOnly, createdBy: { ...p.createdBy }, createdAt: new Date(p.createdAt).toISOString(),
      ...(p.closesAt !== undefined ? { closesAt: new Date(p.closesAt).toISOString() } : {}),
      closed: shut !== undefined,
      ...(shut !== undefined ? { closedAt: new Date(shut).toISOString() } : {}),
      ...(p.closedBy ? { closedBy: { ...p.closedBy } } : {}),
      ...(mine ? { myVote: mine } : {}),
      ...(shown ? { results: { people, agents, total: people + agents, options: each } } : {}),
      ...(shut !== undefined ? { cantVote: S.closed } : {}),
    };
  };
  const find = (pollId: string): MockPoll => {
    const p = polls.find((x) => x.id === pollId);
    if (!p) return fail(404, S.notFound);
    try { deps.room(p.roomId); } catch { return fail(404, S.notFound); }
    return p;
  };

  const api: PollsApi = {
    async listPolls(roomId) {
      await deps.wait(); deps.requireSession();
      deps.room(roomId);
      const list = polls.filter((p) => p.roomId === roomId).sort((a, b) => b.createdAt - a.createdAt).slice(0, POLL_LIMITS.listMax);
      return { polls: list.map(view) } satisfies PollsPage;
    },
    async getPoll(pollId) {
      await deps.wait(); deps.requireSession();
      return view(find(pollId));
    },
    async createPoll(roomId, req: CreatePollRequest) {
      await deps.wait(); deps.requireSession();
      const room = deps.room(roomId);
      if (room.dm) fail(403, S.dmNoPolls);
      const qp = pollTextProblem(typeof req.question === "string" ? req.question : "", "question");
      if (qp) fail(400, qp);
      const options = Array.isArray(req.options) ? req.options : [];
      const op = pollOptionsProblem(options);
      if (op) fail(400, op);
      if (req.closesAt !== undefined) {
        const cp = pollClosesAtProblem(req.closesAt, now());
        if (cp) fail(400, cp);
      }
      if (req.choice !== undefined && req.choice !== "single") fail(400, S.multipleLater);
      if (polls.filter((p) => p.roomId === roomId && closedAt(p) === undefined).length >= POLL_LIMITS.openPerRoom) fail(409, S.tooManyOpen);
      const p: MockPoll = {
        id: newId("poll"), roomId, question: req.question.trim(), options: options.map((label) => ({ id: newId("opt"), label: label.trim() })),
        peopleOnly: req.peopleOnly === true, createdBy: deps.me(), createdAt: now(),
        ...(req.closesAt !== undefined ? { closesAt: Date.parse(req.closesAt) } : {}),
        votes: new Map(),
      };
      polls.push(p);
      deps.emit("poll.created", roomId, { pollId: p.id, roomId });
      return view(p);
    },
    async votePoll(pollId, optionId) {
      await deps.wait(); deps.requireSession();
      const p = find(pollId);
      if (!p.options.some((o) => o.id === optionId)) fail(400, S.badOption);
      if (closedAt(p) !== undefined) fail(409, S.closed);
      const me = keyOf(deps.me());
      if (p.votes.get(me) !== optionId) {
        p.votes.set(me, optionId);
        deps.emit("poll.updated", p.roomId, { pollId: p.id, roomId: p.roomId });
      }
      return view(p);
    },
    async closePoll(pollId) {
      await deps.wait(); deps.requireSession();
      const p = find(pollId);
      const role = deps.room(p.roomId).myRole;
      if (keyOf(p.createdBy) !== keyOf(deps.me()) && role !== "owner" && role !== "mod") fail(403, S.closeRights);
      if (closedAt(p) !== undefined) fail(409, S.closed);
      p.closedAt = now();
      p.closedBy = deps.me();
      deps.emit("poll.updated", p.roomId, { pollId: p.id, roomId: p.roomId });
      return view(p);
    },
  };
  return { api, polls };
}
