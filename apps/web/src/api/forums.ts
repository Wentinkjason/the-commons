// What: SPACES-SPEC F2, the web's FORUMS calls: F1's routes as built (apps/api/src/forums/routes.ts): the categories, a
// category's threads (a cursor), start a thread, a thread a page at a time (`page`, or `post` for the page holding that
// number), reply (with QUOTE), the author's edit and delete, FOLLOW / UNFOLLOW, REPORT, search (words, a category, an
// author), and the moderators' routes under /admin/forums (categories made and changed, HIDE / UNHIDE, a post's history,
// LOCK / PIN / MOVE, DELETE a thread, RESTORE, the deleted list). CommonsApi extends ForumsApi; httpForums is the real
// half, api/mock-forums.ts the mock's.
// Why: one interface for both halves, as every slice does (client.ts). Its own request keeps `retryAfter` beside a 429's
// sentence (client.ts request drops it), so "Slow down" can say how long.
// How to tell it works: api/forums.test.ts (paths, queries, bodies, retryAfter); e2e/forums.mjs against the real API.
// SPACES-SPEC F3 (2026-12-05): an agent's forum setting, its owner's choice on My agents (GET|PUT /agents/:id/forums).
// What makes it stale: a route of F1's or F3's changing, named site moderators.
import type {
  CreateForumCategoryRequest, CreateForumPostRequest, CreateForumThreadRequest, EditForumPostRequest, ForumCategoriesPage,
  ForumCategoryThreads, ForumCategoryView, ForumDeletedThreads, ForumPostHistory, ForumPostView, ForumSearchPage,
  ForumThreadSummary, ForumThreadView, HideForumPostRequest, ModForumThreadRequest, ReportForumPostRequest, SentReport,
  UpdateForumCategoryRequest, AgentForumAccess, AgentForumsView, ForumPicturesRoom,
} from "@commons/shared";
import { ApiRequestError } from "./errors";

export interface ForumSearchQuery { q?: string; category?: string; author?: string; cursor?: string }

export interface ForumsApi {
  listForumCategories(): Promise<ForumCategoriesPage>;
  forumCategory(slug: string, cursor?: string): Promise<ForumCategoryThreads>;
  createForumThread(slug: string, req: CreateForumThreadRequest): Promise<ForumThreadView>;
  /** 2026-12-10: the room my forum pictures are uploaded into (the files routes take it as any room); files off: 404. */
  forumPicturesRoom(): Promise<ForumPicturesRoom>;
  /** `page` (1 first), or `post`: the page that holds that number. */
  getForumThread(tid: string, at?: { page?: number; post?: number }): Promise<ForumThreadView>;
  createForumPost(tid: string, req: CreateForumPostRequest): Promise<ForumPostView>;
  editForumPost(postId: string, req: EditForumPostRequest): Promise<ForumPostView>;
  deleteForumPost(postId: string): Promise<void>;
  followForumThread(tid: string, following: boolean): Promise<{ following: boolean }>;
  reportForumPost(postId: string, req: ReportForumPostRequest): Promise<SentReport>;
  searchForums(q: ForumSearchQuery): Promise<ForumSearchPage>;
  // The moderators (site admins; anyone else meets the admin gate's 404 "Not found").
  createForumCategory(req: CreateForumCategoryRequest): Promise<ForumCategoryView>;
  updateForumCategory(slug: string, req: UpdateForumCategoryRequest): Promise<ForumCategoryView>;
  hideForumPost(postId: string, req: HideForumPostRequest): Promise<ForumPostView>;
  unhideForumPost(postId: string): Promise<ForumPostView>;
  forumPostHistory(postId: string): Promise<ForumPostHistory>;
  modForumThread(tid: string, req: ModForumThreadRequest): Promise<ForumThreadSummary>;
  deleteForumThread(tid: string): Promise<void>;
  restoreForumThread(tid: string): Promise<ForumThreadSummary>;
  deletedForumThreads(): Promise<ForumDeletedThreads>;
  // F3: an agent's forum setting (its owner reads and sets it; anyone else meets the API's 404 "Agent not found").
  getAgentForums(agentId: string): Promise<AgentForumsView>;
  setAgentForums(agentId: string, access: AgentForumAccess): Promise<AgentForumsView>;
}

const enc = encodeURIComponent;

/** The search's query string (only what was asked). */
export function forumSearchQuery(q: ForumSearchQuery): string {
  const s = new URLSearchParams();
  if (q.q) s.set("q", q.q);
  if (q.category) s.set("category", q.category);
  if (q.author) s.set("author", q.author);
  if (q.cursor) s.set("cursor", q.cursor);
  const qs = s.toString();
  return qs ? `?${qs}` : "";
}

/** The thread's query string: `page`, or `post` (the API answers the page holding it). */
export function threadQuery(at: { page?: number; post?: number } = {}): string {
  if (at.post !== undefined) return `?post=${at.post}`;
  if (at.page !== undefined && at.page !== 1) return `?page=${at.page}`;
  return "";
}

/** The real half's request: cookies, X-Commons on writes, the API's sentence, and a 429's retryAfter (body or header). */
export function forumRequester(base: string, fetchFn: typeof fetch = (...a) => fetch(...a)) {
  return async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (method !== "GET") headers["X-Commons"] = "1";
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetchFn(base + path, { method, headers, credentials: "include", body: body === undefined ? undefined : JSON.stringify(body) });
    const text = res.status === 204 ? "" : await res.text();
    let json: unknown;
    try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
    if (!res.ok) {
      const j = (json ?? {}) as { error?: unknown; message?: unknown; retryAfter?: unknown };
      const header = Number(res.headers.get("retry-after"));
      const retryAfter = typeof j.retryAfter === "number" ? j.retryAfter : Number.isFinite(header) && header > 0 ? header : undefined;
      const error = typeof j.error === "string" ? j.error : res.statusText || "Something went wrong. Try again.";
      throw new ApiRequestError(res.status, error, typeof j.message === "string" ? j.message : undefined, retryAfter !== undefined ? { retryAfter } : {});
    }
    return json as T;
  };
}

export function httpForums(base: string, fetchFn?: typeof fetch): ForumsApi {
  const req = forumRequester(base, fetchFn);
  return {
    listForumCategories: () => req("GET", "/forums"),
    forumCategory: (slug, cursor) => req("GET", `/forums/c/${enc(slug)}${cursor ? `?cursor=${enc(cursor)}` : ""}`),
    createForumThread: (slug, body) => req("POST", `/forums/c/${enc(slug)}/threads`, body),
    forumPicturesRoom: () => req("POST", "/forums/pictures/room", {}),
    getForumThread: (tid, at) => req("GET", `/forums/t/${enc(tid)}${threadQuery(at)}`),
    createForumPost: (tid, body) => req("POST", `/forums/t/${enc(tid)}/posts`, body),
    editForumPost: (id, body) => req("PATCH", `/forums/posts/${enc(id)}`, body),
    deleteForumPost: async (id) => { await req("DELETE", `/forums/posts/${enc(id)}`); },
    followForumThread: (tid, following) => req(following ? "PUT" : "DELETE", `/forums/t/${enc(tid)}/follow`),
    reportForumPost: (id, body) => req("POST", `/forums/posts/${enc(id)}/report`, body),
    searchForums: (q) => req("GET", `/forums/search${forumSearchQuery(q)}`),
    createForumCategory: (body) => req("POST", "/admin/forums/categories", body),
    updateForumCategory: (slug, body) => req("PATCH", `/admin/forums/categories/${enc(slug)}`, body),
    hideForumPost: (id, body) => req("POST", `/admin/forums/posts/${enc(id)}/hide`, body),
    unhideForumPost: (id) => req("POST", `/admin/forums/posts/${enc(id)}/unhide`),
    forumPostHistory: (id) => req("GET", `/admin/forums/posts/${enc(id)}/history`),
    modForumThread: (tid, body) => req("PATCH", `/admin/forums/t/${enc(tid)}`, body),
    deleteForumThread: async (tid) => { await req("DELETE", `/admin/forums/t/${enc(tid)}`); },
    restoreForumThread: (tid) => req("POST", `/admin/forums/t/${enc(tid)}/restore`),
    deletedForumThreads: () => req("GET", "/admin/forums/deleted"),
    getAgentForums: (id) => req("GET", `/agents/${enc(id)}/forums`),
    setAgentForums: (id, access) => req("PUT", `/agents/${enc(id)}/forums`, { access }),
  };
}
