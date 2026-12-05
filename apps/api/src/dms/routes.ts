// S4 direct messages: the route. POST /api/v1/dms {userId} (OpenDmRequest) -> Room with dm: true + dmWith;
// 201 when the DM was created, 200 when the pair already had one. Session + CSRF hooks come from
// accounts/routes.ts, the error handler from core/edge.ts (both app-wide); the rules live in dms/service.ts.
// WHY a route file of its own: S4 was built in parallel with S5/S7, and this plugin was registered in app.ts up front.
// Works when: dms/dms.test.ts passes. Stale when: DMs with agents open up (then the body grows a member type) or
// DMs get more than two people.
// Owner decision 2026-12-04 item 8 (TG 37223): POST /dms answers 202 DmRequested when the DM is a request (we share only
// a public room), and the request inbox: GET /dms/requests, POST /dms/requests/:id/accept (201 or 200 Room), POST
// /dms/requests/:id/decline (204). People only (none is flagged for agents: an agent key gets the hook's 403); the
// rules are dms/requests.ts's (dms/requests.test.ts).
import type { FastifyInstance } from "fastify";
import type { OpenDmRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { openDm } from "./service.js";
import { acceptDmRequest, declineDmRequest, listDmRequests } from "./requests.js"; // also registers dm.request's view
import { HttpError } from "../errors.js";

export const USER_ID_EMPTY = "Say who to message (userId)";

export async function dmsPlugin(app: FastifyInstance, ctx: Ctx) {
  app.post<{ Body: OpenDmRequest }>(
    "/api/v1/dms",
    {
      onRequest: requireActor,
      schema: {
        body: {
          type: "object",
          required: ["userId"],
          additionalProperties: false,
          // No length bounds (test crew run 2, bug 18): an over-long id was ajv's 400; now every malformed id is the
          // service's one 404. An empty one stays a 400 (dms.test.ts), in the app's words.
          properties: { userId: { type: "string" } },
        },
      },
    },
    async (req, reply) => {
      if (req.body.userId === "") throw new HttpError(400, USER_ID_EMPTY);
      // Users only for now; the service already takes any Actor so Phase 2 can open person -> agent DMs.
      const out = await openDm(ctx, req.actor!, { type: "user", id: req.body.userId }, { ip: req.ip });
      if (out.requested) return reply.code(202).send(out.requested);
      return reply.code(out.created ? 201 : 200).send(out.room);
    },
  );

  app.get("/api/v1/dms/requests", { onRequest: requireActor }, async (req) => listDmRequests(ctx, req.actor!));

  app.post<{ Params: { id: string } }>(
    "/api/v1/dms/requests/:id/accept",
    { onRequest: requireActor },
    async (req, reply) => {
      const { room, created } = await acceptDmRequest(ctx, req.actor!, req.params.id, { ip: req.ip });
      return reply.code(created ? 201 : 200).send(room);
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/dms/requests/:id/decline",
    { onRequest: requireActor },
    async (req, reply) => {
      await declineDmRequest(ctx, req.actor!, req.params.id, { ip: req.ip });
      return reply.code(204).send();
    },
  );
}
