// What: the closed beta gate's routes (docs/PHASE1-SPEC.md "Closed beta gate"):
//   GET  /api/v1/auth/signup-mode              anyone (no session): {mode}
//   POST /api/v1/reports                       people (requireActor; not flagged, so an agent key is the hook's 403)
//   GET  /api/v1/admin/invites                 site admins; 404 to everyone else
//   POST /api/v1/admin/invites                 site admins: mint, the code shown this once
//   POST /api/v1/admin/invites/:id/revoke      site admins
//   GET  /api/v1/admin/reports?state=          site admins
//   POST /api/v1/admin/reports/:id/close       site admins
//   (GET /api/v1/admin/numbers, site admins: beta/numbers.ts, behind siteAdminGate below)
// Sign-up itself stays in accounts/routes.ts (it reads the mode and the limiter there).
// Why: the admin routes must look like they don't exist to anyone but a site admin, agents included, so they are
// flagged for agents (the auth hook lets a key through) and every caller meets siteAdminOnly first, in onRequest: before
// the body is read or checked, so a non-admin's malformed body is the same 404 as a good one.
// How to tell it works: beta/beta-gate.test.ts, beta/reports.test.ts, rooms/delete-doors.test.ts (each route's line).
// What makes it stale: a second admin page, or admin routes for agents (then the flag means more than "answer 404").
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { CreateSiteInviteRequest, SendReportRequest, SignupMode } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { NOT_FOUND, requireSiteAdmin } from "../admin/service.js";
import { HttpError } from "../errors.js";
import type { LoginLimiter } from "../accounts/rate-limit.js";
import { listSiteInvites, mintSiteInvite, revokeSiteInvite } from "./site-invites.js";
import { closeReport, listReports, sendReport } from "./reports.js";
import { refuseUnknownKeys } from "../rooms/routes.js";
import { msOf } from "../core/clock.js";

export interface BetaOptions {
  ctx: Ctx;
  signupMode: SignupMode;
  /** The terms gate (2026-12-06; accounts/routes.ts AccountsOptions.termsGate). */
  termsGate?: boolean;
  /** The clock invite expiry and revoke/close times read (tests drive it). */
  now: () => number;
  /** "Something wrong?" reports per person: REPORTS_PER_HOUR an hour. */
  reportLimiter: LoginLimiter;
}

/**
 * The admin routes' onRequest: 404 unless the caller is a person with users.is_site_admin (read now, from the database).
 * Exported for beta/numbers.ts (GET /admin/numbers), so every admin route meets the one gate.
 */
export function siteAdminGate(ctx: Ctx) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.actor) return reply.code(404).send({ error: NOT_FOUND });
    try {
      await requireSiteAdmin(ctx, req.actor);
    } catch (e) {
      if (e instanceof HttpError) return reply.code(e.status).send({ error: e.message });
      throw e;
    }
    req.actorRequired = true; // a write's session is checked again once its body is in (core/edge.ts, run 2 bug 2)
    // Outside review 2026-12-02, M5 (2026-12-04): and the admin flag with it. The session's second look re-reads the
    // session and the user, not the flag, so an admin demoted while a write's body was on its way still minted, revoked
    // or closed. The edge runs this after the body is in, for writes; the answer is this gate's own 404.
    const sessionStill = req.reauth;
    const actor = req.actor;
    req.reauth = async () => {
      if (sessionStill) await sessionStill();
      await requireSiteAdmin(ctx, actor);
    };
  };
}

export async function betaPlugin(app: FastifyInstance, opts: BetaOptions) {
  const { ctx, now } = opts;
  const meta = (ip: string) => ({ ip });
  const siteAdminOnly = siteAdminGate(ctx);
  // A fresh options object per route: Fastify hooks (app.ts refuseUpgradesOffTheHub) rewrite a route's onRequest.
  const admin = () => ({ onRequest: siteAdminOnly, config: { agents: true } });

  // The terms gate (2026-12-06): `terms: true` when sign-up needs the birth year and the box (the web shows them).
  app.get("/api/v1/auth/signup-mode", async () => ({ mode: opts.signupMode, ...(opts.termsGate ? { terms: true as const } : {}) }));

  app.post<{ Body: SendReportRequest }>(
    "/api/v1/reports",
    {
      onRequest: requireActor,
      // UPLOADS-SPEC F1e: `fileId` (any string; the service answers 404 for one that isn't a file the reporter can see,
      // and the unknown-field 400 while files are off).
      // SPACES-SPEC L1a: `workId` (a short id) and `workVersion` (library/service.ts answers for them).
      // SPACES-SPEC L2: `noteId` or `reviewId` (a margin note or a review the reporter can read: library/notes.ts).
      preValidation: refuseUnknownKeys(["body", "page", "appVersion", "fileId", "workId", "workVersion", "noteId", "reviewId"]),
      schema: {
        body: {
          type: "object",
          required: ["body"],
          additionalProperties: false,
          properties: {
            body: { type: "string" }, page: { type: "string" }, appVersion: { type: "string" }, fileId: { type: "string" },
            workId: { type: "string" }, workVersion: { type: "integer" }, noteId: { type: "string" }, reviewId: { type: "string" },
          },
        },
      },
    },
    async (req, reply) => reply.code(201).send(
      await sendReport(ctx.db, req.actor!, req.body, opts.reportLimiter, meta(req.ip), msOf(ctx), { filesOn: !!ctx.files }),
    ),
  );

  app.get("/api/v1/admin/invites", admin(), async () => listSiteInvites(ctx.db, now()));

  app.post<{ Body: CreateSiteInviteRequest }>(
    "/api/v1/admin/invites",
    {
      ...admin(),
      preValidation: refuseUnknownKeys(["uses", "expiresInDays", "note"]),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: { uses: { type: "number" }, expiresInDays: { type: "number" }, note: { type: "string" } },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await mintSiteInvite(ctx.db, req.actor!, req.body ?? {}, now(), meta(req.ip))),
  );

  app.post<{ Params: { id: string } }>("/api/v1/admin/invites/:id/revoke", admin(), async (req) =>
    revokeSiteInvite(ctx.db, req.actor!, req.params.id, now(), meta(req.ip)),
  );

  app.get<{ Querystring: { state: "open" | "closed" | "all" } }>(
    "/api/v1/admin/reports",
    {
      ...admin(),
      schema: { querystring: { type: "object", properties: { state: { type: "string", enum: ["open", "closed", "all"], default: "open" } } } },
    },
    async (req) => listReports(ctx.db, req.query.state),
  );

  app.post<{ Params: { id: string } }>("/api/v1/admin/reports/:id/close", admin(), async (req) =>
    closeReport(ctx.db, req.actor!, req.params.id, now(), meta(req.ip)),
  );
}
