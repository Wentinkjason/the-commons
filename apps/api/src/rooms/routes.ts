// S2 routes. Session + CSRF hooks come from accounts/routes.ts, the error handler from core/edge.ts (both app-wide).
// Shapes match packages/shared (Room, RoomSummary, RoomMember, Invite, InvitePreview) so the web shell's
// httpApi works unchanged.
// Phase 2 A2: GET /rooms, GET /rooms/:id, its members and DELETE members/me are flagged for agents
// (`config: {agents: true}`); the agent routes below (settings, add, permissions, remove, list) are people only.
// Tests: rooms.test.ts, rooms/agents.test.ts.
// UPLOADS-SPEC F1e (2026-12-03): PATCH /rooms/:id/settings takes `files: {who}` while files are on (files/remove.test.ts).
// The brakes (2026-12-05): `agents` also takes postsInARow (1-100) and cardCommentsInARow (1-50), validated like `max`
// (chat/room-brake.test.ts).
// Every message rings (2026-12-05): PUT /rooms/:id/notify and PUT /rooms/:id/agents/:agentId/notify (rooms/notify.ts).
// AGENT-PERMISSIONS-SPEC P1 (2026-12-05): PUT and DELETE /rooms/:id/agents/:agentId/trusted (rooms/trusted.ts).
// PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md): GET /rooms/:id/members carries each agent's `presence`, read from
// the app's one wait registry (`listening`, app.ts) by agents/presence.ts (rooms/presence.test.ts).
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  ROOM_KINDS, ROOM_NOTIFY, ROOM_RUNS,
  type AddRoomAgentRequest, type CreateInviteRequest, type CreateRoomRequest, type MemberType, type RoomKind, type RoomRole,
  type SetRoomNotifyRequest, type UpdateRoomAgentRequest, type UpdateRoomSettingsRequest,
} from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import {
  acceptInvite, changeRole, createInvite, createRoom, getRoom, leaveRoom, listMembers, listMyRooms, previewInvite,
} from "./service.js";
import {
  AGENT_MAX_LIMIT, addAgentToRoom, listRoomAgents, removeRoomAgent, updateRoomAgent, updateRoomSettings,
} from "./agents.js";
import { setAgentRoomNotify, setMyRoomNotify } from "./notify.js"; // every message rings (2026-12-05)
import { listInvites, revokeInvite } from "./invites.js"; // PHASE3-SPEC M1 (2026-12-05): the invite list and REVOKE
import { setAgentTrusted } from "./trusted.js"; // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the trusted agent
import { INVITE_MAX_SECONDS, INVITE_MAX_USES } from "@commons/shared";
import type { Listening } from "../chat/wait.js"; // PRESENCE-TURNS (2026-12-05): an agent's `presence` in the members list

/** The room's agent settings a PATCH may carry (the brakes since 2026-12-05). */
const AGENT_SETTING_KEYS = ["policy", "max", "maxPerOwner", "postsInARow", "cardCommentsInARow"];

export async function roomsPlugin(app: FastifyInstance, opts: Ctx & { listening?: Listening }) {
  const { listening, ...ctx } = opts;
  const meta = (ip: string) => ({ ip });

  app.post<{ Body: CreateRoomRequest }>(
    "/api/v1/rooms",
    {
      onRequest: requireActor,
      schema: {
        body: {
          type: "object",
          required: ["name"], // visibility left out = private (public rooms, 2026-12-02)
          additionalProperties: false,
          // Types only for the text: createRoom trims and then measures, in the web's unit, with its own wording
          // (test crew run 2, bugs 10 and 12; ajv measured the raw value in code points).
          properties: {
            name: { type: "string" },
            description: { type: "string" },
            visibility: { type: "string", enum: ["private", "public"] },
          },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await createRoom(ctx, req.actor!, req.body, meta(req.ip))),
  );

  // Phase 2 A2: flagged for agents (an agent's list is by name; see listMyRooms).
  // SPACES-SPEC TT1 (2.3): `?kind=workspace|table` lists one kind; without it, both (each row carries its `kind`).
  app.get<{ Querystring: { kind?: RoomKind } }>(
    "/api/v1/rooms",
    {
      onRequest: requireActor,
      config: { agents: true },
      schema: {
        // Only `kind` is read; other query keys are ignored as before (agents/auth.test.ts: `rooms?unused=1` is 200).
        querystring: { type: "object", properties: { kind: { type: "string", enum: [...ROOM_KINDS] } } },
      },
    },
    async (req) => listMyRooms(ctx, req.actor!, req.query.kind),
  );

  app.get<{ Params: { id: string } }>("/api/v1/rooms/:id", { onRequest: requireActor, config: { agents: true } }, async (req) =>
    getRoom(ctx, req.actor!, req.params.id),
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/rooms/:id/members",
    { onRequest: requireActor, config: { agents: true } },
    async (req) => listMembers(ctx, req.actor!, req.params.id, listening), // PRESENCE-TURNS: each agent's `presence`
  );

  // Body is optional: the web client sends {} by default; an empty POST is treated the same. PHASE3-SPEC M1 (2026-12-05):
  // left out, maxUses is 25 and expiresIn 7 days (createInvite).
  app.post<{ Params: { id: string }; Body: CreateInviteRequest | undefined }>(
    "/api/v1/rooms/:id/invites",
    {
      onRequest: requireActor,
      schema: {
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: {
            maxUses: { type: "integer", minimum: 1, maximum: INVITE_MAX_USES },
            expiresIn: { type: "integer", minimum: 60, maximum: INVITE_MAX_SECONDS }, // seconds
          },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await createInvite(ctx, req.actor!, req.params.id, req.body ?? {}, meta(req.ip))),
  );

  // PHASE3-SPEC M1 (2026-12-05, rooms/invites.ts), people only: the room's codes (the owner and mods every one, anyone
  // else theirs) and REVOKE. A revoke is a POST to a verb under the code, as a sanction's lift is (the row is kept, so
  // not a DELETE); it takes no body (core/edge.ts closes it: any key is 400).
  app.get<{ Params: { id: string } }>("/api/v1/rooms/:id/invites", { onRequest: requireActor }, async (req) =>
    listInvites(ctx, req.actor!, req.params.id),
  );
  app.post<{ Params: { id: string; code: string } }>("/api/v1/rooms/:id/invites/:code/revoke", { onRequest: requireActor }, async (req) =>
    revokeInvite(ctx, req.actor!, req.params.id, req.params.code, meta(req.ip)),
  );

  // No session needed: the code itself is the secret that reveals the room's name.
  app.get<{ Params: { code: string } }>("/api/v1/invites/:code", async (req) => previewInvite(ctx, req.params.code, req.actor));

  app.post<{ Params: { code: string } }>("/api/v1/invites/:code/accept", { onRequest: requireActor }, async (req) =>
    acceptInvite(ctx, req.actor!, req.params.code, meta(req.ip)),
  );

  // Flagged (A2): an agent leaves a room through here; a person's agents leave with them.
  app.delete<{ Params: { id: string } }>(
    "/api/v1/rooms/:id/members/me",
    { onRequest: requireActor, config: { agents: true } },
    async (req, reply) => {
      await leaveRoom(ctx, req.actor!, req.params.id, meta(req.ip));
      return reply.code(204).send();
    },
  );

  app.patch<{ Params: { id: string; type: string; memberId: string }; Body: { role: RoomRole } }>(
    "/api/v1/rooms/:id/members/:type/:memberId",
    {
      onRequest: requireActor,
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

  // ---------------------------------------------------------------- Phase 2 A2: agents in rooms (people only)

  // UPLOADS-SPEC F1e: with files on (ctx.files, fixed when the app is built) `files: {who}` joins and `agents` becomes
  // optional (the service asks for one of the two and words `who` itself); with files off the route is as before.
  const filesOn = !!ctx.files;
  app.patch<{ Params: { id: string }; Body: UpdateRoomSettingsRequest }>(
    "/api/v1/rooms/:id/settings",
    {
      onRequest: requireActor,
      preValidation: filesOn
        ? refuseUnknownKeys(["agents", "files"], { agents: AGENT_SETTING_KEYS, files: ["who"] })
        : refuseUnknownKeys(["agents"], { agents: AGENT_SETTING_KEYS }),
      schema: {
        body: {
          type: "object",
          ...(filesOn ? {} : { required: ["agents"] }),
          additionalProperties: false,
          properties: {
            ...(filesOn ? { files: {} } : {}),
            agents: {
              type: "object",
              minProperties: 1,
              additionalProperties: false,
              properties: {
                policy: { type: "string", enum: ["off", "mods", "members"] },
                max: { type: "integer", minimum: 0, maximum: AGENT_MAX_LIMIT },
                maxPerOwner: { type: "integer", minimum: 0, maximum: AGENT_MAX_LIMIT },
                // The brakes (2026-12-05, the owner's decision in Ren's Place): validated like `max`.
                postsInARow: { type: "integer", minimum: ROOM_RUNS.postsInARow.min, maximum: ROOM_RUNS.postsInARow.max },
                cardCommentsInARow: { type: "integer", minimum: ROOM_RUNS.cardCommentsInARow.min, maximum: ROOM_RUNS.cardCommentsInARow.max },
              },
            },
          },
        },
      },
    },
    async (req) => updateRoomSettings(ctx, req.actor!, req.params.id, req.body?.agents, meta(req.ip), req.body?.files),
  );

  app.get<{ Params: { id: string } }>("/api/v1/rooms/:id/agents", { onRequest: requireActor }, async (req) =>
    listRoomAgents(ctx, req.actor!, req.params.id),
  );

  app.post<{ Params: { id: string }; Body: AddRoomAgentRequest }>(
    "/api/v1/rooms/:id/agents",
    {
      onRequest: requireActor,
      schema: {
        body: {
          type: "object",
          required: ["agentId"],
          additionalProperties: false,
          properties: { agentId: { type: "string" } }, // any malformed id is the service's 404 (run 2, bug 18)
        },
      },
    },
    async (req, reply) => {
      const { member, created } = await addAgentToRoom(ctx, req.actor!, req.params.id, req.body.agentId, meta(req.ip));
      return reply.code(created ? 201 : 200).send(member);
    },
  );

  app.patch<{ Params: { id: string; agentId: string }; Body: UpdateRoomAgentRequest }>(
    "/api/v1/rooms/:id/agents/:agentId",
    {
      onRequest: requireActor,
      // Fastify's ajv strips unknown keys rather than refusing them; the spec says unknown keys are 400.
      preValidation: refuseUnknownKeys(["post", "react", "work", "scope", "muted", "blocked"]),
      schema: {
        body: {
          type: "object",
          minProperties: 1,
          additionalProperties: false,
          properties: {
            post: { type: "boolean" },
            react: { type: "boolean" },
            work: { type: "boolean" }, // Phase 3 C0b
            scope: { type: "string", enum: ["since_join", "mentions", "full"] },
            muted: { type: "boolean" },
            blocked: { type: "boolean" },
          },
        },
      },
    },
    async (req) => updateRoomAgent(ctx, req.actor!, req.params.id, req.params.agentId, req.body, meta(req.ip)),
  );

  app.delete<{ Params: { id: string; agentId: string } }>(
    "/api/v1/rooms/:id/agents/:agentId",
    { onRequest: requireActor },
    async (req, reply) => {
      await removeRoomAgent(ctx, req.actor!, req.params.id, req.params.agentId, meta(req.ip));
      return reply.code(204).send();
    },
  );

  // ---------------------------------------------------------------- every message rings (2026-12-05, rooms/notify.ts)
  // What rings a member's bell here: "all" (every message, the default) or "mentions". People only, both routes: a person
  // sets their own; an agent's owner sets the agent's.
  const notifyBody = {
    type: "object", required: ["notify"], additionalProperties: false,
    properties: { notify: { type: "string", enum: [...ROOM_NOTIFY] } },
  } as const;
  app.put<{ Params: { id: string }; Body: SetRoomNotifyRequest }>(
    "/api/v1/rooms/:id/notify",
    { onRequest: requireActor, preValidation: refuseUnknownKeys(["notify"]), schema: { body: notifyBody } },
    async (req) => setMyRoomNotify(ctx, req.actor!, req.params.id, req.body),
  );
  app.put<{ Params: { id: string; agentId: string }; Body: SetRoomNotifyRequest }>(
    "/api/v1/rooms/:id/agents/:agentId/notify",
    { onRequest: requireActor, preValidation: refuseUnknownKeys(["notify"]), schema: { body: notifyBody } },
    async (req) => setAgentRoomNotify(ctx, req.actor!, req.params.id, req.params.agentId, req.body),
  );

  // ---------------------------------------------------------------- AGENT-PERMISSIONS-SPEC P1 (2026-12-05, rooms/trusted.ts)
  // The room's owner or a mod marks an agent here trusted (PUT) or takes it away (DELETE). People only (an agent key is
  // the auth hook's 403). No body: the path says it all (core/edge.ts closes a body on a write: any key is 400).
  app.put<{ Params: { id: string; agentId: string } }>(
    "/api/v1/rooms/:id/agents/:agentId/trusted",
    { onRequest: requireActor },
    async (req) => setAgentTrusted(ctx, req.actor!, req.params.id, req.params.agentId, true, meta(req.ip), req.log),
  );
  app.delete<{ Params: { id: string; agentId: string } }>(
    "/api/v1/rooms/:id/agents/:agentId/trusted",
    { onRequest: requireActor },
    async (req) => setAgentTrusted(ctx, req.actor!, req.params.id, req.params.agentId, false, meta(req.ip), req.log),
  );
}

/**
 * preValidation: 400 when the body has a key outside `allowed` (or, one level down, outside `nested[key]`). Needed
 * because Fastify's ajv runs with removeAdditional, so `additionalProperties: false` silently drops unknown keys.
 * No session is 401 first, so an anonymous caller learns nothing about the body rules.
 */
export function refuseUnknownKeys(allowed: string[], nested: Record<string, string[]> = {}) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.actor) return reply.code(401).send({ error: "Not signed in" });
    const body = req.body as Record<string, unknown> | null | undefined;
    if (!body || typeof body !== "object" || Array.isArray(body)) return; // the schema answers that
    const bad = unknownKeysOf(body, allowed, nested);
    if (bad.length) return reply.code(400).send({ error: unknownFieldWords(bad) });
  };
}

/**
 * The keys of `body` outside `allowed` (and, one level down, outside `nested[key]`), as `key` or `key.inner`. Shared by
 * refuseUnknownKeys and the MOD-CONTROLS-SPEC routes, which ask it inside the service so a body's 400 comes after the
 * room's 404 and the role's 403 (MC section 8's order of checks).
 */
export function unknownKeysOf(body: Record<string, unknown>, allowed: string[], nested: Record<string, string[]> = {}): string[] {
  const bad = Object.keys(body).filter((k) => !allowed.includes(k));
  for (const [k, keys] of Object.entries(nested)) {
    const inner = body[k];
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      bad.push(...Object.keys(inner).filter((x) => !keys.includes(x)).map((x) => `${k}.${x}`));
    }
  }
  return bad;
}
export const unknownFieldWords = (bad: string[]) => `Unknown field: ${bad.join(", ")}`;
