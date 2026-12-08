// What: WEBHOOK-SPEC section 8's state.test.ts (injected clock): folding into `queued`; superseding a `retry`; the backoff
// ladder with its jitter bounds; Retry-After honoured and capped at 6 h; the pause at the sixth failure; 410 pauses at
// once; a stale `sending` goes back to `retry`. The HTTP attempt is replaced (the sender's `attempt` option, tests only),
// so each outcome is the test's choice; delivery.test.ts runs the same paths over real HTTPS.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { WEBHOOK_LIMITS } from "@commons/shared";
import { agentWebhookNotices, agentWebhooks } from "../db/schema.js";
import { HOOKS_HOST, hookScene, hookWorld, mentionIn, sceneWith, verifyNotice, type HookScene, type HookWorld } from "../testing/hooks.js";
import { backoffMs, nextRetryAt, retryAfterMs } from "./sender.js";
import type { AttemptResult } from "./send.js";

describe("4.4's numbers", () => {
  it("the ladder: 30 s, 2 min, 10 min, 1 h, 6 h, each within +-20%", () => {
    const ladder = [30_000, 120_000, 600_000, 3_600_000, 21_600_000];
    ladder.forEach((ms, i) => {
      expect(backoffMs(i + 1, () => 0.5)).toBe(ms);
      expect(backoffMs(i + 1, () => 0)).toBe(Math.round(ms * 0.8));
      expect(backoffMs(i + 1, () => 0.999999)).toBeLessThanOrEqual(Math.round(ms * 1.2));
      expect(backoffMs(i + 1, () => 0.999999)).toBeGreaterThan(Math.round(ms * 1.19));
    });
    for (let i = 0; i < 200; i++) {
      const v = backoffMs(3);
      expect(v).toBeGreaterThanOrEqual(480_000);
      expect(v).toBeLessThanOrEqual(720_000);
    }
  });
  it("Retry-After: seconds or an HTTP date; honoured on 429 and 503 when later than the ladder; never past 6 h; ignored otherwise", () => {
    const now = Date.parse("2026-12-04T21:00:00Z");
    expect(retryAfterMs("120", now)).toBe(120_000);
    expect(retryAfterMs(new Date(now + 90_000).toUTCString(), now)).toBe(90_000);
    expect(retryAfterMs("999999", now)).toBe(WEBHOOK_LIMITS.retryAfterMaxMs);
    expect(retryAfterMs("soon", now)).toBeUndefined();
    expect(retryAfterMs(undefined, now)).toBeUndefined();
    const half = () => 0.5;
    expect(nextRetryAt(now, 1, 429, "120", half) - now).toBe(120_000);
    expect(nextRetryAt(now, 1, 503, "10", half) - now).toBe(30_000); // the ladder is later
    expect(nextRetryAt(now, 1, 500, "120", half) - now).toBe(30_000); // a 500's Retry-After is not read
    expect(nextRetryAt(now, 1, 429, "999999", half) - now).toBe(21_600_000);
  });
});

describe("the states, through the sender (attempts chosen by the test)", () => {
  let w: HookWorld;
  /** The next outcomes per agent (by the body's agentId), else a 200: other tests' leftovers never take one. */
  const outcomes = new Map<string, AttemptResult[]>();
  const next = (s: HookScene, ...r: AttemptResult[]) => outcomes.set(s.a.agent.id, [...(outcomes.get(s.a.agent.id) ?? []), ...r]);
  /** Review 21: what each attempt carried, per agent, and a step a test runs while an attempt is out (once). */
  const seen = new Map<string, { body: string; headers: Record<string, string> }[]>();
  const during = new Map<string, () => Promise<void>>();
  beforeAll(async () => {
    w = await hookWorld({ options: {} });
    // The attempt itself is the test's: the next queued outcome, or a 200.
    (w.sender as unknown as { attemptFn: (o: { body: string; headers: Record<string, string> }) => Promise<AttemptResult> }).attemptFn = async (o) => {
      const id = JSON.parse(o.body).data.agentId as string;
      seen.set(id, [...(seen.get(id) ?? []), { body: o.body, headers: o.headers }]);
      const step = during.get(id);
      during.delete(id);
      if (step) await step();
      return outcomes.get(id)?.shift() ?? { status: 200, ms: 5 };
    };
  }, 60_000);
  afterAll(async () => { await w?.close(); });

  const rows = (s: HookScene) => w.db.select().from(agentWebhookNotices).where(eq(agentWebhookNotices.agentId, s.a.agent.id)).orderBy(agentWebhookNotices.createdAt);
  const address = async (s: HookScene) => (await w.db.select().from(agentWebhooks).where(eq(agentWebhooks.agentId, s.a.agent.id)))[0];

  it("events fold into one queued notice: count and kinds (in arrival order, once each)", async () => {
    const s = await hookScene(w);
    await mentionIn(s, "one");
    await mentionIn(s, "two");
    const board = (await s.o.req("POST", `rooms/${s.roomId}/boards`, { name: "b" })).json();
    const card = (await s.o.req("POST", `boards/${board.board.id}/cards`, { title: "c" })).json();
    expect((await s.o.req("PUT", `cards/${card.id}/assignees/agent/${s.a.agent.id}`)).statusCode).toBe(200);
    await mentionIn(s, "three");
    const [n] = await rows(s);
    expect(n).toMatchObject({ state: "queued", count: 4, kinds: ["mention", "card.assigned"], attempts: 0 });
  });

  it("a retry is never changed: a new event supersedes it, and the new notice carries its count, kinds and first time", async () => {
    const s = await hookScene(w);
    next(s, { status: 500, ms: 3 });
    await mentionIn(s);
    w.clock.t += 11_000;
    await w.sender.runOnce();
    const [tried] = await rows(s);
    expect(tried).toMatchObject({ state: "retry", attempts: 1, lastStatus: 500 });
    w.clock.t += 1_000;
    await mentionIn(s, "later");
    const [old, fresh] = await rows(s);
    expect(old).toMatchObject({ id: tried.id, state: "superseded", supersededBy: fresh.eventId, count: 1, attempts: 1 });
    expect(fresh).toMatchObject({ state: "queued", count: 2, kinds: ["mention"], attempts: 0 });
    expect(fresh.firstAt.getTime()).toBe(tried.firstAt.getTime());
  });

  it("the ladder through the record: retry_at after each failure, then the pause at the sixth; 410 pauses at once", async () => {
    const s = await hookScene(w);
    await mentionIn(s);
    const waits: number[] = [];
    for (let i = 1; i <= 6; i++) {
      next(s, { error: "connect", ms: 1 });
      await w.sender.runOnce();
      const a = await address(s);
      expect(a.failCount).toBe(i);
      if (i < 6) {
        waits.push(a.retryAt!.getTime() - w.clock.t);
        w.clock.t = a.retryAt!.getTime();
      } else {
        expect(a).toMatchObject({ pauseReason: "failing", retryAt: null, lastError: "connect" });
        expect(a.pausedAt).not.toBeNull();
      }
    }
    expect(waits).toEqual([30_000, 120_000, 600_000, 3_600_000, 21_600_000]);
    expect((await rows(s)).at(-1)).toMatchObject({ state: "failed", attempts: 6, lastError: "connect" });

    const g = await hookScene(w);
    next(g, { status: 410, ms: 1 });
    await mentionIn(g);
    w.clock.t += 11_000;
    await w.sender.runOnce();
    expect(await address(g)).toMatchObject({ pauseReason: "gone", failCount: 1, lastStatus: 410 });
    expect((await rows(g))[0]).toMatchObject({ state: "failed", lastStatus: 410 });
  });

  it("a stale `sending` (claimed more than 60 s ago, nobody recording it) goes back to retry, due now, and is sent again with the same id", async () => {
    const s = await hookScene(w);
    await mentionIn(s);
    const [n] = await rows(s);
    await w.db.update(agentWebhookNotices).set({ state: "sending", attempts: 1, claimedAt: new Date(w.clock.t) }).where(eq(agentWebhookNotices.id, n.id));
    w.clock.t += 59_000;
    await w.sender.runOnce();
    expect((await rows(s))[0].state).toBe("sending"); // not yet stale
    w.clock.t += 2_000;
    await w.sender.runOnce();
    expect((await rows(s))[0]).toMatchObject({ id: n.id, eventId: n.eventId, state: "delivered", attempts: 2 });
  });

  it("kept short (6.4): the hourly sweep deletes finished notices past an agent's newest 20, and any finished over 7 days ago; pending ones stay", async () => {
    const s = await hookScene(w);
    const old = await hookScene(w);
    const at = (msAgo: number) => new Date(w.clock.t - msAgo);
    const finished = (agentId: string, i: number, msAgo: number) => ({
      eventId: `evt_keep_${agentId.slice(0, 8)}_${i}`, agentId, kinds: ["mention"], firstAt: at(msAgo), state: "delivered", nextAt: at(msAgo),
      createdAt: at(msAgo), finishedAt: at(msAgo),
    });
    // 25 finished for one agent (the newest are the last made), one finished 8 days ago and one pending for the other.
    await w.db.insert(agentWebhookNotices).values(Array.from({ length: 25 }, (_, i) => finished(s.a.agent.id, i, (25 - i) * 60_000)));
    await w.db.insert(agentWebhookNotices).values(finished(old.a.agent.id, 0, 8 * 24 * 60 * 60_000));
    await w.db.insert(agentWebhookNotices).values({ ...finished(old.a.agent.id, 1, 9 * 24 * 60 * 60_000), state: "queued", finishedAt: null });
    w.clock.t += 61 * 60_000; // past the hour since the last sweep
    await w.sender.runOnce();
    const kept = await rows(s);
    expect(kept).toHaveLength(20);
    expect(kept.map((r) => r.eventId)).toEqual(Array.from({ length: 20 }, (_, i) => `evt_keep_${s.a.agent.id.slice(0, 8)}_${i + 5}`));
    const others = await rows(old);
    expect(others.some((r) => r.eventId === `evt_keep_${old.a.agent.id.slice(0, 8)}_0`)).toBe(false); // 8 days old: gone
    // Pending when the sweep ran (the sweep comes before the claim in a pass): kept; the claim then finds the agent has
    // nothing unread, so it ends skipped rather than sent.
    expect(others.find((r) => r.eventId === `evt_keep_${old.a.agent.id.slice(0, 8)}_1`)).toMatchObject({ state: "skipped", lastError: "nothing_unread" });
  });

  it("review 21 WH01: a secret rotated after the claim and before the POST is never signed with the old secret; the notice goes again, signed with the new one", async () => {
    const s = await hookScene(w);
    await mentionIn(s);
    w.clock.t += 11_000;
    const sender = w.sender as unknown as { claim: () => Promise<unknown[]> };
    const realClaim = sender.claim;
    let rotated = "";
    sender.claim = async function (this: unknown) {
      const out = await realClaim.call(this);
      if (!rotated) {
        const r = await s.o.req("POST", `agents/${s.a.agent.id}/webhook/secret`);
        expect(r.statusCode, r.body).toBe(200);
        rotated = (r.json() as { secret: string }).secret;
      }
      return out;
    };
    try {
      await w.sender.runOnce();
    } finally {
      sender.claim = realClaim;
    }
    expect(rotated).toMatch(/^whsec_/);
    w.clock.t += 11_000;
    await w.sender.runOnce();
    const sent = seen.get(s.a.agent.id) ?? [];
    expect(sent.length).toBeGreaterThan(0);
    for (const a of sent) expect(verifyNotice(rotated, a.headers, a.body, w.clock.t / 1000)).toBe(true);
    expect((await rows(s)).at(-1)).toMatchObject({ state: "delivered" });
    expect(await address(s)).toMatchObject({ failCount: 0 });
  });

  it("review 21 WH02: an outcome from the address as it was at the claim never lands on the address the owner saved meanwhile (no pause, no failure counted); the notice goes again to the new one", async () => {
    const s = await sceneWith(w, { url: `https://${HOOKS_HOST}/wh02`, style: "header", headerName: "Authorization", headerValue: "Bearer old-0123456789" });
    await mentionIn(s);
    w.clock.t += 11_000;
    next(s, { status: 410, ms: 2 });
    during.set(s.a.agent.id, async () => {
      // The owner fixes the header while the old one is out (same URL: nothing stops the send in flight).
      const r = await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: `https://${HOOKS_HOST}/wh02`, style: "header", headerName: "Authorization", headerValue: "Bearer new-9876543210" });
      expect(r.statusCode, r.body).toBe(200);
    });
    await w.sender.runOnce();
    const a = await address(s);
    expect(a).toMatchObject({ pausedAt: null, pauseReason: null, failCount: 0 });
    w.clock.t += 11_000;
    await w.sender.runOnce();
    const sent = seen.get(s.a.agent.id) ?? [];
    expect(sent.at(-1)!.headers.Authorization).toBe("Bearer new-9876543210");
    expect((await rows(s)).at(-1)).toMatchObject({ state: "delivered" });
  });

  it("review 21 WH05: wakes while a pass is stuck on a slow database queue at most ONE more pass, not one each", async () => {
    const sx = w.sender as unknown as { wake: () => void; reclaimStale: () => Promise<void>; claiming: Promise<unknown> };
    const realReclaim = sx.reclaimStale;
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    let passes = 0;
    sx.reclaimStale = async function (this: unknown) {
      passes++;
      await gate; // the database answering slowly
      return realReclaim.call(this);
    };
    const tick = () => new Promise((r) => setImmediate(r));
    try {
      for (let i = 0; i < 10; i++) {
        sx.wake(); // a notification.created, the 5 s sweep, a send finishing...
        await tick();
      }
      open();
      for (let i = 0; i < 40; i++) {
        await sx.claiming;
        await tick();
      }
    } finally {
      sx.reclaimStale = realReclaim;
    }
    expect(passes).toBe(2);
  });
});
