// S2 routes. Session + CSRF hooks come from accounts/routes.ts, the error handler from core/edge.ts (both app-wide).
// Shapes match packages/shared (Room, RoomSummary, RoomMember, Invite, InvitePreview) so the web shell's
// httpApi works unchanged.
import type { FastifyInstance } from "fastify";
import type { CreateInviteRequest, CreateRoomRequest, MemberType, RoomRole } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import {
  acceptInvite, changeRole, createInvite, createRoom, getRoom, leaveRoom, listMembers, listMyRooms, previewInvite,
} from "./service.js";

const MAX_INVITE_SECONDS = 30 * 24 * 60 * 60;

export async function roomsPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });

  app.post<{ Body: CreateRoomRequest }>(
    "/api/v1/rooms",
    {
      preHandler: requireActor,
      schema: {
        body: {
          type: "object",
          required: ["name", "visibility"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 80, pattern: "\\S" },
            description: { type: "string", maxLength: 500 },
            visibility: { type: "string", enum: ["private", "public"] },
          },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await createRoom(ctx, req.actor!, req.body, meta(req.ip))),
  );

  app.get("/api/v1/rooms", { preHandler: requireActor }, async (req) => listMyRooms(ctx, req.actor!));

  app.get<{ Params: { id: string } }>("/api/v1/rooms/:id", { preHandler: requireActor }, async (req) =>
    getRoom(ctx, req.actor!, req.params.id),
  );

  app.get<{ Params: { id: string } }>("/api/v1/rooms/:id/members", { preHandler: requireActor }, async (req) =>
    listMembers(ctx, req.actor!, req.params.id),
  );

  // Body is optional: the web client sends {} by default; an empty POST is treated the same.
  app.post<{ Params: { id: string }; Body: CreateInviteRequest | undefined }>(
    "/api/v1/rooms/:id/invites",
    {
      preHandler: requireActor,
      schema: {
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: {
            maxUses: { type: "integer", minimum: 1, maximum: 1000 },
            expiresIn: { type: "integer", minimum: 60, maximum: MAX_INVITE_SECONDS }, // seconds
          },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await createInvite(ctx, req.actor!, req.params.id, req.body ?? {}, meta(req.ip))),
  );

  // No session needed: the code itself is the secret that reveals the room's name.
  app.get<{ Params: { code: string } }>("/api/v1/invites/:code", async (req) => previewInvite(ctx, req.params.code));

  app.post<{ Params: { code: string } }>("/api/v1/invites/:code/accept", { preHandler: requireActor }, async (req) =>
    acceptInvite(ctx, req.actor!, req.params.code, meta(req.ip)),
  );

  app.delete<{ Params: { id: string } }>("/api/v1/rooms/:id/members/me", { preHandler: requireActor }, async (req, reply) => {
    await leaveRoom(ctx, req.actor!, req.params.id, meta(req.ip));
    return reply.code(204).send();
  });

  app.patch<{ Params: { id: string; type: string; memberId: string }; Body: { role: RoomRole } }>(
    "/api/v1/rooms/:id/members/:type/:memberId",
    {
      preHandler: requireActor,
      schema: {
        body: {
          type: "object",
          required: ["role"],
          additionalProperties: false,
          properties: { role: { type: "string", enum: ["owner", "mod", "member", "guest"] } },
        },
      },
    },
    async (req) =>
      changeRole(
        ctx,
        req.actor!,
        req.params.id,
        { type: req.params.type as MemberType, id: req.params.memberId },
        req.body.role,
        meta(req.ip),
      ),
  );
}
