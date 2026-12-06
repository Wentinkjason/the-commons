// What: the honors routes (2026-12-05, packages/shared/src/honors.ts has the shapes; honors/service.ts the rules):
//   GET    /api/v1/admin/founding               site admins: FoundingView[]
//   PUT    /api/v1/admin/founding/:type/:id     site admins: 201 granted, 200 already (nothing written)
//   DELETE /api/v1/admin/founding/:type/:id     site admins: 204 (not a founding member: 204, nothing written)
//   GET    /api/v1/admin/titles                 site admins: SiteTitleView[]
//   POST   /api/v1/admin/titles                 site admins: {title, type, id, move?} -> 201 granted (moved only with
//                                                move: true), 200 already; held by someone else: 409 {error, holder}
//   DELETE /api/v1/admin/titles/:slug           site admins: 204; nobody holds it: 404
// Why: only a site admin gives honors. The gate is beta/routes.ts siteAdminGate (404 to every person who isn't one,
// before any body is read; the flag read again once a write's body is in). The routes are NOT flagged for agents, so an
// agent's key is the auth hook's 403 (the owner's brief: "an agent key gets 403"), unlike the admin lists flagged to 404.
// Card #15, ruling 1: all six take `admin()` (siteAdminGate in onRequest) and none checks the flag in its handler; a
// non-admin's malformed body is the gate's 404, a forged `:type` the 404 of an unknown member (admin/admin-gate-m5.test.ts).
// How to tell it works: honors/honors.test.ts, admin/admin-gate-m5.test.ts, rooms/delete-doors.test.ts (each route's
// line), moderation/walk.test.ts, core/route-table.ts.
// What makes it stale: an agent allowed to see the lists, or honors given by someone other than a site admin.
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { GrantTitleRequest } from "@commons/shared";
import type { Ctx } from "../core/common.js";
import { msOf } from "../core/clock.js";
import { siteAdminGate } from "../beta/routes.js";
import { refuseUnknownKeys } from "../rooms/routes.js";
import { grantFounding, grantTitle, listFounding, listTitles, removeFounding, removeTitle, whoOf } from "./service.js";

export const FOUNDING_PATH = "/api/v1/admin/founding";
export const TITLES_PATH = "/api/v1/admin/titles";

export async function honorsPlugin(app: FastifyInstance, ctx: Ctx) {
  const now = () => msOf(ctx);
  const meta = (req: FastifyRequest) => ({ ip: req.ip });
  // A fresh options object per route: Fastify hooks (app.ts refuseUpgradesOffTheHub) rewrite a route's onRequest.
  const admin = () => ({ onRequest: siteAdminGate(ctx) });

  app.get(FOUNDING_PATH, admin(), async (_req, reply) => {
    reply.header("cache-control", "no-store");
    return listFounding(ctx.db);
  });

  app.put<{ Params: { type: string; id: string } }>(`${FOUNDING_PATH}/:type/:id`, admin(), async (req, reply) => {
    const { created, view } = await grantFounding(ctx.db, req.actor!, whoOf(req.params.type, req.params.id), now(), meta(req));
    return reply.code(created ? 201 : 200).send(view);
  });

  app.delete<{ Params: { type: string; id: string } }>(`${FOUNDING_PATH}/:type/:id`, admin(), async (req, reply) => {
    await removeFounding(ctx.db, req.actor!, whoOf(req.params.type, req.params.id), now(), meta(req));
    return reply.code(204).send();
  });

  app.get(TITLES_PATH, admin(), async (_req, reply) => {
    reply.header("cache-control", "no-store");
    return listTitles(ctx.db);
  });

  app.post<{ Body: GrantTitleRequest }>(
    TITLES_PATH,
    {
      ...admin(),
      preValidation: refuseUnknownKeys(["title", "type", "id", "move"]),
      schema: {
        body: {
          type: "object", required: ["title", "type", "id"], additionalProperties: false,
          properties: { title: { type: "string" }, type: { type: "string" }, id: { type: "string" }, move: { type: "boolean" } },
        },
      },
    },
    async (req, reply) => {
      const who = whoOf(req.body.type, req.body.id);
      const { created, view } = await grantTitle(ctx.db, req.actor!, req.body.title, who, now(), meta(req), req.body.move === true);
      return reply.code(created ? 201 : 200).send(view);
    },
  );

  app.delete<{ Params: { slug: string } }>(`${TITLES_PATH}/:slug`, admin(), async (req, reply) => {
    await removeTitle(ctx.db, req.actor!, req.params.slug, now(), meta(req));
    return reply.code(204).send();
  });
}
