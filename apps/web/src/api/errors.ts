/** What an answer carried beside its sentence (UPLOADS-SPEC F1c: `received` on a 409 piece, `retryAfter` in seconds on a 429 or 503, from the body or the Retry-After header). */
export interface ApiErrorExtra { retryAfter?: number; received?: number }

/** Thrown by both API implementations; `status` mirrors the HTTP status the spec names (401, 404, 409, 410...). */
export class ApiRequestError extends Error {
  constructor(public status: number, public code: string, message?: string, public extra: ApiErrorExtra = {}) {
    super(message ?? code);
  }
}
