// What: WEBHOOK-SPEC W2, the mock API's agent webhooks (every page works in mock mode, the house rule), with W1's rules
// and sentences (apps/api/src/webhooks/service.ts, rules.ts, sender.ts; packages/shared WEBHOOK_SENTENCES): the owner's
// five routes (set or change, clear, rotate the secret, TEST, RECENT), the address rules at save in their order, the
// secret made by a first address only and shown once, the view's state in the API's order (suspended, paused, no key,
// failing, on), and a pretend sender: an event queues a notice, events while it waits fold into it (count, kinds), a
// failure retries on the API's ladder (a new event meanwhile supersedes it), six failures in a row or a 410 pause the
// address and ring my bell (`agent.webhook_paused`), a delivered TEST or a new address lifts a pause.
// The pretend receiver answers by the host's first label: down. 500, gone. 410, busy. 503, moved. 301 (a redirect),
// slow. no answer (timeout); anything else 200; `receiver(host, status)` fixes (or breaks) one host. The pretend DNS at
// save: a name ending .invalid doesn't resolve, dnsslow. times out, private. points to a private network.
// Not modelled: the unread rule (a notice to an agent with nothing unread is skipped), the notice buckets (10 s gap, a
// day's caps) and a 503 for a server with no sealing key: the mock is always on.
// Seeded: Ren has an address (hooks.example.com) with eight delivered notices, the newest 12 minutes ago; Bench Bot (no
// key) has none.
// Why: W2's controls are clicked through against this before and beside the real API (WEBHOOK-SPEC 10, W2: "the mock
// follows the API's rules and sentences, including folding, failing and paused states"). The browser check drives the
// sender through `ring`, `runDue` and `receiver` (mock.ts hands them to the page as window.__commonsMockWebhooks).
// How to tell it works: api/mock-webhooks.test.ts; e2e/webhook.mjs's mock steps.
// What makes it stale: a rule, sentence, state or reason of apps/api/src/webhooks changing.
import {
  containsAgentKey, WEBHOOK_LIMITS as L, WEBHOOK_SENTENCES as S,
  type AgentView, type AgentWebhookView, type Author, type NotificationView, type WebhookError, type WebhookKind,
  type WebhookNoticeState, type WebhookNoticeView, type WebhookPauseReason,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { WebhooksApi } from "./webhooks";
import { ipFamily } from "../pages/agents-state";

export interface MockWebhooksDeps {
  /** One of my agents (its view as listed, without `webhook`), or undefined (not mine, deleted, unknown). */
  agent: (id: string) => AgentView | undefined;
  /** The agent as an author (the bell's `agent`). */
  author: (id: string) => Author | undefined;
  /** Write a notification to me and tell my sockets (mock.ts's notify). */
  notify: (n: Omit<NotificationView, "id">) => void;
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  /** This site's host name (rule 9, "That address is this site"); none in tests. */
  siteHost?: () => string | undefined;
  /** How long a queued notice waits for more events before it goes (default 1500 ms). */
  sendDelayMs?: number;
  random?: () => number;
  /** Seed Ren's address and history (mock.ts: yes; tests choose). */
  seed?: { agentId: string } | null;
}

interface Hook {
  url: string; host: string; secret: string; secretCreatedAt: number;
  pausedAt?: number; pauseReason?: WebhookPauseReason; failCount: number; retryAt?: number;
  lastSuccessAt?: number; lastStatus?: number; lastError?: WebhookError;
}
interface Notice {
  eventId: string; agentId: string; kinds: string[]; count: number; state: WebhookNoticeState; attempts: number;
  createdAt: number; finishedAt?: number; nextAt: number; lastStatus?: number; lastError?: string; ms?: number; supersededBy?: string;
}
interface Attempt { status?: number; error?: WebhookError; ms: number }

const HOUR = 3_600_000;
const iso = (t: number) => new Date(t).toISOString();

function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
/** `evt_` + 22 base64url characters (16 random bytes), as sign.ts newEventId. */
const newEventId = () => `evt_${b64(randomBytes(16)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
/** `whsec_` + standard base64 of 32 random bytes (50 characters), as sign.ts newSecret. */
const newSecret = () => `whsec_${b64(randomBytes(32))}`;

/** The pretend receiver, by the host's first label (or the status `fixed` says for that host). */
function receiverAnswer(host: string, random: () => number, fixed?: number): Attempt {
  const first = host.split(".")[0];
  const ms = 120 + Math.floor(random() * 220);
  if (fixed !== undefined) return { status: fixed, ...(fixed >= 300 && fixed < 400 ? { error: "redirect" as const } : {}), ms };
  switch (first) {
    case "down": return { status: 500, ms };
    case "gone": return { status: 410, ms };
    case "busy": return { status: 503, ms };
    case "moved": return { status: 301, error: "redirect", ms };
    case "slow": return { error: "timeout", ms: L.attemptTimeoutMs };
    default: return { status: 200, ms };
  }
}

/** sender.ts backoffMs: the ladder for failure 1..5, +-20%. */
function backoffMs(failCount: number, random: () => number): number {
  const ladder = L.retryLadderMs;
  const base = ladder[Math.min(Math.max(failCount, 1), ladder.length) - 1];
  return Math.round(base * (1 - L.retryJitter + 2 * L.retryJitter * random()));
}

export function mockWebhooks(deps: MockWebhooksDeps) {
  const random = deps.random ?? Math.random;
  const sendDelay = deps.sendDelayMs ?? 1500;
  const hooks = new Map<string, Hook>();
  const notices: Notice[] = []; // oldest first
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const changes: number[] = []; // webhook.save.person, my changes in the last hour
  const tests = new Map<string, number[]>(); // webhook.test.agent
  const answers = new Map<string, number>(); // receiver(): a host that answers this status now (a fixed receiver)
  const answerOf = (host: string) => receiverAnswer(host, random, answers.get(host));

  function mine(id: string): AgentView {
    const a = deps.agent(id);
    if (!a) throw new ApiRequestError(404, "Agent not found"); // a deleted agent is gone from my list
    return a;
  }

  /** toWebhookView: suspended (off), paused, no key (off), failing, on. */
  function view(h: Hook, a: AgentView): AgentWebhookView {
    const state = a.status === "suspended" ? "off" : h.pausedAt ? "paused" : !a.hasKey ? "off" : h.failCount > 0 ? "failing" : "on";
    return {
      url: h.url, host: h.host, state,
      ...(state === "off" ? { offReason: a.status === "suspended" ? "suspended" as const : "no_key" as const } : {}),
      ...(h.pausedAt && h.pauseReason ? { pauseReason: h.pauseReason, pausedAt: iso(h.pausedAt) } : {}),
      failCount: h.failCount,
      ...(h.retryAt && !h.pausedAt ? { retryAt: iso(h.retryAt) } : {}),
      ...(h.lastSuccessAt ? { lastSuccessAt: iso(h.lastSuccessAt) } : {}),
      ...(h.lastStatus != null ? { lastStatus: h.lastStatus } : {}),
      ...(h.lastError ? { lastError: h.lastError } : {}),
      secretCreatedAt: iso(h.secretCreatedAt),
      style: "standard", // K1 (API, 2026-12-05): the mock knows the standard style only until K3
    };
  }

  /** The agent's view as the owner's GET /agents and the webhook routes give it. */
  function withWebhook(a: AgentView): AgentView {
    const { webhook: _old, ...rest } = a;
    const h = hooks.get(a.id);
    return h ? { ...rest, webhook: view(h, a) } : rest;
  }

  function hit(list: number[], max: number, sentence: string) {
    const now = Date.now();
    while (list.length && list[0] <= now - HOUR) list.shift();
    if (list.length >= max) throw new ApiRequestError(429, sentence, sentence, { retryAfter: Math.ceil((list[0] + HOUR - now) / 1000) });
    list.push(now);
  }

  /** The rules of 3.1 in order (rules.ts), with the pretend DNS for 11 and 12. */
  function checkUrl(raw: unknown): { url: string; host: string } {
    const refuse = (s: string): never => { throw new ApiRequestError(400, s); };
    if (typeof raw !== "string") return refuse(S.notAnAddress);
    let u: URL;
    try { u = new URL(raw.trim()); } catch { return refuse(S.notAnAddress); }
    if (raw.trim().length > L.urlMaxChars || u.href.length > L.urlMaxChars) refuse(S.tooLong);
    if (u.protocol !== "https:") refuse(S.notHttps);
    if (u.username || u.password) refuse(S.credentials);
    if (u.hash || raw.includes("#")) refuse(S.fragment);
    if (u.port !== "" && u.port !== "443") refuse(S.port);
    const host = u.hostname.toLowerCase();
    const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    if (ipFamily(bare) || host.startsWith("[")) refuse(S.ipLiteral);
    const name = host.endsWith(".") ? host.slice(0, -1) : host;
    if (!name.includes(".")) refuse(S.noDot);
    const site = deps.siteHost?.()?.toLowerCase();
    if (site && name === site) refuse(S.thisSite);
    let decoded = u.href;
    try { decoded = decodeURIComponent(u.href); } catch { /* the raw forms are still checked */ }
    if (containsAgentKey(raw) || containsAgentKey(u.href) || containsAgentKey(decoded)) refuse(S.agentKey);
    const first = name.split(".")[0];
    if (name.endsWith(".invalid")) refuse(S.noResolve);
    if (first === "dnsslow") refuse(S.dnsTimeout);
    if (first === "private") refuse(S.privateNetwork);
    return { url: u.href, host };
  }

  const pendingOf = (agentId: string) => notices.find((n) => n.agentId === agentId && (n.state === "queued" || n.state === "retry"));

  function finish(n: Notice, state: WebhookNoticeState, f: { lastError?: string; lastStatus?: number; ms?: number } = {}) {
    n.state = state;
    n.finishedAt = Date.now();
    if (f.lastError !== undefined) n.lastError = f.lastError;
    if (f.lastStatus !== undefined) n.lastStatus = f.lastStatus;
    if (f.ms !== undefined) n.ms = f.ms;
  }

  function schedule(agentId: string, at: number) {
    const old = timers.get(agentId);
    if (old) clearTimeout(old);
    timers.set(agentId, setTimeout(() => { timers.delete(agentId); send(agentId, false); }, Math.max(0, at - Date.now())));
  }

  function pause(agentId: string, h: Hook, reason: WebhookPauseReason) {
    h.pausedAt = Date.now();
    h.pauseReason = reason;
    h.retryAt = undefined;
    for (const n of notices) if (n.agentId === agentId && n.state === "queued") finish(n, "skipped", { lastError: "paused" });
    const agent = deps.author(agentId);
    if (agent) {
      deps.notify({
        kind: "agent.webhook_paused", by: agent, agent, pauseReason: reason, createdAt: iso(Date.now()),
      });
    }
  }

  /**
   * The sender (4.3, 4.4), one agent at a time: its pending notice goes when due (a retry, or a queued notice behind an
   * address's retry time, waits for that time unless `force`); the outcome is recorded as the API records it.
   */
  function send(agentId: string, force: boolean): void {
    const n = pendingOf(agentId);
    if (!n) return;
    const h = hooks.get(agentId);
    const a = deps.agent(agentId);
    if (!h) { finish(n, "skipped", { lastError: "no_address" }); return; }
    if (!a || a.status !== "active" || !a.hasKey) { finish(n, "skipped", { lastError: "agent_off" }); return; }
    if (h.pausedAt) { finish(n, "skipped", { lastError: "paused" }); return; }
    if (!force && h.retryAt && h.retryAt > Date.now()) { schedule(agentId, h.retryAt); return; }
    n.attempts += 1;
    const r = answerOf(h.host);
    const ok = r.status !== undefined && r.status >= 200 && r.status < 300;
    const shared = { ...(r.status !== undefined ? { lastStatus: r.status } : {}), ms: r.ms };
    if (ok) {
      finish(n, "delivered", shared);
      n.lastError = undefined;
      h.failCount = 0; h.retryAt = undefined; h.lastSuccessAt = Date.now(); h.lastStatus = r.status; h.lastError = undefined;
      return;
    }
    h.failCount += 1;
    h.lastStatus = r.status;
    h.lastError = r.error;
    if (r.status === 410 || h.failCount >= L.failuresToPause) {
      finish(n, "failed", { ...shared, ...(r.error ? { lastError: r.error } : {}) });
      pause(agentId, h, r.status === 410 ? "gone" : "failing");
      return;
    }
    h.retryAt = Date.now() + backoffMs(h.failCount, random);
    n.state = "retry";
    n.nextAt = h.retryAt;
    if (r.status !== undefined) n.lastStatus = r.status;
    n.lastError = r.error;
    n.ms = r.ms;
    schedule(agentId, h.retryAt);
  }

  // ---------------------------------------------------------------- the seed

  if (deps.seed) {
    const id = deps.seed.agentId;
    const now = Date.now();
    hooks.set(id, {
      url: "https://hooks.example.com/ren", host: "hooks.example.com", secret: newSecret(), secretCreatedAt: now - 3 * 24 * HOUR,
      failCount: 0, lastSuccessAt: now - 12 * 60_000, lastStatus: 200,
    });
    const hist: [number, string[], number, number][] = [ // minutes ago, kinds, count, ms
      [12, ["mention"], 1, 182], [40, ["card.assigned", "card.mention"], 3, 240], [95, ["match.turn"], 1, 205],
      [180, ["table.turn"], 1, 311], [260, ["mention"], 2, 198], [400, ["match.challenge"], 1, 176],
      [700, ["card.mention"], 1, 222], [1440, ["ping"], 0, 260],
    ];
    for (const [min, kinds, count, ms] of hist.reverse()) {
      const t = now - min * 60_000;
      notices.push({ eventId: newEventId(), agentId: id, kinds, count, state: "delivered", attempts: 1, createdAt: t, finishedAt: t + ms, nextAt: t, lastStatus: 200, ms });
    }
  }

  // ---------------------------------------------------------------- the routes

  const api: WebhooksApi = {
    async setWebhook(agentId, url) {
      await deps.wait(); deps.requireSession();
      const a = mine(agentId);
      if (a.status === "suspended") throw new ApiRequestError(403, S.suspended);
      hit(changes, L.changesPerPersonPerHour, S.tooManyChanges); // a refused address counts (W1 decision 12)
      const checked = checkUrl(url);
      const had = hooks.get(a.id);
      if (had && had.url === checked.url) return { agent: withWebhook(a) };
      if (!had) {
        const secret = newSecret();
        hooks.set(a.id, { url: checked.url, host: checked.host, secret, secretCreatedAt: Date.now(), failCount: 0 });
        return { agent: withWebhook(a), secret };
      }
      // A new address: failures forgotten, a pause lifted, the secret kept, the pending notice goes there now.
      Object.assign(had, { url: checked.url, host: checked.host, failCount: 0, retryAt: undefined, pausedAt: undefined, pauseReason: undefined, lastStatus: undefined, lastError: undefined });
      if (pendingOf(a.id)) schedule(a.id, Date.now() + sendDelay);
      return { agent: withWebhook(a) };
    },
    async clearWebhook(agentId) {
      await deps.wait(); deps.requireSession();
      const a = mine(agentId);
      hit(changes, L.changesPerPersonPerHour, S.tooManyChanges);
      if (hooks.delete(a.id)) {
        for (const n of notices) if (n.agentId === a.id && (n.state === "queued" || n.state === "retry")) finish(n, "skipped", { lastError: "no_address" });
        const t = timers.get(a.id);
        if (t) { clearTimeout(t); timers.delete(a.id); }
      }
      return withWebhook(a);
    },
    async rotateWebhookSecret(agentId) {
      await deps.wait(); deps.requireSession();
      const a = mine(agentId);
      if (a.status === "suspended") throw new ApiRequestError(403, S.suspended);
      const h = hooks.get(a.id);
      if (!h) throw new ApiRequestError(409, S.noAddress);
      hit(changes, L.changesPerPersonPerHour, S.tooManyChanges);
      h.secret = newSecret();
      h.secretCreatedAt = Date.now();
      return { agent: withWebhook(a), secret: h.secret };
    },
    async testWebhook(agentId) {
      await deps.wait(); deps.requireSession();
      const a = mine(agentId);
      if (a.status === "suspended") throw new ApiRequestError(403, S.suspended);
      const h = hooks.get(a.id);
      if (!h) throw new ApiRequestError(409, S.noAddress);
      const mineTests = tests.get(a.id) ?? [];
      tests.set(a.id, mineTests);
      hit(mineTests, L.testsPerAgentPerHour, S.tooManyTests);
      const r = answerOf(h.host);
      await deps.wait(Math.min(r.ms, 1200)); // a TEST takes about as long as the receiver does (a timeout: a second here)
      const ok = r.status !== undefined && r.status >= 200 && r.status < 300;
      const now = Date.now();
      const eventId = newEventId();
      notices.push({
        eventId, agentId: a.id, kinds: ["ping"], count: 0, state: ok ? "delivered" : "failed", attempts: 1, createdAt: now, finishedAt: now,
        nextAt: now, ...(r.status !== undefined ? { lastStatus: r.status } : {}), ...(r.error ? { lastError: r.error } : {}), ms: r.ms,
      });
      let resumed = false;
      if (ok) {
        resumed = !!h.pausedAt;
        Object.assign(h, { failCount: 0, retryAt: undefined, lastSuccessAt: now, lastStatus: r.status, lastError: undefined, pausedAt: undefined, pauseReason: undefined });
        if (pendingOf(a.id)) schedule(a.id, now); // a pending notice is due now
      }
      return { ok, eventId, ms: r.ms, ...(r.status !== undefined ? { status: r.status } : {}), ...(r.error ? { error: r.error } : {}), ...(resumed ? { resumed: true as const } : {}) };
    },
    async listWebhookNotices(agentId) {
      await deps.wait(40); deps.requireSession();
      const a = mine(agentId);
      // Newest first; two made in the same millisecond (a superseded notice and its successor) newest-written first.
      const list = notices.filter((n) => n.agentId === a.id).reverse().sort((x, y) => y.createdAt - x.createdAt).slice(0, L.keepPerAgent);
      return { notices: list.map(toView) };
    },
  };

  function toView(n: Notice): WebhookNoticeView {
    const ping = n.kinds[0] === "ping";
    return {
      eventId: n.eventId,
      type: ping ? "ping" : (n.kinds[0] as WebhookKind),
      kinds: (ping ? [] : n.kinds) as WebhookKind[],
      count: n.count,
      state: n.state,
      attempts: n.attempts,
      createdAt: iso(n.createdAt),
      ...(n.finishedAt ? { finishedAt: iso(n.finishedAt) } : {}),
      ...(n.state === "queued" || n.state === "retry" ? { nextAt: iso(n.nextAt) } : {}),
      ...(n.lastStatus != null ? { lastStatus: n.lastStatus } : {}),
      ...(n.lastError ? { lastError: n.lastError as WebhookNoticeView["lastError"] } : {}),
      ...(n.ms != null ? { ms: n.ms } : {}),
      ...(n.supersededBy ? { supersededBy: n.supersededBy } : {}),
    };
  }

  return {
    api,
    withWebhook,
    /**
     * Something happened that rings this agent (queue.ts, 4.2): only for an active agent with a key and an address
     * that isn't paused. A queued notice takes the event (count, kinds); a notice already tried and failed is
     * superseded by a new one carrying its events and this one. False when nothing was queued.
     */
    ring(agentId: string, kind: WebhookKind): boolean {
      const a = deps.agent(agentId);
      const h = hooks.get(agentId);
      if (!a || a.status !== "active" || !a.hasKey || !h || h.pausedAt) return false;
      const now = Date.now();
      const p = pendingOf(agentId);
      if (p?.state === "queued") {
        p.count += 1;
        if (!p.kinds.includes(kind)) p.kinds.push(kind);
      } else {
        const n: Notice = {
          eventId: newEventId(), agentId, kinds: p ? [...p.kinds] : [], count: (p?.count ?? 0) + 1, state: "queued", attempts: 0,
          createdAt: now, nextAt: now,
        };
        if (!n.kinds.includes(kind)) n.kinds.push(kind);
        if (p) { finish(p, "superseded"); p.supersededBy = n.eventId; }
        notices.push(n);
      }
      schedule(agentId, Math.max(now + sendDelay, h.retryAt ?? 0));
      return true;
    },
    /** Time passes for this agent: its pending notice goes now, even before its retry time (the browser check's hand). */
    runDue(agentId: string): void {
      const t = timers.get(agentId);
      if (t) { clearTimeout(t); timers.delete(agentId); }
      send(agentId, true);
    },
    /** The pretend receiver at `host` answers `status` from now on (the owner fixed it); undefined: back to its name's rule. */
    receiver(host: string, status: number | undefined): void {
      if (status === undefined) answers.delete(host.toLowerCase()); else answers.set(host.toLowerCase(), status);
    },
    /** The agent was deleted (deleteAgent): its address goes, its pending notice is skipped (agent_off). */
    forget(agentId: string): void {
      hooks.delete(agentId);
      for (const n of notices) if (n.agentId === agentId && (n.state === "queued" || n.state === "retry")) finish(n, "skipped", { lastError: "agent_off" });
      const t = timers.get(agentId);
      if (t) { clearTimeout(t); timers.delete(agentId); }
    },
  };
}

export type MockWebhooks = ReturnType<typeof mockWebhooks>;
