// What: the owner's webhook controls (WEBHOOK-SPEC 5.1-5.3): set or change the address, clear it, rotate its secret,
// TEST it, and read its recent results. People only, and only the agent's owner: someone else's agent, a deleted one,
// an unknown or malformed id are the one 404 `Agent not found`.
// Checks, in the spec's order: (the routes: 401, CSRF 403, an agent key 403, Unknown field 400) 404; PUT, rotate and TEST
// on a suspended agent 403; rotate and TEST with no address 409; (W1's addition) PUT, rotate and TEST with no sealing
// key 503 `Webhooks are off on this server. Tell the site's admin.`; the person's or the agent's bucket 429; then the address rules' 400s.
// Why the owner only (5.3): the address is where the server makes outbound calls, and keys leak; a key that could set
// it could aim the server anywhere and send the owner's notices somewhere else. No agent route, MCP tool or agent view
// mentions a webhook.
// Lock order (core/common.ts step 5): the agent row FOR KEY SHARE (its status read under it, so a delete committing
// meanwhile is seen), then the address row FOR UPDATE, then its notices; audit rows last.
// K1 (2026-12-05): PUT also takes the address's style and its token, header and wake gap (styles.ts, before 3.1's
// rules); TEST rings by the style (a routine's ping is a real fire: a new Claude session on the owner's plan).
// How to tell it works: webhooks/owner.test.ts, webhooks/delivery.test.ts, webhooks/ssrf.test.ts, webhooks/styles.test.ts,
// webhooks/routine.test.ts.
// What makes it stale: W2's controls needing another field (packages/shared first), a second address per agent.
import { and, desc, eq, inArray } from "drizzle-orm";
import {
  WEBHOOK_SENTENCES as S, cleanPastedAddress, type Actor, type AgentView, type RotateWebhookSecretResult, type SetWebhookResult, type WebhookNoticesPage,
  type WebhookStyle, type WebhookTestResult,
} from "@commons/shared";
import { agentWebhookNotices, agentWebhooks, agents } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { msOf, nowOf, stamp } from "../core/clock.js";
import { limitKey, RateLimitError } from "../core/limits.js";
import { AGENT_NOT_FOUND, ownAgent, toAgentView } from "../agents/service.js";
import type { AgentRow } from "../agents/keys.js";
import { checkWebhookUrl } from "./rules.js";
import { seal, unseal } from "./seal.js";
import { newEventId, newSecret } from "./sign.js";
import { failureOf, requestFor, routineUncertain, type WebhookSender } from "./sender.js";
import { badRequestReason, sessionUrlOf } from "./routine.js";
import { checkStyle, hintOf } from "./styles.js";
import { toNoticeView, toWebhookView, type WebhookRow } from "./view.js";
import { WEBHOOK_SAVE_PERSON, WEBHOOK_TEST_AGENT } from "./limits.js";

export interface WebhookDeps { ctx: Ctx; sender: WebhookSender; publicOrigin?: string }

/** `nowMs` (key expiry, 2026-12-22): the app clock, so an expired key reads expired and its webhook off. */
const view = (a: AgentRow, w: WebhookRow | undefined, nowMs: number): AgentView => toAgentView(a, w ? toWebhookView(w, a, nowMs) : undefined, nowMs);

/** A bucket's refusal in the route's own words (429 {error, retryAfter} and Retry-After). */
function hitOr429(ctx: Ctx, bucket: string, key: string, sentence: string): void {
  try {
    ctx.limits.hit(bucket, key);
  } catch (err) {
    if (err instanceof RateLimitError) throw new RateLimitError(err.retryAfter, sentence);
    throw err;
  }
}

const sealKeyOr503 = (deps: WebhookDeps): Buffer => {
  const key = deps.sender.sealKey;
  if (!key) throw new HttpError(503, S.off); // fail closed: no key, no secret kept, nothing sent
  return key;
};

/** The agent row under FOR KEY SHARE (its status as committed now), mine and not deleted, else 404. */
async function lockMine(tx: Tx, actor: Actor, id: string): Promise<AgentRow> {
  const [a] = await tx.select().from(agents).where(and(eq(agents.id, id), eq(agents.ownerUserId, actor.id))).for("key share");
  if (!a || a.status === "deleted") throw new HttpError(404, AGENT_NOT_FOUND);
  return a;
}

async function addressOf(db: Ctx["db"] | Tx, id: string): Promise<WebhookRow | undefined> {
  const [w] = await db.select().from(agentWebhooks).where(eq(agentWebhooks.agentId, id));
  return w;
}

/** The value a sealed column holds now, or undefined when it doesn't open (compared, never returned). */
const opened = (key: Buffer, agentId: string, sealed: string | null): string | undefined => {
  if (!sealed) return undefined;
  try {
    return unseal(key, agentId, sealed);
  } catch {
    return undefined;
  }
};

/**
 * PUT /agents/:id/webhook {url, style?, token?, headerName?, headerValue?, gapSec?}. K1 (2026-12-05): the style rules
 * (styles.ts) run first, then 3.1's address rules; the routine's token and the header's value are sealed like the secret
 * (`agent:<id>`) and never shown back (the view carries their last 4 characters). A new address, a new style or a new
 * token or header forgets the failures and lifts a pause (a `token` pause ends with the new token). The signing secret
 * is shown when this call made it: a first address (not a routine, which is never signed), or a routine that became a
 * standard or header address (its receiver never saw one).
 */
export async function setWebhook(deps: WebhookDeps, actor: Actor, id: string, body: Record<string, unknown>, meta: RequestMeta): Promise<SetWebhookResult> {
  const { ctx } = deps;
  const a0 = await ownAgent(ctx, actor, id);
  if (a0.pilotRoomId) throw new HttpError(403, "House agents cannot set external webhooks");
  if (a0.status === "suspended") throw new HttpError(403, S.suspended);
  const key = sealKeyOr503(deps);
  hitOr429(ctx, WEBHOOK_SAVE_PERSON, limitKey({ person: actor.id }), S.tooManyChanges);
  const had0 = await addressOf(ctx.db, a0.id);
  // Grok walk fix 2 (2026-12-06): a paste's stray quote marks and whitespace around the address go before any rule.
  body = { ...body, url: cleanPastedAddress(body.url) };
  const wanted = checkStyle(body,had0 ? { url: had0.url, style: had0.style as WebhookStyle, headerName: had0.headerName } : undefined);
  const checked = await checkWebhookUrl(body.url, { publicOrigin: deps.publicOrigin, ...deps.sender.seams });
  const out = await ctx.db.transaction(async (tx) => {
    const a = await lockMine(tx, actor, a0.id);
    if (a.status === "suspended") throw new HttpError(403, S.suspended);
    const [had] = await tx.select().from(agentWebhooks).where(eq(agentWebhooks.agentId, a.id)).for("update");
    // The rules ran against the address as read before the lock; one changed meanwhile is checked again (a routine's
    // token is needed when the style or URL moved under us).
    if (had && (had.style !== had0?.style || had.url !== had0?.url)) {
      checkStyle(body, { url: had.url, style: had.style as WebhookStyle, headerName: had.headerName });
    }
    const at = stamp(ctx);
    const style = wanted.style;
    const signed = style !== "claude_routine";
    // The style's columns (the CHECK holds them to their style).
    const secretChanged = wanted.secretValue !== undefined && (!had || opened(key, a.id, had.headerValueSealed) !== wanted.secretValue);
    const styleCols = style === "standard" || style === "stripe" // stripe (2026-12-06): no header columns, as standard
      ? { headerName: null, headerValueSealed: null, headerHint: null }
      : {
        headerName: style === "header" ? (wanted.headerName ?? had?.headerName ?? null) : null,
        ...(secretChanged ? { headerValueSealed: seal(key, a.id, wanted.secretValue!), headerHint: hintOf(wanted.secretValue!) } : {}),
      };
    if (!had) {
      const secret = newSecret();
      const [w] = await tx.insert(agentWebhooks).values({
        agentId: a.id, url: checked.url, host: checked.host, secretSealed: seal(key, a.id, secret), secretCreatedAt: at,
        createdAt: at, updatedAt: at, style, ...styleCols, ...(wanted.gapSec !== undefined ? { gapSec: wanted.gapSec } : {}),
      }).returning();
      await audit(tx, ctx, actor, "agent.webhook.set", meta, undefined, `agent:${a.id}`);
      return { a, w, ...(signed ? { secret } : {}), moved: false };
    }
    const moved = had.url !== checked.url;
    const restyled = had.style !== style;
    const renamed = style === "header" && wanted.headerName !== undefined && wanted.headerName !== had.headerName;
    const regapped = wanted.gapSec !== undefined && wanted.gapSec !== had.gapSec;
    if (!moved && !restyled && !secretChanged && !renamed && !regapped) return { a, w: had, moved: false }; // nothing changes, no audit
    // A routine that becomes a signed address gets a new secret, shown once (it never had one to show).
    const secret = signed && had.style === "claude_routine" ? newSecret() : undefined;
    // A new address, style or credential: failures forgotten, a pause lifted, the pending notice kept (it goes there now).
    const fresh = moved || restyled || secretChanged || renamed;
    const [w] = await tx.update(agentWebhooks).set({
      url: checked.url, host: checked.host, style, ...styleCols, updatedAt: at,
      ...(wanted.gapSec !== undefined ? { gapSec: wanted.gapSec } : {}),
      ...(secret ? { secretSealed: seal(key, a.id, secret), secretCreatedAt: at } : {}),
      ...(fresh ? { failCount: 0, retryAt: null, pausedAt: null, pauseReason: null, lastStatus: null, lastError: null } : {}),
    }).where(eq(agentWebhooks.agentId, a.id)).returning();
    await audit(tx, ctx, actor, "agent.webhook.set", meta, undefined, `agent:${a.id}`);
    return { a, w, ...(secret ? { secret } : {}), moved: moved || restyled };
  });
  if (out.moved) await deps.sender.stop(out.a.id); // a send in flight was going to the old address: it goes again
  return { agent: view(out.a, out.w, msOf(deps.ctx)), ...(out.secret ? { secret: out.secret } : {}) };
}

/** DELETE /agents/:id/webhook. Idempotent; audited only when there was an address. Works while suspended. */
export async function clearWebhook(deps: WebhookDeps, actor: Actor, id: string, meta: RequestMeta): Promise<AgentView> {
  const { ctx } = deps;
  const a0 = await ownAgent(ctx, actor, id);
  hitOr429(ctx, WEBHOOK_SAVE_PERSON, limitKey({ person: actor.id }), S.tooManyChanges);
  const a = await ctx.db.transaction(async (tx) => {
    const a = await lockMine(tx, actor, a0.id);
    const gone = await tx.delete(agentWebhooks).where(eq(agentWebhooks.agentId, a.id)).returning({ agentId: agentWebhooks.agentId });
    if (gone.length) {
      await tx.update(agentWebhookNotices).set({ state: "skipped", lastError: "no_address", finishedAt: stamp(ctx) })
        .where(and(eq(agentWebhookNotices.agentId, a.id), inArray(agentWebhookNotices.state, ["queued", "retry"])));
      await audit(tx, ctx, actor, "agent.webhook.clear", meta, undefined, `agent:${a.id}`);
    }
    return a;
  });
  await deps.sender.stop(a.id); // notices stop at once: a send in flight is cut
  return view(a, undefined, msOf(deps.ctx));
}

/** POST /agents/:id/webhook/secret: a new secret, shown once; the old one stops at once (question 6). */
export async function rotateWebhookSecret(deps: WebhookDeps, actor: Actor, id: string, meta: RequestMeta): Promise<RotateWebhookSecretResult> {
  const { ctx } = deps;
  const a0 = await ownAgent(ctx, actor, id);
  if (a0.status === "suspended") throw new HttpError(403, S.suspended);
  if (!(await addressOf(ctx.db, a0.id))) throw new HttpError(409, S.noAddress);
  const key = sealKeyOr503(deps);
  hitOr429(ctx, WEBHOOK_SAVE_PERSON, limitKey({ person: actor.id }), S.tooManyChanges);
  const secret = newSecret();
  const out = await ctx.db.transaction(async (tx) => {
    const a = await lockMine(tx, actor, a0.id);
    if (a.status === "suspended") throw new HttpError(403, S.suspended);
    const [w] = await tx.update(agentWebhooks)
      .set({ secretSealed: seal(key, a.id, secret), secretCreatedAt: stamp(ctx), updatedAt: stamp(ctx) })
      .where(eq(agentWebhooks.agentId, a.id)).returning();
    if (!w) throw new HttpError(409, S.noAddress); // cleared meanwhile
    await audit(tx, ctx, actor, "agent.webhook.rotate", meta, undefined, `agent:${a.id}`);
    return { a, w };
  });
  return { agent: view(out.a, out.w, msOf(deps.ctx)), secret };
}

/**
 * POST /agents/:id/webhook/test (5.2): one attempt now, type `ping`, count 0, recorded as a notice (delivered or failed),
 * never retried. Allowed with no key (setting the receiver up first) and while paused (that is how to resume); refused
 * while suspended. No unread check: the owner asked. A failed TEST doesn't count toward the pause; a delivered one empties
 * the failures and lifts a pause (`resumed`, audit agent.webhook.resume).
 */
export async function testWebhook(deps: WebhookDeps, actor: Actor, id: string, meta: RequestMeta): Promise<WebhookTestResult> {
  const { ctx, sender } = deps;
  const a0 = await ownAgent(ctx, actor, id);
  if (a0.status === "suspended") throw new HttpError(403, S.suspended);
  const w0 = await addressOf(ctx.db, a0.id);
  if (!w0) throw new HttpError(409, S.noAddress);
  const key = sealKeyOr503(deps);
  hitOr429(ctx, WEBHOOK_TEST_AGENT, limitKey({ agent: a0.id }), S.tooManyTests);
  const eventId = newEventId();
  const at = nowOf(ctx);
  // K1: the request by the address's style (a routine's ping is `{"text"}` saying it is a TEST, with its token).
  const style = w0.style as WebhookStyle;
  const req = requestFor(key, { agentId: a0.id, style, sealed: w0.secretSealed, headerName: w0.headerName, headerSealed: w0.headerValueSealed },
    { ping: true, eventId, kinds: [], count: 0, firstAt: at }, Math.floor(at.getTime() / 1000));
  const r = "error" in req
    ? { error: req.error, ms: 0 }
    : await sender.attempt({ url: w0.url, body: req.body, headers: req.headers, keepBody: req.keepBody });
  const routine = style === "claude_routine";
  const ok = r.status !== undefined && r.status >= 200 && r.status < 300;
  // K1: a routine's TEST with no answer may have started a session: `uncertain`, like a notice's (never retried anyway).
  const uncertain = !ok && routine && routineUncertain(r);
  const error = ok ? undefined
    : routine && r.status === 400 ? badRequestReason("body" in r ? r.body : undefined)
    : (failureOf(r) ?? (r.error === "aborted" ? "connect" : undefined));
  const sessionUrl = ok && routine ? sessionUrlOf("body" in r ? r.body : undefined) : undefined;
  const resumed = await ctx.db.transaction(async (tx) => {
    await lockMine(tx, actor, a0.id);
    const [w] = await tx.select().from(agentWebhooks).where(eq(agentWebhooks.agentId, a0.id)).for("update");
    const now = stamp(ctx);
    await tx.insert(agentWebhookNotices).values({
      eventId, agentId: a0.id, kinds: ["ping"], count: 0, firstAt: at, state: ok ? "delivered" : uncertain ? "uncertain" : "failed",
      attempts: 1, nextAt: at, lastStatus: r.status ?? null, lastError: error ?? null, lastMs: r.ms, createdAt: now, finishedAt: now,
      ...(sessionUrl ? { sessionUrl } : {}),
    });
    let lifted = false;
    if (ok && w && w.url === w0.url) {
      lifted = !!w.pausedAt;
      await tx.update(agentWebhooks).set({
        failCount: 0, retryAt: null, lastSuccessAt: now, lastWakeAt: now, lastStatus: r.status, lastError: null, pausedAt: null,
        pauseReason: null, updatedAt: now,
      }).where(eq(agentWebhooks.agentId, a0.id));
      if (lifted) await audit(tx, ctx, actor, "agent.webhook.resume", meta, undefined, `agent:${a0.id}`);
    } else if (uncertain && w && w.url === w0.url) {
      await tx.update(agentWebhooks).set({ lastWakeAt: now, updatedAt: now }).where(eq(agentWebhooks.agentId, a0.id)); // it may have woken it
    }
    await audit(tx, ctx, actor, "agent.webhook.test", meta, undefined, `agent:${a0.id}`);
    return lifted;
  });
  sender.logTest({ agentId: a0.id, eventId, host: w0.host, ok, status: r.status, error, ms: r.ms, uncertain });
  if (ok) sender.poke(); // a pending notice is due now (retry_at emptied, pause lifted)
  return {
    ok, eventId, ms: r.ms, ...(r.status !== undefined ? { status: r.status } : {}), ...(error ? { error } : {}),
    ...(resumed ? { resumed: true as const } : {}), ...(uncertain ? { uncertain: true as const } : {}), ...(sessionUrl ? { sessionUrl } : {}),
  };
}

/** GET /agents/:id/webhook/notices: newest first, at most 20. Works while suspended. */
export async function listWebhookNotices(deps: WebhookDeps, actor: Actor, id: string): Promise<WebhookNoticesPage> {
  const a = await ownAgent(deps.ctx, actor, id);
  const rows = await deps.ctx.db.select().from(agentWebhookNotices)
    .where(eq(agentWebhookNotices.agentId, a.id))
    .orderBy(desc(agentWebhookNotices.createdAt), desc(agentWebhookNotices.id))
    .limit(20);
  return { notices: rows.map(toNoticeView) };
}
