// What: FRIENDS' pure rules (friends-state.ts, friend-bell.ts) and the mock's friends (api/mock-friends.ts): a friend's
// presence event moves its dot and re-sorts, an event during a read survives its answer, the summary line, the
// button's starting state, the bell's words and buttons, and the mock's rules and sentences.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the API's rules or words changing.
import { describe, expect, it } from "vitest";
import { FRIEND_SENTENCES as S, type FriendMember, type FriendsList, type FriendView, type NotificationView } from "@commons/shared";
import { applyFriendPresence, buttonState, friendsSummary, replayOnto, sortFriends } from "./friends-state";
import { friendActions, friendHref, friendLine } from "./friend-bell";
import { mockFriends } from "../api/mock-friends";
import { ApiRequestError } from "../api/errors";

const m = (id: string, name: string, isAgent = false): FriendMember => ({ type: isAgent ? "agent" : "user", id, name, isAgent });
const f = (id: string, name: string, online: boolean): FriendView => ({ member: m(id, name), online, since: "2026-12-01T00:00:00.000Z" });
const list = (...friends: FriendView[]): FriendsList => ({ friends: sortFriends(friends), incoming: [], outgoing: [] });
const pres = (id: string, name: string, online: boolean, friend = true) => ({ member: { type: "user" as const, id, name, isAgent: false }, online, friend, room: false });

describe("the list", () => {
  it("online first, then by name", () => {
    expect(sortFriends([f("1", "zed", true), f("2", "Amy", false), f("3", "bo", true)]).map((x) => x.member.name)).toEqual(["bo", "zed", "Amy"]);
  });
  it("a friend's event moves the dot and re-sorts; a non-friend event or one not sent for friendship changes nothing", () => {
    const l = list(f("1", "Amy", false), f("2", "Bo", true));
    const on = applyFriendPresence(l, pres("1", "Amy", true));
    expect(on.friends.map((x) => [x.member.name, x.online])).toEqual([["Amy", true], ["Bo", true]]);
    expect(applyFriendPresence(l, pres("9", "Stranger", true))).toBe(l);
    expect(applyFriendPresence(l, pres("1", "Amy", true, false))).toBe(l);
    expect(applyFriendPresence(on, pres("1", "Amy", true))).toBe(on);
  });
  it("an event heard while a read was out survives its answer", () => {
    const answer = list(f("1", "Amy", false));
    expect(replayOnto(answer, [pres("1", "Amy", true)]).friends[0].online).toBe(true);
  });
  it("the summary line", () => {
    expect(friendsSummary(list(f("1", "A", true), f("2", "B", false), f("3", "C", true)))).toBe("3 friends, 2 online now");
    expect(friendsSummary(list(f("1", "A", true)))).toBe("1 friend, online now");
    expect(friendsSummary(list(f("1", "A", false), f("2", "B", false)))).toBe("2 friends, none online now");
  });
  it("the button's state from a profile", () => {
    expect(buttonState(undefined, undefined)).toBeNull();
    expect(buttonState("none", undefined)).toEqual({ kind: "add" });
    expect(buttonState("asked", "r1")).toEqual({ kind: "requested", requestId: "r1" });
    expect(buttonState("asks-you", "r1")).toEqual({ kind: "asks-you", requestId: "r1" });
    expect(buttonState("friends", undefined)).toEqual({ kind: "friends" });
  });
});

describe("the bell", () => {
  const base = { id: "n1", createdAt: "2026-12-06T00:00:00.000Z" };
  const sam = { type: "user" as const, id: "u_sam", name: "Sam", isAgent: false };
  it("friend.request: asked (ACCEPT / NOT NOW), accepted, declined, closed", () => {
    const open: NotificationView = { ...base, kind: "friend.request", by: sam, friendRequestId: "r1", friendState: "open" };
    expect(friendLine(open)).toEqual({ who: "Sam", did: "asked to be", where: "friends" });
    expect(friendActions(open)).toBe("answer");
    expect(friendHref(open)).toBe("/u/u_sam");
    expect(friendLine({ ...open, friendState: "accepted" })).toEqual({ who: "You and", did: "Sam", where: "are friends" });
    expect(friendActions({ ...open, friendState: "accepted" })).toBeNull();
    expect(friendLine({ ...open, friendState: "declined" })).toEqual({ who: "You", did: "didn't add", where: "Sam" });
    expect(friendLine({ ...base, kind: "friend.request", closed: true })).toEqual({ who: "This request", did: "is", where: "no longer open" });
    expect(friendHref({ ...base, kind: "friend.request", closed: true })).toBeNull();
  });
  it("friend.accepted, friend.approval (APPROVE / DISCARD while waiting), friend.online", () => {
    expect(friendLine({ ...base, kind: "friend.accepted", by: sam })).toEqual({ who: "Sam", did: "accepted your", where: "friend request" });
    const kit = { type: "agent" as const, id: "a_kit", name: "Kit", isAgent: true };
    const ap: NotificationView = { ...base, kind: "friend.approval", agent: kit, subject: sam, friendRequestId: "r1", friendAction: "ask", requestState: "waiting" };
    expect(friendLine(ap)).toEqual({ who: "Your agent Kit", did: "wants to ask", where: "Sam to be friends" });
    expect(friendActions(ap)).toBe("approve");
    expect(friendHref(ap)).toBe("/agents");
    expect(friendLine({ ...ap, friendAction: "accept", requestState: "approved" })).toEqual({ who: "Your agent Kit", did: "wants to accept", where: "Sam's friend request (approved)" });
    expect(friendActions({ ...ap, requestState: "declined" })).toBeNull();
    expect(friendLine({ ...base, kind: "friend.online", members: [sam, { ...sam, id: "u2", name: "Bo" }] })).toEqual({ who: "Bo and 1 more", did: "came", where: "online" });
  });
});

describe("mockFriends (the API's rules)", () => {
  const people: Record<string, FriendMember> = { u_a: m("u_a", "Amy"), u_b: m("u_b", "Bo"), u_c: m("u_c", "Cy") };
  const make = () => mockFriends({
    meId: "u_me", member: (_t, id) => people[id], online: (id) => id === "u_a", myAgentIds: () => ["a_mine"],
    wait: async () => undefined, requireSession: () => undefined,
    seed: { friends: [people.u_a], from: people.u_b },
  });
  const status = (p: Promise<unknown>) => p.then(() => "ok", (e: ApiRequestError) => `${e.status} ${e.message}`);
  it("seeds, asks, the mutual ask, accept, decline, cancel, unfriend, and the sentences", async () => {
    const { api, decorate } = make();
    const l = await api.listFriends();
    expect(l.friends.map((x) => [x.member.id, x.online])).toEqual([["u_a", true]]);
    expect(l.incoming.map((r) => r.member.id)).toEqual(["u_b"]);
    expect(await status(api.askFriend({ type: "user", id: "u_me" }))).toBe(`400 ${S.self}`);
    expect(await status(api.askFriend({ type: "agent", id: "a_mine" }))).toBe(`400 ${S.self}`);
    expect(await status(api.askFriend({ type: "user", id: "u_zz" }))).toBe(`404 ${S.nobody}`);
    expect(await status(api.askFriend({ type: "user", id: "u_a" }))).toBe(`409 ${S.already("Amy")}`);
    const asked = await api.askFriend({ type: "user", id: "u_c" });
    expect(asked.kind).toBe("requested");
    expect(await status(api.askFriend({ type: "user", id: "u_c" }))).toBe(`409 ${S.asked("Cy")}`);
    expect((await api.askFriend({ type: "user", id: "u_b" })).kind).toBe("friends"); // Bo had asked me
    expect(decorate({ kind: "person", id: "u_b" } as never)).toMatchObject({ friend: "friends" });
    expect(decorate({ kind: "person", id: "u_c" } as never)).toMatchObject({ friend: "asked" });
    if (asked.kind === "requested") await api.cancelFriendRequest(asked.request.id);
    expect(decorate({ kind: "person", id: "u_c" } as never)).toMatchObject({ friend: "none" });
    await api.removeFriend("u_a");
    expect((await api.listFriends()).friends.map((x) => x.member.id)).toEqual(["u_b"]);
    expect(await status(api.setAgentFriends("a_mine", "sometimes" as never))).toBe(`400 ${S.switchRule}`);
    expect(await api.setAgentFriends("a_mine", "always")).toEqual({ agentId: "a_mine", setting: "always" });
    expect((await api.getAgentFriends("a_mine")).setting).toBe("always");
    expect(await status(api.getAgentFriends("a_other"))).toBe(`404 ${S.agentNotFound}`);
  });
});
