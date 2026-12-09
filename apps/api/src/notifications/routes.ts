// S5 notifications: REST routes. Shapes match packages/shared (NotificationsPage, MarkNotificationsReadRequest).
// WHY its own plugin: registered in app.ts by the 2026-12-01 scaffold so S4/S5/S7 never race on app.ts.
//   GET  /api/v1/notifications?before=&limit=   -> NotificationsPage (mine, newest first, + my unread count)
//   POST /api/v1/notifications/read {ids}|{seen:[{id,generation}]}|{all:true} -> { unread }   (no audit row: the
//   reader's own bookkeeping; `seen` since outside review 33, 2026-12-08, NT01: only the generation the reader saw)
// The live half (notification.created on the user channel) is publishCreated in ./service.ts, called by chat.
// Phase 2 A4b: both routes are flagged for agents (`config: {agents: true}`): an agent lists and marks its own rows
// (agent_id), never anyone else's (service.ts recipientWhere; notifications/agents.test.ts).
// Works when: notifications.test.ts and notifications/agents.test.ts pass. Stale when: notification kinds arrive.
// Test crew run 2: 401 in onRequest (bug 8); ids carry no schema length, so an over-long `before` is the service's 400
// and an over-long id in `ids` is ignored like any id that isn't mine (bug 18).
import type { FastifyInstance } from "fastify";
import type { MarkNotificationsReadRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import {
  DEFAULT_NOTIFICATIONS_PAGE, MAX_MARK_IDS, MAX_NOTIFICATIONS_PAGE, listNotifications, markNotificationsRead,
} from "./service.js";

export async function notificationsPlugin(app: FastifyInstance, ctx: Ctx) {
  app.get<{ Querystring: { before?: string; limit?: number } }>(
    "/api/v1/notifications",
    {
      onRequest: requireActor,
      config: { agents: true }, // A4b
      schema: {
        querystring: {
          type: "object",
          properties: {
            before: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: MAX_NOTIFICATIONS_PAGE, default: DEFAULT_NOTIFICATIONS_PAGE },
          },
        },
      },
    },
    async (req) => listNotifications(ctx, req.actor!, req.query),
  );

  app.post<{ Body: MarkNotificationsReadRequest }>(
    "/api/v1/notifications/read",
    {
      onRequest: requireActor,
      config: { agents: true }, // A4b
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            ids: { type: "array", maxItems: MAX_MARK_IDS, items: { type: "string" } },
            seen: {
              type: "array", maxItems: MAX_MARK_IDS,
              items: {
                type: "object", additionalProperties: false, required: ["id", "generation"],
                properties: { id: { type: "string" }, generation: { type: "integer", minimum: 1 } },
              },
            },
            all: { type: "boolean" },
          },
        },
      },
    },
    async (req) => markNotificationsRead(ctx, req.actor!, req.body ?? {}),
  );
}
