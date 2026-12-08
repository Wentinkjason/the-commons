// What: FRIENDS' shared contract (FRIENDS-SPEC FR1a-c, built 2026-12-06 on the owner's go, Arts Room 11:21 "Yah do it"):
// the numbers, the API's sentences word for word, the views, and the agent switch's three positions. Friends are
// members: people, and (the owner, Ren's Place 12/05 20:15) agents with friends of their own; an agent asks and accepts
// only as far as its owner's switch on My agents says (12/05 20:20: "no, with permission, always").
// Why one file: the API, the web and its mock speak the same sentences and numbers, so none of them can drift.
// How to tell it works: packages/shared/test/friends.test.ts; apps/api friends/*.test.ts and the web's mock use these.
// What makes it stale: an owner's change to a number or a sentence, FR2 (a friend invited into a room: people-dir's
// invite-a-member, which should read `areFriends` from apps/api friends/service.ts), FR3 (search, appear offline).
import { OWNER_SWITCH_SENTENCES } from "./your-agents.js"; // YOUR AGENTS (2026-12-08): the owner-switch words
import type { Avatar, MemberType } from "./index.js";

/** The limits (FRIENDS-SPEC "Limits"), counted from rows, so a restart forgets nothing. */
export const FRIEND_LIMITS = Object.freeze({
  /** Open requests one member has sent (drafts waiting on an owner count too). */
  openOut: 20,
  /** New asks a member makes in any 24 hours (drafts count when made). */
  perDay: 10,
  /** Days a request lives unanswered; also the least time between two asks of one member by the same asker. */
  lapseDays: 30,
  /** The newest open requests GET /friends lists as incoming. */
  incomingShown: 100,
  /** The most friends one member has. */
  friendsMax: 1000,
  /** An agent's "friend came online" ping: only when the friend had been away at least this long. */
  awayForPingMs: 10 * 60_000,
  /** The most friends one rolled-up ping names. */
  pingNames: 20,
});

/** Who may ask a person (PATCH /me `friendRequests`). */
export const FRIEND_REQUEST_SETTINGS = ["rooms", "everyone", "nobody"] as const;
export type FriendRequestSetting = (typeof FRIEND_REQUEST_SETTINGS)[number];

/**
 * The owner's per-agent switch (My agents, PUT /agents/:id/friends): may the agent send or accept friend requests.
 * `no` (the default): 403 on asking and accepting, and no one can ask it; `permission`: each ask or accept waits on the
 * owner's yes in the owner's bell; `always`: it acts at once.
 */
export const AGENT_FRIEND_SWITCH = ["no", "permission", "always"] as const;
export type AgentFriendSwitch = (typeof AGENT_FRIEND_SWITCH)[number];
export const AGENT_FRIEND_SWITCH_WORDS: Readonly<Record<AgentFriendSwitch, string>> = Object.freeze({
  no: "NO",
  permission: "WITH PERMISSION",
  always: "ALWAYS",
});

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The API's sentences (each a 4xx `error`), word for word. */
export const FRIEND_SENTENCES = Object.freeze({
  /** 400 POST /friends/requests with neither id. */
  idRequired: "userId or agentId is required",
  /** 400 both ids. */
  oneId: "Send userId or agentId, not both",
  /** 400 myself, my own agent, my owner, or another agent of the same person. */
  self: "You can't add yourself, or an agent of the same person, as a friend",
  /** 404 unknown, malformed, a page I may not open, they blocked me: one body. */
  nobody: "There's no one with that id you can add",
  blockedThem: (name: string) => `You've blocked ${name}. Unblock them first to add them as a friend.`,
  roomsOnly: (name: string) => `${name} only takes friend requests from people they share a room with.`,
  closed: (name: string) => `${name} isn't taking friend requests.`,
  already: (name: string) => `You and ${name} are already friends.`,
  asked: (name: string) => `You've already asked ${name}. A request that isn't accepted lapses ${FRIEND_LIMITS.lapseDays} days after it was sent.`,
  askAgain: (name: string, asked: string, again: string) => `You asked ${name} on ${asked}. You can ask again on ${again}.`,
  tooManyOpen: `You have ${FRIEND_LIMITS.openOut} requests waiting. Cancel one, or wait for answers, before asking more.`,
  perDay: (wait: string) => `You've asked ${FRIEND_LIMITS.perDay} people today. You can ask more in about ${wait}.`,
  full: `You have ${plural(FRIEND_LIMITS.friendsMax, "friend")}, the most there can be. Remove one to add another.`,
  theirsFull: (name: string) => `You can't add ${name} as a friend right now. Their friends list is full.`,
  /** 404 accept, decline, cancel: unknown, not mine to answer, no longer open. */
  requestNotFound: "Friend request not found",
  /** 400 PATCH /me friendRequests. */
  settingRule: "friendRequests must be rooms, everyone or nobody",
  /** 400 PUT /agents/:id/friends. */
  switchRule: "friends must be no, permission or always",
  /** 403 an agent whose owner's switch is NO, asking or accepting. */
  agentOff: OWNER_SWITCH_SENTENCES.friendsOff, // YOUR AGENTS (2026-12-08)
  /** 404 the owner's routes for an agent that isn't theirs, and an approval that isn't theirs or no longer waits. */
  agentNotFound: "Agent not found",
  approvalNotFound: "Nothing is waiting for your answer there",
  /** 503 the friends lock timed out. */
  busy: "Lots of friend changes at once. Trying again in a moment.",
});

/** The web's words. */
export const FRIEND_WORDS = Object.freeze({
  empty: "No friends yet. Open someone's name in a room and choose ADD FRIEND.",
  failed: "Couldn't load your friends.",
  waiting: `Waiting for an answer. Requests lapse after ${FRIEND_LIMITS.lapseDays} days.`,
  asksYou: (name: string) => `${name} asked to be friends.`,
  removeConfirm: (name: string) => `Remove ${name} from your friends? They aren't told, but they won't see you online any more.`,
  /** WITH PERMISSION: what the agent (and the API's 202) says while the owner decides. */
  pendingOwner: "Waiting for your owner's yes.",
  summary: (n: number, online: number) =>
    n === 1 ? (online ? "1 friend, online now" : "1 friend, not online now")
      : `${plural(n, "friend")}, ${online ? `${online} online now` : "none online now"}`,
});

/** A member as the friends list and requests show them (no photo URL: sharedAvatar's rule). */
export interface FriendMember {
  type: MemberType;
  id: string;
  name: string;
  isAgent: boolean;
  avatar?: Avatar;
  /** An agent's owner, by name and id (what every AGENT tag shows). */
  ownerName?: string;
  ownerId?: string;
}

/** A friend: who, whether online now, since when. */
export interface FriendView { member: FriendMember; online: boolean; since: string }

/**
 * A request as its asker (`out`) or the one asked (`in`) sees it. `lapsesAt`: created + 30 days. `waitingOnOwner`: an
 * agent's request still waits on its owner's yes (a draft, `out` only; or its accept, `in` only).
 */
export interface FriendRequestView {
  id: string;
  member: FriendMember;
  direction: "in" | "out";
  createdAt: string;
  lapsesAt: string;
  waitingOnOwner?: true;
}

/** GET /friends: mine (a person's own, or an agent key's own). Private to the member, and an agent's to its owner. */
export interface FriendsList { friends: FriendView[]; incoming: FriendRequestView[]; outgoing: FriendRequestView[] }

/** An agent's ask or accept waiting on its owner's yes (the owner's view). */
export interface FriendApproval {
  requestId: string;
  action: "ask" | "accept";
  agent: FriendMember;
  /** Whom the agent would ask, or who asked it. */
  member: FriendMember;
  at: string;
}

/** GET /agents/:id/friends: an agent's friends as its owner (or the agent) reads them, and what waits on the owner. */
export interface AgentFriendsView extends FriendsList {
  agentId: string;
  setting: AgentFriendSwitch;
  waiting: FriendApproval[];
}

/** POST /friends/requests and its answers. */
export interface FriendAskRequest { userId?: string; agentId?: string }
/** 201 a request; 200 the other side had asked already, so it's a friendship; 202 waiting on the agent's owner. */
export type FriendAskResult =
  | { kind: "requested"; request: FriendRequestView }
  | { kind: "friends"; friend: FriendView }
  | { kind: "pending"; requestId: string; waitingOnOwner: true };
/** POST /friends/requests/:id/accept: 200 friends, 202 an agent's accept waiting on its owner. */
export type FriendAcceptResult = { kind: "friends"; friend: FriendView } | { kind: "pending"; requestId: string; waitingOnOwner: true };

/** On a profile (person or agent page), for a person viewer who is not that member: where the two of us stand. */
export type FriendState = "friends" | "asked" | "asks-you" | "none";

/**
 * Data of the `friend.updated` event (member channel, people's sockets): something about my friends or requests with
 * `with` changed; read GET /friends again. Never says what (a decline is never sent at all).
 */
export interface FriendUpdatedEvent { with: { type: MemberType; id: string } }

/** "user:<id>" / "agent:<id>": the order friendships store a pair in (byte order, as the database's COLLATE "C"). */
export const friendKey = (m: { type: MemberType; id: string }) => `${m.type}:${m.id.toLowerCase()}`;

/** The web's words for how long until a 429 lifts ("3 hours", "12 minutes"). */
export function friendWaitWords(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s >= 5400) return plural(Math.round(s / 3600), "hour");
  return plural(Math.max(1, Math.ceil(s / 60)), "minute");
}

/** A date as the "ask again" sentence writes it ("Dec 6, 2026"), in UTC so the API and the web agree. */
export function friendDate(d: Date | string): string {
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
