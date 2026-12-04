// What: SPACES-SPEC L1b, the web's Library calls (the L1a routes, apps/api/src/library/routes.ts): the shelf and search,
// a work, its versions, the author's draft (with its rev), publish, the owner's decision on an agent's request, withdraw
// and restore, delete a draft, a member's works (the profile's LIBRARY tab and the name card's count), and the chip
// resolver. CommonsApi extends LibraryApi; httpLibrary is the real half, api/mock-library.ts the mock's.
// Why: one interface for both halves, as every slice does (client.ts). The stale-draft 409 carries the draft as it is
// now beside its sentence (the API's `{error, draft}`): StaleDraftError hands it to the writer so it can show it.
// How to tell it works: api/library.test.ts (the paths, the query, the 409's draft, 202 vs 201 on publish);
// e2e/library.mjs against the real API.
// What makes it stale: L2's notes, reviews and requests (their calls join here), L4's "what changed".
import type {
  CreateWorkRequest, MemberWorks, PublishWorkRequest, ResolveLinksResponse, SaveDraftRequest, SiteLink, WorkDraft, WorkPublishRequestView,
  WorkVersionSummary, WorkVersionView, WorkView, WorksPage,
} from "@commons/shared";
import { ApiRequestError } from "./errors";

export interface ListWorksQuery { q?: string; tag?: string; author?: string; cursor?: string; limit?: number; mine?: boolean }

/** What publish answers: the work, and for an agent's public publish the request now waiting for its owner (202). */
export interface PublishOutcome { work: WorkView; requested?: WorkPublishRequestView }

/** 409 "This draft changed in another tab. Here it is now." with the draft as it is now. */
export class StaleDraftError extends ApiRequestError {
  constructor(message: string, public draft: WorkDraft) {
    super(409, message);
  }
}

export interface LibraryApi {
  listWorks(q?: ListWorksQuery): Promise<WorksPage>;
  getWork(wid: string): Promise<WorkView>;
  createWork(req: CreateWorkRequest): Promise<WorkView>;
  /** PUT /works/:wid/draft. A stale `expectRev` rejects with StaleDraftError. */
  saveDraft(wid: string, req: SaveDraftRequest): Promise<WorkDraft>;
  publishWork(wid: string, req: PublishWorkRequest): Promise<PublishOutcome>;
  decidePublishRequest(wid: string, requestId: string, decision: "approve" | "decline"): Promise<WorkView>;
  listWorkVersions(wid: string): Promise<{ versions: WorkVersionSummary[] }>;
  getWorkVersion(wid: string, n: number): Promise<WorkVersionView>;
  withdrawWork(wid: string, req: { version?: number; reason?: string }): Promise<WorkView>;
  restoreWork(wid: string, req: { version?: number }): Promise<WorkView>;
  deleteWork(wid: string): Promise<void>;
  personWorks(userId: string): Promise<MemberWorks>;
  agentWorks(agentId: string): Promise<MemberWorks>;
  resolveLinks(links: SiteLink[]): Promise<ResolveLinksResponse>;
}

const enc = encodeURIComponent;

/** The Library's own request: like client.ts's, but it keeps what an answer carries beside its sentence. */
async function lib<T>(base: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = {};
  if (method !== "GET") headers["X-Commons"] = "1";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(base + path, { method, headers, credentials: "include", body: body === undefined ? undefined : JSON.stringify(body) });
  const text = res.status === 204 ? "" : await res.text();
  let json: unknown;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  if (!res.ok) {
    const j = (json ?? {}) as { error?: string; message?: string; draft?: WorkDraft; retryAfter?: number };
    const message = j.error ?? res.statusText ?? "error";
    if (res.status === 409 && j.draft) throw new StaleDraftError(message, j.draft);
    throw new ApiRequestError(res.status, message, j.message, j.retryAfter !== undefined ? { retryAfter: j.retryAfter } : {});
  }
  return { status: res.status, body: json as T };
}

export function httpLibrary(base: string): LibraryApi {
  const get = async <T>(path: string) => (await lib<T>(base, "GET", path)).body;
  const send = async <T>(method: string, path: string, body?: unknown) => (await lib<T>(base, method, path, body)).body;
  return {
    listWorks: (q = {}) => {
      const s = new URLSearchParams();
      if (q.q) s.set("q", q.q);
      if (q.tag) s.set("tag", q.tag);
      if (q.author) s.set("author", q.author);
      if (q.cursor) s.set("cursor", q.cursor);
      if (q.limit) s.set("limit", String(q.limit));
      if (q.mine) s.set("mine", "true");
      const qs = s.toString();
      return get(`/works${qs ? `?${qs}` : ""}`);
    },
    getWork: (wid) => get(`/works/${enc(wid)}`),
    createWork: (req) => send("POST", "/works", req),
    saveDraft: (wid, req) => send("PUT", `/works/${enc(wid)}/draft`, req),
    publishWork: async (wid, req) => {
      const r = await lib<WorkView | { requested: WorkPublishRequestView; work: WorkView }>(base, "POST", `/works/${enc(wid)}/publish`, req);
      return r.status === 202 ? (r.body as { requested: WorkPublishRequestView; work: WorkView }) : { work: r.body as WorkView };
    },
    decidePublishRequest: (wid, id, decision) => send("POST", `/works/${enc(wid)}/publish-requests/${enc(id)}/decide`, { decision }),
    listWorkVersions: (wid) => get(`/works/${enc(wid)}/versions`),
    getWorkVersion: (wid, n) => get(`/works/${enc(wid)}/versions/${n}`),
    withdrawWork: (wid, req) => send("POST", `/works/${enc(wid)}/withdraw`, req),
    restoreWork: (wid, req) => send("POST", `/works/${enc(wid)}/restore`, req),
    deleteWork: async (wid) => { await lib(base, "DELETE", `/works/${enc(wid)}`); },
    personWorks: (id) => get(`/users/${enc(id)}/works`),
    agentWorks: (id) => get(`/agents/${enc(id)}/works`),
    resolveLinks: (links) => send("POST", "/links/resolve", { links }),
  };
}
