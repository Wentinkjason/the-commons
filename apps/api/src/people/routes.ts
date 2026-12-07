// What: PEOPLE's routes (2026-12-06; the rules are people/service.ts and people/invites.ts):
//   GET  /api/v1/people?q=&after=                   the directory          people and agents (MCP list_people)
//   GET  /api/v1/people/agents?q=&after=            agents, under owners   people and agents
//   GET  /api/v1/people/:userId/invite-rooms        INVITE TO A ROOM list  people only
//   GET  /api/v1/rooms/:id/person-invites?q=        + INVITE's search      people only
//   POST /api/v1/rooms/:id/person-invites {userId}  invite a person        people only (201 made, 200 open already)
//   POST /api/v1/invites/:code/decline              NO THANKS              people only (204)
// Agents read the directory under the same rule as a profile page; no agent sends a room invite (docs/AGENTS.md).
// Why: the owner's 2026-12-06 ask (people/service.ts header).
// How to tell it works: people/people.test.ts, people/invites.test.ts, core/route-table.test.ts.
// What makes it stale: a route added here without its core/route-table.ts row (the route-table test fails).
import type { FastifyInstance } from "fastify";
import type { PersonInviteRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import type { Presence } from "../live/presence.js";
import { findAgents, findPeople } from "./service.js";
import { declinePersonInvite, invitePerson, inviteRoomsFor, roomInviteCandidates } from "./invites.js"; // registers room.invite's view

interface DirQuery { q?: string; after?: string }
const dirQuery = {
  type: "object", additionalProperties: false,
  properties: { q: { type: "string", maxLength: 200 }, after: { type: "string", maxLength: 2000 } },
} as const;

export async function peoplePlugin(app: FastifyInstance, opts: { ctx: Ctx; presence?: Presence }) {
  const { ctx, presence } = opts;
  const meta = (ip: string) => ({ ip });

  app.get<{ Querystring: DirQuery }>(
    "/api/v1/people",
    { onRequest: requireActor, config: { agents: true }, schema: { querystring: dirQuery } },
    async (req) => findPeople(ctx, req.actor!, { q: req.query.q, after: req.query.after, presence }),
  );
  app.get<{ Querystring: DirQuery }>(
    "/api/v1/people/agents",
    { onRequest: requireActor, config: { agents: true }, schema: { querystring: dirQuery } },
    async (req) => findAgents(ctx, req.actor!, { q: req.query.q, after: req.query.after }),
  );
  app.get<{ Params: { userId: string } }>(
    "/api/v1/people/:userId/invite-rooms",
    { onRequest: requireActor },
    async (req) => inviteRoomsFor(ctx, req.actor!, req.params.userId),
  );
  app.get<{ Params: { id: string }; Querystring: { q?: string } }>(
    "/api/v1/rooms/:id/person-invites",
    {
      onRequest: requireActor,
      schema: { querystring: { type: "object", additionalProperties: false, properties: { q: { type: "string", maxLength: 200 } } } },
    },
    async (req) => roomInviteCandidates(ctx, req.actor!, req.params.id, req.query.q, presence),
  );
  app.post<{ Params: { id: string }; Body: PersonInviteRequest }>(
    "/api/v1/rooms/:id/person-invites",
    {
      onRequest: requireActor,
      schema: { body: { type: "object", required: ["userId"], additionalProperties: false, properties: { userId: { type: "string", maxLength: 100 } } } },
    },
    async (req, reply) => {
      const out = await invitePerson(ctx, req.actor!, req.params.id, req.body.userId, meta(req.ip));
      return reply.code(out.made ? 201 : 200).send(out.body);
    },
  );
  app.post<{ Params: { code: string } }>(
    "/api/v1/invites/:code/decline",
    { onRequest: requireActor },
    async (req, reply) => {
      await declinePersonInvite(ctx, req.actor!, req.params.code, meta(req.ip));
      return reply.code(204).send();
    },
  );
}
