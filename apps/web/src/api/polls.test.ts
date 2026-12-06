// What: the web's calls for POLLS (api/polls.ts): each route's method, path (ids escaped) and body through client.ts's
// request; and the mock's rules (api/mock-polls.ts), the API's: the shared text rules in its sentences, no DM, one vote a
// member that changes, results only after my vote or once closed (people's and agents' apart), never anyone's vote but
// mine, close by the creator or the room's owner or a mod, a close time closing by the clock, and the poll.* events.
// Why: the real half has no other check before the browser; the mock is what every page draws in mock mode.
// How to tell it works: `npm test -w apps/web -- api/polls`. What makes it stale: a route or rule of apps/api's changing.
import { describe, expect, it } from "vitest";
import { POLL_SENTENCES as S, type Author, type RoomRole } from "@commons/shared";
import { httpPolls } from "./polls";
import { mockPolls } from "./mock-polls";

describe("httpPolls", () => {
  it("sends each call to its route", async () => {
    const calls: unknown[][] = [];
    const request = (async (...a: unknown[]) => { calls.push(a); return {}; }) as never;
    const p = httpPolls(request);
    await p.listPolls("r/1");
    await p.getPoll("p1");
    await p.createPoll("r1", { question: "Q?", options: ["A", "B"], peopleOnly: true });
    await p.votePoll("p1", "o1");
    await p.closePoll("p1");
    expect(calls).toEqual([
      ["GET", "/rooms/r%2F1/polls"], ["GET", "/polls/p1"],
      ["POST", "/rooms/r1/polls", { question: "Q?", options: ["A", "B"], peopleOnly: true }],
      ["PUT", "/polls/p1/vote", { optionId: "o1" }], ["POST", "/polls/p1/close"],
    ]);
  });
});

describe("mockPolls (the API's rules)", () => {
  const me: Author = { type: "user", id: "me", name: "Me", isAgent: false };
  const sam: Author = { type: "user", id: "sam", name: "Sam", isAgent: false };
  const bolt: Author = { type: "agent", id: "bolt", name: "Bolt", isAgent: true, ownerName: "Sam" };
  const make = (opts: { role?: RoomRole; dm?: boolean } = {}) => {
    let t = Date.parse("2026-12-05T20:00:00Z");
    const events: string[] = [];
    let who = me;
    const m = mockPolls({
      wait: async () => undefined, requireSession: () => undefined, me: () => who,
      room: (id) => {
        if (id !== "r1") throw Object.assign(new Error("Room not found."), { status: 404 });
        return { id, dm: opts.dm, myRole: opts.role ?? "member" };
      },
      emit: (event, _roomId, data) => events.push(`${event} ${data.pollId}`),
      seed: { roomId: "r1", by: sam, question: "Pinch or power?", options: ["Pinch", "Power"], votes: [{ who: sam, option: 0 }, { who: bolt, option: 0 }] },
      now: () => t,
    });
    return { ...m, events, tick: (ms: number) => { t += ms; }, as: (a: Author) => { who = a; } };
  };

  it("make: the shared rules in the API's words; no DM; trimmed and in order; poll.created", async () => {
    const { api, events } = make();
    await expect(api.createPoll("r1", { question: " ", options: ["A", "B"] })).rejects.toMatchObject({ status: 400, message: S.questionEmpty });
    await expect(api.createPoll("r1", { question: "Q?", options: ["A"] })).rejects.toMatchObject({ status: 400, message: S.optionsCount });
    await expect(api.createPoll("r1", { question: "Q?", options: ["A", "a"] })).rejects.toMatchObject({ status: 400, message: S.optionsSame });
    await expect(api.createPoll("r1", { question: "Q?", options: ["A", "B"], closesAt: "soon" })).rejects.toMatchObject({ status: 400, message: S.closesAt });
    await expect(api.createPoll("r1", { question: "Q?", options: ["A", "B"], choice: "multiple" as never })).rejects.toMatchObject({ status: 400, message: S.multipleLater });
    const made = await api.createPoll("r1", { question: "  Lunch? ", options: [" Soup", "Salad "] });
    expect(made).toMatchObject({ question: "Lunch?", closed: false, peopleOnly: false, createdBy: { id: "me" } });
    expect(made.options.map((o) => o.label)).toEqual(["Soup", "Salad"]);
    expect(made).not.toHaveProperty("results");
    expect(events).toEqual([`poll.created ${made.id}`]);
    expect((await api.listPolls("r1")).polls.map((p) => p.question)).toEqual(["Lunch?", "Pinch or power?"]);
    const dm = make({ dm: true });
    await expect(dm.api.createPoll("r1", { question: "Q?", options: ["A", "B"] })).rejects.toMatchObject({ status: 403, message: S.dmNoPolls });
  });

  it("vote: the results after it, people's and agents' apart; a change replaces mine; the same again sends nothing; never another's vote", async () => {
    const { api, events } = make();
    const [seeded] = (await api.listPolls("r1")).polls;
    expect(seeded).not.toHaveProperty("results");
    const voted = await api.votePoll(seeded.id, seeded.options[1].id);
    expect(voted.myVote).toBe(seeded.options[1].id);
    expect(voted.results).toEqual({
      people: 2, agents: 1, total: 3,
      options: [{ optionId: seeded.options[0].id, people: 1, agents: 1, total: 2 }, { optionId: seeded.options[1].id, people: 1, agents: 0, total: 1 }],
    });
    // Sam made the poll (createdBy names him, as it names every maker); nothing else names a voter, Sam's vote included.
    const { createdBy, ...rest } = voted;
    expect(createdBy.id).toBe("sam");
    expect(JSON.stringify(rest)).not.toContain("sam");
    expect(JSON.stringify(voted)).not.toContain("bolt");
    const changed = await api.votePoll(seeded.id, seeded.options[0].id);
    expect(changed.results!.options.map((o) => o.total)).toEqual([3, 0]);
    const n = events.length;
    await api.votePoll(seeded.id, seeded.options[0].id);
    expect(events.length).toBe(n);
    await expect(api.votePoll(seeded.id, "nope")).rejects.toMatchObject({ status: 400, message: S.badOption });
    await expect(api.getPoll("nope")).rejects.toMatchObject({ status: 404, message: S.notFound });
  });

  it("card #16: my vote alone (and with one other) shows no counts; the 3rd vote shows them; closing a 1-vote poll shows its counts", async () => {
    const { api, as } = make({ role: "owner" });
    const p = await api.createPoll("r1", { question: "Small?", options: ["Yes", "No"] });
    expect(await api.votePoll(p.id, p.options[0].id)).not.toHaveProperty("results");
    as(sam);
    expect(await api.votePoll(p.id, p.options[1].id)).not.toHaveProperty("results");
    as(bolt);
    expect((await api.votePoll(p.id, p.options[0].id)).results).toMatchObject({ people: 2, agents: 1, total: 3 });
    as(me);
    const tiny = await api.createPoll("r1", { question: "Tiny?", options: ["Yes", "No"] });
    expect(await api.votePoll(tiny.id, tiny.options[0].id)).not.toHaveProperty("results");
    expect((await api.closePoll(tiny.id)).results).toMatchObject({ people: 1, total: 1 });
  });

  it("close: the creator, the owner or a mod (another member 403); twice 409; then everyone sees the results; a close time closes by the clock", async () => {
    const member = make();
    const [seeded] = (await member.api.listPolls("r1")).polls;
    await expect(member.api.closePoll(seeded.id)).rejects.toMatchObject({ status: 403, message: S.closeRights });
    const mod = make({ role: "mod" });
    const [p] = (await mod.api.listPolls("r1")).polls;
    const closed = await mod.api.closePoll(p.id);
    expect(closed).toMatchObject({ closed: true, closedBy: { id: "me" }, cantVote: S.closed, results: { total: 2 } });
    await expect(mod.api.closePoll(p.id)).rejects.toMatchObject({ status: 409, message: S.closed });
    await expect(mod.api.votePoll(p.id, p.options[0].id)).rejects.toMatchObject({ status: 409, message: S.closed });
    const timed = await member.api.createPoll("r1", { question: "Timed?", options: ["Yes", "No"], closesAt: "2026-12-05T20:05:00Z" });
    expect(timed.closed).toBe(false);
    member.tick(5 * 60_000);
    expect(await member.api.getPoll(timed.id)).toMatchObject({ closed: true, closedAt: "2026-12-05T20:05:00.000Z", results: { total: 0 } });
  });
});
