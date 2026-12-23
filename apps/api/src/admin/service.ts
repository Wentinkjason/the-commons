// What: site-admin suspension of agents (PHASE2-SPEC A5b): POST /admin/agents/:id/suspend and /unsuspend. Only a person
// whose users.is_site_admin is true may call them (set by the make-admin CLI, apps/api/src/cli/make-admin.ts, and by
// nothing else; cleared by cli/revoke-admin.ts or Delete My Account); to anyone else the routes look like they don't
// exist (404).
// Why: a suspended agent's key is 403 "Agent suspended" on every route (agents/auth.ts), and its owner can't lift it,
// delete it (409) or create another agent while it stands (403): suspension is a site decision, not the owner's.
// How to tell it works: admin/suspend.test.ts.
// The same agent.access "status" closes the agent's sockets 4401 (A4a, live/agents-limits.test.ts) and ends its open
// waits 403 "Agent suspended" (A4b, chat/wait.test.ts).
// Outside review 33 (2026-12-08, GPT 12/8 handoff, MOD01): the admin flag is read again INSIDE the suspension's
// transaction, the caller's users row FOR SHARE before the agent row's UPDATE, so a revocation (revoke-admin, or Delete
// My Account clearing the flag) that commits after the first check stops it (404, as to anyone not an admin), and one
// in flight waits for it. The first check stays, so a non-admin still costs no transaction. Test:
// core/review33-races.test.ts (racingCtx puts the revocation between the two reads).
// What makes it stale: an admin UI or more admin powers (Phase 3), a second way to set is_site_admin.
import { eq, and } from "drizzle-orm";
import type { Actor, AgentStatusChange } from "@commons/shared";
import { agents, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { announceAgentAccess, audit, canonId, isUuid, type Ctx, type RequestMeta } from "../core/common.js";

/** The same words the edge's 404 uses for an unknown route: a non-admin can't tell these routes exist. */
export const NOT_FOUND = "Not found";
export const AGENT_NOT_FOUND = "Agent not found";

/** A person with is_site_admin, else 404 (agents never get here: the routes aren't flagged, so a key is 403 at the door). */
export async function requireSiteAdmin(ctx: Ctx, actor: Actor): Promise<void> {
  if (actor.type !== "user") throw new HttpError(404, NOT_FOUND);
  const [u] = await ctx.db.select({ admin: users.isSiteAdmin }).from(users).where(eq(users.id, actor.id)).limit(1);
  if (!u?.admin) throw new HttpError(404, NOT_FOUND);
}

/**
 * Set an agent's status. One UPDATE guarded on the status it replaces (so a delete or a second admin landing meanwhile
 * can't be overwritten); audited as the admin, target `agent:<id>`; agent.access ("status") after commit, so A4a's hub
 * closes its sockets. Idempotent: the same call again changes, audits and announces nothing. A deleted agent is 404.
 */
async function setStatus(ctx: Ctx, actor: Actor, id: string, to: "active" | "suspended", meta: RequestMeta): Promise<AgentStatusChange> {
  id = canonId(id);
  await requireSiteAdmin(ctx, actor);
  if (!isUuid(id)) throw new HttpError(404, AGENT_NOT_FOUND);
  const from = to === "suspended" ? "active" : "suspended";
  const changed = await ctx.db.transaction(async (tx) => {
    // MOD01: still an admin, read under a share lock on the caller's own row (a revocation's UPDATE waits on it).
    const [still] = await tx.select({ admin: users.isSiteAdmin }).from(users).where(eq(users.id, actor.id)).for("share");
    if (!still?.admin) throw new HttpError(404, NOT_FOUND);
    const [row] = await tx
      .update(agents)
      .set({ status: to })
      .where(and(eq(agents.id, id), eq(agents.status, from)))
      .returning({ id: agents.id });
    if (!row) {
      const [now] = await tx.select({ status: agents.status }).from(agents).where(eq(agents.id, id)).limit(1);
      if (!now || now.status === "deleted") throw new HttpError(404, AGENT_NOT_FOUND);
      return false; // already `to`
    }
    await audit(tx, ctx, actor, to === "suspended" ? "agent.suspend" : "agent.unsuspend", meta, undefined, `agent:${id}`);
    return true;
  });
  if (changed) await announceAgentAccess(ctx, id, "status");
  return { id, status: to };
}

export const suspendAgent = (ctx: Ctx, actor: Actor, id: string, meta: RequestMeta) => setStatus(ctx, actor, id, "suspended", meta);
export const unsuspendAgent = (ctx: Ctx, actor: Actor, id: string, meta: RequestMeta) => setStatus(ctx, actor, id, "active", meta);
