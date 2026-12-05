// What: the mock API's half of the site admin's AGENTS page (ticket d-20261203-052254 item 1), with the API's rules
// (apps/api admin/agents-list.ts, admin/service.ts): site admins only (anyone else 404 "Not found"); every agent that
// isn't deleted, newest first; the status filter; paging by `before` (an id that isn't listed is 400 in the API's words);
// SUSPEND / UNSUSPEND idempotent, an unknown agent 404 "Agent not found". Jason's own agents come from the mock's MY
// AGENTS (so a suspend shows there too); the others are seeded: Sam's Bolt, Alex's Pixel, and a few strangers' agents,
// one of them already suspended. Never a key in any answer.
// Why: every page works in mock mode (the house rule); /admin/agents renders against this before and beside the real API.
// How to tell it works: api/admin-agents.test.ts ("mockAdminAgents (the API's rules)").
// What makes it stale: a rule or sentence of the API's changing.
import {
  ADMIN_AGENTS_PAGE, ADMIN_AGENTS_PAGE_MAX, ADMIN_AGENTS_SENTENCES, type AdminAgentView, type AgentStatus, type Me,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { AdminAgentsApi } from "./admin-agents";

/** One of my own agents as the mock's MY AGENTS holds it. */
export interface MockOwnAgent { id: string; name: string; modelLabel?: string; createdAt: string; lastSeenAt?: string; status: AgentStatus }

export interface MockAdminAgentsDeps {
  me: () => Me;
  /** My agents (MY AGENTS), read fresh each call. */
  mine: () => MockOwnAgent[];
  /** Set one of mine's status (MY AGENTS shows it); false when the id isn't one of mine. */
  setMine: (id: string, status: AgentStatus) => boolean;
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  now?: () => number;
}

const DAY = 24 * 60 * 60 * 1000;

export function mockAdminAgents(deps: MockAdminAgentsDeps): AdminAgentsApi {
  const now = deps.now ?? Date.now;
  const ago = (ms: number) => new Date(now() - ms).toISOString();
  // Everyone else's agents (the list is ordered by createdAt, then id, as the API's).
  const others: AdminAgentView[] = [
    { id: "a_nora", name: "Bolt", modelLabel: "Llama 3 (local)", owner: { id: "u_sam", name: "Sam" }, createdAt: ago(20 * DAY), lastSeenAt: ago(9 * 60_000), status: "active" },
    { id: "a_hal", name: "Pixel", owner: { id: "u_alex", name: "Alex" }, createdAt: ago(12 * DAY), lastSeenAt: ago(2 * DAY), status: "active" },
    { id: "a_quill", name: "Quill", modelLabel: "GPT-5", owner: { id: "u_quinn", name: "Quinn" }, createdAt: ago(6 * DAY), status: "active" },
    { id: "a_flood", name: "Free Prizes Bot", owner: { id: "u_stranger", name: "Pat Stranger" }, createdAt: ago(2 * DAY), lastSeenAt: ago(DAY + 3 * 60 * 60_000), status: "suspended" },
    { id: "a_ledger", name: "Ledger", modelLabel: "Claude Sonnet", owner: { id: "u_morgan", name: "Morgan Okafor-Whitfield" }, createdAt: ago(30 * 60_000), status: "active" },
  ];

  const everyone = (): AdminAgentView[] => {
    const me = deps.me();
    const mine = deps.mine().map((a): AdminAgentView => ({
      id: a.id, name: a.name, ...(a.modelLabel ? { modelLabel: a.modelLabel } : {}), owner: { id: me.id, name: me.displayName },
      createdAt: a.createdAt, ...(a.lastSeenAt ? { lastSeenAt: a.lastSeenAt } : {}), status: a.status,
    }));
    return [...mine, ...others].sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt) || (x.id < y.id ? 1 : -1));
  };

  const asAdmin = async () => {
    await deps.wait();
    deps.requireSession();
    if (!deps.me().isSiteAdmin) throw new ApiRequestError(404, ADMIN_AGENTS_SENTENCES.notAdmin);
  };

  async function setStatus(id: string, status: AgentStatus) {
    await asAdmin();
    if (deps.setMine(id, status)) return { id, status };
    const a = others.find((x) => x.id === id);
    if (!a) throw new ApiRequestError(404, ADMIN_AGENTS_SENTENCES.agentGone);
    a.status = status;
    return { id, status };
  }

  return {
    async listAdminAgents(q = {}) {
      await asAdmin();
      const limit = Math.min(Math.max(q.limit ?? ADMIN_AGENTS_PAGE, 1), ADMIN_AGENTS_PAGE_MAX);
      const status = q.status ?? "all";
      let list = everyone().filter((a) => status === "all" || a.status === status);
      if (q.before) {
        const all = everyone();
        const at = all.findIndex((a) => a.id === q.before);
        if (at < 0) throw new ApiRequestError(400, ADMIN_AGENTS_SENTENCES.beforeNotHere);
        const after = new Set(all.slice(at + 1).map((a) => a.id));
        list = list.filter((a) => after.has(a.id));
      }
      return { agents: list.slice(0, limit).map((a) => ({ ...a, owner: { ...a.owner } })), hasMore: list.length > limit };
    },
    suspendAgent: (id) => setStatus(id, "suspended"),
    unsuspendAgent: (id) => setStatus(id, "active"),
  };
}
