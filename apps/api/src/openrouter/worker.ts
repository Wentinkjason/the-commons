// No model is called unless the adapter is explicitly provided (test-only in this slice).
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Actor, MessageView } from "@commons/shared";
import { assertCan } from "../core/access.js";
import { nowOf } from "../core/clock.js";
import { isUuid, type Ctx } from "../core/common.js";
import { agentRunOf } from "../core/limits.js";
import { agents, rooms } from "../db/schema.js";
import { messageForMember, postMessage } from "../chat/service.js";
import { isPilotOwner } from "./routes.js";
import type { OpenRouterPilot } from "./pilot.js";

const FRESH_MS = 90_000;
const MAX_INPUT_CHARS = 6_000;
const MAX_OUTPUT_CHARS = 2_000;
const KEY_SHAPED = /sk-or-v1-[A-Za-z0-9_-]{16,}/;

type WorkSeat = { id: string; pilotModel: string | null; pilotPersona: string | null };
async function seatsFor(ctx: Ctx, pilot: OpenRouterPilot, owner: string, ids?: string[]) {
  return ctx.db.select({ id: agents.id, pilotModel: agents.pilotModel, pilotPersona: agents.pilotPersona }).from(agents)
    .where(and(eq(agents.ownerUserId, owner), eq(agents.pilotRoomId, pilot.roomId),
      isNull(agents.keyHash), eq(agents.status, "active"), ids ? inArray(agents.id, ids) : undefined)).limit(2);
}

/** Use the existing single-message scope lookup, not a history query. The same post service enforces the real brake. */
export function startPilotWorker(ctx: Ctx, pilot: OpenRouterPilot): () => void {
  if (!pilot.infer) return () => undefined;
  const infer = pilot.infer;
  const seen = new Map<string, number>();
  const busy = new Set<string>();
  let stopped = false;
  const off = ctx.bus.subscribe((ev) => {
    if (stopped || ev.event !== "message.created" || ev.roomId !== pilot.roomId) return;
    const view = ev.data as MessageView;
    if (view.author?.type !== "user" || !view.agentMentions?.length || !isUuid(view.id)) return;
    const owner = view.author.id;
    const lease = pilot.lease(owner);
    if (!lease) return;
    const now = nowOf(ctx).getTime();
    for (const [k, until] of seen) if (until <= now) seen.delete(k);
    if (seen.has(view.id)) return;
    seen.set(view.id, now + FRESH_MS);
    if (busy.has(owner)) return;
    busy.add(owner);
    const eligible = async (agent: WorkSeat): Promise<{ actor: Actor; body: string } | undefined> => {
      if (stopped || !pilot.current(lease) || !await isPilotOwner(ctx, owner, pilot.roomId)) return;
      if (!(await seatsFor(ctx, pilot, owner, [agent.id])).length) return;
      const [room] = await ctx.db.select({ settings: rooms.settings }).from(rooms).where(eq(rooms.id, pilot.roomId)).limit(1);
      if (!room) return;
      const actor: Actor = { type: "agent", id: agent.id };
      const { msg, member } = await messageForMember(ctx.db, actor, view.id);
      const age = nowOf(ctx).getTime() - msg.createdAt.getTime();
      if (msg.roomId !== pilot.roomId || msg.authorType !== "user" || msg.authorId !== owner || msg.kind !== "chat" ||
          msg.deletedAt || msg.hiddenAt || age < 0 || age > FRESH_MS || !msg.body || msg.body.length > MAX_INPUT_CHARS ||
          KEY_SHAPED.test(msg.body) || msg.body.includes(lease.key)) return;
      await assertCan(ctx.db, member, "post", nowOf(ctx));
      const run = await agentRunOf(ctx, pilot.roomId, room.settings, agent.id);
      if (run.count >= run.limit) return; // avoid a model call while the room's ordinary brake is closed
      return { actor, body: msg.body };
    };
    void (async () => {
      try {
        const ids = [...new Set(view.agentMentions?.filter(isUuid) ?? [])];
        if (!ids.length) return;
        const [agent] = await seatsFor(ctx, pilot, owner, ids);
        if (!agent?.pilotModel || !pilot.models.includes(agent.pilotModel)) return;
        if (agent.pilotPersona && (KEY_SHAPED.test(agent.pilotPersona) || agent.pilotPersona.includes(lease.key))) return;
        const source = await eligible(agent);
        if (!source || !pilot.current(lease)) return;
        const response = await infer({ lease, model: agent.pilotModel, text: source.body,
          ...(agent.pilotPersona ? { persona: agent.pilotPersona } : {}), signal: lease.cancellation.signal });
        if (typeof response !== "string" || !response.trim() || response.includes(lease.key) || KEY_SHAPED.test(response)) return;
        const beforePost = await eligible(agent);
        if (!beforePost || beforePost.body !== source.body || !pilot.current(lease)) return;
        // No tool calls, structured mentions, or typed person notifications from untrusted model output.
        const body = response.replaceAll("@", "＠").trim().slice(0, MAX_OUTPUT_CHARS);
        await postMessage(ctx, source.actor, pilot.roomId, { body, replyTo: view.id }, {});
      } catch {
        // Provider errors, prompts and outputs are not logs. Slice C adds fixed private failure states.
      } finally { busy.delete(owner); }
    })();
  });
  return () => { stopped = true; off(); seen.clear(); };
}
