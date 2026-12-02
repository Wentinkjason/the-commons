// One error type every slice throws for an expected HTTP failure (404, 409, 410...). The app-wide error handler
// (core/edge.ts) turns it into { error: message } with that status, plus any `headers` (a 503's Retry-After).
// AccountError (S1) extends it.
// Why: S2/S3 need the same handling S1 had; one base class keeps a single handler instead of one per slice.
// Phase 2 A5a: `body` adds fields beside `error` (core/limits.ts RateLimitError: { error, retryAfter }).
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly headers?: Record<string, string>,
    public readonly body?: Record<string, unknown>,
  ) {
    super(message);
  }
}
