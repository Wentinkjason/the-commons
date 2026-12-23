// S1 routes: signup, login, logout, GET/PATCH /me. Plus the one app-wide auth hook every later slice relies on
// (Phase 2 A1b): a key in a URL, the agent bearer path (agents/auth.ts), the CSRF header rule and session resolution
// (request.actor / request.user).
// Test crew run 2 (2026-12-02): the hook leaves req.reauth behind, which core/edge.ts runs once a write's body is in
// (bug 2: a logout between a request's head and its body no longer lets the body run as that person); /me needs a
// caller in onRequest (bug 8); sign-up and profile schemas check types only and the service words every rule (bugs
// 10-12); PATCH /me runs one at a time per person and announces from the row it replaced (bug 6).
// Closed beta gate (2026-12-02): sign-up takes the mode (AccountsOptions.signupMode) and, in invite mode, an invite
// code and the per-IP limiter (beta/beta-gate.test.ts).
// Outside review 2026-12-02, H2: login also passes per-IP (/64) and per-account totals, and login and sign-up run argon2
// inside a bounded PasswordWork (accounts/abuse-limits.test.ts).
// Owner decision 2026-12-04 item 11 (2026-12-05; outside review M2): POST /me/password (CHANGE PASSWORD: the other
// sessions end), POST /auth/logout-all (SIGN OUT EVERYWHERE: every session ends), a login or sign-up deletes the session
// its browser already had, the cookie never outlives the 90-day cap, and the sweep of ended sessions and expired reset
// codes (at start, then hourly). Tests: accounts/password-change.test.ts, accounts/session-cap.test.ts. The reset by an
// admin-made code is accounts/reset-routes.ts.
// The first-time tour (2026-12-05, ticket d-20261202-103904; FIRST-TIME-TOUR-SPEC T1): PATCH /me/tours (a tour ended:
// done or skipped, the first ending kept) and DELETE /me/tours (SHOW ME AROUND AGAIN), people only, TOUR_WRITES_PER_HOUR
// together per person (accounts/tours.ts; tests accounts/tours.test.ts).
import type { FastifyInstance, FastifyReply } from "fastify";
import fp from "fastify-plugin";
import { ACCOUNT_SENTENCES, CSRF_HEADER, EMAIL_MAX, INVITE_CODE_INVALID, PROFILE_SAVES_PER_HOUR, SESSION_COOKIE, TERMS_SENTENCES, TERMS_VERSION, TOUR_SENTENCES, TOUR_WRITES_PER_HOUR, checkToursPatch, type Actor, type SignupMode } from "@commons/shared";
import { SIGNUP_TOO_FAST } from "../beta/config.js";
import type { Db } from "../db/index.js";
import type { NameGate } from "../core/names.js";
import { LoginLimiter, LoginTotals } from "./rate-limit.js";
import { sharedPasswordWork, type PasswordWork } from "./password.js";
import { isSessionIdShape, liveSessionUser, resolveSession, SESSION_TTL_MS, sweepSessions, type UserRow } from "./sessions.js";
import { sweepResetCodes } from "./reset.js";
import { markTours, resetTours } from "./tours.js";
import type { EventBus } from "../live/bus.js";
import {
  EMAIL_LONG, acceptTerms, changePassword, login, logout, logoutEverywhere, normalizeEmail, profileChanged, signup, toMe, touchesProfileFields,
  updateProfileChange, type SignupGate,
} from "./service.js";
import { NOT_SIGNED_IN, publishMemberUpdated, requireActor } from "../core/common.js";
import { HttpError } from "../errors.js";
import { API_KEY_HEADER_PATHS, authenticateAgent, keysInUrl, KEY_IN_URL, mcpApiKey, newBadKeyLimiter, revokeLeakedKeys } from "../agents/auth.js";
import type { AgentLimits } from "../core/limits.js";
import { msClock, realClock, type Clock } from "../core/clock.js";
import { OAUTH_OPEN_PATHS } from "../oauth/paths.js";
import { OAUTH_SECRET_IN_URL, oauthSecretsInUrl, revokeLeakedOAuth } from "../oauth/service.js";
import { eraseOldAuditIps, eraseOldKeyIps } from "../audit/erase-ips.js";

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
/** Card #25 point 3: the writes a person who hasn't agreed yet may still make (with every /api/v1/auth/ route). */
// DOWNLOAD MY DATA (2026-12-22): open too, so someone who won't agree to new terms can still take a copy before leaving.
const TERMS_OPEN = new Set(["/api/v1/me/terms", "/api/v1/me/delete", "/api/v1/me/export"]);
const LIVE_PATH = "/ws"; // live/hub.ts LIVE_PATH, spelled here as READY_URL is
const HEALTH_URL = "/api/v1/health";
const READY_URL = "/api/v1/ready"; // core/ready.ts (M18); spelled here so accounts doesn't import core/ready's fs read

export interface AccountsOptions {
  db: Db;
  /** The startup name gate (core/names.ts): signup and renames are 503 until the name-key backfill has succeeded. */
  names: Readonly<NameGate>;
  limiter?: LoginLimiter;
  secureCookies?: boolean;
  /** Live-event bus: S7 publishes member.updated through it when PATCH /me changes name or avatar. */
  bus?: EventBus;
  /** Phase 2 A1b: bad agent bearers per IP (default 20 / 15 min, agents/auth.ts). */
  badKeyLimiter?: LoginLimiter;
  /** Phase 2 A5a: agents' rate limits; the hook counts each authenticated agent request as one call (core/limits.ts). */
  agentLimits?: AgentLimits;
  /** Closed beta gate: "open" (default here and in buildApp) or "invite" (beta/config.ts says where each default lives). */
  signupMode?: SignupMode;
  /** PHASE3-SPEC C0a: the app clock (sessions, the limiters made here, agent keys' last use, row times). Default real. */
  clock?: Clock;
  /** Closed beta gate: the clock invite expiry is read on (tests drive it). Default: the app clock. */
  now?: () => number;
  /**
   * Profiles (2026-12-02): PATCH /me saves touching links, signature or visibility (PROFILE_SAVES_PER_HOUR per person);
   * outside review M9 (2026-12-04): every other PATCH /me save that went through counts against it too.
   */
  profileLimiter?: LoginLimiter;
  /** Outside review 2026-12-02, H2: login's per-IP and per-account totals (rate-limit.ts; default 30 and 50 / 15 min). */
  loginTotals?: LoginTotals;
  /** H2: the bound on argon2 work at once, login and sign-up (password.ts; default sharedPasswordWork). */
  passwordWork?: PasswordWork;
  /** Test crew run 3, bug 2: avatar changes per person (default AVATAR_CHANGES_PER_HOUR an hour). */
  avatarLimiter?: LoginLimiter;
  /** Decision 11: wrong current passwords on CHANGE PASSWORD, per person (default 10 / 15 min). */
  passwordChangeLimiter?: LoginLimiter;
  /** The first-time tour: PATCH and DELETE /me/tours together, per person (default TOUR_WRITES_PER_HOUR an hour). */
  tourLimiter?: LoginLimiter;
  /**
   * Decision 11: how often ended sessions and expired reset codes are swept, and old addresses erased (audit/erase-ips.ts;
   * default hourly, and once at start); 0 runs no sweep at all (tests that count statements; accounts/session-cap.test.ts
   * calls sweepSessions itself).
   */
  sessionSweepMs?: number;
  /**
   * The terms gate (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md): sign-up needs a birth year (18 or older) and the box, and
   * GET /me says termsNeeded to a member who hasn't agreed to TERMS_VERSION. Default off HERE (tests keep S1's sign-up);
   * server.ts turns it on always (no switch), dev-server.ts only with TERMS_GATE=on (so the browser checks written
   * before it keep signing up as they do; e2e/terms-and-delete.mjs turns it on).
   */
  termsGate?: boolean;
  /**
   * MCP OAuth (2026-12-17): on, an OAuth access token on /mcp is a credential (agents/auth.ts), and the OAuth endpoints
   * that read no caller (oauth/routes.ts OAUTH_OPEN_PATHS: register, authorize, token) skip this hook's credential checks.
   */
  mcpOAuth?: boolean;
}

/** Decision 11: CHANGE PASSWORD's wrong-current-password limit, per person, and how many checks may run at once. */
export const PASSWORD_CHANGE_TRIES = 10;
const PASSWORD_CHANGES_AT_ONCE = 2;
export const SESSION_SWEEP_MS = 60 * 60 * 1000;

/** Test crew run 3, bug 2: each avatar change goes live to every room the person is in, so it is rate limited. */
export const AVATAR_CHANGES_PER_HOUR = 20;
export const AVATAR_TOO_FAST = `You can change your avatar ${AVATAR_CHANGES_PER_HOUR} times an hour; try again later`;

// Wrapped in fastify-plugin (see bottom) so the one auth hook covers every route,
// not just the ones declared in here. Register it after @fastify/cookie.
async function accounts(app: FastifyInstance, opts: AccountsOptions) {
  const { db, names } = opts;
  const clock = opts.clock ?? realClock;
  const clocked = { now: clock };
  // Every limiter made here reads the app clock (PHASE3-SPEC C0a); main's numbers are unchanged (merge 2026-12-02).
  const limiter = opts.limiter ?? new LoginLimiter(undefined, undefined, msClock(clock));
  const badKeys = opts.badKeyLimiter ?? newBadKeyLimiter(msClock(clock));
  const profileSaves = opts.profileLimiter ?? new LoginLimiter(PROFILE_SAVES_PER_HOUR, 60 * 60 * 1000, msClock(clock));
  const totals = opts.loginTotals ?? new LoginTotals({ now: msClock(clock) }); // H2 (outside review 2026-12-02)
  const work = opts.passwordWork ?? sharedPasswordWork; // H2
  const avatarLimiter = opts.avatarLimiter ?? new LoginLimiter(AVATAR_CHANGES_PER_HOUR, 60 * 60 * 1000, msClock(clock));
  const changeLimiter = opts.passwordChangeLimiter ?? new LoginLimiter(PASSWORD_CHANGE_TRIES, 15 * 60 * 1000, msClock(clock));
  const tourWrites = opts.tourLimiter ?? new LoginLimiter(TOUR_WRITES_PER_HOUR, 60 * 60 * 1000, msClock(clock));
  const secure = opts.secureCookies ?? process.env.NODE_ENV === "production";

  // Decision 11: the cookie lives as long as the session (30 days from now, or less near the 90-day cap).
  const setSessionCookie = (reply: FastifyReply, id: string, expiresAt?: Date) =>
    reply.setCookie(SESSION_COOKIE, id, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure,
      maxAge: Math.max(1, Math.floor((expiresAt ? Math.min(SESSION_TTL_MS, expiresAt.getTime() - clock().getTime()) : SESSION_TTL_MS) / 1000)),
    });
  const clearSessionCookie = (reply: FastifyReply) =>
    reply.clearCookie(SESSION_COOKIE, { path: "/", httpOnly: true, sameSite: "lax", secure });
  /** Close the websockets of sessions that just ended (live/hub.ts), on every process. Best-effort, as logout's. */
  const endSockets = async (ended: readonly string[]) => {
    for (const id of ended) {
      try {
        await opts.bus?.publishSessionEnded(id);
      } catch {
        /* sockets still end at their next expiry check or on reconnect (401) */
      }
    }
  };

  // Decision 11: ended sessions and expired reset codes are swept at start and then hourly (a row nobody presents again
  // used to stay for good). Logged, never failing startup; the timer doesn't keep the process alive.
  // FIXES item 3 (2026-12-22): the same sweep erases addresses IP_KEEP_DAYS (90) old (audit/erase-ips.ts). Each step
  // runs on its own: one that throws is logged and the others still run (audit/erase-ips.test.ts).
  const sweepMs = opts.sessionSweepMs ?? SESSION_SWEEP_MS;
  let sweepTimer: ReturnType<typeof setInterval> | undefined;
  const sweepSteps: [string, (at: Date) => Promise<object | null>][] = [
    ["sessions", async (at) => { const n = await sweepSessions(db, at); return n ? { sessions: n } : null; }],
    ["reset codes", async (at) => { const n = await sweepResetCodes(db, at.getTime()); return n ? { resetCodes: n } : null; }],
    ["audit addresses", async (at) => { const r = await eraseOldAuditIps(db, at); return r.erased ? { auditAddresses: r.erased, more: r.more } : null; }],
    ["key addresses", async (at) => {
      const r = await eraseOldKeyIps(db, at);
      return r.agentKeys || r.oauthGrants || r.oauthClients ? { keyAddresses: r } : null;
    }],
  ];
  const sweep = async () => {
    const at = clock();
    for (const [name, step] of sweepSteps) {
      try {
        const done = await step(at);
        if (done) app.log.info(done, `swept ${name}`);
      } catch (err) {
        app.log.error({ err }, `sweep of ${name} failed; it runs again in an hour`);
      }
    }
  };
  if (sweepMs > 0) {
    app.addHook("onReady", async () => {
      await sweep();
      sweepTimer = setInterval(() => void sweep(), sweepMs);
      sweepTimer.unref?.();
    });
    app.addHook("onClose", async () => clearInterval(sweepTimer));
  }

  app.decorateRequest("actor", null);
  app.decorateRequest("user", null);
  app.decorateRequest("sessionId", null);
  app.decorateRequest("sessionExpiresAt", null);
  app.decorateRequest("agentKeyExpiresAt", null); // key expiry (2026-12-22): set by agents/auth.ts authenticateAgent

  // The one auth hook (PHASE2-SPEC A1b; it replaced S1's separate CSRF and session hooks). Who is calling and which
  // routes they may reach is decided here and nowhere else.
  //  1. A key in a query string: 400 for anyone, and a live key is revoked (agents/auth.ts).
  //  2. Any Authorization header (or, on /mcp only, x-api-key) takes the agent path, never the cookie. An
  //     agent needs no X-Commons header and reaches only routes flagged `config: {agents: true}`.
  //  3. People: CSRF (browsers can't add a custom header cross-site without a CORS preflight, and we allow no CORS),
  //     then the session cookie, resolved once per request; slide the expiry (and re-send the cookie) when due.
  //  Integration with main (2026-12-02): /health never looks at a bearer or a session, so it answers even when the
  //  database doesn't (a key in its URL is still refused and revoked: keysInUrl costs no query when there is none); a
  //  cookie that can't be one of our ids (createSession: 32 random bytes, base64url) is no session and is cleared
  //  without a query (a NUL in it was a Postgres error that 500'd every route). Everything after this hook
  //  (core/edge.ts: the NUL/surrogate preValidation guard, the strict body validator, the one error handler) applies to
  //  agents and people alike: this hook only decides who is calling.
  app.addHook("onRequest", async (req, reply) => {
    const leaked = keysInUrl(req.url);
    if (leaked.length) {
      // A4a: the bus closes that key's sockets. H7 (outside review 2026-12-02): badKeys bounds the lookup per IP.
      await revokeLeakedKeys(db, leaked, req.ip, opts.bus, badKeys, clocked);
      return reply.code(400).send({ error: KEY_IN_URL });
    }
    // MCP OAuth, cold review 5: an access token, refresh token or code in one of OUR URLs leaked (a code belongs only in
    // the client's redirect URL): the same kind of 400, and its connection ends. Flag off, nothing is looked at.
    if (opts.mcpOAuth) {
      const secrets = oauthSecretsInUrl(req.url);
      if (secrets.length) {
        // Round 3, item 6: as a leaked key's revoke, each agent's open waits and sockets hear it now (agent.access "key").
        for (const agentId of await revokeLeakedOAuth(db, clocked, secrets, req.ip)) {
          try {
            await opts.bus?.publishAgentAccess({ agentId, reason: "key" });
          } catch { /* the grant is dead in the database either way: the next request is 401 */ }
        }
        return reply.code(400).send({ error: OAUTH_SECRET_IN_URL });
      }
    }
    // M18 (outside review 2026-12-02): /ready likewise reads no bearer and no session; its own check reads the database.
    if (req.routeOptions.url === HEALTH_URL || req.routeOptions.url === READY_URL) return;
    // MCP OAuth (2026-12-17): register, authorize and token read no caller (a client's own Authorization header there is
    // no agent key), so neither a bearer nor a cookie is looked at. They exist only with the flag on.
    if (opts.mcpOAuth && OAUTH_OPEN_PATHS.has(req.routeOptions.url ?? "")) return;
    const apiKey = mcpApiKey(req); // x-api-key, on /mcp only (2026-12-02)
    if (req.headers.authorization !== undefined || apiKey !== undefined) {
      return authenticateAgent({ db, badKeys, limits: opts.agentLimits, now: clock, oauth: opts.mcpOAuth === true }, req, reply, apiKey);
    }

    // MCP OAuth (2026-12-17): with the flag on, /mcp with no credential and no cookie skips the CSRF rule (nothing
    // ambient to forge) so requireAgent answers the 401 an OAuth client needs to find the metadata (WWW-Authenticate,
    // oauth/routes.ts). Off, it is the people path's 403 as before.
    const mcpBare = opts.mcpOAuth === true && API_KEY_HEADER_PATHS.has(req.routeOptions.url ?? "") && req.cookies[SESSION_COOKIE] === undefined;
    if (MUTATING.has(req.method) && req.headers[CSRF_HEADER] !== "1" && !mcpBare) {
      return reply.code(403).send({ error: "Missing X-Commons header" });
    }
    const id = req.cookies[SESSION_COOKIE];
    if (!id) return;
    if (!isSessionIdShape(id)) {
      clearSessionCookie(reply);
      return;
    }
    const s = await resolveSession(db, id, clock());
    if (!s) {
      clearSessionCookie(reply);
      return;
    }
    req.user = s.user;
    req.actor = { type: "user", id: s.user.id };
    req.sessionId = s.sessionId;
    req.sessionExpiresAt = s.expiresAt;
    if (s.slid) setSessionCookie(reply, s.token, s.expiresAt); // M1: the cookie carries the token; s.sessionId is its stored hash
    // The terms gate on the server (card #25 point 3): until this person has agreed to TERMS_VERSION, every write of
    // theirs is refused in words, and so is the live socket (it carries writes); reads, agreeing, signing out (and in)
    // and DELETE MY ACCOUNT stay open. Their agents are left as they are (docs/TERMS-AND-DELETE-SPEC.md).
    if (termsGate && s.user.termsVersion !== TERMS_VERSION) {
      const path = req.url.split("?")[0];
      const writes = MUTATING.has(req.method) || path === LIVE_PATH;
      if (writes && !TERMS_OPEN.has(path) && !path.startsWith("/api/v1/auth/")) {
        return reply.code(403).send({ error: TERMS_SENTENCES.termsFirst });
      }
    }
    // Run by core/edge.ts after a write's body is read, on routes that need a caller: the session may have ended (a
    // logout, an expiry) while the body was on its way. The user row is re-read too, so the handler sees it as of now.
    req.reauth = async () => {
      const user = await liveSessionUser(db, s.sessionId, clock());
      if (!user) {
        clearSessionCookie(reply);
        throw new HttpError(401, NOT_SIGNED_IN);
      }
      req.user = user;
    };
  });

  // PATCH /me one at a time per person in this process (run 2, bug 6): a save and its member.updated finish before the
  // next save starts, so the last event sent carries the last state committed. A second API process would need the
  // event to carry a version instead; the comparison itself already uses the row the save replaced.
  const profileQueue = new Map<string, Promise<unknown>>();
  const onePerPerson = <T>(id: string, job: () => Promise<T>): Promise<T> => {
    const prev = profileQueue.get(id) ?? Promise.resolve();
    const run = prev.then(job, job);
    const tail = run.catch(() => undefined);
    profileQueue.set(id, tail);
    void tail.then(() => {
      if (profileQueue.get(id) === tail) profileQueue.delete(id);
    });
    return run;
  };

  // The app-wide error handler (HttpError -> { error }) lives in core/edge.ts, installed before any route.
  // Sign-up and profile schemas check types only: every other rule is a worded check in the service (run 2, bugs
  // 10-12), so the forms show a sentence, the email is trimmed before it is judged, and names are trimmed before they
  // are counted.

  // Closed beta gate (2026-12-02): in invite mode every attempt is counted per IP up front by the login limiter's class
  // (one hit, so a burst of parallel guesses can't slip past a check made before any of them counted), and refunded
  // when it wasn't a refusal of the code (a sign-up that worked, a form error). Ten refusals in 15 minutes from one
  // address, then 429 for every sign-up from it, a good code included. Open mode counts nothing (S1).
  // Outside review 2026-12-02, M3 (2026-12-04): a taken name (409) is no longer refunded. It is reached only past a
  // good code (taken first, in the transaction), so refunding it told a good code from a bad one (400) for free, with
  // an argon2 run nobody counted; and a name's characters are checked before any hashing (accounts/service.ts
  // displayNameOf), so the form errors still refunded cost nothing.
  // The terms gate (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md): with it on, sign-up needs a birth year (18 or older by
  // this year minus it; the year is never stored) and the box; GET /me says termsNeeded to a member whose stored version
  // isn't TERMS_VERSION. A refusal for age is the service's 403 before any work: refunded below like any form error.
  const termsGate = opts.termsGate === true;
  const gate: SignupGate = { mode: opts.signupMode ?? "open", now: opts.now ?? msClock(clock), terms: termsGate };
  app.post<{ Body: { email: string; password: string; displayName: string; inviteCode?: string; birthYear?: number | string; hadBirthday?: boolean; acceptTerms?: string } }>(
    "/api/v1/auth/signup",
    {
      schema: {
        body: {
          type: "object",
          required: ["email", "password", "displayName"],
          additionalProperties: false,
          properties: {
            email: { type: "string" }, password: { type: "string" }, displayName: { type: "string" }, inviteCode: { type: "string" },
            // Types only: the service words every rule (checkBirthYear), as for the other fields (run 2, bugs 10-12).
            // (birthYear takes any JSON value: a number or a string of digits; ajv's strict mode refuses a number|string union.)
            birthYear: {}, hadBirthday: {}, acceptTerms: { type: "string" },
          },
        },
      },
    },
    async (req, reply) => {
      const key = `signup|${req.ip}`;
      if (gate.mode === "invite") {
        const g = limiter.hit(key);
        if (!g.allowed) return reply.code(429).header("retry-after", String(g.retryAfterSec)).send({ error: SIGNUP_TOO_FAST });
      }
      try {
        const { user, session, ended } = await signup(db, names, req.body, { ip: req.ip }, gate, work, clocked, req.sessionId);
        if (gate.mode === "invite") limiter.refund(key);
        await endSockets(ended); // decision 11: the session this browser had before is gone
        setSessionCookie(reply, session.id);
        return reply.code(201).send(toMe(user, termsGate, opts.mcpOAuth === true));
      } catch (err) {
        const counted = err instanceof HttpError && (err.message === INVITE_CODE_INVALID || err.status === 409); // M3
        if (gate.mode === "invite" && !counted) limiter.refund(key);
        throw err;
      }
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
          // No bound on email here: it is trimmed first, then measured (review of run 2, finding 12), as sign-up does.
          properties: { email: { type: "string" }, password: { type: "string", maxLength: 1024 } },
        },
      },
    },
    async (req, reply) => {
      const email = normalizeEmail(req.body.email);
      if (email.length > EMAIL_MAX) throw new HttpError(400, EMAIL_LONG); // keeps the limiter's keys bounded
      const key = LoginLimiter.key(req.ip, email);
      // H2 (outside review 2026-12-02): then the per-IP and per-account totals, counted only when ip|email allowed the
      // try; every rule answers the same 429, so none of them says whether the email has an account.
      // Security review B-06 (2026-12-06): the totals are asked first, counting nothing, so a try they refuse never adds
      // an ip|email key (a full limiter would evict someone else's failed-login count for it).
      const totalsFirst = totals.check(req.ip, email);
      const ipEmail = totalsFirst.allowed ? limiter.hit(key) : totalsFirst;
      const gate = ipEmail.allowed ? totals.take(req.ip, email) : ipEmail;
      if (!gate.allowed) {
        return reply
          .code(429)
          .header("retry-after", String(gate.retryAfterSec))
          .send({ error: "Too many login attempts, try again later" });
      }
      // Decision 11: a login that works deletes the session this browser already had (req.sessionId, whoever's it was).
      const { user, session, ended } = await login(db, req.body, { ip: req.ip }, work, clocked, req.sessionId);
      limiter.reset(key);
      totals.refund(req.ip, email); // H2: a login that worked gives its try back to the totals
      await endSockets(ended);
      setSessionCookie(reply, session.id);
      return reply.code(200).send(toMe(user, termsGate, opts.mcpOAuth === true));
    },
  );

  // Decision 11 (2026-12-04): SIGN OUT EVERYWHERE. Every session of the person ends, this one included; their sockets
  // close on every process; this browser's cookie goes. 204. People only (an agent key is the hook's 403).
  app.post("/api/v1/auth/logout-all", { onRequest: requireActor }, async (req, reply) => {
    const ended = await logoutEverywhere(db, req.actor!, { ip: req.ip }, clocked);
    await endSockets(ended);
    clearSessionCookie(reply);
    reply.header("clear-site-data", '"cache"'); // as logout (UPLOADS-SPEC F1d)
    return reply.code(204).send();
  });

  // Decision 11: CHANGE PASSWORD. The current password, then the new one; the person's OTHER sessions end and this one
  // stays. Wrong current passwords count per person (PASSWORD_CHANGE_TRIES in 15 minutes, then 429), reserved before
  // the work and settled after it (M4's pattern: a burst can't run more than PASSWORD_CHANGES_AT_ONCE checks at once).
  // The cheap checks (lengths, the same password twice) come before any argon2 (changePassword).
  app.post<{ Body: { currentPassword: string; newPassword: string } }>(
    "/api/v1/me/password",
    {
      onRequest: requireActor,
      schema: {
        body: {
          type: "object",
          required: ["currentPassword", "newPassword"],
          additionalProperties: false,
          // Types only, and the API's own longest password: every other rule is a worded check (changePassword).
          properties: { currentPassword: { type: "string", maxLength: 1024 }, newPassword: { type: "string" } },
        },
      },
    },
    async (req, reply) => {
      const key = `password|${req.actor!.id}`;
      const g = changeLimiter.reserve(key, PASSWORD_CHANGES_AT_ONCE);
      if (!g.allowed) {
        return reply.code(429).header("retry-after", String(g.retryAfterSec)).send({ error: ACCOUNT_SENTENCES.changeTooFast, retryAfter: g.retryAfterSec });
      }
      let failed = false;
      try {
        const ended = await changePassword(db, req.actor!, req.sessionId!, req.body, { ip: req.ip }, work, clocked);
        await endSockets(ended);
        return reply.code(204).send();
      } catch (err) {
        failed = err instanceof HttpError && err.message === ACCOUNT_SENTENCES.currentWrong;
        throw err;
      } finally {
        changeLimiter.settle(key, failed);
      }
    },
  );

  // Idempotent: 204 with or without a live session; the audit row is written only when a session died.
  app.post("/api/v1/auth/logout", async (req, reply) => {
    if (req.actor && req.sessionId) {
      await logout(db, req.actor, req.sessionId, { ip: req.ip }, clocked);
      // Close the websockets this session opened (live/hub.ts), on every process. Best-effort: the session row is
      // already gone, so a bus failure must not turn the logout into an error.
      try {
        await opts.bus?.publishSessionEnded(req.sessionId);
      } catch {
        /* sockets still end at their next expiry check or on reconnect (401) */
      }
    }
    clearSessionCookie(reply);
    // UPLOADS-SPEC F1d: the browser drops its cached copies of this person's pictures (UNVERIFIED across browsers; with
    // `no-cache` on every file answer a kept copy is re-checked with the session before reuse anyway).
    reply.header("clear-site-data", '"cache"');
    return reply.code(204).send();
  });

  app.get("/api/v1/me", { onRequest: requireActor }, async (req) => toMe(req.user!, termsGate, opts.mcpOAuth === true));

  // The terms gate (2026-12-06): the existing member's one-time box. People only: an agent's key is the hook's 403 (no
  // `agents` flag), and no MCP tool calls acceptTerms, so an agent can never agree for its owner. Answers Me.
  app.post<{ Body: { version: string } }>(
    "/api/v1/me/terms",
    {
      onRequest: requireActor,
      schema: { body: { type: "object", required: ["version"], additionalProperties: false, properties: { version: { type: "string" } } } },
    },
    async (req) => toMe(await acceptTerms(db, req.actor!, req.body.version, { ip: req.ip }, clocked), termsGate, opts.mcpOAuth === true),
  );

  app.patch<{ Body: { displayName?: string; avatar?: unknown; bio?: string | null; profileVisibility?: string; links?: unknown[]; signature?: string | null; friendRequests?: string } }>(
    "/api/v1/me",
    {
      onRequest: requireActor,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            displayName: { type: "string" },
            avatar: { type: ["object", "null"] }, // a sprite or null (a photo is refused, run 3); checked by serializeAvatar
            bio: { type: ["string", "null"] },
            // Profiles (2026-12-02): types only; every rule is worded by the shared validator in the service.
            profileVisibility: { type: "string" },
            links: { type: "array" },
            signature: { type: ["string", "null"] },
            friendRequests: { type: "string" }, // FRIENDS (2026-12-06): worded by the service
          },
        },
      },
    },
    async (req, reply) => {
      // Profiles: a save that touches links, signature or visibility counts against PROFILE_SAVES_PER_HOUR (A5a's shape).
      if (touchesProfileFields(req.body)) {
        const gate = profileSaves.hit(req.actor!.id);
        if (!gate.allowed) {
          return reply.code(429).header("retry-after", String(gate.retryAfterSec))
            .send({ error: "Too many profile changes, try again later", retryAfter: gate.retryAfterSec });
        }
      }
      return onePerPerson(req.actor!.id, async () => {
        // Outside review 2026-12-02, M9 (2026-12-04): every other save (a name, a bio, an avatar) counts against the same
        // PROFILE_SAVES_PER_HOUR once it went through: checked before, counted after, as the avatar's own limit is. Before,
        // renames and bios were never counted, and each one wrote an audit row (a same-value save too) and a rename sent
        // member.updated to every room the person is in. A save refused for its content (400, a taken name) costs none.
        const counted = touchesProfileFields(req.body); // already counted above, before the save
        if (!counted) {
          const gate = profileSaves.peek(req.actor!.id);
          if (!gate.allowed) {
            throw new HttpError(429, "Too many profile changes, try again later", { "retry-after": String(gate.retryAfterSec) }, { retryAfter: gate.retryAfterSec });
          }
        }
        // Run 3, bug 2: avatar changes are counted (real changes only: a same-value save is a no-op) and the 21st in an
        // hour is 429. Checked before the save and counted after it, one save at a time per person (onePerPerson).
        const avatarKey = `avatar|${req.actor!.id}`;
        if (req.body.avatar !== undefined) {
          const gate = avatarLimiter.peek(avatarKey);
          if (!gate.allowed) throw new HttpError(429, AVATAR_TOO_FAST, { "retry-after": String(gate.retryAfterSec) });
        }
        // `before` is the row this save replaced (read under its lock), not req.user: a save that committed after this
        // request's head arrived must count (run 2, bug 6).
        const { before, user } = await updateProfileChange(db, names, req.actor!, req.body, { ip: req.ip }, clocked);
        if (!counted) profileSaves.hit(req.actor!.id); // M9
        if ((before.avatar ?? null) !== (user.avatar ?? null)) avatarLimiter.hit(avatarKey);
        // S7: name/avatar changes go live to every room this person is in (after commit; never fails the PATCH).
        // Phase 2: a rename also re-emits their agents (ownerName changed).
        if (opts.bus && profileChanged(before, user)) {
          await publishMemberUpdated({ db, bus: opts.bus, names, now: clock }, req.actor!, { ownerRenamed: before.displayName !== user.displayName });
        }
        return toMe(user, termsGate, opts.mcpOAuth === true);
      });
    },
  );

  // The first-time tour (FIRST-TIME-TOUR-SPEC T1). People only: an agent key is the hook's 403 (no `agents` flag), and
  // `tours` is in no agent's view. The body is declared as any object with no `properties`, so the edge never closes it
  // (core/edge.ts closeBodySchema) and every refusal is worded by packages/shared checkToursPatch: an empty body, an
  // ending other than done or skipped, and an unknown tour in the edge's own words (`Unknown field: <key>`, as on every
  // write route: core/edge-run3.test.ts); a body that is not an object at all is the edge's. Refusals in order: the
  // hook's 403s, 401, the body's 400s, then 429 (a refused body costs no write). Both answer { tours } as stored now.
  const tooManyTours = (reply: FastifyReply, retryAfterSec: number) =>
    reply.code(429).header("retry-after", String(retryAfterSec)).send({ error: TOUR_SENTENCES.tooFast, retryAfter: retryAfterSec });
  app.patch(
    "/api/v1/me/tours",
    { onRequest: requireActor, schema: { body: { type: "object", additionalProperties: true } } },
    async (req, reply) => {
      const checked = checkToursPatch(req.body);
      if (!checked.ok) throw new HttpError(400, checked.error);
      const gate = tourWrites.hit(req.actor!.id);
      if (!gate.allowed) return tooManyTours(reply, gate.retryAfterSec);
      return { tours: await markTours(db, req.actor!, checked.value, { ip: req.ip }, clocked) };
    },
  );
  app.delete("/api/v1/me/tours", { onRequest: requireActor }, async (req, reply) => {
    const gate = tourWrites.hit(req.actor!.id);
    if (!gate.allowed) return tooManyTours(reply, gate.retryAfterSec);
    return { tours: await resetTours(db, req.actor!, { ip: req.ip }, clocked) };
  });
}

export const accountsPlugin = fp(accounts, { name: "commons-accounts", dependencies: ["@fastify/cookie"] });
