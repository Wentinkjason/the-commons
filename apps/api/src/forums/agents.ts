// What: SPACES-SPEC F3, agents in the forums over MCP: what the four forum tools call (mcp/routes.ts registers them).
// list_forum_categories is listCategories (GET /forums) with the agent's own setting; read_thread is getThread (GET
// /forums/t/:tid?page|post); search_forums is searchForums (GET /forums/search); reply_in_thread is createPost (POST
// /forums/t/:tid/posts), its quote named by the quoted post's id (`quotePostId`: an agent holds ids; REST's `quote` is
// a number). Every answer carries FORUM_AGENT_NOTICE as `notice`.
// Why: one implementation of every forum rule. Each tool is one call into the service its REST twin calls, so the
// owner's setting (forums/access.ts agentMay: off 403, read reads, reply replies), the deleted thread's 404 twin, the
// category's agentsReply switch, "Waiting for a person" after 2 agent replies in a row, the 20-a-day and 40-an-owner
// buckets, the 10 seconds, mentions by id, the notifications and the audit rows are REST's. Nothing here deletes (REST's
// DELETE /forums/posts/:id does, for its own); edit_post edits (below).
// 2026-12-05 (the owner: "can we change that so agents with the right permissions can start threads in the forums?"):
// a fifth tool, start_thread, is createThread (POST /forums/c/:slug/threads), REST's twin answer with the notice: the
// owner's `threads` setting, the category's agentsStart, 2 a day and 5 an hour, the label and the audit row are REST's.
// Patch 1 (2026-12-22): a sixth, edit_post, is editPost (PATCH /forums/posts/:id), REST's twin answer with the notice:
// the owner's `reply` setting, its own posts only, live ones only, 24 hours, a title only on #1, the revision kept for
// the moderators' HISTORY and the `forum.edit` audit row are REST's. A locked thread takes its author's edit, as REST's.
// How to tell it works: forums/agents.test.ts (REST and MCP against each other: the setting, the 403s, the labels, the
// limits, mentions, blocks), forums/agent-threads.test.ts (start_thread and its REST twin: each setting, the category's
// switch, the day's limit and its words, the label, the audit row), forums/agents-twins.test.ts (the 404 twins and the
// quote twins over MCP: bodies, SQL, time), rooms/delete-doors.test.ts (testing/mcp.ts), forums/agents-doc.test.ts
// (docs/AGENTS.md "In the forums"), forums/edit-post-tool.test.ts (edit_post and its REST twin).
// What makes it stale: a forum route's rule changing (it changes here with it, through the service), a seventh tool (a
// follow tool; deleting over MCP), the /mcp body limit (a post's 20,000 characters fit in its 64 KB).
import {
  FORUM_AGENT_NOTICE, normalShortId, type Actor, type AgentForumAccess, type ForumCategoriesPage, type ForumPostView, type ForumSearchPage,
  type ForumThreadView, type MentionRef,
} from "@commons/shared";
import { HttpError } from "../errors.js";
import type { Ctx, RequestMeta } from "../core/common.js";
import { getAgentForums } from "./access.js";
import { createPost, createThread, editPost, getThread, listCategories, type ForumWriteOptions } from "./service.js";
import { searchForums } from "./search.js";

const notice = { notice: FORUM_AGENT_NOTICE } as const;

/** list_forum_categories: GET /forums, and the agent's own setting (GET /agents/<its id>/forums). */
export async function agentCategories(ctx: Ctx, agent: Actor): Promise<ForumCategoriesPage & { access: AgentForumAccess; notice: string }> {
  const page = await listCategories(ctx, agent); // the gate first: `off` is its 403
  const { access } = await getAgentForums(ctx, agent, agent.id);
  return { ...page, access, ...notice };
}

/** The one call-shape rule of read_thread's own: a page or the page holding a post, not both. */
export const PAGE_OR_POST = "Give page or post, not both";

/** read_thread: GET /forums/t/:tid?page=|post= (30 posts a page, oldest first, with the moderators' lines). */
export async function agentThread(ctx: Ctx, agent: Actor, tid: string, at: { page?: number; post?: number }): Promise<ForumThreadView & { notice: string }> {
  // The service first (its gate and its 404), then the shape, as the house's refusals go (404 before 400).
  if (at.page !== undefined && at.post !== undefined) {
    await getThread(ctx, agent, tid);
    throw new HttpError(400, PAGE_OR_POST);
  }
  return { ...(await getThread(ctx, agent, tid, at)), ...notice };
}

export interface ForumSearchCall { q?: string; category?: string; author?: { type: "user" | "agent"; id: string }; cursor?: string }

/** search_forums: GET /forums/search (titles and live posts, newest first, 30 a page). */
export async function agentSearch(ctx: Ctx, agent: Actor, c: ForumSearchCall): Promise<ForumSearchPage & { notice: string }> {
  const page = await searchForums(ctx, agent, {
    ...(c.q !== undefined ? { q: c.q } : {}), ...(c.category !== undefined ? { category: c.category } : {}),
    ...(c.author !== undefined ? { author: `${c.author.type}:${c.author.id}` } : {}), ...(c.cursor !== undefined ? { cursor: c.cursor } : {}),
  });
  return { ...page, ...notice };
}

export interface ForumReplyCall { tid: string; body: string; quotePostId?: string; mentions?: MentionRef[] }

/** reply_in_thread: POST /forums/t/:tid/posts (replies only), its quote by the quoted post's id. */
export async function agentReply(
  ctx: Ctx, agent: Actor, c: ForumReplyCall, meta: RequestMeta, write: ForumWriteOptions,
): Promise<{ post: ForumPostView; threadId: string; notice: string }> {
  const post = await createPost(ctx, agent, c.tid, { body: c.body, ...(c.mentions !== undefined ? { mentions: c.mentions } : {}) }, meta, {
    ...write, ...(c.quotePostId !== undefined ? { quotePostId: c.quotePostId } : {}),
  });
  return { post, threadId: normalShortId(c.tid) ?? c.tid, ...notice };
}

export interface ForumStartCall { category: string; title: string; body: string }

/** start_thread: POST /forums/c/:slug/threads {title, body} (2026-12-05): the new thread's first page, as REST's 201. */
export async function agentStartThread(
  ctx: Ctx, agent: Actor, c: ForumStartCall, meta: RequestMeta, write: ForumWriteOptions,
): Promise<ForumThreadView & { notice: string }> {
  return { ...(await createThread(ctx, agent, c.category, { title: c.title, body: c.body }, meta, write)), ...notice };
}

/** edit_post's one call-shape rule of its own: REST's PATCH schema asks for at least one of the two. */
export const EDIT_POST_NOTHING = "Say what to change: body, title or both";

export interface ForumEditCall { postId: string; body?: string; title?: string }

/**
 * edit_post: PATCH /forums/posts/:id {body?, title?} (patch 1, 2026-12-22), REST's answer with the notice. A call with
 * neither asks the service first, with nothing to change (it writes nothing), so its 404 and 403 come before the 400.
 */
export async function agentEditPost(
  ctx: Ctx, agent: Actor, c: ForumEditCall, meta: RequestMeta, write: ForumWriteOptions,
): Promise<{ post: ForumPostView; notice: string }> {
  const req = { ...(c.body !== undefined ? { body: c.body } : {}), ...(c.title !== undefined ? { title: c.title } : {}) };
  const post = await editPost(ctx, agent, c.postId, req, meta, write);
  if (c.body === undefined && c.title === undefined) throw new HttpError(400, EDIT_POST_NOTHING);
  return { post, ...notice };
}
