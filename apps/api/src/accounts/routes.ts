// S1 routes: signup, login, logout, GET/PATCH /me. Plus the two app-wide hooks every later slice relies on:
// the CSRF header rule and session resolution (request.actor / request.user).
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { CSRF_HEADER, SESSION_COOKIE, type Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import { MIN_PASSWORD_LENGTH } from "./password.js";
import { LoginLimiter } from "./rate-limit.js";
import { resolveSession, SESSION_TTL_MS, type UserRow } from "./sessions.js";
import { HttpError } from "../errors.js";
import { login, logout, normalizeEmail, signup, toMe, updateProfile } from "./service.js";

declare module "fastify" {
  interface FastifyRequest {
    actor: Actor | null;
    user: UserRow | null;
    sessionId: string | null;
  }
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface AccountsOptions {
  db: Db;
  limiter?: LoginLimiter;
  secureCookies?: boolean;
}

// Wrapped in fastify-plugin (see bottom) so the CSRF + session hooks and error handler cover every route,
// not just the ones declared in here. Register it after @fastify/cookie.
async function accounts(app: FastifyInstance, opts: AccountsOptions) {
  const { db } = opts;
  const limiter = opts.limiter ?? new LoginLimiter();
  const secure = opts.secureCookies ?? process.env.NODE_ENV === "production";

  const setSessionCookie = (reply: FastifyReply, id: string) =>
    reply.setCookie(SESSION_COOKIE, id, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure,
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });
  const clearSessionCookie = (reply: FastifyReply) =>
    reply.clearCookie(SESSION_COOKIE, { path: "/", httpOnly: true, sameSite: "lax", secure });

  app.decorateRequest("actor", null);
  app.decorateRequest("user", null);
  app.decorateRequest("sessionId", null);

  // CSRF: browsers can't add a custom header cross-site without a CORS preflight, and we allow no CORS.
  app.addHook("onRequest", async (req, reply) => {
    if (MUTATING.has(req.method) && req.headers[CSRF_HEADER] !== "1") {
      return reply.code(403).send({ error: "Missing X-Commons header" });
    }
  });

  // Session: resolve the cookie once per request; slide the expiry (and re-send the cookie) when due.
  app.addHook("onRequest", async (req, reply) => {
    const id = req.cookies[SESSION_COOKIE];
    if (!id) return;
    const s = await resolveSession(db, id);
    if (!s) {
      clearSessionCookie(reply);
      return;
    }
    req.user = s.user;
    req.actor = { type: "user", id: s.user.id };
    req.sessionId = s.sessionId;
    if (s.slid) setSessionCookie(reply, s.sessionId);
  });

  const requireUser = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.actor) return reply.code(401).send({ error: "Not signed in" });
  };

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    const e = err as { statusCode?: number; message?: string; validation?: unknown };
    if (e.validation) return reply.code(400).send({ error: e.message });
    const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500;
    if (status === 500) reply.log.error(err);
    return reply.code(status).send({ error: status === 500 ? "Internal error" : e.message });
  });

  const email = { type: "string", format: "email", maxLength: 254 } as const;
  const displayName = { type: "string", minLength: 1, maxLength: 80, pattern: "\\S" } as const;

  app.post<{ Body: { email: string; password: string; displayName: string } }>(
    "/api/v1/auth/signup",
    {
      schema: {
        body: {
          type: "object",
          required: ["email", "password", "displayName"],
          additionalProperties: false,
          properties: {
            email,
            password: { type: "string", minLength: MIN_PASSWORD_LENGTH, maxLength: 1024 },
            displayName,
          },
        },
      },
    },
    async (req, reply) => {
      const { user, session } = await signup(db, req.body, { ip: req.ip });
      setSessionCookie(reply, session.id);
      return reply.code(201).send(toMe(user));
    },
  );

  app.post<{ Body: { email: string; password: string } }>(
    "/api/v1/auth/login",
    {
      schema: {
        body: {
          type: "object",
          required: ["email", "password"],
          additionalProperties: false,
          properties: { email: { type: "string", maxLength: 254 }, password: { type: "string", maxLength: 1024 } },
        },
      },
    },
    async (req, reply) => {
      const key = LoginLimiter.key(req.ip, normalizeEmail(req.body.email));
      const gate = limiter.hit(key);
      if (!gate.allowed) {
        return reply
          .code(429)
          .header("retry-after", String(gate.retryAfterSec))
          .send({ error: "Too many login attempts, try again later" });
      }
      const { user, session } = await login(db, req.body, { ip: req.ip });
      limiter.reset(key);
      setSessionCookie(reply, session.id);
      return reply.code(200).send(toMe(user));
    },
  );

  // Idempotent: 204 with or without a live session; the audit row is written only when a session died.
  app.post("/api/v1/auth/logout", async (req, reply) => {
    if (req.actor && req.sessionId) await logout(db, req.actor, req.sessionId, { ip: req.ip });
    clearSessionCookie(reply);
    return reply.code(204).send();
  });

  app.get("/api/v1/me", { preHandler: requireUser }, async (req) => toMe(req.user!));

  app.patch<{ Body: { displayName?: string; avatar?: unknown; bio?: string | null } }>(
    "/api/v1/me",
    {
      preHandler: requireUser,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            displayName,
            avatar: { type: ["object", "null"] }, // photo or sprite; checked by serializeAvatar
            bio: { type: ["string", "null"], maxLength: 1000 },
          },
        },
      },
    },
    async (req) => toMe(await updateProfile(db, req.actor!, req.body, { ip: req.ip })),
  );
}

export const accountsPlugin = fp(accounts, { name: "commons-accounts", dependencies: ["@fastify/cookie"] });
