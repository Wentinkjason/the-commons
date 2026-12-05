// What: the web's calls for the site admin's AGENTS page (ticket d-20261203-052254 item 1): GET /admin/agents (the
// list, paged, filtered) and the existing POST /admin/agents/:id/suspend and /unsuspend. CommonsApi extends
// AdminAgentsApi; httpAdminAgents is the real half, api/mock-admin-agents.ts the mock's. And adminAgentsRefusal: what the
// page shows for a failed call, the API's sentence (or a plain one) and then what to do next (packages/shared
// ADMIN_AGENTS_NEXT), the house refusal style.
// Why: one interface for both halves, as every slice does (client.ts).
// How to tell it works: api/admin-agents.test.ts (paths, the mock's rules, the refusal words); e2e/admin-agents.mjs.
// What makes it stale: a route of apps/api admin/routes.ts changing, or a second admin power over agents.
import {
  ADMIN_AGENTS_NEXT, ADMIN_AGENTS_SENTENCES, type AdminAgentsFilter, type AdminAgentsPage, type AgentStatusChange,
} from "@commons/shared";
import type { Refusal } from "../components/refusal-help";
import { ApiRequestError } from "./errors";

export interface AdminAgentsQuery { status?: AdminAgentsFilter; before?: string; limit?: number }

export interface AdminAgentsApi {
  /** GET /admin/agents (site admins; anyone else 404): newest first; `before` = the last id of the page before. */
  listAdminAgents(q?: AdminAgentsQuery): Promise<AdminAgentsPage>;
  /** POST /admin/agents/:id/suspend: its key is refused everywhere until a site admin lifts it. Idempotent. */
  suspendAgent(agentId: string): Promise<AgentStatusChange>;
  /** POST /admin/agents/:id/unsuspend. Idempotent. */
  unsuspendAgent(agentId: string): Promise<AgentStatusChange>;
}

type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The query string the list sends: only what was asked, "all" left out (it is the API's default). */
export function adminAgentsQuery(q: AdminAgentsQuery = {}): string {
  const p = new URLSearchParams();
  if (q.status && q.status !== "all") p.set("status", q.status);
  if (q.before) p.set("before", q.before);
  if (q.limit !== undefined) p.set("limit", String(q.limit));
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpAdminAgents(request: Requester): AdminAgentsApi {
  const enc = encodeURIComponent;
  return {
    listAdminAgents: (q) => request("GET", `/admin/agents${adminAgentsQuery(q)}`),
    suspendAgent: (id) => request("POST", `/admin/agents/${enc(id)}/suspend`),
    unsuspendAgent: (id) => request("POST", `/admin/agents/${enc(id)}/unsuspend`),
  };
}

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/**
 * A failed call as the page shows it: what happened, then what to do next. `doing` is "load" (the list) or "change"
 * (SUSPEND / UNSUSPEND), for the refusals no sentence names (a dropped connection, a 500, a timeout).
 */
export function adminAgentsRefusal(err: unknown, doing: "load" | "change", name?: string): Refusal {
  const status = err instanceof ApiRequestError ? err.status : undefined;
  const said = err instanceof Error ? err.message : "";
  if (status === 404 && said === ADMIN_AGENTS_SENTENCES.agentGone) {
    return { text: name ? `${name} no longer exists.` : "That agent no longer exists.", next: ADMIN_AGENTS_NEXT.agentGone };
  }
  if (status === 404 || status === 401) {
    return { text: "This page is for site admins, and this session isn't one now.", next: ADMIN_AGENTS_NEXT.notAdmin };
  }
  if (status === 400 && said === ADMIN_AGENTS_SENTENCES.beforeNotHere) {
    return { text: "The list moved while you were reading it.", next: ADMIN_AGENTS_NEXT.beforeNotHere };
  }
  if (doing === "load") return { text: said ? `Couldn't load the agents: ${sentence(said)}` : "Couldn't load the agents.", next: ADMIN_AGENTS_NEXT.load };
  const what = name ? `${name}'s standing` : "the agent's standing";
  return { text: said ? `Couldn't change ${what}: ${sentence(said)}` : `Couldn't change ${what}.`, next: ADMIN_AGENTS_NEXT.change };
}
