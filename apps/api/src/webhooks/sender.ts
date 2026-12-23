// What: WebhookSender (WEBHOOK-SPEC 4.3-4.6), one per app (app.ts): it claims due notices, posts each once (send.ts),
// records the outcome, retries on the ladder, pauses an address after six failures in a row or a 410, aborts a send in
// flight when its agent or address stops, puts back a notice a crash left `sending`, and keeps the results short.
// Why: notices are written in their event's transaction (queue.ts) but never sent from it: a slow receiver must hold no
// row lock and no request, and a restart must lose nothing (the table is the queue).
// How:
//   - Wakes: a notification.created on an agent's member channel (after its commit, as chat/wait.ts hears it) and every
//     WEBHOOK_LIMITS.sweepMs; `everyMs: 0` (tests) starts neither and tests call runOnce(). agent.access (suspend, key,
//     delete) always reaches stop(), timer or not.
//   - Claim (one short transaction): up to 8 agents whose pending notice is due, address not paused and past retry_at,
//     with nothing of theirs `sending`, address rows FOR UPDATE SKIP LOCKED (a second process skips them). Per agent: off
//     (suspended, deleted, no key or one past its owner-set end) is `skipped agent_off`; nothing unread of a kind that rings is `skipped
//     nothing_unread` (it read them already); over a bucket (limits.ts) the notice's next_at moves to when it allows;
//     else `sending`, attempts + 1.
//   - Send (no transaction): the stop conditions read again, the secret unsealed, the body signed with this attempt's
//     time, one pinned attempt. At most 8 in flight here, one per agent.
//   - Record (a second transaction, the address row FOR UPDATE): 4.4's outcomes, below in record().
//   - TEST (5.2) is attempt() for the owner's route: one synchronous ping, recorded by webhooks/service.ts.
// Logs (6.3): one warn line per failed attempt and per pause, {agentId, eventId, host, attempt, status?, error, ms};
// a delivery at debug. Never the URL (its path or query may hold the receiver's own token), the secret, the signature,
// the body, or anything the receiver answered.
// K1 (2026-12-05, WAKE-WHERE-IT-LIVES 5.1 and 5.3; WEBHOOK-SPEC 11): an address's style decides the request
// (requestFor: the standard signed notice; a Claude routine's `{"text"}` with its token; the signed notice plus the
// owner's header) and, for a routine, what its answer means: a 200 keeps its session link on the notice, 401 pauses
// (`token`), 404 pauses (`gone`), 400 is a failure with its reason, 429 and 5xx the ladder, and NO ANSWER (a timeout, or
// the connection cut after the request went) is `uncertain`: final, never sent again, since a second fire would start a
// second session. The two new styles also wait at claim for the owner's wake gap (from `last_wake_at`) and for the awake
// rule (no ring while the agent's key was used in the last 3 minutes); the notice keeps folding meanwhile. A `stripe`
// address waits for the wake gap only (review 21 WH04, 2026-12-08: the awake rule doesn't hold it).
// Review 21 WH01 (2026-12-08, outside review 21): the address as claimed (URL, style, sealed secret, header) is read
// again just before the POST; any change since the claim (a rotate, a new header or token) is `moved`: nothing is sent
// with the old credential, the notice goes again with the address as it is, nothing counted.
// Review 21 WH02 (2026-12-08, outside review 21): an outcome lands on the address only if it is still the one claimed
// (same check); one the owner replaced meanwhile is never counted, retried on or paused by the old one's answer.
// How to tell it works: webhooks/delivery.test.ts, webhooks/state.test.ts, webhooks/ssrf.test.ts, webhooks/routine.test.ts.
// What makes it stale: a second API process (claims are safe with SKIP LOCKED; the wake-up needs PostgresNotifyBus's
// member channel, the 5 s sweep works without it; buckets count per process), a new outcome in 4.4, a fourth style.
import { and, asc, eq, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import {
  WEBHOOK_KINDS, WEBHOOK_LIMITS, type Actor, type WebhookError, type WebhookKind, type WebhookPauseReason, type WebhookStyle,
} from "@commons/shared";
import { agentWebhookNotices, agentWebhooks, agents, notifications } from "../db/schema.js";
import { audit, type Ctx, type Tx } from "../core/common.js";
import { nowOf, stamp } from "../core/clock.js";
import { keyLiveSql } from "../agents/keys.js"; // key expiry (2026-12-22): a key past its end is no key (agent_off)
import { limitKey, RateLimitError } from "../core/limits.js";
import { addressMembers } from "../notifications/write.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import { attempt as realAttempt, boundedResolver, realDial, realTimer, systemResolve, type AttemptOptions, type AttemptResult, type Dialer, type Resolver, type SetTimer } from "./send.js";
import { noticeBody, noticeHeaders, stripeHeaders } from "./sign.js";
import { unseal } from "./seal.js";
import { mergeKinds } from "./queue.js";
import { badRequestReason, routineBody, routineHeaders, routineText, sessionUrlOf } from "./routine.js";
import { headerNameProblem, headerValueProblem } from "./styles.js";
import { WEBHOOK_NOTICE_AGENT, WEBHOOK_NOTICE_AGENT_DAY, WEBHOOK_NOTICE_OWNER_DAY } from "./limits.js";
import "./notices.js"; // registers the agent.webhook_paused view

export interface WebhookSenderOptions {
  /** The 32-byte sealing key (WEBHOOK_SEAL_KEY). Absent: webhooks are off (nothing is sent; set, rotate and TEST 503). */
  sealKey?: Buffer;
  /** Tests only: the resolver (default dns.lookup, all answers). */
  resolve?: Resolver;
  /** Tests only: the connection (default send.ts realDial). */
  dial?: Dialer;
  /** Tests only: a CA to trust instead of the system's. */
  ca?: string | string[];
  /** Tests only: the TCP port dialed instead of the URL's (default: the URL's, 443, 8443 or 10000). */
  port?: number;
  /** The DNS and attempt deadlines (default setTimeout); tests fire them by hand. */
  setTimer?: SetTimer;
  /** How often to look for due notices, ms (default WEBHOOK_LIMITS.sweepMs). 0: no timer and no wake-ups (tests). */
  everyMs?: number;
  /** The ladder's jitter, in [0, 1) (default Math.random). */
  random?: () => number;
  /** Tests only (state.test.ts): replaces the HTTP attempt. */
  attempt?: (o: AttemptOptions) => Promise<AttemptResult>;
}

/** What the sender's log needs (Fastify's logger fits). */
export interface SenderLog { warn: (o: object, msg: string) => void; debug: (o: object, msg: string) => void; error: (o: object, msg: string) => void }
const QUIET: SenderLog = { warn: () => {}, debug: () => {}, error: () => {} };

/** Why a send in flight was cut, or why a notice stopped before its POST. */
export type StopReason = "agent_off" | "no_address" | "paused" | "moved" | "shutdown";

interface Claim {
  agentId: string;
  ownerId: string;
  noticeId: string;
  eventId: string;
  kinds: WebhookKind[];
  count: number;
  firstAt: Date;
  url: string;
  host: string;
  sealed: string;
  attempts: number;
  style: WebhookStyle;
  headerName: string | null;
  headerSealed: string | null;
}

/** The address as a claim saw it (review 21): any of these changed since is a different address. */
type ClaimedAddress = Pick<Claim, "url" | "style" | "sealed" | "headerName" | "headerSealed">;
/** True when the row (agent_webhooks) is still the address `c` was claimed against: same URL, style and credentials. */
const sameAddress = (c: ClaimedAddress, w: { url: string | null; style: string | null; secretSealed: string | null; headerName: string | null; headerValueSealed: string | null }): boolean =>
  w.url === c.url && w.style === c.style && w.secretSealed === c.sealed && w.headerName === c.headerName && w.headerValueSealed === c.headerSealed;

interface InFlight { controller: AbortController; url: string; why?: StopReason; done: Promise<void> }

// ---------------------------------------------------------------- K1: the request by style, and the wake gap

/** What requestFor needs of an address. */
export interface StyledAddress { agentId: string; style: WebhookStyle; sealed: string; headerName: string | null; headerSealed: string | null }
/** What requestFor needs of a notice (a TEST's ping: `ping` true, no kinds, count 0). */
export interface NoticeFields { ping: boolean; eventId: string; kinds: WebhookKind[]; count: number; firstAt: Date }

/**
 * The request for one attempt, by the address's style (K1): `standard`, section 2's signed notice; `header`, the same plus
 * the owner's header; `claude_routine`, `{"text": ...}` and its four headers (routine.ts), the answer's body kept for its
 * session link. `{error: "secret"}` when a sealed value doesn't open: never sent unsigned or without its token.
 * `{error: "bad_header"}` (review #5) when the stored header breaks the save rules (styles.ts headerNameProblem and
 * headerValueProblem: a name the server writes, in any case, or a value that isn't one clean line), however it got into
 * the row: nothing is sent, so the owner's header can never replace the signature, Host or a length.
 */
export function requestFor(sealKey: Buffer, a: StyledAddress, n: NoticeFields, unixSeconds: number):
  { body: string; headers: Record<string, string>; keepBody: boolean } | { error: "secret" | "bad_header" } {
  try {
    if (a.style === "claude_routine") {
      const token = unseal(sealKey, a.agentId, a.headerSealed ?? "");
      const body = routineBody(routineText({ ping: n.ping, kinds: n.kinds, count: n.count, firstAt: n.firstAt.toISOString(), eventId: n.eventId }));
      return { body, headers: routineHeaders(token, body), keepBody: true };
    }
    const secret = unseal(sealKey, a.agentId, a.sealed);
    const body = noticeBody({
      type: n.ping ? "ping" : n.kinds[0], timestamp: n.firstAt.toISOString(), eventId: n.eventId, agentId: a.agentId,
      kinds: n.ping ? [] : n.kinds, count: n.ping ? 0 : n.count,
    });
    // Ticket d-20261206-113454: a Stripe-style address gets Commons-Signature instead of the Standard Webhooks pair.
    if (a.style === "stripe") return { body, headers: stripeHeaders(secret, n.eventId, unixSeconds, body), keepBody: false };
    const headers = noticeHeaders(secret, n.eventId, unixSeconds, body);
    if (a.style === "header") {
      const value = unseal(sealKey, a.agentId, a.headerSealed ?? "");
      if (!a.headerName || headerNameProblem(a.headerName) || headerValueProblem(value)) return { error: "bad_header" };
      return { body, headers: { ...headers, [a.headerName]: value }, keepBody: false };
    }
    return { body, headers, keepBody: false };
  } catch {
    return { error: "secret" }; // fail closed
  }
}

/**
 * K1's wait for a `claude_routine` or `header` address (5.3), as ms since the epoch, or undefined when it may ring now:
 * the owner's wake gap after the last ring that may have woken the agent, and the awake rule (its key used within the
 * last WEBHOOK_LIMITS.awakeSec: it is reading anyway). The `standard` style never calls this (its 10 s bucket stands).
 * Review #5 (Juno): a wake counts as a key use. A woken session doesn't use its key until it has started, and one that
 * finds nothing may never call in, so without this a 120 s gap could start a second session beside one still booting.
 * So the wait after a wake is the longer of the gap and the awake window: a gap under awakeSec (120..179) acts as 180.
 */
export function wakeHold(nowMs: number, o: { gapSec: number; lastWakeAt: Date | null; keyLastUsedAt: Date | null }): number | undefined {
  let until = 0;
  if (o.lastWakeAt) until = Math.max(until, o.lastWakeAt.getTime() + Math.max(o.gapSec, WEBHOOK_LIMITS.awakeSec) * 1000);
  if (o.keyLastUsedAt) until = Math.max(until, o.keyLastUsedAt.getTime() + WEBHOOK_LIMITS.awakeSec * 1000);
  return until > nowMs ? until : undefined;
}

/**
 * K1: a Claude routine's fire with no answer after the request may have gone (a timeout at any point, or the connection
 * cut once the request was on a checked socket): it may have started a session, so it is `uncertain`, never retried.
 */
export const routineUncertain = (r: AttemptResult): boolean => r.status === undefined && (r.error === "timeout" || !!r.wrote);

// ---------------------------------------------------------------- 4.4's numbers, pure (state.test.ts)

/** The wait after failure `failCount` (1..5): the ladder, +-20% at random (`random` in [0, 1)). */
export function backoffMs(failCount: number, random: () => number = Math.random): number {
  const ladder = WEBHOOK_LIMITS.retryLadderMs;
  const base = ladder[Math.min(Math.max(failCount, 1), ladder.length) - 1];
  return Math.round(base * (1 - WEBHOOK_LIMITS.retryJitter + 2 * WEBHOOK_LIMITS.retryJitter * random()));
}

/** A Retry-After value (seconds, or an HTTP date) as milliseconds from `nowMs`; undefined when unreadable. Capped. */
export function retryAfterMs(value: string | undefined, nowMs: number): number | undefined {
  if (!value) return undefined;
  const v = value.trim();
  let ms: number | undefined;
  if (/^\d+$/.test(v)) ms = Number(v) * 1000;
  else {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) ms = Math.max(0, t - nowMs);
  }
  return ms === undefined ? undefined : Math.min(ms, WEBHOOK_LIMITS.retryAfterMaxMs);
}

/** When the next try may go after failure `failCount`: the ladder, or a 429/503's Retry-After when later, at most 6 h. */
export function nextRetryAt(nowMs: number, failCount: number, status: number | undefined, retryAfter: string | undefined, random?: () => number): number {
  let wait = backoffMs(failCount, random);
  if (status === 429 || status === 503) {
    const asked = retryAfterMs(retryAfter, nowMs);
    if (asked !== undefined) wait = Math.max(wait, asked);
  }
  return nowMs + Math.min(wait, WEBHOOK_LIMITS.retryAfterMaxMs);
}

/** The reason an attempt with no 2xx records: a 3xx is `redirect`; any other status says it by itself. */
export function failureOf(r: AttemptResult): WebhookError | undefined {
  if (r.status !== undefined) return r.status >= 300 && r.status < 400 ? "redirect" : undefined;
  return r.error === "aborted" ? undefined : r.error;
}

export class WebhookSender {
  readonly on: boolean;
  private readonly resolve: Resolver;
  /** The resolver sends and TESTs use: `resolve`, at most inFlightPerProcess lookups really outstanding (WH03). */
  private readonly sendResolve: Resolver;
  private readonly dial: Dialer;
  private readonly setTimer: SetTimer;
  private readonly everyMs: number;
  private readonly random: () => number;
  private readonly attemptFn: (o: AttemptOptions) => Promise<AttemptResult>;
  private readonly inFlight = new Map<string, InFlight>();
  private log: SenderLog = QUIET;
  private timer: ReturnType<typeof setInterval> | undefined;
  private offMembers: (() => void) | undefined;
  private offAccess: (() => void) | undefined;
  private claiming: Promise<unknown> = Promise.resolve();
  private wakeQueued = false;
  private passing = false; // WH05: a woken pass is claiming
  private passAgain = false; // WH05: woken meanwhile: one more pass after it
  private closed = false;
  private lastRetention = -Infinity;

  constructor(private readonly ctx: Ctx, private readonly opts: WebhookSenderOptions = {}) {
    this.on = !!opts.sealKey && opts.sealKey.length === 32;
    this.resolve = opts.resolve ?? systemResolve;
    this.dial = opts.dial ?? realDial;
    this.setTimer = opts.setTimer ?? realTimer;
    this.everyMs = opts.everyMs ?? WEBHOOK_LIMITS.sweepMs;
    this.random = opts.random ?? Math.random;
    this.attemptFn = opts.attempt ?? realAttempt;
    this.sendResolve = boundedResolver(this.resolve, WEBHOOK_LIMITS.inFlightPerProcess); // WH03 (review 21)
  }

  /** The sealing key (service.ts seals and unseals with it); undefined while webhooks are off. */
  get sealKey(): Buffer | undefined {
    return this.on ? this.opts.sealKey : undefined;
  }

  /** onReady: hear agent.access always; with a timer, also new notifications and the sweep; put back stale sends. */
  async start(log?: SenderLog): Promise<void> {
    if (log) this.log = log;
    this.offAccess = this.ctx.bus.subscribeAgentAccess(({ agentId }) => void this.stop(agentId).catch(() => undefined));
    if (!this.on) return;
    if (this.everyMs > 0) {
      this.offMembers = this.ctx.bus.subscribeMembers((key, ev) => {
        if (key.startsWith("agent:") && ev.event === "notification.created") this.wake();
      });
      this.timer = setInterval(() => this.wake(), this.everyMs);
      this.timer.unref?.();
      this.wake();
    } else {
      await this.reclaimStale().catch((err) => this.log.error({ err }, "webhook sender: reclaim failed"));
    }
  }

  /** preClose: no new claims; every send in flight is cut and recorded (back to `retry`, not counted) before the db goes. */
  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    this.offMembers?.();
    this.offAccess?.();
    // Review B-14 (2026-12-06): the claim under way first (a pass past its closed check starts nothing once it sees
    // `closed`), then every send in flight, again until none is left.
    await this.claiming.catch(() => undefined);
    for (let all = [...this.inFlight.values()]; all.length; all = [...this.inFlight.values()]) {
      for (const f of all) {
        f.why = "shutdown";
        f.controller.abort();
      }
      await Promise.allSettled(all.map((f) => f.done));
    }
  }

  /** One pass now: put back stale sends, keep the results short (hourly), claim what is due, send it, record it. */
  async runOnce(): Promise<void> {
    if (!this.on || this.closed) return;
    const started = await this.pass();
    await Promise.allSettled(started);
  }

  /** True while a send to this agent is in flight in this process. */
  sending(agentId: string): boolean {
    return this.inFlight.has(agentId.toLowerCase());
  }

  /**
   * 4.6: the agent's address was cleared or changed, or the agent suspended, deleted or left without a key. A send in
   * flight to it is aborted when a stop holds now (or the address moved); the record says why.
   */
  async stop(agentId: string): Promise<void> {
    const f = this.inFlight.get(agentId.toLowerCase());
    if (!f) return;
    const why = await this.stopReason(this.ctx.db, agentId.toLowerCase(), f.url);
    if (why && this.inFlight.get(agentId.toLowerCase()) === f) {
      f.why = why;
      f.controller.abort();
    }
  }

  /** One attempt with this sender's seams (TEST uses it: webhooks/service.ts). */
  attempt(o: Pick<AttemptOptions, "url" | "body" | "headers" | "signal" | "keepBody">): Promise<AttemptResult> {
    return this.attemptFn({
      ...o, resolve: this.sendResolve, dial: this.dial, setTimer: this.setTimer, now: () => nowOf(this.ctx).getTime(),
      ca: this.opts.ca, port: this.opts.port,
    });
  }

  /** Something may be due now (a TEST lifted a pause): look soon. A no-op without the timer (tests call runOnce). */
  poke(): void {
    if (this.everyMs > 0) this.wake();
  }

  /** 6.3's line for a TEST (failed: warn; delivered: debug). Ids, the host and numbers only. */
  logTest(o: { agentId: string; eventId: string; host: string; ok: boolean; status?: number; error?: string; ms: number; uncertain?: boolean }): void {
    const line = { agentId: o.agentId, eventId: o.eventId, host: o.host, attempt: 1, ...(o.status !== undefined ? { status: o.status } : {}), error: o.error ?? null, ms: o.ms };
    if (o.ok) this.log.debug(line, "webhook test delivered");
    else if (o.uncertain) this.log.warn(line, "webhook test uncertain");
    else this.log.warn(line, "webhook test failed");
  }

  /** The resolver and timer the save rules use (rules.ts), so a test's fake DNS answers both. */
  get seams(): { resolve: Resolver; setTimer: SetTimer } {
    return { resolve: this.resolve, setTimer: this.setTimer };
  }

  // ---------------------------------------------------------------- internals

  /**
   * Review 21 WH05 (2026-12-08, outside review 21): one woken pass at a time, and at most one more pending. A wake while
   * a pass is still claiming (a slow database) only marks `passAgain`, so wakes can't stack passes on `claiming`.
   */
  private wake(): void {
    if (this.closed || !this.on) return;
    if (this.passing) {
      this.passAgain = true;
      return;
    }
    if (this.wakeQueued) return;
    this.wakeQueued = true;
    setImmediate(() => {
      this.wakeQueued = false;
      if (this.closed) return;
      if (this.passing) {
        this.passAgain = true;
        return;
      }
      this.passing = true;
      this.pass()
        .catch((err) => this.log.error({ err }, "webhook sender: pass failed"))
        .finally(() => {
          this.passing = false;
          if (this.passAgain) {
            this.passAgain = false;
            this.wake();
          }
        });
    });
  }

  /** Claims are made one pass at a time in this process; sends then run on their own. Returns the sends started. */
  private pass(): Promise<Promise<void>[]> {
    const run = this.claiming.then(async () => {
      await this.reclaimStale();
      await this.retention();
      if (this.closed) return [];
      const claims = await this.claim();
      // Review B-14: closed while claiming: send nothing. The claimed rows stay `sending` and the stale sweep puts them
      // back (4.5), so they go at the next start with the same ids (at-least-once, as after a crash).
      if (this.closed) return [];
      return claims.map((c) => this.send(c));
    });
    this.claiming = run.catch(() => undefined);
    return run;
  }

  /** 4.5: a notice `sending` for more than 60 s (a crash between its POST and its record) goes back to `retry`, due now. */
  private async reclaimStale(): Promise<void> {
    const cut = new Date(nowOf(this.ctx).getTime() - WEBHOOK_LIMITS.staleSendingMs);
    const mine = [...this.inFlight.keys()];
    await this.ctx.db.transaction(async (tx) => {
      const stale = await tx
        .select({ agentId: agentWebhookNotices.agentId, id: agentWebhookNotices.id })
        .from(agentWebhookNotices)
        .where(and(
          eq(agentWebhookNotices.state, "sending"), lte(agentWebhookNotices.claimedAt, cut),
          ...(mine.length ? [notInArray(agentWebhookNotices.agentId, mine)] : []),
        ));
      if (!stale.length) return;
      // The writers' order: the address row first (skipped when another transaction holds it: next pass).
      const ids = [...new Set(stale.map((s) => s.agentId))].sort();
      const held = await tx.select({ agentId: agentWebhooks.agentId, style: agentWebhooks.style }).from(agentWebhooks)
        .where(inArray(agentWebhooks.agentId, ids)).orderBy(asc(agentWebhooks.agentId))
        .for("update", { of: agentWebhooks, skipLocked: true });
      const heldStyle = new Map(held.map((h) => [h.agentId, h.style]));
      for (const s of stale) {
        if (!heldStyle.has(s.agentId)) {
          // No address any more: nothing will send it; it ends here.
          const [addr] = await tx.select({ agentId: agentWebhooks.agentId }).from(agentWebhooks).where(eq(agentWebhooks.agentId, s.agentId));
          if (!addr) await this.finish(tx, s.id, "skipped", { lastError: "no_address" });
          continue;
        }
        // K1: a routine's fire may have gone before the crash; a second would start a second session. It ends here.
        if (heldStyle.get(s.agentId) === "claude_routine") {
          await this.finish(tx, s.id, "uncertain", {});
          continue;
        }
        await this.backToRetry(tx, s.id, s.agentId, { clearRetryAt: true });
      }
    });
  }

  /** Hourly: finished notices past each agent's newest 20, and any finished more than 7 days ago, are deleted. */
  private async retention(): Promise<void> {
    const now = nowOf(this.ctx).getTime();
    if (now - this.lastRetention < 60 * 60_000) return;
    this.lastRetention = now;
    const cut = new Date(now - WEBHOOK_LIMITS.keepDays * 24 * 60 * 60_000).toISOString();
    await this.ctx.db.execute(sql`
      delete from agent_webhook_notices
      where state in ('delivered', 'failed', 'skipped', 'superseded', 'uncertain')
        and (finished_at < ${cut}::timestamptz or id in (
          select id from (
            select id, row_number() over (partition by agent_id order by created_at desc, id desc) as n
            from agent_webhook_notices where state in ('delivered', 'failed', 'skipped', 'superseded', 'uncertain')
          ) ranked where ranked.n > ${WEBHOOK_LIMITS.keepPerAgent}
        ))`);
  }

  /** 4.3 step 1. */
  private async claim(): Promise<Claim[]> {
    const room = WEBHOOK_LIMITS.inFlightPerProcess - this.inFlight.size;
    if (room <= 0) return [];
    const now = nowOf(this.ctx);
    const mine = [...this.inFlight.keys()];
    return this.ctx.db.transaction(async (tx) => {
      const due = await tx
        .select({
          agentId: agentWebhooks.agentId, url: agentWebhooks.url, host: agentWebhooks.host, sealed: agentWebhooks.secretSealed,
          style: agentWebhooks.style, headerName: agentWebhooks.headerName, headerSealed: agentWebhooks.headerValueSealed,
          gapSec: agentWebhooks.gapSec, lastWakeAt: agentWebhooks.lastWakeAt, keyLastUsedAt: agents.keyLastUsedAt,
          notice: agentWebhookNotices, status: agents.status, hasKey: keyLiveSql(now.getTime()), ownerId: agents.ownerUserId,
        })
        .from(agentWebhooks)
        .innerJoin(agentWebhookNotices, and(
          eq(agentWebhookNotices.agentId, agentWebhooks.agentId), inArray(agentWebhookNotices.state, ["queued", "retry"]),
        ))
        .innerJoin(agents, eq(agents.id, agentWebhooks.agentId))
        .where(and(
          lte(agentWebhookNotices.nextAt, now),
          isNull(agentWebhooks.pausedAt),
          or(isNull(agentWebhooks.retryAt), lte(agentWebhooks.retryAt, now)),
          sql`not exists (select 1 from agent_webhook_notices s where s.agent_id = ${agentWebhooks.agentId} and s.state = 'sending')`,
          ...(mine.length ? [notInArray(agentWebhooks.agentId, mine)] : []),
        ))
        .orderBy(asc(agentWebhookNotices.nextAt), asc(agentWebhooks.agentId))
        .limit(room)
        .for("update", { of: agentWebhooks, skipLocked: true });
      const out: Claim[] = [];
      for (const d of due) {
        const n = d.notice;
        if (d.status !== "active" || !d.hasKey) {
          await this.finish(tx, n.id, "skipped", { lastError: "agent_off" });
          continue;
        }
        // The unread rule: it read them already (a wait, or by hand), so there is nothing to wake it for.
        const [unread] = await tx.select({ id: notifications.id }).from(notifications)
          .where(and(eq(notifications.agentId, d.agentId), isNull(notifications.readAt), inArray(notifications.kind, [...WEBHOOK_KINDS])))
          .limit(1);
        if (!unread) {
          await this.finish(tx, n.id, "skipped", { lastError: "nothing_unread" });
          continue;
        }
        // K1 (5.3): a routine or header address waits for the owner's wake gap and while the agent is awake; the notice
        // keeps folding (no attempt counted) and goes once both have passed, if something is still unread then.
        // Review 21 WH04 (2026-12-08): a `stripe` address keeps the owner's wake gap but not the awake rule: a signed
        // machine endpoint decides for itself what a ring means, and the awake hold slides while the agent stays active
        // (one ring sat about 8 minutes on 12/7). The gap (with its 180 s floor after a wake) still caps how often it rings.
        if (d.style !== "standard") {
          const keyLastUsedAt = d.style === "stripe" ? null : d.keyLastUsedAt;
          const hold = wakeHold(now.getTime(), { gapSec: d.gapSec, lastWakeAt: d.lastWakeAt, keyLastUsedAt });
          if (hold !== undefined) {
            await tx.update(agentWebhookNotices).set({ nextAt: new Date(hold) }).where(eq(agentWebhookNotices.id, n.id));
            continue;
          }
        }
        try {
          this.ctx.limits.take([
            { bucket: WEBHOOK_NOTICE_AGENT, key: limitKey({ agent: d.agentId }) },
            { bucket: WEBHOOK_NOTICE_AGENT_DAY, key: limitKey({ agent: d.agentId }) },
            { bucket: WEBHOOK_NOTICE_OWNER_DAY, key: limitKey({ owner: d.ownerId }) },
          ]);
        } catch (err) {
          if (!(err instanceof RateLimitError)) throw err;
          // Over a bucket: it waits (no attempt counted) and new events keep joining it.
          await tx.update(agentWebhookNotices)
            .set({ nextAt: new Date(now.getTime() + err.retryAfter * 1000) })
            .where(eq(agentWebhookNotices.id, n.id));
          continue;
        }
        await tx.update(agentWebhookNotices)
          .set({ state: "sending", attempts: sql`${agentWebhookNotices.attempts} + 1`, claimedAt: stamp(this.ctx) })
          .where(eq(agentWebhookNotices.id, n.id));
        await tx.update(agentWebhooks).set({ lastAttemptAt: stamp(this.ctx) }).where(eq(agentWebhooks.agentId, d.agentId));
        out.push({
          agentId: d.agentId, ownerId: d.ownerId, noticeId: n.id, eventId: n.eventId, kinds: n.kinds as WebhookKind[], count: n.count,
          firstAt: n.firstAt, url: d.url, host: d.host, sealed: d.sealed, attempts: n.attempts + 1,
          style: d.style as WebhookStyle, headerName: d.headerName, headerSealed: d.headerSealed,
        });
      }
      return out;
    });
  }

  /** 4.3 steps 2-4 for one claimed notice. */
  private send(c: Claim): Promise<void> {
    const controller = new AbortController();
    const f: InFlight = { controller, url: c.url, done: Promise.resolve() };
    this.inFlight.set(c.agentId, f);
    f.done = (async () => {
      let r: AttemptResult;
      try {
        r = await this.post(c, f);
      } catch (err) {
        this.log.error({ err, agentId: c.agentId, eventId: c.eventId }, "webhook attempt threw");
        r = { error: "connect", ms: 0 };
      }
      if (controller.signal.aborted && !f.why) f.why = "shutdown";
      try {
        await this.record(c, r, f.why);
      } catch (err) {
        // Left `sending`: the stale sweep puts it back in 60 s and it goes again with the same id (at-least-once).
        this.log.error({ err, agentId: c.agentId, eventId: c.eventId }, "webhook record failed");
      } finally {
        if (this.inFlight.get(c.agentId) === f) this.inFlight.delete(c.agentId);
      }
      if (!this.closed && this.everyMs > 0) this.wake(); // "then wake again if anything is due"
    })();
    return f.done;
  }

  /** 4.3 steps 2-3: the stop conditions once more, just before the POST; the secret unsealed; the notice signed and sent. */
  private async post(c: Claim, f: InFlight): Promise<AttemptResult> {
    const why = await this.stopReason(this.ctx.db, c.agentId, c.url, c); // WH01: the credentials as claimed, too
    if (why) {
      f.why = why;
      return { error: "aborted", ms: 0 };
    }
    // Every attempt is signed afresh (this attempt's time, the agent's secret as checked just above); K1: by the style.
    const req = requestFor(this.opts.sealKey!, c, { ping: false, eventId: c.eventId, kinds: c.kinds, count: c.count, firstAt: c.firstAt },
      Math.floor(nowOf(this.ctx).getTime() / 1000));
    if ("error" in req) return { error: req.error, ms: 0 }; // fail closed: never unsigned, never another key, never a bad header
    return this.attempt({ url: c.url, body: req.body, headers: req.headers, keepBody: req.keepBody, signal: f.controller.signal });
  }

  /**
   * What stops a send to this agent now, if anything (4.6): `agent_off` (suspended, deleted, no key), `no_address`,
   * `paused`, or `moved` when the address is no longer `url` (review 21 WH01: or, given `claimed`, its style, secret or
   * header changed since the claim). `db` is the transaction when called inside one.
   */
  private async stopReason(db: Ctx["db"] | Tx, agentId: string, url: string, claimed?: ClaimedAddress): Promise<StopReason | undefined> {
    const [row] = await db
      .select({
        status: agents.status, hasKey: keyLiveSql(nowOf(this.ctx).getTime()), url: agentWebhooks.url, pausedAt: agentWebhooks.pausedAt,
        style: agentWebhooks.style, secretSealed: agentWebhooks.secretSealed, headerName: agentWebhooks.headerName, headerValueSealed: agentWebhooks.headerValueSealed,
      })
      .from(agents)
      .leftJoin(agentWebhooks, eq(agentWebhooks.agentId, agents.id))
      .where(eq(agents.id, agentId));
    if (!row || row.status !== "active" || !row.hasKey) return "agent_off";
    if (row.url === null) return "no_address";
    if (row.pausedAt) return "paused";
    if (row.url !== url) return "moved";
    if (claimed && !sameAddress(claimed, row)) return "moved";
    return undefined;
  }

  /** A notice to a final state (`finished_at` now), only while it is still where this code left it. */
  private async finish(
    tx: Tx, id: string, state: "delivered" | "failed" | "skipped" | "uncertain",
    f: { lastError?: string | null; lastStatus?: number | null; ms?: number; sessionUrl?: string },
  ): Promise<void> {
    await tx.update(agentWebhookNotices).set({
      state, finishedAt: stamp(this.ctx),
      ...(f.lastError !== undefined ? { lastError: f.lastError } : {}),
      ...(f.lastStatus !== undefined ? { lastStatus: f.lastStatus } : {}),
      ...(f.ms !== undefined ? { lastMs: f.ms } : {}),
      ...(f.sessionUrl !== undefined ? { sessionUrl: f.sessionUrl } : {}),
    }).where(eq(agentWebhookNotices.id, id));
  }

  /**
   * A tried notice goes back to wait: `retry` (due at `nextAt`, else now), unless a newer `queued` notice of this agent
   * exists: then it is `superseded` and the queued one takes its count and kinds (so an agent never has more than one
   * undelivered notice). Called with the address row held.
   */
  private async backToRetry(tx: Tx, id: string, agentId: string, o: { nextAt?: Date; clearRetryAt?: boolean; fields?: Record<string, unknown> } = {}): Promise<void> {
    const [n] = await tx.select().from(agentWebhookNotices).where(eq(agentWebhookNotices.id, id));
    if (!n) return;
    const [queued] = await tx.select().from(agentWebhookNotices)
      .where(and(eq(agentWebhookNotices.agentId, agentId), eq(agentWebhookNotices.state, "queued")))
      .limit(1);
    if (queued) {
      await tx.update(agentWebhookNotices)
        .set({ state: "superseded", supersededBy: queued.eventId, finishedAt: stamp(this.ctx), ...o.fields })
        .where(eq(agentWebhookNotices.id, id));
      await tx.update(agentWebhookNotices)
        .set({ count: queued.count + n.count, kinds: mergeKinds(n.kinds, queued.kinds), firstAt: n.firstAt < queued.firstAt ? n.firstAt : queued.firstAt })
        .where(eq(agentWebhookNotices.id, queued.id));
    } else {
      await tx.update(agentWebhookNotices)
        .set({ state: "retry", nextAt: o.nextAt ?? nowOf(this.ctx), ...o.fields })
        .where(eq(agentWebhookNotices.id, id));
    }
    if (o.clearRetryAt) await tx.update(agentWebhooks).set({ retryAt: null }).where(eq(agentWebhooks.agentId, agentId));
  }

  /** 4.3 step 4 and 4.4: the outcome, in one transaction with the address row held. */
  private async record(c: Claim, r: AttemptResult, why: StopReason | undefined): Promise<void> {
    let pausedRows: NotificationRow[] = [];
    let pause: { reason: WebhookPauseReason; lastStatus?: number; lastError?: string } | undefined;
    const outcome = await this.ctx.db.transaction(async (tx) => {
      const [w] = await tx.select().from(agentWebhooks).where(eq(agentWebhooks.agentId, c.agentId)).for("update");
      const [n] = await tx.select({ id: agentWebhookNotices.id }).from(agentWebhookNotices)
        .where(and(eq(agentWebhookNotices.id, c.noticeId), eq(agentWebhookNotices.state, "sending")));
      if (!n) return "gone"; // put back elsewhere meanwhile (the stale sweep of another process)
      const shared = { lastStatus: r.status ?? null, ms: r.ms };
      const routine = c.style === "claude_routine";
      // K1: a routine's fire with no answer once it may have gone (a timeout, a cut, a stop or a shutdown mid-request) is
      // `uncertain`: never sent again (a second fire is a second session). It counts as a wake for the gap, not a failure.
      if (routine && routineUncertain(r)) {
        await this.finish(tx, c.noticeId, "uncertain", { lastError: r.error === "aborted" ? null : (r.error ?? null), ...shared });
        if (w) await tx.update(agentWebhooks).set({ lastWakeAt: stamp(this.ctx), updatedAt: stamp(this.ctx) }).where(eq(agentWebhooks.agentId, c.agentId));
        return "uncertain";
      }
      // Cut or stopped before or during the POST (4.6): never a failure.
      if (why || r.error === "aborted") {
        const reason = why ?? (await this.stopReason(tx, c.agentId, c.url)) ?? "shutdown";
        if (reason === "moved" || reason === "shutdown") {
          // A new address (or a stop of this process): it goes again, to the address as it is, nothing counted.
          if (w) await this.backToRetry(tx, c.noticeId, c.agentId, { clearRetryAt: reason === "moved" });
          else await this.finish(tx, c.noticeId, "skipped", { lastError: "no_address", ...shared });
          return reason;
        }
        await this.finish(tx, c.noticeId, "skipped", { lastError: reason, ...shared });
        return reason;
      }
      const ok = r.status !== undefined && r.status >= 200 && r.status < 300;
      // K1: a routine's 400 is a failure with its reason (the routine paused, or another refusal).
      const error = routine && r.status === 400 ? badRequestReason(r.body) : failureOf(r);
      // K1: a routine's 200 keeps its session link (checked: a claude.ai session URL), the owner's to open in RECENT.
      const sessionUrl = ok && routine ? sessionUrlOf(r.body) : undefined;
      if (!w) {
        // The address was cleared (or the agent deleted) after the POST went: the notice keeps what happened to it.
        await this.finish(tx, c.noticeId, ok ? "delivered" : "skipped", ok ? { ...shared, sessionUrl } : { lastError: "no_address", ...shared });
        return ok ? "delivered" : "no_address";
      }
      const at = stamp(this.ctx);
      if (!sameAddress(c, w)) {
        // WH02: the owner saved a new URL, style or credential while this one was out. A 2xx still woke the agent (its
        // wake gap starts); anything else goes again to the address as it is now. The new address's counters stay.
        if (ok) {
          await this.finish(tx, c.noticeId, "delivered", { ...shared, lastError: null, sessionUrl });
          await tx.update(agentWebhooks).set({ lastWakeAt: at }).where(eq(agentWebhooks.agentId, c.agentId));
          return "delivered";
        }
        await this.backToRetry(tx, c.noticeId, c.agentId, { fields: { lastStatus: r.status ?? null, lastError: error ?? null, lastMs: r.ms } });
        return "moved";
      }
      if (ok) {
        await this.finish(tx, c.noticeId, "delivered", { ...shared, lastError: null, sessionUrl });
        await tx.update(agentWebhooks).set({
          failCount: 0, retryAt: null, lastSuccessAt: at, lastWakeAt: at, lastStatus: r.status, lastError: null, updatedAt: at,
        }).where(eq(agentWebhooks.agentId, c.agentId));
        return "delivered";
      }
      const failCount = w.failCount + 1;
      const failure = { failCount, lastStatus: r.status ?? null, lastError: error ?? null, updatedAt: at };
      // Pauses at once: a 410 (any style); K1, a routine's 401 (its token refused) and 404 (no such routine).
      const atOnce: WebhookPauseReason | undefined = r.status === 410 ? "gone"
        : routine && r.status === 401 ? "token" : routine && r.status === 404 ? "gone" : undefined;
      if (atOnce || failCount >= WEBHOOK_LIMITS.failuresToPause) {
        await this.finish(tx, c.noticeId, "failed", { ...shared, lastError: error ?? null });
        pause = { reason: atOnce ?? "failing", ...(r.status !== undefined ? { lastStatus: r.status } : {}), ...(error ? { lastError: error } : {}) };
        await tx.update(agentWebhooks).set({ ...failure, retryAt: null, pausedAt: at, pauseReason: pause.reason }).where(eq(agentWebhooks.agentId, c.agentId));
        pausedRows = await this.pauseSideEffects(tx, c, pause);
        return "paused";
      }
      const nowMs = nowOf(this.ctx).getTime();
      const retryAt = new Date(nextRetryAt(nowMs, failCount, r.status, r.retryAfter, this.random));
      await tx.update(agentWebhooks).set({ ...failure, retryAt }).where(eq(agentWebhooks.agentId, c.agentId));
      await this.backToRetry(tx, c.noticeId, c.agentId, { nextAt: retryAt, fields: { lastStatus: r.status ?? null, lastError: error ?? null, lastMs: r.ms } });
      return "retry";
    });
    // 6.3: one line per failed attempt and per pause; a delivery at debug. Ids and the host only.
    const line = {
      agentId: c.agentId, eventId: c.eventId, host: c.host, attempt: c.attempts,
      ...(r.status !== undefined ? { status: r.status } : {}),
      error: (c.style === "claude_routine" && r.status === 400 ? badRequestReason(r.body) : failureOf(r)) ?? (why ?? r.error ?? null), ms: r.ms,
    };
    if (outcome === "delivered") this.log.debug(line, "webhook delivered");
    else if (outcome === "retry" || outcome === "paused") this.log.warn(line, "webhook attempt failed");
    else if (outcome === "uncertain") this.log.warn(line, "webhook attempt uncertain");
    if (pause) this.log.warn({ agentId: c.agentId, eventId: c.eventId, host: c.host, attempt: c.attempts, ...pause, ms: r.ms }, "webhook paused");
    if (pausedRows.length) await publishCreated(this.ctx, pausedRows);
  }

  /**
   * 4.4 "Pausing", in the record transaction: a queued notice of the agent is skipped (paused); the owner's bell gets
   * `agent.webhook_paused` (from the agent, through the one writer); audit `agent.webhook.pause` (actor the agent, no
   * address). Returns the rows to publish after commit.
   */
  private async pauseSideEffects(tx: Tx, c: Claim, pause: { reason: WebhookPauseReason; lastStatus?: number; lastError?: string }): Promise<NotificationRow[]> {
    await tx.update(agentWebhookNotices)
      .set({ state: "skipped", lastError: "paused", finishedAt: stamp(this.ctx) })
      .where(and(eq(agentWebhookNotices.agentId, c.agentId), inArray(agentWebhookNotices.state, ["queued", "retry"])));
    const agent: Actor = { type: "agent", id: c.agentId };
    const { created } = await addressMembers(tx, this.ctx, agent, [{ type: "user", id: c.ownerId }], {
      kind: "agent.webhook_paused", payload: { agentId: c.agentId, ...pause },
    });
    await audit(tx, this.ctx, agent, "agent.webhook.pause", {}, undefined, `agent:${c.agentId}`);
    return created;
  }
}
