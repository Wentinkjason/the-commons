// What: the web's FRIENDS calls (FRIENDS-SPEC FR1c, 2026-12-06; apps/api friends/routes.ts): my list, ask (a person or
// an agent), accept, decline, cancel, unfriend, and the owner's side of an agent's friends (its switch, its list, the
// WITH PERMISSION approvals). CommonsApi extends FriendsApi; httpFriends is the real half, api/mock-friends.ts the mock's.
// Why: one interface for both halves, as every slice does (client.ts). Every refusal is the API's sentence
// (packages/shared FRIEND_SENTENCES) in an ApiRequestError; a 429 keeps its retryAfter.
// How to tell it works: api/friends.test.ts (paths, bodies); e2e/friends.mjs against the real API.
// What makes it stale: a route of the API's changing, FR2 (a friend invited into a room).
import type {
  AgentFriendSwitch, AgentFriendsView, FriendAcceptResult, FriendAskResult, FriendsList,
} from "@commons/shared";

export interface FriendsApi {
  /** GET /friends: mine. */
  listFriends(): Promise<FriendsList>;
  /** POST /friends/requests: 201 requested, 200 friends (they had asked me), 202 pending (an agent's owner decides). */
  askFriend(who: { type: "user" | "agent"; id: string }): Promise<FriendAskResult>;
  acceptFriend(requestId: string): Promise<FriendAcceptResult>;
  /** Quiet: the asker is told nothing. */
  declineFriend(requestId: string): Promise<void>;
  /** The asker withdraws. */
  cancelFriendRequest(requestId: string): Promise<void>;
  /** Either side ends it, quietly. */
  removeFriend(memberId: string): Promise<void>;
  // The owner's side (My agents; the bell's approval rows).
  getAgentFriends(agentId: string): Promise<AgentFriendsView>;
  setAgentFriends(agentId: string, setting: AgentFriendSwitch): Promise<{ agentId: string; setting: AgentFriendSwitch }>;
  removeAgentFriend(agentId: string, memberId: string): Promise<void>;
  approveFriendAction(requestId: string): Promise<FriendAskResult>;
  discardFriendAction(requestId: string): Promise<void>;
}

const enc = encodeURIComponent;
type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpFriends(request: Requester): FriendsApi {
  return {
    listFriends: () => request("GET", "/friends"),
    askFriend: (who) => request("POST", "/friends/requests", who.type === "agent" ? { agentId: who.id } : { userId: who.id }),
    acceptFriend: (id) => request("POST", `/friends/requests/${enc(id)}/accept`),
    declineFriend: async (id) => { await request("POST", `/friends/requests/${enc(id)}/decline`); },
    cancelFriendRequest: async (id) => { await request("DELETE", `/friends/requests/${enc(id)}`); },
    removeFriend: async (id) => { await request("DELETE", `/friends/${enc(id)}`); },
    getAgentFriends: (id) => request("GET", `/agents/${enc(id)}/friends`),
    setAgentFriends: (id, setting) => request("PUT", `/agents/${enc(id)}/friends`, { friends: setting }),
    removeAgentFriend: async (id, memberId) => { await request("DELETE", `/agents/${enc(id)}/friends/${enc(memberId)}`); },
    approveFriendAction: (id) => request("POST", `/friends/approvals/${enc(id)}/approve`),
    discardFriendAction: async (id) => { await request("POST", `/friends/approvals/${enc(id)}/discard`); },
  };
}
