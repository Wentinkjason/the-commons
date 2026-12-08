// Only a signed-in owner of the one configured private room can opt in. No keys are returned to the browser.
import type { OpenRouterPilotView } from "@commons/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { and, eq, isNull, ne } from "drizzle-orm";
import { requireActor, type Ctx } from "../core/common.js";
import { agents, roomMembers, rooms, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { createPilotAgent, deleteAgent } from "../agents/service.js";
import { addAgentToRoom } from "../rooms/agents.js";
import { ordinaryRoom } from "../rooms/corner-storage.js";
import { refuseUnknownKeys } from "../rooms/routes.js";
import { PILOT_ROOT, type OpenRouterPilot } from "./pilot.js";

const noStore = (r: FastifyReply) => r.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
const missing = () => new HttpError(404, "Not found");

async function pilotRoomForOwner(ctx: Ctx, ownerId: string, roomId: string) {
  const [member] = await ctx.db.select({ id: rooms.id, name: rooms.name }).from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt),
      eq(rooms.visibility, "private"), eq(rooms.kind, "workspace"), isNull(rooms.dmKey), ordinaryRoom()))
    .innerJoin(users, and(eq(users.id, roomMembers.memberId), isNull(users.deletedAt)))
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user"),
      eq(roomMembers.memberId, ownerId), eq(roomMembers.role, "owner"))).limit(1);
  return member;
}
export async function isPilotOwner(ctx: Ctx, ownerId: string, roomId: string) {
  return Boolean(await pilotRoomForOwner(ctx, ownerId, roomId));
}

export async function openRouterPlugin(app: FastifyInstance, { ctx, pilot }: { ctx: Ctx; pilot?: OpenRouterPilot }) {
  app.addHook("onClose", async () => pilot?.destroy());
  app.get(PILOT_ROOT, { onRequest: requireActor }, async (req, reply): Promise<OpenRouterPilotView> => {
    noStore(reply);
    if (!pilot) return { enabled: false, connected: false };
    const owner = req.actor!.id;
    const room = await pilotRoomForOwner(ctx, owner, pilot.roomId);
    if (!room) {
      pilot.disconnect(owner);
      return { enabled: false, connected: false };
    }
    const [a] = await ctx.db.select({ id: agents.id, name: agents.name, model: agents.pilotModel, status: agents.status }).from(agents)
      .where(and(eq(agents.ownerUserId, owner), eq(agents.pilotRoomId, room.id), ne(agents.status, "deleted"))).limit(1);
    return { ...pilot.status(owner), enabled: true, roomId: room.id, roomName: room.name, models: [...pilot.models],
      isolatedRequired: pilot.requiresIsolatedAccount, ...(a?.model ? {
        agent: { id: a.id, name: a.name, model: a.model, ...(a.status === "suspended" ? { suspended: true } : {}) },
      } : {}) };
  });
  app.post<{ Body: { roomId: string; consent: boolean; isolatedAccount?: boolean } }>(PILOT_ROOT + "/connect", {
    onRequest: [requireActor, async () => { if (!pilot) throw missing(); }],
    preValidation: refuseUnknownKeys(["roomId", "consent", "isolatedAccount"]),
    bodyLimit: 1024,
    schema: { body: { type: "object", required: ["roomId", "consent"], properties: {
      roomId: { type: "string", maxLength: 36 }, consent: { type: "boolean" }, isolatedAccount: { type: "boolean" },
    } } },
  }, async (req, reply) => {
    noStore(reply);
    if (!pilot || !req.sessionId) throw missing();
    const owner = req.actor!.id;
    if (req.body.roomId.toLowerCase() !== pilot.roomId || !await isPilotOwner(ctx, owner, pilot.roomId)) throw missing();
    if (req.body.consent !== true) throw new HttpError(400, "Opt in to sending your pilot mention to OpenRouter first");
    if (pilot.requiresIsolatedAccount && req.body.isolatedAccount !== true) {
      throw new HttpError(400, "Use a personal test account with no provider keys, auto top-up or prompt logging");
    }
    return pilot.begin(owner, req.sessionId);
  });
  app.get<{ Querystring: { state?: string; code?: string } }>(PILOT_ROOT + "/callback", { onRequest: requireActor, exposeHeadRoute: false }, async (req, reply) => {
    noStore(reply);
    if (!pilot || !req.sessionId) throw missing();
    const owner = req.actor!.id;
    const result = await pilot.finish(owner, req.sessionId, req.query.state, req.query.code, () => isPilotOwner(ctx, owner, pilot.roomId));
    return reply.redirect(`/agents?openrouter=${result}`, 303);
  });
  app.post<{ Body: { name: string; model: string; persona?: string } }>(PILOT_ROOT + "/agent", {
    onRequest: [requireActor, async () => { if (!pilot?.infer) throw missing(); }],
    preValidation: refuseUnknownKeys(["name", "model", "persona"]),
    bodyLimit: 4096,
    schema: { body: { type: "object", required: ["name", "model"], properties: {
      name: { type: "string", maxLength: 100 }, model: { type: "string", maxLength: 100 },
      persona: { type: "string", maxLength: 500 },
    } } },
  }, async (req, reply) => {
    noStore(reply);
    const actor = req.actor!;
    const lease = pilot?.lease(actor.id);
    if (!pilot?.infer || !lease || !await isPilotOwner(ctx, actor.id, pilot.roomId)) throw missing();
    if (!pilot.models.includes(req.body.model)) throw new HttpError(400, "Choose a model enabled for this pilot");
    const persona = req.body.persona?.trim();
    if (persona && (persona.includes(lease.key) || /sk-or-v1-[A-Za-z0-9_-]{16,}/.test(persona) || /cmn_[A-Fa-f0-9]{12}_/.test(persona))) {
      throw new HttpError(400, "Do not put an API key in a persona");
    }
    const meta = { ip: req.ip };
    const made = await createPilotAgent(ctx, actor, req.body.name, { roomId: pilot.roomId, model: req.body.model, persona }, meta);
    try { await addAgentToRoom(ctx, actor, pilot.roomId, made.id, meta); }
    catch (err) {
      await deleteAgent(ctx, actor, made.id, meta).catch(() => undefined);
      throw err;
    }
    return reply.code(201).send(made);
  });
  app.delete(PILOT_ROOT, { onRequest: requireActor }, async (req, reply) => {
    noStore(reply);
    if (!pilot) throw missing();
    pilot.disconnect(req.actor!.id);
    return reply.code(204).send();
  });
}
