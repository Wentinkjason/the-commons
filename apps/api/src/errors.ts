// One error type every slice throws for an expected HTTP failure (404, 409, 410...). The app-wide error handler
// (accounts/routes.ts) turns it into { error: message } with that status. AccountError (S1) extends it.
// Why: S2/S3 need the same handling S1 had; one base class keeps a single handler instead of one per slice.
export class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}
