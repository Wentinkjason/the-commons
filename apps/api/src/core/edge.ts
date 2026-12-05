// What: the app's edge, installed by buildApp() before any route: the ONE error handler, the 404 for unknown routes,
// the framework-level errors (badly encoded URL, over-long path segment), the strict body validator, and the hook
// that refuses text Postgres can't store (NUL, lone surrogates) in any path id, query value or JSON body.
// Why: the 2026-12-01 test crew (docs/testlab/2026-12-01-run1.json bugs 6, 7, 14, 24) found a NUL anywhere answered
// 500, /health (registered before accounts installed its error handler) printed a raw database error, wrong JSON
// types were silently converted (ajv's default coerceTypes: "array"), and router errors had Fastify's own
// {statusCode, code, error, message} shape instead of the app's { error }.
// Works when: core/edge.test.ts passes (every failure body is exactly { error }, no 5xx from bad input).
// Review of that edge (2026-12-01, core/edge-review.test.ts): arrays are walked one element at a time (spreading a
// ~130,000-element array onto the stack threw RangeError, a 500 with no session needed); maxParamLength goes through
// routerOptions (the top-level option printed FSTDEP022 on every start); a path id Postgres can't store is 404 like
// any unknown id (PHASE1-SPEC S2), while a query value or body stays 400; and Node's own client errors (bad request
// line, raw NUL in a header, 431) are written as { error } by clientErrorHandler.
// Test crew, run 2 (2026-12-02, docs/testlab/2026-12-02-run2.json; tests core/edge-run2.test.ts):
//  - bug 1: JSON bodies are decoded strictly as UTF-8 (a stray byte was stored as U+FFFD); a declared charset other
//    than UTF-8 is 415. A literal U+FFFD sent as valid UTF-8 is still text like any other.
//  - bug 5: a zero-byte body with Content-Type: application/json is no body (it was 400 before any hook, so a script's
//    logout did nothing).
//  - bug 2: routes that need a caller re-check the session or agent key after the body is read (req.reauth, set by the
//    auth hook; requireActor marks the route), and a request must arrive whole within REQUEST_TIMEOUT_MS (408).
//  - bug 8: the router never refuses a long path segment any more (ROUTER_PARAM_LIMIT); the 512-char rule is checked
//    in preValidation, after the route-level 401.
//  - bugs 10, 18: a schema refusal is worded by validationMessage, never ajv's own text.
//  - bug 19: Node no longer answers a Host-less HTTP/1.1 request itself (an empty body); this edge answers it.
// Review of run 2 (core/edge-repair-run2.test.ts): an answered upgrade request closes its socket
// (closeAfterUpgradeAnswer, finding 3), an empty body of any media type is no body (finding 10), and an unknown
// Expect gets a { error } 417 (finding 11).
// Uploads spec F0 (core/edge-binary.test.ts): findUnstorable skips a Buffer or typed array whole, never key by key.
// Stale when: a route needs to accept non-JSON bodies (then the text walk needs a case for them), a querystring
// grows an array/boolean field (the loose compiler still coerces those), Fastify renames frameworkErrors codes, or
// Fastify 6 changes the routerOptions / clientErrorHandler / http options, or a schema keyword appears that
// validationMessage has no sentence for (it falls back to "That request isn't valid").
import http from "node:http";
import type { Socket } from "node:net";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest, FastifyServerOptions } from "fastify";
import AjvCompiler from "@fastify/ajv-compiler";
import { HttpError } from "../errors.js";
import { markRefusedBy } from "./refusals.js";
import { unstorable } from "./text.js";

declare module "fastify" {
  interface FastifyRequest {
    /**
     * Set by the auth hook (accounts/routes.ts, agents/auth.ts) when it resolved a caller: checks again that the
     * session or agent key is still good, throwing the HttpError the hook would give now. Run by this edge after the
     * body is read, on routes that need a caller (test crew run 2, bug 2).
     */
    reauth: (() => Promise<void>) | null;
    /** Set by requireActor (core/common.ts): this route needs a caller, so reauth runs before validation. */
    actorRequired: boolean;
  }
}

/**
 * Longest path segment that can name anything. Real ids are 36 chars and invite codes 12, so a segment up to this
 * reaches its route and gets that route's own 404; a longer one is the edge's 404 (checked in preValidation, so a
 * signed-out caller on a route that needs a session gets 401 first: run 2, bug 8).
 */
export const MAX_PARAM_LENGTH = 512;
/**
 * What the router itself accepts. Above Node's 16 KB header limit, so the router never refuses a segment (it used to
 * answer 404 for > MAX_PARAM_LENGTH before any hook, ahead of the 401).
 */
export const ROUTER_PARAM_LIMIT = 65_536;

/**
 * A request must arrive whole (head and body) within this long, or Node answers 408 and closes the connection
 * (Fastify's default was 0 = for ever, so a request whose body was held back waited indefinitely; run 2, bug 2).
 * 30 s: the 1 MiB body limit at about 35 KB/s. Node checks every REQUEST_TIMEOUT_CHECK_MS, so a parked request is cut
 * between 30 and 35 s.
 */
export const REQUEST_TIMEOUT_MS = 30_000;
export const REQUEST_TIMEOUT_CHECK_MS = 5_000;

const NOT_FOUND = "Not found";
const UNREADABLE = "That request couldn't be read";
export const NOT_UTF8 = "The request body isn't valid UTF-8";
export const NOT_UTF8_CHARSET = "Send JSON as UTF-8 (charset=utf-8 or no charset)";
const BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Bodies are validated strictly: a number, boolean, one-element array or "" is never turned into the declared type
 * (it was: {"body":5} posted "5", {"avatar":""} cleared an avatar). Querystrings and path params are always text on
 * the wire, so they keep ajv's coercion (?limit=20 must still be the integer 20).
 */
const buildValidator: AjvCompiler.ValidatorFactory = (externalSchemas, ajvOptions) => {
  const factory = AjvCompiler();
  const opts = { customOptions: {}, plugins: [], ...ajvOptions };
  // Run 3 (UX 20, 21): a querystring that says additionalProperties: false refuses an unknown word by name (the wait and
  // the message page do), instead of dropping it; every other querystring still ignores words it doesn't know.
  const loose = factory(externalSchemas, { ...opts, customOptions: { ...opts.customOptions, removeAdditional: false } } as typeof opts);
  // removeAdditional: false (test crew run 3, bug 3): Fastify's default (true) deleted a key that
  // `additionalProperties: false` forbids and let the request through, so {maxuses: 1} made an unlimited invite.
  const strict = factory(externalSchemas, {
    ...opts, customOptions: { ...opts.customOptions, coerceTypes: false, removeAdditional: false },
  } as typeof opts);
  return (route) => (route.httpPart === "querystring" || route.httpPart === "params" ? loose : strict)(route);
};

/**
 * Test crew run 3, bug 3: every object a body schema describes with `properties` is closed (additionalProperties:
 * false unless the schema says otherwise), so an unknown or misspelt key is 400 "Unknown field: <key>" on every write
 * route, not dropped or ignored. A copy: the route's own schema object (often shared between routes) is not changed.
 */
export function closeBodySchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(closeBodySchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "properties" && v && typeof v === "object") {
      out[k] = Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, closeBodySchema(sub)]));
    } else if (k === "items" || k === "anyOf" || k === "oneOf" || k === "allOf") out[k] = closeBodySchema(v);
    else out[k] = v;
  }
  if (out.properties && out.additionalProperties === undefined) out.additionalProperties = false;
  return out;
}

/**
 * The body schema of a write route that declares none (run 3, bug 3): no fields at all. No body, an empty body or
 * `null` passes as before; any key is "Unknown field: <key>". Only under /api/v1: the MCP door (/mcp) reads JSON-RPC
 * bodies itself.
 */
export const NO_BODY_FIELDS = { type: ["object", "null"], additionalProperties: false, properties: {} } as const;
const API_PREFIX = "/api/v1/";

/**
 * Test crew run 3 (UX 24): every route's method and path pattern, so a request that matched no route can be told which
 * methods the path it named does take (405 + Allow), instead of being treated like an unknown address. One per app.
 */
export class RouteTable {
  private readonly routes: { method: string; re: RegExp; agents: boolean }[] = [];
  add(method: string, url: string, agents: boolean) {
    const pattern = url
      .split("/")
      .map((seg) => (seg.startsWith(":") ? "[^/]+" : seg === "*" ? ".*" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      .join("/");
    this.routes.push({ method, re: new RegExp(`^${pattern}$`), agents });
  }
  /** The methods routes take on this path (no query); `agentsOnly`: those an agent key may use. Sorted, no HEAD. */
  methodsFor(path: string, agentsOnly = false): string[] {
    const out = new Set<string>();
    for (const r of this.routes) if (r.method !== "HEAD" && (!agentsOnly || r.agents) && r.re.test(path)) out.add(r.method);
    return [...out].sort();
  }
}

declare module "fastify" {
  interface FastifyInstance {
    /** Run 3 (UX 24): every route's method and pattern (core/edge.ts RouteTable). */
    routeTable: RouteTable;
  }
}

/** onRoute: close every write route's body schema (run 3, bug 3). Exported for the route walk in core/edge-run3.test.ts. */
export function closeRouteBody(route: { method: string | string[]; url: string; schema?: { body?: unknown } }): void {
  const methods = Array.isArray(route.method) ? route.method : [route.method];
  if (!methods.some((m) => BODY_METHODS.has(m))) return;
  if (route.schema?.body !== undefined) {
    route.schema = { ...route.schema, body: closeBodySchema(route.schema.body) };
  } else if (route.url.startsWith(API_PREFIX)) {
    route.schema = { ...(route.schema ?? {}), body: NO_BODY_FIELDS };
  }
}

/**
 * A raw HTTP answer in the app's shape, for the places that write to the socket themselves (Node's client errors here,
 * a refused websocket handshake in live/hub.ts). `Connection: close` because the socket is closed right after.
 */
export function writeRawError(socket: Socket, status: number, error: string, headers: Record<string, string> = {}) {
  if (!socket.writable) return void socket.destroy();
  const body = JSON.stringify({ error });
  const lines = [
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? "Error"}`,
    "Connection: close",
    "Content-Type: application/json; charset=utf-8",
    `Content-Length: ${Buffer.byteLength(body)}`,
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
  ];
  socket.once("finish", () => socket.destroy());
  socket.end(`${lines.join("\r\n")}\r\n\r\n${body}`);
}

/**
 * An upgrade request (Upgrade + Connection: upgrade) has left Node's HTTP parser: Node handed its socket to the
 * 'upgrade' listener (@fastify/websocket), and nothing will read it again. The plugin closes it after an answer only
 * when its own onRequest hook ran (req.ws); an answer written before that hook (the Host check below) or with no hooks
 * at all (frameworkErrors: a badly encoded URL, a key in the URL) left the socket open for good, one per request, and
 * app.close() then never returned (review of run 2, finding 3). Call before answering: `Connection: close`, and the
 * socket is destroyed once the answer is written. No-op for an ordinary request; harmless twice.
 */
export function closeAfterUpgradeAnswer(raw: http.IncomingMessage, res: http.ServerResponse): void {
  if ((raw as { upgrade?: boolean }).upgrade !== true) return;
  if (!res.headersSent) res.setHeader("connection", "close");
  res.once("finish", () => raw.socket?.destroy());
  res.once("close", () => raw.socket?.destroy());
}

/**
 * Node's answer to an Expect header other than 100-continue: with no 'checkExpectation' listener it wrote 417 with an
 * empty body, outside clientError and the request listener (review of run 2, finding 11; bug 19's class).
 */
export const EXPECT_REFUSED = "The only Expect this server takes is 100-continue";
function refuseExpectation(_req: http.IncomingMessage, res: http.ServerResponse) {
  const body = JSON.stringify({ error: EXPECT_REFUSED });
  res.writeHead(417, {
    connection: "close",
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

/** A body of a media type no route reads (review of run 2, finding 10: an empty one is no body, whatever its type). */
export const UNSUPPORTED_MEDIA = "Send the body as JSON (Content-Type: application/json)";

/**
 * Requests Node's HTTP parser refuses before Fastify sees them (a bad request line, a raw NUL in a header, headers
 * over 16 KB). Fastify's default handler wrote {error, message, statusCode}. Same status codes as that default.
 */
function clientErrorHandler(err: Error & { code?: string }, socket: Socket) {
  if (err.code === "ECONNRESET" || socket.destroyed) return;
  if (err.code === "ERR_HTTP_REQUEST_TIMEOUT") writeRawError(socket, 408, "The request took too long");
  else if (err.code === "HPE_HEADER_OVERFLOW") writeRawError(socket, 431, "The request's headers are too large");
  else writeRawError(socket, 400, UNREADABLE);
}

export interface EdgeTimeouts {
  /** Default REQUEST_TIMEOUT_MS. */
  requestTimeoutMs?: number;
  /** How often Node looks for timed-out requests. Default REQUEST_TIMEOUT_CHECK_MS. */
  checkEveryMs?: number;
}

/** Server options buildApp() passes to Fastify(). */
export function edgeServerOptions(t: EdgeTimeouts = {}): Pick<
  FastifyServerOptions,
  "routerOptions" | "frameworkErrors" | "schemaController" | "clientErrorHandler" | "requestTimeout"
> & { http: http.ServerOptions } {
  return {
    // Under routerOptions: the top-level maxParamLength is deprecated in Fastify 5 (FSTDEP022 on every start).
    routerOptions: { maxParamLength: ROUTER_PARAM_LIMIT },
    clientErrorHandler,
    requestTimeout: t.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    http: {
      // Node answered a Host-less HTTP/1.1 request itself, with an empty body and no clientError event (run 2, bug 19);
      // the edge's onRequest refuses it in the app's shape instead.
      requireHostHeader: false,
      // Also here, not only as Fastify's requestTimeout: Fastify sets that on the server after it is built, and Node
      // 24 (checked by hand) then never times a request out; given to the constructor it does (408 via clientError).
      requestTimeout: t.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
      connectionsCheckingInterval: t.checkEveryMs ?? REQUEST_TIMEOUT_CHECK_MS,
    },
    schemaController: { compilersFactory: { buildValidator } },
    // Router errors never reach setErrorHandler; without this they wrote Fastify's own body shape.
    frameworkErrors: (err: FastifyError, req, res) => {
      const reply = res as unknown as FastifyReply; // the option's reply type is left generic by Fastify
      closeAfterUpgradeAnswer((req as unknown as FastifyRequest).raw, reply.raw); // no hooks run here (finding 3)
      if (err.code === "FST_ERR_BAD_URL") return void reply.code(400).send({ error: "That URL is badly encoded" });
      // Longer than any id or code we issue: the same answer as an unknown one.
      if (err.code === "FST_ERR_MAX_PARAM_LENGTH") return void reply.code(404).send({ error: NOT_FOUND });
      reply.log.error(err);
      return void reply.code(500).send({ error: "Internal error" });
    },
  };
}

/**
 * First reason any string (or object key) inside `value` can't be stored, or null. Iterative: no stack overflow on deep
 * JSON. A Buffer, typed array or DataView (`ArrayBuffer.isView`) is bytes, not text, and is skipped whole (uploads spec
 * F0: Object.entries on a 512 KiB Buffer took 511 ms and 75 MB of heap; core/edge-binary.test.ts).
 */
export function findUnstorable(value: unknown): string | null {
  const stack: unknown[] = [value];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === "string") {
      const why = unstorable(v);
      if (why) return why;
    } else if (ArrayBuffer.isView(v)) {
      continue; // bytes are never walked key by key
    } else if (Array.isArray(v)) {
      for (const x of v) stack.push(x); // not push(...v): spreading ~130,000+ elements throws RangeError
    } else if (v && typeof v === "object") {
      for (const [k, inner] of Object.entries(v)) {
        const why = unstorable(k);
        if (why) return why;
        stack.push(inner);
      }
    }
  }
  return null;
}

function overLongParam(params: unknown): boolean {
  if (!params || typeof params !== "object") return false;
  return Object.values(params).some((v) => typeof v === "string" && v.length > MAX_PARAM_LENGTH);
}

interface AjvIssue { keyword: string; instancePath: string; params: Record<string, unknown> }

const TYPE_WORDS: Record<string, string> = {
  string: "text", integer: "a whole number", number: "a number", boolean: "true or false", object: "an object",
  array: "a list", null: "null",
};

/**
 * A schema refusal in the app's own words (run 2, bugs 10 and 18: ajv's "body/displayName must NOT have fewer than 1
 * characters" reached the sign-up and profile forms). Names the field as the request spells it ("agents.max",
 * "ids[3]"); the request part ("body/") is never shown. Rules a person meets on a form (email, password, names, room
 * name and description) are worded checks in the services, with the length counted after the trim; this covers the
 * rest (wrong JSON types, enums, numeric ranges, list sizes).
 */
export function validationMessage(err: { validation?: unknown; validationContext?: string }): string {
  const issue = (Array.isArray(err.validation) ? err.validation[0] : undefined) as AjvIssue | undefined;
  if (!issue) return "That request isn't valid";
  const path = issue.instancePath
    .split("/")
    .slice(1)
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce((acc, p) => (/^\d+$/.test(p) ? `${acc}[${p}]` : acc ? `${acc}.${p}` : p), "");
  const where = err.validationContext === "querystring" ? "query" : "body";
  const label = path || (where === "query" ? "The query" : "The request body");
  const p = issue.params;
  switch (issue.keyword) {
    case "type": {
      const types = String(p.type).split(",").map((t) => TYPE_WORDS[t] ?? t);
      return `${label} must be ${types.join(" or ")}`;
    }
    case "required":
      return `${path ? `${path}.` : ""}${String(p.missingProperty)} is required`;
    case "enum":
      return `${label} must be one of: ${(p.allowedValues as unknown[]).map(String).join(", ")}`;
    case "minLength":
      return Number(p.limit) <= 1 ? `${label} can't be empty` : `${label} is too short (at least ${p.limit} characters)`;
    case "maxLength":
      return `${label} is too long (at most ${p.limit} characters)`;
    case "minimum":
      return `${label} must be at least ${p.limit}`;
    case "maximum":
      return `${label} must be at most ${p.limit}`;
    case "minItems":
      return `${label} needs at least ${p.limit} item${Number(p.limit) === 1 ? "" : "s"}`;
    case "maxItems":
      return `${label} takes at most ${p.limit} item${Number(p.limit) === 1 ? "" : "s"}`;
    case "minProperties":
      return "Nothing to update";
    case "additionalProperties":
      if (where === "query") return `Unknown query parameter: ${String(p.additionalProperty)}`; // run 3, UX 20 and 21
      return `Unknown field: ${path ? `${path}.` : ""}${String(p.additionalProperty)}`;
    default:
      return path ? `${path} isn't valid` : "That request isn't valid";
  }
}

/** The charset parameter of a Content-Type header, lowercased, or undefined when there is none. */
function charsetOf(contentType: string | undefined): string | undefined {
  const m = /;\s*charset\s*=\s*"?([^";\s]*)"?/i.exec(contentType ?? "");
  return m ? m[1].toLowerCase() : undefined;
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true }); // a BOM is consumed (accepted), as before

/** Call first in buildApp(), before any route or plugin, so every route (health included) gets the same edge. */
export function installEdge(app: FastifyInstance) {
  app.decorateRequest("reauth", null);
  app.decorateRequest("actorRequired", false);

  // Run 3, bug 3: every write route's body refuses unknown keys (registered here, first, so it sees every route).
  app.addHook("onRoute", (route) => closeRouteBody(route as Parameters<typeof closeRouteBody>[0]));
  // Run 3, UX 24: the route table a wrong verb on a real path is answered from (agents/auth.ts).
  const table = new RouteTable();
  app.decorate("routeTable", table);
  app.addHook("onRoute", (route) => {
    const agents = (route.config as { agents?: boolean } | undefined)?.agents === true;
    for (const m of Array.isArray(route.method) ? route.method : [route.method]) table.add(m, route.url, agents);
  });

  // JSON bodies (run 2, bugs 1 and 5). Fastify's own parser decoded with Buffer.toString("utf8"), which turns a byte
  // that isn't UTF-8 into U+FFFD (a Latin-1 "café" was stored as "caf�", a Latin-1 password hashed as U+FFFDs) and
  // ignores the charset, and it refused a zero-byte body with Content-Type: application/json before any hook ran
  // (a script's logout answered 400 and the session stayed). Now: a declared charset other than UTF-8 is 415, invalid
  // UTF-8 is 400, zero bytes are no body (the same as no Content-Type), and the text goes to Fastify's own JSON parser
  // (same prototype-poisoning rules, same "not valid JSON" answer).
  const parseJson = app.getDefaultJsonParser("error", "error");
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (req, body, done) => {
    const buf = body as Buffer;
    if (buf.length === 0) return done(null, undefined); // before the charset: zero bytes are no body (finding 10)
    const charset = charsetOf(req.headers["content-type"]);
    if (charset !== undefined && charset !== "utf-8" && charset !== "utf8") return done(new HttpError(415, NOT_UTF8_CHARSET), undefined);
    let text: string;
    try {
      text = strictUtf8.decode(buf);
    } catch {
      return done(new HttpError(400, NOT_UTF8), undefined);
    }
    if (text === "") return done(null, undefined); // a lone BOM
    parseJson(req, text, done);
  });

  // Any other media type (review of run 2, finding 10): Fastify refused it 415 before the handler even with zero bytes,
  // so `curl -X POST -d ''` (application/x-www-form-urlencoded, Content-Length: 0) couldn't log out. Zero bytes are
  // no body, whatever the type; anything else is still 415, refused from the headers without reading it. Test crew run 3
  // (UX 25): text/plain no longer keeps Fastify's own parser. JSON sent as text/plain (what fetch does with a string body
  // and no header) was read as a string and refused as "The request body must be an object"; it is the 415 now.
  app.removeContentTypeParser("text/plain");
  app.addContentTypeParser("*", (req, _payload, done) => {
    const length = req.headers["content-length"];
    if (length !== undefined && Number(length) === 0) return done(null, undefined);
    done(new HttpError(415, UNSUPPORTED_MEDIA), undefined);
  });

  // Node's own 417 for an unknown Expect, in the app's shape (finding 11).
  app.server.on("checkExpectation", refuseExpectation);

  // First of all: an answered upgrade request closes its socket (finding 3), whichever hook or handler answers it.
  app.addHook("onRequest", async (req, reply) => {
    closeAfterUpgradeAnswer(req.raw, reply.raw);
  });

  // HTTP/1.1 requires Host. Node refused a request without one by itself, with an empty body (run 2, bug 19); with
  // requireHostHeader off (edgeServerOptions) the refusal is here, first, in the app's shape. HTTP/1.0 needs none.
  app.addHook("onRequest", async (req) => {
    const raw = req.raw;
    if (raw.httpVersionMajor === 1 && raw.httpVersionMinor >= 1 && !raw.headers.host) throw new HttpError(400, UNREADABLE);
  });

  // Before schema validation and every handler:
  //  - on a route that needs a caller, a write's session or agent key is checked again now that its body is in (run 2,
  //    bug 2: a request whose head came before a logout ran as that person when its body came after);
  //  - a NUL or a half surrogate pair in a query value or anywhere in a JSON body is a 400 here instead of a Postgres
  //    error (22021 / 22P02) later. In a path id (room, message, invite code, emoji) it is the 404 every malformed id
  //    gets (PHASE1-SPEC S2), as is a segment longer than MAX_PARAM_LENGTH: nothing with that id can exist.
  app.addHook("preValidation", async (req: FastifyRequest) => {
    if (req.actorRequired && req.reauth && BODY_METHODS.has(req.method)) await req.reauth();
    if (findUnstorable(req.params) || overLongParam(req.params)) throw new HttpError(404, NOT_FOUND);
    const why = findUnstorable(req.query) ?? findUnstorable(req.body);
    if (why) throw new HttpError(400, why);
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: NOT_FOUND }));

  // Every failure is { error }: our HttpErrors, schema validation (worded by validationMessage), and Fastify's own 4xx
  // (bad JSON, 413). A 5xx never shows its message (driver errors carry SQL state and text).
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      // Operations (2026-12-05): a named rate-limit bucket's 429 is counted under that name (core/refusals.ts).
      if (err.status === 429) markRefusedBy(_req, (err as { bucket?: string }).bucket);
      if (err.headers) reply.headers(err.headers);
      if (err.body) return reply.code(err.status).send({ error: err.message, ...err.body }); // A5a: 429's retryAfter
      return reply.code(err.status).send({ error: err.message });
    }
    const e = err as { statusCode?: number; message?: string; validation?: unknown; validationContext?: string };
    if (e.validation) return reply.code(400).send({ error: validationMessage(e) });
    const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500;
    if (status === 500) reply.log.error(err);
    return reply.code(status).send({ error: status === 500 ? "Internal error" : e.message });
  });
}
