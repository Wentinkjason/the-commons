// What: the web's calls for POLLS (2026-12-05; apps/api polls/routes.ts): a room's polls, one poll, make one, vote (or
// change a vote), close one. CommonsApi extends PollsApi; httpPolls is the real half, api/mock-polls.ts the mock's.
// Why: one interface for both halves, as every slice does (client.ts). Every refusal is the API's sentence (packages/shared
// POLL_SENTENCES) in an ApiRequestError.
// How to tell it works: api/polls.test.ts (methods, paths and bodies; the mock's rules); e2e/polls.mjs against the real API.
// What makes it stale: multiple choice (the vote takes a list), a route of the API's changing.
import type { CreatePollRequest, PollView, PollsPage } from "@commons/shared";

export interface PollsApi {
  /** GET /rooms/:id/polls: the room's polls, newest first (at most POLL_LIMITS.listMax), open and closed alike. */
  listPolls(roomId: string): Promise<PollsPage>;
  /** GET /polls/:id: one poll as I may see it (results once I voted and it has 3 votes, or once it is closed). */
  getPoll(pollId: string): Promise<PollView>;
  /** POST /rooms/:id/polls (201): any member who may post; never in a DM. */
  createPoll(roomId: string, req: CreatePollRequest): Promise<PollView>;
  /** PUT /polls/:id/vote: my vote, or a change of it while the poll is open. Answers the poll with its results. */
  votePoll(pollId: string, optionId: string): Promise<PollView>;
  /** POST /polls/:id/close: the poll's creator, the room owner or a mod. */
  closePoll(pollId: string): Promise<PollView>;
}

const enc = encodeURIComponent;
type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpPolls(request: Requester): PollsApi {
  return {
    listPolls: (roomId) => request("GET", `/rooms/${enc(roomId)}/polls`),
    getPoll: (pollId) => request("GET", `/polls/${enc(pollId)}`),
    createPoll: (roomId, req) => request("POST", `/rooms/${enc(roomId)}/polls`, req),
    votePoll: (pollId, optionId) => request("PUT", `/polls/${enc(pollId)}/vote`, { optionId }),
    closePoll: (pollId) => request("POST", `/polls/${enc(pollId)}/close`),
  };
}
