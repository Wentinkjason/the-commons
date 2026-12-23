// The app factory. server.ts listens; tests call buildApp() and inject requests without a port.
// The database is passed in (postgres-js in server.ts, in-memory PGlite in tests) so nothing here opens a socket.
// Without a db, only /health is served (smoke tests, container healthchecks before the DB is reachable).
// Phase 2 A1b: the logger never writes a query string, an Authorization header or a cookie (Fastify logs the whole url
// before any hook runs, so this is the only place to stop it), and TRUST_PROXY names the proxy instead of trusting any
// X-Forwarded-For (agents/auth.ts trustProxyFromEnv). Tests: agents/auth.test.ts.
// Repair (review findings): a path holding an agent key logs as a placeholder, not the path; an unknown route is a
// plain 404 that neither logs nor echoes its URL (Fastify's default logged "Route GET:<raw url> not found" with the
// query); and a URL Fastify can't route (a malformed escape, an over-long parameter) goes through frameworkErrors, which
// runs the key-in-URL check (revoking a live key) and answers without quoting the URL. Fastify answered those itself
// before any hook ran. Stale when Fastify adds another framework error path that echoes the URL.
// Integration with main (2026-12-02): core/edge.ts's installEdge runs first (one error handler, the one 404, the
// NUL/surrogate guard, the strict body validator) and its frameworkErrors answers once the key-in-URL check passes.
// Phase 2 A5a: one AgentLimits per app (ctx.limits), shared by the auth hook (calls) and the services (posts, edits,
// reactions); BuildAppOptions.agentLimits injects one with a test clock (chat/limits.test.ts).
// Phase 2 A5b: admin/routes.ts (suspend), audit/routes.ts (audit and history reads), audit/summaries.ts (the onResponse
// hook counting agent reads, denials and bad secrets into ten-minute rows; BuildAppOptions.auditSummaries for tests).
// Room delete (2026-12-02): rooms/delete.ts's routes and its purge (at start, then daily; BuildAppOptions.roomPurge).
// Phase 2 A4b: chat/wait.ts (GET /messages/wait, BuildAppOptions.waits); app close releases its open waits first.
// Public rooms (2026-12-02): rooms/public.ts's routes and its join limiter (BuildAppOptions.joinLimiter).
// Home page (2026-12-02): live/presence.ts (who is online: the hub's sockets and the waits feed one Presence; GET
// /presence; BuildAppOptions.presence).
// Closed beta gate (2026-12-02): beta/routes.ts (signup mode, reports, the site admin's invites and reports), and the
// sign-up mode handed to accounts (BuildAppOptions.signupMode, default open; siteInviteClock; reportLimiter).
// Phase 3 C0a (2026-12-02): one clock (BuildAppOptions.clock, Ctx.now, core/clock.ts) under every timed default built
// here, and BuildAppOptions.limits (rate-limit numbers by bucket name, core/limits.ts) for the default AgentLimits.
// Phase 3 D1b (2026-12-03): docs over REST (docs/routes.ts), the app's one doc store (docs/store.ts; BuildAppOptions.
// docStore for tests), a timer calling its sweep() every DOC_SWEEP_MS (docSweepMs), app close folding every loaded doc
// (shutdown()), and the hub's "doc." visibility hook (docs/live.ts).
// Files (UPLOADS-SPEC F1a, 2026-12-03): BuildAppOptions.files (absent = files off; buildApp never reads FILES_ENABLED,
// server.ts and dev-server.ts do), the routes (files/routes.ts, registered either way) and the runtime's sentinel and
// disk check at start and every 30 s (files/runtime.ts). F1c part 2: the FileSweeper (files/sweep.ts) beside it.
// Phase 3 D2 (2026-12-03): live co-editing (docs/socket.ts DocLive): the hub's "doc." ops, POST /docs/:id/updates, the
// bus's doc channel, and a timer calling its sweep() every DOC_LIVE_SWEEP_MS (typing's coalesced doc.updated).
// Models (MODEL-DOCS-SPEC CAD1a, 2026-12-03): BuildAppOptions.models (absent = off; buildApp never reads MODELS_ENABLED,
// server.ts and dev-server.ts do), the model routes (models/routes.ts, registered either way: the edge's 404 while off),
// and the switch handed to the docs plugin (a model doc can't be created while off). CAD1c part 2: the models runtime,
// the ModelSweeper (models/sweep.ts) and the hub's "model." visibility hook (models/live.ts).
// Library (SPACES-SPEC L1a, 2026-12-03): library/routes.ts (works, versions, drafts, publish and the owner's decision,
// withdraw and restore, the admin's removal, the member lists, POST /links/resolve), on the doc store for imports;
// BuildAppOptions.libraryReadLimiter for tests.
// Forums (SPACES-SPEC F1, 2026-12-04): forums/routes.ts (categories, threads, posts, follow, report, search, and the
// moderators' /admin/forums routes) on the app's one reports limiter (shared with POST /reports), and one ForumSweeper
// (forums/sweep.ts: the seed categories at start, then the 30-day purge of deleted threads; BuildAppOptions.forumSweepMs).
// Webhooks (WEBHOOK-SPEC W1, 2026-12-04): webhooks/routes.ts (the owner's five routes) and one WebhookSender
// (BuildAppOptions.webhooks; app.webhookSender for tests), started at onReady and closed at preClose (its sends in flight
// cut and recorded first); BuildAppOptions.publicOrigin for the address rule "That address is this site".
// Glossary (2026-12-06, glossary/): glossary/routes.ts (the terms, a term, suggestions, my suggestions, an agent's
// glossary setting, and the editors' /admin/glossary routes), and the starting list's missing slugs at start
// (glossary/seed.ts startGlossarySeed, onReady; BuildAppOptions.glossarySeed false skips it).
// Operations (2026-12-05, ops/): GET /admin/operations (site admins and operators), the operator grant, POST /visits, the
// ring buffer's onResponse hook and the visit counter on presence (BuildAppOptions.operations; app.ops for tests).
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions, type RouteOptions } from "fastify";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import { API_VERSION, JOINS_PER_MINUTE, PROFILE_SAVES_PER_HOUR, REPORTS_PER_HOUR, type SignupMode } from "@commons/shared";
import { betaPlugin } from "./beta/routes.js";
import type { Db } from "./db/index.js";
import { closeAfterUpgradeAnswer, edgeServerOptions, installEdge, type EdgeTimeouts } from "./core/edge.js";
import { accountsPlugin } from "./accounts/routes.js";
import { accountResetPlugin } from "./accounts/reset-routes.js"; // decision 11 (2026-12-04): reset by an admin-made code
import { accountDeletePlugin } from "./accounts/delete.js"; // DELETE MY ACCOUNT (2026-12-06)
import { accountExportPlugin } from "./accounts/export.js"; // DOWNLOAD MY DATA (2026-12-22)
import { PASSWORD_CHANGE_TRIES } from "./accounts/routes.js";
import { InProcessBus, type EventBus } from "./live/bus.js";
import { closeAllSockets, LIVE_PATH, livePlugin, type LiveLimits } from "./live/hub.js";
import { roomsPlugin } from "./rooms/routes.js";
import { roomAboutPlugin } from "./rooms/about.js";
import { chatPlugin } from "./chat/routes.js";
import { dmsPlugin } from "./dms/routes.js";
import { blocksPlugin } from "./blocks/routes.js";
import { friendsPlugin } from "./friends/routes.js";
import { watchFriendPings } from "./friends/online.js";
import { notificationsPlugin } from "./notifications/routes.js";
import { agentsPlugin, newSelfEditLimiter } from "./agents/routes.js";
import { KEY_IN_URL, keysInUrl, newBadKeyLimiter, revokeLeakedKeys, trustProxyFromEnv } from "./agents/auth.js";
import { startNameBackfill, type BackfillTimers, type NameGate } from "./core/names.js";
import type { Ctx } from "./core/common.js";
import { AgentLimits } from "./core/limits.js";
import { adminPlugin } from "./admin/routes.js";
import { honorsPlugin } from "./honors/routes.js";
import { auditPlugin } from "./audit/routes.js";
import { AuditSummaries, auditSummaryPlugin } from "./audit/summaries.js";
import { auditSealPlugin } from "./audit/chain.js";
import { RoomPurge, roomDeletePlugin } from "./rooms/delete.js";
import { MessageWaits, waitPlugin } from "./chat/wait.js";
import { publicRoomsPlugin } from "./rooms/public.js";
import { moderationPlugin } from "./moderation/routes.js";
import { LoginLimiter, type LoginTotals } from "./accounts/rate-limit.js";
import type { PasswordWork } from "./accounts/password.js";
import { Presence, presencePlugin } from "./live/presence.js";
import { peoplePlugin } from "./people/routes.js"; // PEOPLE (2026-12-06)
import { mcpPlugin } from "./mcp/routes.js";
import { discoveryPlugin } from "./discovery/routes.js";
import { OpenRouterPilot, type OpenRouterPilotOptions } from "./openrouter/pilot.js";
import { openRouterPlugin } from "./openrouter/routes.js";
import { startPilotWorker } from "./openrouter/worker.js";
import { profilesPlugin } from "./profiles/routes.js";
import { boardsPlugin } from "./boards/routes.js";
import { cardsPlugin } from "./boards/card-routes.js";
import { registerBoardsLive } from "./boards/live.js";
import { docsPlugin } from "./docs/routes.js";
import { registerDocsLive } from "./docs/live.js";
import { DOC_SWEEP_MS, DocStore } from "./docs/store.js";
import { DOC_LIVE_SWEEP_MS, DocLive, type DocLiveOptions } from "./docs/socket.js";
import { numbersPlugin, type SiteNumbersCache } from "./beta/numbers.js";
import { operationsPlugin, opsHooks, opsParts, type OperationsOptions } from "./ops/routes.js";
import { msClock, realClock, type Clock } from "./core/clock.js";
import { recordRoutes } from "./core/route-table.js";
import { expectedMigrations, notReady, READY_URL } from "./core/ready.js";
import { FilesRuntime, type FilesOptions } from "./files/runtime.js";
import { filesPlugin } from "./files/routes.js";
import { modelsPlugin, type ModelsOptions } from "./models/routes.js";
import { ModelsRuntime } from "./models/runtime.js";
import { ModelSweeper } from "./models/sweep.js";
import { registerModelsLive } from "./models/live.js";
import { tabletopPlugin } from "./tabletop/routes.js";
import { registerTabletopLive } from "./tabletop/live.js"; // TABLETOP-SPEC T2a: the hub's "game." hook (game.state)
import { libraryPlugin } from "./library/routes.js";
import { gamesPlugin } from "./games/routes.js";
import { MATCH_CLOCK_EVERY_MS, MatchClock } from "./games/clock.js";
import { FileSweeper } from "./files/sweep.js";
import { WebhookSender, type WebhookSenderOptions } from "./webhooks/sender.js";
import { webhooksPlugin } from "./webhooks/routes.js";
import { forumsPlugin } from "./forums/routes.js";
import { FORUM_SWEEP_EVERY_MS, ForumSweeper } from "./forums/sweep.js";
import { KEY_EXPIRY_SWEEP_MS, KeyExpirySweeper } from "./agents/key-expiry.js";
import { glossaryPlugin } from "./glossary/routes.js";
import { yourAgentsPlugin } from "./agents/your-agents-routes.js"; // YOUR AGENTS (2026-12-08, Beta card #31)
import { startGlossarySeed } from "./glossary/seed.js";
import { pollsPlugin } from "./polls/routes.js"; // POLLS (2026-12-05)
import { mcpOAuthChallenge, mcpOAuthPlugin, type McpOAuthOptions } from "./oauth/routes.js"; // MCP OAuth (2026-12-17)

export interface BuildAppOptions {
  /** Beta #27: one private owner-opted-in OpenRouter test room. No config means off. */
  openRouterPilot?: OpenRouterPilotOptions;
  db?: Db;
  /** Override for tests; default is 10 tries / 15 min per IP+email. */
  loginLimiter?: LoginLimiter;
  /** Outside review 2026-12-02, H2: login totals per IP (/64) and per account, and the bound on argon2 work at once. */
  loginTotals?: LoginTotals;
  passwordWork?: PasswordWork;
  /**
   * Owner decision 2026-12-04 item 11: CHANGE PASSWORD's wrong-password limiter per person (default 10 / 15 min), the
   * reset's refused-code limiter per address (default 10 / 15 min, accounts/reset-routes.ts), and the sweep of ended
   * sessions and expired reset codes (default hourly and at start; 0: none). Tests that aren't about these limits pass
   * their own, raised (accounts/reset-twins.test.ts).
   */
  passwordChangeLimiter?: LoginLimiter;
  /** DOWNLOAD MY DATA (2026-12-22): files made at once in this process (default DATA_EXPORTS_AT_ONCE, accounts/export.ts). */
  dataExportsAtOnce?: number;
  resetLimiter?: LoginLimiter;
  sessionSweepMs?: number;
  /**
   * Audit chain (2026-12-22, docs/AUDIT-CHAIN-SPEC.md): how often the app seals audit rows (audit/chain.ts; default
   * SEAL_EVERY_MS, ten minutes, the first run one interval after start); 0 never.
   */
  auditSealMs?: number;
  /** The first-time tour (2026-12-05): PATCH and DELETE /me/tours per person (default TOUR_WRITES_PER_HOUR an hour). */
  tourLimiter?: LoginLimiter;
  /**
   * The reverse proxy's address(es) or CIDR(s) whose X-Forwarded-For / -Proto are believed. Default: env TRUST_PROXY
   * (comma-separated). Never `true`: that believes any client's X-Forwarded-For, and every IP rule rests on req.ip.
   */
  trustProxy?: string | string[] | false;
  /** Live-event fan-out. Default: one in-process bus per app (see live/bus.ts for the multi-process plan). */
  bus?: EventBus;
  /**
   * false = no logs; true or options = pino logs, always with the path-only req serializer and the
   * authorization/cookie redaction below added. Default: on, except under tests.
   */
  logger?: boolean | { level?: string; stream?: { write(msg: string): void } };
  /**
   * Phase 2 A1b overrides for tests: bad agent bearers per IP (20 / 15 min), PATCH /agents/me per agent (6 / hour).
   * The self-edit one is shared with MCP set_my_avatar (2026-12-05): one count per agent across both doors.
   */
  badKeyLimiter?: LoginLimiter;
  agentSelfEditLimiter?: LoginLimiter;
  /** The name-key backfill's retry timers; tests fire them by hand (core/name-gate.test.ts). Default: setTimeout. */
  backfillTimers?: BackfillTimers;
  /** Test crew run 2, bug 2: how long a request may take to arrive whole (default 30 s, core/edge.ts). Tests shorten it. */
  timeouts?: EdgeTimeouts;
  /**
   * Phase 2 A5a: agents' rate limits (core/limits.ts). Default: the spec's table on the real clock; tests pass
   * `new AgentLimits({ now })` to drive time by hand.
   */
  agentLimits?: AgentLimits;
  /**
   * Phase 2 A5b: the ten-minute agent summary rows (audit/summaries.ts). Default: the real clock; tests pass
   * `new AuditSummaries({ now })` and call its flush(db) by hand.
   */
  auditSummaries?: AuditSummaries;
  /**
   * Room delete (2026-12-02, rooms/delete.ts): the clock deletes, restores and the 30-day window read, and the purge
   * that runs at start and once a day (app.close() stops it). Tests pass `new RoomPurge({ now, everyMs, onRun })`.
   */
  roomPurge?: RoomPurge;
  /**
   * Phase 2 A4b: the open waits of GET /messages/wait (chat/wait.ts). Default: one per app on the real clock; tests pass
   * `new MessageWaits({ setTimer })` to fire every wait's timeout by hand.
   */
  waits?: MessageWaits;
  /** Public rooms (2026-12-02, rooms/public.ts): joins per person, default JOINS_PER_MINUTE a minute; tests pass a clock. */
  joinLimiter?: LoginLimiter;
  /** Home page (2026-12-02, live/presence.ts): who is online; tests pass `new Presence({ graceMs })` for a short grace. */
  presence?: Presence;
  /**
   * WHO'S ONLINE repair (2026-12-02, live/hub.ts HEARTBEAT_MS): how often the hub pings every socket; one that hasn't
   * answered the previous ping is cut. Default HEARTBEAT_MS; live/heartbeat.test.ts passes a short one.
   */
  heartbeatMs?: number;
  /** Outside review 2026-12-02, H3 (live/hub.ts LIVE_LIMITS): socket caps and people's frame budget; tests shrink them. */
  liveLimits?: Partial<LiveLimits>;
  /**
   * Closed beta gate (2026-12-02, beta/): "open" (the default HERE, so tests keep S1's sign-up) or "invite". buildApp
   * never reads SIGNUP_MODE itself: server.ts defaults it to invite, dev-server.ts to open (beta/config.ts).
   */
  signupMode?: SignupMode;
  /**
   * The terms gate (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md): sign-up needs a birth year (18 or older) and the box;
   * GET /me says termsNeeded until a member agrees to TERMS_VERSION. Default off HERE (tests); server.ts: always on.
   */
  termsGate?: boolean;
  /**
   * Closed beta gate: the clock site invites are minted, expired and revoked on, and reports closed on. Default: the app
   * clock (`clock`). Kept as a narrower override so beta/beta-gate.test.ts moves invite time alone, as it always has.
   */
  siteInviteClock?: () => number;
  /**
   * PHASE3-SPEC C0a: the app's one clock (core/clock.ts), Ctx.now. Default the real time. Every timed part built here
   * reads it unless a test hands that part its own clock: sessions, room and site invites, the hub's session expiry and
   * throttles, the rate limits (agentLimits and every LoginLimiter made here), the audit summaries, the room purge, agent
   * keys' last use, name holds, and every row timestamp a write stores. dev-server.ts passes CLOCK_OFFSET_MS's clock.
   */
  clock?: Clock;
  /**
   * PHASE3-SPEC C0a: rate-limit numbers by bucket name (core/limits.ts registeredBuckets) for the app's default
   * AgentLimits; an unknown name throws. Ignored when `agentLimits` is passed (it has its own).
   */
  limits?: Readonly<Record<string, number>>;
  /** Closed beta gate: "Something wrong?" reports per person, default REPORTS_PER_HOUR an hour. */
  reportLimiter?: LoginLimiter;
  /** Profiles (2026-12-02): PATCH /me saves of links, signature or visibility per person (default 30 an hour). */
  profileLimiter?: LoginLimiter;
  /** Profiles repair (2026-12-02): page reads per caller (default PROFILE_READS_PER_MINUTE, 120 a minute). */
  profileReadLimiter?: LoginLimiter;
  /** Site numbers (2026-12-02, beta/numbers.ts): the 30 s answer cache and its clock; tests pass `new SiteNumbersCache({ now })`. */
  siteNumbers?: SiteNumbersCache;
  /** Test crew run 3, bug 2: avatar changes per person (default 20 an hour, accounts/routes.ts). */
  avatarLimiter?: LoginLimiter;
  /**
   * PHASE3-SPEC D1b: the app's one doc store (docs/store.ts). Default: one on this app's database and clock. Tests pass
   * one to look at what it holds or to lower its numbers.
   */
  docStore?: DocStore;
  /**
   * PHASE3-SPEC D1b: how often the doc store's sweep() runs (default DOC_SWEEP_MS); 0 starts no timer (tests), and then
   * D2's live sweep timer (DOC_LIVE_SWEEP_MS) doesn't start either.
   */
  docSweepMs?: number;
  /**
   * SPACES-SPEC G1 (owner, TG 37034): how often the match clock (games/clock.ts) settles matches whose move clock ran out
   * (default MATCH_CLOCK_EVERY_MS, a minute); 0 starts no timer (tests call app.matchClock.runOnce()).
   */
  matchClockMs?: number;
  /**
   * SPACES-SPEC F1: how often the forum sweeper (forums/sweep.ts) purges threads deleted more than 30 days ago (default
   * once a day, and once at start); 0 starts no timer and runs no purge at start (tests call app.forumSweeper.purgeOnce()).
   * The seed categories are written at start either way.
   */
  forumSweepMs?: number;
  /**
   * Key expiry (2026-12-22): how often the key-expiry notices run (agents/key-expiry.ts; default hourly, and once at
   * start); 0 starts no timer (tests call app.keyExpirySweeper.sweepOnce()).
   */
  keyExpirySweepMs?: number;
  /** Glossary (2026-12-06): write the starting list's missing terms at start (default true; glossary/seed.ts). */
  glossarySeed?: boolean;
  /**
   * UPLOADS-SPEC F1a: files. Absent = off: every file route is the edge's 404 and GET /files/config {enabled: false}.
   * `{store, now?, limits?, disk?}` (files/runtime.ts FilesOptions); tests pass testing/files.ts testFiles().files.
   */
  files?: FilesOptions;
  /**
   * MODEL-DOCS-SPEC CAD1a: models. Absent or `{enabled: false}` = off: every model route is the edge's 404 and D1b's
   * create refuses kind `model`; a model doc already stored still reads as text.
   */
  models?: ModelsOptions;
  /** PHASE3-SPEC D2: live co-editing's limits (docs/socket.ts DOC_LIVE_LIMITS); tests lower some. */
  docLive?: DocLiveOptions;
  /** SPACES-SPEC L1a: the member works lists' reads per caller (default 120 a minute, library/routes.ts). */
  libraryReadLimiter?: LoginLimiter;
  /**
   * WEBHOOK-SPEC W1: the webhook sender's options (webhooks/sender.ts): `sealKey` (WEBHOOK_SEAL_KEY; absent = webhooks
   * off: nothing sent, set/rotate/TEST 503), and for tests only the resolver, dialer, CA, port, timer, jitter and
   * `everyMs: 0` (no timer: tests call app.webhookSender.runOnce()). buildApp never reads the environment for it.
   */
  webhooks?: WebhookSenderOptions;
  /** WEBHOOK-SPEC 3.1 rule 9: this site's address (PUBLIC_ORIGIN; server.ts passes it). A webhook can't point here. */
  publicOrigin?: string;
  /**
   * Operations (2026-12-05, ops/routes.ts): `machine` (the database size switch, the disk path, the backup folder:
   * server.ts and dev-server.ts read OPS_DISK_PATH and BACKUP_STATUS_DIR; buildApp never reads the environment), and for
   * tests the answer cache, the ring buffer, the visit counter and the flush timer (`flushEveryMs: 0`, none).
   */
  operations?: OperationsOptions;
  /**
   * MCP OAuth (2026-12-17, oauth/routes.ts): absent = off (the default): no OAuth route exists and /mcp answers exactly as
   * before. Present = on: the metadata, registration, authorize, token and consent routes, the owner's list and REVOKE,
   * and /mcp takes an OAuth access token as a bearer. server.ts and dev-server.ts pass it when MCP_OAUTH=on.
   */
  mcpOAuth?: McpOAuthOptions;
}

/** Review of run 2, finding 8: an Upgrade to anything but a websocket (h2c) on an HTTP route. */
export const UPGRADE_UNSUPPORTED = "This server doesn't switch protocols here; send the request without an Upgrade header";

export const PATH_WITHHELD = "[path withheld: it held an agent key]";

/** What the request log shows in place of a room invite code (withholdInviteCode). */
export const INVITE_CODE_WITHHELD = "[code]";
const INVITE_CODE_IN_PATH = /(\/invites\/)[^/]+/;

/**
 * A path as logged, with a room invite code taken out. What: the segment after `/invites/` (GET /invites/:code, POST
 * /invites/:code/accept and /decline, POST /rooms/:id/invites/:code/revoke, and any mistyped path under /invites/) reads
 * INVITE_CODE_WITHHELD; /api/v1/admin/invites/:id (a site invite's id, not a secret) and the room's list are left alone.
 * Why: a room code lets its holder into a private room, and it travels in the path, so it was in the request log in
 * clear on every preview and accept (beta checklist item 7). Old links keep working: the route is unchanged, only its log
 * line. How to tell it works: rooms/invite-secrecy.test.ts. What makes it stale: a route with a code in its path that
 * isn't under /invites/.
 */
export function withholdInviteCode(path: string): string {
  return path.startsWith("/api/v1/admin/") ? path : path.replace(INVITE_CODE_IN_PATH, `$1${INVITE_CODE_WITHHELD}`);
}

/**
 * The request as logged: the path without its query string (a key or any other secret there never reaches a log), a
 * placeholder instead of a path that holds a key, and a room invite code withheld (withholdInviteCode).
 */
export function logReq(req: FastifyRequest) {
  const path = (req.url ?? "").split("?")[0];
  return {
    method: req.method,
    url: keysInUrl(path).length ? PATH_WITHHELD : withholdInviteCode(path),
    host: req.host,
    remoteAddress: req.ip,
    remotePort: req.socket?.remotePort,
  };
}

/** Header values no log line may carry, wherever an object with headers is logged. */
export const LOG_REDACT = [
  "headers.authorization", "headers.cookie", "*.headers.authorization", "*.headers.cookie",
  'headers["x-api-key"]', '*.headers["x-api-key"]', // the agent key's second header, /mcp only (2026-12-02)
];

function loggerOptions(opt: BuildAppOptions["logger"]) {
  const on = opt ?? (process.env.NODE_ENV !== "test" && !process.env.VITEST);
  if (on === false) return false;
  return { ...(on === true ? {} : on), serializers: { req: logReq }, redact: { paths: LOG_REDACT, censor: "[redacted]" } };
}

type FrameworkErrors = NonNullable<FastifyServerOptions["frameworkErrors"]>;

/**
 * A URL the router refused before any hook (FST_ERR_BAD_URL, FST_ERR_MAX_PARAM_LENGTH, ...). The key-in-URL rule still
 * holds here (400, a live key revoked), and nothing quotes the URL back. Every other answer is core/edge.ts's (badly
 * encoded 400, over-long segment 404, all { error }): integration with main (2026-12-02) keeps one mapping, edge's.
 */
function frameworkErrorsFor(db: Db | undefined, edge: FrameworkErrors, bus: EventBus, badKeys: LoginLimiter, now: Clock): FrameworkErrors {
  const guarded = async (err: FastifyError, req: FastifyRequest, reply: FastifyReply) => {
    closeAfterUpgradeAnswer(req.raw, reply.raw); // no hooks run on this path (review of run 2, finding 3)
    try {
      const leaked = keysInUrl(req.raw.url ?? "");
      if (leaked.length) {
        // A4a: the bus closes that key's sockets. H7 (outside review 2026-12-02): the auth hook's bad-key limiter bounds
        // the lookup here too, so a malformed URL is no way around it.
        if (db) await revokeLeakedKeys(db, leaked, req.ip, bus, badKeys, { now });
        return reply.code(400).send({ error: KEY_IN_URL });
      }
    } catch (e) {
      req.log.error({ err: e }, "framework error handler failed");
      return reply.code(500).send({ error: "Internal error" });
    }
    return edge(err, req, reply);
  };
  return guarded as unknown as FrameworkErrors; // Fastify leaves the option's request/reply types generic
}

/**
 * Test crew run 2, bug 9: @fastify/websocket wraps every route registered after it and completes the handshake (101)
 * before it checks for a wsHandler, so GET /api/v1/invites/:code (public, no session, any Origin), /me, /rooms ... all
 * upgraded and then closed with no status, after a 30 s close timeout for a client that never answered. Only the hub's
 * path (LIVE_PATH, live/hub.ts: its own Origin check and requireActor) may upgrade. Every other route gets, as its first
 * route-level onRequest hook (ahead of requireActor), a check that answers an upgrade 404 { error } and closes.
 * Stale when: a second websocket route is added (allow it here) or the hub moves.
 */
function refuseUpgradesOffTheHub(app: FastifyInstance) {
  const refuse = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.ws || (req.raw as { upgrade?: boolean }).upgrade === true) {
      // Review of run 2, finding 8: only a websocket upgrade is "no websocket here" (404). Any other protocol (h2c from
      // `curl --http2` or Java's HttpClient) can't be served as plain HTTP either, because Node already handed the
      // socket to the websocket plugin, so the answer says that, not that a route which exists isn't found.
      const offered = String(req.headers.upgrade ?? "").toLowerCase().split(",").map((p) => p.trim());
      if (!offered.includes("websocket")) return reply.code(400).header("connection", "close").send({ error: UPGRADE_UNSUPPORTED });
      return reply.code(404).header("connection", "close").send({ error: "Not found" });
    }
  };
  app.addHook("onRoute", (route: RouteOptions) => {
    if (route.url === LIVE_PATH) return;
    const own = route.onRequest ? (Array.isArray(route.onRequest) ? route.onRequest : [route.onRequest]) : [];
    route.onRequest = [refuse as never, ...own];
  });
}

export function buildApp(opts: BuildAppOptions = {}) {
  const edge = edgeServerOptions(opts.timeouts);
  // Made before the server so the router's own error path can tell the hub about a leaked key (A4a).
  const bus = opts.bus ?? new InProcessBus();
  // C0a: one clock for the app; every default below is built on it (a part a test hands in keeps its own).
  const now = opts.clock ?? realClock;
  // H7 (outside review 2026-12-02): one bad-key limiter per app, shared by the router's error path and the auth hook
  // (on the app clock since the Phase 3 merge).
  const badKeys = opts.badKeyLimiter ?? newBadKeyLimiter(msClock(now));
  const app = Fastify({
    logger: loggerOptions(opts.logger),
    trustProxy: opts.trustProxy ?? trustProxyFromEnv(process.env.TRUST_PROXY),
    ...edge,
    frameworkErrors: frameworkErrorsFor(opts.db, edge.frameworkErrors!, bus, badKeys, now),
  });
  // PHASE3-SPEC C0b: every route registered from here on is recorded (core/route-table.ts appRoutes), so the route
  // table's test can compare what the app serves with ROUTE_TABLE.
  recordRoutes(app);
  // First, so every route below (health included) gets the one error handler, the 404 and the text guard.
  installEdge(app);
  refuseUpgradesOffTheHub(app);

  app.get("/api/v1/health", async () => ({ ok: true, version: API_VERSION }));
  // Outside review 2026-12-02, M18: /health is "the process is up" and never reads the database (bug 7). /ready is what
  // the compose healthcheck and restore.sh wait on: the database answers, every migration is applied, the name gate is
  // open (core/ready.ts). 503 + Retry-After with a fixed sentence otherwise.
  let readyNames: NameGate | undefined;
  const migrationsWanted = expectedMigrations();
  app.get(READY_URL, async (_req, reply) => {
    const why = await notReady(opts.db, readyNames, migrationsWanted);
    if (why) return reply.code(503).header("retry-after", "5").send({ ok: false, version: API_VERSION, error: why });
    return { ok: true, version: API_VERSION };
  });
  // The 404 (no log line, no echo of the URL) is installEdge's, set once above.
  // d-20261202-205615: robots.txt, llms.txt, sitemap.xml, /.well-known/api-catalog, /.well-known/ai-catalog.json and
  // /mcp/server-card (discovery/routes.ts). No database: they answer while the rest is still starting. Any other
  // /.well-known/ path is that 404 (Caddy sends the whole prefix here, so the web app's page never answers it).
  app.register(discoveryPlugin, { publicOrigin: opts.publicOrigin, signupMode: opts.signupMode ?? "open" });

  if (opts.db) {
    // `names` is closed until the name-key backfill below succeeds once (core/names.ts NameGate, read by claimName).
    const names: NameGate = { ready: false };
    readyNames = names;
    // A4a: the one bus (also the framework-error path's, for a key leaked in a URL); A5a: the one limiter.
    const ms = msClock(now);
    const limits = opts.agentLimits ?? new AgentLimits({ now: ms, overrides: opts.limits });
    // UPLOADS-SPEC F1a: files. F1d (2026-12-03): made here, before ctx, so postMessage, editMessage and deleteMessage see
    // whether files are on (ctx.files); started and stopped further down beside the sweeper.
    const filesRuntime = opts.files ? new FilesRuntime(opts.files, now) : undefined;
    const openRouterPilot = opts.openRouterPilot ? new OpenRouterPilot(opts.openRouterPilot, opts.publicOrigin, now) : undefined;
    const ctx: Ctx = { db: opts.db, bus, names, limits, now, files: filesRuntime ?? null };
    app.register(cookie);
    // Outside review 2026-12-02, M22: a stop asks every socket to close (1001) and cuts it after a second
    // (live/hub.ts closeAllSockets), instead of the plugin's default that let a sleeping client hold the stop 30 s.
    app.register(websocket, {
      options: { maxPayload: 64 * 1024 },
      preClose: async function (this: FastifyInstance) { await closeAllSockets(this.websocketServer); },
    });
    const signupMode = opts.signupMode ?? "open";
    const inviteClock = opts.siteInviteClock ?? ms;
    // Profiles: ONE limiter for a person's profile saves, PATCH /me and their agents' signatures on PATCH /agents/:id
    // alike (repair 2026-12-02, review "privacy-and-links", finding 5). On the app clock (Phase 3 merge).
    const profileSaves = opts.profileLimiter ?? new LoginLimiter(PROFILE_SAVES_PER_HOUR, 60 * 60 * 1000, ms);
    // DOWNLOAD MY DATA (2026-12-22): ONE limiter for wrong current passwords, CHANGE PASSWORD's and the export's alike, so
    // the two routes give a stolen session one budget of guesses, not two.
    const passwordChecks = opts.passwordChangeLimiter ?? new LoginLimiter(PASSWORD_CHANGE_TRIES, 15 * 60 * 1000, ms);
    app.register(accountsPlugin, {
      db: opts.db, names: ctx.names, limiter: opts.loginLimiter, bus: ctx.bus, badKeyLimiter: badKeys,
      agentLimits: ctx.limits, // A5a: the hook counts every agent call
      profileLimiter: profileSaves, // Profiles (2026-12-02)
      signupMode, now: inviteClock, // closed beta gate: invite-only sign-up when asked
      loginTotals: opts.loginTotals, passwordWork: opts.passwordWork, // H2 (outside review 2026-12-02)
      avatarLimiter: opts.avatarLimiter, // test crew run 3, bug 2
      clock: now, // C0a: sessions, the limiters made there, row times
      // Decision 11 (2026-12-04): CHANGE PASSWORD's limiter and the sweep of ended sessions and reset codes.
      passwordChangeLimiter: passwordChecks, sessionSweepMs: opts.sessionSweepMs,
      tourLimiter: opts.tourLimiter, // the first-time tour (2026-12-05): PATCH and DELETE /me/tours
      termsGate: opts.termsGate, // the terms gate (2026-12-06): age and the box at sign-up, the one-time box after
      mcpOAuth: opts.mcpOAuth !== undefined, // MCP OAuth (2026-12-17): access tokens on /mcp; the open OAuth endpoints
    });
    // Decision 11: a site admin's reset code for a person, and the reset with it (accounts/reset-routes.ts).
    app.register(accountResetPlugin, { ctx, limiter: opts.resetLimiter, work: opts.passwordWork });
    // DELETE MY ACCOUNT (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md section 2): POST /me/delete, people only.
    app.register(accountDeletePlugin, { ctx, onDeleted: (ownerId) => openRouterPilot?.disconnect(ownerId) });
    // DOWNLOAD MY DATA (2026-12-22): POST /me/export {password}, people only; the person's data as one JSON file.
    app.register(accountExportPlugin, { ctx, passwordLimiter: passwordChecks, work: opts.passwordWork, atOnce: opts.dataExportsAtOnce });
    // Closed beta gate: GET /auth/signup-mode, POST /reports, and the site admin's invites and reports. SPACES-SPEC F1:
    // the one reports limiter is shared with POST /forums/posts/:id/report (a person's reports are counted together).
    const reportLimiter = opts.reportLimiter ?? new LoginLimiter(REPORTS_PER_HOUR, 60 * 60 * 1000, ms);
    app.register(betaPlugin, { ctx, signupMode, now: inviteClock, reportLimiter, termsGate: opts.termsGate });
    // Phase 2 A4b: the open waits of GET /messages/wait and MCP wait_for_messages, one registry per app on the app's clock.
    // Made here, before the rooms routes: PRESENCE-TURNS (2026-12-05) reads it for an agent's `presence` in a room's
    // member list (rooms/routes.ts, agents/presence.ts). Its routes are registered below (waitPlugin).
    const waits = opts.waits ?? new MessageWaits({ now: ms });
    app.register(roomsPlugin, { ...ctx, listening: waits });
    app.register(roomAboutPlugin, ctx); // start here (2026-12-04): the description and welcome, and the welcome's "seen"
    const roomPurge = opts.roomPurge ?? new RoomPurge({ now });
    app.register(roomDeletePlugin, { ctx, purge: roomPurge }); // room delete, restore and the deleted list
    // Public rooms: the list, join without a code, the owner's switch (one in-memory join limiter per app).
    app.register(publicRoomsPlugin, { ctx, joinLimiter: opts.joinLimiter ?? new LoginLimiter(JOINS_PER_MINUTE, 60_000, ms) });
    // MOD-CONTROLS-SPEC (2026-12-04): mute, suspend and ban, the lists, lift and return (moderation/routes.ts).
    app.register(moderationPlugin, ctx);
    app.register(chatPlugin, ctx);
    // Phase 2 A4b: GET /messages/wait and its one registry (made above); app close answers every open wait first
    // (preClose, before the server waits for in-flight requests), so a stop isn't held up 25 s.
    // Home page: one Presence per app. An agent with an open wait is online (as with a socket); closed before the
    // waits end, so app close announces nobody offline.
    const presence = opts.presence ?? new Presence();
    const offWaits = waits.watch((agentId) => presence.setWaiting(`agent:${agentId}`, waits.open(agentId) > 0));
    app.addHook("preClose", async () => { offWaits(); presence.close(); });
    app.register(waitPlugin, { ctx, waits });
    app.addHook("preClose", async () => waits.endAll());
    app.register(dmsPlugin, ctx); // S4 fills it; decision 8 (2026-12-04): DM requests
    app.register(blocksPlugin, ctx); // decision 7 (2026-12-04): the personal block
    // FRIENDS (2026-12-06, friends/routes.ts): ask, accept, the list, an agent's switch and its owner's approvals; and the
    // agents' "a friend came online" ping on this one Presence (friends/online.ts).
    app.register(friendsPlugin, { ctx, presence });
    const offPings = watchFriendPings(ctx, presence);
    app.addHook("preClose", async () => { offPings(); });
    app.register(peoplePlugin, { ctx, presence }); // PEOPLE (2026-12-06): the directory and INVITE TO A ROOM (people/routes.ts)
    app.register(notificationsPlugin, ctx); // S5 fills it
    // An agent's own changes (its picture, its signature): ONE limiter for PATCH /agents/me and MCP set_my_avatar
    // (2026-12-05), so the six an hour are the agent's whichever door it takes.
    const agentSelfEdits = opts.agentSelfEditLimiter ?? newSelfEditLimiter(ms);
    app.register(agentsPlugin, { ...ctx, selfEditLimiter: agentSelfEdits, profileLimiter: profileSaves }); // Phase 2 A1a, A1b
    app.register(openRouterPlugin, { ctx, pilot: openRouterPilot });
    if (openRouterPilot) {
      const offPilotWorker = startPilotWorker(ctx, openRouterPilot);
      app.addHook("preClose", async () => { offPilotWorker(); openRouterPilot.destroy(); });
    }
    app.register(profilesPlugin, { ...ctx, readLimiter: opts.profileReadLimiter }); // Profiles (2026-12-02): a person's and an agent's page
    // A4a meets A5b: one AuditSummaries for the onResponse hook and the hub (an upgrade that opens is counted there).
    const summaries = opts.auditSummaries ?? new AuditSummaries({ now: ms });
    // PHASE3-SPEC B2a: boards and columns (REST), and what an agent's socket hears of them (the hub's "board." hook).
    app.register(boardsPlugin, ctx);
    // PHASE3-SPEC B3a: cards (REST; agents with `work` write here). The hub's "card." hook is registerBoardsLive's too.
    app.register(cardsPlugin, ctx);
    // PHASE3-SPEC D1b: docs (REST), on the app's one doc store. Its sweep runs on a timer (the store only folds and drops
    // docs nobody used for a minute); app close folds every loaded doc before the database goes.
    const docStore = opts.docStore ?? new DocStore({ db: opts.db, now });
    // D2: live co-editing on the same store; its ops join the hub below (onHub), its REST update route the docs plugin.
    const docLive = new DocLive(ctx, docStore, opts.docLive);
    app.decorate("docLive", docLive); // tests reach its sweep() and counters (docs/socket.test.ts)
    app.register(docsPlugin, { ctx, store: docStore, live: docLive, models: opts.models?.enabled === true });
    // MODEL-DOCS-SPEC CAD1a: the model routes, always registered (the edge's 404 while models are off). CAD1c part 2:
    // with models on, one ModelsRuntime here (the plugin's and the sweeper's) and the ModelSweeper (models/sweep.ts:
    // expired uploads, deleted models' bytes after 30 days), every minute on the app clock (0 in tests: runOnce).
    const modelsOn = opts.models?.enabled === true;
    const modelsRuntime = modelsOn ? (opts.models!.runtime ?? new ModelsRuntime(opts.models!.runtimeOptions)) : undefined;
    app.register(modelsPlugin, { ctx, models: modelsOn ? { ...opts.models!, runtime: modelsRuntime } : opts.models });
    const modelSweeper = modelsRuntime ? new ModelSweeper(ctx, modelsRuntime) : undefined;
    app.decorate("modelSweeper", modelSweeper ?? null);
    if (modelSweeper) {
      app.addHook("onReady", async () => modelSweeper.start(app.log));
      app.addHook("onClose", async () => modelSweeper.stop());
    }
    // TABLETOP-SPEC T1a: dice the server rolls, POST /rooms/:id/rolls (tabletop/routes.ts; MCP roll_dice calls the same).
    app.register(tabletopPlugin, ctx);
    // POLLS (2026-12-05): a room's polls, the votes and the close (polls/routes.ts; MCP list_polls, read_poll and
    // vote_poll call the same services).
    app.register(pollsPlugin, ctx);
    // SPACES-SPEC L1a: the Library's works, lists and the link resolver (library/routes.ts), on the app's doc store for
    // IMPORT FROM A DOC.
    app.register(libraryPlugin, { ctx, store: docStore, memberReadLimiter: opts.libraryReadLimiter });
    // SPACES-SPEC G1: GAMES' matches and an agent's games setting (games/routes.ts; the MCP games tools call the same),
    // and the move clock's sweeper (games/clock.ts: at start, then every minute; matchClockMs 0 = no timer).
    app.register(gamesPlugin, ctx);
    const matchClock = new MatchClock(ctx, opts.matchClockMs ?? MATCH_CLOCK_EVERY_MS);
    app.decorate("matchClock", matchClock);
    app.addHook("onReady", async () => matchClock.start(app.log));
    app.addHook("onClose", async () => matchClock.stop());
    // SPACES-SPEC F1: the forums (forums/routes.ts) and their sweeper (the seed categories, then the daily purge).
    app.register(forumsPlugin, { ctx, reportLimiter, publicOrigin: opts.publicOrigin });
    const forumSweeper = new ForumSweeper(ctx, opts.forumSweepMs ?? FORUM_SWEEP_EVERY_MS);
    app.decorate("forumSweeper", forumSweeper);
    app.addHook("onReady", async () => forumSweeper.start(app.log));
    app.addHook("onClose", async () => forumSweeper.stop());
    // Key expiry (2026-12-22): the owner's one bell notice a week before an agent key's owner-set end (agents/key-expiry.ts).
    const keyExpirySweeper = new KeyExpirySweeper(ctx, opts.keyExpirySweepMs ?? KEY_EXPIRY_SWEEP_MS);
    app.decorate("keyExpirySweeper", keyExpirySweeper);
    app.addHook("onReady", async () => keyExpirySweeper.start(app.log));
    app.addHook("onClose", async () => keyExpirySweeper.stop());
    // Glossary (2026-12-06): the routes, and the starting list's missing slugs at start (never an update: glossary/seed.ts).
    app.register(glossaryPlugin, ctx);
    // YOUR AGENTS (2026-12-08, Beta card #31): an agent's permissions in one view, and its owner's PICTURES switch.
    app.register(yourAgentsPlugin, ctx);
    if (opts.glossarySeed !== false) app.addHook("onReady", async () => startGlossarySeed(ctx, app.log));
    const sweepMs = opts.docSweepMs ?? DOC_SWEEP_MS;
    let docSweep: ReturnType<typeof setInterval> | undefined;
    let liveSweep: ReturnType<typeof setInterval> | undefined;
    app.addHook("onReady", async () => {
      if (sweepMs > 0) {
        docSweep = setInterval(() => void docStore.sweep().catch((err) => app.log.error({ err }, "doc sweep failed")), sweepMs);
        docSweep.unref?.();
        liveSweep = setInterval(() => void docLive.sweep().catch((err) => app.log.error({ err }, "doc live sweep failed")), DOC_LIVE_SWEEP_MS);
        liveSweep.unref?.();
      }
    });
    app.addHook("onClose", async () => {
      clearInterval(docSweep);
      clearInterval(liveSweep);
      docLive.close();
      await docStore.shutdown();
    });
    app.register(livePlugin, {
      ...ctx, summaries, presence, heartbeatMs: opts.heartbeatMs, liveLimits: opts.liveLimits,
      onHub: [registerBoardsLive, registerDocsLive, registerModelsLive, registerTabletopLive, (hub) => docLive.attach(hub)],
    });
    // UPLOADS-SPEC F1a: the file routes, always registered; with files on, the sentinel and the disk are read at start
    // (never failing startup) and every 30 s. (filesRuntime is made above, beside ctx.)
    app.decorate("filesRuntime", filesRuntime ?? null); // F1c: tests read its in-flight counters (files/gates.test.ts)
    // F1c part 2: the FileSweeper (files/sweep.ts), after the first sentinel check (it skips every run while files are
    // unavailable); every 5 minutes (limits.sweepEveryMs; 0 in tests, which call runOnce), and now at disk level 2.
    const fileSweeper = filesRuntime ? new FileSweeper(filesRuntime) : undefined;
    app.decorate("fileSweeper", fileSweeper ?? null);
    app.register(filesPlugin, { ctx, runtime: filesRuntime });
    if (filesRuntime && fileSweeper) {
      app.addHook("onReady", async () => {
        await filesRuntime.start(opts.db!, app.log);
        await fileSweeper.start(opts.db!, app.log);
      });
      app.addHook("onClose", async () => {
        await fileSweeper.stop();
        await filesRuntime.stop();
      });
    }
    // WEBHOOK-SPEC W1: one sender per app (claims, sends, records, sweeps; webhooks/sender.ts) and the owner's five routes.
    // Started at onReady; a stop cuts its sends in flight and records them (back to retry) before the database goes.
    const webhookSender = new WebhookSender(ctx, opts.webhooks);
    app.decorate("webhookSender", webhookSender);
    app.register(webhooksPlugin, { ctx, sender: webhookSender, publicOrigin: opts.publicOrigin });
    app.addHook("onReady", async () => webhookSender.start(app.log));
    app.addHook("preClose", async () => webhookSender.close());
    app.register(mcpPlugin, { ctx, waits, summaries, store: docStore, publicOrigin: opts.publicOrigin, models: modelsOn, selfEditLimiter: agentSelfEdits, modelsRuntime, presence }); // Phase 2 A6: POST /mcp (mcp/routes.ts), the same services, waits and summaries; L3: the doc store for create_work's fromDoc; F3: the site's origin for a forum reply's links (as forumsPlugin's); D4b: the doc tools on the same store, models on or off as the docs plugin; 2026-12-05: add_model_build on the models plugin's one runtime
    if (opts.mcpOAuth) {
      // MCP OAuth (2026-12-17): the routes, and /mcp's 401 naming the protected resource metadata (oauth/routes.ts).
      app.register(mcpOAuthChallenge, { publicOrigin: opts.publicOrigin });
      app.register(mcpOAuthPlugin, { ctx, publicOrigin: opts.publicOrigin, oauth: opts.mcpOAuth });
    }
    app.register(presencePlugin, { ctx, presence }); // Home page: GET /presence (people only)
    app.register(numbersPlugin, { ctx, presence, cache: opts.siteNumbers }); // Site numbers: GET /admin/numbers (site admins)
    // Operations (2026-12-05, ops/): GET /admin/operations (site admins and operators), the operator grant, POST /visits;
    // the ring buffer's onResponse hook and the visit counter on presence (opsHooks, on every route).
    const ops = opsParts(ctx, presence, opts.operations);
    app.decorate("ops", ops); // tests read the ring and the visit counter
    app.register(opsHooks, { ctx, presence, parts: ops, flushEveryMs: opts.operations?.flushEveryMs });
    app.register(operationsPlugin, { ctx, presence, parts: ops, machine: opts.operations?.machine });
    // Phase 2 A5b: site-admin suspend, the audit and history reads, and the summary hook (every agent response counted).
    app.register(adminPlugin, ctx);
    app.register(honorsPlugin, ctx); // Honors (2026-12-05, honors/routes.ts): the founding badge and one-of-a-kind titles
    app.register(auditPlugin, ctx);
    app.register(auditSummaryPlugin, { db: opts.db, summaries });
    // Audit chain (2026-12-22): seals audit rows every ten minutes, never past a summary window still held in memory.
    app.register(auditSealPlugin, { db: opts.db, clock: now, summaries, everyMs: opts.auditSealMs });
    app.addHook("onClose", async () => ctx.bus.close());
    // Phase 2 A1a: every person and live agent gets a name_keys row (ensureNameKeys; a no-op once filled), first
    // attempt in onReady. Integration with main (2026-12-02): /health must answer while the database doesn't
    // (core/edge.test.ts bug 7), so a failed backfill no longer fails startup: it is logged and retried (1 s doubling
    // to 30 s) until it succeeds or the app closes. Until it has succeeded once, ctx.names stays closed and every name
    // claim (signup, PATCH /me with a new name, POST /agents, an agent rename) is 503 STARTING_UP with Retry-After: 5,
    // so a legacy person's not-yet-keyed name can't be taken in the gap; every other route works
    // (core/name-gate.test.ts).
    const db = opts.db;
    let backfill: ReturnType<typeof startNameBackfill> | undefined;
    app.addHook("onReady", async () => {
      backfill = startNameBackfill(db, names, app.log, opts.backfillTimers);
      await backfill.first;
    });
    app.addHook("onClose", async () => backfill?.stop());
    // Room delete: purge rooms deleted more than 30 days ago at start (logged, never failing startup) and once a day.
    app.addHook("onReady", async () => roomPurge.start(db, app.log));
    app.addHook("onClose", async () => roomPurge.stop());
  }

  return app;
}
