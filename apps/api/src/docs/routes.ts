// What: PHASE3-SPEC D1b's REST routes for docs (docs/service.ts does the work). Flagged for agents (`config: {agents:
// true}`): the room's list, create, one doc's read and its whole-text PUT, the four things an agent does with a doc over
// REST in this slice. People only (an agent key is the auth hook's 403 before anything is looked up): the Yjs state read
// (D2's large opens), D2's POST /docs/:id/updates (one update too big for a frame, docs/socket.ts), PATCH (rename,
// agentsWrite), DELETE and restore. Each row is in core/route-table.ts ROUTE_TABLE
// with its verb.
// Why: the route schemas close every body and query (additionalProperties: false: a misspelt field is 400 "Unknown
// field", core/edge-run3.test.ts); kinds, titles and texts are the service's own words, so a bad value is answered the
// same however it arrives. Range and version numbers are integers in range here, so the service never sees junk.
// How to tell it works: docs/docs.test.ts, core/route-table.test.ts, core/edge-run3.test.ts, rooms/delete-doors.test.ts.
// MODEL-DOCS-SPEC CAD1a: the plugin takes `models` (app.ts, from BuildAppOptions.models) and hands it to createDoc, which
// refuses kind `model` while it is off (models/off.test.ts). The model routes themselves are models/routes.ts's.
// MODEL-DOCS-SPEC CAD1d: the list's DocSummary.model too only while it is on (models/off.test.ts).
// D4b (2026-12-05): POST /docs/:id/edits (agents too), D4a's find-and-replace edits, built with the MCP door's edit_doc,
// which calls the same editDoc; the door's list_docs, read_doc, create_doc and replace_doc call this file's services too.
// What makes it stale: a new doc route (D4a's versions and compact, D5b's shares and discussion).
import type { FastifyInstance } from "fastify";
import type { CreateDocRequest, DocEditsRequest, PostDocUpdateRequest, PutDocTextRequest, UpdateDocRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import type { DocStore } from "./store.js";
import type { DocLive } from "./socket.js";
import {
  MAX_DOC_EDITS, createDoc, deleteDoc, docState, editDoc, getDoc, listDocs, putDocText, restoreDoc, updateDoc,
} from "./service.js";

/** Line numbers: whole numbers from 1 (a doc holds at most 200,000 characters, so at most that many lines). */
const LINE = { type: "integer", minimum: 1, maximum: 1_000_000 } as const;

export async function docsPlugin(app: FastifyInstance, opts: { ctx: Ctx; store: DocStore; live: DocLive; models?: boolean }) {
  const { ctx, store, live } = opts;
  const meta = (ip: string) => ({ ip });
  // A1b default deny: only flagged routes take an agent key. A fresh object per route (Fastify keeps route config).
  const agents = () => ({ agents: true });
  const str = { type: "string" } as const;

  app.get<{ Params: { id: string }; Querystring: { kind?: string } }>(
    "/api/v1/rooms/:id/docs",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { querystring: { type: "object", additionalProperties: false, properties: { kind: str } } },
    },
    async (req) => listDocs(ctx, req.actor!, req.params.id, { kind: req.query.kind, models: opts.models === true }),
  );

  app.post<{ Params: { id: string }; Body: CreateDocRequest }>(
    "/api/v1/rooms/:id/docs",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { body: { type: "object", required: ["kind", "title"], additionalProperties: false, properties: { kind: str, title: str, text: str, lang: {} } } },
    },
    async (req, reply) => reply.code(201).send(await createDoc(ctx, store, req.actor!, req.params.id, req.body, meta(req.ip), req.log, { models: opts.models })),
  );

  app.get<{ Params: { id: string }; Querystring: { startLine?: number; endLine?: number } }>(
    "/api/v1/docs/:id",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { querystring: { type: "object", additionalProperties: false, properties: { startLine: LINE, endLine: LINE } } },
    },
    async (req) => getDoc(ctx, store, req.actor!, req.params.id, { startLine: req.query.startLine, endLine: req.query.endLine }),
  );

  // People only: the bytes of the doc's Yjs state a client's state vector lacks (agents never open doc sockets).
  app.get<{ Params: { id: string }; Querystring: { sv?: string } }>(
    "/api/v1/docs/:id/state",
    {
      onRequest: requireActor,
      schema: { querystring: { type: "object", additionalProperties: false, properties: { sv: { type: "string", maxLength: 65_536 } } } },
    },
    async (req, reply) => {
      const out = await docState(ctx, store, req.actor!, req.params.id, req.query.sv);
      return reply
        .header("content-type", "application/octet-stream")
        .header("x-doc-version", String(out.version))
        .header("x-doc-epoch", String(out.epoch))
        .header("cache-control", "no-store")
        .send(Buffer.from(out.update.buffer, out.update.byteOffset, out.update.byteLength));
    },
  );

  app.put<{ Params: { id: string }; Body: PutDocTextRequest }>(
    "/api/v1/docs/:id/text",
    {
      onRequest: requireActor,
      config: agents(),
      schema: {
        body: {
          type: "object", required: ["text", "baseVersion"], additionalProperties: false,
          properties: { text: str, baseVersion: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
        },
      },
    },
    async (req) => putDocText(ctx, store, req.actor!, req.params.id, req.body, meta(req.ip)),
  );

  // PHASE3-SPEC D4a's first half, built with D4b (2026-12-05): find-and-replace edits, agents too (the MCP door's
  // edit_doc calls the same editDoc). The item schema closes each edit's keys; which keys go together is the service's
  // to judge (editShape), so REST and MCP answer a bad edit in the same words.
  app.post<{ Params: { id: string }; Body: DocEditsRequest }>(
    "/api/v1/docs/:id/edits",
    {
      onRequest: requireActor,
      config: agents(),
      schema: {
        body: {
          type: "object", required: ["edits"], additionalProperties: false,
          properties: {
            edits: {
              type: "array", minItems: 1, maxItems: MAX_DOC_EDITS,
              items: { type: "object", additionalProperties: false, properties: { find: str, replace: str, append: str } },
            },
            baseVersion: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
          },
        },
      },
    },
    async (req) => editDoc(ctx, store, req.actor!, req.params.id, req.body, meta(req.ip)),
  );

  // D2, people only: one Yjs update too big for a socket frame (over 45,000 bytes, up to 512 KB), base64 in JSON.
  // The base64 of 512 KB is about 700,000 characters; a longer string is answered 413 by the service.
  app.post<{ Params: { id: string }; Body: PostDocUpdateRequest }>(
    "/api/v1/docs/:id/updates",
    {
      onRequest: requireActor,
      schema: {
        body: {
          type: "object", required: ["epoch", "update"], additionalProperties: false,
          properties: { epoch: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, update: str },
        },
      },
    },
    async (req) => live.restUpdate(req.actor!, req.params.id, req.body),
  );

  app.patch<{ Params: { id: string }; Body: UpdateDocRequest }>(
    "/api/v1/docs/:id",
    {
      onRequest: requireActor,
      schema: { body: { type: "object", additionalProperties: false, properties: { title: str, agentsWrite: { type: "boolean" } } } },
    },
    async (req) => updateDoc(ctx, store, req.actor!, req.params.id, req.body, meta(req.ip)),
  );

  app.delete<{ Params: { id: string } }>(
    "/api/v1/docs/:id",
    { onRequest: requireActor },
    async (req, reply) => {
      await deleteDoc(ctx, store, req.actor!, req.params.id, meta(req.ip), req.log);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/docs/:id/restore",
    { onRequest: requireActor },
    async (req) => restoreDoc(ctx, store, req.actor!, req.params.id, meta(req.ip), req.log),
  );
}
