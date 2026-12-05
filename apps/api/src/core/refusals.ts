// What: which rate-limit bucket refused a request (Operations, ticket d-20261205-082529). The one error handler
// (core/edge.ts) marks a request answered 429 by a named bucket's RateLimitError; the OPERATIONS ring buffer's onResponse
// hook (ops/routes.ts) reads the mark and counts the 429 under that name. A WeakMap: the mark goes with the request.
// Why: "rate-limit hits (429s by bucket name)": the bucket's name lives on the error, and only the error handler sees the
// error; the response hook sees only the status. A leaf module, so edge.ts imports nothing of the ops code.
// How to tell it works: ops/operations.test.ts (an agent past its calls bucket shows under agent.calls.min).
// What makes it stale: a 429 path that names a bucket without throwing RateLimitError (it would count under its route).
import type { FastifyRequest } from "fastify";

const marks = new WeakMap<FastifyRequest, string>();

/** The error handler: `req` was refused by bucket `name`. */
export function markRefusedBy(req: FastifyRequest, name: string | undefined): void {
  if (name) marks.set(req, name);
}

/** The bucket that refused `req`, if a named one did. */
export const refusedBy = (req: FastifyRequest): string | undefined => marks.get(req);
