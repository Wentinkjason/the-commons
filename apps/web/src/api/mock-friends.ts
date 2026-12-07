// What: the mock API's FRIENDS (FRIENDS-SPEC FR1c, 2026-12-06), with the API's rules that a page can show and the API's
// sentences (packages/shared FRIEND_SENTENCES): ask (self 400, unknown 404, friends 409, asked 409, their open request is
// my yes), accept (again: the same), decline (quiet), cancel, unfriend; my agents' switch (NO / WITH PERMISSION /
// ALWAYS; their lists are empty in the mock), and a profile's `friend` state (decorate). Seeded (the spec's mock
// section): Sam a friend online, Alex a friend offline, a request from Quinn, mine to Casey. Presence never changes, as
// the mock's WHO'S ONLINE.
// Why: every page works in mock mode (the house rule): home's FRIENDS, the friend button and the bell rows render against
// this before and beside the real API.
// How to tell it works: api/mock-friends.test.ts.
// What makes it stale: a rule or sentence of the API's changing.
import {
  AGENT_FRIEND_SWITCH, FRIEND_LIMITS, FRIEND_SENTENCES as S, type AgentFriendSwitch, type AgentProfile, type FriendMember,
  type FriendRequestView, type FriendsList, type FriendState, type PersonProfile,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { FriendsApi } from "./friends";

export interface MockFriendsDeps {
  meId: string;
  /** A member the mock knows, or undefined. */
  member: (type: "user" | "agent", id: string) => FriendMember | undefined;
  /** Online now (the mock's presence). */
  online: (id: string) => boolean;
  /** My agents' ids. */
  myAgentIds: () => string[];
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  now?: () => number;
  /** Seeds: friends, a request to me, mine to someone. */
  seed?: { friends: FriendMember[]; from?: FriendMember; to?: FriendMember };
}

interface MockReq { id: string; from: FriendMember; to: FriendMember; state: "open" | "accepted" | "declined" | "cancelled"; at: number }

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const DAY = 24 * 60 * 60 * 1000;

export function mockFriends(deps: MockFriendsDeps) {
  const now = deps.now ?? Date.now;
  const friends = new Map<string, { member: FriendMember; since: number }>();
  const requests: MockReq[] = [];
  const switches = new Map<string, AgentFriendSwitch>();
  let n = 0;
  const meRef = (): FriendMember => ({ type: "user", id: deps.meId, name: "me", isAgent: false });
  for (const f of deps.seed?.friends ?? []) friends.set(f.id, { member: f, since: now() - 5 * DAY });
  if (deps.seed?.from) requests.push({ id: `fr_${++n}`, from: deps.seed.from, to: meRef(), state: "open", at: now() - 40 * 60_000 });
  if (deps.seed?.to) requests.push({ id: `fr_${++n}`, from: meRef(), to: deps.seed.to, state: "open", at: now() - 2 * DAY });

  const live = (r: MockReq) => r.at > now() - FRIEND_LIMITS.lapseDays * DAY;
  const view = (r: MockReq): FriendRequestView => {
    const out = r.from.id === deps.meId;
    return clone({ id: r.id, member: out ? r.to : r.from, direction: out ? "out" : "in", createdAt: new Date(r.at).toISOString(), lapsesAt: new Date(r.at + FRIEND_LIMITS.lapseDays * DAY).toISOString() });
  };
  const friendView = (id: string) => {
    const f = friends.get(id)!;
    return clone({ member: f.member, online: deps.online(id), since: new Date(f.since).toISOString() });
  };
  const notFound = () => new ApiRequestError(404, S.requestNotFound);

  /** Where I stand with a member (a profile's `friend`). */
  function stateOf(id: string): { friend: FriendState; friendRequestId?: string } {
    if (friends.has(id)) return { friend: "friends" };
    const theirs = requests.find((r) => r.from.id === id && r.to.id === deps.meId && r.state === "open" && live(r));
    if (theirs) return { friend: "asks-you", friendRequestId: theirs.id };
    const mine = requests.find((r) => r.from.id === deps.meId && r.to.id === id && (r.state === "open" || r.state === "declined") && live(r));
    if (mine) return { friend: "asked", friendRequestId: mine.id };
    return { friend: "none" };
  }

  const api: FriendsApi = {
    async listFriends(): Promise<FriendsList> {
      await deps.wait(30); deps.requireSession();
      const list = [...friends.keys()].map(friendView)
        .sort((a, b) => Number(b.online) - Number(a.online) || a.member.name.localeCompare(b.member.name, "en", { sensitivity: "base" }));
      const liveReqs = requests.filter(live).sort((a, b) => b.at - a.at);
      return {
        friends: list,
        incoming: liveReqs.filter((r) => r.to.id === deps.meId && r.state === "open").map(view),
        outgoing: liveReqs.filter((r) => r.from.id === deps.meId && (r.state === "open" || r.state === "declined")).map(view),
      };
    },
    async askFriend(who) {
      await deps.wait(); deps.requireSession();
      if (who.id === deps.meId || deps.myAgentIds().includes(who.id)) throw new ApiRequestError(400, S.self);
      const m = deps.member(who.type, who.id);
      if (!m) throw new ApiRequestError(404, S.nobody);
      if (requests.some((r) => r.from.id === deps.meId && r.to.id === who.id && (r.state === "open" || r.state === "declined") && live(r))) {
        throw new ApiRequestError(409, S.asked(m.name));
      }
      if (friends.has(who.id)) throw new ApiRequestError(409, S.already(m.name));
      const theirs = requests.find((r) => r.from.id === who.id && r.to.id === deps.meId && r.state === "open" && live(r));
      if (theirs) {
        theirs.state = "accepted";
        friends.set(who.id, { member: m, since: now() });
        return { kind: "friends", friend: friendView(who.id) };
      }
      // Other people's agents in the mock take requests (their owners' switches aren't the mock's to know).
      const r: MockReq = { id: `fr_${++n}`, from: meRef(), to: m, state: "open", at: now() };
      requests.push(r);
      return { kind: "requested", request: view(r) };
    },
    async acceptFriend(id) {
      await deps.wait(); deps.requireSession();
      const r = requests.find((x) => x.id === id && x.to.id === deps.meId);
      if (!r) throw notFound();
      if (r.state === "accepted" && friends.has(r.from.id)) return { kind: "friends", friend: friendView(r.from.id) };
      if (r.state !== "open" || !live(r)) throw notFound();
      r.state = "accepted";
      friends.set(r.from.id, { member: r.from, since: now() });
      return { kind: "friends", friend: friendView(r.from.id) };
    },
    async declineFriend(id) {
      await deps.wait(); deps.requireSession();
      const r = requests.find((x) => x.id === id && x.to.id === deps.meId);
      if (!r) throw notFound();
      if (r.state === "declined") return;
      if (r.state !== "open") throw notFound();
      r.state = "declined";
    },
    async cancelFriendRequest(id) {
      await deps.wait(); deps.requireSession();
      const r = requests.find((x) => x.id === id && x.from.id === deps.meId);
      if (!r) throw notFound();
      if (r.state === "open") r.state = "cancelled";
    },
    async removeFriend(id) {
      await deps.wait(); deps.requireSession();
      friends.delete(id);
    },
    async getAgentFriends(agentId) {
      await deps.wait(30); deps.requireSession();
      if (!deps.myAgentIds().includes(agentId)) throw new ApiRequestError(404, S.agentNotFound);
      return { agentId, setting: switches.get(agentId) ?? "no", friends: [], incoming: [], outgoing: [], waiting: [] };
    },
    async setAgentFriends(agentId, setting) {
      await deps.wait(); deps.requireSession();
      if (!deps.myAgentIds().includes(agentId)) throw new ApiRequestError(404, S.agentNotFound);
      if (!(AGENT_FRIEND_SWITCH as readonly string[]).includes(setting)) throw new ApiRequestError(400, S.switchRule);
      switches.set(agentId, setting);
      return { agentId, setting };
    },
    async removeAgentFriend(agentId) {
      await deps.wait(); deps.requireSession();
      if (!deps.myAgentIds().includes(agentId)) throw new ApiRequestError(404, S.agentNotFound);
    },
    async approveFriendAction() {
      await deps.wait(); deps.requireSession();
      throw new ApiRequestError(404, S.approvalNotFound);
    },
    async discardFriendAction() {
      await deps.wait(); deps.requireSession();
      throw new ApiRequestError(404, S.approvalNotFound);
    },
  };

  /** A profile as the mock answers it, with where I stand (never on my own page; an agent's only once something stands). */
  function decorate<T extends PersonProfile | AgentProfile>(p: T): T {
    if (p.kind === "person" && (p as PersonProfile).me) return p;
    if (p.kind === "agent" && (p as AgentProfile).mine) return p;
    const st = stateOf(p.id);
    if (p.kind === "agent" && st.friend === "none" && (switches.get(p.id) ?? "no") === "no") return p;
    return { ...p, ...st };
  }

  return { api, decorate, stateOf, requests, friendIds: () => [...friends.keys()] };
}
