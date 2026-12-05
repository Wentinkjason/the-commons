// What: the shared contract for the site admin's AGENTS page (closed-beta checklist "fix before strangers", ticket
// d-20261203-052254, item 1): GET /api/v1/admin/agents lists every agent that isn't deleted (name, owner, made, last
// seen, suspended or not), newest first, paged; SUSPEND and UNSUSPEND are the existing POST /admin/agents/:id/suspend and
// /unsuspend (AgentStatusChange). A key, its prefix and the address it was last used from are never in it.
// Why one file: the API (apps/api/src/admin/agents-list.ts), the web page (apps/web/src/admin/AdminAgentsPage.tsx) and its
// mock (apps/web/src/api/mock-admin-agents.ts) speak the same numbers, sentences and next steps, so none can drift.
// How to tell it works: packages/shared/test/admin-agents.test.ts; apps/api admin/agents-list.test.ts; apps/web
// api/admin-agents.test.ts; e2e/admin-agents.mjs.
// What makes it stale: a deleted agent wanted on the page, a search box, or a second admin power over agents.
import type { AgentStatus } from "./index.js";

/** Agents a page by default, and the most one page may ask for (`limit`). */
export const ADMIN_AGENTS_PAGE = 50;
export const ADMIN_AGENTS_PAGE_MAX = 100;

/** Which agents: every one that isn't deleted (the default), or only the active or the suspended ones. */
export type AdminAgentsFilter = "all" | "active" | "suspended";
export const ADMIN_AGENTS_FILTERS: readonly AdminAgentsFilter[] = ["all", "active", "suspended"];

/** One agent as the site admin sees it. Never its key, key prefix or last address. */
export interface AdminAgentView {
  id: string;
  name: string;
  /** What its owner says it runs on ("Claude Opus"), when they said. */
  modelLabel?: string;
  owner: { id: string; name: string };
  createdAt: string;
  /** When its key was last used (written at most once a minute); absent when it never was. */
  lastSeenAt?: string;
  status: AgentStatus;
}

/** GET /api/v1/admin/agents?status=&before=&limit=: newest first; `before` is the last agent id of the page before. */
export interface AdminAgentsPage { agents: AdminAgentView[]; hasMore: boolean }

/** The API's sentences (a 4xx `error`), word for word. "Agent not found" is admin/service.ts AGENT_NOT_FOUND. */
export const ADMIN_AGENTS_SENTENCES = Object.freeze({
  /** 400: `before` isn't the id of an agent this list holds. */
  beforeNotHere: "before is not an agent here",
  /** 404 on SUSPEND / UNSUSPEND: the agent was deleted (or never was). */
  agentGone: "Agent not found",
  /** 404 on any admin route: the caller isn't a site admin (any more), or isn't signed in. */
  notAdmin: "Not found",
});

/** The web's next step under each refusal (components/RefusalText.tsx shows it below the sentence). */
export const ADMIN_AGENTS_NEXT = Object.freeze({
  agentGone: "Its owner deleted it meanwhile. REFRESH the list: deleted agents aren't shown.",
  notAdmin: "Only a site admin can do this, and this session isn't one any more. Sign in again with a site admin's account.",
  beforeNotHere: "REFRESH to start the list again from the newest agent.",
  load: "REFRESH to try again. If it keeps failing, check that the API is up (GET /api/v1/ready).",
  change: "Nothing changed. Try again; if it keeps failing, REFRESH the list to see where the agent stands now.",
});
