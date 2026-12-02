// S1 routes: signup, login, logout, GET/PATCH /me. Plus the two app-wide hooks every later slice relies on:
// the CSRF header rule and session resolution (request.actor / request.user).
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { CSRF_HEADER, SESSION_COOKIE, type Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import { MIN_PASSWORD_LENGTH } from "./password.js";
import { LoginLimiter } from "./rate-limit.js";
import { isSessionIdShape, resolveSession, SESSION_TTL_MS, type UserRow } from "./sessions.js";
import type { EventBus } from "../live/bus.js";
import { login, logout, normalizeEmail, signup, toMe, updateProfile } from "./service.js";
import { announceProfileChange } from "./profile-live.js";

declare module "fastify" {
  interface FastifyRequest {
    actor: Actor | null;
    user: UserRow | null;
    sessionId: string | null;
    /** When that session expires as of this request (the websocket hub closes the socket then). */
    sessionExpiresAt: Date | null;
  }
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const HEALTH_URL = "/api/v1/health";

export interface AccountsOptions {
  db: Db;
  limiter?: LoginLimiter;
  secureCookies?: boolean;
  /** Live-event bus: S7 publishes member.updated through it when PATCH /me changes name or avatar (profile-live.ts). */
  bus?: EventBus;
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
  app.decorateRequest("sessionExpiresAt", null);

  // CSRF: browsers can't add a custom header cross-site without a CORS preflight, and we allow no CORS.
  app.addHook("onRequest", async (req, reply) => {
    if (MUTATING.has(req.method) && req.headers[CSRF_HEADER] !== "1") {
      return reply.code(403).send({ error: "Missing X-Commons header" });
    }
  });

  // Session: resolve the cookie once per request; slide the expiry (and re-send the cookie) when due.
  // A cookie that can't be one of our ids (createSession: 32 random bytes, base64url) is no session and is cleared
  // without a query: a NUL in it was a Postgres error that 500'd every route, login and logout included.
  // /health never looks at sessions, so it answers even when the database doesn't.
  app.addHook("onRequest", async (req, reply) => {
    const id = req.cookies[SESSION_COOKIE];
    if (!id || req.routeOptions.url === HEALTH_URL) return;
    if (!isSessionIdShape(id)) {
      clearSessionCookie(reply);
      return;
    }
    const s = await resolveSession(db, id);
    if (!s) {
      clearSessionCookie(reply);
      return;
    }
    req.user = s.user;
    req.actor = { type: "user", id: s.user.id };
    req.sessionId = s.sessionId;
    req.sessionExpiresAt = s.expiresAt;
    if (s.slid) setSessionCookie(reply, s.sessionId);
  });

  const requireUser = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.actor) return reply.code(401).send({ error: "Not signed in" });
  };

  // The app-wide error handler (HttpError -> { error }) lives in core/edge.ts, installed before any route.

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
    if (req.actor && req.sessionId) {
      await logout(db, req.actor, req.sessionId, { ip: req.ip });
      // Close the websockets this session opened (live/hub.ts), on every process. Best-effort: the session row is
      // already gone, so a bus failure must not turn the logout into an error.
      try {
        await opts.bus?.publishSessionEnded(req.sessionId);
      } catch {
        /* sockets still end at their next expiry check or on reconnect (401) */
      }
    }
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
    async (req) => {
      const before = req.user!;
      const user = await updateProfile(db, req.actor!, req.body, { ip: req.ip });
      // S7: name/avatar changes go live to every room this person is in (after commit; never fails the PATCH).
      if (opts.bus) await announceProfileChange({ db, bus: opts.bus }, before, user);
      return toMe(user);
    },
  );
}

export const accountsPlugin = fp(accounts, { name: "commons-accounts", dependencies: ["@fastify/cookie"] });
