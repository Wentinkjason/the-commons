// What: MOD-CONTROLS-SPEC (MC) section 4's five routes, all people only (none is flagged `agents: true`, so an agent key
// is the auth hook's default-deny 403): POST /rooms/:id/sanctions, GET /rooms/:id/sanctions, POST
// /rooms/:id/sanctions/:sid/lift, GET /me/sanctions, POST /rooms/:id/return.
// Why: the owner and mods act through the first three; the person reads their own record and comes back through the
// last two. Each is in core/route-table.ts and rooms/delete-doors.test.ts.
// The bodies and queries carry no schema beyond "a JSON value": the service checks them itself (unknown keys included,
// with refuseUnknownKeys' words) after the room's 404 and the role's 403, so the order of checks in MC section 8 holds
// (Fastify validates a schema before any handler runs).
// How to tell it works: moderation/*.test.ts; core/route-table.test.ts.
// What makes it stale: appeals (M4: POST /me/sanctions/:id/appeal), or a sixth route.
import type { FastifyInstance } from "fastify";
import { requireActor, type Ctx } from "../core/common.js";
import { issueSanction, liftSanction, listSanctions, mySanctions, returnToRoom } from "./service.js";

/**
 * "Any JSON value": an empty schema, so core/edge.ts closeRouteBody (run 3, bug 3) leaves it open and the service, not
 * the edge, answers an unknown key, with the same words, after the room's 404 and the role's 403.
 */
const ANY_BODY = {} as const;

export async function moderationPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  type RoomParams = { Params: { id: string } };

  app.post<RoomParams & { Body: unknown }>(
    "/api/v1/rooms/:id/sanctions",
    { onRequest: requireActor, schema: { body: ANY_BODY } },
    async (req, reply) => reply.code(201).send(await issueSanction(ctx, req.actor!, req.params.id, req.body, meta(req.ip))),
  );

  app.get<RoomParams & { Querystring: Record<string, unknown> }>(
    "/api/v1/rooms/:id/sanctions",
    { onRequest: requireActor },
    async (req) => listSanctions(ctx, req.actor!, req.params.id, req.query ?? {}),
  );

  app.post<{ Params: { id: string; sid: string }; Body: unknown }>(
    "/api/v1/rooms/:id/sanctions/:sid/lift",
    { onRequest: requireActor, schema: { body: ANY_BODY } },
    async (req) => liftSanction(ctx, req.actor!, req.params.id, req.params.sid, req.body, meta(req.ip)),
  );

  app.get("/api/v1/me/sanctions", { onRequest: requireActor }, async (req) => mySanctions(ctx, req.actor!));

  app.post<RoomParams>("/api/v1/rooms/:id/return", { onRequest: requireActor }, async (req) =>
    returnToRoom(ctx, req.actor!, req.params.id, meta(req.ip)),
  );
}
