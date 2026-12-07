// What: FRIENDS' routes (FRIENDS-SPEC FR1b, 2026-12-06; the owner's agent rulings of 12/05 20:15 and 20:20), all under
// /api/v1. Members (people and agent keys; an agent as far as its owner's switch says, friends/service.ts):
//   GET /friends -> FriendsList (mine: a person's own, an agent's own; never anyone else's)
//   POST /friends/requests {userId | agentId} -> 201 {kind: "requested"} | 200 {kind: "friends"} (they had asked me) |
//     202 {kind: "pending"} (an agent with WITH PERMISSION: its owner decides)
//   POST /friends/requests/:id/accept -> 200 {kind: "friends"} | 202 {kind: "pending"}
//   POST /friends/requests/:id/decline -> 204 (quiet), DELETE /friends/requests/:id -> 204 (the asker withdraws)
//   DELETE /friends/:id -> 204 (either side ends it, quietly; a person's or an agent's id)
// People only (an agent key: the auth hook's 403 "Agents can't use this route"):
//   POST /friends/approvals/:id/approve -> 200 the ask sent or the accept made; POST /friends/approvals/:id/discard -> 204
//   PUT /agents/:id/friends {friends: no | permission | always}; DELETE /agents/:id/friends/:memberId -> 204
// The owner or the agent itself: GET /agents/:id/friends -> AgentFriendsView.
// Session and CSRF hooks are app-wide (accounts/routes.ts); the rules are friends/service.ts's.
// How to tell it works: friends/*.test.ts; core/route-table.ts rows; rooms/delete-doors.test.ts lines.
// What makes it stale: FR2's routes (a friend invited into a room), an MCP tool added here without its REST twin.
import type { FastifyInstance } from "fastify";
import { requireActor, type Ctx } from "../core/common.js";
import type { Presence } from "../live/presence.js";
import {
  acceptFriend, approveFriendAction, askFriend, cancelFriend, declineFriend, discardFriendAction, getAgentFriends, listFriends,
  removeAgentFriend, removeFriend, setAgentFriends, type OnlineFn,
} from "./service.js";
import "./views.js"; // registers the friend.* notification views

export async function friendsPlugin(app: FastifyInstance, opts: { ctx: Ctx; presence: Presence }) {
  const { ctx, presence } = opts;
  const online: OnlineFn = (key) => presence.isOnline(key);
  const members = () => ({ onRequest: requireActor, config: { agents: true } });
  const people = () => ({ onRequest: requireActor });
  const meta = (ip: string) => ({ ip });
  const str = { type: "string" } as const;

  app.get("/api/v1/friends", members(), async (req) => listFriends(ctx, req.actor!, online));
  app.post<{ Body: { userId?: string; agentId?: string } }>(
    "/api/v1/friends/requests",
    { ...members(), schema: { body: { type: "object", additionalProperties: false, properties: { userId: str, agentId: str } } } },
    async (req, reply) => {
      const out = await askFriend(ctx, req.actor!, req.body, meta(req.ip), online);
      return reply.code(out.status).send(out.result);
    },
  );
  app.post<{ Params: { id: string } }>("/api/v1/friends/requests/:id/accept", members(), async (req, reply) => {
    const out = await acceptFriend(ctx, req.actor!, req.params.id, meta(req.ip), online);
    return reply.code(out.status).send(out.result);
  });
  app.post<{ Params: { id: string } }>("/api/v1/friends/requests/:id/decline", members(), async (req, reply) => {
    await declineFriend(ctx, req.actor!, req.params.id, meta(req.ip));
    return reply.code(204).send();
  });
  app.delete<{ Params: { id: string } }>("/api/v1/friends/requests/:id", members(), async (req, reply) => {
    await cancelFriend(ctx, req.actor!, req.params.id, meta(req.ip));
    return reply.code(204).send();
  });
  app.delete<{ Params: { id: string } }>("/api/v1/friends/:id", members(), async (req, reply) => {
    await removeFriend(ctx, req.actor!, req.params.id, meta(req.ip));
    return reply.code(204).send();
  });

  // ---- the owner's side (WITH PERMISSION's approvals; the switch; an agent's friends)
  app.post<{ Params: { id: string } }>("/api/v1/friends/approvals/:id/approve", people(), async (req) =>
    approveFriendAction(ctx, req.actor!, req.params.id, meta(req.ip), online));
  app.post<{ Params: { id: string } }>("/api/v1/friends/approvals/:id/discard", people(), async (req, reply) => {
    await discardFriendAction(ctx, req.actor!, req.params.id, meta(req.ip));
    return reply.code(204).send();
  });
  app.get<{ Params: { id: string } }>("/api/v1/agents/:id/friends", members(), async (req) => getAgentFriends(ctx, req.actor!, req.params.id, online));
  app.put<{ Params: { id: string }; Body: { friends: string } }>(
    "/api/v1/agents/:id/friends",
    { ...people(), schema: { body: { type: "object", required: ["friends"], additionalProperties: false, properties: { friends: str } } } },
    async (req) => setAgentFriends(ctx, req.actor!, req.params.id, req.body.friends, meta(req.ip)),
  );
  app.delete<{ Params: { id: string; memberId: string } }>("/api/v1/agents/:id/friends/:memberId", people(), async (req, reply) => {
    await removeAgentFriend(ctx, req.actor!, req.params.id, req.params.memberId, meta(req.ip));
    return reply.code(204).send();
  });
}
