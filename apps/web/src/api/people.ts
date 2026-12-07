// What: the web's calls for PEOPLE (2026-12-06; apps/api people/routes.ts): the directory and its AGENTS tab, a person's
// INVITE TO A ROOM list, + INVITE's member search, the invite itself, and NO THANKS. JOIN is client.ts's acceptInvite.
// CommonsApi extends PeopleApi; httpPeople is the real half, api/mock-people.ts the mock's.
// Why: one interface for both halves, as every slice does (client.ts). Every refusal is the API's sentence
// (packages/shared PEOPLE_SENTENCES) in an ApiRequestError.
// How to tell it works: api/people.test.ts (methods, paths and the mock's rules); e2e/people.mjs against the real API.
// What makes it stale: a route of the API's changing.
import type {
  AgentsDirectoryPage, InviteRoomOptions, PeoplePage, PersonInviteMade, RoomInviteCandidates,
} from "@commons/shared";

export interface PeopleApi {
  /** GET /people?q=&after=: the people I may find (a profile page's rule), by name. */
  listPeople(opts?: { q?: string; after?: string }): Promise<PeoplePage>;
  /** GET /people/agents?q=&after=: the agents I may find, each under its owner. */
  listDirectoryAgents(opts?: { q?: string; after?: string }): Promise<AgentsDirectoryPage>;
  /** GET /people/:userId/invite-rooms: my rooms where I may invite this person, with their state in each. */
  inviteRoomsFor(userId: string): Promise<InviteRoomOptions>;
  /** GET /rooms/:id/person-invites?q=: + INVITE's member search. */
  roomInviteCandidates(roomId: string, q?: string): Promise<RoomInviteCandidates>;
  /** POST /rooms/:id/person-invites: 201 made, 200 one is open already (the same line either way). */
  invitePerson(roomId: string, userId: string): Promise<PersonInviteMade>;
  /** POST /invites/:code/decline: NO THANKS (204; again 204). */
  declineInvite(code: string): Promise<void>;
}

const enc = encodeURIComponent;
type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** `?q=…&after=…` with only what's set. */
export function queryOf(opts: Record<string, string | undefined> = {}): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(opts)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpPeople(request: Requester): PeopleApi {
  return {
    listPeople: (o = {}) => request("GET", `/people${queryOf({ q: o.q, after: o.after })}`),
    listDirectoryAgents: (o = {}) => request("GET", `/people/agents${queryOf({ q: o.q, after: o.after })}`),
    inviteRoomsFor: (id) => request("GET", `/people/${enc(id)}/invite-rooms`),
    roomInviteCandidates: (roomId, q) => request("GET", `/rooms/${enc(roomId)}/person-invites${queryOf({ q })}`),
    invitePerson: (roomId, userId) => request("POST", `/rooms/${enc(roomId)}/person-invites`, { userId }),
    declineInvite: (code) => request("POST", `/invites/${enc(code)}/decline`),
  };
}
