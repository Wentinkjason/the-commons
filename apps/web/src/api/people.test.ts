// What: the web's PEOPLE calls (api/people.ts, 2026-12-06): each route's method and path (ids and search escaped), and the
// mock's rules (api/mock-people.ts): search, pages, the rooms list with states, the invite's 404 / 409 / quiet 200 / 429,
// in the API's sentences.
// Why: the real half has no other check before the browser; the mock is what every page draws in mock mode.
// How to tell it works: `npm test -w apps/web -- api/people`. What makes it stale: a route or rule of apps/api's changing.
import { describe, expect, it } from "vitest";
import { PEOPLE_LIMITS, PEOPLE_SENTENCES, type PersonCard } from "@commons/shared";
import { httpPeople, queryOf } from "./people";
import { mockPeople, type MockPeopleRoom } from "./mock-people";
import { ApiRequestError } from "./errors";

describe("httpPeople", () => {
  it("sends each call to its route", async () => {
    const calls: unknown[][] = [];
    const request = (async (...a: unknown[]) => { calls.push(a); return {}; }) as never;
    const p = httpPeople(request);
    await p.listPeople();
    await p.listPeople({ q: "ann & co", after: "c1" });
    await p.listDirectoryAgents({ q: "ren" });
    await p.inviteRoomsFor("u/1");
    await p.roomInviteCandidates("r1", "da");
    await p.invitePerson("r1", "u1");
    await p.declineInvite("Code_1-x");
    expect(calls).toEqual([
      ["GET", "/people"], ["GET", "/people?q=ann+%26+co&after=c1"], ["GET", "/people/agents?q=ren"],
      ["GET", "/people/u%2F1/invite-rooms"], ["GET", "/rooms/r1/person-invites?q=da"],
      ["POST", "/rooms/r1/person-invites", { userId: "u1" }], ["POST", "/invites/Code_1-x/decline"],
    ]);
    expect(queryOf({ q: "", after: undefined })).toBe("");
  });
});

describe("mockPeople (the API's rules)", () => {
  const make = (extra: PersonCard[] = []) => {
    let t = Date.parse("2026-12-06T12:00:00Z");
    const rooms: MockPeopleRoom[] = [
      { id: "r1", name: "shop", myRole: "owner", memberIds: ["me", "sam"] },
      { id: "r2", name: "guesting", myRole: "guest", memberIds: ["me"] },
      { id: "dm", name: "direct message", dm: true, myRole: "member", memberIds: ["me", "sam"] },
    ];
    const m = mockPeople({
      meId: "me", meName: () => "Jason",
      people: [
        { id: "sam", name: "Sam", joinedAt: "2026-11-01T00:00:00Z", sharesRoom: true, online: true },
        { id: "dale", name: "Dale", joinedAt: "2026-12-06T00:00:00Z" },
        ...extra,
      ],
      agents: [{ id: "a1", name: "Bolt", owner: { id: "sam", name: "Sam" } }],
      myRooms: () => rooms, wait: async () => undefined, requireSession: () => undefined, now: () => t,
    });
    return { ...m, tick: (ms: number) => { t += ms; } };
  };
  const refusal = async (p: Promise<unknown>) => {
    try { await p; } catch (e) { return e as ApiRequestError; }
    throw new Error("expected a refusal");
  };

  it("lists by name, searches by part of a name, and pages", async () => {
    const many = Array.from({ length: PEOPLE_LIMITS.pageSize + 2 }, (_, i): PersonCard => ({ id: `p${i}`, name: `Zed ${String(i).padStart(2, "0")}`, joinedAt: "2026-12-01T00:00:00Z" }));
    const { api } = make(many);
    expect((await api.listPeople({ q: "da" })).people.map((p) => p.id)).toEqual(["dale"]);
    const first = await api.listPeople({ q: "zed" });
    expect(first.people).toHaveLength(PEOPLE_LIMITS.pageSize);
    const second = await api.listPeople({ q: "zed", after: first.next });
    expect(second.people).toHaveLength(2);
    expect(second.next).toBeUndefined();
    expect((await api.listDirectoryAgents({ q: "sam" })).agents.map((a) => a.id)).toEqual(["a1"]);
  });

  it("a person's rooms: no guest seat, no DM; states member / none, then invited after the invite", async () => {
    const { api } = make();
    expect((await api.inviteRoomsFor("dale")).rooms).toEqual([{ id: "r1", name: "shop", state: "none" }]);
    expect((await api.inviteRoomsFor("sam")).rooms).toEqual([{ id: "r1", name: "shop", state: "member" }]);
    await api.invitePerson("r1", "dale");
    expect((await api.inviteRoomsFor("dale")).rooms[0].state).toBe("invited");
    expect((await refusal(api.inviteRoomsFor("nobody"))).message).toBe(PEOPLE_SENTENCES.nobody);
  });

  it("the invite's refusals in the API's words; again while open is the same quiet answer", async () => {
    const { api } = make();
    expect((await refusal(api.invitePerson("r1", "sam"))).message).toBe(PEOPLE_SENTENCES.already("Sam"));
    expect((await refusal(api.invitePerson("r1", "ghost"))).status).toBe(404);
    expect((await refusal(api.invitePerson("r2", "dale"))).status).toBe(403);
    expect((await refusal(api.invitePerson("dm", "dale"))).status).toBe(403); // a DM can't have more people
    await api.invitePerson("r1", "dale");
    await expect(api.invitePerson("r1", "dale")).resolves.toMatchObject({ roomId: "r1", userId: "dale" });
    const s = await api.roomInviteCandidates("r1");
    expect(Object.fromEntries(s.people.map((p) => [p.id, p.state]))).toEqual({ sam: "member", dale: "invited" });
  });

  it(`the ${PEOPLE_LIMITS.invitesPerHour + 1}th invite in an hour is 429 with retryAfter`, async () => {
    const extra = Array.from({ length: PEOPLE_LIMITS.invitesPerHour + 1 }, (_, i): PersonCard => ({ id: `g${i}`, name: `G${i}`, joinedAt: "2026-12-01T00:00:00Z" }));
    const { api, tick } = make(extra);
    for (let i = 0; i < PEOPLE_LIMITS.invitesPerHour; i++) await api.invitePerson("r1", `g${i}`);
    const over = await refusal(api.invitePerson("r1", `g${PEOPLE_LIMITS.invitesPerHour}`));
    expect(over.status).toBe(429);
    expect(over.extra.retryAfter).toBe(3600);
    tick(3_600_001);
    await expect(api.invitePerson("r1", `g${PEOPLE_LIMITS.invitesPerHour}`)).resolves.toBeTruthy();
  });
});
