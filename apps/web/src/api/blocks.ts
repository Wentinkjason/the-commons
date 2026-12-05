// What: the web's calls for the owner's decisions of 2026-12-04 items 7 and 8 (apps/api blocks/routes.ts, dms/routes.ts):
// my block list, block and unblock a person, and the DM request inbox (who is waiting to message me, ACCEPT, DECLINE).
// POST /dms itself stays client.ts's openDm, which since item 8 may answer DmRequested (202) instead of the Room.
// CommonsApi extends BlocksApi; httpBlocks is the real half, api/mock-blocks.ts the mock's.
// Why: one interface for both halves, as every slice does (client.ts). Every refusal is the API's sentence
// (packages/shared BLOCK_SENTENCES, DM_REQUEST_SENTENCES) in an ApiRequestError.
// How to tell it works: api/blocks.test.ts (methods and paths); e2e/blocks.mjs against the real API.
// What makes it stale: a route of the API's changing, FRIENDS-SPEC's routes joining these.
import type { BlocksList, DmRequestsList, Room } from "@commons/shared";

export interface BlocksApi {
  /** GET /blocks: the people I blocked, newest first. Only ever mine. */
  listBlocks(): Promise<BlocksList>;
  /** PUT /blocks/:userId (204; again 204). 404 for someone I share no room, DM or request with; 409 past 500. */
  blockPerson(userId: string): Promise<void>;
  /** DELETE /blocks/:userId (204; again 204). Brings back no request. */
  unblockPerson(userId: string): Promise<void>;
  /** GET /dms/requests: people I share only a public room with who asked to message me (open, newest first). */
  listDmRequests(): Promise<DmRequestsList>;
  /** POST /dms/requests/:id/accept: the DM (made now, or there already). */
  acceptDmRequest(requestId: string): Promise<Room>;
  /** POST /dms/requests/:id/decline (204, quiet: the asker is told nothing). */
  declineDmRequest(requestId: string): Promise<void>;
}

const enc = encodeURIComponent;
type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpBlocks(request: Requester): BlocksApi {
  return {
    listBlocks: () => request("GET", "/blocks"),
    blockPerson: (id) => request("PUT", `/blocks/${enc(id)}`),
    unblockPerson: (id) => request("DELETE", `/blocks/${enc(id)}`),
    listDmRequests: () => request("GET", "/dms/requests"),
    acceptDmRequest: (id) => request("POST", `/dms/requests/${enc(id)}/accept`),
    declineDmRequest: (id) => request("POST", `/dms/requests/${enc(id)}/decline`),
  };
}
