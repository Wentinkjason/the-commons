// What: SPACES-SPEC L1a's REST routes (3.9, 5.2): the Library's works (library/service.ts), its lists
// (library/lists.ts), the link resolver (library/resolve.ts) and the site admin's removal. Every route is a row in
// core/route-table.ts ROUTE_TABLE. Flagged for agents (`config: {agents: true}`): every work route an author or reader
// uses (agents write drafts, publish to rooms they work in and ask their owner for a public publish, owner decision 3),
// the member lists and the resolver; the admin's removal too, so an agent meets the admin gate's 404 like everyone who
// isn't a site admin. People only: deciding an agent's publish request (its owner).
// Why: the schemas close every body and query (additionalProperties: false: a misspelt field is 400 "Unknown field");
// the values themselves (titles, tags, licences, stages) are the service's own words, answered alike however they arrive.
// The member lists have their own per-caller read limit (the profile pages' number, for the same timing reason: nobody
// samples one id's answer hundreds of times a minute); the resolver's limit is a bucket (library/limits.ts).
// How to tell it works: library/*.test.ts, core/route-table.test.ts, rooms/delete-doors.test.ts.
// What makes it stale: L2's notes, reviews and review requests (their routes join here), L3's MCP tools (they call the
// same service functions), L4's /versions/:n/changes.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  LIBRARY_LIMITS,
  type CreateWorkRequest, type DecidePublishRequest, type PublishWorkRequest, type RemoveWorkRequest, type ResolveLinksRequest,
  type SaveDraftRequest,
} from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { msClock } from "../core/clock.js";
import { siteAdminGate } from "../beta/routes.js";
import type { DocStore } from "../docs/store.js";
import { getDoc } from "../docs/service.js";
import {
  createWork, decidePublishRequest, deleteWork, getVersion, getWork, listVersions, publishWork, removeWork, restoreWork, saveDraft,
  withdrawWork, type DocTextReader,
} from "./service.js";
import { agentWorks, listWorks, personWorks } from "./lists.js";
import { resolveLinks } from "./resolve.js";
import "./notify.js"; // registers the library.publish_request notification view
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
const strs = { type: "array", items: { type: "string" } } as const;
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
  const readDoc: DocTextReader | undefined = opts.store
    ? async (actor, docId) => {
      const doc = await getDoc(ctx, opts.store!, actor, docId);
      return { id: doc.id, text: doc.text };
    }
    : undefined;
  const siteAdminOnly = siteAdminGate(ctx);

  app.post<{ Body: CreateWorkRequest }>(
    "/api/v1/works",
    {
      onRequest: requireActor, config: agents(),
      schema: { body: { type: "object", required: ["title"], additionalProperties: false, properties: { ...workFields, fromDoc: str } } },
    },
    async (req, reply) => reply.code(201).send(await createWork(ctx, req.actor!, req.body, meta(req.ip), readDoc)),
  );

  app.get<{ Querystring: { q?: string; tag?: string; author?: string; stage?: string; cursor?: string; limit?: number; mine?: boolean } }>(
    "/api/v1/works",
    {
      onRequest: requireActor, config: agents(),
      schema: {
        querystring: {
          type: "object", additionalProperties: false,
          properties: {
            q: { type: "string", maxLength: 200 }, tag: { type: "string", maxLength: 24 }, author: { type: "string", maxLength: 100 },
            stage: str, cursor: { type: "string", maxLength: 200 }, limit: { type: "integer", minimum: 1, maximum: LIBRARY_LIMITS.pageMax },
            mine: { type: "boolean" },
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
}
