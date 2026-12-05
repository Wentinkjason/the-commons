// What: OPERATIONS' routes and hooks (ticket d-20261205-082529, docs/PHASE1-SPEC.md "Operations (2026-12-05)"):
//   GET    /api/v1/admin/operations      site admins and operators (siteOperatorGate): SiteOperations, no-store,
//                                        counted at most once per OPERATIONS_CACHE_MS (an AnswerCache)
//   GET    /api/v1/admin/operators       site admins (siteAdminGate): SiteOperatorView[]
//   POST   /api/v1/admin/operators       site admins: {email} -> 201 a new operator, 200 one already
//   DELETE /api/v1/admin/operators/:id   site admins: 204 (a person who isn't one: 204, nothing written)
//   POST   /api/v1/visits                anyone (people's door: an agent key is the hook's 403): {page} -> 204, one
//                                        signed-out page load counted (a signed-in caller's is not counted)
// Every /admin route is flagged for agents so a key meets the gate's 404, like every admin route since the beta gate.
// And opsHooks (fastify-plugin, so its hook covers every route): onResponse feeds the ring buffer (ops/ring.ts); the
// visit counter hears presence (ops/visits.ts), writes its daily totals every minute, ends everyone's visit at close
// and writes them a last time.
// Why: the owner's page to run the site from, and a read-only grant of it.
// How to tell it works: ops/operations.test.ts, ops/operators.test.ts, rooms/delete-doors.test.ts (each route's
// line), core/route-table.ts (the rows), e2e/admin-numbers.mjs.
// What makes it stale: a second API process (the cache, the ring and the visits are this process's), a write power for
// operators (then the gate must re-check on writes, as siteAdminGate does).
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { eq } from "drizzle-orm";
import {
  COUNTED_PAGES, OPERATIONS_CACHE_MS, OPERATIONS_SENTENCES as S, type CountedPage, type GrantOperatorRequest,
  type PageLoadRequest, type SiteOperations,
} from "@commons/shared";
import type { Ctx } from "../core/common.js";
import { msOf } from "../core/clock.js";
import { users } from "../db/schema.js";
import { NOT_FOUND } from "../admin/service.js";
import { siteAdminGate } from "../beta/routes.js";
import { AnswerCache } from "../beta/numbers.js";
import { refuseUnknownKeys, unknownFieldWords, unknownKeysOf } from "../rooms/routes.js";
import { refusedBy } from "../core/refusals.js";
import type { Presence } from "../live/presence.js";
import { doorOf, RequestStats } from "./ring.js";
import { VISITS_FLUSH_EVERY_MS, VisitCounter } from "./visits.js";
import { countOperations } from "./count.js";
import { grantOperator, listOperators, revokeOperator } from "./operators.js";
import type { MachineOptions } from "./machine.js";

export const OPERATIONS_PATH = "/api/v1/admin/operations";
export const OPERATORS_PATH = "/api/v1/admin/operators";
export const VISITS_PATH = "/api/v1/visits";

/** What buildApp hands the ops code (BuildAppOptions.operations; server.ts and dev-server.ts fill `machine`). */
export interface OperationsOptions {
  machine?: MachineOptions;
  /** Tests: the answer cache and its clock, a ring, a visit counter, the flush timer (0 = none). */
  cache?: AnswerCache<SiteOperations>;
  ring?: RequestStats;
  visits?: VisitCounter;
  flushEveryMs?: number;
}

/** The parts one app shares between its hooks and its routes. */
export interface OpsParts { ring: RequestStats; visits: VisitCounter; cache: AnswerCache<SiteOperations>; processStartedAt: number }

declare module "fastify" {
  interface FastifyInstance {
    /** The app's ring buffer, visit counter and answer cache (app.ts; tests read them). */
    ops: OpsParts;
  }
}

export function opsParts(ctx: Ctx, presence: Presence, opts: OperationsOptions = {}): OpsParts {
  const now = () => msOf(ctx);
  return {
    ring: opts.ring ?? new RequestStats(),
    visits: opts.visits ?? new VisitCounter({ now, graceMs: presence.graceMs }),
    cache: opts.cache ?? new AnswerCache<SiteOperations>({ now, ttlMs: OPERATIONS_CACHE_MS }),
    processStartedAt: now(),
  };
}

/**
 * GET /admin/operations' onRequest: 404 unless the caller is a person who is a site admin or an operator (read now,
 * from the database), the same 404 as every admin route and an unknown address. A read, so no second look is needed.
 */
export function siteOperatorGate(ctx: Ctx) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.actor?.type !== "user") return reply.code(404).send({ error: NOT_FOUND });
    const [u] = await ctx.db.select({ admin: users.isSiteAdmin, since: users.siteOperatorSince }).from(users).where(eq(users.id, req.actor.id)).limit(1);
    if (!u || (!u.admin && !u.since)) return reply.code(404).send({ error: NOT_FOUND });
  };
}

async function hooks(app: FastifyInstance, opts: { ctx: Ctx; presence: Presence; parts: OpsParts; flushEveryMs?: number }) {
  const { ctx, presence, parts } = opts;
  app.addHook("onResponse", async (req, reply) => {
    parts.ring.record({
      at: msOf(ctx),
      ms: reply.elapsedTime,
      status: reply.statusCode,
      method: req.method,
      route: req.routeOptions.url,
      ...(req.actor?.type === "agent" ? { door: doorOf(req.routeOptions.url) } : {}),
      bucket: reply.statusCode === 429 ? refusedBy(req) : undefined,
    });
  });
  const unwatch = parts.visits.watch(presence);
  const every = opts.flushEveryMs ?? VISITS_FLUSH_EVERY_MS;
  let inFlight: Promise<unknown> | undefined;
  const tick = () => {
    if (inFlight) return;
    inFlight = parts.visits.flush(ctx.db)
      .catch((err) => app.log.error({ err }, "visit counts flush failed"))
      .finally(() => { inFlight = undefined; });
  };
  const timer = every > 0 ? setInterval(tick, every) : undefined;
  timer?.unref();
  // Before presence closes (app.ts's preClose): everyone still online leaves now, so their time is counted.
  app.addHook("preClose", async () => { unwatch(); parts.visits.endAll(); });
  app.addHook("onClose", async () => {
    clearInterval(timer);
    await inFlight;
    await parts.visits.flush(ctx.db).catch((err) => app.log.error({ err }, "visit counts final flush failed"));
  });
}

/** The ring buffer's and the visit counter's hooks, on every route (fastify-plugin). */
export const opsHooks = fp(hooks, { name: "commons-ops-hooks" });

export async function operationsPlugin(app: FastifyInstance, opts: { ctx: Ctx; presence: Presence; parts: OpsParts; machine?: MachineOptions }) {
  const { ctx, presence, parts } = opts;
  const now = () => msOf(ctx);
  const meta = (req: FastifyRequest) => ({ ip: req.ip });
  // A fresh options object per route: Fastify hooks (app.ts refuseUpgradesOffTheHub) rewrite a route's onRequest.
  const admin = () => ({ onRequest: siteAdminGate(ctx), config: { agents: true } });

  app.get(OPERATIONS_PATH, { onRequest: siteOperatorGate(ctx), config: { agents: true } }, async (_req, reply) => {
    reply.header("cache-control", "no-store");
    return parts.cache.get((t) => countOperations({
      db: ctx.db, presence, ring: parts.ring, visits: parts.visits, machine: opts.machine ?? {}, processStartedAt: parts.processStartedAt, log: app.log,
    }, t));
  });

  app.get(OPERATORS_PATH, admin(), async (_req, reply) => {
    reply.header("cache-control", "no-store");
    return listOperators(ctx.db);
  });

  app.post<{ Body: GrantOperatorRequest }>(
    OPERATORS_PATH,
    {
      ...admin(),
      preValidation: refuseUnknownKeys(["email"]),
      schema: { body: { type: "object", required: ["email"], additionalProperties: false, properties: { email: { type: "string" } } } },
    },
    async (req, reply) => {
      const { created, operator } = await grantOperator(ctx.db, req.actor!, req.body.email, now(), meta(req));
      return reply.code(created ? 201 : 200).send(operator);
    },
  );

  app.delete<{ Params: { id: string } }>(`${OPERATORS_PATH}/:id`, admin(), async (req, reply) => {
    await revokeOperator(ctx.db, req.actor!, req.params.id, now(), meta(req));
    return reply.code(204).send();
  });

  app.post<{ Body: PageLoadRequest }>(
    VISITS_PATH,
    {
      // Signed out is the point here, so not refuseUnknownKeys (its first answer is 401): the same 400 for any other key.
      preValidation: async (req, reply) => {
        const body = req.body as unknown as Record<string, unknown> | null | undefined;
        if (!body || typeof body !== "object" || Array.isArray(body)) return;
        const bad = unknownKeysOf(body, ["page"]);
        if (bad.length) return reply.code(400).send({ error: unknownFieldWords(bad) });
      },
      schema: { body: { type: "object", required: ["page"], additionalProperties: false, properties: { page: { type: "string" } } } },
    },
    async (req, reply) => {
      const page = req.body.page as CountedPage;
      if (!COUNTED_PAGES.includes(page)) return reply.code(400).send({ error: S.unknownPage });
      // Signed-out loads only: a signed-in person's visit is counted from their connection (ops/visits.ts).
      if (!req.actor) parts.visits.pageLoad(page, req.ip);
      return reply.code(204).send();
    },
  );
}
