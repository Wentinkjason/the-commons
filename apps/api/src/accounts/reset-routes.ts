// What: the routes of decision 11's reset by an admin-made code (owner decisions 2026-12-04, TG 37223; accounts/reset.ts):
//   POST /api/v1/admin/password-resets   site admins (siteAdminGate: 404 to everyone else, agents included): {email}
//                                        -> 201 CreatedResetCode, the code shown this once
//   GET  /api/v1/admin/password-resets   site admins, the same gate (the Admin home, ticket d-20261205-233802): the codes
//                                        that still work, newest first (ResetCodeList); never a code or its hash
//   POST /api/v1/admin/password-resets/:id/revoke   site admins (card #20, 2026-12-06): 200 RevokedResetCode (again:
//                                        the same); 404 no such code, 409 used first. People only: an agent key 403
//   POST /api/v1/auth/reset              anyone, no session needed (the CSRF header as every write): {email, code,
//                                        newPassword} -> 204, every session of that person ended; 400 resetRefused
//                                        for every kind of wrong; 429 resetTooFast past RESET_TRIES refusals per address
// Why: there is no email service; a site admin gives the person the code directly (in person, by phone, a message they
// trust). The reset's limiter is reserved BEFORE any lookup and settled after it (M4's reserve/settle, agents/auth.ts),
// keyed by the address's ipBucket (an IPv6 /64 is one address), so a burst can't run more than RESETS_AT_ONCE lookups
// and RESET_TRIES refusals in 15 minutes close the address for the rest of the window.
// How to tell it works: accounts/reset-code.test.ts, accounts/reset-twins.test.ts, rooms/delete-doors.test.ts (each
// route's line), core/route-table.ts (its rows), admin/admin-home.test.ts (the Admin home's walk of the admin routes).
// What makes it stale: an email service, or a reset that also signs the person in.
import type { FastifyInstance } from "fastify";
import { ACCOUNT_SENTENCES, type MakeResetCodeRequest, type ResetWithCodeRequest } from "@commons/shared";
import type { Ctx } from "../core/common.js";
import { HttpError } from "../errors.js";
import { siteAdminGate } from "../beta/routes.js";
import { refuseUnknownKeys } from "../rooms/routes.js";
import { msOf } from "../core/clock.js";
import { ipBucket, LoginLimiter } from "./rate-limit.js";
import { sharedPasswordWork, type PasswordWork } from "./password.js";
import { listResetCodes, makeResetCodeNoticed, resetWithCode, revokeResetCode } from "./reset.js";
import { publishCreated } from "../notifications/service.js";

/** Refused reset codes per address (its /64 for IPv6) in 15 minutes, then 429 for the rest of the window. */
export const RESET_TRIES = 10;
/** Lookups under way at once per address; past it 429 with Retry-After 1 (M4's KEY_LOOKUPS_AT_ONCE idea). */
export const RESETS_AT_ONCE = 8;

export interface ResetOptions {
  ctx: Ctx;
  /** The reset's per-address limiter (default RESET_TRIES / 15 min on the app clock); tests raise it. */
  limiter?: LoginLimiter;
  /** H2: argon2's bound, the app's one (accounts/password.ts). */
  work?: PasswordWork;
}

export async function accountResetPlugin(app: FastifyInstance, opts: ResetOptions) {
  const { ctx } = opts;
  const now = () => msOf(ctx);
  const limiter = opts.limiter ?? new LoginLimiter(RESET_TRIES, 15 * 60 * 1000, now);
  const work = opts.work ?? sharedPasswordWork;
  const endSockets = async (ended: readonly string[]) => {
    for (const id of ended) {
      try {
        await ctx.bus.publishSessionEnded(id);
      } catch {
        /* best-effort, as logout's: the rows are gone, so the sockets end at their next check or reconnect */
      }
    }
  };

  app.post<{ Body: MakeResetCodeRequest }>(
    "/api/v1/admin/password-resets",
    {
      onRequest: siteAdminGate(ctx),
      config: { agents: true }, // so an agent key meets the gate's 404 too, like every admin route
      preValidation: refuseUnknownKeys(["email"]),
      schema: {
        body: { type: "object", required: ["email"], additionalProperties: false, properties: { email: { type: "string" } } },
      },
    },
    async (req, reply) => {
      // Review B-11: the person's bell line goes out after commit.
      const { made, created } = await makeResetCodeNoticed(ctx.db, req.actor!, req.body.email, now(), { ip: req.ip });
      await publishCreated(ctx, created);
      return reply.code(201).send(made);
    },
  );

  // The Admin home (2026-12-05): the list beside MAKE RESET CODE. A read; the same gate and flag as the make.
  app.get("/api/v1/admin/password-resets", { onRequest: siteAdminGate(ctx), config: { agents: true } }, async () => listResetCodes(ctx.db, now()));

  // Card #20 (2026-12-06): REVOKE, as the invites' revoke. People only (not flagged: an agent key is the hook's 403, as
  // the honors routes); siteAdminGate's 404 to every other person, and its flag read again once a body would be in.
  app.post<{ Params: { id: string } }>("/api/v1/admin/password-resets/:id/revoke", { onRequest: siteAdminGate(ctx) }, async (req) =>
    revokeResetCode(ctx.db, req.actor!, req.params.id, now(), { ip: req.ip }),
  );

  app.post<{ Body: ResetWithCodeRequest }>(
    "/api/v1/auth/reset",
    {
      schema: {
        body: {
          type: "object",
          required: ["email", "code", "newPassword"],
          additionalProperties: false,
          properties: { email: { type: "string" }, code: { type: "string" }, newPassword: { type: "string" } },
        },
      },
    },
    async (req, reply) => {
      const key = `reset|${ipBucket(req.ip)}`;
      const g = limiter.reserve(key, RESETS_AT_ONCE); // counted before any lookup (M4)
      if (!g.allowed) {
        return reply.code(429).header("retry-after", String(g.retryAfterSec)).send({ error: ACCOUNT_SENTENCES.resetTooFast, retryAfter: g.retryAfterSec });
      }
      let failed = false;
      try {
        const { ended } = await resetWithCode(ctx.db, req.body, { ip: req.ip }, now(), work);
        await endSockets(ended);
        return reply.code(204).send();
      } catch (err) {
        failed = err instanceof HttpError && err.message === ACCOUNT_SENTENCES.resetRefused;
        throw err;
      } finally {
        limiter.settle(key, failed);
      }
    },
  );
}
