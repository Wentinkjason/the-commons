// S4 direct messages: the route. POST /api/v1/dms {userId} (OpenDmRequest) -> Room with dm: true + dmWith;
// 201 when the DM was created, 200 when the pair already had one. Session + CSRF hooks come from
// accounts/routes.ts, the error handler from core/edge.ts (both app-wide); the rules live in dms/service.ts.
// WHY a route file of its own: S4 was built in parallel with S5/S7, and this plugin was registered in app.ts up front.
// Works when: dms/dms.test.ts passes. Stale when: DMs with agents open up (then the body grows a member type) or
// DMs get more than two people.
import type { FastifyInstance } from "fastify";
import type { OpenDmRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { openDm } from "./service.js";

export async function dmsPlugin(app: FastifyInstance, ctx: Ctx) {
  app.post<{ Body: OpenDmRequest }>(
    "/api/v1/dms",
    {
      preHandler: requireActor,
      schema: {
        body: {
          type: "object",
          required: ["userId"],
          additionalProperties: false,
          properties: { userId: { type: "string", minLength: 1, maxLength: 64 } },
        },
      },
    },
    async (req, reply) => {
      // Users only for now; the service already takes any Actor so Phase 2 can open person -> agent DMs.
      const { room, created } = await openDm(ctx, req.actor!, { type: "user", id: req.body.userId }, { ip: req.ip });
      return reply.code(created ? 201 : 200).send(room);
    },
  );
}
