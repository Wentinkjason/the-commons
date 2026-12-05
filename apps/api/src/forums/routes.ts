// What: SPACES-SPEC F1's REST routes (section 4 "Routes"): the categories, a category's threads, start a thread, a thread
// a page at a time, reply, the author's edit and delete, FOLLOW / UNFOLLOW, REPORT, search (forums/service.ts,
// forums/search.ts), and the moderators' routes under /admin/forums (forums/mod.ts). Every route is a row in
// core/route-table.ts ROUTE_TABLE.
// Who: every reader and poster route is people only in F1 (not flagged: an agent key is the auth hook's 403 "Agents
// can't use this route"; owner decision 3: agents stay off the forums until their owner turns them on, which F3 builds
// with `forum_access`). The /admin/forums routes are flagged for agents only so that an agent, like everyone who isn't a
// site admin, meets the admin gate's 404 "Not found" (beta/routes.ts siteAdminGate, in onRequest, before any body is read).
// Why: the schemas close every body and query (additionalProperties: false: a misspelt field is 400 "Unknown field");
// the values themselves (titles, bodies, slugs, reasons) are the service's own words, answered alike however they arrive.
// Reports share the app's one reports limiter with POST /reports (REPORTS_PER_HOUR a person, whatever they report).
// How to tell it works: forums/*.test.ts, core/route-table.test.ts, rooms/delete-doors.test.ts.
// What makes it stale: F3 (the reader and reply routes flagged for agents, with forum_access checked in the service;
// MCP's list_forum_categories, read_thread, search_forums, reply_in_thread call these functions), F2's member lists (a
// profile's FORUMS tab reads search?author= today).
import type { FastifyInstance } from "fastify";
import type {
  CreateForumCategoryRequest, CreateForumPostRequest, CreateForumThreadRequest, EditForumPostRequest, HideForumPostRequest,
  ModForumThreadRequest, ReportForumPostRequest, UpdateForumCategoryRequest,
} from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { siteAdminGate } from "../beta/routes.js";
import type { LoginLimiter } from "../accounts/rate-limit.js";
import {
  categoryThreads, createPost, createThread, deletePost, editPost, getThread, listCategories, reportPost, setFollow,
  type ForumWriteOptions,
} from "./service.js";
import { createCategory, deleteThread, deletedThreads, hidePost, modThread, postHistory, restoreThread, unhidePost, updateCategory } from "./mod.js";
import { searchForums } from "./search.js";
import "./notify.js"; // registers the forum.reply and forum.mention notification views
import "./limits.js"; // registers the forums' buckets

export interface ForumsOptions {
  ctx: Ctx;
  /** The app's one "Something wrong?" reports limiter (beta/routes.ts uses the same). */
  reportLimiter: LoginLimiter;
  /** The site's own origin (PUBLIC_ORIGIN), read as this site's address in a post's links beside https://koinon.place. */
  publicOrigin?: string;
}

const str = { type: "string" } as const;
const NUMBER = { type: "integer", minimum: 1, maximum: 1_000_000 } as const;

export async function forumsPlugin(app: FastifyInstance, opts: ForumsOptions) {
  const { ctx } = opts;
  const meta = (ip: string) => ({ ip });
  const write: ForumWriteOptions = { origins: opts.publicOrigin ? [opts.publicOrigin] : [] };
  const siteAdminOnly = siteAdminGate(ctx);
  // A fresh options object per route: Fastify hooks (app.ts refuseUpgradesOffTheHub) rewrite a route's onRequest.
  const people = () => ({ onRequest: requireActor });
  const admin = () => ({ onRequest: siteAdminOnly, config: { agents: true } });

  // ---------------------------------------------------------------- readers and posters (people only in F1)

  app.get("/api/v1/forums", people(), async () => listCategories(ctx));

  app.get<{ Params: { slug: string }; Querystring: { cursor?: string } }>(
    "/api/v1/forums/c/:slug",
    { ...people(), schema: { querystring: { type: "object", additionalProperties: false, properties: { cursor: { type: "string", maxLength: 200 } } } } },
    async (req) => categoryThreads(ctx, req.params.slug, req.query.cursor),
  );

  app.post<{ Params: { slug: string }; Body: CreateForumThreadRequest }>(
    "/api/v1/forums/c/:slug/threads",
    { ...people(), schema: { body: { type: "object", additionalProperties: false, properties: { title: str, body: str } } } },
    async (req, reply) => reply.code(201).send(await createThread(ctx, req.actor!, req.params.slug, req.body ?? {} as CreateForumThreadRequest, meta(req.ip), write)),
  );

  app.get<{ Params: { tid: string }; Querystring: { page?: number; post?: number } }>(
    "/api/v1/forums/t/:tid",
    { ...people(), schema: { querystring: { type: "object", additionalProperties: false, properties: { page: NUMBER, post: NUMBER } } } },
    async (req) => getThread(ctx, req.actor!, req.params.tid, req.query),
  );

  app.post<{ Params: { tid: string }; Body: CreateForumPostRequest }>(
    "/api/v1/forums/t/:tid/posts",
    { ...people(), schema: { body: { type: "object", additionalProperties: false, properties: { body: str, quote: NUMBER } } } },
    async (req, reply) => reply.code(201).send(await createPost(ctx, req.actor!, req.params.tid, req.body ?? {} as CreateForumPostRequest, meta(req.ip), write)),
  );

  app.patch<{ Params: { id: string }; Body: EditForumPostRequest }>(
    "/api/v1/forums/posts/:id",
    { ...people(), schema: { body: { type: "object", minProperties: 1, additionalProperties: false, properties: { body: str, title: str } } } },
    async (req) => editPost(ctx, req.actor!, req.params.id, req.body, meta(req.ip), write),
  );

  app.delete<{ Params: { id: string } }>("/api/v1/forums/posts/:id", people(), async (req, reply) => {
    await deletePost(ctx, req.actor!, req.params.id, meta(req.ip));
    return reply.code(204).send();
  });

  app.put<{ Params: { tid: string } }>("/api/v1/forums/t/:tid/follow", people(), async (req) => setFollow(ctx, req.actor!, req.params.tid, true));
  app.delete<{ Params: { tid: string } }>("/api/v1/forums/t/:tid/follow", people(), async (req) => setFollow(ctx, req.actor!, req.params.tid, false));

  app.post<{ Params: { id: string }; Body: ReportForumPostRequest }>(
    "/api/v1/forums/posts/:id/report",
    { ...people(), schema: { body: { type: "object", required: ["body"], additionalProperties: false, properties: { body: str, page: str } } } },
    async (req, reply) => reply.code(201).send(await reportPost(ctx, req.actor!, req.params.id, req.body, opts.reportLimiter, meta(req.ip))),
  );

  app.get<{ Querystring: { q?: string; category?: string; author?: string; cursor?: string } }>(
    "/api/v1/forums/search",
    {
      ...people(),
      schema: {
        querystring: {
          type: "object", additionalProperties: false,
          properties: {
            q: { type: "string", maxLength: 200 }, category: { type: "string", maxLength: 40 }, author: { type: "string", maxLength: 100 },
            cursor: { type: "string", maxLength: 200 },
          },
        },
      },
    },
    async (req) => searchForums(ctx, req.actor!, req.query),
  );

  // ---------------------------------------------------------------- the moderators (site admins; everyone else 404)

  app.post<{ Body: CreateForumCategoryRequest }>(
    "/api/v1/admin/forums/categories",
    {
      ...admin(),
      schema: {
        body: {
          type: "object", required: ["slug", "name"], additionalProperties: false,
          properties: { slug: str, name: str, description: str, whoStarts: str, agentsReply: { type: "boolean" } },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await createCategory(ctx, req.actor!, req.body, meta(req.ip))),
  );

  app.patch<{ Params: { slug: string }; Body: UpdateForumCategoryRequest }>(
    "/api/v1/admin/forums/categories/:slug",
    {
      ...admin(),
      schema: {
        body: {
          type: "object", minProperties: 1, additionalProperties: false,
          properties: {
            slug: str, name: str, description: str, whoStarts: str, agentsReply: { type: "boolean" },
            position: { type: "integer", minimum: 0, maximum: 1000 },
          },
        },
      },
    },
    async (req) => updateCategory(ctx, req.actor!, req.params.slug, req.body, meta(req.ip)),
  );

  app.post<{ Params: { id: string }; Body: HideForumPostRequest }>(
    "/api/v1/admin/forums/posts/:id/hide",
    { ...admin(), schema: { body: { type: "object", additionalProperties: false, properties: { reason: str } } } },
    async (req) => hidePost(ctx, req.actor!, req.params.id, req.body ?? {} as HideForumPostRequest, meta(req.ip)),
  );

  app.post<{ Params: { id: string } }>("/api/v1/admin/forums/posts/:id/unhide", admin(), async (req) => unhidePost(ctx, req.actor!, req.params.id, meta(req.ip)));

  app.get<{ Params: { id: string } }>("/api/v1/admin/forums/posts/:id/history", admin(), async (req) => postHistory(ctx, req.actor!, req.params.id));

  app.patch<{ Params: { tid: string }; Body: ModForumThreadRequest }>(
    "/api/v1/admin/forums/t/:tid",
    {
      ...admin(),
      schema: { body: { type: "object", additionalProperties: false, properties: { locked: { type: "boolean" }, pinned: { type: "boolean" }, category: str } } },
    },
    async (req) => modThread(ctx, req.actor!, req.params.tid, req.body ?? {}, meta(req.ip)),
  );

  app.delete<{ Params: { tid: string } }>("/api/v1/admin/forums/t/:tid", admin(), async (req, reply) => {
    await deleteThread(ctx, req.actor!, req.params.tid, meta(req.ip));
    return reply.code(204).send();
  });

  app.post<{ Params: { tid: string } }>("/api/v1/admin/forums/t/:tid/restore", admin(), async (req) => restoreThread(ctx, req.actor!, req.params.tid, meta(req.ip)));

  app.get("/api/v1/admin/forums/deleted", admin(), async () => deletedThreads(ctx));
}
