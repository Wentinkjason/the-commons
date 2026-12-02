// S5 notifications: REST routes. Shapes match packages/shared (NotificationsPage, MarkNotificationsReadRequest).
// WHY its own plugin: registered in app.ts by the 2026-12-01 scaffold so S4/S5/S7 never race on app.ts.
//   GET  /api/v1/notifications?before=&limit=   -> NotificationsPage (mine, newest first, + my unread count)
//   POST /api/v1/notifications/read {ids}|{all:true} -> { unread }   (no audit row: the reader's own bookkeeping)
// The live half (notification.created on the user channel) is publishCreated in ./service.ts, called by chat.
// Works when: notifications.test.ts passes. Stale when: notification kinds arrive, or A4b flags these routes for agents
// (agents' rows are written by postMessage since "A3 mentions by id"; nothing lists them yet).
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
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            ids: { type: "array", maxItems: MAX_MARK_IDS, items: { type: "string" } },
            all: { type: "boolean" },
          },
        },
      },
    },
    async (req) => markNotificationsRead(ctx, req.actor!, req.body ?? {}),
  );
}
