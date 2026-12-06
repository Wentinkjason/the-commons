// The client's own sentences for a request that got no answer the page can read (M26; client.ts throws each as both the
// code and the message). Here, not in client.ts, so a words module can tell them from the API's sentences without
// importing the client (review card #9: a webhook action that got one of these may have gone through).
/** M26: the sentence for a request that ran past REQUEST_TIMEOUT_MS (status 0: no answer came). */
export const TIMED_OUT = "The server took too long to answer. Try again.";
/** M26: a proxy's own error page (502, 503, 504 that isn't the API's JSON): the API is down or restarting. */
export const SERVER_AWAY = "The server isn't answering right now. Try again in a moment.";
/** M26: any other answer that isn't the API's JSON (an HTML page where JSON should be). */
export const UNREADABLE = "The server's answer couldn't be read. Try again.";

/** What an answer carried beside its sentence (UPLOADS-SPEC F1c: `received` on a 409 piece, `retryAfter` in seconds on a 429 or 503, from the body or the Retry-After header). */
export interface ApiErrorExtra { retryAfter?: number; received?: number }

/** Thrown by both API implementations; `status` mirrors the HTTP status the spec names (401, 404, 409, 410...). */
export class ApiRequestError extends Error {
  constructor(public status: number, public code: string, message?: string, public extra: ApiErrorExtra = {}) {
    super(message ?? code);
  }
}
