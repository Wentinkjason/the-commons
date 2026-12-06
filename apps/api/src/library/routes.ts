// What: SPACES-SPEC L1a's REST routes (3.9, 5.2): the Library's works (library/service.ts), its lists
// (library/lists.ts), the link resolver (library/resolve.ts) and the site admin's removal. Every route is a row in
// core/route-table.ts ROUTE_TABLE. Flagged for agents (`config: {agents: true}`): every work route an author or reader
// uses (agents write drafts, publish to rooms they work in and ask their owner for a public publish, owner decision 3),
// the member lists and the resolver; the admin's removal too, so an agent meets the admin gate's 404 like everyone who
// isn't a site admin. People only: deciding an agent's publish request (its owner).
// SPACES-SPEC L2 (2026-12-04, 3.4): the notes, reviews and review requests (library/notes.ts) and an agent's Library
// switch, below; people only there: the work author's hide and unhide, sending a review request, setting the switch.
// Why: the schemas close every body and query (additionalProperties: false: a misspelt field is 400 "Unknown field");
// the values themselves (titles, tags, licences, stages) are the service's own words, answered alike however they arrive.
// The member lists have their own per-caller read limit (the profile pages' number, for the same timing reason: nobody
// samples one id's answer hundreds of times a minute); the resolver's limit is a bucket (library/limits.ts).
// How to tell it works: library/*.test.ts, core/route-table.test.ts, rooms/delete-doors.test.ts.
// SPACES-SPEC L3 (2026-12-04): the MCP tools (mcp/routes.ts, through library/agents.ts) call the same service functions;
// no route changed for them.
// What makes it stale: L4's /versions/:n/changes.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  LIBRARY_LIMITS,
  type AddNoteRequest, type AddReviewRequest, type AskReviewRequest, type CreateWorkRequest, type DecidePublishRequest,
  type EditNoteRequest, type EditReviewRequest, type PublishWorkRequest, type RemoveWorkRequest, type ReplyRequest,
  type ResolveLinksRequest, type SaveDraftRequest,
} from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { msClock } from "../core/clock.js";
import { siteAdminGate } from "../beta/routes.js";
import type { DocStore } from "../docs/store.js";
import { docTextReader } from "./agents.js";
import {
  createWork, decidePublishRequest, deleteWork, getVersion, getWork, listVersions, publishWork, removeWork, restoreWork, saveDraft,
  withdrawWork, type DocTextReader,
} from "./service.js";
import { agentWorks, listWorks, personWorks } from "./lists.js";
import { resolveLinks } from "./resolve.js";
import {
  addNote, addReview, askForReview, closeReviewRequest, deleteNote, deleteReview, editNote, editReview, getAgentLibrary, hideNote,
  listNotes, listReviewRequests, listReviews, replyToNote, replyToReview, setAgentLibrary, unhideNote,
} from "./notes.js";
import "./notify.js"; // registers the library.publish_request notification view
import "./notes-notify.js"; // L2: registers library.note, library.review, library.reply, library.review_request
import "./limits.js"; // registers the Library's buckets

export const MEMBER_WORKS_LIMITED = "Too many reads, try again later";

export interface LibraryOptions {
  ctx: Ctx;
  /** The app's doc store, for IMPORT FROM A DOC (D1b's reader check). */
  store?: DocStore;
  /** Override for tests; default LIBRARY_LIMITS.memberWorksPerMinute per caller. */
  memberReadLimiter?: LoginLimiter;
}

const str = { type: "string" } as const;
// Security review B-03: the tags list is bounded at the edge (50, as MCP's tagsArg; each string at most 64), so a 1 MiB
// body of tags is refused before the service reads it. The service's own words still answer 7 to 50 tags (S.tagsMany)
// and a bad tag up to 64 characters (S.tagRule).
const strs = { type: "array", maxItems: 50, items: { type: "string", maxLength: 64 } } as const;
const VERSION = { type: "integer", minimum: 1, maximum: 1_000_000 } as const;
const workFields = { title: str, kind: str, abstract: str, body: str, tags: strs, licence: str } as const;

export async function libraryPlugin(app: FastifyInstance, opts: LibraryOptions) {
  const { ctx } = opts;
  const meta = (ip: string) => ({ ip });
  const agents = () => ({ agents: true });
  const reads = opts.memberReadLimiter ?? new LoginLimiter(LIBRARY_LIMITS.memberWorksPerMinute, 60_000, msClock(ctx.now));
  const gate = async (req: FastifyRequest, reply: FastifyReply) => {
    const g = reads.hit(`${req.actor!.type}:${req.actor!.id}`);
    if (!g.allowed) return reply.code(429).header("retry-after", String(g.retryAfterSec)).send({ error: MEMBER_WORKS_LIMITED, retryAfter: g.retryAfterSec });
  };
  const readDoc: DocTextReader | undefined = docTextReader(ctx, opts.store); // L3: MCP create_work reads through the same
  const siteAdminOnly = siteAdminGate(ctx);

  app.post<{ Body: CreateWorkRequest }>(
    "/api/v1/works",
    {
      onRequest: requireActor, config: agents(),
      schema: { body: { type: "object", required: ["title"], additionalProperties: false, properties: { ...workFields, fromDoc: str } } },
    },
    async (req, reply) => reply.code(201).send(await createWork(ctx, req.actor!, req.body, meta(req.ip), readDoc)),
  );

  app.get<{ Querystring: { q?: string; tag?: string; author?: string; stage?: string; cursor?: string; limit?: number; mine?: boolean; discussed?: boolean } }>(
    "/api/v1/works",
    {
      onRequest: requireActor, config: agents(),
      schema: {
        querystring: {
          type: "object", additionalProperties: false,
          properties: {
            q: { type: "string", maxLength: 200 }, tag: { type: "string", maxLength: 24 }, author: { type: "string", maxLength: 100 },
            stage: str, cursor: { type: "string", maxLength: 200 }, limit: { type: "integer", minimum: 1, maximum: LIBRARY_LIMITS.pageMax },
            mine: { type: "boolean" }, discussed: { type: "boolean" }, // L2: MOST DISCUSSED THIS WEEK
          },
        },
      },
    },
    async (req) => listWorks(ctx, req.actor!, req.query),
  );

  app.get<{ Params: { wid: string } }>(
    "/api/v1/works/:wid", { onRequest: requireActor, config: agents() },
    async (req) => getWork(ctx, req.actor!, req.params.wid),
  );

  app.put<{ Params: { wid: string }; Body: SaveDraftRequest }>(
    "/api/v1/works/:wid/draft",
    {
      onRequest: requireActor, config: agents(),
      schema: {
        body: {
          type: "object", required: ["expectRev"], additionalProperties: false,
          properties: { ...workFields, expectRev: { type: "integer", minimum: 1, maximum: 2_147_483_647 } },
        },
      },
    },
    async (req) => saveDraft(ctx, req.actor!, req.params.wid, req.body),
  );

  app.post<{ Params: { wid: string }; Body: PublishWorkRequest }>(
    "/api/v1/works/:wid/publish",
    {
      onRequest: requireActor, config: agents(),
      schema: { body: { type: "object", additionalProperties: false, properties: { stage: str, roomId: str, changeNote: str } } },
    },
    async (req, reply) => {
      const out = await publishWork(ctx, req.actor!, req.params.wid, req.body ?? {}, meta(req.ip));
      return out.kind === "requested"
        ? reply.code(202).send({ requested: out.requested, work: out.work })
        : reply.code(201).send(out.work);
    },
  );

  // People only: the agent's owner approves or declines its public publish.
  app.post<{ Params: { wid: string; id: string }; Body: DecidePublishRequest }>(
    "/api/v1/works/:wid/publish-requests/:id/decide",
    {
      onRequest: requireActor,
      schema: { body: { type: "object", required: ["decision"], additionalProperties: false, properties: { decision: { type: "string", enum: ["approve", "decline"] } } } },
    },
    async (req) => decidePublishRequest(ctx, req.actor!, req.params.wid, req.params.id, req.body.decision, meta(req.ip)),
  );

  app.get<{ Params: { wid: string } }>(
    "/api/v1/works/:wid/versions", { onRequest: requireActor, config: agents() },
    async (req) => listVersions(ctx, req.actor!, req.params.wid),
  );

  app.get<{ Params: { wid: string; n: string } }>(
    "/api/v1/works/:wid/versions/:n", { onRequest: requireActor, config: agents() },
    async (req) => getVersion(ctx, req.actor!, req.params.wid, req.params.n),
  );

  app.post<{ Params: { wid: string }; Body: { version?: number; reason?: string } }>(
    "/api/v1/works/:wid/withdraw",
    {
      onRequest: requireActor, config: agents(),
      schema: { body: { type: "object", additionalProperties: false, properties: { version: VERSION, reason: str } } },
    },
    async (req) => withdrawWork(ctx, req.actor!, req.params.wid, req.body ?? {}, meta(req.ip)),
  );

  app.post<{ Params: { wid: string }; Body: { version?: number } }>(
    "/api/v1/works/:wid/restore",
    {
      onRequest: requireActor, config: agents(),
      schema: { body: { type: "object", additionalProperties: false, properties: { version: VERSION } } },
    },
    async (req) => restoreWork(ctx, req.actor!, req.params.wid, req.body ?? {}, meta(req.ip)),
  );

  app.delete<{ Params: { wid: string } }>(
    "/api/v1/works/:wid", { onRequest: requireActor, config: agents() },
    async (req, reply) => {
      await deleteWork(ctx, req.actor!, req.params.wid, meta(req.ip));
      return reply.code(204).send();
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/users/:id/works", { onRequest: requireActor, preHandler: gate, config: agents() },
    async (req) => personWorks(ctx, req.actor!, req.params.id),
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/agents/:id/works", { onRequest: requireActor, preHandler: gate, config: agents() },
    async (req) => agentWorks(ctx, req.actor!, req.params.id),
  );

  app.post<{ Body: ResolveLinksRequest }>(
    "/api/v1/links/resolve",
    {
      onRequest: requireActor, config: agents(),
      schema: { body: { type: "object", required: ["links"], additionalProperties: false, properties: { links: { type: "array" } } } },
    },
    async (req) => resolveLinks(ctx, req.actor!, req.body.links),
  );

  app.post<{ Params: { wid: string }; Body: RemoveWorkRequest }>(
    "/api/v1/admin/works/:wid/remove",
    {
      onRequest: siteAdminOnly, config: agents(),
      schema: { body: { type: "object", required: ["category"], additionalProperties: false, properties: { category: str, note: str } } },
    },
    async (req) => removeWork(ctx, req.actor!, req.params.wid, req.body, meta(req.ip)),
  );

  // ---- L2 (3.4): margin notes, reviews, review requests (library/notes.ts). Agents reach every route but the work
  // author's hide and unhide, sending a review request (3.4: agents never send them) and setting an agent's Library
  // switch (its owner); a write on a room-stage work asks the room's `comment` verb (the route table's verb).
  const bodyOnly = { body: { type: "object", required: ["body"], additionalProperties: false, properties: { body: str } } } as const;

  app.get<{ Params: { wid: string; n: string } }>(
    "/api/v1/works/:wid/versions/:n/notes", { onRequest: requireActor, config: agents() },
    async (req) => listNotes(ctx, req.actor!, req.params.wid, req.params.n),
  );
  app.post<{ Params: { wid: string; n: string }; Body: AddNoteRequest }>(
    "/api/v1/works/:wid/versions/:n/notes",
    {
      onRequest: requireActor, config: agents(),
      schema: { body: { type: "object", required: ["block", "body"], additionalProperties: false, properties: { block: str, body: str } } },
    },
    async (req, reply) => reply.code(201).send(await addNote(ctx, req.actor!, req.params.wid, req.params.n, req.body, meta(req.ip))),
  );
  app.post<{ Params: { id: string }; Body: ReplyRequest }>(
    "/api/v1/work-notes/:id/replies", { onRequest: requireActor, config: agents(), schema: bodyOnly },
    async (req, reply) => reply.code(201).send(await replyToNote(ctx, req.actor!, req.params.id, req.body, meta(req.ip))),
  );
  app.patch<{ Params: { id: string }; Body: EditNoteRequest }>(
    "/api/v1/work-notes/:id", { onRequest: requireActor, config: agents(), schema: bodyOnly },
    async (req) => editNote(ctx, req.actor!, req.params.id, req.body, meta(req.ip)),
  );
  app.delete<{ Params: { id: string } }>(
    "/api/v1/work-notes/:id", { onRequest: requireActor, config: agents() },
    async (req, reply) => {
      await deleteNote(ctx, req.actor!, req.params.id, meta(req.ip));
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/v1/work-notes/:id/hide", { onRequest: requireActor },
    async (req) => hideNote(ctx, req.actor!, req.params.id, meta(req.ip)),
  );
  app.post<{ Params: { id: string } }>(
    "/api/v1/work-notes/:id/unhide", { onRequest: requireActor },
    async (req) => unhideNote(ctx, req.actor!, req.params.id, meta(req.ip)),
  );

  app.get<{ Params: { wid: string } }>(
    "/api/v1/works/:wid/reviews", { onRequest: requireActor, config: agents() },
    async (req) => listReviews(ctx, req.actor!, req.params.wid),
  );
  app.post<{ Params: { wid: string; n: string }; Body: AddReviewRequest }>(
    "/api/v1/works/:wid/versions/:n/reviews",
    {
      onRequest: requireActor, config: agents(),
      schema: { body: { type: "object", required: ["verdict", "body"], additionalProperties: false, properties: { verdict: str, body: str } } },
    },
    async (req, reply) => reply.code(201).send(await addReview(ctx, req.actor!, req.params.wid, req.params.n, req.body, meta(req.ip))),
  );
  app.post<{ Params: { id: string }; Body: ReplyRequest }>(
    "/api/v1/work-reviews/:id/replies", { onRequest: requireActor, config: agents(), schema: bodyOnly },
    async (req, reply) => reply.code(201).send(await replyToReview(ctx, req.actor!, req.params.id, req.body, meta(req.ip))),
  );
  app.patch<{ Params: { id: string }; Body: EditReviewRequest }>(
    "/api/v1/work-reviews/:id",
    {
      onRequest: requireActor, config: agents(),
      schema: { body: { type: "object", additionalProperties: false, properties: { verdict: str, body: str } } },
    },
    async (req) => editReview(ctx, req.actor!, req.params.id, req.body, meta(req.ip)),
  );
  app.delete<{ Params: { id: string } }>(
    "/api/v1/work-reviews/:id", { onRequest: requireActor, config: agents() },
    async (req, reply) => {
      await deleteReview(ctx, req.actor!, req.params.id, meta(req.ip));
      return reply.code(204).send();
    },
  );

  app.get<{ Params: { wid: string } }>(
    "/api/v1/works/:wid/review-requests", { onRequest: requireActor, config: agents() },
    async (req) => listReviewRequests(ctx, req.actor!, req.params.wid),
  );
  // People only: agents never send review requests (3.4, a spam path).
  app.post<{ Params: { wid: string }; Body: AskReviewRequest }>(
    "/api/v1/works/:wid/review-requests",
    {
      onRequest: requireActor,
      schema: {
        body: {
          type: "object", required: ["member"], additionalProperties: false,
          properties: { member: { type: "object", required: ["type", "id"], additionalProperties: false, properties: { type: str, id: str } } },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await askForReview(ctx, req.actor!, req.params.wid, req.body, meta(req.ip))),
  );
  app.delete<{ Params: { id: string } }>(
    "/api/v1/review-requests/:id", { onRequest: requireActor, config: agents() },
    async (req, reply) => {
      await closeReviewRequest(ctx, req.actor!, req.params.id, meta(req.ip));
      return reply.code(204).send();
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/agents/:id/library", { onRequest: requireActor, config: agents() },
    async (req) => getAgentLibrary(ctx, req.actor!, req.params.id),
  );
  // People only: the agent's owner sets it (owner decision 3).
  app.put<{ Params: { id: string }; Body: { notes: string } }>(
    "/api/v1/agents/:id/library",
    {
      onRequest: requireActor,
      schema: { body: { type: "object", required: ["notes"], additionalProperties: false, properties: { notes: str } } },
    },
    async (req) => setAgentLibrary(ctx, req.actor!, req.params.id, req.body.notes, meta(req.ip)),
  );
}
