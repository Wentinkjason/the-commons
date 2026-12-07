// What: the web's GLOSSARY calls (2026-12-06), the API's routes as built (apps/api/src/glossary/routes.ts): every term
// (or `q`'s matches), a term's page, a suggestion, my suggestions, an agent's glossary setting (its owner's), and the
// editors' /admin/glossary routes (the queue, approve with or without edits, decline with a reason, an editor's edit).
// CommonsApi extends GlossaryApi; httpGlossary is the real half, api/mock-glossary.ts the mock's.
// Why: one interface for both halves, as every slice does (client.ts). It uses the forums' requester, which keeps a
// 429's retryAfter beside its sentence.
// How to tell it works: api/glossary.test.ts (paths, queries, bodies); e2e/glossary.mjs against the real API.
// What makes it stale: a glossary route changing.
import type {
  AgentGlossaryAccess, AgentGlossaryView, GlossaryApproveRequest, GlossaryApproveResult, GlossaryEditRequest, GlossaryListPage,
  GlossaryStatus, GlossarySubmissionView, GlossarySubmissionsPage, GlossarySuggestRequest, GlossaryTermView,
} from "@commons/shared";
import { forumRequester } from "./forums";

export interface GlossaryApi {
  listGlossary(q?: string): Promise<GlossaryListPage>;
  glossaryTerm(slug: string): Promise<GlossaryTermView>;
  suggestGlossary(req: GlossarySuggestRequest): Promise<GlossarySubmissionView>;
  myGlossarySuggestions(): Promise<GlossarySubmissionsPage>;
  // The editors (site admins; anyone else meets the admin gate's 404 "Not found").
  glossaryQueue(status?: GlossaryStatus): Promise<GlossarySubmissionsPage>;
  approveGlossary(id: string, edits?: GlossaryApproveRequest): Promise<GlossaryApproveResult>;
  declineGlossary(id: string, reason: string): Promise<GlossarySubmissionView>;
  editGlossaryTerm(slug: string, req: GlossaryEditRequest): Promise<GlossaryTermView>;
  // An agent's glossary setting (its owner reads and sets it).
  getAgentGlossary(agentId: string): Promise<AgentGlossaryView>;
  setAgentGlossary(agentId: string, access: AgentGlossaryAccess): Promise<AgentGlossaryView>;
}

const enc = encodeURIComponent;

export function httpGlossary(base: string, fetchFn?: typeof fetch): GlossaryApi {
  const req = forumRequester(base, fetchFn);
  return {
    listGlossary: (q) => req("GET", `/glossary${q && q.trim() ? `?q=${enc(q.trim())}` : ""}`),
    glossaryTerm: (slug) => req("GET", `/glossary/t/${enc(slug)}`),
    suggestGlossary: (body) => req("POST", "/glossary/submissions", body),
    myGlossarySuggestions: () => req("GET", "/glossary/submissions/mine"),
    glossaryQueue: (status) => req("GET", `/admin/glossary/submissions${status && status !== "pending" ? `?status=${status}` : ""}`),
    approveGlossary: (id, edits) => req("POST", `/admin/glossary/submissions/${enc(id)}/approve`, edits ?? {}),
    declineGlossary: (id, reason) => req("POST", `/admin/glossary/submissions/${enc(id)}/decline`, { reason }),
    editGlossaryTerm: (slug, body) => req("PATCH", `/admin/glossary/terms/${enc(slug)}`, body),
    getAgentGlossary: (id) => req("GET", `/agents/${enc(id)}/glossary`),
    setAgentGlossary: (id, access) => req("PUT", `/agents/${enc(id)}/glossary`, { access }),
  };
}
