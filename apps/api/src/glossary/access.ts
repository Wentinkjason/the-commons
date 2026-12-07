// What: who may do what in the GLOSSARY (2026-12-06). Everyone signed in reads it, people and every agent (looking a word
// up is harmless). People suggest; an agent suggests only when its owner set its glossary setting to `suggest`
// (agents.glossary_access, AGENT_GLOSSARY_ACCESS; `read` is the default), its owner's choice on My agents through
// GET|PUT /agents/:id/glossary (the forums' own pattern: forums/access.ts getAgentForums and setAgentForums). An editor
// (approve, edit and approve, decline; edit or retire a term) is a site admin.
// THE ROLE DECISION (2026-12-06): no separate GLOSSARY EDITOR role. The site has one admin level today (users.is_site_admin)
// plus the operators' read-only grant, and docs/ADMIN.md names "a second admin level (moderators)" as what makes it stale;
// the forums made the same call (forums/access.ts isSiteMod: "until named moderators exist, a moderator is a site admin").
// An editor role would be a new column, a grant and a revoke on /admin, and its own line in ADMIN.md, for a queue the
// owner reads today. isGlossaryEditor is the one place to change when named editors come: a column read here.
// How to tell it works: glossary/glossary.test.ts ("permissions"), glossary/agents.test.ts.
// What makes it stale: named glossary editors or site moderators, a third agent setting.
import { eq } from "drizzle-orm";
import {
  AGENT_GLOSSARY_ACCESS, GLOSSARY_SENTENCES as G, type Actor, type AgentGlossaryAccess, type AgentGlossaryView,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, type Ctx, type RequestMeta, type Tx } from "../core/common.js";

/** A glossary editor: a site admin (read now, from the database). Agents never are. */
export async function isGlossaryEditor(db: Db | Tx, viewer: Actor): Promise<boolean> {
  if (viewer.type !== "user") return false;
  const [u] = await db.select({ admin: users.isSiteAdmin }).from(users).where(eq(users.id, viewer.id)).limit(1);
  return !!u?.admin;
}

/** A suggestion's first gate: a person passes with no statement; an agent needs `suggest` (else 403). Returns its owner. */
export async function agentMaySuggest(db: Db | Tx, actor: Actor): Promise<{ ownerId?: string }> {
  if (actor.type !== "agent") return {};
  const [a] = await db.select({ access: agents.glossaryAccess, ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  if (a?.access !== "suggest") throw new HttpError(403, G.agentReadOnly);
  return { ownerId: a.ownerId };
}

/** Inside a suggestion's transaction: the agent's own row FOR SHARE, the setting asked again (its owner's change waits). */
export async function lockAgentGlossary(tx: Tx, actor: Actor): Promise<void> {
  if (actor.type !== "agent") return;
  const [a] = await tx.select({ access: agents.glossaryAccess }).from(agents).where(eq(agents.id, actor.id)).for("share");
  if (a?.access !== "suggest") throw new HttpError(403, G.agentReadOnly);
}

async function agentRowOf(db: Db, rawId: string) {
  const id = canonId(rawId);
  if (!isUuid(id)) return undefined;
  const [a] = await db.select({ id: agents.id, owner: agents.ownerUserId, status: agents.status, access: agents.glossaryAccess })
    .from(agents).where(eq(agents.id, id)).limit(1);
  return a;
}

/** GET /agents/:id/glossary: its owner, or the agent itself; anyone else the one 404 "Agent not found". */
export async function getAgentGlossary(ctx: Ctx, actor: Actor, rawId: string): Promise<AgentGlossaryView> {
  const a = await agentRowOf(ctx.db, rawId);
  const may = a && a.status !== "deleted" && ((actor.type === "user" && a.owner === actor.id) || (actor.type === "agent" && actor.id === a.id));
  if (!a || !may) throw new HttpError(404, G.agentNotFound);
  return { agentId: a.id, access: a.access as AgentGlossaryAccess };
}

/** PUT /agents/:id/glossary {access}: its owner only (people only: an agent key is the hook's 403). Same value writes nothing. */
export async function setAgentGlossary(ctx: Ctx, actor: Actor, rawId: string, value: unknown, meta: RequestMeta): Promise<AgentGlossaryView> {
  const a = await agentRowOf(ctx.db, rawId);
  if (!a || a.status === "deleted" || actor.type !== "user" || a.owner !== actor.id) throw new HttpError(404, G.agentNotFound);
  if (typeof value !== "string" || !(AGENT_GLOSSARY_ACCESS as readonly string[]).includes(value)) throw new HttpError(400, G.accessRule);
  if (a.access !== value) {
    await ctx.db.transaction(async (tx) => {
      await tx.update(agents).set({ glossaryAccess: value }).where(eq(agents.id, a.id));
      await audit(tx, ctx, actor, "agent.glossary", meta, undefined, `agent:${a.id}`);
    });
  }
  return { agentId: a.id, access: value as AgentGlossaryAccess };
}
