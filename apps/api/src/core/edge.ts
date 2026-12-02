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
// Stale when: a route needs to accept non-JSON bodies (then the text walk needs a case for them), a querystring
// grows an array/boolean field (the loose compiler still coerces those), Fastify renames frameworkErrors codes, or
// Fastify 6 changes the routerOptions / clientErrorHandler options.
import http from "node:http";
import type { Socket } from "node:net";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyServerOptions } from "fastify";
import AjvCompiler from "@fastify/ajv-compiler";
import { HttpError } from "../errors.js";
import { unstorable } from "./text.js";

/**
 * Longest path segment the router will match. Fastify's default (100) answered 414 with its own body; real ids are
 * 36 chars and invite codes 12, so anything up to this reaches the route and gets that route's own 404.
 */
export const MAX_PARAM_LENGTH = 512;

const NOT_FOUND = "Not found";

/**
 * Bodies are validated strictly: a number, boolean, one-element array or "" is never turned into the declared type
 * (it was: {"body":5} posted "5", {"avatar":""} cleared an avatar). Querystrings and path params are always text on
 * the wire, so they keep ajv's coercion (?limit=20 must still be the integer 20).
 */
const buildValidator: AjvCompiler.ValidatorFactory = (externalSchemas, ajvOptions) => {
  const factory = AjvCompiler();
  const opts = { customOptions: {}, plugins: [], ...ajvOptions };
  const loose = factory(externalSchemas, opts);
  const strict = factory(externalSchemas, { ...opts, customOptions: { ...opts.customOptions, coerceTypes: false } } as typeof opts);
  return (route) => (route.httpPart === "querystring" || route.httpPart === "params" ? loose : strict)(route);
};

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
 * Requests Node's HTTP parser refuses before Fastify sees them (a bad request line, a raw NUL in a header, headers
 * over 16 KB). Fastify's default handler wrote {error, message, statusCode}. Same status codes as that default.
 */
function clientErrorHandler(err: Error & { code?: string }, socket: Socket) {
  if (err.code === "ECONNRESET" || socket.destroyed) return;
  if (err.code === "ERR_HTTP_REQUEST_TIMEOUT") writeRawError(socket, 408, "The request took too long");
  else if (err.code === "HPE_HEADER_OVERFLOW") writeRawError(socket, 431, "The request's headers are too large");
  else writeRawError(socket, 400, "That request couldn't be read");
}

/** Server options buildApp() passes to Fastify(). */
export function edgeServerOptions(): Pick<FastifyServerOptions, "routerOptions" | "frameworkErrors" | "schemaController" | "clientErrorHandler"> {
  return {
    // Under routerOptions: the top-level maxParamLength is deprecated in Fastify 5 (FSTDEP022 on every start).
    routerOptions: { maxParamLength: MAX_PARAM_LENGTH },
    clientErrorHandler,
    schemaController: { compilersFactory: { buildValidator } },
    // Router errors never reach setErrorHandler; without this they wrote Fastify's own body shape.
    frameworkErrors: (err: FastifyError, _req, res) => {
      const reply = res as unknown as FastifyReply; // the option's reply type is left generic by Fastify
      if (err.code === "FST_ERR_BAD_URL") return void reply.code(400).send({ error: "That URL is badly encoded" });
      // Longer than any id or code we issue: the same answer as an unknown one.
      if (err.code === "FST_ERR_MAX_PARAM_LENGTH") return void reply.code(404).send({ error: NOT_FOUND });
      reply.log.error(err);
      return void reply.code(500).send({ error: "Internal error" });
    },
  };
}

/** First reason any string (or object key) inside `value` can't be stored, or null. Iterative: no stack overflow on deep JSON. */
export function findUnstorable(value: unknown): string | null {
  const stack: unknown[] = [value];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === "string") {
      const why = unstorable(v);
      if (why) return why;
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

/** Call first in buildApp(), before any route or plugin, so every route (health included) gets the same edge. */
export function installEdge(app: FastifyInstance) {
  // Before schema validation and every handler: a NUL or a half surrogate pair in a query value or anywhere in a JSON
  // body is a 400 here instead of a Postgres error (22021 / 22P02) later. In a path id (room, message, invite code,
  // emoji) it is the 404 every malformed id gets (PHASE1-SPEC S2): nothing with that id can exist.
  app.addHook("preValidation", async (req) => {
    if (findUnstorable(req.params)) throw new HttpError(404, NOT_FOUND);
    const why = findUnstorable(req.query) ?? findUnstorable(req.body);
    if (why) throw new HttpError(400, why);
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: NOT_FOUND }));

  // Every failure is { error }: our HttpErrors, schema validation, and Fastify's own 4xx (bad JSON, 413, 415).
  // A 5xx never shows its message (driver errors carry SQL state and text).
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      if (err.headers) reply.headers(err.headers);
      return reply.code(err.status).send({ error: err.message });
    }
    const e = err as { statusCode?: number; message?: string; validation?: unknown };
    if (e.validation) return reply.code(400).send({ error: e.message });
    const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500;
    if (status === 500) reply.log.error(err);
    return reply.code(status).send({ error: status === 500 ? "Internal error" : e.message });
  });
}
