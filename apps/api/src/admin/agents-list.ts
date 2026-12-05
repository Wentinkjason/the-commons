// What: GET /api/v1/admin/agents (closed-beta checklist "fix before strangers", ticket d-20261203-052254 item 1): every
// agent that isn't deleted, newest first, for the site admin's AGENTS page: name, model label, owner (id and name), when
// it was made, when its key was last used ("last seen"), active or suspended. `status` filters (all, active,
// suspended), `before` is the last id of the page before, `limit` 1..ADMIN_AGENTS_PAGE_MAX. Site admins only: the route
// meets beta/routes.ts siteAdminGate (everyone else 404), and requireSiteAdmin is asked here again.
// Why: suspend and unsuspend existed only as routes; an admin had to know an agent's id from the database to use them.
// Never in the answer: a key, its prefix, its hash, or the address it was last used from (keyLastUsedIp).
// How to tell it works: admin/agents-list.test.ts; rooms/delete-doors.test.ts (its door line); e2e/admin-agents.mjs.
// What makes it stale: deleted agents wanted on the page, a search, or the agents table gaining a field the admin needs.
import { and, desc, eq, ne, sql } from "drizzle-orm";
import {
  ADMIN_AGENTS_PAGE, ADMIN_AGENTS_PAGE_MAX, ADMIN_AGENTS_SENTENCES, type Actor, type AdminAgentView, type AdminAgentsFilter,
  type AdminAgentsPage, type AgentStatus,
} from "@commons/shared";
import { agents, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, type Ctx } from "../core/common.js";
import { requireSiteAdmin } from "./service.js";

export interface AdminAgentsQuery { status?: AdminAgentsFilter; before?: string; limit?: number }

export async function listAdminAgents(ctx: Ctx, actor: Actor, q: AdminAgentsQuery): Promise<AdminAgentsPage> {
  await requireSiteAdmin(ctx, actor);
  const limit = Math.min(Math.max(Math.floor(q.limit ?? ADMIN_AGENTS_PAGE), 1), ADMIN_AGENTS_PAGE_MAX);
  const status = q.status ?? "all";
  const live = ne(agents.status, "deleted");
  let where = status === "all" ? live : and(live, eq(agents.status, status))!;
  const before = q.before ? canonId(q.before) : undefined; // canonId: an id in any letter case is the same agent
  if (before !== undefined) {
    if (!isUuid(before)) throw new HttpError(400, ADMIN_AGENTS_SENTENCES.beforeNotHere);
    // Any agent row anchors, a deleted one too (review card #1, Scout 2): the anchor only supplies (created_at, id), and
    // the page's last agent deleted between reads must not make MORE fail. A deleted row is still never listed (`where`).
    const [c] = await ctx.db.select({ id: agents.id }).from(agents).where(eq(agents.id, before)).limit(1);
    if (!c) throw new HttpError(400, ADMIN_AGENTS_SENTENCES.beforeNotHere);
    where = and(where, sql`(${agents.createdAt}, ${agents.id}) < (select b.created_at, b.id from agents b where b.id = ${before}::uuid)`)!;
  }
  const rows = await ctx.db
    .select({
      id: agents.id, name: agents.name, modelLabel: agents.modelLabel, createdAt: agents.createdAt,
      lastSeenAt: agents.keyLastUsedAt, status: agents.status, ownerId: agents.ownerUserId, ownerName: users.displayName,
    })
    .from(agents)
    .innerJoin(users, eq(users.id, agents.ownerUserId))
    .where(where)
    .orderBy(desc(agents.createdAt), desc(agents.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit).map((r): AdminAgentView => ({
    id: r.id,
    name: r.name,
    ...(r.modelLabel ? { modelLabel: r.modelLabel } : {}),
    owner: { id: r.ownerId, name: r.ownerName },
    createdAt: r.createdAt.toISOString(),
    ...(r.lastSeenAt ? { lastSeenAt: r.lastSeenAt.toISOString() } : {}),
    status: r.status as AgentStatus,
  }));
  return { agents: page, hasMore: rows.length > limit };
}
