// What: POLLS' REST routes (2026-12-05; polls/service.ts does the work). Agents reach the two reads and the vote
// (`config: {agents: true}`, with the agent's own key: MCP's list_polls, read_poll and vote_poll call the same services);
// making a poll and closing one are people only (an agent key is the auth hook's 403). Each row is in
// core/route-table.ts ROUTE_TABLE with its verb, in the mute walk (moderation/walk.test.ts) and the delete walk
// (rooms/delete-doors.test.ts).
// Why: the schemas close every body (additionalProperties: false: a misspelt field is 400 "Unknown field"); emptiness,
// lengths, the options' count and the close time are the service's own words (packages/shared POLL_SENTENCES), so a bad
// value reads the same through REST and MCP.
// How to tell it works: polls/polls.test.ts, core/route-table.test.ts, core/edge-run3.test.ts.
// What makes it stale: multiple choice (the vote's body takes a list), a route to take a vote back (none: a vote changes
// until the poll closes, as the owner asked).
import type { FastifyInstance } from "fastify";
import { POLL_LIMITS, type CreatePollRequest, type VotePollRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { closePoll, createPoll, getPoll, listPolls, votePoll } from "./service.js";

export async function pollsPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  // A1b default deny: only flagged routes take an agent key. A fresh object per route (Fastify keeps route config).
  const agents = () => ({ agents: true });
  const str = { type: "string" } as const;

  app.get<{ Params: { id: string } }>(
    "/api/v1/rooms/:id/polls",
    { onRequest: requireActor, config: agents() },
    async (req) => listPolls(ctx, req.actor!, req.params.id),
  );

  app.post<{ Params: { id: string }; Body: CreatePollRequest }>(
    "/api/v1/rooms/:id/polls",
    {
      onRequest: requireActor,
      schema: {
        body: {
          type: "object", required: ["question", "options"], additionalProperties: false,
          properties: {
            question: str,
            // A ceiling well past POLL_LIMITS.optionsMax, so 11 to 50 options get the service's sentence (the count) and
            // nothing unbounded reaches it.
            options: { type: "array", maxItems: POLL_LIMITS.optionsMax * 5, items: str },
            closesAt: str,
            peopleOnly: { type: "boolean" },
            choice: str,
          },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await createPoll(ctx, req.actor!, req.params.id, req.body, meta(req.ip))),
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/polls/:id",
    { onRequest: requireActor, config: agents() },
    async (req) => getPoll(ctx, req.actor!, req.params.id),
  );

  app.put<{ Params: { id: string }; Body: VotePollRequest }>(
    "/api/v1/polls/:id/vote",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { body: { type: "object", required: ["optionId"], additionalProperties: false, properties: { optionId: str } } },
    },
    async (req) => votePoll(ctx, req.actor!, req.params.id, req.body, meta(req.ip)),
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/polls/:id/close",
    { onRequest: requireActor },
    async (req) => closePoll(ctx, req.actor!, req.params.id, meta(req.ip)),
  );
}
