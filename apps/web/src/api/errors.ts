/** Thrown by both API implementations; `status` mirrors the HTTP status the spec names (401, 404, 409, 410...). */
export class ApiRequestError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}
